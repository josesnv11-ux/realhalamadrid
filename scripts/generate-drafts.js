'use strict';

/**
 * Real Hala Madrid — generador de borradores con fuentes propias.
 *
 * Objetivos:
 * - Recopilar únicamente información accesible en las URLs de origen.
 * - Agrupar de forma conservadora noticias sobre el mismo acontecimiento.
 * - Hacer una sola llamada normal a Gemini, sin Google Search ni otras tools.
 * - Guardar siempre un borrador pendiente de revisión; nunca publicar.
 *
 * Compatible con Node.js 22 y sin dependencias externas.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '..');
const candidatesFile = path.join(root, 'data', 'candidates.json');
const draftsFile = path.join(root, 'data', 'drafts.json');

const CONFIG = Object.freeze({
  maxCandidatesToInspect: Number(process.env.MAX_CANDIDATES_TO_INSPECT || 12),
  maxSourcesPerDraft: Number(process.env.MAX_SOURCES_PER_DRAFT || 5),
  requestTimeoutMs: Number(process.env.SOURCE_TIMEOUT_MS || 15000),
  maxRedirects: 5,
  maxHtmlBytes: 1_500_000,
  maxEvidenceCharsPerSource: 8_000,
  maxPromptEvidenceChars: 28_000,
  minimumUsefulTextChars: 260,
  clusterWindowHours: 96,
});

const STOP_WORDS = new Set([
  'a', 'al', 'algo', 'ante', 'bajo', 'cada', 'como', 'con', 'contra', 'cual',
  'cuando', 'de', 'del', 'desde', 'donde', 'dos', 'el', 'ella', 'en', 'entre',
  'era', 'es', 'esa', 'ese', 'eso', 'esta', 'este', 'esto', 'fue', 'ha', 'hacia',
  'hasta', 'hay', 'la', 'las', 'le', 'les', 'lo', 'los', 'mas', 'más', 'me', 'mi',
  'mientras', 'muy', 'ni', 'no', 'nos', 'o', 'para', 'pero', 'por', 'porque', 'que',
  'qué', 'se', 'segun', 'según', 'ser', 'si', 'sin', 'sobre', 'son', 'su', 'sus',
  'tambien', 'también', 'tras', 'tu', 'un', 'una', 'uno', 'unos', 'unas', 'ya',
  'real', 'madrid', 'club', 'equipo', 'noticia', 'noticias', 'ultima', 'última',
]);

const GENERIC_EVENT_WORDS = new Set([
  'actualidad', 'apunta', 'asegura', 'caso', 'dice', 'futuro', 'informacion',
  'información', 'mercado', 'opcion', 'opción', 'posible', 'podria', 'podría',
  'situacion', 'situación', 'tema', 'ultima', 'última', 'nuevo', 'nueva',
]);

const ATTRIBUTION_MARKERS = [
  'según', 'de acuerdo con', 'informa', 'publica', 'apunta', 'asegura', 'sostiene',
  'señala', 'explica', 'recoge', 'atribuye', 'sitúa', 'adelanta', 'fuente',
];

const AGGREGATOR_HOSTS = new Set([
  'news.google.com', 'google.com', 'www.google.com', 'google.es', 'www.google.es',
]);

const TOKEN_ALIASES = new Map([
  ['confirmacion', 'confirmar'], ['confirmada', 'confirmar'], ['confirmado', 'confirmar'],
  ['confirma', 'confirmar'], ['confirman', 'confirmar'],
  ['renovacion', 'renovar'], ['renovada', 'renovar'], ['renovado', 'renovar'],
  ['renueva', 'renovar'], ['renuevan', 'renovar'],
  ['fichaje', 'fichar'], ['fichajes', 'fichar'], ['fichado', 'fichar'], ['ficha', 'fichar'],
  ['cesion', 'ceder'], ['cedido', 'ceder'], ['cedida', 'ceder'],
  ['salida', 'salir'], ['sale', 'salir'], ['dejara', 'salir'],
]);

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(temporary, file);
}

function normalizeText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[^a-z0-9áéíóúüñ]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripOutletSuffix(title) {
  const value = String(title || '').trim();
  // Google News suele añadir « - Nombre del medio» al final.
  return value.replace(/\s+-\s+[^-]{2,60}$/u, '').trim();
}

function meaningfulTokens(value) {
  return new Set(
    normalizeText(stripOutletSuffix(value))
      .split(' ')
      .filter((token) => token.length >= 3 && !STOP_WORDS.has(token))
      .map((token) => TOKEN_ALIASES.get(token) || token),
  );
}

function eventTokens(value) {
  return new Set([...meaningfulTokens(value)].filter((token) => !GENERIC_EVENT_WORDS.has(token)));
}

function intersectionSize(left, right) {
  let count = 0;
  for (const value of left) if (right.has(value)) count += 1;
  return count;
}

function jaccard(left, right) {
  if (!left.size || !right.size) return 0;
  const shared = intersectionSize(left, right);
  return shared / (left.size + right.size - shared);
}

function containment(left, right) {
  if (!left.size || !right.size) return 0;
  return intersectionSize(left, right) / Math.min(left.size, right.size);
}

function candidateDate(candidate) {
  const raw = candidate.originalDate || candidate.publishedAt || candidate.discoveredAt;
  const parsed = raw ? new Date(raw) : new Date(0);
  return Number.isNaN(parsed.getTime()) ? new Date(0) : parsed;
}

function withinClusterWindow(left, right) {
  const difference = Math.abs(candidateDate(left).getTime() - candidateDate(right).getTime());
  // Las fechas ausentes no deben impedir una comparación conservadora por título.
  if (!candidateDate(left).getTime() || !candidateDate(right).getTime()) return true;
  return difference <= CONFIG.clusterWindowHours * 60 * 60 * 1000;
}

function looksLikeSameEvent(left, right) {
  if (!withinClusterWindow(left, right)) return false;

  const leftTitle = eventTokens(left.title);
  const rightTitle = eventTokens(right.title);
  const sharedTitle = intersectionSize(leftTitle, rightTitle);
  const titleJaccard = jaccard(leftTitle, rightTitle);
  const titleContainment = containment(leftTitle, rightTitle);

  // Regla principal: coincidencia fuerte en el acontecimiento, no solo en el protagonista.
  if (sharedTitle >= 4 && (titleJaccard >= 0.42 || titleContainment >= 0.68)) return true;

  // El extracto accesible de la fuente puede confirmar una paráfrasis del mismo hecho.
  const leftContext = eventTokens(`${left.title} ${left.evidence?.description || ''}`);
  const rightContext = eventTokens(`${right.title} ${right.evidence?.description || ''}`);
  const sharedContext = intersectionSize(leftContext, rightContext);
  const contextJaccard = jaccard(leftContext, rightContext);

  return sharedTitle >= 3 && sharedContext >= 6 && titleJaccard >= 0.30 && contextJaccard >= 0.44;
}

function buildConservativeClusters(candidates) {
  const clusters = [];
  for (const candidate of candidates) {
    // Una noticia solo entra en un grupo si coincide con todos sus miembros.
    // Así evitamos cadenas A≈B≈C donde A y C tratan asuntos distintos.
    const cluster = clusters.find((item) => item.every((member) => looksLikeSameEvent(candidate, member)));
    if (cluster) cluster.push(candidate);
    else clusters.push([candidate]);
  }
  return clusters;
}

function safeUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return ['http:', 'https:'].includes(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

function isAggregatorUrl(value) {
  const url = safeUrl(value);
  return !url || AGGREGATOR_HOSTS.has(url.hostname.toLowerCase());
}

function decodeGoogleNewsUrl(value) {
  const url = safeUrl(value);
  if (!url || url.hostname !== 'news.google.com') return null;
  const match = url.pathname.match(/\/(?:articles|read)\/([^/?]+)/);
  if (!match) return null;

  try {
    const encoded = match[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = encoded.padEnd(Math.ceil(encoded.length / 4) * 4, '=');
    const decoded = Buffer.from(padded, 'base64').toString('utf8');
    const found = decoded.match(/https?:\/\/[^\u0000-\u0020"'<>\\]+/u);
    if (!found) return null;
    const clean = found[0].replace(/[\])},.;]+$/u, '');
    return safeUrl(clean)?.href || null;
  } catch {
    return null;
  }
}

function decodeEntities(value) {
  const named = {
    amp: '&', apos: "'", gt: '>', lt: '<', nbsp: ' ', quot: '"',
    aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú',
    ntilde: 'ñ', Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó',
    Uacute: 'Ú', Ntilde: 'Ñ', uuml: 'ü', Uuml: 'Ü',
  };
  return String(value || '')
    .replace(/&#(\d+);/g, (_, number) => String.fromCodePoint(Number(number)))
    .replace(/&#x([0-9a-f]+);/gi, (_, number) => String.fromCodePoint(parseInt(number, 16)))
    .replace(/&([a-z]+);/gi, (entity, name) => named[name] ?? entity);
}

function plainText(html) {
  return decodeEntities(
    String(html || '')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' '),
  ).replace(/\s+/g, ' ').trim();
}

function metaContent(html, key) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["'][^>]*>`, 'i'),
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["'][^>]*>`, 'i'),
  ];
  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match) return plainText(match[1]);
  }
  return '';
}

function canonicalUrl(html, baseUrl) {
  const match = html.match(/<link[^>]+rel=["'][^"']*canonical[^"']*["'][^>]+href=["']([^"']+)["'][^>]*>/i)
    || html.match(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["'][^"']*canonical[^"']*["'][^>]*>/i);
  if (!match) return null;
  try {
    return new URL(decodeEntities(match[1]), baseUrl).href;
  } catch {
    return null;
  }
}

function findExternalOriginalUrl(html, baseUrl) {
  const preferred = [
    canonicalUrl(html, baseUrl),
    metaContent(html, 'og:url'),
  ].filter(Boolean);

  for (const value of preferred) {
    const url = safeUrl(value);
    if (url && !isAggregatorUrl(url.href)) return url.href;
  }

  const links = [...String(html || '').matchAll(/<a\b[^>]+href=["'](https?:\/\/[^"']+)["']/gi)]
    .map((match) => decodeEntities(match[1]));
  for (const value of links) {
    const url = safeUrl(value);
    if (url && !isAggregatorUrl(url.href)) return url.href;
  }
  return null;
}

function jsonLdArticles(html) {
  const articles = [];
  const scripts = String(html || '').matchAll(
    /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  );

  function visit(value) {
    if (!value) return;
    if (Array.isArray(value)) return value.forEach(visit);
    if (typeof value !== 'object') return;
    const types = Array.isArray(value['@type']) ? value['@type'] : [value['@type']];
    if (types.some((type) => /Article|NewsArticle|ReportageNewsArticle/i.test(String(type)))) {
      articles.push(value);
    }
    if (value['@graph']) visit(value['@graph']);
  }

  for (const match of scripts) {
    try { visit(JSON.parse(decodeEntities(match[1]).trim())); } catch { /* JSON-LD defectuoso: se ignora. */ }
  }
  return articles;
}

