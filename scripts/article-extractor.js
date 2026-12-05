'use strict';

const net = require('node:net');

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_BYTES = 2_500_000;
const DEFAULT_MAX_TEXT_CHARS = 14_000;
const USER_AGENT = process.env.ARTICLE_USER_AGENT ||
  'Mozilla/5.0 (compatible; RealHalaMadridBot/1.0; +https://github.com/josesnv11-ux/realhalamadrid)';

const BLOCKED_TEXT = [
  /captcha/i,
  /access denied/i,
  /verify (?:that )?you are human/i,
  /enable javascript and cookies/i,
  /suscr[ií]bete para continuar/i,
  /contenido exclusivo para suscriptores/i,
];

function decodeEntities(value = '') {
  const named = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    ndash: '–', mdash: '—', hellip: '…', laquo: '«', raquo: '»',
  };
  return String(value)
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (match, name) => named[name.toLowerCase()] ?? match);
}

function stripTags(html = '') {
  return decodeEntities(String(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' '));
}

function cleanText(value = '') {
  return stripTags(value)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function safeJsonParse(value) {
  try { return JSON.parse(value); } catch { return null; }
}

function isPrivateHostname(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (net.isIP(host)) {
    if (host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) return true;
    const octets = host.split('.').map(Number);
    if (octets.length === 4) {
      return octets[0] === 10 || octets[0] === 127 ||
        (octets[0] === 169 && octets[1] === 254) ||
        (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
        (octets[0] === 192 && octets[1] === 168) || octets[0] === 0;
    }
  }
  return false;
}

function normalizeUrl(value, base) {
  try {
    const url = new URL(String(value || '').trim(), base);
    if (!['http:', 'https:'].includes(url.protocol) || isPrivateHostname(url.hostname)) return null;
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|gclid$|fbclid$|mc_)/i.test(key)) url.searchParams.delete(key);
    }
    return url.href;
  } catch {
    return null;
  }
}

function isGoogleNewsUrl(value) {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === 'news.google.com' || host.endsWith('.news.google.com');
  } catch {
    return false;
  }
}

function publisherHost(value) {
  try { return new URL(value).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; }
}

function isLikelyArticleUrl(value, preferredHost = '') {
  const normalized = normalizeUrl(value);
  if (!normalized || isGoogleNewsUrl(normalized)) return false;
  const url = new URL(normalized);
  if (/\.(?:jpg|jpeg|png|gif|webp|svg|css|js|xml|json|mp4|mp3)(?:$|\?)/i.test(url.pathname)) return false;
  if (/google\.(?:com|es)$/.test(url.hostname) || /gstatic\.com$/.test(url.hostname)) return false;
  if (preferredHost && publisherHost(normalized).endsWith(preferredHost)) return true;
  return url.pathname.split('/').filter(Boolean).length >= 2;
}

