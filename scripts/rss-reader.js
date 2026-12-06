"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const {
  cleanText,
  decodeEntities,
  isGoogleNewsUrl,
  normalizeUrl,
  resolveArticleUrl
} = require("./article-extractor");
const { resolveArticleUrl: resolveGoogleNewsArticle } = require("./google-news-resolver");
const root = path.resolve(__dirname, "..");
const candidatesFile = path.join(root, "data", "candidates.json");
const DEFAULT_FEEDS = [
  {
    name: "Google Noticias - Real Madrid",
    url: "https://news.google.com/rss/search?q=%22Real+Madrid%22+when%3A2d&hl=es&gl=ES&ceid=ES%3Aes"
  }
];
const USER_AGENT = process.env.RSS_USER_AGENT ||
  "Mozilla/5.0 (compatible; RealHalaMadridBot/2.0; +https://github.com/josesnv11-ux/realhalamadrid)";

function numberFromEnv(name, fallback, min, max) {
  const value = Number.parseInt(process.env[name] || "", 10);
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function readJsonArray(file) {
  if (!fs.existsSync(file)) return [];
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!Array.isArray(parsed)) throw new Error(`${path.relative(root, file)} debe contener una lista JSON`);
  return parsed;
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(temp, file);
}

function stableId(...parts) {
  return crypto.createHash("sha256").update(parts.filter(Boolean).join("\n")).digest("hex").slice(0, 32);
}

function tagValue(xml, tag) {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = String(xml || "").match(new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, "i"));
  return match ? decodeEntities(match[1].replace(/^\s*<!\[CDATA\[|\]\]>\s*$/g, "")) : "";
}

function tagAttribute(xml, tag, attribute) {
  const escapedTag = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const escapedAttr = attribute.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = String(xml || "").match(new RegExp(`<${escapedTag}\\b[^>]*\\b${escapedAttr}=["']([^"']+)["'][^>]*>`, "i"));
  return match ? decodeEntities(match[1]) : "";
}

