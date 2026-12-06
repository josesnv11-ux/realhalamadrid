'use strict';

/**
 * Resolución robusta de enlaces de Google Noticias.
 *
 * - Node.js 18+ (usa fetch nativo)
 * - Sin dependencias externas
 * - Compatible con enlaces heredados que contienen la URL en Base64/protobuf
 * - Compatible con identificadores opacos AU_yqL mediante el RPC Fbv4je
 * - Reintentos, timeout, caché en memoria, deduplicación y límite de tamaño
 * - Nunca acepta news.google.com ni lh3.googleusercontent.com como artículo final
 */

const DEFAULT_OPTIONS = Object.freeze({
  hl: 'es',
  gl: 'ES',
  ceid: 'ES:es',
  timeoutMs: 30_000,
  maxBytes: 1_500_000,
  retries: 3,
  backoffMs: 650,
  cacheTtlMs: 7 * 24 * 60 * 60 * 1000,
  userAgent:
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
});

const memoryCache = new Map();
const inFlight = new Map();

class GoogleNewsResolveError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'GoogleNewsResolveError';
    this.code = code;
    Object.assign(this, details);
  }
}

function normalizeUrl(value) {
  try {
    const url = new URL(String(value || '').trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

function isGoogleNewsUrl(value) {
  const normalized = normalizeUrl(value);
  if (!normalized) return false;
  const url = new URL(normalized);
  if (url.hostname.toLowerCase() !== 'news.google.com') return false;
  const parts = url.pathname.split('/').filter(Boolean);
  return parts.includes('articles') || parts.includes('read');
}

function articleIdFromUrl(value) {
  const raw = String(value || '').trim();
  if (/^[A-Za-z0-9_-]{20,}$/.test(raw)) return raw;

  const normalized = normalizeUrl(raw);
  if (!normalized) {
    throw new GoogleNewsResolveError('INVALID_INPUT', 'La entrada no es una URL válida.');
  }

  const url = new URL(normalized);
  if (url.hostname.toLowerCase() !== 'news.google.com') {
    throw new GoogleNewsResolveError(
      'NOT_GOOGLE_NEWS',
      'La URL no pertenece a news.google.com.',
      { input: normalized }
    );
  }

  const parts = url.pathname.split('/').filter(Boolean);
  let index = parts.lastIndexOf('articles');
  if (index < 0) index = parts.lastIndexOf('read');
  const id = index >= 0 ? parts[index + 1] : null;

  if (!id || !/^[A-Za-z0-9_-]{20,}$/.test(id)) {
    throw new GoogleNewsResolveError(
      'INVALID_GOOGLE_NEWS_URL',
      'No se encontró un identificador de artículo válido en la URL de Google Noticias.',
      { input: normalized }
    );
  }

  return id;
}

function isRejectedFinalHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return (
    host === 'news.google.com' ||
    host === 'consent.google.com' ||
    host === 'google.com' ||
    host === 'www.google.com' ||
    host === 'googleusercontent.com' ||
    host.endsWith('.googleusercontent.com') ||
    host === 'gstatic.com' ||
    host.endsWith('.gstatic.com')
  );
}

function validatePublisherUrl(value) {
  const normalized = normalizeUrl(value);
  if (!normalized) {
    throw new GoogleNewsResolveError('INVALID_PUBLISHER_URL', 'Google devolvió una URL no válida.');
  }

  const url = new URL(normalized);
  if (isRejectedFinalHost(url.hostname)) {
    throw new GoogleNewsResolveError(
      'GOOGLE_ASSET_NOT_ARTICLE',
      `La supuesta URL final sigue siendo un recurso de Google (${url.hostname}), no un artículo.`,
      { candidateUrl: normalized }
    );
  }

  return normalized;
}

function readVarint(buffer, start) {
  let value = 0;
  let shift = 0;
  let index = start;

  while (index < buffer.length && shift <= 49) {
    const byte = buffer[index++];
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return { value, next: index };
    shift += 7;
  }

  return null;
}

function findHttpUrlInBuffer(buffer, depth = 0) {
  if (!Buffer.isBuffer(buffer) || !buffer.length || depth > 4) return null;

  const asText = buffer.toString('utf8');
  const directMatch = asText.match(/https?:\/\/[^\u0000-\u0020"'<>\\]+/i);
  if (directMatch) {
    try {
      return validatePublisherUrl(directMatch[0]);
    } catch {
      // Sigue buscando: un campo posterior puede contener la URL correcta.
    }
  }

  let cursor = 0;
  while (cursor < buffer.length) {
    const key = readVarint(buffer, cursor);
    if (!key) break;
    cursor = key.next;
    const wireType = key.value & 7;

    if (wireType === 0) {
      const scalar = readVarint(buffer, cursor);
      if (!scalar) break;
      cursor = scalar.next;
      continue;
    }

    if (wireType === 1) {
      cursor += 8;
      continue;
    }

    if (wireType === 5) {
      cursor += 4;
      continue;
    }

    if (wireType !== 2) break;
    const length = readVarint(buffer, cursor);
    if (!length || length.value < 0) break;
    cursor = length.next;
    const end = cursor + length.value;
    if (end > buffer.length) break;

    const field = buffer.subarray(cursor, end);
    const nested = findHttpUrlInBuffer(field, depth + 1);
    if (nested) return nested;
    cursor = end;
  }

  return null;
}

function decodeGoogleIdLocally(value) {
  let id;
  try {
    id = articleIdFromUrl(value);
  } catch {
    id = String(value || '').trim();
  }

  if (!/^[A-Za-z0-9_-]{20,}$/.test(id)) return null;

  try {
    const padding = '='.repeat((4 - (id.length % 4)) % 4);
    const bytes = Buffer.from(id.replace(/-/g, '+').replace(/_/g, '/') + padding, 'base64');
    return findHttpUrlInBuffer(bytes);
  } catch {
    return null;
  }
}

function decodeHtmlEntities(value) {
  const named = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };
  return String(value || '').replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (match, entity) => {
    if (entity[0] === '#') {
      const hex = entity.slice(0, 2).toLowerCase() === '#x';
      const number = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (
        Number.isInteger(number) &&
        number >= 0 &&
        number <= 0x10ffff &&
        !(number >= 0xd800 && number <= 0xdfff)
      ) {
        return String.fromCodePoint(number);
      }
      return match;
    }
    return named[entity.toLowerCase()] ?? match;
  });
}

function decodingParamsFromHtml(html, fallbackId) {
  const source = String(html || '');
  const sg = source.match(/data-n-a-sg=["']([^"']+)["']/i)?.[1];
  const ts = source.match(/data-n-a-ts=["'](\d+)["']/i)?.[1];
  const pageId = source.match(/data-n-a-id=["']([^"']+)["']/i)?.[1];

  if (!sg || !ts) return null;
  return {
    sg: decodeHtmlEntities(sg),
    ts: Number(ts),
    id: decodeHtmlEntities(pageId || fallbackId),
  };
}

function batchexecuteBody(articleId, params, options = {}) {
  const ceid = options.ceid || DEFAULT_OPTIONS.ceid;
  const inner = JSON.stringify([
    'garturlreq',
    [
      ['X', 'X', ['X', 'X'], null, null, 1, 1, ceid, null, 1, null, null, null, null, null, 0, 1],
      'X',
      'X',
      1,
      [1, 1, 1],
      1,
      1,
      null,
      0,
      0,
      null,
      0,
    ],
    articleId,
    params.ts,
    params.sg,
  ]);

  return 'f.req=' + encodeURIComponent(JSON.stringify([[['Fbv4je', inner, null, 'generic']]]));
}

function findGartUrl(value) {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      if (value[index] === 'garturlres' && typeof value[index + 1] === 'string') {
        const candidate = normalizeUrl(value[index + 1]);
        if (candidate) return candidate;
      }
      const nested = findGartUrl(value[index]);
      if (nested) return nested;
    }
  } else if (value && typeof value === 'object') {
    for (const nestedValue of Object.values(value)) {
      const nested = findGartUrl(nestedValue);
      if (nested) return nested;
    }
  } else if (typeof value === 'string' && value.length < 2_000_000) {
    try {
      const parsed = JSON.parse(value);
      const nested = findGartUrl(parsed);
      if (nested) return nested;
    } catch {
      // No es JSON anidado.
    }
  }
  return null;
}

function parseBatchexecute(text) {
  const source = String(text || '');

  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('[')) continue;
    try {
      const parsed = JSON.parse(trimmed);
      const candidate = findGartUrl(parsed);
      if (candidate) return validatePublisherUrl(candidate);
    } catch {
      // Algunas líneas son prefijos de longitud o fragmentos no JSON.
    }
  }

  const escaped = source.match(/\[\\?"garturlres\\?",\\?"((?:\\.|[^"\\])+)\\?"/i)?.[1];
  if (escaped) {
    try {
      const candidate = JSON.parse(`"${escaped.replace(/"/g, '\\"')}"`);
      return validatePublisherUrl(candidate);
    } catch {
      // Se devolverá RPC_EMPTY debajo.
    }
  }

  throw new GoogleNewsResolveError(
    'RPC_EMPTY',
    'Google respondió al RPC, pero no incluyó una URL de artículo válida.'
  );
}

