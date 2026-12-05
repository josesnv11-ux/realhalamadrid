"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function clean(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  const text = fs.readFileSync(file, "utf8").trim();
  return text ? JSON.parse(text) : fallback;
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(temporary, file);
}

function slugify(value) {
  return clean(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 90) || "noticia";
}

function arrayValue(value) {
  return Array.isArray(value) ? value : (clean(value) ? [value] : []);
}

function uniqueStrings(values) {
  return [...new Set((Array.isArray(values) ? values : []).map(clean).filter(Boolean))];
}

function draftIdentity(draft) {
  const existing = clean(draft.id || draft.draftId);
  if (existing) return existing;
  const seed = [
    ...(Array.isArray(draft.sourceIds) ? draft.sourceIds : []),
    draft.sourceId,
    draft.sourceUrl,
    draft.createdAt,
    draft.title
  ].map(clean).filter(Boolean).join("|");
  return `draft-${crypto.createHash("sha256").update(seed).digest("hex").slice(0, 16)}`;
}

function validateDraftContent(draft) {
  const title = clean(draft.title);
  const summary = clean(draft.summary);
  const paragraphs = (Array.isArray(draft.paragraphs) ? draft.paragraphs : []).map(clean).filter(Boolean);
  const sources = Array.isArray(draft.sources) ? draft.sources : [];

  if (!title) throw new Error("El borrador no tiene título.");
  if (summary.length < 80) throw new Error("El resumen del borrador es demasiado corto para publicarse.");
  if (paragraphs.length < 3) throw new Error("El borrador debe tener al menos tres párrafos.");
  if (!sources.length) throw new Error("El borrador no incluye fuentes para comprobar.");
  for (const source of sources) {
    const url = clean(source.sourceUrl || source.url);
    if (!/^https?:\/\//i.test(url)) throw new Error("Todas las fuentes deben incluir una URL HTTP(S) válida.");
  }
  if (draft.autoPublish === true) throw new Error("El borrador tiene autoPublish=true; se bloquea por seguridad.");
}

function locateDraft(drafts, selector) {
  const wanted = clean(selector).toLowerCase();
  if (!wanted) throw new Error("Falta DRAFT_SELECTOR.");

  const exact = drafts.filter((draft) => [
    draft.id,
    draft.draftId,
    draft.sourceId,
    draft.title
  ].some((value) => clean(value).toLowerCase() === wanted));
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) throw new Error("El selector coincide exactamente con más de un borrador.");

  const partial = drafts.filter((draft) => clean(draft.title).toLowerCase().includes(wanted));
  if (partial.length === 1) return partial[0];
  if (!partial.length) throw new Error(`No se encontró ningún borrador para: ${selector}`);
  throw new Error("El selector coincide con varios títulos. Usa el sourceId, draftId o el título completo.");
}

function selectHeadline(draft, choice, customTitle) {
  const selected = clean(choice || "current").toLowerCase();
  if (selected === "custom") {
    const custom = clean(customTitle);
    if (custom.length < 20) throw new Error("El titular personalizado debe tener al menos 20 caracteres.");
    return custom;
  }
  if (selected === "current") return clean(draft.title);
  const options = draft.headlineOptions && typeof draft.headlineOptions === "object" ? draft.headlineOptions : {};
  const headline = clean(options[selected]);
  if (!headline) throw new Error(`El borrador no incluye un titular de tipo ${selected}.`);
  return headline;
}

function approveDraft({ draftsFile, selector, reviewer, reviewNotes, factCheckConfirmed, confirmation, headlineChoice, customTitle, now = new Date() }) {
  if (clean(confirmation).toUpperCase() !== "APROBAR") {
    throw new Error("Confirmación inválida. Escribe APROBAR para aprobar el borrador.");
  }
  if (factCheckConfirmed !== true) {
    throw new Error("Debes confirmar que has leído las fuentes y comprobado los hechos.");
  }
  if (clean(reviewNotes).length < 10) {
    throw new Error("Añade una nota de revisión de al menos 10 caracteres.");
  }

  const drafts = readJson(draftsFile, []);
  if (!Array.isArray(drafts)) throw new Error("data/drafts.json debe contener un array.");
  const draft = locateDraft(drafts, selector);
  validateDraftContent(draft);

  if (draft.publicationStatus === "published" || draft.status === "published") {
    throw new Error("El borrador ya está publicado.");
  }

  const title = selectHeadline(draft, headlineChoice, customTitle);
  const draftId = draftIdentity(draft);
  const approvedAt = now.toISOString();

  draft.id = draftId;
  draft.draftId = draftId;
  draft.originalTitle = clean(draft.originalTitle || draft.title);
  draft.title = title;
  draft.status = "approved";
  draft.publicationStatus = "approved";
  draft.autoPublish = false;
  draft.approval = {
    approvedAt,
    approvedBy: clean(reviewer) || "revisor manual",
    factCheckConfirmed: true,
    reviewedSourceUrls: uniqueStrings((draft.sources || []).map((source) => source.sourceUrl || source.url)),
    headlineChoice: clean(headlineChoice || "current").toLowerCase(),
    notes: clean(reviewNotes)
  };
  draft.notice = "APROBADO MEDIANTE REVISIÓN HUMANA. Pendiente de publicación manual.";

  writeJsonAtomic(draftsFile, drafts);
  return { draft, draftId, title };
}

function openNewsContainer(newsFile) {
  const root = readJson(newsFile, []);
  if (Array.isArray(root)) return { root, items: root, key: null };
  if (!root || typeof root !== "object") throw new Error("data/news.json debe contener un array o un objeto.");
  for (const key of ["news", "articles", "items", "posts"]) {
    if (Array.isArray(root[key])) return { root, items: root[key], key };
  }
  throw new Error("No se encontró un array news, articles, items o posts dentro de data/news.json.");
}

