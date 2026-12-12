#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const DATA_FILES = [path.join(ROOT, 'data', 'news.json'), path.join(ROOT, 'public', 'data', 'news.json')];
const REPORT_FILE = path.join(ROOT, 'data', '.editorial-run.json');

const DEFAULT_FEEDS = [
  'https://e00-marca.uecdn.es/rss/futbol/real-madrid.xml',
  'https://as.com/rss/tags/ultimas_noticias.xml',
  'https://feeds.bbci.co.uk/sport/football/rss.xml'
];

// Canal independiente para ampliar Ãºnicamente la cobertura de fichajes. Los feeds
// generales se mantienen intactos para no alterar la selecciÃ³n de actualidad.
const DEFAULT_TRANSFER_FEEDS = [
  'https://as.com/tag/rss/real_madrid/a',
  'https://www.skysports.com/rss/11854',
  'https://www.espn.com/espn/rss/soccer/news'
];

// Fuente separada de Real Madrid femenino: no altera los canales masculinos.
// El nombre de la fuente identifica inequívocamente al equipo; los artículos
// siguen pasando por las mismas comprobaciones de fecha, texto y procedencia.
const DEFAULT_WOMEN_FEEDS = [
  'https://e00-marca.uecdn.es/rss/futbol/futbol-femenino/primera-division/real-madrid-femenino.xml'
];
const DEFAULT_WOMEN_TRANSFER_FEEDS = [
  'https://e00-marca.uecdn.es/rss/googlenews/futbol/futbol-femenino/primera-division.xml'
];

const DEFAULT_TRUSTED_DOMAINS = [
  'realmadrid.com', 'uefa.com', 'laliga.com', 'rfef.es', 'fifa.com',
  'reuters.com', 'efe.com', 'bbc.com', 'bbc.co.uk', 'espn.com',
  'theathletic.com', 'skysports.com', 'marca.com', 'as.com',
  'mundodeportivo.com', 'sport.es', 'cope.es', 'cadenaser.com'
];

const OFFICIAL_DOMAINS = ['realmadrid.com', 'uefa.com', 'laliga.com', 'rfef.es', 'fifa.com'];
const TRACKING_PARAMS = /^(utm_|fbclid$|gclid$|mc_[ce]id$|mkt_tok$|ref$|referrer$|cmpid$|output$)/i;
const GENERIC_IMAGE = /(logo|brand|avatar|placeholder|default|fallback|sprite|icon|tracking|pixel|blank|generic|site-share)/i;
const PREVIEW_RE = /\b(previa|prÃ³ximo partido|proximo partido|se mide|visita a|recibe a|horario y (?:dÃ³nde|donde) ver|alineaciones probables|posible once|convocatoria para|antes del partido|jornada.*(?:horario|canal))\b/i;
const POST_MATCH_RE = /\b(final|resultado|crÃ³nica|cronica|ganÃ³|gano|empatÃ³|empato|perdiÃ³|perdio|goleada|victoria|derrota|resumen)\b/i;
const REAL_MADRID_RE = /\b(real madrid|madridista|los blancos|bernab[eÃ©]u|valdebebas)\b/i;
const WOMEN_CONTEXT_RE = /\b(real madrid femenin[oa]|equipo femenin[oa]|futbol femenin[oa]|fútbol femenin[oa]|liga f\b|champions femenina|women'?s champions|uwcl|primera divisi[oó]n femenina|real madrid women|madrid women)\b/i;
const WOMEN_MADRID_RE = /\b(real madrid femenin[oa]|real madrid women|madrid women)\b/i;
const TRANSFER_CORE_RE = /\b(fichaj|traspas|transfer|incorpor|refuerzo|salida|venta|cesi[oÃ³]n|cedid|pr[eÃ©]stamo|loan|oferta|offer|negocia|talks?|contactos|acuerdo|deal|firma|sign(?:ing)?|renovaci[oÃ³]n|renew|contrato|contract|cl[aÃ¡]usula|clause|inter[eÃ©]s por|interested in|objetivo de mercado|buy-?back|recompra)\w*/i;
const TRANSFER_EXCLUDE_RE = /\b(mercado de valores|transferencia bancaria|firma de aut[oÃ³]grafos|salida al campo|once titular|convocatoria|parte m[eÃ©]dico)\b/i;
const LOAN_RE = /\b(cesi[oÃ³]n|cedid[oa]|ceder|pr[eÃ©]stamo|loan(?:ed)?|on loan)\b/i;
const INCOMING_RE = /\b(fichar|fichaje|incorpora(?:r|ci[oÃ³]n)?|refuerzo|objetivo|inter[eÃ©]s (?:del|de el) real madrid|llegar(?:Ã­a|ia|Ã¡|a)? al real madrid|rumbo al madrid|regres(?:a|ar|o) al real madrid|volver(?:Ã­a|ia|Ã¡|a)? al real madrid|recompra|buy-?back|real madrid (?:want|target|pursu|consider signing|interested in))\w*/i;
const OUTGOING_RE = /\b(salida|traspaso|venta|abandona(?:r[Ã¡a]?)?|deja(?:r[Ã¡a]?)? (?:el )?real madrid|salir del real madrid|real madrid (?:sell|offload)|leave real madrid|exit from real madrid)\w*/i;
const RENEWAL_RE = /\b(renovaci[oÃ³]n|renueva|ampl[iÃ­]a (?:su )?contrato|nuevo contrato|contract renewal|new contract|extend(?:s|ed)? (?:his|her|the) contract)\b/i;
const NEGOTIATION_RE = /\b(negocia|negociaci[oÃ³]n|conversaciones|contactos|oferta (?:formal|presentada|recibida)|acuerdo verbal|principio de acuerdo|acerca posturas|talks?|negotiations?|formal offer|agreement in principle)\b/i;
const CONFIRMED_RE = /\b(comunicado oficial|oficial(?:mente)?|ha anunciado|anuncia el fichaje|firma hasta|fichaje confirmado|traspaso confirmado|acuerdo definitivo|official announcement|has (?:signed|announced)|deal (?:is )?(?:done|completed)|completed the signing)\b/i;
const WEAK_RUMOR_RE = /\b(podr[iÃ­]a|posible|sondeo|gusta|en la [oÃ³]rbita|vinculado|rumor|seguir[iÃ­]a|estar[iÃ­]a interesado|could|may|possible|linked with|monitoring|considering)\b/i;
const ACTIVE_TRANSFER_RE = /\b(negocia|conversaciones|contactos|oferta|acuerdo|inter[eÃ©]s|pretende|busca|enero|verano|pr[oÃ³]xim[oa] temporada|talks?|offer|agreement|interested|pursuit|january|summer|next season|buy-?back|recompra)\b/i;
const INACTIVE_TRANSFER_RE = /\b(descartad[oa]|rechazad[oa]|cancelad[oa]|se retira|rompe las negociaciones|no fichar[aÃ¡]|closed the door|ruled out|rejected|cancelled|collapsed|talks broke down)\b/i;
const DEFAULT_PRIORITY_TRANSFER_PLAYERS = ['Nico Paz', 'Endrick', 'Jacobo RamÃ³n'];

const STOPWORDS = new Set('a al algo ante bajo con contra de del desde durante e el ella en entre era es esa ese esta este fue ha hasta hay la las lo los mÃ¡s muy ni no o para pero por que se sin sobre su sus un una unos unas y ya real madrid'.split(' '));

function decodeEntities(value = '') {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return String(value)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(x?[0-9a-f]+);/gi, (_, code) => String.fromCodePoint(code[0].toLowerCase() === 'x' ? parseInt(code.slice(1), 16) : parseInt(code, 10)))
    .replace(/&([a-z]+);/gi, (m, name) => named[name.toLowerCase()] ?? m);
}