function retryAfterMs(response) {
  const value = response?.headers?.get?.('retry-after');
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function shouldRetry(error) {
  return (
    error?.code === 'RATE_LIMITED' ||
    error?.code === 'HTTP_RETRYABLE' ||
    error?.code === 'NETWORK_ERROR' ||
    error?.code === 'TIMEOUT'
  );
}

async function requestText(url, requestOptions, options) {
  const fetchFn = options.fetch || globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    throw new GoogleNewsResolveError('NO_FETCH', 'Se requiere Node.js 18+ o una función fetch.');
  }

  let lastError;
  for (let attempt = 0; attempt <= options.retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);
    const onAbort = () => controller.abort();
    options.signal?.addEventListener?.('abort', onAbort, { once: true });

    try {
      const response = await fetchFn(url, {
        redirect: 'follow',
        ...requestOptions,
        signal: controller.signal,
      });

      const finalUrl = normalizeUrl(response.url || url);
      const status = Number(response.status || 0);

      if (status === 429) {
        throw new GoogleNewsResolveError('RATE_LIMITED', 'Google ha limitado temporalmente las peticiones.', {
          status,
          retryAfterMs: retryAfterMs(response),
        });
      }
      if (status === 403 || status >= 500) {
        throw new GoogleNewsResolveError('HTTP_RETRYABLE', `Respuesta HTTP temporal ${status}.`, {
          status,
        });
      }
      if (!response.ok) {
        throw new GoogleNewsResolveError('HTTP_ERROR', `Respuesta HTTP ${status}.`, { status });
      }

      const contentLength = Number(response.headers?.get?.('content-length'));
      if (Number.isFinite(contentLength) && contentLength > options.maxBytes) {
        throw new GoogleNewsResolveError(
          'RESPONSE_TOO_LARGE',
          `La respuesta supera el límite de ${options.maxBytes} bytes.`
        );
      }

      const body = await response.text();
      if (Buffer.byteLength(body, 'utf8') > options.maxBytes) {
        throw new GoogleNewsResolveError(
          'RESPONSE_TOO_LARGE',
          `La respuesta supera el límite de ${options.maxBytes} bytes.`
        );
      }

      return { body, finalUrl, status, headers: response.headers };
    } catch (error) {
      if (error?.name === 'AbortError') {
        lastError = new GoogleNewsResolveError('TIMEOUT', `La petición superó ${options.timeoutMs} ms.`, {
          cause: error,
        });
      } else if (error instanceof GoogleNewsResolveError) {
        lastError = error;
      } else {
        lastError = new GoogleNewsResolveError('NETWORK_ERROR', error?.message || 'Error de red.', {
          cause: error,
        });
      }

      if (attempt >= options.retries || !shouldRetry(lastError)) throw lastError;
      const wait =
        lastError.retryAfterMs ??
        options.backoffMs * 2 ** attempt + Math.floor(Math.random() * Math.max(50, options.backoffMs / 3));
      await sleep(wait);
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener?.('abort', onAbort);
    }
  }

  throw lastError;
}