function stripPublisherSuffix(title, publisher) {
  const value = cleanText(title);
  const source = cleanText(publisher);
  if (!source) return value;
  return value.replace(new RegExp(`\\s+-\\s+${source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i"), "").trim();
}

function parseRss(xml, feed) {
  const items = [];
  const pattern = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let match;
  while ((match = pattern.exec(String(xml || "")))) {
    const block = match[1];
    const publisher = cleanText(tagValue(block, "source"));
    const rawTitle = cleanText(tagValue(block, "title"));
    const rssUrl = normalizeUrl(tagValue(block, "link") || tagValue(block, "guid"));
    const description = cleanText(tagValue(block, "description"));
    const publishedAt = tagValue(block, "pubDate") || tagValue(block, "dc:date") || null;
    const publisherHome = normalizeUrl(tagAttribute(block, "source", "url"));
    if (!rawTitle || !rssUrl) continue;

    const title = stripPublisherSuffix(rawTitle, publisher);
    items.push({
      id: stableId(rssUrl, rawTitle),
      sourceId: stableId(rssUrl, rawTitle),
      title,
      originalTitle: rawTitle,
      description,
      rssDescription: description,
      sourceName: feed.name,
      publisher: publisher || null,
      publisherHome,
      sourceUrl: rssUrl,
      rssUrl: isGoogleNewsUrl(rssUrl) ? rssUrl : null,
      originalUrl: !isGoogleNewsUrl(rssUrl) ? rssUrl : null,
      resolvedUrl: !isGoogleNewsUrl(rssUrl) ? rssUrl : null,
      publishedAt,
      originalDate: publishedAt,
      collectedAt: new Date().toISOString(),
      resolutionMethod: !isGoogleNewsUrl(rssUrl) ? "rss-direct" : "pending",
      resolutionWarnings: []
    });
  }
  return items;
}

function feedsFromEnv() {
  if (!process.env.RSS_FEEDS_JSON) return DEFAULT_FEEDS;
  const parsed = JSON.parse(process.env.RSS_FEEDS_JSON);
  if (!Array.isArray(parsed) || !parsed.length) throw new Error("RSS_FEEDS_JSON debe ser una lista no vacía");
  return parsed.map((feed, index) => ({
    name: cleanText(feed.name) || `RSS ${index + 1}`,
    url: normalizeUrl(feed.url)
  })).filter((feed) => feed.url);
}

async function fetchFeed(feed, options = {}) {
  const fetchImpl = options.fetch || globalThis.fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), numberFromEnv("RSS_TIMEOUT_MS", 15_000, 2_000, 60_000));
  try {
    const response = await fetchImpl(feed.url, {
      signal: controller.signal,
      headers: {
        "user-agent": USER_AGENT,
        "accept": "application/rss+xml,application/xml,text/xml;q=0.9,*/*;q=0.5",
        "accept-language": "es-ES,es;q=0.9,en;q=0.6"
      }
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return parseRss(await response.text(), feed);
  } finally {
    clearTimeout(timer);
  }
}

async function resolveCandidate(candidate, options = {}) {
  if (candidate.resolvedUrl && !isGoogleNewsUrl(candidate.resolvedUrl)) return candidate;
  const resolution = await resolveGoogleNewsArticle(candidate.sourceUrl, {
    ...options,
    userAgent: USER_AGENT,
    timeoutMs: numberFromEnv("RSS_RESOLVE_TIMEOUT_MS", 12_000, 2_000, 60_000)
  });
  const direct = resolution.url && !isGoogleNewsUrl(resolution.url) ? resolution.url : null;
  return {
    ...candidate,
    resolvedUrl: direct,
    originalUrl: direct,
    resolutionMethod: resolution.method,
    resolutionWarnings: [...new Set([...(candidate.resolutionWarnings || []), ...(resolution.warnings || [])])],
    resolutionAttempts: resolution.attempts || []
  };
}

async function resolveCandidates(candidates, options = {}) {
  const limit = numberFromEnv("RSS_RESOLVE_LIMIT", 12, 0, 100);
  const concurrency = numberFromEnv("RSS_RESOLVE_CONCURRENCY", 3, 1, 8);
  const selected = candidates.slice(0, limit);
  const resolved = new Map();

  for (let index = 0; index < selected.length; index += concurrency) {
    const chunk = selected.slice(index, index + concurrency);
    const settled = await Promise.allSettled(chunk.map((candidate) => resolveCandidate(candidate, options)));
    settled.forEach((result, offset) => {
      const candidate = chunk[offset];
      if (result.status === "fulfilled") resolved.set(candidate.id, result.value);
      else resolved.set(candidate.id, {
        ...candidate,
        resolutionMethod: "resolution-error",
        resolutionWarnings: [...new Set([...(candidate.resolutionWarnings || []), result.reason?.message || String(result.reason)])]
      });
    });
  }
  return candidates.map((candidate) => resolved.get(candidate.id) || candidate);
}

function canonicalKey(candidate) {
  return normalizeUrl(candidate.resolvedUrl || candidate.originalUrl || candidate.sourceUrl) ||
    cleanText(candidate.title).toLowerCase();
}

function mergeCandidates(existing, incoming) {
  const byId = new Map();
  const byKey = new Map();
  for (const candidate of existing) {
    const id = candidate.id || candidate.sourceId || stableId(candidate.sourceUrl, candidate.title);
    const normalized = { ...candidate, id, sourceId: candidate.sourceId || id };
    byId.set(id, normalized);
    byKey.set(canonicalKey(normalized), id);
  }

  for (const candidate of incoming) {
    const duplicateId = byId.has(candidate.id) ? candidate.id : byKey.get(canonicalKey(candidate));
    if (duplicateId) {
      const previous = byId.get(duplicateId);
      const merged = {
        ...previous,
        ...candidate,
        id: duplicateId,
        sourceId: previous.sourceId || duplicateId,
        resolvedUrl: candidate.resolvedUrl || previous.resolvedUrl || null,
        originalUrl: candidate.originalUrl || previous.originalUrl || null,
        resolutionWarnings: [...new Set([...(previous.resolutionWarnings || []), ...(candidate.resolutionWarnings || [])])]
      };
      byId.set(duplicateId, merged);
      byKey.set(canonicalKey(merged), duplicateId);
    } else {
      byId.set(candidate.id, candidate);
      byKey.set(canonicalKey(candidate), candidate.id);
    }
  }

  return [...byId.values()].sort((a, b) => {
    const dateA = Date.parse(a.publishedAt || a.originalDate || a.collectedAt || 0) || 0;
    const dateB = Date.parse(b.publishedAt || b.originalDate || b.collectedAt || 0) || 0;
    return dateB - dateA;
  });
}

async function main(options = {}) {
  const maxItems = numberFromEnv("RSS_MAX_ITEMS", 20, 1, 100);
  const feeds = options.feeds || feedsFromEnv();
  const all = [];
  const errors = [];

  for (const feed of feeds) {
    try {
      const items = await fetchFeed(feed, options);
      all.push(...items.slice(0, maxItems));
      console.log(`RSS ${feed.name}: ${Math.min(items.length, maxItems)} entradas.`);
    } catch (error) {
      errors.push(`${feed.name}: ${error.message}`);
      console.warn(`No se pudo leer ${feed.name}: ${error.message}`);
    }
  }

  const existing = readJsonArray(options.candidatesFile || candidatesFile);
  if (!all.length) {
    if (existing.length) {
      console.warn(`No se obtuvieron entradas nuevas. Se conservan ${existing.length} candidatos. ${errors.join(" | ")}`);
      return existing;
    }
    throw new Error(`No se pudo leer ninguna fuente RSS. ${errors.join(" | ")}`);
  }

  const unique = [...new Map(all.map((item) => [canonicalKey(item), item])).values()];
  const resolved = await resolveCandidates(unique, options);
  const merged = mergeCandidates(existing, resolved);
  writeJsonAtomic(options.candidatesFile || candidatesFile, merged);

  const direct = resolved.filter((item) => item.resolvedUrl && !isGoogleNewsUrl(item.resolvedUrl)).length;
  const unresolved = resolved.length - direct;
  console.log(`Candidatos actualizados: ${merged.length}. URLs originales resueltas: ${direct}; pendientes: ${unresolved}.`);
  for (const item of resolved.filter((candidate) => !candidate.resolvedUrl).slice(0, 5)) {
    console.warn(`URL pendiente (${item.title}): ${(item.resolutionWarnings || []).join(" ") || "sin URL original"}`);
  }
  return merged;
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Error en rss-reader: ${error.stack || error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  main,
  parseRss,
  fetchFeed,
  resolveCandidate,
  resolveCandidates,
  mergeCandidates,
  stableId,
  cleanText,
  decodeEntities,
  isGoogleNewsUrl,
  normalizeUrl,
  resolveArticleUrl
};