async function readLimitedBody(response, maxBytes) {
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared && declared > maxBytes) throw new Error(`Respuesta demasiado grande (${declared} bytes)`);
  if (!response.body?.getReader) {
    const text = await response.text();
    if (Buffer.byteLength(text) > maxBytes) throw new Error(`Respuesta superior a ${maxBytes} bytes`);
    return text;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel();
      throw new Error(`Respuesta superior a ${maxBytes} bytes`);
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

async function fetchHtml(url, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('Se necesita Node.js 18 o posterior (fetch no disponible)');
  let current = normalizeUrl(url);
  if (!current) throw new Error('URL no válida o no pública');
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes || DEFAULT_MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? 5;

  for (let redirects = 0; redirects <= maxRedirects; redirects += 1) {
    const response = await fetchImpl(current, {
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'user-agent': USER_AGENT,
        accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
        'accept-language': 'es-ES,es;q=0.9,en;q=0.5',
        'cache-control': 'no-cache',
      },
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const next = normalizeUrl(response.headers.get('location'), current);
      if (!next) throw new Error('Redirección a una URL no válida');
      current = next;
      continue;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const type = response.headers.get('content-type') || '';
    if (type && !/(?:text\/html|application\/xhtml\+xml|text\/plain)/i.test(type)) {
      throw new Error(`Tipo de contenido no compatible: ${type}`);
    }
    return {
      html: await readLimitedBody(response, maxBytes),
      url: normalizeUrl(response.url || current) || current,
      status: response.status,
      contentType: type,
    };
  }
  throw new Error(`Demasiadas redirecciones (>${maxRedirects})`);
}

function decodeGoogleNewsToken(url) {
  try {
    const pathParts = new URL(url).pathname.split('/').filter(Boolean);
    const token = pathParts[pathParts.length - 1];
    if (!token || token.length < 20) return null;
    const padded = token.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - token.length % 4) % 4);
    const decoded = Buffer.from(padded, 'base64');
    const ascii = decoded.toString('utf8');
    const match = ascii.match(/https?:\/\/[^\s\u0000-\u001f"'<>]+/i);
    return match ? normalizeUrl(match[0]) : null;
  } catch {
    return null;
  }
}

function directUrlsFromGoogleHtml(html, baseUrl, preferredHost = '') {
  const values = [];
  const patterns = [
    /data-n-au=["']([^"']+)["']/gi,
    /<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/gi,
    /<meta[^>]+property=["']og:url["'][^>]+content=["']([^"']+)["']/gi,
    /(?:href|data-url)=["'](https?:\/\/[^"']+)["']/gi,
  ];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(html))) {
      const candidate = normalizeUrl(decodeEntities(match[1]), baseUrl);
      if (isLikelyArticleUrl(candidate, preferredHost)) values.push(candidate);
    }
  }
  return [...new Set(values)].sort((a, b) => {
    const aPreferred = preferredHost && publisherHost(a).endsWith(preferredHost) ? 1 : 0;
    const bPreferred = preferredHost && publisherHost(b).endsWith(preferredHost) ? 1 : 0;
    return bPreferred - aPreferred;
  });
}

function googleDecodingParams(html) {
  const signature = html.match(/data-n-a-sg=["']([^"']+)["']/i)?.[1];
  const timestamp = html.match(/data-n-a-ts=["']([^"']+)["']/i)?.[1];
  return signature && timestamp ? { signature: decodeEntities(signature), timestamp } : null;
}

async function decodeGoogleNewsBatch(token, params, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const locale = 'es-ES';
  const country = 'ES';
  const request = [
    'garturlreq',
    [[locale, country, ['FINANCE_TOP_INDICES', 'WEB_TEST_1_0_0'], null, null, 1, 1, 'ES:es', null, 180, null, null, null, null, null, 0, 1], locale, country, 1, [2, 3, 4, 8], 1, 0, '655000234', 0, 0, null, 0],
    token,
    Number(params.timestamp),
    params.signature,
  ];
  const rpc = [['Fbv4je', JSON.stringify(request), null, 'generic']];
  const body = new URLSearchParams({ 'f.req': JSON.stringify([[rpc]]) });
  const response = await fetchImpl('https://news.google.com/_/DotsSplashUi/data/batchexecute?rpcids=Fbv4je', {
    method: 'POST',
    signal: AbortSignal.timeout(options.timeoutMs || DEFAULT_TIMEOUT_MS),
    headers: {
      'user-agent': USER_AGENT,
      'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
      'accept-language': 'es-ES,es;q=0.9',
    },
    body,
  });
  if (!response.ok) throw new Error(`Google News decoder HTTP ${response.status}`);
  const text = await response.text();
  const lines = text.split('\n').filter(line => line.trim().startsWith('[['));
  for (const line of lines) {
    const outer = safeJsonParse(line);
    const innerText = outer?.[0]?.[2];
    const inner = typeof innerText === 'string' ? safeJsonParse(innerText) : null;
    const candidate = normalizeUrl(inner?.[1]);
    if (isLikelyArticleUrl(candidate)) return candidate;
  }
  const fallback = text.match(/https?:\\?\/\\?\/[^"\\\s]+/g) || [];
  for (const raw of fallback) {
    const candidate = normalizeUrl(raw.replace(/\\\//g, '/').replace(/\\u0026/g, '&'));
    if (isLikelyArticleUrl(candidate)) return candidate;
  }
  return null;
}

async function resolveArticleUrl(url, options = {}) {
  const normalized = normalizeUrl(url);
  if (!normalized) throw new Error('URL de noticia no válida');
  if (!isGoogleNewsUrl(normalized)) return { url: normalized, resolved: false, method: 'direct' };

  const decoded = decodeGoogleNewsToken(normalized);
  if (decoded) return { url: decoded, resolved: true, method: 'google-token' };

  const preferredHost = publisherHost(options.publisherUrl);
  const page = await fetchHtml(normalized, options);
  if (!isGoogleNewsUrl(page.url)) return { url: page.url, resolved: true, method: 'redirect' };

  const embedded = directUrlsFromGoogleHtml(page.html, page.url, preferredHost)[0];
  if (embedded) return { url: embedded, resolved: true, method: 'google-html' };

  const params = googleDecodingParams(page.html);
  const token = new URL(normalized).pathname.split('/').filter(Boolean).pop();
  if (params && token) {
    try {
      const batchUrl = await decodeGoogleNewsBatch(token, params, options);
      if (batchUrl) return { url: batchUrl, resolved: true, method: 'google-batchexecute' };
    } catch (error) {
      if (options.debug) console.warn(`No se pudo decodificar Google News: ${error.message}`);
    }
  }
  return { url: normalized, resolved: false, method: 'google-unresolved' };
}

function metaContent(html, names) {
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const patterns = [
      new RegExp(`<meta[^>]+(?:name|property|itemprop)=["']${escaped}["'][^>]+content=["']([^"']*)["']`, 'i'),
      new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:name|property|itemprop)=["']${escaped}["']`, 'i'),
    ];
    for (const pattern of patterns) {
      const match = html.match(pattern);
      if (match?.[1]) return cleanText(match[1]);
    }
  }
  return '';
}

function walkJson(value, visit) {
  if (Array.isArray(value)) return value.forEach(item => walkJson(item, visit));
  if (!value || typeof value !== 'object') return;
  visit(value);
  for (const child of Object.values(value)) walkJson(child, visit);
}

function jsonLdArticles(html) {
  const articles = [];
  const regex = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = regex.exec(html))) {
    const parsed = safeJsonParse(decodeEntities(match[1]).trim());
    if (!parsed) continue;
    walkJson(parsed, object => {
      const types = Array.isArray(object['@type']) ? object['@type'] : [object['@type']];
      if (types.some(type => /(?:NewsArticle|Article|ReportageNewsArticle|BlogPosting)/i.test(String(type || '')))) {
        articles.push(object);
      }
    });
  }
  return articles.sort((a, b) => String(b.articleBody || '').length - String(a.articleBody || '').length);
}

function paragraphText(html) {
  const paragraphs = [];
  const regex = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
  let match;
  while ((match = regex.exec(html))) {
    const text = cleanText(match[1]);
    if (text.length < 40 || /^(?:publicidad|advertisement|lee tambi[eé]n|m[aá]s informaci[oó]n)\b/i.test(text)) continue;
    if (!paragraphs.includes(text)) paragraphs.push(text);
  }
  return paragraphs.join('\n\n');
}

function candidateHtmlBlocks(html) {
  const cleaned = html
    .replace(/<(script|style|noscript|svg|nav|footer|aside|form|button)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--([\s\S]*?)-->/g, ' ');
  const blocks = [];
  const patterns = [
    /<article\b[^>]*>([\s\S]*?)<\/article>/gi,
    /<main\b[^>]*>([\s\S]*?)<\/main>/gi,
    /<(?:div|section)\b[^>]*(?:class|id)=["'][^"']*(?:article|story|post|content|body|texto|noticia)[^"']*["'][^>]*>([\s\S]*?)<\/(?:div|section)>/gi,
  ];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(cleaned))) {
      const text = paragraphText(match[1]);
      if (text.length >= 200) blocks.push(text);
    }
  }
  const allParagraphs = paragraphText(cleaned);
  if (allParagraphs.length >= 200) blocks.push(allParagraphs);
  return [...new Set(blocks)].sort((a, b) => b.length - a.length);
}