function deriveArticlePath(items, slug, id) {
  const sample = items.find((item) => item && typeof item === "object") || {};
  for (const field of ["path", "permalink", "link", "url"]) {
    const value = clean(sample[field]);
    if (!value.startsWith("/")) continue;
    const withoutQuery = value.split(/[?#]/)[0];
    const lastSlash = withoutQuery.lastIndexOf("/");
    const prefix = lastSlash >= 0 ? withoutQuery.slice(0, lastSlash + 1) : "/";
    const suffix = /\.html?$/i.test(withoutQuery) ? ".html" : "";
    return `${prefix}${slug || id}${suffix}`;
  }
  return `/noticias/${slug}`;
}

function createPublishedArticle(draft, items, now) {
  const draftId = draftIdentity(draft);
  const title = clean(draft.title);
  const slug = slugify(title);
  const paragraphs = (draft.paragraphs || []).map(clean).filter(Boolean);
  const sourceIds = uniqueStrings([...arrayValue(draft.sourceIds), draft.sourceId]);
  const sourceUrls = uniqueStrings([...arrayValue(draft.sourceUrls), draft.sourceUrl, ...(draft.sources || []).map((source) => source.sourceUrl || source.url)]);
  const articlePath = deriveArticlePath(items, slug, draftId);
  const publishedAt = now.toISOString();

  return {
    id: `news-${crypto.createHash("sha256").update(draftId).digest("hex").slice(0, 16)}`,
    draftId,
    slug,
    title,
    headline: title,
    summary: clean(draft.summary),
    excerpt: clean(draft.summary),
    description: clean(draft.summary),
    paragraphs,
    content: paragraphs.join("\n\n"),
    body: paragraphs.join("\n\n"),
    informationType: clean(draft.informationType) || "información atribuida",
    category: clean(draft.category) || "Noticias",
    path: articlePath,
    permalink: articlePath,
    url: articlePath,
    publishedAt,
    date: publishedAt,
    createdAt: draft.createdAt || publishedAt,
    updatedAt: publishedAt,
    status: "published",
    publicationStatus: "published",
    autoPublish: false,
    manualApproval: true,
    approvedAt: draft.approval.approvedAt,
    approvedBy: draft.approval.approvedBy,
    sourceId: clean(draft.sourceId),
    sourceIds,
    sourceName: clean(draft.sourceName || draft.sources?.[0]?.sourceName),
    sourceUrl: clean(draft.sourceUrl || draft.sources?.[0]?.sourceUrl),
    sourceUrls,
    sources: Array.isArray(draft.sources) ? draft.sources : [],
    verificationNeeded: Array.isArray(draft.verificationNeeded) ? draft.verificationNeeded : []
  };
}

function findDuplicate(items, article) {
  return items.find((item) => {
    if (!item || typeof item !== "object") return false;
    if (clean(item.id) === article.id || clean(item.draftId) === article.draftId || clean(item.slug) === article.slug) return true;
    const existingSources = new Set(uniqueStrings([...arrayValue(item.sourceIds), item.sourceId, ...arrayValue(item.sourceUrls), item.sourceUrl]));
    return [...article.sourceIds, ...article.sourceUrls].some((value) => existingSources.has(value));
  });
}

function publishDraft({ draftsFile, newsFile, selector, publisher, confirmation, publishNow, now = new Date() }) {
  if (clean(confirmation).toUpperCase() !== "PUBLICAR") {
    throw new Error("Confirmación inválida. Escribe PUBLICAR para publicar.");
  }
  if (publishNow !== true) throw new Error("Debes activar la confirmación final de publicación.");

  const drafts = readJson(draftsFile, []);
  if (!Array.isArray(drafts)) throw new Error("data/drafts.json debe contener un array.");
  const draft = locateDraft(drafts, selector);
  validateDraftContent(draft);

  const container = openNewsContainer(newsFile);
  const existingId = clean(draft.publishedArticleId);
  if ((draft.publicationStatus === "published" || draft.status === "published") && existingId) {
    const existing = container.items.find((item) => clean(item?.id) === existingId);
    if (existing) return { draft, article: existing, alreadyPublished: true };
  }

  if (draft.status !== "approved" || draft.publicationStatus !== "approved") {
    throw new Error("El borrador no está aprobado. Ejecuta primero el workflow manual de aprobación.");
  }
  if (!draft.approval || draft.approval.factCheckConfirmed !== true) {
    throw new Error("Falta la confirmación de comprobación de fuentes.");
  }

  const article = createPublishedArticle(draft, container.items, now);
  const duplicate = findDuplicate(container.items, article);
  if (duplicate) throw new Error(`Ya existe una noticia relacionada en data/news.json (${clean(duplicate.id || duplicate.title)}).`);

  container.items.unshift(article);
  const publishedAt = now.toISOString();
  draft.status = "published";
  draft.publicationStatus = "published";
  draft.autoPublish = false;
  draft.publishedArticleId = article.id;
  draft.publishedAt = publishedAt;
  draft.publication = {
    publishedAt,
    publishedBy: clean(publisher) || "publicador manual",
    method: "manual-two-step-workflow"
  };
  draft.notice = "PUBLICADO TRAS APROBACIÓN Y CONFIRMACIÓN MANUALES.";

  writeJsonAtomic(newsFile, container.root);
  writeJsonAtomic(draftsFile, drafts);
  return { draft, article, alreadyPublished: false };
}

module.exports = {
  approveDraft,
  clean,
  createPublishedArticle,
  draftIdentity,
  locateDraft,
  openNewsContainer,
  publishDraft,
  readJson,
  slugify,
  validateDraftContent,
  writeJsonAtomic
};
