#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const NEWS_PATH = path.join(ROOT, 'data', 'news.json');
const PUBLIC_NEWS_PATH = path.join(ROOT, 'public', 'data', 'news.json');
const RUN_REPORT_PATH = path.join(ROOT, 'data', '.editorial-run.json');
const MAX_ARTICLES = Math.min(4, Math.max(1, Number(process.env.MAX_ARTICLES_PER_RUN || 4)));
const LOOKBACK_HOURS = Math.max(12, Number(process.env.NEWS_LOOKBACK_HOURS || 72));
const MIN_SOURCE_TEXT = Math.max(240, Number(process.env.MIN_SOURCE_TEXT || 500));
const MAX_STORED_ARTICLES = Math.max(40, Number(process.env.MAX_STORED_ARTICLES || 160));
const MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
const USER_AGENT = process.env.EDITORIAL_USER_AGENT || 'RealHalaMadridBot/2.0 (+independent football news site)';

const DEFAULT_FEEDS = [
  'https://e00-marca.uecdn.es/rss/futbol/real-madrid.xml',
  'https://feeds.as.com/mrss-s/pages/as/site/as.com/section/futbol/subsection/primera/equipo/real_madrid/',
  'https://www.espn.com/espn/rss/soccer/news',
  'https://feeds.bbci.co.uk/sport/football/rss.xml',
  'https://www.skysports.com/rss/12040',
  'https://news.google.com/rss/search?q=%22Real%20Madrid%22%20when%3A2d&hl=es&gl=ES&ceid=ES%3Aes',
  'https://news.google.com/rss/search?q=%22Real%20Madrid%22%20(fichaje%20OR%20traspaso%20OR%20negociaci%C3%B3n%20OR%20rumor%20OR%20oficial)%20when%3A3d&hl=es&gl=ES&ceid=ES%3Aes'
];

const TRUSTED_SOURCES = [
  /real madrid/i, /realmadrid\.com/i, /uefa/i, /laliga/i, /fifa/i,
  /efe/i, /reuters/i, /associated press|\bap\b/i,
  /marca/i, /diario as|\bas\b/i, /cadena ser/i, /cope/i, /ondacero/i,
  /el pa[ií]s/i, /el mundo/i, /la vanguardia/i, /abc/i,
  /espn/i, /bbc sport/i, /sky sports/i, /the athletic/i, /goal/i,
  /mundo deportivo/i, /relevo/i, /eurosport/i, /sport\.es|diario sport/i
];

const OFFICIAL_SOURCES = [/real madrid/i, /realmadrid\.com/i, /uefa/i, /laliga/i, /fifa/i];
const TRANSFER_TERMS = /\b(fichaj(?:e|es)|traspas(?:o|os)|mercado|rumor(?:es)?|negociaci(?:ó|o)n(?:es)?|oferta(?:s)?|cl[aá]usula|salida(?:s)?|incorporaci(?:ó|o)n(?:es)?|cesi(?:ó|o)n|renovaci(?:ó|o)n|firma(?:r|do|je)?|agente(?:s)?|acuerdo(?:s)?)\b/i;
const NEGOTIATION_TERMS = /\b(negocia|negociaci(?:ó|o)n|conversaciones|contactos|oferta|acuerdo verbal|principio de acuerdo|cerca de|avanza|inter[eé]s|pretende|sondea)\b/i;
const CONFIRMED_TERMS = /\b(oficial|confirmad[oa]|anuncia|comunicado|firma por|ha fichado|fichaje cerrado|traspaso completado|presentado)\b/i;
const REAL_MADRID_TERMS = /\b(real madrid|madridista|los blancos|bernab[eé]u|valdebebas|castilla|arbeloa|xabi alonso|florentino p[eé]rez)\b/i;
const STOPWORDS = new Set('a al algo ante bajo con contra como de del desde durante el ella en entre era es esa ese esta este fue ha hacia hasta hay la las le lo los mas más muy no o para pero por que se según sin sobre su sus tras un una y ya real madrid'.split(/\s+/));

