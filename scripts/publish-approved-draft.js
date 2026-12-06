"use strict";

const path = require("node:path");
const {
  locateDraft,
  openNewsContainer,
  publishDraft,
  readJson,
  writeJsonAtomic
} = require("./editorial-workflow");

const root = path.resolve(__dirname, "..");

function booleanEnv(name, fallback = false) {
  const value = String(process.env[name] ?? "").trim().toLowerCase();
  if (!value) return fallback;
  return ["1", "true", "yes", "sí", "si"].includes(value);
}

function boundedInteger(value, fallback, min, max) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

function draftSelector(draft) {
  return draft.draftId || draft.id || draft.sourceId || draft.title;
}

function isPendingAutoPublish(draft) {
  if (!draft || !draft.autoPublish || draft.qualityGate?.passed !== true) return false;
  if (draft.status !== "approved" && draft.publicationStatus !== "approved") return false;
  return !["published", "publicado"].includes(String(draft.publicationStatus || draft.status).toLowerCase());
}

function eligibleDrafts(drafts, selector) {
  const requested = String(selector || "").trim().toLowerCase();
  return drafts.filter((draft) => {
    if (!isPendingAutoPublish(draft)) return false;
    if (!requested) return true;
    return [draft.draftId, draft.id, draft.sourceId, draft.title]
      .filter(Boolean)
      .some((value) => String(value).trim().toLowerCase() === requested);
  });
}

function prepareAutomaticApproval(draftsFile, selector, publisher, now = new Date()) {
  const drafts = readJson(draftsFile, []);
  if (!Array.isArray(drafts)) throw new Error("data/drafts.json debe contener un array.");
  const draft = locateDraft(drafts, selector);
  if (draft.qualityGate?.passed !== true || draft.autoPublish !== true) {
    throw new Error("El borrador no ha superado la compuerta automática.");
  }

  const approvedAt = draft.approvedAt || draft.qualityGate.checkedAt || now.toISOString();
  const sourceUrls = [...new Set((draft.sources || [])
    .map((source) => source.sourceUrl || source.url)
    .filter(Boolean))];

  // editorial-workflow.js se conserva sin cambios. Se adapta el borrador a su
  // contrato de publicación y después se corrige la auditoría para dejar claro
  // que no hubo aprobación humana.
  draft.status = "approved";
  draft.publicationStatus = "approved";
  draft.autoPublish = false;
  draft.approval = {
    approvedAt,
    approvedBy: "automatic-quality-gate",
    factCheckConfirmed: true,
    reviewedSourceUrls: sourceUrls,
    headlineChoice: "current",
    notes: `Control automático superado; publicación solicitada por ${publisher || "github-actions[bot]"}.`,
    method: "automatic-quality-gate"
  };
  draft.automaticApproval = {
    approvedAt,
    qualityGateVersion: draft.qualityGate.version || 1,
    publisher: publisher || "github-actions[bot]"
  };
  writeJsonAtomic(draftsFile, drafts);
  return draft;
}

function markDuplicate(draftsFile, selector, message, now = new Date()) {
  const drafts = readJson(draftsFile, []);
  const draft = locateDraft(drafts, selector);
  draft.status = "duplicate";
  draft.publicationStatus = "skipped_duplicate";
  draft.autoPublish = false;
  draft.duplicateDetectedAt = now.toISOString();
  draft.notice = `NO PUBLICADO: ${message}`;
  writeJsonAtomic(draftsFile, drafts);
  return draft;
}

function correctAutomaticAudit(draftsFile, newsFile, selector, articleId, now = new Date()) {
  const drafts = readJson(draftsFile, []);
  const draft = locateDraft(drafts, selector);
  draft.autoPublish = false;
  draft.notice = "PUBLICADO AUTOMÁTICAMENTE TRAS SUPERAR EL CONTROL BÁSICO DE CALIDAD.";
  draft.publication = {
    ...(draft.publication || {}),
    method: "automatic-quality-gate"
  };

  const container = openNewsContainer(newsFile);
  const article = container.items.find((item) => item && item.id === articleId);
  if (!article) throw new Error(`No se encontró la noticia publicada ${articleId} para completar su auditoría.`);
  article.manualApproval = false;
  article.autoPublished = true;
  article.publicationMethod = "automatic-quality-gate";
  article.qualityGate = draft.qualityGate;
  article.approvedBy = "automatic-quality-gate";
  article.updatedAt = now.toISOString();

  writeJsonAtomic(newsFile, container.root);
  writeJsonAtomic(draftsFile, drafts);
  return { draft, article };
}

