'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  cleanText,
  decodeEntities,
  isGoogleNewsUrl,
  normalizeUrl,
  resolveArticleUrl,
} = require('./article-extractor');

const root = path.resolve(__dirname, '..');
const candidatesFile = path.join(root, 'data', 'candidates.json');
const DEFAULT_FEEDS = [
  {
    name: 'Google Noticias - Real Madrid',
    url: 'https://news.google.com/rss/search?q=%22Real+Madrid%22+when%3A2d&hl=es&gl=ES&ceid=ES%3Aes',
  },
];
const USER_AGENT = process.env.RSS_USER_AGENT ||
  'Mozilla/5.0 (compatible; RealHalaMadridBot/1.0; +https://github.com/josesnv11-ux/realhalamadrid)';

function numberFromEnv(name, fallback, min, max) {
  const value = Number.parseInt(process.env[name] || '', 10);
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function readJsonArray(file) {
  if (!fs.existsSync(file)) return [];
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(parsed)) throw new Error(`${path.relative(root, file)} debe contener una lista JSON`);
  return parsed;
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(temporary, file);
}

function configuredFeeds() {
  if (process.env.RSS_FEEDS_JSON) {
    const parsed = JSON.parse(process.env.RSS_FEEDS_JSON);
    if (!Array.isArray(parsed) || parsed.some(feed => !feed?.name || !normalizeUrl(feed?.url))) {
      throw new Error('RSS_FEEDS_JSON debe ser una lista de objetos con name y url');
    }
    return parsed.map(feed => ({ name: String(feed.name), url: normalizeUrl(feed.url) }));
  }
  if (process.env.RSS_FEEDS) {
    return process.env.RSS_FEEDS.split(/[\n,]+/)
      .map(value => normalizeUrl(value.trim()))
      .filter(Boolean)
      .map((url, index) => ({ name: `Fuente RSS ${index + 1}`, url }));
  }
  return DEFAULT_FEEDS;
}