function decodeXml(value = '') {
  return String(value)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(x?[0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code.replace(/^x/i, ''), code[0].toLowerCase() === 'x' ? 16 : 10)))
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&apos;|&#39;/gi, "'");
}

function stripHtml(value = '') {
  return decodeXml(String(value))
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

function normalizeText(value = '') {
  return stripHtml(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9ñ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function titleTokens(value = '') {
  return new Set(normalizeText(value).split(' ').filter((word) => word.length > 2 && !STOPWORDS.has(word)));
}

function titleSimilarity(a, b) {
  const left = titleTokens(a); const right = titleTokens(b);
  if (!left.size || !right.size) return 0;
  const intersection = [...left].filter((token) => right.has(token)).length;
  return intersection / new Set([...left, ...right]).size;
}

function canonicalUrl(raw = '') {
  try {
    const url = new URL(decodeXml(raw));
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$|mc_|ref$|output$)/i.test(key)) url.searchParams.delete(key);
    }
    return url.toString();
  } catch { return ''; }
}

function tag(block, names) {
  for (const name of names) {
    const match = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, 'i'));
    if (match) return decodeXml(match[1]).trim();
  }
  return '';
}

function attr(block, pattern, attribute) {
  const match = block.match(pattern);
  if (!match) return '';
  const attrs = match[0];
  const value = attrs.match(new RegExp(`${attribute}=["']([^"']+)["']`, 'i'));
  return value ? decodeXml(value[1]) : '';
}

