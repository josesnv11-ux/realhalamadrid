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

function numberFromEnv(name, fallback, min, max) {
  const parsed = Number.parseInt(process.env[name] || "", 10);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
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

function usableCandidates(candidates, drafts) {
  const ids = processedSourceIds(drafts);
  const urls = processedUrls(drafts);
  return candidates
    .filter((candidate) => candidate && candidate.title && (candidate.resolvedUrl || candidate.originalUrl || candidate.sourceUrl || candidate.url))
    .filter((candidate) => !isAlreadyProcessed(candidate, ids, urls, drafts))
    .sort((a, b) => {
      const da = Date.parse(a.publishedAt || a.originalDate || a.collectedAt || 0) || 0;
      const db = Date.parse(b.publishedAt || b.originalDate || b.collectedAt || 0) || 0;
      return db - da;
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
- Incluye al final comprobaciones concretas para una revisión humana.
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
  const model = options.model || process.env.GEMINI_MODEL || "gemini-2.5-flash";
  const fetchImpl = options.fetch || globalThis.fetch;
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), numberFromEnv("GEMINI_TIMEOUT_MS", 60_000, 5_000, 180_000));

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
      throw new Error(`Gemini HTTP ${response.status}: ${payload.error?.message || JSON.stringify(payload).slice(0, 500)}`);
    }
    const text = (payload.candidates?.[0]?.content?.parts || []).map((part) => part.text || "").join("");
    if (!text) throw new Error(`Gemini no devolvió texto (${payload.candidates?.[0]?.finishReason || "sin motivo"})`);
    return parseJsonResponse(text);
  } finally {
    clearTimeout(timer);
  }
}

function normalizeStringArray(value) {
  if (!Array.isArray(value)) return [];
  return value.map((item) => normalizeWhitespace(item)).filter(Boolean);
}

function normalizeDraft(generated, sources) {
  const paragraphs = normalizeStringArray(generated.paragraphs);
  const summary = normalizeWhitespace(generated.summary);
  const headlineOptions = generated.headlineOptions && typeof generated.headlineOptions === "object" ? generated.headlineOptions : {};
  const sourceIds = sources.map((source) => source.sourceId);
  const sourceUrls = sources.map((source) => source.sourceUrl).filter(Boolean);
  const main = sources[0];

  const draft = {
    sourceId: main.sourceId,
    sourceIds,
    sourceTitle: main.sourceTitle,
    sourceUrl: main.sourceUrl,
    sourceUrls,
    sourceName: main.sourceName,
    createdAt: new Date().toISOString(),
    status: "needs_fact_check",
    publicationStatus: "draft",
    autoPublish: false,
    informationType: normalizeWhitespace(generated.informationType) || "información atribuida",
    title: normalizeWhitespace(generated.title || headlineOptions.engaging || headlineOptions.informative),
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
      charCount: source.charCount
    })),
    notice: "BORRADOR NO VERIFICADO. No publicar sin leer las fuentes originales y confirmar que las atribuciones son fieles."
  };

  if (!draft.title) throw new Error("El borrador no contiene título");
  if (!summary || paragraphs.length < 3) throw new Error("El borrador no contiene resumen y al menos tres párrafos");
  const totalChars = summary.length + paragraphs.join("\n").length;
  const minimum = numberFromEnv("MIN_DRAFT_CHARS", 1200, 700, 5000);
  if (totalChars < minimum) throw new Error(`Borrador demasiado corto: ${totalChars} caracteres; mínimo ${minimum}`);
  return draft;
}

async function main(options = {}) {
  const candidatesPath = options.candidatesFile || candidatesFile;
  const draftsPath = options.draftsFile || draftsFile;
  const candidates = readJsonArray(candidatesPath);
  const drafts = readJsonArray(draftsPath);
  const pending = usableCandidates(candidates, drafts);
  const groups = groupCandidates(pending);
  const limit = numberFromEnv("DRAFT_LIMIT", 1, 1, 10);
  let created = 0;
  let usableGroups = 0;
  const generationErrors = [];

  if (!pending.length) {
    console.log("No hay candidatos nuevos pendientes.");
    return { created: 0, drafts };
  }

  for (const group of groups) {
    if (created >= limit) break;
    console.log(`Preparando borrador para: ${group[0].title}`);
    const sources = await collectGroupSources(group, options);
    if (!sources.length) {
      console.warn("No se encontró contenido original accesible suficiente. No se llama a Gemini ni se crea un borrador.");
      continue;
    }
    usableGroups += 1;

    try {
      const generated = await callGemini(buildPrompt(sources), options);
      const draft = normalizeDraft(generated, sources);
      drafts.push(draft);
      created += 1;
      console.log(`Borrador creado: ${draft.title}`);
    } catch (error) {
      generationErrors.push(error);
      console.error(`No se pudo crear el borrador para ${group[0].title}: ${error.message}`);
    }
  }

  if (created) writeJsonAtomic(draftsPath, drafts);
  if (!created && usableGroups && generationErrors.length) {
    throw new Error(`Había fuentes utilizables, pero falló la generación: ${generationErrors[0].message}`);
  }
  console.log(`Proceso terminado. Borradores nuevos: ${created}. Total conservado: ${drafts.length}.`);
  return { created, drafts };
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
  diagnosticSummary
};