function extractArticle(html, finalUrl, candidate) {
  const ld = jsonLdArticles(html)[0] || {};
  const title = plainText(ld.headline)
    || metaContent(html, 'og:title')
    || plainText(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1])
    || stripOutletSuffix(candidate.title);
  const description = plainText(ld.description)
    || metaContent(html, 'description')
    || metaContent(html, 'og:description');

  const paragraphMatches = [...String(html || '').matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)];
  const paragraphs = paragraphMatches
    .map((match) => plainText(match[1]))
    .filter((text) => text.length >= 45)
    .filter((text) => !/cookies?|suscr[ií]bete|publicidad|newsletter|iniciar sesi[oó]n/i.test(text));

  const articleBody = plainText(ld.articleBody);
  const pieces = [description, articleBody, ...paragraphs];
  const seen = new Set();
  const unique = [];
  for (const piece of pieces) {
    const key = normalizeText(piece).slice(0, 220);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(piece);
  }

  const body = unique.join('\n\n').slice(0, CONFIG.maxEvidenceCharsPerSource);
  const publishedAt = String(ld.datePublished || metaContent(html, 'article:published_time') || candidate.originalDate || '');
  const author = typeof ld.author === 'string'
    ? ld.author
    : plainText(Array.isArray(ld.author) ? ld.author.map((item) => item?.name).filter(Boolean).join(', ') : ld.author?.name);

  return {
    title,
    description,
    body,
    publishedAt,
    author,
    canonicalUrl: canonicalUrl(html, finalUrl) || finalUrl,
  };
}

