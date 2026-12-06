"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const {
  extractArticle,
  isGoogleNewsUrl,
  normalizeUrl,
  normalizeWhitespace
} = require("./article-extractor");

const root = path.resolve(__dirname, "..");
const candidatesFile = path.join(root, "data", "candidates.json");
const draftsFile = path.join(root, "data", "drafts.json");
const newsFile = path.join(root, "data", "news.json");

function numberFromEnv(name, fallback, min, max) {
  const parsed = Number.parseInt(process.env[name] || "", 10);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

function boundedInteger(value, fallback, min, max) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientHttpStatus(status) {
  return status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599);
}

function isTransientGeminiError(error) {
  if (!error) return false;
  if (typeof error.transient === "boolean") return error.transient;
  if (isTransientHttpStatus(Number(error.status))) return true;
  const code = String(error.code || error.cause?.code || "").toUpperCase();
  if (["ECONNRESET", "ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_SOCKET"].includes(code)) {
    return true;
  }
  const message = String(error.message || error).toLowerCase();
  return error.name === "AbortError" || /fetch failed|network|socket|timed?\s*out|timeout|aborted|temporar|overloaded|high demand|service unavailable/.test(message);
}

function geminiError(message, details = {}) {
  const error = new Error(message, details.cause ? { cause: details.cause } : undefined);
  error.name = "GeminiRequestError";
  if (details.status) error.status = details.status;
  if (details.retryAfterMs) error.retryAfterMs = details.retryAfterMs;
  error.transient = Boolean(details.transient);
  return error;
}

function retryAfterMs(response) {
  const value = response?.headers?.get?.("retry-after");
  if (!value) return 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0;
}

function readJsonArray(file) {
  if (!fs.existsSync(file)) return [];
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!Array.isArray(parsed)) throw new Error(`${path.relative(root, file)} debe contener una lista JSON`);
  return parsed;
}

function readNewsItems(file) {
  if (!fs.existsSync(file)) return [];
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === "object") {
    for (const key of ["news", "articles", "items", "posts"]) {
      if (Array.isArray(parsed[key])) return parsed[key];
    }
  }
  throw new Error(`${path.relative(root, file)} debe contener una lista o un objeto con news, articles, items o posts`);
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(temp, file);
}

function sourceId(candidate) {
  return candidate.sourceId || candidate.id || crypto.createHash("sha256")
    .update([candidate.resolvedUrl, candidate.sourceUrl, candidate.title].filter(Boolean).join("\n"))
    .digest("hex").slice(0, 32);
}