function mergedOptions(options = {}) {
  const result = { ...DEFAULT_OPTIONS, ...options };
  result.timeoutMs = Math.max(1_000, Number(result.timeoutMs) || DEFAULT_OPTIONS.timeoutMs);
  result.maxBytes = Math.max(650_000, Number(result.maxBytes) || DEFAULT_OPTIONS.maxBytes);
  result.retries = Math.max(0, Math.min(8, Number(result.retries) || 0));
  result.backoffMs = Math.max(0, Number(result.backoffMs) || 0);
  return result;
}

function localeQuery(options) {
  const query = new URLSearchParams({ hl: options.hl, gl: options.gl, ceid: options.ceid });
  return query.toString();
}

async function resolveViaGoogleRpc(input, articleId, options) {
  const query = localeQuery(options);
  const candidates = [];
  const normalizedInput = normalizeUrl(input);
  if (normalizedInput && isGoogleNewsUrl(normalizedInput)) candidates.push(normalizedInput);
  candidates.push(
    `https://news.google.com/articles/${articleId}?${query}`,
    `https://news.google.com/rss/articles/${articleId}?${query}`
  );

  const uniqueCandidates = [...new Set(candidates)];
  const failures = [];

  for (const pageUrl of uniqueCandidates) {
    try {
      const page = await requestText(
        pageUrl,
        {
          method: 'GET',
          headers: {
            accept: 'text/html,application/xhtml+xml',
            'accept-language': `${options.hl},es;q=0.9,en;q=0.7`,
            'user-agent': options.userAgent,
          },
        },
        options
      );

      if (page.finalUrl) {
        const finalHost = new URL(page.finalUrl).hostname;
        if (finalHost === 'consent.google.com') {
          throw new GoogleNewsResolveError(
            'CONSENT_REQUIRED',
            'Google redirigió a su página de consentimiento.',
            { pageUrl }
          );
        }
        if (!isRejectedFinalHost(finalHost)) {
          return { url: validatePublisherUrl(page.finalUrl), method: 'http-redirect', pageUrl };
        }
      }

      const params = decodingParamsFromHtml(page.body, articleId);
      if (!params) {
        failures.push(`${pageUrl}: no contiene data-n-a-sg/data-n-a-ts`);
        continue;
      }

      const rpc = await requestText(
        'https://news.google.com/_/DotsSplashUi/data/batchexecute?rpcids=Fbv4je',
        {
          method: 'POST',
          headers: {
            accept: '*/*',
            'accept-language': `${options.hl},es;q=0.9,en;q=0.7`,
            'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
            origin: 'https://news.google.com',
            referer: pageUrl,
            'user-agent': options.userAgent,
          },
          body: batchexecuteBody(params.id || articleId, params, options),
        },
        options
      );

      return { url: parseBatchexecute(rpc.body), method: 'google-news-rpc', pageUrl };
    } catch (error) {
      failures.push(`${pageUrl}: ${error.code || error.name || 'ERROR'} ${error.message}`);
      if (error.code === 'CONSENT_REQUIRED') continue;
      if (error.code === 'RATE_LIMITED') throw error;
    }
  }

  throw new GoogleNewsResolveError(
    'NO_SIGNATURE',
    'No se pudieron obtener los parámetros firmados necesarios para resolver el enlace.',
    { failures }
  );
}

