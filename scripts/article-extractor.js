'use strict';

/**
 * Extractor de artÃ­culos para Real Hala Madrid.
 *
 * Objetivos:
 * - Preferir siempre la URL original/resuelta frente al enlace RSS de Google News.
 * - Resolver enlaces news.google.com cuando solo se recibe sourceUrl.
 * - Extraer el cuerpo real desde JSON-LD y pÃ¡rrafos; tÃ­tulo y descripciÃ³n no se
 *   cuentan como si fueran el artÃ­culo.
 * - No inventar ni completar contenido. Si no hay texto suficiente, devuelve
 *   ok:false y un diagnÃ³stico Ãºtil.
 *
 * Compatible con Node.js 18+ (fetch global) y CommonJS.
 */

const DEFAULT_MIN_CHARS = positiveInteger(process.env.MIN_ARTICLE_CHARS, 350);
const DEFAULT_TIMEOUT_MS = positiveInteger(process.env.ARTICLE_FETCH_TIMEOUT_MS, 15000);
const DEFAULT_MAX_HTML_CHARS = positiveInteger(process.env.MAX_ARTICLE_HTML_CHARS, 6_000_000);
const DEFAULT_MAX_CONTENT_CHARS = positiveInteger(process.env.MAX_ARTICLE_CONTENT_CHARS, 50_000);

const USER_AGENT =
  process.env.ARTICLE_USER_AGENT ||
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const GOOGLE_HOST_RE = /(^|\.)news\.google\.(com|[a-z.]+)$/i;
const URL_FIELDS = [
  'resolvedUrl',
  'originalUrl',
  'articleUrl',
  'publisherUrl',
  'finalUrl',
  'canonicalUrl',
  'url',
  'link',
  'sourceUrl'
];

const BOILERPLATE_RE = new RegExp(
  [
    'aceptar (?:todas )?las cookies',
    'configuraci[oÃ³]n de cookies',
    'pol[iÃ­]tica de (?:cookies|privacidad)',
    'todos los derechos reservados',
    'inicia sesi[oÃ³]n',
    'reg[iÃ­]strate',
    'suscr[iÃ­]bete',
    'newsletter',
    'compartir en',
    's[iÃ­]guenos en',
    'contenido patrocinado',
    'publicidad',
    'advertisement',
    'read more',
    'click here',
    'javascript (?:est[aÃ¡]|is) disabled',
    'activar javascript',
    'browser is not supported'
  ].join('|'),
  'i'
);

const BLOCKED_RE = new RegExp(
  [
    'access denied',
    'forbidden',
    'captcha',
    'verify you are human',
    'comprueba que eres humano',
    'cloudflare',
    'unusual traffic',
    'contenido no disponible',
    'enable javascript and cookies to continue'
  ].join('|'),
  'i'
);

const PAYWALL_RE = new RegExp(
  [
    'solo para suscriptores',
    'contenido exclusivo para suscriptores',
    'suscr[iÃ­]bete para continuar',
    'subscribe to continue',
    'already a subscriber',
    'art[iÃ­]culo premium'
  ].join('|'),
  'i'
);