function normalizedTitle(value) {
  return normalizeWhitespace(value)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9ñ ]/g, " ")
    .replace(/\b(real|madrid|futbol|ultima|hora|directo|hoy|noticia|noticias)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function titleTokens(value) {
  return new Set(normalizedTitle(value).split(" ").filter((token) => token.length >= 4));
}

function similarity(a, b) {
  const left = titleTokens(a);
  const right = titleTokens(b);
  if (!left.size || !right.size) return 0;
  const intersection = [...left].filter((token) => right.has(token)).length;
  return intersection / Math.max(left.size, right.size);
}

function groupCandidates(candidates) {
  const groups = [];
  for (const candidate of candidates) {
    const date = Date.parse(candidate.publishedAt || candidate.originalDate || candidate.collectedAt || 0) || 0;
    let target = null;
    let bestScore = 0;
    for (const group of groups) {
      const groupDate = Date.parse(group[0].publishedAt || group[0].originalDate || group[0].collectedAt || 0) || 0;
      if (date && groupDate && Math.abs(date - groupDate) > 72 * 60 * 60 * 1000) continue;
      const score = similarity(candidate.title, group[0].title);
      if (score >= 0.58 && score > bestScore) {
        target = group;
        bestScore = score;
      }
    }
    if (target) target.push(candidate);
    else groups.push([candidate]);
  }
  return groups;
}

function processedSourceIds(drafts) {
  const ids = new Set();
  for (const draft of drafts) {
    if (draft.sourceId) ids.add(String(draft.sourceId));
    for (const id of draft.sourceIds || []) ids.add(String(id));
    for (const source of draft.sources || []) if (source.sourceId || source.id) ids.add(String(source.sourceId || source.id));
  }
  return ids;
}

function processedUrls(drafts) {
  const urls = new Set();
  for (const draft of drafts) {
    for (const value of [draft.sourceUrl, ...(draft.sourceUrls || [])]) {
      const url = normalizeUrl(value);
      if (url) urls.add(url);
    }
    for (const source of draft.sources || []) {
      const url = normalizeUrl(source.sourceUrl || source.url);
      if (url) urls.add(url);
    }
  }
  return urls;
}

function isAlreadyProcessed(candidate, ids, urls, drafts) {
  if (ids.has(String(sourceId(candidate)))) return true;
  for (const value of [candidate.resolvedUrl, candidate.originalUrl, candidate.sourceUrl]) {
    const url = normalizeUrl(value);
    if (url && urls.has(url)) return true;
  }
  const title = normalizedTitle(candidate.title);
  return drafts.some((draft) => normalizedTitle(draft.sourceTitle || "") === title && title.length > 20);
}

function usableCandidates(candidates, drafts, published = []) {
  const processed = [...drafts, ...published];
  const ids = processedSourceIds(processed);
  const urls = processedUrls(processed);
  const eligible = candidates
    .filter((candidate) => candidate && candidate.title && (candidate.resolvedUrl || candidate.originalUrl || candidate.sourceUrl || candidate.url))
    .filter((candidate) => !isAlreadyProcessed(candidate, ids, urls, processed))
    .sort((a, b) => {
      const da = Date.parse(a.publishedAt || a.originalDate || a.collectedAt || 0) || 0;
      const db = Date.parse(b.publishedAt || b.originalDate || b.collectedAt || 0) || 0;
      return db - da;
    });

  const seenIds = new Set();
  const seenUrls = new Set();
  const seenTitles = new Set();
  return eligible.filter((candidate) => {
    const id = String(sourceId(candidate));
    const url = normalizeUrl(candidate.resolvedUrl || candidate.originalUrl || candidate.sourceUrl || candidate.url);
    const title = normalizedTitle(candidate.title);
    if (seenIds.has(id) || (url && seenUrls.has(url)) || (title && seenTitles.has(title))) return false;
    seenIds.add(id);
    if (url) seenUrls.add(url);
    if (title) seenTitles.add(title);
    return true;
  });
}

async function collectSource(candidate, options = {}) {
  const minChars = numberFromEnv("MIN_ARTICLE_CHARS", 350, 150, 10_000);
  const article = await extractArticle(candidate, {
    minChars,
    timeoutMs: numberFromEnv("ARTICLE_TIMEOUT_MS", 15_000, 2_000, 60_000),
    maxContentChars: numberFromEnv("MAX_ARTICLE_CHARS", 30_000, 2_000, 100_000),
    fetch: options.fetch
  });
  const directUrl = normalizeUrl(article.resolvedUrl || candidate.resolvedUrl || candidate.originalUrl);
  const rawUrl = normalizeUrl(candidate.sourceUrl || candidate.url || candidate.link);
  const warnings = [...new Set((article.warnings || []).filter(Boolean))];
  if (!article.usable && !warnings.length) {
    warnings.push(`Contenido insuficiente: ${article.charCount || 0} caracteres; mínimo ${minChars}.`);
  }

  return {
    sourceId: sourceId(candidate),
    sourceTitle: candidate.title,
    sourceName: candidate.publisher || candidate.sourceName || "Fuente original",
    sourceUrl: directUrl || rawUrl,
    rssUrl: rawUrl && isGoogleNewsUrl(rawUrl) ? rawUrl : null,
    publishedAt: article.publishedAt || candidate.publishedAt || candidate.originalDate || null,
    byline: article.byline || "",
    articleTitle: article.title || candidate.title,
    description: article.description || candidate.rssDescription || candidate.description || "",
    text: article.text || "",
    wordCount: article.wordCount || 0,
    charCount: article.charCount || 0,
    extractionMethod: article.extractionMethod || "none",
    resolutionMethod: article.resolutionMethod || candidate.resolutionMethod || "unknown",
    usable: Boolean(article.usable),
    warnings,
    diagnostics: article.diagnostics || {}
  };
}

function diagnosticSummary(source) {
  let host = "sin URL";
  try { host = new URL(source.sourceUrl).hostname; } catch { /* keep fallback */ }
  return [
    `host=${host}`,
    `resolución=${source.resolutionMethod}`,
    `extracción=${source.extractionMethod}`,
    `caracteres=${source.charCount || 0}`,
    `párrafos=${source.diagnostics?.extractionCandidates?.[0]?.paragraphs || 0}`
  ].join(", ");
}

async function collectGroupSources(group, options = {}) {
  const maxSources = numberFromEnv("MAX_SOURCES_PER_DRAFT", 3, 1, 8);
  const selected = group.slice(0, maxSources);
  const settled = await Promise.allSettled(selected.map((candidate) => collectSource(candidate, options)));
  const sources = [];

  settled.forEach((result, index) => {
    const title = selected[index]?.title || "sin título";
    if (result.status === "fulfilled") {
      const source = result.value;
      if (source.usable) {
        sources.push(source);
        console.log(`Fuente utilizable (${title}): ${diagnosticSummary(source)}.`);
      } else {
        const reason = (source.warnings || []).join(" ") || "El extractor no devolvió un motivo.";
        console.warn(`Fuente insuficiente (${title}): ${reason} [${diagnosticSummary(source)}]`);
        if (process.env.DEBUG_EXTRACTION === "1") console.warn(JSON.stringify(source.diagnostics, null, 2));
      }
    } else {
      console.warn(`Fuente no accesible (${title}): ${result.reason?.message || result.reason}`);
    }
  });
  return sources;
}

function sourcePacket(sources) {
  let remaining = numberFromEnv("MAX_PROMPT_SOURCE_CHARS", 22_000, 4_000, 50_000);
  return sources.map((source, index) => {
    const text = source.text.slice(0, Math.max(0, remaining));
    remaining -= text.length;
    return [
      `FUENTE ${index + 1}`,
      `Medio: ${source.sourceName}`,
      `URL: ${source.sourceUrl}`,
      source.publishedAt ? `Fecha: ${source.publishedAt}` : "",
      source.byline ? `Firma: ${source.byline}` : "",
      `Titular original: ${source.articleTitle || source.sourceTitle}`,
      `Texto extraído (${source.extractionMethod}, ${source.charCount} caracteres):`,
      text
    ].filter(Boolean).join("\n");
  }).join("\n\n---\n\n");
}

function buildPrompt(sources) {
  return `Eres redactor de Real Hala Madrid. Redacta una pieza original en español usando EXCLUSIVAMENTE los hechos contenidos en las fuentes incluidas al final.

REGLAS OBLIGATORIAS:
- No inventes datos, cifras, declaraciones ni contexto.
- Atribuye con claridad rumores, exclusivas, opiniones y versiones no oficiales al medio o persona que corresponda.
- Si las fuentes discrepan, explica la discrepancia; no elijas una versión sin indicarlo.
- No copies frases largas. Parafrasea salvo citas breves necesarias.
- No presentes como oficial algo que la fuente describe como posibilidad, interés o negociación.
- Si una fuente contiene dos asuntos independientes, no los mezcles artificialmente. Elige el asunto principal y menciona el segundo solo si es necesario para entender la misma información.
- Incluye al final señales concretas de verificación para la auditoría automática.
- El texto debe superar ${numberFromEnv("MIN_DRAFT_CHARS", 1200, 700, 5000)} caracteres entre summary y paragraphs.

Devuelve SOLO JSON válido con esta forma exacta:
{
  "informationType": "información confirmada | información atribuida | rumor | análisis",
  "title": "titular principal prudente",
  "headlineOptions": {
    "informative": "titular informativo",
    "engaging": "titular atractivo sin sensacionalismo",
    "seo": "titular SEO natural"
  },
  "summary": "resumen de 2 o 3 frases",
  "paragraphs": ["párrafo 1", "párrafo 2", "párrafo 3", "párrafo 4"],
  "verificationNeeded": ["comprobación 1", "comprobación 2"]
}

FUENTES:
${sourcePacket(sources)}`;
}

function parseJsonResponse(text) {
  const cleaned = String(text || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  try { return JSON.parse(cleaned); } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
    throw new Error("Gemini no devolvió JSON válido");
  }
}

async function callGemini(prompt, options = {}) {
  const apiKey = options.apiKey || process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("Falta GEMINI_API_KEY");
  const model = options.model || process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const fetchImpl = options.fetch || globalThis.fetch;
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const attempts = boundedInteger(options.maxAttempts, numberFromEnv("GEMINI_MAX_ATTEMPTS", 3, 1, 5), 1, 5);
  const attemptTimeoutMs = boundedInteger(options.timeoutMs, numberFromEnv("GEMINI_TIMEOUT_MS", 30_000, 5_000, 120_000), 100, 120_000);
  const totalTimeoutMs = boundedInteger(options.totalTimeoutMs, numberFromEnv("GEMINI_TOTAL_TIMEOUT_MS", 90_000, 10_000, 300_000), 100, 300_000);
  const retryBaseMs = boundedInteger(options.retryBaseMs, numberFromEnv("GEMINI_RETRY_BASE_MS", 1_500, 250, 10_000), 0, 10_000);
  const retryMaxMs = boundedInteger(options.retryMaxMs, numberFromEnv("GEMINI_RETRY_MAX_MS", 10_000, 1_000, 30_000), 0, 30_000);
  const wait = options.sleep || sleep;
  const random = options.random || Math.random;
  const startedAt = Date.now();
  let lastError;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const remainingMs = totalTimeoutMs - (Date.now() - startedAt);
    if (remainingMs <= 0) break;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(attemptTimeoutMs, remainingMs));

    try {
      const response = await fetchImpl(endpoint, {
        method: "POST",
        signal: controller.signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.35,
            topP: 0.9,
            maxOutputTokens: 4096,
            responseMimeType: "application/json"
          }
        })
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw geminiError(
          `Gemini HTTP ${response.status}: ${payload.error?.message || JSON.stringify(payload).slice(0, 500)}`,
          { status: response.status, transient: isTransientHttpStatus(response.status), retryAfterMs: retryAfterMs(response) }
        );
      }
      const text = (payload.candidates?.[0]?.content?.parts || []).map((part) => part.text || "").join("");
      if (!text) throw geminiError(`Gemini no devolvió texto (${payload.candidates?.[0]?.finishReason || "sin motivo"})`);
      return parseJsonResponse(text);
    } catch (error) {
      if (error.name === "GeminiRequestError") {
        lastError = error;
      } else if (controller.signal.aborted || error.name === "AbortError") {
        lastError = geminiError(`Gemini agotó el tiempo de espera de ${Math.min(attemptTimeoutMs, remainingMs)} ms`, { transient: true, cause: error });
      } else {
        lastError = geminiError(`Gemini: ${error.message || error}`, { transient: isTransientGeminiError(error), cause: error });
      }

      if (!isTransientGeminiError(lastError) || attempt >= attempts) throw lastError;

      const exponential = Math.min(retryMaxMs, retryBaseMs * (2 ** (attempt - 1)));
      const jittered = Math.round(exponential * (1 + (Math.max(0, random()) * 0.25)));
      const delayMs = Math.max(lastError.retryAfterMs || 0, jittered);
      const budgetLeft = totalTimeoutMs - (Date.now() - startedAt);
      if (budgetLeft <= delayMs) break;
      console.warn(`Fallo temporal de Gemini (${lastError.message}). Reintento ${attempt + 1}/${attempts} en ${delayMs} ms.`);
      await wait(delayMs);
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError || geminiError(`Gemini superó el límite total de ${totalTimeoutMs} ms`, { transient: true });
}