async function resolveGoogleNewsUrlDetailed(input, rawOptions = {}) {
  const options = mergedOptions(rawOptions);
  const normalized = normalizeUrl(input);

  if (normalized && !isGoogleNewsUrl(normalized)) {
    return {
      input: normalized,
      url: validatePublisherUrl(normalized),
      id: null,
      method: 'direct',
      cached: false,
    };
  }

  const articleId = articleIdFromUrl(input);
  const cacheKey = `${options.ceid}:${articleId}`;
  const cached = memoryCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return { ...cached.value, cached: true };
  if (cached) memoryCache.delete(cacheKey);

  const legacyUrl = decodeGoogleIdLocally(articleId);
  if (legacyUrl) {
    const result = {
      input: normalized || String(input),
      url: validatePublisherUrl(legacyUrl),
      id: articleId,
      method: 'legacy-protobuf',
      cached: false,
    };
    memoryCache.set(cacheKey, { value: result, expiresAt: Date.now() + options.cacheTtlMs });
    return result;
  }

  if (inFlight.has(cacheKey)) return inFlight.get(cacheKey);

  const promise = (async () => {
    const resolved = await resolveViaGoogleRpc(input, articleId, options);
    const result = {
      input: normalized || String(input),
      url: validatePublisherUrl(resolved.url),
      id: articleId,
      method: resolved.method,
      pageUrl: resolved.pageUrl,
      cached: false,
    };
    memoryCache.set(cacheKey, { value: result, expiresAt: Date.now() + options.cacheTtlMs });
    return result;
  })();

  inFlight.set(cacheKey, promise);
  try {
    return await promise;
  } finally {
    inFlight.delete(cacheKey);
  }
}

