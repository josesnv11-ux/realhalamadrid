"use strict";

const path = require("node:path");
const { approveDraft } = require("./editorial-workflow");

const root = path.resolve(__dirname, "..");

function booleanEnv(name) {
  return String(process.env[name] || "").toLowerCase() === "true";
}

function main() {
  const result = approveDraft({
    draftsFile: process.env.DRAFTS_FILE || path.join(root, "data", "drafts.json"),
    selector: process.env.DRAFT_SELECTOR,
    reviewer: process.env.REVIEWER || process.env.GITHUB_ACTOR,
    reviewNotes: process.env.REVIEW_NOTES,
    factCheckConfirmed: booleanEnv("CONFIRM_SOURCE_REVIEW"),
    confirmation: process.env.APPROVAL_CONFIRMATION,
    headlineChoice: process.env.HEADLINE_CHOICE || "current",
    customTitle: process.env.CUSTOM_TITLE
  });
  console.log(`Borrador aprobado: ${result.title}`);
  console.log(`Identificador: ${result.draftId}`);
  console.log("No se ha publicado ninguna noticia. El siguiente paso sigue siendo manual.");
  return result;
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`Aprobación bloqueada: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { main };