async function fetchHtml(url, redirectCount = 0) {
  const target = safeUrl(url);
  if (!target) throw new Error('URL no válida');
  if (redirectCount > CONFIG.maxRedirects) throw new Error('Demasiadas redirecciones');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONFIG.requestTimeoutMs);
  let response;
  try {
    response = await fetch(target, {
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        'user-agent': 'RealHalaMadridBot/1.0 (+news-draft; respectful-fetch)',
        accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
        'accept-language': 'es-ES,es;q=0.9,en;q=0.4',
      },
    });
  } finally {
    clearTimeout(timer);
  }

  if ([301, 302, 303, 307, 308].includes(response.status)) {
    const location = response.headers.get('location');
    if (!location) throw new Error(`Redirección ${response.status} sin destino`);
    return fetchHtml(new URL(location, target).href, redirectCount + 1);
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);

  const type = response.headers.get('content-type') || '';
  if (!/text\/html|application\/xhtml\+xml/i.test(type)) {
    throw new Error(`Tipo de contenido no admitido: ${type || 'desconocido'}`);
  }

  const declaredLength = Number(response.headers.get('content-length') || 0);
  if (declaredLength > CONFIG.maxHtmlBytes) throw new Error('Página demasiado grande');
  const html = (await response.text()).slice(0, CONFIG.maxHtmlBytes);
  return { html, finalUrl: target.href };
}