function parseFeed(xml, feedUrl = '') {
  const blocks = String(xml).match(/<(?:item|entry)\b[\s\S]*?<\/(?:item|entry)>/gi) || [];
  return blocks.map((block) => {
    const atomLink = attr(block, /<link\b[^>]*>/i, 'href');
    const sourceTag = block.match(/<source\b([^>]*)>([\s\S]*?)<\/source>/i);
    const sourceUrl = sourceTag ? (sourceTag[1].match(/url=["']([^"']+)/i)?.[1] || '') : '';
    const image = attr(block, /<(?:media:content|media:thumbnail|enclosure)\b[^>]*>/i, 'url');
    return {
      title: stripHtml(tag(block, ['title'])),
      url: canonicalUrl(tag(block, ['link', 'guid']) || atomLink),
      publishedAt: tag(block, ['pubDate', 'published', 'updated', 'dc:date']),
      description: stripHtml(tag(block, ['description', 'summary', 'content:encoded', 'content'])),
      sourceName: stripHtml(sourceTag?.[2] || ''),
      sourceHomepage: canonicalUrl(sourceUrl),
      image: canonicalUrl(image),
      feedUrl
    };
  }).filter((item) => item.title && item.url);
}

function sourceFromCandidate(item) {
  if (item.sourceName) return item.sourceName.trim();
  try { return new URL(item.sourceHomepage || item.url).hostname.replace(/^www\./, ''); }
  catch { return ''; }
}

function isTrustedSource(item) {
  const haystack = `${sourceFromCandidate(item)} ${item.sourceHomepage || ''} ${item.url || ''}`;
  return TRUSTED_SOURCES.some((pattern) => pattern.test(haystack));
}

function isOfficialSource(sourceName, sourceUrl = '') {
  return OFFICIAL_SOURCES.some((pattern) => pattern.test(`${sourceName} ${sourceUrl}`));
}

function classifyTransfer(text, sourceName = '', sourceUrl = '') {
  if (!TRANSFER_TERMS.test(text)) return null;
  if (isOfficialSource(sourceName, sourceUrl) && CONFIRMED_TERMS.test(text)) return 'confirmed';
  if (NEGOTIATION_TERMS.test(text)) return 'negotiation';
  return 'rumor';
}

function categoryFor(text, transferStatus) {
  if (transferStatus === 'confirmed') return 'Fichajes · Confirmado';
  if (transferStatus === 'negotiation') return 'Fichajes · Negociación';
  if (transferStatus === 'rumor') return 'Fichajes · Rumor';
  if (/lesi(?:ó|o)n|baja|recuperaci(?:ó|o)n|parte m[eé]dico/i.test(text)) return 'Lesiones';
  if (/castilla|cantera|juvenil|academy/i.test(text)) return 'Cantera';
  if (/champions|uefa/i.test(text)) return 'Champions League';
  if (/laliga|liga/i.test(text)) return 'LaLiga';
  if (/declar(?:a|ó|o)|rueda de prensa|entrevista/i.test(text)) return 'Declaraciones';
  if (/partido|previa|cr[oó]nica|resultado|convocatoria/i.test(text)) return 'Partidos';
  return 'Actualidad';
}

function parseDate(value, fallback = new Date()) {
  const date = new Date(value || '');
  return Number.isFinite(date.getTime()) ? date : fallback;
}

function withinLookback(item, now = new Date()) {
  const published = parseDate(item.publishedAt, new Date(0));
  const age = now.getTime() - published.getTime();
  return age >= -15 * 60 * 1000 && age <= LOOKBACK_HOURS * 3600 * 1000;
}

function extractArticle(html = '') {
  const jsonBodies = [];
  for (const match of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const parsed = JSON.parse(decodeXml(match[1]));
      const queue = Array.isArray(parsed) ? parsed : [parsed];
      for (const node of queue.flatMap((entry) => entry?.['@graph'] || entry)) {
        if (node && typeof node.articleBody === 'string') jsonBodies.push(node.articleBody);
      }
    } catch { /* malformed JSON-LD is ignored */ }
  }
  const meta = (name) => {
    const patterns = [
      new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]+content=["']([^"']+)["']`, 'i'),
      new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${name}["']`, 'i')
    ];
    return patterns.map((pattern) => html.match(pattern)?.[1]).find(Boolean) || '';
  };
  const paragraphs = [...html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
    .map((match) => stripHtml(match[1])).filter((text) => text.length >= 45);
  const text = stripHtml(jsonBodies.sort((a, b) => b.length - a.length)[0] || paragraphs.join(' '));
  return {
    text,
    description: stripHtml(meta('description') || meta('og:description')),
    image: canonicalUrl(meta('og:image') || meta('twitter:image')),
    canonical: canonicalUrl(attr(html, /<link\b[^>]*rel=["']canonical["'][^>]*>/i, 'href'))
  };
}

async function fetchText(url, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      redirect: 'follow', signal: controller.signal,
      headers: { 'user-agent': USER_AGENT, accept: 'text/html,application/rss+xml,application/xml;q=0.9,*/*;q=0.7' }
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const type = response.headers.get('content-type') || '';
    const text = await response.text();
    return { text, finalUrl: response.url, type };
  } finally { clearTimeout(timer); }
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length); let cursor = 0;
  async function run() {
    while (cursor < items.length) {
      const index = cursor++;
      try { results[index] = await worker(items[index], index); }
      catch (error) { results[index] = { error: error.message, item: items[index] }; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

function feedsFromEnvironment() {
  const configured = String(process.env.EDITORIAL_FEEDS || '').split(/\r?\n|,/)
    .map((value) => value.trim()).filter(Boolean);
  return [...new Set(configured.length ? configured : DEFAULT_FEEDS)];
}

async function collectCandidates(now = new Date()) {
  const feeds = feedsFromEnvironment();
  const fetched = await mapLimit(feeds, 4, async (feedUrl) => {
    const response = await fetchText(feedUrl);
    return parseFeed(response.text, feedUrl);
  });
  const raw = fetched.flatMap((result) => Array.isArray(result) ? result : []);
  const seen = [];
  for (const item of raw) {
    item.sourceName = sourceFromCandidate(item);
    if (!withinLookback(item, now) || !REAL_MADRID_TERMS.test(`${item.title} ${item.description}`) || !isTrustedSource(item)) continue;
    if (seen.some((other) => other.url === item.url || titleSimilarity(other.title, item.title) >= 0.78)) continue;
    seen.push(item);
  }
  return seen;
}

function readNewsDocument() {
  const raw = fs.existsSync(NEWS_PATH) ? JSON.parse(fs.readFileSync(NEWS_PATH, 'utf8')) : [];
  if (Array.isArray(raw)) return { document: raw, items: raw, key: null };
  for (const key of ['news', 'articles', 'items', 'posts']) {
    if (Array.isArray(raw?.[key])) return { document: raw, items: raw[key], key };
  }
  throw new Error('data/news.json no contiene una lista de noticias compatible.');
}

function existingUrl(item) { return canonicalUrl(item.sourceUrl || item.url || item.link || ''); }
function isDuplicate(candidate, existing) {
  const url = canonicalUrl(candidate.canonical || candidate.url);
  return existing.some((article) => (url && existingUrl(article) === url) || titleSimilarity(candidate.title, article.title || '') >= 0.72);
}

async function enrichCandidates(candidates, existing) {
  const fresh = candidates.filter((candidate) => !isDuplicate(candidate, existing)).slice(0, 20);
  const enriched = await mapLimit(fresh, 4, async (candidate) => {
    const response = await fetchText(candidate.url);
    const page = extractArticle(response.text);
    const sourceText = stripHtml(`${candidate.description} ${page.description} ${page.text}`).slice(0, 12000);
    const sourceUrl = canonicalUrl(page.canonical || response.finalUrl || candidate.url);
    if (sourceText.length < MIN_SOURCE_TEXT) throw new Error('Contenido fuente insuficiente');
    if (!REAL_MADRID_TERMS.test(`${candidate.title} ${sourceText}`)) throw new Error('La noticia no trata principalmente del Real Madrid');
    const sourceName = sourceFromCandidate({ ...candidate, url: sourceUrl });
    if (!isTrustedSource({ ...candidate, url: sourceUrl, sourceName })) throw new Error('Fuente no incluida en la lista fiable');
    const transferStatus = classifyTransfer(`${candidate.title} ${sourceText}`, sourceName, sourceUrl);
    return { ...candidate, sourceName, sourceUrl, sourceText, image: page.image || candidate.image, transferStatus };
  });
  return enriched.filter((result) => result && !result.error);
}

function priority(item, now = new Date()) {
  const ageHours = Math.max(0, (now - parseDate(item.publishedAt, now)) / 3600000);
  let score = Math.max(0, 72 - ageHours);
  if (isOfficialSource(item.sourceName, item.sourceUrl)) score += 30;
  if (item.transferStatus === 'confirmed') score += 26;
  else if (item.transferStatus === 'negotiation') score += 15;
  else if (item.transferStatus === 'rumor') score += 8;
  if (/lesi(?:ó|o)n|comunicado|convocatoria|resultado|champions/i.test(`${item.title} ${item.sourceText}`)) score += 10;
  return score;
}

function selectBalanced(candidates, now = new Date()) {
  const sorted = [...candidates].sort((a, b) => priority(b, now) - priority(a, now));
  const transfers = sorted.filter((item) => item.transferStatus).slice(0, 2);
  const general = sorted.filter((item) => !item.transferStatus).slice(0, 2);
  const selected = [...transfers, ...general];
  for (const item of sorted) {
    if (selected.length >= MAX_ARTICLES) break;
    if (!selected.includes(item)) selected.push(item);
  }
  return selected.slice(0, MAX_ARTICLES).sort((a, b) => priority(b, now) - priority(a, now));
}

function safeJson(text) {
  const clean = String(text).replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  return JSON.parse(clean);
}

async function generateWithGemini(item) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('Falta GEMINI_API_KEY.');
  const category = categoryFor(`${item.title} ${item.sourceText}`, item.transferStatus);
  const transferInstruction = item.transferStatus
    ? `Estado del mercado obligatorio: ${item.transferStatus}. ${item.transferStatus === 'rumor' ? 'El titular y el resumen deben atribuir explícitamente la información a la fuente y no presentarla como un hecho.' : item.transferStatus === 'negotiation' ? 'Describe solo conversaciones u oferta; no afirmes que el fichaje está cerrado.' : 'Solo puedes llamarlo confirmado porque la fuente oficial y el texto aportado lo respaldan.'}`
    : 'No conviertas esta noticia en información de fichajes.';
  const prompt = `Eres el editor de Real Hala Madrid, un medio independiente. Redacta en español una noticia original basada EXCLUSIVAMENTE en la evidencia incluida abajo. No inventes citas, cifras, lesiones, fechas, acuerdos, importes ni contexto. Si un dato no aparece, omítelo. Diferencia hechos, declaraciones y atribuciones. No copies frases largas.\n\n${transferInstruction}\nFuente: ${item.sourceName}\nURL de origen: ${item.sourceUrl}\nTitular de origen: ${item.title}\nFecha de origen: ${parseDate(item.publishedAt).toISOString()}\nCategoría: ${category}\nEvidencia: ${item.sourceText.slice(0, 9000)}\n\nDevuelve solo JSON con title (máx. 110 caracteres), summary (máx. 280), paragraphs (4 a 6 párrafos de 1 a 3 frases) y importance (entero 1-5). Menciona la fuente en el resumen. No incluyas markdown ni enlaces.`;
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent?key=${encodeURIComponent(key)}`;
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const response = await fetch(endpoint, {
      method: 'POST', signal: controller.signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.15, topP: 0.7, maxOutputTokens: 1600, responseMimeType: 'application/json' }
      })
    });
    if (!response.ok) throw new Error(`Gemini HTTP ${response.status}: ${(await response.text()).slice(0, 240)}`);
    const body = await response.json();
    const text = body.candidates?.[0]?.content?.parts?.map((part) => part.text || '').join('') || '';
    const generated = safeJson(text);
    if (!generated.title || !generated.summary || !Array.isArray(generated.paragraphs) || generated.paragraphs.length < 4) {
      throw new Error('Gemini devolvió una estructura incompleta.');
    }
    generated.title = stripHtml(generated.title).slice(0, 110);
    generated.summary = stripHtml(generated.summary).slice(0, 280);
    generated.paragraphs = generated.paragraphs.slice(0, 6).map((paragraph) => stripHtml(paragraph)).filter((paragraph) => paragraph.length >= 40);
    if (generated.paragraphs.length < 4) throw new Error('Gemini no devolvió cuatro párrafos válidos.');
    if (!normalizeText(generated.summary).includes(normalizeText(item.sourceName).split(' ')[0])) {
      generated.summary = `Según ${item.sourceName}, ${generated.summary.charAt(0).toLowerCase()}${generated.summary.slice(1)}`.slice(0, 280);
    }
    if (item.transferStatus === 'rumor' && !/según|informa|apunta|publica|fuente/i.test(`${generated.title} ${generated.summary}`)) {
      generated.title = `Según ${item.sourceName}: ${generated.title}`.slice(0, 110);
    }
    return generated;
  } finally { clearTimeout(timer); }
}

function slugify(value) {
  return normalizeText(value).replace(/ñ/g, 'n').replace(/\s+/g, '-').replace(/^-|-$/g, '').slice(0, 72);
}

function buildArticle(item, generated, existing, now = new Date()) {
  const publishedAt = parseDate(item.publishedAt, now).toISOString();
  const category = categoryFor(`${item.title} ${item.sourceText}`, item.transferStatus);
  const baseSlug = slugify(generated.title) || crypto.createHash('sha1').update(item.sourceUrl).digest('hex').slice(0, 12);
  let slug = baseSlug; let suffix = 2;
  while (existing.some((article) => article.slug === slug)) slug = `${baseSlug}-${suffix++}`;
  const sourceFingerprint = crypto.createHash('sha256').update(`${canonicalUrl(item.sourceUrl)}|${normalizeText(item.title)}`).digest('hex').slice(0, 24);
  return {
    id: `rhm-${sourceFingerprint}`,
    slug,
    status: 'published',
    featured: false,
    category,
    section: item.transferStatus ? 'fichajes' : 'noticias',
    transferStatus: item.transferStatus || null,
    title: generated.title,
    summary: generated.summary,
    excerpt: generated.summary,
    paragraphs: generated.paragraphs,
    content: generated.paragraphs.join('\n\n'),
    source: item.sourceName,
    sourceName: item.sourceName,
    sourceUrl: canonicalUrl(item.sourceUrl),
    sourcePublishedAt: publishedAt,
    publishedAt,
    createdAt: now.toISOString(),
    date: publishedAt,
    image: canonicalUrl(item.image),
    imageUrl: canonicalUrl(item.image),
    importance: Math.min(5, Math.max(1, Number(generated.importance || 3))),
    editorialVersion: 2,
    sourceFingerprint
  };
}

function chooseFeatured(items) {
  const published = items.filter((item) => item.status === 'published');
  if (!published.length) return items;
  const score = (item) => {
    const age = Math.max(0, (Date.now() - parseDate(item.publishedAt || item.date, new Date(0))) / 3600000);
    let value = Number(item.importance || 3) * 12 - Math.min(age, 96);
    if (item.transferStatus === 'confirmed') value += 25;
    if (item.section === 'fichajes' && item.transferStatus === 'rumor') value -= 8;
    if (isOfficialSource(item.sourceName || item.source, item.sourceUrl)) value += 12;
    return value;
  };
  const featured = [...published].sort((a, b) => score(b) - score(a))[0];
  return items.map((item) => ({ ...item, featured: item === featured || (item.id && item.id === featured.id) }));
}

function saveNews(documentInfo, items) {
  const output = documentInfo.key ? { ...documentInfo.document, [documentInfo.key]: items } : items;
  fs.mkdirSync(path.dirname(NEWS_PATH), { recursive: true });
  fs.mkdirSync(path.dirname(PUBLIC_NEWS_PATH), { recursive: true });
  const json = `${JSON.stringify(output, null, 2)}\n`;
  fs.writeFileSync(NEWS_PATH, json);
  fs.writeFileSync(PUBLIC_NEWS_PATH, json);
}

async function run() {
  const now = new Date();
  const documentInfo = readNewsDocument();
  const existing = documentInfo.items;
  const candidates = await collectCandidates(now);
  const enriched = await enrichCandidates(candidates, existing);
  const selected = selectBalanced(enriched, now);
  const created = [];
  for (const item of selected) {
    try {
      const generated = await generateWithGemini(item);
      const article = buildArticle(item, generated, [...existing, ...created], now);
      if (!isDuplicate({ title: article.title, canonical: article.sourceUrl }, [...existing, ...created])) created.push(article);
    } catch (error) {
      console.warn(`Se omite "${item.title}": ${error.message}`);
    }
  }
  const combined = chooseFeatured([...created, ...existing])
    .sort((a, b) => Number(Boolean(b.featured)) - Number(Boolean(a.featured)) || parseDate(b.publishedAt || b.date, new Date(0)) - parseDate(a.publishedAt || a.date, new Date(0)))
    .slice(0, MAX_STORED_ARTICLES);
  // Guardar siempre permite normalizar la noticia destacada en la primera
  // ejecución. Si el contenido ya era idéntico, Git no generará un commit.
  saveNews(documentInfo, combined);
  const report = {
    checkedAt: now.toISOString(), feeds: feedsFromEnvironment().length,
    candidates: candidates.length, verifiedCandidates: enriched.length,
    added: created.length, transferArticles: created.filter((article) => article.section === 'fichajes').length,
    articles: created.map(({ id, title, sourceName, sourceUrl, transferStatus }) => ({ id, title, sourceName, sourceUrl, transferStatus }))
  };
  fs.mkdirSync(path.dirname(RUN_REPORT_PATH), { recursive: true });
  fs.writeFileSync(RUN_REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`Revisión editorial completada: ${created.length} noticias nuevas de ${enriched.length} candidatas verificadas.`);
  return report;
}

module.exports = {
  parseFeed, stripHtml, canonicalUrl, normalizeText, titleSimilarity, classifyTransfer,
  categoryFor, extractArticle, isDuplicate, selectBalanced, buildArticle, chooseFeatured,
  readNewsDocument, saveNews
};

if (require.main === module) {
  run().catch((error) => { console.error(error.stack || error); process.exitCode = 1; });
}