function normalizeStringArray(value) {
  if (!Array.isArray(value)) return [];
  return value.map((item) => normalizeWhitespace(item)).filter(Boolean);
}

function validDirectSourceUrl(value) {
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol) || isGoogleNewsUrl(url.toString())) return false;
    return !/\.(?:avif|gif|jpe?g|png|svg|webp)(?:$|[?#])/i.test(url.pathname);
  } catch {
    return false;
  }
}

function qualityGate(draft, existingContent = []) {
  const errors = [];
  const warnings = [];
  const body = [draft.summary, ...(draft.paragraphs || [])].join("\n");
  const totalChars = body.length;
  const minimum = numberFromEnv("MIN_DRAFT_CHARS", 1200, 700, 5000);
  const titleLength = draft.title.length;

  if (titleLength < 25 || titleLength > 140) errors.push(`El titular tiene ${titleLength} caracteres; debe tener entre 25 y 140.`);
  if (draft.summary.length < 100 || draft.summary.length > 700) errors.push(`El resumen tiene ${draft.summary.length} caracteres; debe tener entre 100 y 700.`);
  if (draft.paragraphs.length < 3 || draft.paragraphs.length > 12) errors.push("El artículo debe tener entre 3 y 12 párrafos.");
  if (draft.paragraphs.some((paragraph) => paragraph.length < 60)) errors.push("Todos los párrafos deben tener al menos 60 caracteres.");
  if (totalChars < minimum) errors.push(`El texto tiene ${totalChars} caracteres; el mínimo es ${minimum}.`);
  if (!draft.sources.length) errors.push("El artículo no contiene fuentes.");
  if (draft.sources.some((source) => !validDirectSourceUrl(source.sourceUrl))) errors.push("Todas las fuentes deben usar una URL directa HTTP(S), no una URL de Google News ni una imagen.");
  if (/\b(no te lo vas a creer|no creerás|impactante|increíble|bombazo)\b/i.test(draft.title)) errors.push("El titular contiene una fórmula sensacionalista bloqueada.");

  const attributed = draft.informationType === "rumor" || draft.informationType === "información atribuida";
  if (attributed && !/\b(según|de acuerdo con|apunta|informa|asegura|publica|medio|fuente)\b/i.test(body)) {
    errors.push("La información no confirmada no está atribuida de forma explícita en el texto.");
  }

  const duplicate = existingContent.find((item) => {
    const otherTitle = normalizeWhitespace(item?.title || item?.headline || item?.sourceTitle || "");
    return otherTitle && similarity(draft.title, otherTitle) >= 0.82;
  });
  if (duplicate) errors.push(`El titular es demasiado parecido a contenido ya existente: ${duplicate.title || duplicate.headline || duplicate.sourceTitle}.`);

  if (draft.sources.length === 1) warnings.push("Artículo basado en una sola fuente; la atribución debe mantenerse visible.");
  if (!draft.verificationNeeded.length) warnings.push("Gemini no devolvió señales adicionales de verificación.");

  return {
    version: 1,
    passed: errors.length === 0,
    checkedAt: new Date().toISOString(),
    errors,
    warnings,
    metrics: {
      titleChars: titleLength,
      summaryChars: draft.summary.length,
      bodyChars: totalChars,
      paragraphs: draft.paragraphs.length,
      sources: draft.sources.length
    }
  };
}