function authorName(author) {
  if (typeof author === 'string') return cleanText(author);
  if (Array.isArray(author)) return author.map(authorName).filter(Boolean).join(', ');
  return cleanText(author?.name || '');
}

function extractFromHtml(html, url, options = {}) {
  const ld = jsonLdArticles(html)[0] || {};
  const title = cleanText(ld.headline || metaContent(html, ['og:title', 'twitter:title']) || html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
  const description = cleanText(ld.description || metaContent(html, ['description', 'og:description', 'twitter:description']));
  const bodyCandidates = [cleanText(ld.articleBody || ''), ...candidateHtmlBlocks(html)].filter(Boolean);
  let text = bodyCandidates.sort((a, b) => b.length - a.length)[0] || '';
  if (text.length < 250 && description.length > text.length) text = description;
  const maxChars = options.maxTextChars || DEFAULT_MAX_TEXT_CHARS;
  if (text.length > maxChars) text = text.slice(0, maxChars).replace(/\s+\S*$/, '').trim();
  const datePublished = cleanText(ld.datePublished || metaContent(html, ['article:published_time', 'datePublished', 'date']));
  const publisher = cleanText(ld.publisher?.name || metaContent(html, ['og:site_name', 'application-name']));
  const byline = authorName(ld.author) || metaContent(html, ['author', 'article:author']);
  const blocked = BLOCKED_TEXT.some(pattern => pattern.test(cleanText(html).slice(0, 20_000)));
  return {
    url,
    title,
    description,
    text,
    datePublished,
    publisher,
    byline,
    wordCount: text ? text.split(/\s+/).length : 0,
    extractionMethod: ld.articleBody ? 'json-ld' : text ? 'html-paragraphs' : 'metadata-only',
    blocked,
  };
}

async function extractArticle(url, options = {}) {
  const resolution = await resolveArticleUrl(url, options);
  const page = await fetchHtml(resolution.url, options);
  const article = extractFromHtml(page.html, page.url, options);
  const minimumChars = options.minimumChars ?? 300;
  const warnings = [];
  if (article.blocked) warnings.push('La página muestra indicios de bloqueo, CAPTCHA o muro de pago.');
  if (article.text.length < minimumChars) warnings.push(`Contenido insuficiente: ${article.text.length} caracteres.`);
  return {
    ...article,
    requestedUrl: normalizeUrl(url),
    resolutionMethod: resolution.method,
    resolved: resolution.resolved || page.url !== normalizeUrl(url),
    usable: !article.blocked && article.text.length >= minimumChars,
    warnings,
  };
}

module.exports = {
  cleanText,
  decodeEntities,
  extractArticle,
  extractFromHtml,
  fetchHtml,
  isGoogleNewsUrl,
  normalizeUrl,
  resolveArticleUrl,
};