async function resolveAndCollect(candidate) {
  const suppliedOriginal = candidate.originalUrl || candidate.articleUrl;
  const decodedOriginal = decodeGoogleNewsUrl(candidate.sourceUrl);
  const attempts = [suppliedOriginal, decodedOriginal, candidate.sourceUrl]
    .filter(Boolean)
    .filter((value, index, all) => all.indexOf(value) === index);
  const errors = [];

  for (const attempt of attempts) {
    try {
      const first = await fetchHtml(attempt);
      let originalUrl = first.finalUrl;
      let page = first;

      if (isAggregatorUrl(originalUrl)) {
        const external = findExternalOriginalUrl(first.html, first.finalUrl);
        if (!external) throw new Error('El agregador no expuso una URL original accesible');
        page = await fetchHtml(external);
        originalUrl = page.finalUrl;
      }
      if (isAggregatorUrl(originalUrl)) throw new Error('No se pudo salir del agregador');

      const article = extractArticle(page.html, originalUrl, candidate);
      if (article.body.length < CONFIG.minimumUsefulTextChars) {
        throw new Error(`Contenido accesible insuficiente (${article.body.length} caracteres)`);
      }

      return {
        accessible: true,
        originalUrl: safeUrl(article.canonicalUrl)?.href || originalUrl,
        sourceName: candidate.sourceName || new URL(originalUrl).hostname,
        sourceTitle: article.title || stripOutletSuffix(candidate.title),
        publishedAt: article.publishedAt || candidate.originalDate || '',
        author: article.author || '',
        description: article.description || '',
        excerpt: article.body,
        retrievedAt: new Date().toISOString(),
      };
    } catch (error) {
      errors.push(`${attempt}: ${error.message}`);
    }
  }

  return {
    accessible: false,
    originalUrl: suppliedOriginal || decodedOriginal || candidate.sourceUrl || '',
    sourceName: candidate.sourceName || '',
    sourceTitle: stripOutletSuffix(candidate.title),
    publishedAt: candidate.originalDate || '',
    error: errors.join(' | ').slice(0, 1000) || 'No hay URL accesible',
  };
}

function sourceKey(candidate) {
  return String(candidate.id || candidate.sourceId || candidate.sourceUrl || candidate.title || '');
}

function alreadyUsedCandidateIds(drafts) {
  const ids = new Set();
  for (const draft of drafts) {
    if (draft.sourceId) ids.add(String(draft.sourceId));
    for (const id of draft.candidateIds || []) ids.add(String(id));
  }
  return ids;
}

function chooseCluster(clusters) {
  const usable = clusters
    .map((cluster, index) => ({
      cluster,
      index,
      accessible: cluster.filter((item) => item.evidence?.accessible).length,
    }))
    .filter((item) => item.accessible > 0);

  // Conserva el orden original, pero prioriza un grupo con varias fuentes accesibles.
  usable.sort((left, right) => {
    const multiSourceDifference = Math.min(right.accessible, 2) - Math.min(left.accessible, 2);
    return multiSourceDifference || left.index - right.index;
  });
  return usable[0]?.cluster || null;
}