function positiveInteger(value, fallback) {
  const number = Number.parseInt(value, 10);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function normalizeOptions(options) {
  if (typeof options === 'number') return { minChars: positiveInteger(options, DEFAULT_MIN_CHARS) };
  return options && typeof options === 'object' ? { ...options } : {};
}

function normalizeWhitespace(value) {
  return String(value || '')
    .replace(/\u00a0/g, ' ')
    .replace(/[\t\f\v ]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
function cleanText(value) {
  return normalizeWhitespace(
    decodeEntities(
      String(value || "").replace(/<[^>]*>/g, " ")
    )
  );
}
function decodeHtmlEntities(value) {
  const named = {
    amp: '&',
    apos: "'",
    gt: '>',
    lt: '<',
    nbsp: ' ',
    quot: '"',
    laquo: 'Â«',
    raquo: 'Â»',
    ndash: 'â€“',
    mdash: 'â€”',
    hellip: 'â€¦',
    copy: 'Â©',
    euro: 'â‚¬'
  };

  return String(value || '').replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]+);/gi, (entity, key) => {
    if (key[0] === '#') {
      const hex = key[1] && key[1].toLowerCase() === 'x';
      const number = Number.parseInt(key.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (Number.isFinite(number) && number > 0 && number <= 0x10ffff) {
        try {
          return String.fromCodePoint(number);
        } catch {
          return entity;
        }
      }
      return entity;
    }
    return Object.prototype.hasOwnProperty.call(named, key.toLowerCase())
      ? named[key.toLowerCase()]
      : entity;
  });
}

function stripTags(value) {
  return normalizeWhitespace(
    decodeHtmlEntities(
      String(value || '')
        .replace(/<(?:br|hr)\b[^>]*>/gi, '\n')
        .replace(/<\/(?:p|div|section|article|li|h[1-6])>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
    )
  );
}

function removeNonContentHtml(html) {
  return String(html || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|canvas|template|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(nav|footer|aside|form)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
}

function safeUrl(value, baseUrl) {
  if (typeof value !== 'string' || !value.trim()) return '';
  try {
    const parsed = baseUrl ? new URL(value.trim(), baseUrl) : new URL(value.trim());
    if (!['http:', 'https:'].includes(parsed.protocol)) return '';
    parsed.hash = '';
    return parsed.href;
  } catch {
    return '';
  }
}

function isGoogleNewsUrl(value) {
  const url = safeUrl(value);
  if (!url) return false;
  try {
    return GOOGLE_HOST_RE.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

function collectInputUrls(input) {
  const direct = [];
  const google = [];
  const seen = new Set();

  const add = value => {
    const url = safeUrl(value);
    if (!url || seen.has(url)) return;
    seen.add(url);
    (isGoogleNewsUrl(url) ? google : direct).push(url);
  };

  if (typeof input === 'string') {
    add(input);
  } else if (input && typeof input === 'object') {
    for (const field of URL_FIELDS) add(input[field]);

    if (input.source && typeof input.source === 'object') {
      for (const field of URL_FIELDS) add(input.source[field]);
    }
    if (input.resolved && typeof input.resolved === 'object') {
      for (const field of URL_FIELDS) add(input.resolved[field]);
    }
  }

  return { direct, google, all: [...direct, ...google] };
}

function sourceTitle(input) {
  if (!input || typeof input !== 'object') return '';
  return normalizeWhitespace(input.title || input.sourceTitle || input.headline || '');
}

function sourceName(input) {
  if (!input || typeof input !== 'object') return '';
  return normalizeWhitespace(
    input.sourceName || input.publisher || input.siteName || input.source?.name || ''
  );
}

function articleIdFromGoogleUrl(value) {
  const url = safeUrl(value);
  if (!url) return '';
  try {
    const match = new URL(url).pathname.match(/\/(?:rss\/)?articles\/([^/?]+)/i);
    return match ? decodeURIComponent(match[1]) : '';
  } catch {
    return '';
  }
}

function decodeGoogleIdLocally(id) {
  if (!id) return '';
  try {
    const normalized = id.replace(/-/g, '+').replace(/_/g, '/');
    const padding = '='.repeat((4 - (normalized.length % 4)) % 4);
    const buffer = Buffer.from(normalized + padding, 'base64');
    const text = buffer.toString('latin1');
    const match = text.match(/https?:\/\/[^\x00-\x20"'<>\\]+/i);
    if (!match) return '';
    return safeUrl(match[0].replace(/[\x00-\x1f]+$/g, ''));
  } catch {
    return '';
  }
}

async function fetchText(url, options = {}) {
  const fetchImpl = options.fetch || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new Error('Esta versiÃ³n de Node.js no dispone de fetch. Se necesita Node.js 18 o posterior.');
  }

  const timeoutMs = positiveInteger(options.timeoutMs, DEFAULT_TIMEOUT_MS);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(url, {
      method: options.method || 'GET',
      headers: {
        'user-agent': USER_AGENT,
        accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        'accept-language': 'es-ES,es;q=0.9,en;q=0.6',
        'cache-control': 'no-cache',
        pragma: 'no-cache',
        ...(options.headers || {})
      },
      body: options.body,
      redirect: options.redirect || 'follow',
      signal: controller.signal
    });

    const text = await response.text();
    return {
      ok: response.ok,
      status: response.status,
      statusText: response.statusText,
      url: response.url || url,
      contentType: response.headers?.get?.('content-type') || '',
      text
    };
  } catch (error) {
    if (error && error.name === 'AbortError') {
      throw new Error(`Tiempo de espera agotado tras ${timeoutMs} ms.`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function decodeGoogleIdWithBatchExecute(id, options = {}) {
  if (!id) return '';

  const request = [
    [
      [
        'Fbv4je',
        JSON.stringify([
          'garturlreq',
          [
            [
              'es-ES',
              'ES',
              ['FINANCE_TOP_INDICES', 'WEB_TEST_1_0_0'],
              null,
              null,
              1,
              1,
              'ES:es',
              null,
              180,
              null,
              null,
              null,
              null,
              null,
              0,
              null,
              null,
              [1608992183, 723341000]
            ],
            'es-ES',
            'ES',
            1,
            [2, 3, 4, 8],
            1,
            0,
            '655000234',
            0,
            0,
            null,
            0
          ],
          id
        ]),
        null,
        'generic'
      ]
    ]
  ];

  const body = new URLSearchParams({ 'f.req': JSON.stringify(request) }).toString();
  const response = await fetchText(
    'https://news.google.com/_/DotsSplashUi/data/batchexecute?rpcids=Fbv4je',
    {
      ...options,
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
        referer: 'https://news.google.com/',
        ...(options.headers || {})
      },
      body
    }
  );

  if (!response.ok) return '';

  const match = response.text.match(/\[\\?"garturlres\\?",\\?"((?:\\\\.|[^"\\])*)\\?"/);
  if (!match) return '';

  try {
    const decoded = JSON.parse(`"${match[1]}"`);
    return safeUrl(decoded);
  } catch {
    return safeUrl(match[1].replace(/\\u003d/g, '=').replace(/\\\//g, '/'));
  }
}

function externalLinksFromGoogleHtml(html, baseUrl) {
  const links = [];
  const seen = new Set();
  const anchorRe = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>/gi;
  let match;

  while ((match = anchorRe.exec(String(html || '')))) {
    let candidate = decodeHtmlEntities(match[1] || match[2] || match[3] || '');
    try {
      const wrapper = new URL(candidate, baseUrl);
      const nested = wrapper.searchParams.get('url') || wrapper.searchParams.get('q');
      if (nested && /^https?:\/\//i.test(nested)) candidate = nested;
    } catch {
      // Se validarÃ¡ despuÃ©s.
    }

    const url = safeUrl(candidate, baseUrl);
    if (!url || seen.has(url) || isGoogleNewsUrl(url)) continue;

    let hostname = '';
    try {
      hostname = new URL(url).hostname.toLowerCase();
    } catch {
      continue;
    }

    if (
      hostname.endsWith('google.com') ||
      hostname.endsWith('google.es') ||
      hostname.endsWith('gstatic.com') ||
      hostname.endsWith('youtube.com')
    ) {
      continue;
    }

    seen.add(url);
    links.push(url);
  }

  return links;
}

function scorePublisherUrl(url, input) {
  let score = 0;
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.toLowerCase();
    if (path.split('/').filter(Boolean).length >= 2) score += 3;
    if (/\d{4}|noticia|futbol|real-madrid|deportes|article|story/.test(path)) score += 2;
    if (/privacy|privacidad|cookies|legal|login|signin|account|suscripcion|newsletter/.test(path)) score -= 8;
    if (/facebook|twitter|x\.com|instagram|tiktok|linkedin/.test(parsed.hostname)) score -= 8;

    const publisher = sourceName(input).toLowerCase().replace(/[^a-z0-9Ã¡Ã©Ã­Ã³ÃºÃ±]+/g, ' ');
    const host = parsed.hostname.toLowerCase();
    for (const token of publisher.split(/\s+/).filter(token => token.length >= 3)) {
      if (host.includes(token.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))) score += 4;
    }
  } catch {
    return -100;
  }
  return score;
}

async function resolveGoogleNewsUrl(value, options = {}) {
  const url = safeUrl(value);
  if (!url || !isGoogleNewsUrl(url)) return url;

  const diagnostics = options.diagnostics || [];
  const id = articleIdFromGoogleUrl(url);

  const local = decodeGoogleIdLocally(id);
  if (local && !isGoogleNewsUrl(local)) {
    diagnostics.push('URL de Google News decodificada localmente.');
    return local;
  }

  if (id) {
    try {
      const decoded = await decodeGoogleIdWithBatchExecute(id, options);
      if (decoded && !isGoogleNewsUrl(decoded)) {
        diagnostics.push('URL de Google News resuelta mediante batchexecute.');
        return decoded;
      }
    } catch (error) {
      diagnostics.push(`No se pudo usar batchexecute: ${error.message}`);
    }
  }

  try {
    const response = await fetchText(url, options);
    const redirected = safeUrl(response.url);
    if (redirected && !isGoogleNewsUrl(redirected)) {
      diagnostics.push('URL de Google News resuelta mediante redirecciÃ³n HTTP.');
      return redirected;
    }

    const links = externalLinksFromGoogleHtml(response.text, url)
      .map(link => ({ link, score: scorePublisherUrl(link, options.input) }))
      .filter(item => item.score > -5)
      .sort((a, b) => b.score - a.score);

    if (links[0]) {
      diagnostics.push('URL original localizada en el HTML de Google News.');
      return links[0].link;
    }
  } catch (error) {
    diagnostics.push(`No se pudo abrir el enlace de Google News: ${error.message}`);
  }

  return '';
}

async function resolveArticleUrl(input, options = {}) {
  const urls = collectInputUrls(input);
  const diagnostics = options.diagnostics || [];

  if (urls.direct[0]) {
    diagnostics.push('Se utiliza una URL directa del medio.');
    return urls.direct[0];
  }

  for (const googleUrl of urls.google) {
    const resolved = await resolveGoogleNewsUrl(googleUrl, {
      ...options,
      input,
      diagnostics
    });
    if (resolved) return resolved;
  }

  return '';
}

function metaContent(html, key) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [
    new RegExp(`<meta\\b[^>]*(?:property|name|itemprop)\\s*=\\s*["']${escaped}["'][^>]*content\\s*=\\s*["']([^"']*)["'][^>]*>`, 'i'),
    new RegExp(`<meta\\b[^>]*content\\s*=\\s*["']([^"']*)["'][^>]*(?:property|name|itemprop)\\s*=\\s*["']${escaped}["'][^>]*>`, 'i')
  ];
  for (const pattern of patterns) {
    const match = String(html || '').match(pattern);
    if (match) return stripTags(match[1]);
  }
  return '';
}

function canonicalUrl(html, baseUrl) {
  const patterns = [
    /<link\b[^>]*\brel\s*=\s*["'][^"']*canonical[^"']*["'][^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>/i,
    /<link\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*\brel\s*=\s*["'][^"']*canonical[^"']*["'][^>]*>/i
  ];
  for (const pattern of patterns) {
    const match = String(html || '').match(pattern);
    const url = match ? safeUrl(decodeHtmlEntities(match[1]), baseUrl) : '';
    if (url) return url;
  }
  return '';
}

function findFirstTagText(html, tag) {
  const match = String(html || '').match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return match ? stripTags(match[1]) : '';
}

function toParagraphs(value) {
  const values = Array.isArray(value) ? value : [value];
  const output = [];
  for (const item of values) {
    const text = stripTags(item);
    if (!text) continue;
    const parts = text
      .split(/\n{2,}|(?<=[.!?â€¦])\s+(?=[A-ZÃÃ‰ÃÃ“ÃšÃ‘Â¿Â¡])/)
      .map(normalizeWhitespace)
      .filter(Boolean);
    output.push(...(parts.length ? parts : [text]));
  }
  return deduplicateParagraphs(output);
}

function deduplicateParagraphs(paragraphs) {
  const result = [];
  const seen = new Set();

  for (const paragraph of paragraphs || []) {
    const clean = normalizeWhitespace(paragraph);
    if (!clean) continue;
    const key = clean
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
  }

  return result;
}

function acceptableParagraph(text) {
  const clean = normalizeWhitespace(text);
  if (clean.length < 35) return false;
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length < 6) return false;
  if (BOILERPLATE_RE.test(clean) && clean.length < 240) return false;
  if (/^(?:inicio|portada|men[uÃº]|buscar|resultados|clasificaci[oÃ³]n)$/i.test(clean)) return false;
  const letters = (clean.match(/[A-Za-zÃÃ‰ÃÃ“ÃšÃœÃ‘Ã¡Ã©Ã­Ã³ÃºÃ¼Ã±]/g) || []).length;
  return letters / clean.length >= 0.45;
}

function paragraphsFromHtmlBlock(block) {
  const cleaned = removeNonContentHtml(block);
  const paragraphs = [];
  const re = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
  let match;
  while ((match = re.exec(cleaned))) {
    const text = stripTags(match[1]);
    if (acceptableParagraph(text)) paragraphs.push(text);
  }
  return deduplicateParagraphs(paragraphs);
}

function htmlBodyCandidates(html) {
  const candidates = [];
  const source = String(html || '');
  const selectors = [
    { method: 'html:article', re: /<article\b[^>]*>[\s\S]*?<\/article>/gi, weight: 2400 },
    { method: 'html:itemprop-articleBody', re: /<(?:div|section)\b[^>]*itemprop\s*=\s*["']articleBody["'][^>]*>[\s\S]*?<\/(?:div|section)>/gi, weight: 2200 },
    { method: 'html:main', re: /<main\b[^>]*>[\s\S]*?<\/main>/gi, weight: 1200 }
  ];

  for (const selector of selectors) {
    let match;
    let count = 0;
    while ((match = selector.re.exec(source)) && count < 12) {
      const paragraphs = paragraphsFromHtmlBlock(match[0]);
      const content = paragraphs.join('\n\n');
      if (content) candidates.push({ ...selector, paragraphs, content });
      count += 1;
    }
  }

  const allParagraphs = paragraphsFromHtmlBlock(source);
  if (allParagraphs.length) {
    candidates.push({
      method: 'html:p',
      weight: 0,
      paragraphs: allParagraphs,
      content: allParagraphs.join('\n\n')
    });
  }

  return candidates;
}

function jsonLdObjects(value, output = []) {
  if (!value) return output;
  if (Array.isArray(value)) {
    for (const item of value) jsonLdObjects(item, output);
    return output;
  }
  if (typeof value !== 'object') return output;
  output.push(value);
  if (value['@graph']) jsonLdObjects(value['@graph'], output);
  if (value.mainEntity) jsonLdObjects(value.mainEntity, output);
  if (value.itemListElement) jsonLdObjects(value.itemListElement, output);
  return output;
}

function jsonLdCandidates(html) {
  const candidates = [];
  const scripts = String(html || '').matchAll(
    /<script\b[^>]*type\s*=\s*["']application\/ld\+json(?:;[^"']*)?["'][^>]*>([\s\S]*?)<\/script>/gi
  );

  for (const script of scripts) {
    let raw = script[1].trim().replace(/^<!--|-->$/g, '').trim();
    if (!raw) continue;
    raw = decodeHtmlEntities(raw);

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }

    for (const object of jsonLdObjects(parsed)) {
      const body = object.articleBody || object.text;
      const paragraphs = body ? toParagraphs(body) : [];
      const content = paragraphs.join('\n\n');
      const type = Array.isArray(object['@type']) ? object['@type'].join(',') : object['@type'] || '';
      const articleType = /Article|News|Reportage|BlogPosting/i.test(String(type));
      if (content) {
        candidates.push({
          method: 'json-ld:articleBody',
          weight: articleType ? 5000 : 3200,
          paragraphs,
          content,
          title: stripTags(object.headline || object.name || ''),
          description: stripTags(object.description || ''),
          author: authorName(object.author),
          datePublished: normalizeWhitespace(object.datePublished || '')
        });
      } else if (articleType) {
        candidates.push({
          method: 'json-ld:metadata',
          weight: -1000,
          paragraphs: [],
          content: '',
          title: stripTags(object.headline || object.name || ''),
          description: stripTags(object.description || ''),
          author: authorName(object.author),
          datePublished: normalizeWhitespace(object.datePublished || '')
        });
      }
    }
  }

  return candidates;
}

function authorName(author) {
  if (!author) return '';
  if (typeof author === 'string') return normalizeWhitespace(author);
  if (Array.isArray(author)) return normalizeWhitespace(author.map(authorName).filter(Boolean).join(', '));
  if (typeof author === 'object') return normalizeWhitespace(author.name || '');
  return '';
}

function embeddedArticleBodyCandidates(html) {
  const candidates = [];
  const source = String(html || '');
  const re = /["']articleBody["']\s*:\s*("(?:\\.|[^"\\])*")/gi;
  let match;
  let count = 0;

  while ((match = re.exec(source)) && count < 20) {
    count += 1;
    try {
      const value = JSON.parse(match[1]);
      const paragraphs = toParagraphs(value);
      const content = paragraphs.join('\n\n');
      if (content) {
        candidates.push({
          method: 'embedded-json:articleBody',
          weight: 3800,
          paragraphs,
          content
        });
      }
    } catch {
      // El fragmento no era una cadena JSON vÃ¡lida.
    }
  }

  return candidates;
}

function scoreContentCandidate(candidate) {
  const content = normalizeWhitespace(candidate.content);
  if (!content) return -Infinity;
  let score = (candidate.weight || 0) + Math.min(content.length, 30_000);
  score += Math.min((candidate.paragraphs || []).length, 30) * 100;
  if (BOILERPLATE_RE.test(content.slice(0, 500))) score -= 1200;
  return score;
}

function chooseContentCandidate(candidates) {
  return (candidates || [])
    .filter(candidate => candidate && normalizeWhitespace(candidate.content))
    .sort((a, b) => scoreContentCandidate(b) - scoreContentCandidate(a))[0] || null;
}

function extractArticleFromHtml(html, pageUrl = '', options = {}) {
  options = normalizeOptions(options);
  const minChars = positiveInteger(options.minChars, DEFAULT_MIN_CHARS);
  const maxContentChars = positiveInteger(options.maxContentChars, DEFAULT_MAX_CONTENT_CHARS);
  const diagnostics = Array.isArray(options.diagnostics) ? options.diagnostics : [];
  const source = String(html || '').slice(0, positiveInteger(options.maxHtmlChars, DEFAULT_MAX_HTML_CHARS));

  const jsonCandidates = jsonLdCandidates(source);
  const allCandidates = [
    ...jsonCandidates,
    ...embeddedArticleBodyCandidates(source),
    ...htmlBodyCandidates(source)
  ];
  const selected = chooseContentCandidate(allCandidates);
  const metadata = jsonCandidates.find(candidate => candidate.title || candidate.description) || {};

  const title =
    selected?.title ||
    metadata.title ||
    metaContent(source, 'og:title') ||
    metaContent(source, 'twitter:title') ||
    findFirstTagText(source, 'h1') ||
    findFirstTagText(source, 'title');

  const description =
    selected?.description ||
    metadata.description ||
    metaContent(source, 'description') ||
    metaContent(source, 'og:description') ||
    metaContent(source, 'twitter:description');

  let content = normalizeWhitespace(selected?.content || '');
  if (content.length > maxContentChars) content = content.slice(0, maxContentChars).trim();
  const paragraphs = content ? deduplicateParagraphs(content.split(/\n{2,}/)) : [];
  const charCount = content.length;
  const wordCount = content ? content.split(/\s+/).filter(Boolean).length : 0;
  const visiblePageText = stripTags(removeNonContentHtml(source)).slice(0, 5000);
  const blocked = BLOCKED_RE.test(visiblePageText);
  const paywall = PAYWALL_RE.test(visiblePageText);

  if (!selected || charCount < minChars) {
    const condition = blocked
      ? 'La pÃ¡gina parece bloqueada o requiere una comprobaciÃ³n humana.'
      : paywall
        ? 'La pÃ¡gina parece estar limitada por una suscripciÃ³n.'
        : `Contenido insuficiente: ${charCount} caracteres.`;
    diagnostics.push(condition);
    return {
      ok: false,
      error: condition,
      reason: blocked ? 'blocked' : paywall ? 'paywall' : 'insufficient_content',
      url: safeUrl(pageUrl),
      finalUrl: safeUrl(pageUrl),
      canonicalUrl: canonicalUrl(source, pageUrl),
      title,
      description,
      content,
      text: content,
      articleBody: content,
      paragraphs,
      charCount,
      wordCount,
      extractionMethod: selected?.method || 'none',
      diagnostics
    };
  }

  return {
    ok: true,
    url: safeUrl(pageUrl),
    finalUrl: safeUrl(pageUrl),
    canonicalUrl: canonicalUrl(source, pageUrl),
    title,
    description,
    author: selected.author || metadata.author || '',
    datePublished: selected.datePublished || metadata.datePublished || '',
    content,
    text: content,
    articleBody: content,
    paragraphs,
    charCount,
    wordCount,
    extractionMethod: selected.method,
    paywallDetected: paywall,
    diagnostics
  };
}

async function extractArticle(input, options = {}) {
  options = normalizeOptions(options);
  const minChars = positiveInteger(options.minChars, DEFAULT_MIN_CHARS);
  const diagnostics = [];
  const urls = collectInputUrls(input);

  if (!urls.all.length) {
    return failure('No se recibiÃ³ una URL vÃ¡lida del artÃ­culo.', 'invalid_url', {
      title: sourceTitle(input),
      sourceName: sourceName(input),
      diagnostics
    });
  }

  let articleUrl;
  try {
    articleUrl = await resolveArticleUrl(input, { ...options, diagnostics });
  } catch (error) {
    return failure(`No se pudo resolver la URL original: ${error.message}`, 'url_resolution_failed', {
      sourceUrl: urls.all[0],
      title: sourceTitle(input),
      sourceName: sourceName(input),
      diagnostics
    });
  }

  if (!articleUrl) {
    return failure(
      'No se pudo resolver el enlace de Google Noticias hacia el medio original.',
      'google_news_resolution_failed',
      {
        sourceUrl: urls.all[0],
        title: sourceTitle(input),
        sourceName: sourceName(input),
        diagnostics
      }
    );
  }

  let response;
  try {
    response = await fetchText(articleUrl, options);
  } catch (error) {
    return failure(`No se pudo descargar el artÃ­culo: ${error.message}`, 'download_failed', {
      sourceUrl: urls.all[0],
      originalUrl: articleUrl,
      finalUrl: articleUrl,
      title: sourceTitle(input),
      sourceName: sourceName(input),
      diagnostics
    });
  }

  if (!response.ok) {
    return failure(`El medio respondiÃ³ con HTTP ${response.status}.`, 'http_error', {
      httpStatus: response.status,
      sourceUrl: urls.all[0],
      originalUrl: articleUrl,
      finalUrl: response.url,
      title: sourceTitle(input),
      sourceName: sourceName(input),
      diagnostics
    });
  }

  const contentType = String(response.contentType || '').toLowerCase();
  if (contentType && !contentType.includes('html') && !contentType.includes('xhtml')) {
    return failure(`Tipo de contenido no compatible: ${response.contentType}.`, 'unsupported_content_type', {
      sourceUrl: urls.all[0],
      originalUrl: articleUrl,
      finalUrl: response.url,
      title: sourceTitle(input),
      sourceName: sourceName(input),
      diagnostics
    });
  }

  if (isGoogleNewsUrl(response.url)) {
    return failure(
      'La descarga sigue apuntando a Google Noticias; no se usarÃ¡ su pÃ¡gina como contenido periodÃ­stico.',
      'google_news_not_resolved',
      {
        sourceUrl: urls.all[0],
        originalUrl: articleUrl,
        finalUrl: response.url,
        title: sourceTitle(input),
        sourceName: sourceName(input),
        diagnostics
      }
    );
  }

  const extracted = extractArticleFromHtml(response.text, response.url || articleUrl, {
    ...options,
    minChars,
    diagnostics
  });

  return {
    ...extracted,
    sourceUrl: urls.all[0],
    originalUrl: articleUrl,
    finalUrl: response.url || articleUrl,
    title: extracted.title || sourceTitle(input),
    sourceName: sourceName(input),
    httpStatus: response.status
  };
}

function failure(error, reason, extra = {}) {
  return {
    ok: false,
    error,
    reason,
    content: '',
    text: '',
    articleBody: '',
    paragraphs: [],
    charCount: 0,
    wordCount: 0,
    extractionMethod: 'none',
    ...extra
  };
}

function isSufficientArticle(result, minChars = DEFAULT_MIN_CHARS) {
  if (!result || result.ok === false) return false;
  const content = normalizeWhitespace(result.content || result.text || result.articleBody || '');
  return content.length >= positiveInteger(minChars, DEFAULT_MIN_CHARS);
}

// ExportaciÃ³n compatible con ambos estilos:
//   const extractArticle = require('./article-extractor');
//   const { extractArticle, resolveArticleUrl } = require('./article-extractor');
function decodeEntities(text) {
  const entities = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " "
  };

  return String(text || "").replace(
    /&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi,
    (match, entity) => {
      if (entity.startsWith("#")) {
        const hex = entity.toLowerCase().startsWith("#x");
        const number = parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);

        return Number.isInteger(number) &&
          number >= 0 &&
          number <= 0x10ffff &&
          !(number >= 0xd800 && number <= 0xdfff)
          ? String.fromCodePoint(number)
          : match;
      }

      return entities[entity.toLowerCase()] ?? match;
    }
  );
}
function normalizeUrl(value) {
  try {
    const url = new URL(String(value || "").trim());

    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return null;
    }

    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}
module.exports = extractArticle;
Object.assign(module.exports, {
  extractArticle,
  extractArticleFromHtml,
  extractArticleText: extractArticle,
  fetchAndExtractArticle: extractArticle,
  getArticleContent: extractArticle,
  resolveArticleUrl,
  resolveGoogleNewsUrl,
  isGoogleNewsUrl,
  isSufficientArticle,
  collectInputUrls,
  decodeGoogleIdLocally,
    decodeEntities,
  cleanText,
  normalizeUrl,
  constants: {
    DEFAULT_MIN_CHARS,
    DEFAULT_TIMEOUT_MS,
    DEFAULT_MAX_HTML_CHARS,
    DEFAULT_MAX_CONTENT_CHARS
  }
});