async function resolveGoogleNewsUrl(input, options = {}) {
  return (await resolveGoogleNewsUrlDetailed(input, options)).url;
}

/**
 * Adaptador para Real Hala Madrid. Devuelve metadatos con los nombres que usa el
 * recopilador actual; en caso de fallo lanza un error explícito y nunca entrega
 * una imagen de Google como si fuera el artículo.
 */
async function resolveArticleUrl(input, options = {}) {
  try {
    const result = await resolveGoogleNewsUrlDetailed(input, options);
    return {
      originalUrl: normalizeUrl(input) || String(input || ''),
      url: result.url,
      resolvedUrl: result.url,
      finalUrl: result.url,
      method: result.method,
      resolutionMethod: result.method,
      usable: true,
      warnings: [],
      id: result.id,
      cached: result.cached,
    };
  } catch (error) {
    if (options.softFail) {
      return {
        originalUrl: normalizeUrl(input) || String(input || ''),
        url: null,
        resolvedUrl: null,
        finalUrl: null,
        method: 'google-news-unresolved',
        resolutionMethod: 'google-news-unresolved',
        usable: false,
        warnings: [error.message],
        errorCode: error.code || 'RESOLVE_ERROR',
      };
    }
    throw error;
  }
}

async function resolveMany(inputs, rawOptions = {}) {
  const options = mergedOptions(rawOptions);
  const concurrency = Math.max(
    1,
    Math.min(8, rawOptions.concurrency == null ? 2 : Number(rawOptions.concurrency) || 2)
  );
  const delayMs = Math.max(
    0,
    rawOptions.delayMs == null ? 350 : Number(rawOptions.delayMs) || 0
  );
  const values = Array.from(inputs || []);
  const results = new Array(values.length);
  let cursor = 0;

  async function worker() {
    while (true) {
      const index = cursor++;
      if (index >= values.length) return;
      const input = values[index];
      try {
        const resolved = await resolveGoogleNewsUrlDetailed(input, options);
        results[index] = { input, ...resolved, error: null };
      } catch (error) {
        results[index] = {
          input,
          url: null,
          error: {
            code: error.code || 'RESOLVE_ERROR',
            message: error.message,
            status: error.status,
            failures: error.failures,
          },
        };
      }
      if (delayMs > 0 && index < values.length - 1) await sleep(delayMs);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, values.length || 1) }, worker));
  return results;
}

function clearResolverCache() {
  memoryCache.clear();
  inFlight.clear();
}

module.exports = {
  GoogleNewsResolveError,
  articleIdFromUrl,
  batchexecuteBody,
  clearResolverCache,
  decodeGoogleIdLocally,
  decodingParamsFromHtml,
  isGoogleNewsUrl,
  isRejectedFinalHost,
  normalizeUrl,
  parseBatchexecute,
  resolveArticleUrl,
  resolveGoogleNewsUrl,
  resolveGoogleNewsUrlDetailed,
  resolveMany,
  validatePublisherUrl,
  constants: { DEFAULT_OPTIONS },
};