function compactEvidence(cluster) {
  let remaining = CONFIG.maxPromptEvidenceChars;
  const evidence = [];
  for (const candidate of cluster.filter((item) => item.evidence?.accessible).slice(0, CONFIG.maxSourcesPerDraft)) {
    const source = candidate.evidence;
    const excerpt = source.excerpt.slice(0, Math.max(0, remaining));
    if (!excerpt) break;
    evidence.push({
      id: sourceKey(candidate),
      sourceName: source.sourceName,
      sourceTitle: source.sourceTitle,
      originalUrl: source.originalUrl,
      publishedAt: source.publishedAt,
      author: source.author,
      excerpt,
    });
    remaining -= excerpt.length;
  }
  return evidence;
}

function buildPrompt(cluster, evidence) {
  const input = evidence.map((source, index) => [
    `FUENTE ${index + 1}`,
    `id: ${source.id}`,
    `medio: ${source.sourceName}`,
    `titular original: ${source.sourceTitle}`,
    `url original: ${source.originalUrl}`,
    `fecha publicada: ${source.publishedAt || 'no disponible'}`,
    `autor: ${source.author || 'no disponible'}`,
    'contenido accesible:',
    source.excerpt,
  ].join('\n')).join('\n\n---\n\n');

  return `Eres editor de Real Hala Madrid, un medio deportivo independiente, neutral y sin opiniones del propietario ni del equipo editorial.

Redacta UN artículo periodístico original y completo en español usando EXCLUSIVAMENTE la evidencia incluida al final. No busques en Internet, no uses conocimiento externo y no rellenes lagunas. Si varias fuentes repiten el mismo acontecimiento, intégralas sin duplicar. Si discrepan, explica las versiones y atribuye cada una. No mezcles acontecimientos diferentes aunque compartan jugador, club o competición.

REGLAS OBLIGATORIAS
1. Distingue hechos comprobables de informaciones atribuidas, rumores, especulaciones y opiniones de las fuentes.
2. Toda afirmación no oficial debe quedar atribuida con expresiones como «según…», «informa…» o «apunta…».
3. No inventes citas, cifras, lesiones, fechas, acuerdos, decisiones, antecedentes ni contexto.
4. Escribe con tono profesional y neutral; evita «creemos», «opinamos», «debería» y juicios personales.
5. Crea tres titulares naturales: informativo, atractivo y SEO. Elige como title el más atractivo que siga fielmente la evidencia. Nada de clickbait engañoso.
6. Produce 6 a 10 párrafos sustanciales. Parafrasea: no copies frases largas de las fuentes.
7. Usa solo las URLs originales proporcionadas. No inventes ni transformes enlaces.
8. Si la evidencia no permite sostener una conclusión, indícalo expresamente.

Devuelve SOLO JSON válido con esta forma exacta:
{
  "title": "titular elegido",
  "headlineOptions": {
    "informative": "...",
    "engaging": "...",
    "seo": "..."
  },
  "summary": "resumen de dos o tres frases",
  "informationType": "official | attributed_report | rumor | analysis | unverified",
  "paragraphs": ["párrafo 1", "párrafo 2"],
  "sources": [
    {"id": "id exacto de FUENTE", "name": "medio", "url": "url original exacta"}
  ],
  "claims": [
    {"text": "afirmación importante", "status": "fact | attributed_report | rumor | opinion", "sourceIds": ["id exacto"]}
  ],
  "verificationNeeded": ["comprobación pendiente concreta"]
}

CANDIDATOS AGRUPADOS: ${cluster.map((item) => item.title).join(' | ')}

EVIDENCIA:
${input}`;
}

function extractGeminiText(payload) {
  return (payload.candidates?.[0]?.content?.parts || []).map((part) => part.text || '').join('').trim();
}