async function fetchFeed(url, fetchImpl = globalThis.fetch) {
  const response = await fetchImpl(url, {
    signal: AbortSignal.timeout(numberFromEnv('RSS_TIMEOUT_MS', 20_000, 1_000, 60_000)),
    headers: {
      'user-agent': USER_AGENT,
      accept: 'application/rss+xml,application/atom+xml,application/xml,text/xml;q=0.9,*/*;q=0.5',
      'accept-language': 'es-ES,es;q=0.9',
    },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const text = await response.text();
  if (!/<(?:rss|feed)\b/i.test(text)) throw new Error('La respuesta no parece un RSS/Atom');
  return text;
}

function xmlValue(block, tag) {
  const match = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  if (!match) return '';
  return decodeEntities(match[1].replace(/^\s*<!\[CDATA\[|\]\]>\s*$/g, '')).trim();
}

function xmlAttribute(block, tag, attribute) {
  const match = block.match(new RegExp(`<${tag}\\b[^>]*\\b${attribute}=["']([^"']+)["'][^>]*>`, 'i'));
  return match ? decodeEntities(match[1]).trim() : '';
}

function parseFeed(xml, feed) {
  const itemBlocks = xml.match(/<item\b[\s\S]*?<\/item>/gi) || xml.match(/<entry\b[\s\S]*?<\/entry>/gi) || [];
  return itemBlocks.map(block => {
    const title = cleanText(xmlValue(block, 'title'));
    const link = normalizeUrl(xmlValue(block, 'link')) || normalizeUrl(xmlAttribute(block, 'link', 'href'));
    const sourceName = cleanText(xmlValue(block, 'source')) || feed.name;
    const sourceUrl = normalizeUrl(xmlAttribute(block, 'source', 'url'));
    const description = cleanText(xmlValue(block, 'description') || xmlValue(block, 'summary') || xmlValue(block, 'content'));
    const originalDate = xmlValue(block, 'pubDate') || xmlValue(block, 'published') || xmlValue(block, 'updated');
    return { title, link, sourceName, sourceUrl, description, originalDate, feedName: feed.name, feedUrl: feed.url };
  }).filter(item => item.title && item.link);
}

function stableId(item) {
  const seed = [item.link, item.title, item.originalDate].filter(Boolean).join('|').toLowerCase();
  return crypto.createHash('sha256').update(seed).digest('hex').slice(0, 16);
}

function normalizedTitle(title) {
  return cleanText(title)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+-\s+[^-]{2,80}$/, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function toCandidate(item, now) {
  return {
    id: stableId(item),
    title: item.title,
    sourceName: item.feedName,
    sourceUrl: item.link,
    publisherName: item.sourceName || '',
    publisherUrl: item.sourceUrl || '',
    originalUrl: isGoogleNewsUrl(item.link) ? '' : item.link,
    rssDescription: item.description || '',
    originalDate: item.originalDate || '',
    discoveredAt: now,
    status: 'pending_review',
    category: 'Noticias',
    note: 'Referencia RSS pendiente de extracción y revisión; no es una noticia publicada.',
  };
}

function mergeCandidate(existing, incoming) {
  return {
    ...existing,
    title: existing.title || incoming.title,
    sourceName: existing.sourceName || incoming.sourceName,
    sourceUrl: existing.sourceUrl || incoming.sourceUrl,
    publisherName: existing.publisherName || incoming.publisherName,
    publisherUrl: existing.publisherUrl || incoming.publisherUrl,
    originalUrl: existing.originalUrl || incoming.originalUrl,
    rssDescription: existing.rssDescription || incoming.rssDescription,
    originalDate: existing.originalDate || incoming.originalDate,
    discoveredAt: existing.discoveredAt || incoming.discoveredAt,
    status: existing.status || 'pending_review',
    category: existing.category || 'Noticias',
    note: existing.note || incoming.note,
  };
}

async function mapWithConcurrency(values, limit, mapper) {
  const output = new Array(values.length);
  let cursor = 0;
  async function worker() {
    while (cursor < values.length) {
      const index = cursor++;
      output[index] = await mapper(values[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, worker));
  return output;
}

async function resolveCandidate(candidate, options = {}) {
  if (candidate.originalUrl && !isGoogleNewsUrl(candidate.originalUrl)) return candidate;
  try {
    const resolution = await resolveArticleUrl(candidate.sourceUrl, {
      publisherUrl: candidate.publisherUrl,
      timeoutMs: options.timeoutMs,
      fetchImpl: options.fetchImpl,
    });
    return {
      ...candidate,
      originalUrl: resolution.resolved && !isGoogleNewsUrl(resolution.url) ? resolution.url : (candidate.originalUrl || ''),
      urlResolution: resolution.method,
      urlResolvedAt: new Date().toISOString(),
    };
  } catch (error) {
    return {
      ...candidate,
      urlResolution: 'failed',
      urlResolutionError: String(error.message || error).slice(0, 240),
      urlResolvedAt: new Date().toISOString(),
    };
  }
}

async function main(options = {}) {
  const feeds = options.feeds || configuredFeeds();
  const maxItems = numberFromEnv('RSS_MAX_ITEMS', 20, 1, 100);
  const maxResolve = numberFromEnv('RSS_RESOLVE_LIMIT', 12, 0, 100);
  const existing = readJsonArray(candidatesFile);
  const now = new Date().toISOString();
  const collected = [];
  const failures = [];

  for (const feed of feeds) {
    try {
      const xml = await fetchFeed(feed.url, options.fetchImpl);
      collected.push(...parseFeed(xml, feed).slice(0, maxItems));
    } catch (error) {
      failures.push(`${feed.name}: ${error.message}`);
    }
  }
  if (!collected.length && failures.length === feeds.length) {
    throw new Error(`No se pudo leer ninguna fuente RSS. ${failures.join(' | ')}`);
  }

  const byId = new Map(existing.map(candidate => [String(candidate.id), candidate]));
  const byUrl = new Map(existing.flatMap(candidate => [candidate.sourceUrl, candidate.originalUrl]
    .filter(Boolean).map(url => [normalizeUrl(url), candidate.id])));
  const byTitle = new Map(existing.map(candidate => [normalizedTitle(candidate.title), candidate.id]));
  let added = 0;

  for (const item of collected) {
    const incoming = toCandidate(item, now);
    const foundId = byUrl.get(normalizeUrl(incoming.sourceUrl)) || byTitle.get(normalizedTitle(incoming.title)) || incoming.id;
    if (byId.has(foundId)) {
      byId.set(foundId, mergeCandidate(byId.get(foundId), { ...incoming, id: foundId }));
    } else {
      incoming.id = foundId;
      byId.set(foundId, incoming);
      added += 1;
    }
    byUrl.set(normalizeUrl(incoming.sourceUrl), foundId);
    byTitle.set(normalizedTitle(incoming.title), foundId);
  }

  const all = [...byId.values()];
  const unresolved = all.filter(candidate => candidate.status === 'pending_review' &&
    candidate.sourceUrl && (!candidate.originalUrl || isGoogleNewsUrl(candidate.originalUrl)))
    .slice(0, maxResolve);
  const resolved = await mapWithConcurrency(unresolved, 3, candidate => resolveCandidate(candidate, options));
  const resolvedById = new Map(resolved.map(candidate => [String(candidate.id), candidate]));
  const finalCandidates = all.map(candidate => resolvedById.get(String(candidate.id)) || candidate);

  writeJsonAtomic(candidatesFile, finalCandidates);
  const resolvedCount = resolved.filter(candidate => candidate.originalUrl && !isGoogleNewsUrl(candidate.originalUrl)).length;
  console.log(`RSS: ${collected.length} entradas, ${added} nuevas, ${resolvedCount}/${resolved.length} URLs originales resueltas.`);
  if (failures.length) console.warn(`Fuentes con error: ${failures.join(' | ')}`);
  return { collected: collected.length, added, resolved: resolvedCount, total: finalCandidates.length, failures };
}

if (require.main === module) {
  main().catch(error => {
    console.error(`Error en rss-reader: ${error.stack || error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { main, parseFeed, stableId, toCandidate };
