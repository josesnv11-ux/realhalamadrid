"use strict";

const path = require("node:path");
const { publishDraft } = require("./editorial-workflow");

const root = path.resolve(__dirname, "..");

function booleanEnv(name) {
  return String(process.env[name] || "").toLowerCase() === "true";
}

function main() {
  const result = publishDraft({
    draftsFile: process.env.DRAFTS_FILE || path.join(root, "data", "drafts.json"),
    newsFile: process.env.NEWS_FILE || path.join(root, "data", "news.json"),
    selector: process.env.DRAFT_SELECTOR,
    publisher: process.env.PUBLISHER || process.env.GITHUB_ACTOR,
    confirmation: process.env.PUBLICATION_CONFIRMATION,
    publishNow: booleanEnv("CONFIRM_PUBLISH_NOW")
  });

  if (result.alreadyPublished) {
    console.log(`La noticia ya estaba publicada: ${result.article.title}`);
  } else {
    console.log(`Noticia publicada: ${result.article.title}`);
    console.log(`Ruta prevista: ${result.article.path}`);
  }
  return result;
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`Publicación bloqueada: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { main };