function parseJsonResponse(text) {
  const clean = String(text || '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(clean);
}

async function callGemini(prompt) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('Falta GEMINI_API_KEY');
  const model = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
  const endpoint = process.env.GEMINI_API_URL
    || `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.35,
        topP: 0.85,
        maxOutputTokens: 4096,
      },
      // Deliberadamente no se habilitan herramientas externas.
    }),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 800);
    throw new Error(`Gemini HTTP ${response.status}: ${detail}`);
  }
  const payload = await response.json();
  return parseJsonResponse(extractGeminiText(payload));
}

function stringValue(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function stringArray(value) {
  return Array.isArray(value) ? value.map(stringValue).filter(Boolean) : [];
}

function sentenceList(value) {
  return String(value || '').split(/(?<=[.!?])\s+/u).map((item) => item.trim()).filter(Boolean);
}

function copiedPassages(articleText, evidence) {
  const sourceSentences = evidence.flatMap((source) => sentenceList(source.excerpt))
    .filter((sentence) => normalizeText(sentence).split(' ').length >= 14);
  const articleSentences = sentenceList(articleText);
  const matches = [];
  for (const sentence of articleSentences) {
    const normalized = normalizeText(sentence);
    if (normalized.split(' ').length < 14) continue;
    if (sourceSentences.some((source) => normalizeText(source) === normalized)) matches.push(sentence);
  }
  return matches;
}

function validateAndBuildDraft(raw, cluster, evidence) {
  const allowedTypes = new Set(['official', 'attributed_report', 'rumor', 'analysis', 'unverified']);
  const allowedClaimStatuses = new Set(['fact', 'attributed_report', 'rumor', 'opinion']);
  const allowedById = new Map(evidence.map((source) => [String(source.id), source]));
  const allowedUrls = new Set(evidence.map((source) => source.originalUrl));

  const headlineOptions = {
    informative: stringValue(raw?.headlineOptions?.informative),
    engaging: stringValue(raw?.headlineOptions?.engaging),
    seo: stringValue(raw?.headlineOptions?.seo),
  };
  const title = stringValue(raw?.title) || headlineOptions.engaging || headlineOptions.informative;
  const summary = stringValue(raw?.summary);
  const paragraphs = stringArray(raw?.paragraphs);
  const informationType = allowedTypes.has(raw?.informationType) ? raw.informationType : 'unverified';

  if (!title || !summary || paragraphs.length < 4) {
    throw new Error('Gemini devolvió un borrador incompleto (título, resumen o párrafos insuficientes)');
  }

  const sources = [];
  for (const item of Array.isArray(raw?.sources) ? raw.sources : []) {
    const id = String(item?.id || '');
    const source = allowedById.get(id);
    if (!source || item?.url !== source.originalUrl || !allowedUrls.has(item.url)) continue;
    if (sources.some((existing) => existing.id === id)) continue;
    sources.push({
      id,
      name: source.sourceName,
      title: source.sourceTitle,
      url: source.originalUrl,
      publishedAt: source.publishedAt || '',
      retrievedAt: new Date().toISOString(),
    });
  }
  if (!sources.length) {
    // La atribución se reconstruye de forma segura con la evidencia realmente enviada.
    for (const source of evidence) {
      sources.push({
        id: String(source.id),
        name: source.sourceName,
        title: source.sourceTitle,
        url: source.originalUrl,
        publishedAt: source.publishedAt || '',
        retrievedAt: new Date().toISOString(),
      });
    }
  }

  const claims = [];
  for (const item of Array.isArray(raw?.claims) ? raw.claims : []) {
    const text = stringValue(item?.text);
    const status = allowedClaimStatuses.has(item?.status) ? item.status : 'attributed_report';
    const sourceIds = stringArray(item?.sourceIds).filter((id) => allowedById.has(id));
    if (text && sourceIds.length) claims.push({ text, status, sourceIds });
  }

  const completeText = `${title}\n${summary}\n${paragraphs.join('\n')}`;
  const normalizedCompleteText = normalizeText(completeText);
  const checks = [];
  checks.push({
    name: 'sufficient_structure',
    passed: paragraphs.length >= 6 && paragraphs.every((paragraph) => paragraph.length >= 80),
    detail: `${paragraphs.length} párrafos`,
  });
  checks.push({
    name: 'original_urls_only',
    passed: sources.every((source) => allowedUrls.has(source.url)),
    detail: `${sources.length} fuentes válidas`,
  });
  checks.push({
    name: 'neutral_voice',
    passed: !/(^|\s)(creemos|opinamos|consideramos|en nuestra opinion|en nuestra opinión)(\s|$)/i.test(normalizedCompleteText),
    detail: 'Sin primera persona editorial detectada',
  });
  const needsAttribution = ['attributed_report', 'rumor', 'unverified'].includes(informationType);
  checks.push({
    name: 'rumor_attribution',
    passed: !needsAttribution || ATTRIBUTION_MARKERS.some((marker) => normalizedCompleteText.includes(normalizeText(marker))),
    detail: needsAttribution ? 'La información no oficial debe estar atribuida' : 'No aplicable',
  });
  const copies = copiedPassages(completeText, evidence);
  checks.push({
    name: 'no_verbatim_copy',
    passed: copies.length === 0,
    detail: copies.length ? `${copies.length} frase(s) larga(s) coincidente(s)` : 'Sin frases largas idénticas',
  });
  checks.push({
    name: 'claim_traceability',
    passed: claims.length > 0 && claims.every((claim) => claim.sourceIds.length > 0),
    detail: `${claims.length} afirmaciones trazables`,
  });

  const candidateIds = cluster.map(sourceKey);
  const id = crypto.createHash('sha256').update(candidateIds.slice().sort().join('|')).digest('hex').slice(0, 20);
  const allChecksPassed = checks.every((check) => check.passed);

  return {
    id,
    sourceId: candidateIds[0], // Compatibilidad con borradores anteriores.
    candidateIds,
    eventFingerprint: id,
    sourceTitle: cluster[0].title,
    sourceUrl: sources[0]?.url || cluster[0].sourceUrl,
    sourceName: sources[0]?.name || cluster[0].sourceName,
    createdAt: new Date().toISOString(),
    status: 'pending_review',
    autoPublish: false,
    requiresApproval: true,
    needsFactCheck: true,
    informationType,
    title,
    headlineOptions,
    summary,
    paragraphs,
    sources,
    claims,
    verificationNeeded: stringArray(raw?.verificationNeeded),
    qualityChecks: {
      passed: allChecksPassed,
      checks,
    },
    notice: 'BORRADOR PENDIENTE DE REVISIÓN. No publicar sin leer las fuentes originales y confirmar que las atribuciones son fieles.',
  };
}

async function main() {
  const candidates = readJson(candidatesFile, []);
  const drafts = readJson(draftsFile, []);
  if (!Array.isArray(candidates) || !Array.isArray(drafts)) {
    throw new Error('Los archivos JSON deben contener listas');
  }

  const used = alreadyUsedCandidateIds(drafts);
  const pending = candidates
    .filter((candidate) => candidate?.status === 'pending_review')
    .filter((candidate) => !used.has(sourceKey(candidate)))
    .slice(0, CONFIG.maxCandidatesToInspect);

  if (!pending.length) {
    console.log('No hay candidatos nuevos pendientes de revisión.');
    return;
  }

  // La recopilación se hace en GitHub Actions, antes de llamar a Gemini.
  // Se limita la concurrencia para no sobrecargar las fuentes.
  for (const candidate of pending) {
    candidate.evidence = await resolveAndCollect(candidate);
    const state = candidate.evidence.accessible ? 'accesible' : 'no accesible';
    console.log(`Fuente ${state}: ${candidate.title}`);
  }

  const clusters = buildConservativeClusters(pending);
  const cluster = chooseCluster(clusters);
  if (!cluster) {
    console.log('No se encontró contenido original accesible suficiente. No se llama a Gemini ni se crea un borrador.');
    return;
  }

  const evidence = compactEvidence(cluster);
  if (!evidence.length) {
    console.log('El grupo seleccionado no contiene evidencia utilizable.');
    return;
  }

  const prompt = buildPrompt(cluster, evidence);
  const generated = await callGemini(prompt); // Una sola petición, sin búsqueda web.
  const draft = validateAndBuildDraft(generated, cluster, evidence);
  drafts.push(draft);
  writeJsonAtomic(draftsFile, drafts); // Único archivo del sitio que modifica este programa.

  console.log(`Borrador ${draft.id} guardado en data/drafts.json.`);
  console.log(`Candidatos agrupados: ${draft.candidateIds.length}. Fuentes originales: ${draft.sources.length}.`);
  console.log('Estado: pending_review. Publicación automática: desactivada.');
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.stack || error.message || error);
    process.exitCode = 1;
  });
}

module.exports = {
  buildConservativeClusters,
  buildPrompt,
  decodeGoogleNewsUrl,
  extractArticle,
  looksLikeSameEvent,
  normalizeText,
  validateAndBuildDraft,
};
