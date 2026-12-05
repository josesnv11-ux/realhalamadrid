"use strict";

const DEFAULT_MIN_CHARS = 350;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_HTML_CHARS = 2_500_000;
const DEFAULT_MAX_CONTENT_CHARS = 30_000;
const DEFAULT_USER_AGENT =
  process.env.ARTICLE_USER_AGENT ||
  "Mozilla/5.0 (compatible; RealHalaMadridBot/2.0; +https://github.com/josesnv11-ux/realhalamadrid)";

function positiveInteger(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizeWhitespace(value) {
  return String(value || "")
    .replace(/\u00a0/g, " ")
    .replace(/[\t\f\v ]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function decodeEntities(value) {
  const named = {
    amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
    ndash: "–", mdash: "—", hellip: "…", laquo: "«", raquo: "»",
    lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", euro: "€"
  };

  return String(value || "").replace(
    /&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]+);/gi,
    (match, entity) => {
      if (entity.startsWith("#")) {
        const hex = entity.slice(0, 2).toLowerCase() === "#x";
        const number = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
        return Number.isInteger(number) &&
          number >= 0 && number <= 0x10ffff &&
          !(number >= 0xd800 && number <= 0xdfff)
          ? String.fromCodePoint(number)
          : match;
      }
      return named[entity.toLowerCase()] ?? match;
    }
  );
}

function stripTags(value) {
  return String(value || "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|canvas|template|form|nav|footer|aside)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p\s*>/gi, "\n")
    .replace(/<\/h[1-6]\s*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
}

function cleanText(value) {
  return normalizeWhitespace(decodeEntities(stripTags(value)));
}

function normalizeUrl(value, base) {
  try {
    const url = base ? new URL(String(value || "").trim(), base) : new URL(String(value || "").trim());
    if (!/^https?:$/.test(url.protocol)) return null;
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$|mc_cid$|mc_eid$)/i.test(key)) url.searchParams.delete(key);
    }
    return url.href;
  } catch {
    return null;
  }
}

function isGoogleNewsUrl(value) {
  const normalized = normalizeUrl(value);
  if (!normalized) return false;
  const hostname = new URL(normalized).hostname.toLowerCase();
  return hostname === "news.google.com" || hostname.endsWith(".news.google.com");
}

function decodeEscapedUrl(value) {
  if (!value) return null;
  let text = String(value)
    .replace(/\\u003d/gi, "=")
    .replace(/\\u0026/gi, "&")
    .replace(/\\u002f/gi, "/")
    .replace(/\\\//g, "/")
    .replace(/&amp;/gi, "&");
  try { text = decodeURIComponent(text); } catch { /* already decoded */ }
  return normalizeUrl(text);
}

function decodeGoogleIdLocally(value) {
  const normalized = normalizeUrl(value);
  if (!normalized || !isGoogleNewsUrl(normalized)) return null;

  try {
    const url = new URL(normalized);
    const direct = url.searchParams.get("url") || url.searchParams.get("q");
    if (direct) {
      const decoded = decodeEscapedUrl(direct);
      if (decoded && !isGoogleNewsUrl(decoded)) return decoded;
    }

    const id = url.pathname.match(/\/(?:articles|read)\/([^/?]+)/i)?.[1];
    if (!id) return null;
    const padded = id.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (id.length % 4)) % 4);
    const decoded = Buffer.from(padded, "base64").toString("utf8");
    const match = decoded.match(/https?:\/\/[^\x00-\x20"'<>\\]+/i);
    return match ? normalizeUrl(match[0]) : null;
  } catch {
    return null;
  }
}

function pickExternalUrl(html, baseUrl) {
  const candidates = [];
  const patterns = [
    /<link[^>]+rel=["'][^"']*canonical[^"']*["'][^>]+href=["']([^"']+)/gi,
    /<link[^>]+href=["']([^"']+)["'][^>]+rel=["'][^"']*canonical/gi,
    /<meta[^>]+(?:property|name)=["']og:url["'][^>]+content=["']([^"']+)/gi,
    /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']og:url["']/gi,
    /["'](?:url|originalUrl|articleUrl|canonicalUrl)["']\s*:\s*["'](https?:\\?\/\\?\/[^"']+)/gi,
    /href=["'](https?:\/\/[^"']+)["']/gi
  ];

  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(String(html || ""))) && candidates.length < 100) {
      const url = decodeEscapedUrl(match[1]) || normalizeUrl(match[1], baseUrl);
      if (url && !isGoogleNewsUrl(url) && !/google\.(com|es)\//i.test(url)) candidates.push(url);
    }
  }
  return candidates[0] || null;
}

async function fetchText(url, options = {}) {
  const timeoutMs = positiveInteger(options.timeoutMs, DEFAULT_TIMEOUT_MS);
  const maxChars = positiveInteger(options.maxHtmlChars, DEFAULT_MAX_HTML_CHARS);
  const fetchImpl = options.fetch || globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("fetch no está disponible");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "user-agent": options.userAgent || DEFAULT_USER_AGENT,
        "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "accept-language": "es-ES,es;q=0.9,en;q=0.7",
        "cache-control": "no-cache"
      }
    });
    const text = (await response.text()).slice(0, maxChars);
    return {
      ok: response.ok,
      status: response.status,
      finalUrl: normalizeUrl(response.url) || normalizeUrl(url),
      contentType: response.headers?.get?.("content-type") || "",
      text
    };
  } finally {
    clearTimeout(timer);
  }
}