function normalizeInformationType(value) {
  const normalized = normalizeWhitespace(value).toLowerCase();
  return ["información confirmada", "información atribuida", "rumor", "análisis"].includes(normalized)
    ? normalized
    : "información atribuida";
}

function normalizeDraft(generated, sources, options = {}) {
  const paragraphs = normalizeStringArray(generated.paragraphs);
  const summary = normalizeWhitespace(generated.summary);
  const headlineOptions = generated.headlineOptions && typeof generated.headlineOptions === "object" ? generated.headlineOptions : {};
  const sourceIds = sources.map((source) => source.sourceId);
  const sourceUrls = sources.map((source) => source.sourceUrl).filter(Boolean);
  const main = sources[0];
  const createdAt = new Date().toISOString();
  const title = normalizeWhitespace(generated.title || headlineOptions.engaging || headlineOptions.informative);

  const draft = {
    draftId: crypto.createHash("sha256").update([...sourceIds, title].join("\n")).digest("hex").slice(0, 24),
    sourceId: main.sourceId,
    sourceIds,
    sourceTitle: main.sourceTitle,
    sourceUrl: main.sourceUrl,
    sourceUrls,
    sourceName: main.sourceName,
    createdAt,
    status: "quality_check",
    publicationStatus: "quality_check",
    autoPublish: false,
    informationType: normalizeInformationType(generated.informationType),
    title,
    headlineOptions: {
      informative: normalizeWhitespace(headlineOptions.informative || generated.title),
      engaging: normalizeWhitespace(headlineOptions.engaging || generated.title),
      seo: normalizeWhitespace(headlineOptions.seo || generated.title)
    },
    summary,
    paragraphs,
    verificationNeeded: normalizeStringArray(generated.verificationNeeded),
    sources: sources.map((source) => ({
      sourceId: source.sourceId,
      sourceTitle: source.sourceTitle,
      sourceName: source.sourceName,
      sourceUrl: source.sourceUrl,
      publishedAt: source.publishedAt,
      extractionMethod: source.extractionMethod,
       charCount: source.charCount,
       usable: source.usable
    })),
    notice: "Contenido generado automáticamente a partir de las fuentes indicadas."
  };

  if (!draft.title) throw new Error("El borrador no contiene título");
  if (!summary || paragraphs.length < 3) throw new Error("El borrador no contiene resumen y al menos tres párrafos");
  const gate = qualityGate(draft, options.existingContent || []);
  draft.qualityGate = gate;
  if (!gate.passed) throw new Error(`El borrador no supera el control automático: ${gate.errors.join(" ")}`);
  draft.status = "approved";
  draft.publicationStatus = "approved";
  draft.autoPublish = true;
  draft.approvedAt = createdAt;
  draft.approvedBy = "automatic-quality-gate";
  draft.notice = "APROBADO AUTOMÁTICAMENTE: superó el control básico de calidad y está listo para publicación automática.";
  return draft;
}