function stripTags(value = '') {
  return decodeEntities(String(value).replace(/<script\b[\s\S]*?<\/script>/gi, ' ').replace(/<style\b[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ').trim();
}

function escapeRegex(value) { return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function firstTag(block, names) {
  for (const name of names) {
    const match = block.match(new RegExp(`<${escapeRegex(name)}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escapeRegex(name)}>`, 'i'));
    if (match) return decodeEntities(match[1]).trim();
  }
  return '';
}

function attrFromTag(block, tagName, attrName) {
  const re = new RegExp(`<${escapeRegex(tagName)}\\b[^>]*\\b${escapeRegex(attrName)}=["']([^"']+)["'][^>]*>`, 'i');
  return decodeEntities(block.match(re)?.[1] || '').trim();
}

function parseDate(value) {
  const date = new Date(value || '');
  return Number.isFinite(date.getTime()) ? date : null;
}

function parseFeed(xml, feedUrl = '') {
  const sourceName = stripTags(firstTag(xml, ['title'])) || safeHost(feedUrl);
  const blocks = [...String(xml).matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map(match => match[2]);
  return blocks.map(block => {
    const rawLink = firstTag(block, ['link']) || attrFromTag(block, 'link', 'href') || firstTag(block, ['guid', 'id']);
    const enclosure = [...block.matchAll(/<(?:enclosure|media:content|media:thumbnail)\b([^>]*)>/gi)]
      .map(match => ({ url: decodeEntities(match[1].match(/\burl=["']([^"']+)["']/i)?.[1] || ''), type: match[1].match(/\btype=["']([^"']+)["']/i)?.[1] || '' }))
      .find(item => item.url && (!item.type || item.type.startsWith('image/')));
    const descriptionHtml = firstTag(block, ['content:encoded', 'content', 'description', 'summary']);
    const imageFromHtml = descriptionHtml.match(/<img\b[^>]*\bsrc=["']([^"']+)["']/i)?.[1] || '';
    const publishedRaw = firstTag(block, ['pubDate', 'published', 'updated', 'dc:date']);
    const link = absolutizeUrl(rawLink, feedUrl);
    return {
      title: stripTags(firstTag(block, ['title'])),
      sourceUrl: link,
      canonicalUrl: normalizeUrl(link),
      sourceName,
      publishedAt: parseDate(publishedRaw)?.toISOString() || '',
      description: stripTags(descriptionHtml),
      feedImage: absolutizeUrl(enclosure?.url || imageFromHtml, link || feedUrl),
      feedUrl
    };
  }).filter(item => item.title && /^https?:\/\//i.test(item.sourceUrl));
}

function safeHost(value) {
  try { return new URL(value).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; }
}

function domainMatches(host, domain) { return host === domain || host.endsWith(`.${domain}`); }

function getTrustedDomains() {
  const configured = String(process.env.EDITORIAL_TRUSTED_DOMAINS || '').split(/[\s,;]+/).map(value => value.trim().toLowerCase()).filter(Boolean);
  return configured.length ? configured : DEFAULT_TRUSTED_DOMAINS;
}

function sourceIsReliable(url, trustedDomains = getTrustedDomains()) {
  const host = safeHost(url);
  return Boolean(host && trustedDomains.some(domain => domainMatches(host, domain)));
}

function sourceIsOfficial(url) {
  const host = safeHost(url);
  return OFFICIAL_DOMAINS.some(domain => domainMatches(host, domain));
}

function absolutizeUrl(value, base) {
  if (!value) return '';
  try { return new URL(decodeEntities(value), base || undefined).toString(); } catch { return ''; }
}

function normalizeUrl(value) {
  try {
    const url = new URL(value);
    url.hash = '';
    url.hostname = url.hostname.toLowerCase().replace(/^www\./, '');
    for (const key of [...url.searchParams.keys()]) if (TRACKING_PARAMS.test(key)) url.searchParams.delete(key);
    url.pathname = url.pathname.replace(/\/{2,}/g, '/').replace(/\/$/, '') || '/';
    [...url.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b)).forEach(([key]) => {
      const values = url.searchParams.getAll(key); url.searchParams.delete(key); values.forEach(item => url.searchParams.append(key, item));
    });
    return url.toString();
  } catch { return ''; }
}

function textTokens(value) {
  return stripTags(value).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9Ã¡Ã©Ã­Ã³ÃºÃ¼Ã±]+/gi, ' ').split(/\s+/)
    .filter(token => token.length > 2 && !STOPWORDS.has(token));
}

function foldText(value) {
  return stripTags(value).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function getPriorityTransferPlayers() {
  const configured = String(process.env.EDITORIAL_TRANSFER_PRIORITY_PLAYERS || '').split(/[,;\n]+/).map(value => value.trim()).filter(Boolean);
  return configured.length ? configured : DEFAULT_PRIORITY_TRANSFER_PLAYERS;
}

function priorityPlayerMention(value) {
  const folded = ` ${foldText(value)} `;
  return getPriorityTransferPlayers().find(player => folded.includes(` ${foldText(player)} `)) || '';
}

function titleSimilarity(a, b) {
  const aa = new Set(textTokens(a)); const bb = new Set(textTokens(b));
  if (!aa.size || !bb.size) return 0;
  const intersection = [...aa].filter(token => bb.has(token)).length;
  return intersection / Math.min(aa.size, bb.size);
}

function storyFingerprint(value) {
  const tokens = textTokens(value).filter(token => token.length > 3).slice(0, 14).sort();
  return [...new Set(tokens)].join('|');
}

function transferDuplicateKey(candidate) {
  const text = `${candidate.title || ''} ${candidate.description || ''} ${candidate.summary || ''}`;
  const player = priorityPlayerMention(text);
  if (!player) return '';
  const transfer = candidate.transferStatus
    ? { isTransfer: candidate.section === 'fichajes' || Boolean(candidate.transferDirection), transferStatus: candidate.transferStatus, transferDirection: candidate.transferDirection }
    : classifyTransfer(text, candidate.sourceUrl || '');
  if (!transfer.isTransfer || !transfer.transferDirection) return '';
  return `${foldText(player)}|${transfer.transferDirection}|${transfer.transferStatus || 'rumor'}`;
}

function isDuplicate(candidate, existing) {
  const url = normalizeUrl(candidate.canonicalUrl || candidate.sourceUrl);
  const fingerprint = storyFingerprint(`${candidate.title} ${candidate.description || ''}`);
  const transferKey = transferDuplicateKey(candidate);
  const candidateDate = parseDate(candidate.publishedAt || candidate.date);
  return existing.some(item => {
    const itemUrl = normalizeUrl(item.canonicalUrl || item.sourceUrl || item.url);
    if (url && itemUrl && url === itemUrl) return true;
    // Un titular similar del masculino no debe ocultar la noticia femenina.
    const femaleCandidate = candidate.womenDiscovery === true || candidate.team === 'women' || WOMEN_CONTEXT_RE.test(`${candidate.title || ''} ${candidate.description || ''}`);
    const femaleExisting = item.team === 'women' || (item.team !== 'men' && WOMEN_CONTEXT_RE.test(`${item.title || ''} ${item.summary || item.description || ''}`));
    if (femaleCandidate !== femaleExisting) return false;
    if (titleSimilarity(candidate.title, item.title || '') >= 0.72) return true;
    if (transferKey && transferKey === transferDuplicateKey(item)) {
      const itemDate = parseDate(item.publishedAt || item.date);
      if (!candidateDate || !itemDate || Math.abs(candidateDate.getTime() - itemDate.getTime()) <= 72 * 36e5) return true;
    }
    return fingerprint && fingerprint === storyFingerprint(`${item.title || ''} ${item.summary || item.description || ''}`);
  });
}

function extractJsonLd(html) {
  const scripts = [...String(html).matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  const nodes = [];
  const visit = value => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) return value.forEach(visit);
    if (value['@graph']) visit(value['@graph']);
    const type = Array.isArray(value['@type']) ? value['@type'].join(' ') : value['@type'];
    if (/NewsArticle|Article|ReportageNewsArticle/i.test(type || '')) nodes.push(value);
  };
  for (const script of scripts) {
    try { visit(JSON.parse(decodeEntities(script[1]))); } catch { /* malformed publisher data */ }
  }
  return nodes[0] || {};
}

function metaContent(html, key, attribute = 'property') {
  const a = escapeRegex(attribute); const k = escapeRegex(key);
  return decodeEntities(
    html.match(new RegExp(`<meta\\b[^>]*${a}=["']${k}["'][^>]*content=["']([^"']+)["'][^>]*>`, 'i'))?.[1]
    || html.match(new RegExp(`<meta\\b[^>]*content=["']([^"']+)["'][^>]*${a}=["']${k}["'][^>]*>`, 'i'))?.[1]
    || ''
  ).trim();
}

function jsonLdImage(node) {
  const image = node?.image;
  if (typeof image === 'string') return image;
  if (Array.isArray(image)) return typeof image[0] === 'string' ? image[0] : image[0]?.url || image[0]?.contentUrl || '';
  return image?.url || image?.contentUrl || '';
}

function extractArticle(html, pageUrl) {
  const jsonLd = extractJsonLd(html);
  const canonical = attrFromTag(html, 'link', 'href') && /rel=["'][^"']*canonical/i.test(html.match(/<link\b[^>]*rel=["'][^"']*canonical[^>]*>/i)?.[0] || '')
    ? attrFromTag(html.match(/<link\b[^>]*rel=["'][^"']*canonical[^>]*>/i)?.[0] || '', 'link', 'href') : '';
  const ogImage = metaContent(html, 'og:image');
  const ldImage = jsonLdImage(jsonLd);
  const articleHtml = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1] || html;
  const paragraphs = [...articleHtml.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map(match => stripTags(match[1])).filter(text => text.length >= 45).slice(0, 35);
  const articleBody = stripTags(jsonLd.articleBody || paragraphs.join('\n'));
  const description = stripTags(jsonLd.description || metaContent(html, 'og:description') || metaContent(html, 'description', 'name'));
  const headline = stripTags(jsonLd.headline || metaContent(html, 'og:title') || firstTag(html, ['title']));
  const publishedAt = parseDate(jsonLd.datePublished || metaContent(html, 'article:published_time'))?.toISOString() || '';
  const modifiedAt = parseDate(jsonLd.dateModified || metaContent(html, 'article:modified_time'))?.toISOString() || '';
  const image = absolutizeUrl(ldImage || ogImage, pageUrl);
  return {
    headline, description, articleBody, paragraphs,
    canonicalUrl: normalizeUrl(absolutizeUrl(canonical || jsonLd.mainEntityOfPage?.['@id'] || jsonLd.mainEntityOfPage || pageUrl, pageUrl)),
    publishedAt, modifiedAt,
    image,
    imageEvidence: ldImage ? 'newsArticle' : ogImage ? 'og' : '',
    imageAlt: stripTags(jsonLd.image?.caption || metaContent(html, 'og:image:alt')),
    eventStart: jsonLd.event?.startDate || jsonLd.startDate || ''
  };
}

function validateImage({ url, sourceUrl, evidence = '', alt = '', title = '' }) {
  if (!url || !/^https:\/\//i.test(url)) return { valid: false, reason: 'missing-or-insecure' };
  let parsed;
  try { parsed = new URL(url); } catch { return { valid: false, reason: 'invalid-url' }; }
  if (GENERIC_IMAGE.test(`${parsed.pathname} ${alt}`)) return { valid: false, reason: 'generic-image' };
  if (!['newsArticle', 'og', 'rssMedia'].includes(evidence)) return { valid: false, reason: 'unverified-provenance' };
  const sourceHost = safeHost(sourceUrl); const imageHost = safeHost(url);
  const samePublisher = sourceHost && imageHost && (sourceHost === imageHost || sourceHost.split('.').slice(-2).join('.') === imageHost.split('.').slice(-2).join('.'));
  const publisherCdn = /(^|\.)(uecdn|prisa|akamai|cloudfront|imgix|marca|as|bbci|espncdn|realmadrid|mundodeportivo|sport)\./i.test(imageHost);
  if (!samePublisher && !publisherCdn) return { valid: false, reason: 'unrelated-host' };
  const evidenceText = `${parsed.pathname} ${alt}`.toLowerCase();
  const titleNames = textTokens(title).filter(token => token.length >= 5);
  return { valid: true, reason: titleNames.some(token => evidenceText.includes(token)) ? 'entity-match' : 'article-owned' };
}

function classifyTransfer(input, sourceUrl = '') {
  const leadText = stripTags(typeof input === 'string' ? input : `${input.title || ''} ${input.description || ''}`);
  const text = stripTags(typeof input === 'string' ? input : `${leadText} ${input.articleBody || ''}`);
  if (!TRANSFER_CORE_RE.test(text) || TRANSFER_EXCLUDE_RE.test(text)) return { isTransfer: false, transferStatus: null, transferDirection: null, strength: 0 };
  const detectDirection = value => RENEWAL_RE.test(value) ? 'renewal' : LOAN_RE.test(value) ? 'loan' : INCOMING_RE.test(value) ? 'incoming' : OUTGOING_RE.test(value) ? 'outgoing' : null;
  const direction = detectDirection(leadText) || detectDirection(text);
  // Generic mentions of contracts or operations are not evidence of a transfer.
  // Keep them in current news rather than rejecting them as ambiguous transfers.
  if (!direction) return { isTransfer: false, transferStatus: null, transferDirection: null, strength: 0 };
  const hasNegotiation = NEGOTIATION_RE.test(text);
  const officialEvidence = sourceIsOfficial(sourceUrl) || /\b(seg[uÃº]n (?:un )?comunicado oficial|el club (?:lo )?ha anunciado oficialmente|realmadrid\.com (?:ha )?anunci)/i.test(text);
  let status = officialEvidence && CONFIRMED_RE.test(text) ? 'confirmed' : hasNegotiation ? 'negotiation' : 'rumor';
  const strength = status === 'confirmed' ? 3 : status === 'negotiation' ? 2 : WEAK_RUMOR_RE.test(text) ? 1 : 1.5;
  return { isTransfer: true, transferStatus: status, transferDirection: direction, strength, officialEvidence };
}

function isActiveTransferStory(candidate, transfer = classifyTransfer(candidate, candidate.sourceUrl || '')) {
  const text = stripTags(`${candidate.title || ''} ${candidate.description || ''} ${candidate.articleBody || ''}`);
  if (!transfer.isTransfer || INACTIVE_TRANSFER_RE.test(text)) return false;
  if (transfer.transferStatus === 'confirmed') return true;
  return transfer.transferStatus === 'negotiation' || ACTIVE_TRANSFER_RE.test(text);
}

function flattenFixtures(value, output = []) {
  if (!value || typeof value !== 'object') return output;
  if (Array.isArray(value)) { value.forEach(item => flattenFixtures(item, output)); return output; }
  const date = value.date || value.startDate || value.start || value.kickoff || value.utcDate;
  const state = String(value.status || value.state || '').toLowerCase();
  const home = value.homeTeam?.name || value.home?.name || value.homeTeam || value.home || '';
  const away = value.awayTeam?.name || value.away?.name || value.awayTeam || value.away || '';
  if (date && (home || away) && /finished|final|completed|ft|terminado/.test(state)) output.push({ date, home: String(home), away: String(away), status: state });
  Object.values(value).forEach(item => { if (item && typeof item === 'object') flattenFixtures(item, output); });
  return output;
}

function loadFinishedFixtures(root = ROOT) {
  const candidates = [path.join(root, 'data', 'sports.json'), path.join(root, 'public', 'data', 'sports.json'), path.join(root, 'data', 'matches.json'), path.join(root, 'public', 'data', 'matches.json')];
  for (const file of candidates) {
    try { if (fs.existsSync(file)) return flattenFixtures(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { /* keep looking */ }
  }
  return [];
}

function isStalePreview(candidate, now = new Date(), finishedFixtures = []) {
  const text = `${candidate.title || ''} ${candidate.description || ''} ${candidate.articleBody || ''}`;
  if (!PREVIEW_RE.test(text) || POST_MATCH_RE.test(text)) return false;
  const explicitStart = parseDate(candidate.eventStart);
  if (explicitStart && explicitStart.getTime() <= now.getTime() - 90 * 60 * 1000) return true;
  const normalizedText = stripTags(text).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const finished = finishedFixtures.some(fixture => {
    const when = parseDate(fixture.date); if (!when || when > now) return false;
    const teams = `${fixture.home} ${fixture.away}`.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const opponentTokens = textTokens(teams).filter(token => !['real', 'madrid', 'club', 'deportivo', 'futbol'].includes(token));
    return opponentTokens.some(token => normalizedText.includes(token));
  });
  if (finished) return true;
  const published = parseDate(candidate.publishedAt);
  return Boolean(published && now.getTime() - published.getTime() > 18 * 60 * 60 * 1000);
}

function candidateScore(candidate) {
  const ageHours = Math.max(0, (Date.now() - (parseDate(candidate.publishedAt)?.getTime() || Date.now())) / 36e5);
  let score = Math.max(0, 36 - ageHours);
  if (candidate.section === 'fichajes') {
    score += Math.max(0, 14 - ageHours / 12);
    score += candidate.transferStatus === 'confirmed' ? 18 : candidate.transferStatus === 'negotiation' ? 10 : 4;
    if (priorityPlayerMention(`${candidate.title || ''} ${candidate.description || ''}`)) score += 12;
  }
  if (candidate.image) score += 3;
  if (sourceIsOfficial(candidate.sourceUrl)) score += 8;
  score += Math.min(8, Math.floor((candidate.articleBody || '').length / 800));
  return score;
}

function evaluateCandidate(candidate, options = {}) {
  const now = options.now || new Date();
  const lookbackHours = Number(options.lookbackHours || process.env.NEWS_LOOKBACK_HOURS || 72);
  const transferLookbackHours = Number(options.transferLookbackHours || process.env.TRANSFER_LOOKBACK_HOURS || 7 * 24);
  const activeTransferLookbackHours = Number(options.activeTransferLookbackHours || process.env.ACTIVE_TRANSFER_LOOKBACK_HOURS || 14 * 24);
  const minSourceText = Number(options.minSourceText || process.env.MIN_SOURCE_TEXT || 500);
  const mergedText = `${candidate.title || ''} ${candidate.description || ''} ${candidate.articleBody || ''}`;
  if (!sourceIsReliable(candidate.sourceUrl, options.trustedDomains)) return { accepted: false, reason: 'untrusted-source' };
  if (!REAL_MADRID_RE.test(mergedText) && !candidate.womenDiscovery) return { accepted: false, reason: 'not-real-madrid' };
  // Una noticia de la sección femenina debe proceder del RSS específico o
  // contener una referencia explícita al equipo; no inferir género del nombre.
  const womensStory = candidate.womenDiscovery === true || WOMEN_CONTEXT_RE.test(`${candidate.title || ''} ${candidate.description || ''}`);
  if (candidate.womenDiscovery && ![...parseWomenFeedConfig(), ...parseWomenTransferFeedConfig()].includes(candidate.feedUrl)) return { accepted: false, reason: 'untrusted-women-feed' };
  if (candidate.womenGeneralFeed && !(REAL_MADRID_RE.test(mergedText) && WOMEN_CONTEXT_RE.test(mergedText))) return { accepted: false, reason: 'not-real-madrid-women' };
  const published = parseDate(candidate.publishedAt);
  if (!published || published > new Date(now.getTime() + 2 * 36e5)) return { accepted: false, reason: 'stale-or-invalid-date' };
  if (stripTags(`${candidate.description || ''} ${candidate.articleBody || ''}`).length < minSourceText) return { accepted: false, reason: 'insufficient-source-text' };
  if (isStalePreview(candidate, now, options.finishedFixtures || [])) return { accepted: false, reason: 'finished-match-preview' };
  const transfer = womensStory ? classifyWomenTransfer(candidate) : classifyTransfer(candidate, candidate.sourceUrl);
  if (candidate.transferDiscovery && !transfer.isTransfer) return { accepted: false, reason: 'not-transfer' };
  const ageHours = Math.max(0, (now.getTime() - published.getTime()) / 36e5);
  if (transfer.isTransfer) {
    if (!transfer.transferDirection) return { accepted: false, reason: 'ambiguous-transfer-direction' };
    const headlineEvidence = `${candidate.title || ''} ${candidate.description || ''}`;
    if (!TRANSFER_CORE_RE.test(headlineEvidence) && !priorityPlayerMention(candidate.title || '')) return { accepted: false, reason: 'buried-transfer-mention' };
    if (ageHours > activeTransferLookbackHours || (ageHours > transferLookbackHours && !isActiveTransferStory(candidate, transfer))) {
      return { accepted: false, reason: 'stale-transfer' };
    }
  } else if (ageHours > lookbackHours) {
    return { accepted: false, reason: 'stale-or-invalid-date' };
  }
  const imageCheck = validateImage({ url: candidate.image, sourceUrl: candidate.sourceUrl, evidence: candidate.imageEvidence, alt: candidate.imageAlt, title: candidate.title });
  const evaluated = {
    ...candidate,
    image: imageCheck.valid ? candidate.image : '',
    imageAlt: imageCheck.valid ? candidate.imageAlt || candidate.title : '',
    imageReason: imageCheck.reason,
    section: transfer.isTransfer ? 'fichajes' : 'noticias',
    ...(womensStory ? { team: 'women' } : {}),
    transferStatus: transfer.transferStatus,
    transferDirection: transfer.transferDirection,
    transferStrength: transfer.strength,
    qualityFlags: ['reliable-source', 'current', ...(transfer.isTransfer ? ['transfer-window-verified'] : []), 'not-stale-preview', imageCheck.valid ? 'related-image' : 'no-safe-image']
  };
  evaluated.score = candidateScore(evaluated);
  return { accepted: true, candidate: evaluated };
}

function classifyWomenTransfer(candidate) {
  const text = `${candidate.title || ''} ${candidate.description || ''}`;
  const base = classifyTransfer(candidate, candidate.sourceUrl);
  if (base.isTransfer) return base;
  const folded = foldText(text);
  // Mantener una distinción explícita entre rumores, negociaciones y anuncios.
  const renewal = /\b(renueva|renovacion|amplia contrato)\b/.test(folded);
  const loan = /\b(cedida|cesion|prestamo)\b/.test(folded);
  const incoming = /\b(ficha|ficho|fichaje|incorpora|incorporacion|refuerzo|llega al real madrid)\b/.test(folded);
  const outgoing = /\b(sale del real madrid|abandona el real madrid|deja el real madrid|traspaso|salida)\b/.test(folded);
  const direction = renewal ? 'renewal' : loan ? 'loan' : incoming ? 'incoming' : outgoing ? 'outgoing' : null;
  if (!direction) return base;
  const status = sourceIsOfficial(candidate.sourceUrl) && /\b(oficial|comunicado|anuncia|confirma)\b/.test(folded)
    ? 'confirmed' : /\b(negocia|negociacion|oferta|contactos)\b/.test(folded) ? 'negotiation' : 'rumor';
  return { isTransfer: true, transferStatus: status, transferDirection: direction, strength: status === 'confirmed' ? 3 : 1.5 };
}

function selectCandidates(candidates, limit = 4) {
  const unique = [];
  for (const candidate of [...candidates].sort((a, b) => candidateScore(b) - candidateScore(a))) {
    if (!isDuplicate(candidate, unique)) unique.push(candidate);
  }
  const transfers = unique.filter(item => item.section === 'fichajes').slice(0, Math.min(2, limit));
  const news = unique.filter(item => item.section !== 'fichajes');
  const selected = [...transfers, ...news.slice(0, Math.max(0, limit - transfers.length))];
  if (selected.length < limit) selected.push(...unique.filter(item => !selected.includes(item)).slice(0, limit - selected.length));
  return selected.sort((a, b) => candidateScore(b) - candidateScore(a));
}

function selectCandidatesWithWomen(candidates, limit = 4) {
  // La selección masculina permanece exactamente igual si no existen noticias
  // femeninas contrastadas. Reservamos como máximo una plaza cuando sí existen.
  if (!candidates.some(item => item.team === 'women') || limit <= 0) return selectCandidates(candidates, limit);
  const female = candidates.filter(item => item.team === 'women');
  const femaleNews = selectCandidates(female.filter(item => item.section !== 'fichajes'), 1);
  const femaleTransfers = selectCandidates(female.filter(item => item.section === 'fichajes'), 1);
  const women = selectCandidates([...femaleNews, ...femaleTransfers], Math.min(2, limit));
  const other = selectCandidates(candidates.filter(item => item.team !== 'women'), limit - women.length);
  return [...women, ...other].sort((a, b) => candidateScore(b) - candidateScore(a));
}

function slugify(value) {
  return stripTags(value).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'noticia';
}

function hash(value) { return crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 10); }

function cleanDraft(value, candidate) {
  const title = stripTags(value?.title || candidate.title).replace(/\s+/g, ' ').slice(0, 135);
  const summary = stripTags(value?.summary || candidate.description).replace(/\s+/g, ' ').slice(0, 280);
  const rawParagraphs = Array.isArray(value?.paragraphs) ? value.paragraphs : candidate.paragraphs;
  const paragraphs = (rawParagraphs || []).map(stripTags).filter(text => text.length >= 45).slice(0, 6);
  if (!paragraphs.length && candidate.articleBody) paragraphs.push(...candidate.articleBody.match(/.{1,650}(?:\s|$)/g)?.map(stripTags).filter(Boolean).slice(0, 4) || []);
  return { title, summary, paragraphs };
}

async function generateDraft(candidate, fetchImpl = global.fetch) {
  const apiKey = process.env.GEMINI_API_KEY;
  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  if (!apiKey || typeof fetchImpl !== 'function') return cleanDraft({}, candidate);
  const transferRules = candidate.section === 'fichajes'
    ? `\nDirecciÃ³n de la operaciÃ³n: ${candidate.transferDirection}. Distingue claramente entre incorporaciÃ³n, salida, cesiÃ³n o renovaciÃ³n. Atribuye el dato a ${candidate.sourceName} y no conviertas interÃ©s, contactos u oferta en acuerdo. No aÃ±adas otros clubes, fechas, cifras ni condiciones que no figuren en la fuente.`
    : '';
  const prompt = `Redacta una noticia breve en espaÃ±ol para Real Hala Madrid usando EXCLUSIVAMENTE los hechos del texto fuente. Devuelve solo JSON con {"title":string,"summary":string,"paragraphs":string[]}. Titular atractivo pero exacto; sin inventar cifras, citas, acuerdos ni confirmaciones. Si es un rumor, debe decirlo. Si es negociaciÃ³n, no la presentes como cerrada. Fuente: ${candidate.sourceName}\nURL: ${candidate.sourceUrl}\nSecciÃ³n: ${candidate.section}\nEstado fichaje: ${candidate.transferStatus || 'no aplica'}${transferRules}\nTexto fuente:\n${candidate.articleBody.slice(0, 12000)}`;
  try {
    const response = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { temperature: 0.2, responseMimeType: 'application/json' } })
    });
    if (!response.ok) throw new Error(`Gemini HTTP ${response.status}`);
    const payload = await response.json();
    const text = payload?.candidates?.[0]?.content?.parts?.map(part => part.text || '').join('') || '';
    return cleanDraft(JSON.parse(text.replace(/^```json\s*|\s*```$/g, '')), candidate);
  } catch (error) {
    console.warn(`Gemini no pudo redactar ${candidate.sourceUrl}: ${error.message}. Se conserva una versiÃ³n extractiva.`);
    return cleanDraft({}, candidate);
  }
}

function createArticle(candidate, draft, now = new Date()) {
  const clean = cleanDraft(draft, candidate);
  const slug = slugify(clean.title);
  return {
    id: `editorial-${hash(candidate.canonicalUrl || candidate.sourceUrl)}`,
    slug, title: clean.title, summary: clean.summary, paragraphs: clean.paragraphs,
    category: candidate.section === 'fichajes' ? 'Fichajes' : 'Noticias',
    section: candidate.section,
    ...(candidate.team === 'women' ? { team: 'women' } : {}),
    transferStatus: candidate.section === 'fichajes' ? candidate.transferStatus : null,
    transferDirection: candidate.section === 'fichajes' ? candidate.transferDirection : null,
    status: 'published', featured: false,
    date: candidate.publishedAt || now.toISOString(), publishedAt: candidate.publishedAt || now.toISOString(),
    sourceName: candidate.sourceName, sourceUrl: candidate.sourceUrl, canonicalUrl: candidate.canonicalUrl || normalizeUrl(candidate.sourceUrl),
    image: candidate.image || '', imageAlt: candidate.image ? candidate.imageAlt || clean.title : '', imageSourceUrl: candidate.image ? candidate.sourceUrl : '',
    qualityFlags: candidate.qualityFlags || []
  };
}

function ensureFeatured(items) {
  const published = items.filter(item => item.status === 'published');
  items.forEach(item => { item.featured = false; });
  if (!published.length) return items;
  const ranked = [...published].sort((a, b) => {
    const aWeak = a.section === 'fichajes' && a.transferStatus === 'rumor';
    const bWeak = b.section === 'fichajes' && b.transferStatus === 'rumor';
    if (aWeak !== bWeak) return aWeak ? 1 : -1;
    return (parseDate(b.publishedAt || b.date)?.getTime() || 0) - (parseDate(a.publishedAt || a.date)?.getTime() || 0);
  });
  ranked[0].featured = true;
  return items;
}

function unpackNews(raw) {
  if (Array.isArray(raw)) return { items: raw, wrap: items => items };
  for (const key of ['news', 'articles', 'items', 'posts']) if (Array.isArray(raw?.[key])) return { items: raw[key], wrap: items => ({ ...raw, [key]: items, updatedAt: new Date().toISOString() }) };
  return { items: [], wrap: items => items };
}

function readExisting() {
  for (const file of DATA_FILES) {
    try { if (fs.existsSync(file)) { const raw = JSON.parse(fs.readFileSync(file, 'utf8')); return { ...unpackNews(raw), sourceFile: file }; } } catch (error) { throw new Error(`No se puede leer ${file}: ${error.message}`); }
  }
  return { items: [], wrap: items => items, sourceFile: DATA_FILES[0] };
}

function parseFeedConfig() {
  const raw = String(process.env.EDITORIAL_FEEDS || '').trim();
  if (!raw) return DEFAULT_FEEDS;
  try { const parsed = JSON.parse(raw); if (Array.isArray(parsed)) return parsed.filter(Boolean); } catch { /* plain list */ }
  return raw.split(/[\n,;]+/).map(value => value.trim()).filter(Boolean);
}

function parseTransferFeedConfig() {
  const raw = String(process.env.EDITORIAL_TRANSFER_FEEDS || '').trim();
  if (!raw) return DEFAULT_TRANSFER_FEEDS;
  try { const parsed = JSON.parse(raw); if (Array.isArray(parsed)) return parsed.filter(Boolean); } catch { /* plain list */ }
  return raw.split(/[\n,;]+/).map(value => value.trim()).filter(Boolean);
}

function parseWomenFeedConfig() {
  const raw = String(process.env.EDITORIAL_WOMEN_FEEDS || '').trim();
  if (!raw) return DEFAULT_WOMEN_FEEDS;
  try { const parsed = JSON.parse(raw); if (Array.isArray(parsed)) return parsed.filter(Boolean); } catch { /* lista simple */ }
  return raw.split(/[\n,;]+/).map(value => value.trim()).filter(Boolean);
}
function parseWomenTransferFeedConfig() {
  const raw = String(process.env.EDITORIAL_WOMEN_TRANSFER_FEEDS || '').trim();
  if (!raw) return DEFAULT_WOMEN_TRANSFER_FEEDS;
  try { const parsed = JSON.parse(raw); if (Array.isArray(parsed)) return parsed.filter(Boolean); } catch { /* lista simple */ }
  return raw.split(/[\n,;]+/).map(value => value.trim()).filter(Boolean);
}

async function fetchText(url, fetchImpl = global.fetch, timeoutMs = 15000) {
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { headers: { 'user-agent': 'RealHalaMadridBot/2.0 (+independent news aggregator)', accept: 'text/html,application/rss+xml,application/xml;q=0.9,*/*;q=0.5' }, redirect: 'follow', signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.text();
  } finally { clearTimeout(timer); }
}

async function mapLimited(values, limit, mapper) {
  const results = new Array(values.length); let index = 0;
  async function worker() { while (index < values.length) { const current = index++; try { results[current] = await mapper(values[current], current); } catch (error) { results[current] = { error }; } } }
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, worker));
  return results;
}

async function hydrateFeedItems(feedItems, fetchImpl, limit = 80, extra = {}) {
  const uniqueUrls = [...new Map(feedItems.map(item => [normalizeUrl(item.sourceUrl), item])).values()];
  const pages = await mapLimited(uniqueUrls.slice(0, limit), 6, async item => {
    const html = await fetchText(item.sourceUrl, fetchImpl);
    const article = extractArticle(html, item.sourceUrl);
    const image = article.image || item.feedImage;
    return {
      ...item,
      ...extra,
      title: article.headline || item.title,
      description: article.description || item.description,
      articleBody: article.articleBody,
      paragraphs: article.paragraphs,
      canonicalUrl: article.canonicalUrl || item.canonicalUrl,
      publishedAt: article.publishedAt || item.publishedAt,
      modifiedAt: article.modifiedAt,
      image,
      imageEvidence: article.image ? article.imageEvidence : item.feedImage ? 'rssMedia' : '',
      imageAlt: article.imageAlt,
      eventStart: article.eventStart
    };
  });
  return pages.filter(result => result && !result.error);
}

async function collectCandidates(fetchImpl = global.fetch) {
  const [feedResults, transferFeedResults, womenFeedResults, womenTransferFeedResults] = await Promise.all([
    mapLimited(parseFeedConfig(), 4, async feedUrl => parseFeed(await fetchText(feedUrl, fetchImpl), feedUrl)),
    mapLimited(parseTransferFeedConfig(), 3, async feedUrl => parseFeed(await fetchText(feedUrl, fetchImpl), feedUrl)),
    mapLimited(parseWomenFeedConfig(), 2, async feedUrl => parseFeed(await fetchText(feedUrl, fetchImpl), feedUrl)),
    mapLimited(parseWomenTransferFeedConfig(), 2, async feedUrl => parseFeed(await fetchText(feedUrl, fetchImpl), feedUrl))
  ]);
  const feedItems = feedResults.flatMap(result => Array.isArray(result) ? result : []);
  const transferFeedItems = transferFeedResults.flatMap(result => Array.isArray(result) ? result : [])
    .filter(item => TRANSFER_CORE_RE.test(`${item.title || ''} ${item.description || ''}`) || priorityPlayerMention(`${item.title || ''} ${item.description || ''}`));
  const womenFeedItems = womenFeedResults.flatMap(result => Array.isArray(result) ? result : []);
  const womenTransferFeedItems = womenTransferFeedResults.flatMap(result => Array.isArray(result) ? result : [])
    .filter(item => WOMEN_CONTEXT_RE.test(`${item.title || ''} ${item.description || ''}`) && TRANSFER_CORE_RE.test(`${item.title || ''} ${item.description || ''}`));
  const [generalPages, transferPages, womenPages] = await Promise.all([
    hydrateFeedItems(feedItems, fetchImpl, 80),
    hydrateFeedItems(transferFeedItems, fetchImpl, 80, { transferDiscovery: true }),
    hydrateFeedItems([...womenFeedItems, ...womenTransferFeedItems], fetchImpl, 80, { womenDiscovery: true })
  ]);
  // Un RSS general de Liga F sólo se admite si el artículo menciona al Madrid femenino.
  for (const item of womenPages) if (parseWomenTransferFeedConfig().includes(item.feedUrl)) item.womenGeneralFeed = true;
  // Si aparece en ambos canales, conservar la atribución explícita femenina.
  return [...new Map([...generalPages, ...transferPages, ...womenPages].map(item => [normalizeUrl(item.canonicalUrl || item.sourceUrl), item])).values()];
}

async function main() {
  const startedAt = new Date(); const maxArticles = Math.min(4, Math.max(0, Number(process.env.MAX_ARTICLES_PER_RUN || 4)));
  const existingState = readExisting(); const existing = existingState.items;
  const finishedFixtures = loadFinishedFixtures();
  const rawCandidates = await collectCandidates();
  const rejected = {};
  const accepted = [];
  for (const candidate of rawCandidates) {
    if (isDuplicate(candidate, [...existing, ...accepted])) { rejected.duplicate = (rejected.duplicate || 0) + 1; continue; }
    const result = evaluateCandidate(candidate, { finishedFixtures });
    if (!result.accepted) { rejected[result.reason] = (rejected[result.reason] || 0) + 1; continue; }
    accepted.push(result.candidate);
  }
  const selected = selectCandidatesWithWomen(accepted, maxArticles);
  const additions = [];
  for (const candidate of selected) additions.push(createArticle(candidate, await generateDraft(candidate), startedAt));
  const maxStored = Math.max(20, Number(process.env.MAX_STORED_ARTICLES || 160));
  const merged = ensureFeatured([...additions, ...existing].sort((a, b) => (parseDate(b.publishedAt || b.date)?.getTime() || 0) - (parseDate(a.publishedAt || a.date)?.getTime() || 0)).slice(0, maxStored));
  for (const file of DATA_FILES) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(existingState.wrap(merged), null, 2)}\n`);
  }
  const report = {
    startedAt: startedAt.toISOString(), candidates: rawCandidates.length, verified: accepted.length,
    added: additions.length, transferArticles: additions.filter(item => item.section === 'fichajes').length,
    womenArticles: additions.filter(item => item.team === 'women').length,
    stalePreviewsRejected: rejected['finished-match-preview'] || 0, unsafeImagesRemoved: accepted.filter(item => !item.image).length,
    rejected, articles: additions.map(item => ({ id: item.id, title: item.title, section: item.section, team: item.team || 'men', transferStatus: item.transferStatus, sourceUrl: item.sourceUrl }))
  };
  fs.mkdirSync(path.dirname(REPORT_FILE), { recursive: true });
  fs.writeFileSync(REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`RevisiÃ³n editorial completada: ${report.added} noticias nuevas de ${report.candidates} candidatas; ${report.transferArticles} de fichajes; ${report.stalePreviewsRejected} previas caducadas rechazadas.`);
}

module.exports = {
  parseFeed, normalizeUrl, titleSimilarity, isDuplicate, extractArticle, validateImage,
  sourceIsReliable, classifyTransfer, isActiveTransferStory, isStalePreview, evaluateCandidate, selectCandidates,
  createArticle, ensureFeatured, flattenFixtures, unpackNews, cleanDraft,
  getPriorityTransferPlayers, priorityPlayerMention, transferDuplicateKey,
  selectCandidatesWithWomen, classifyWomenTransfer, collectCandidates, parseWomenFeedConfig, parseWomenTransferFeedConfig
};

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