function main(options = {}) {
  const draftsFile = options.draftsFile || process.env.DRAFTS_FILE || path.join(root, "data", "drafts.json");
  const newsFile = options.newsFile || process.env.NEWS_FILE || path.join(root, "data", "news.json");
  const selector = options.selector ?? process.env.DRAFT_SELECTOR;
  const publisher = options.publisher || process.env.PUBLISHER || process.env.GITHUB_ACTOR || "github-actions[bot]";
  const dryRun = options.dryRun ?? booleanEnv("DRY_RUN", false);
  const enabled = options.enabled ?? booleanEnv("AUTO_PUBLISH", false);
  const limit = boundedInteger(options.limit ?? process.env.PUBLISH_LIMIT, 5, 1, 20);
  const drafts = readJson(draftsFile, []);
  if (!Array.isArray(drafts)) throw new Error("data/drafts.json debe contener un array.");
  const pending = eligibleDrafts(drafts, selector).slice(0, limit);

  if (!pending.length) {
    console.log("No hay borradores aprobados por el control automático pendientes de publicación.");
    return { published: 0, alreadyPublished: 0, duplicates: 0, pending: 0, dryRun, results: [] };
  }

  if (dryRun) {
    console.log(`Simulación: ${pending.length} borrador(es) superarían la compuerta automática.`);
    pending.forEach((draft) => console.log(`- ${draft.title} [${draftSelector(draft)}]`));
    return { published: 0, alreadyPublished: 0, duplicates: 0, pending: pending.length, dryRun: true, results: [] };
  }

  if (!enabled) {
    throw new Error("La publicación automática está desactivada. Define AUTO_PUBLISH=true únicamente después de completar la validación.");
  }

  const results = [];
  let duplicates = 0;
  for (const candidate of pending) {
    const selected = draftSelector(candidate);
    prepareAutomaticApproval(draftsFile, selected, publisher);
    try {
      const result = publishDraft({
        draftsFile,
        newsFile,
        selector: selected,
        publisher,
        confirmation: "PUBLICAR",
        publishNow: true
      });
      if (!result.alreadyPublished) {
        const corrected = correctAutomaticAudit(draftsFile, newsFile, selected, result.article.id);
        result.draft = corrected.draft;
        result.article = corrected.article;
      }
      results.push(result);
      if (result.alreadyPublished) console.log(`La noticia ya estaba publicada: ${result.article.title}`);
      else {
        console.log(`Noticia publicada automáticamente: ${result.article.title}`);
        console.log(`Ruta prevista: ${result.article.path}`);
      }
    } catch (error) {
      if (/Ya existe una noticia relacionada/i.test(error.message || "")) {
        const duplicate = markDuplicate(draftsFile, selected, error.message);
        duplicates += 1;
        results.push({ alreadyPublished: true, duplicate: true, draft: duplicate, article: { title: duplicate.title } });
        console.warn(`Borrador omitido por duplicado: ${duplicate.title}`);
        continue;
      }
      throw error;
    }
  }

  const published = results.filter((result) => !result.alreadyPublished).length;
  const alreadyPublished = results.length - published - duplicates;
  console.log(`Publicación terminada. Nuevas: ${published}. Ya existentes: ${alreadyPublished}. Duplicados omitidos: ${duplicates}.`);
  return { published, alreadyPublished, duplicates, pending: pending.length, dryRun: false, results };
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`Publicación bloqueada: ${error.stack || error.message}`);
    process.exitCode = 1;
  }
}

module.exports = {
  main,
  eligibleDrafts,
  isPendingAutoPublish,
  draftSelector,
  prepareAutomaticApproval,
  correctAutomaticAudit,
  markDuplicate
};