async function main(options = {}) {
  const candidatesPath = options.candidatesFile || candidatesFile;
  const draftsPath = options.draftsFile || draftsFile;
  const newsPath = options.newsFile || newsFile;
  const candidates = readJsonArray(candidatesPath);
  const drafts = readJsonArray(draftsPath);
  const published = readNewsItems(newsPath);
  const pending = usableCandidates(candidates, drafts, published);
  const groups = groupCandidates(pending);
  const limit = numberFromEnv("DRAFT_LIMIT", 1, 1, 10);
  const maxGroupsToScan = boundedInteger(
    options.maxGroupsToScan,
    numberFromEnv("MAX_CANDIDATE_GROUPS", Math.max(8, limit * 4), 1, 50),
    1,
    50
  );
  const maxGenerationGroups = boundedInteger(
    options.maxGenerationGroups,
    numberFromEnv("MAX_GENERATION_GROUPS", limit, 1, 10),
    1,
    10
  );
  let created = 0;
  let scannedGroups = 0;
  let usableGroups = 0;
  let generationGroups = 0;
  const generationErrors = [];

  if (!pending.length) {
    console.log("No hay candidatos nuevos pendientes.");
    return { created: 0, drafts };
  }

  for (const group of groups) {
    if (created >= limit || scannedGroups >= maxGroupsToScan || generationGroups >= maxGenerationGroups) break;
    scannedGroups += 1;
    console.log(`Preparando borrador para: ${group[0].title}`);
    const sources = await collectGroupSources(group, options);
    if (!sources.length) {
      console.warn("No se encontró contenido original accesible suficiente. No se llama a Gemini ni se crea un borrador.");
      continue;
    }
    usableGroups += 1;
    generationGroups += 1;

    try {
      const generated = await callGemini(buildPrompt(sources), options);
      const draft = normalizeDraft(generated, sources, { existingContent: [...drafts, ...published] });
      drafts.push(draft);
      created += 1;
      writeJsonAtomic(draftsPath, drafts);
      console.log(`Borrador creado: ${draft.title}`);
    } catch (error) {
      generationErrors.push(error);
      console.error(`No se pudo crear el borrador para ${group[0].title}: ${error.message}`);
      if (isTransientGeminiError(error)) {
        console.warn("Gemini sigue temporalmente no disponible después de los reintentos. Se detiene la generación para no alargar ni sobrecargar la ejecución.");
        break;
      }
    }
  }

  if (!created && usableGroups && generationErrors.length) {
    const permanentError = generationErrors.find((error) => !isTransientGeminiError(error));
    if (permanentError) {
      throw new Error(`Había fuentes utilizables, pero falló la generación: ${permanentError.message}`);
    }
    console.warn(`Había fuentes utilizables, pero Gemini falló temporalmente tras sus reintentos: ${generationErrors[0].message}. No se creó ningún borrador; los existentes permanecen intactos.`);
  } else if (!created && scannedGroups >= maxGroupsToScan) {
    console.warn(`Se alcanzó el límite de ${maxGroupsToScan} grupos revisados sin crear un borrador. La ejecución termina para evitar procesar decenas de noticias.`);
  }
  console.log(`Proceso terminado. Grupos revisados: ${scannedGroups}. Llamadas de generación: ${generationGroups}. Borradores nuevos: ${created}. Total conservado: ${drafts.length}.`);
  return { created, drafts, scannedGroups, generationGroups, generationErrors };
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Error en generate-drafts: ${error.stack || error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  main,
  collectSource,
  collectGroupSources,
  sourcePacket,
  buildPrompt,
  callGemini,
  normalizeDraft,
  groupCandidates,
  usableCandidates,
  parseJsonResponse,
  readNewsItems,
  diagnosticSummary,
  qualityGate,
  validDirectSourceUrl,
  normalizeInformationType,
  isTransientGeminiError,
  isTransientHttpStatus
};