async function resolveGoogleWithBatch(url, options = {}) {
  const normalized = normalizeUrl(url);
  const id = normalized && new URL(normalized).pathname.match(/\/(?:articles|read)\/([^/?]+)/i)?.[1];
  if (!id) return null;

  const fetchImpl = options.fetch || globalThis.fetch;
  if (typeof fetchImpl !== "function") return null;
  const rpc = [
    "garturlreq",
    [
      ["en-US", "US", ["FINANCE_TOP_INDICES", "WEB_TEST_1_0_0"], null, null, 1, 1, "US:en", null, 180, null, null, null, null, null, 0, null, null, [1608992183, 723341000]],
      "en-US", "US", 1, [2, 3, 4, 8], 1, 0, "655000234", 0, 0, null, 0
    ],
    id
  ];
  const body = new URLSearchParams({
    "f.req": JSON.stringify([[['Fbv4je', JSON.stringify(rpc), null, 'generic']]])
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), positiveInteger(options.timeoutMs, DEFAULT_TIMEOUT_MS));
  try {
    const response = await fetchImpl("https://news.google.com/_/DotsSplashUi/data/batchexecute", {
      method: "POST",
      signal: controller.signal,
      headers: {
        "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
        "user-agent": options.userAgent || DEFAULT_USER_AGENT
      },
      body
    });
    if (!response.ok) return null;
    const text = await response.text();
    const direct = text.match(/\[\\?"garturlres\\?",\\?"(https?:[\s\S]*?)(?=\\?")/i)?.[1];
    return direct ? decodeEscapedUrl(direct) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function resolveGoogleNewsUrl(value, options = {}) {
  const original = normalizeUrl(value);
  const warnings = [];
  if (!original) return { url: null, method: "invalid", warnings: ["URL no válida"] };
  if (!isGoogleNewsUrl(original)) return { url: original, method: "direct", warnings };

  const local = decodeGoogleIdLocally(original);
  if (local) return { url: local, method: "google-id-local", warnings };

  const batch = await resolveGoogleWithBatch(original, options);
  if (batch) return { url: batch, method: "google-batchexecute", warnings };
  warnings.push("No se pudo decodificar el identificador de Google Noticias mediante RPC.");

  try {
    const response = await fetchText(original, options);
    if (response.finalUrl && !isGoogleNewsUrl(response.finalUrl)) {
      return { url: response.finalUrl, method: "http-redirect", warnings };
    }
    const embedded = pickExternalUrl(response.text, response.finalUrl || original);
    if (embedded) return { url: embedded, method: "google-html", warnings };
    warnings.push(`Google Noticias no expuso una URL externa (HTTP ${response.status}).`);
  } catch (error) {
    warnings.push(`No se pudo consultar Google Noticias: ${error.message}`);
  }

  return { url: original, method: "unresolved-google", warnings };
}

function collectInputUrls(input) {
  const object = input && typeof input === "object" ? input : { url: input };
  const fields = [
    "resolvedUrl", "originalUrl", "articleUrl", "canonicalUrl", "url", "sourceUrl", "link", "rssUrl"
  ];
  const result = [];
  for (const field of fields) {
    const url = normalizeUrl(object[field]);
    if (url && !result.includes(url)) result.push(url);
  }
  return result.sort((a, b) => Number(isGoogleNewsUrl(a)) - Number(isGoogleNewsUrl(b)));
}

async function resolveArticleUrl(input, options = {}) {
  const urls = collectInputUrls(input);
  const attempts = [];
  for (const candidate of urls) {
    if (!isGoogleNewsUrl(candidate)) {
      return { url: candidate, method: "candidate-direct", warnings: [], attempts };
    }
    const resolved = await resolveGoogleNewsUrl(candidate, options);
    attempts.push({ input: candidate, output: resolved.url, method: resolved.method, warnings: resolved.warnings });
    if (resolved.url && !isGoogleNewsUrl(resolved.url)) return { ...resolved, attempts };
  }
  return { url: urls[0] || null, method: urls.length ? "unresolved-google" : "missing", warnings: ["No hay URL original utilizable."], attempts };
}

function safeJsonParse(value) {
  try { return JSON.parse(value); } catch { return null; }
}

function walkJson(value, visitor, seen = new Set()) {
  if (!value || typeof value !== "object" || seen.has(value)) return;
  seen.add(value);
  visitor(value);
  if (Array.isArray(value)) value.forEach((item) => walkJson(item, visitor, seen));
  else Object.values(value).forEach((item) => walkJson(item, visitor, seen));
}

function extractJsonLd(html) {
  const records = [];
  const pattern = /<script[^>]+type=["']application\/ld\+json[^"']*["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = pattern.exec(html))) {
    const parsed = safeJsonParse(decodeEntities(match[1]).trim());
    if (!parsed) continue;
    walkJson(parsed, (node) => {
      const body = cleanText(node.articleBody || node.text || "");
      const type = Array.isArray(node["@type"]) ? node["@type"].join(" ") : String(node["@type"] || "");
      if (body || /article|news/i.test(type)) {
        records.push({
          body,
          title: cleanText(node.headline || node.name || ""),
          description: cleanText(node.description || ""),
          publishedAt: node.datePublished || node.dateCreated || null,
          byline: cleanText(Array.isArray(node.author) ? node.author.map((x) => x?.name || x).join(", ") : node.author?.name || node.author || "")
        });
      }
    });
  }
  return records;
}

function extractMeta(html, key) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']*)`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${escaped}["']`, "i")
  ];
  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match) return cleanText(match[1]);
  }
  return "";
}

function paragraphCandidates(html) {
  const paragraphs = [];
  const pattern = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
  let match;
  while ((match = pattern.exec(html))) {
    const text = cleanText(match[1]);
    if (text.length >= 45 && !isBoilerplate(text)) paragraphs.push(text);
  }
  return [...new Set(paragraphs)];
}

function isBoilerplate(text) {
  const value = String(text || "").toLowerCase();
  return /^(publicidad|advertisement|compartir|síguenos|newsletter|iniciar sesión|aceptar cookies)/.test(value) ||
    /(política de cookies|todos los derechos reservados|suscríbete a nuestra newsletter)/.test(value);
}

function scoreText(text, paragraphs = []) {
  const value = normalizeWhitespace(text);
  if (!value) return 0;
  const sentences = (value.match(/[.!?](?:\s|$)/g) || []).length;
  const linksPenalty = (value.match(/https?:\/\//g) || []).length * 100;
  return value.length + paragraphs.length * 80 + sentences * 20 - linksPenalty;
}

function extractTextFromHtml(html, options = {}) {
  const source = String(html || "");
  const candidates = [];
  const jsonLd = extractJsonLd(source);
  for (const item of jsonLd) {
    if (item.body) candidates.push({ method: "json-ld-articleBody", text: item.body, paragraphs: item.body.split(/\n+/), meta: item });
  }

  const embeddedPatterns = [
    /["']articleBody["']\s*:\s*["']((?:\\.|[^"']){150,})["']/gi,
    /["'](?:body|content|articleText)["']\s*:\s*["']((?:\\.|[^"']){500,})["']/gi
  ];
  for (const pattern of embeddedPatterns) {
    let match;
    while ((match = pattern.exec(source)) && candidates.length < 30) {
      const decoded = match[1]
        .replace(/\\n/g, "\n").replace(/\\t/g, " ").replace(/\\"/g, '"').replace(/\\u([0-9a-f]{4})/gi, (_, x) => String.fromCharCode(Number.parseInt(x, 16)));
      const text = cleanText(decoded);
      if (text.length >= 150) candidates.push({ method: "embedded-json", text, paragraphs: text.split(/\n+/), meta: {} });
    }
  }

  const containers = [
    ["html-article", /<article\b[^>]*>([\s\S]*?)<\/article>/gi],
    ["html-main", /<main\b[^>]*>([\s\S]*?)<\/main>/gi]
  ];
  for (const [method, pattern] of containers) {
    let match;
    while ((match = pattern.exec(source))) {
      const paragraphs = paragraphCandidates(match[1]);
      const text = normalizeWhitespace(paragraphs.join("\n\n") || cleanText(match[1]));
      if (text) candidates.push({ method, text, paragraphs, meta: {} });
    }
  }

  const allParagraphs = paragraphCandidates(source);
  if (allParagraphs.length) {
    candidates.push({ method: "html-paragraphs", text: normalizeWhitespace(allParagraphs.join("\n\n")), paragraphs: allParagraphs, meta: {} });
  }

  candidates.forEach((item) => { item.score = scoreText(item.text, item.paragraphs); });
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0] || { method: "none", text: "", paragraphs: [], meta: {}, score: 0 };
  const maxContent = positiveInteger(options.maxContentChars, DEFAULT_MAX_CONTENT_CHARS);
  return {
    ...best,
    text: best.text.slice(0, maxContent),
    candidates: candidates.slice(0, 8).map((item) => ({ method: item.method, chars: item.text.length, paragraphs: item.paragraphs.length, score: item.score }))
  };
}

function looksBlocked(html, status) {
  const sample = cleanText(String(html || "").slice(0, 150_000)).toLowerCase();
  if ([401, 403, 429, 451].includes(status)) return true;
  return /(captcha|access denied|verifica que eres humano|demasiadas solicitudes|enable javascript and cookies)/i.test(sample);
}

function failure(reason, extra = {}) {
  const warnings = [...new Set([...(extra.warnings || []), reason].filter(Boolean))];
  return {
    ok: false,
    usable: false,
    text: "",
    content: "",
    articleBody: "",
    paragraphs: [],
    charCount: 0,
    wordCount: 0,
    extractionMethod: "none",
    warnings,
    ...extra,
    warnings
  };
}

async function extractArticle(input, options = {}) {
  const object = input && typeof input === "object" ? input : { url: input };
  const minChars = positiveInteger(options.minChars, DEFAULT_MIN_CHARS);
  const warnings = [];
  const urls = collectInputUrls(object);
  if (!urls.length) return failure("No se recibió ninguna URL de artículo.", { inputUrls: [] });

  let resolution = await resolveArticleUrl(object, options);
  warnings.push(...(resolution.warnings || []));
  const ordered = [...new Set([resolution.url, ...urls.filter((url) => !isGoogleNewsUrl(url)), ...urls].filter(Boolean))];
  const attempts = [];
  let bestFailure = null;

  for (const url of ordered) {
    if (isGoogleNewsUrl(url)) {
      attempts.push({ url, result: "unresolved-google" });
      continue;
    }
    try {
      const response = await fetchText(url, options);
      const finalUrl = response.finalUrl || url;
      if (!response.ok) {
        attempts.push({ url, finalUrl, status: response.status, result: "http-error" });
        warnings.push(`HTTP ${response.status} al consultar ${new URL(url).hostname}.`);
        continue;
      }
      if (looksBlocked(response.text, response.status)) {
        attempts.push({ url, finalUrl, status: response.status, result: "blocked" });
        warnings.push(`La respuesta de ${new URL(finalUrl).hostname} parece bloqueada o requiere verificación.`);
        continue;
      }

      const extracted = extractTextFromHtml(response.text, options);
      const metadata = extracted.meta || {};
      const text = normalizeWhitespace(extracted.text);
      const result = {
        ok: text.length >= minChars,
        usable: text.length >= minChars,
        sourceUrl: normalizeUrl(object.sourceUrl || object.url || object.link) || urls[0],
        rssUrl: urls.find(isGoogleNewsUrl) || null,
        resolvedUrl: finalUrl,
        originalUrl: finalUrl,
        title: metadata.title || extractMeta(response.text, "og:title") || cleanText((response.text.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]) || cleanText(object.title),
        description: metadata.description || extractMeta(response.text, "og:description") || extractMeta(response.text, "description") || cleanText(object.description || object.rssDescription),
        byline: metadata.byline || extractMeta(response.text, "author") || "",
        publishedAt: metadata.publishedAt || extractMeta(response.text, "article:published_time") || object.publishedAt || object.originalDate || null,
        text,
        content: text,
        articleBody: text,
        paragraphs: extracted.paragraphs.filter(Boolean),
        charCount: text.length,
        wordCount: text ? text.split(/\s+/).length : 0,
        extractionMethod: extracted.method,
        resolutionMethod: resolution.method,
        httpStatus: response.status,
        contentType: response.contentType,
        warnings: [...new Set(warnings)],
        diagnostics: {
          inputUrls: urls,
          resolutionAttempts: resolution.attempts || [],
          fetchAttempts: [...attempts, { url, finalUrl, status: response.status, result: text.length >= minChars ? "usable" : "insufficient", chars: text.length }],
          extractionCandidates: extracted.candidates
        }
      };
      if (result.usable) return result;
      result.warnings.push(`Contenido insuficiente: ${text.length} caracteres; mínimo ${minChars}.`);
      bestFailure = result;
      attempts.push({ url, finalUrl, status: response.status, result: "insufficient", chars: text.length });
    } catch (error) {
      attempts.push({ url, result: "exception", error: error.message });
      warnings.push(`No se pudo descargar ${new URL(url).hostname}: ${error.message}`);
    }
  }

  if (bestFailure) {
    bestFailure.diagnostics.fetchAttempts = attempts;
    bestFailure.warnings = [...new Set([...bestFailure.warnings, ...warnings])];
    return bestFailure;
  }
  return failure("No se encontró contenido original accesible suficiente.", {
    sourceUrl: normalizeUrl(object.sourceUrl || object.url || object.link) || urls[0],
    rssUrl: urls.find(isGoogleNewsUrl) || null,
    resolvedUrl: resolution.url,
    resolutionMethod: resolution.method,
    inputUrls: urls,
    warnings,
    diagnostics: { inputUrls: urls, resolutionAttempts: resolution.attempts || [], fetchAttempts: attempts, extractionCandidates: [] }
  });
}

function extractArticleFromHtml(html, options = {}) {
  const extracted = extractTextFromHtml(html, options);
  return {
    ok: extracted.text.length >= positiveInteger(options.minChars, DEFAULT_MIN_CHARS),
    usable: extracted.text.length >= positiveInteger(options.minChars, DEFAULT_MIN_CHARS),
    text: extracted.text,
    content: extracted.text,
    articleBody: extracted.text,
    paragraphs: extracted.paragraphs,
    charCount: extracted.text.length,
    wordCount: extracted.text ? extracted.text.split(/\s+/).length : 0,
    extractionMethod: extracted.method,
    warnings: extracted.text.length >= positiveInteger(options.minChars, DEFAULT_MIN_CHARS) ? [] : [`Contenido insuficiente: ${extracted.text.length} caracteres.`],
    diagnostics: { extractionCandidates: extracted.candidates }
  };
}

function isSufficientArticle(result, minChars = DEFAULT_MIN_CHARS) {
  if (!result || result.ok === false) return false;
  const content = normalizeWhitespace(result.content || result.text || result.articleBody || "");
  return content.length >= positiveInteger(minChars, DEFAULT_MIN_CHARS);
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
  normalizeWhitespace,
  constants: {
    DEFAULT_MIN_CHARS,
    DEFAULT_TIMEOUT_MS,
    DEFAULT_MAX_HTML_CHARS,
    DEFAULT_MAX_CONTENT_CHARS
  }
});
