"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { approveDraft, publishDraft, readJson } = require("../scripts/editorial-workflow");

function fixture() {
  return {
    sourceId: "72caf4f65c559091c98feaefdatc1c",
    sourceIds: ["72caf4f65c559091c98feaefdatc1c"],
    sourceTitle: "Las dudas de Terzic ante el Real Madrid persisten",
    sourceUrl: "https://www.mundodeportivo.com/futbol/athletic-bilbao/noticia.html",
    sourceUrls: ["https://www.mundodeportivo.com/futbol/athletic-bilbao/noticia.html"],
    sourceName: "Mundo Deportivo",
    createdAt: "2026-12-05T17:22:06.098Z",
    status: "needs_fact_check",
    publicationStatus: "draft",
    autoPublish: false,
    informationType: "información atribuida",
    title: "Las incógnitas de Terzic en la alineación del Athletic antes de recibir al Real Madrid, según Mundo Deportivo",
    headlineOptions: {
      informative: "Mundo Deportivo señala las dudas del Athletic de Terzic ante el Real Madrid",
      engaging: "Las piezas que debe encajar Terzic para el duelo liguero frente al Real Madrid",
      seo: "Alineación del Athletic ante el Real Madrid: dudas de Terzic según la prensa"
    },
    summary: "El Athletic encara el encuentro ante el Real Madrid con varias dudas pendientes en su once titular, según informa Mundo Deportivo. La revisión humana debe comprobar cada detalle en la fuente original.",
    paragraphs: [
      "Primer párrafo suficientemente desarrollado y atribuido a la fuente original para explicar el contexto de la noticia sin convertir hipótesis en hechos confirmados.",
      "Segundo párrafo suficientemente desarrollado para recoger las alternativas mencionadas en la fuente y mantener una redacción original, prudente y claramente atribuida.",
      "Tercer párrafo suficientemente desarrollado para cerrar la información, recordar qué puntos siguen sujetos a confirmación y evitar afirmaciones no verificadas."
    ],
    verificationNeeded: ["Comprobar la convocatoria oficial", "Confirmar la alineación definitiva"],
    sources: [{
      sourceId: "72caf4f65c559091c98feaefdatc1c",
      sourceTitle: "Las dudas de Terzic ante el Real Madrid persisten",
      sourceName: "Mundo Deportivo",
      sourceUrl: "https://www.mundodeportivo.com/futbol/athletic-bilbao/noticia.html",
      publishedAt: "2026-12-05T06:45:00Z",
      extractionMethod: "html-article",
      charCount: 2815
    }]
  };
}

function workspace(newsValue = []) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rhm-editorial-"));
  const draftsFile = path.join(directory, "drafts.json");
  const newsFile = path.join(directory, "news.json");
  fs.writeFileSync(draftsFile, JSON.stringify([fixture()], null, 2));
  fs.writeFileSync(newsFile, JSON.stringify(newsValue, null, 2));
  return { directory, draftsFile, newsFile };
}

function approve(files) {
  return approveDraft({
    draftsFile: files.draftsFile,
    selector: "Las incógnitas de Terzic",
    reviewer: "editor-test",
    reviewNotes: "Fuentes originales leídas y afirmaciones contrastadas.",
    factCheckConfirmed: true,
    confirmation: "APROBAR",
    headlineChoice: "engaging",
    now: new Date("2026-12-05T18:00:00.000Z")
  });
}

test("bloquea una aprobación sin confirmación de fuentes", () => {
  const files = workspace();
  assert.throws(() => approveDraft({
    draftsFile: files.draftsFile,
    selector: "Las incógnitas de Terzic",
    reviewer: "editor-test",
    reviewNotes: "Nota de revisión válida.",
    factCheckConfirmed: false,
    confirmation: "APROBAR",
    headlineChoice: "engaging"
  }), /confirmar que has leído/);
  assert.equal(readJson(files.draftsFile, [])[0].publicationStatus, "draft");
});

test("aprueba, conserva autoPublish=false y no crea noticias", () => {
  const files = workspace();
  const result = approve(files);
  const saved = readJson(files.draftsFile, [])[0];
  assert.match(result.draftId, /^draft-/);
  assert.equal(saved.title, fixture().headlineOptions.engaging);
  assert.equal(saved.status, "approved");
  assert.equal(saved.publicationStatus, "approved");
  assert.equal(saved.autoPublish, false);
  assert.equal(saved.approval.factCheckConfirmed, true);
  assert.deepEqual(readJson(files.newsFile, null), []);
});

test("bloquea la publicación de un borrador no aprobado", () => {
  const files = workspace();
  assert.throws(() => publishDraft({
    draftsFile: files.draftsFile,
    newsFile: files.newsFile,
    selector: "Las incógnitas de Terzic",
    publisher: "publisher-test",
    confirmation: "PUBLICAR",
    publishNow: true
  }), /no está aprobado/);
  assert.deepEqual(readJson(files.newsFile, null), []);
});

test("publica un borrador aprobado y deja auditoría en ambos JSON", () => {
  const files = workspace();
  approve(files);
  const result = publishDraft({
    draftsFile: files.draftsFile,
    newsFile: files.newsFile,
    selector: fixture().headlineOptions.engaging,
    publisher: "publisher-test",
    confirmation: "PUBLICAR",
    publishNow: true,
    now: new Date("2026-12-05T18:15:00.000Z")
  });
  const savedDraft = readJson(files.draftsFile, [])[0];
  const news = readJson(files.newsFile, []);
  assert.equal(result.alreadyPublished, false);
  assert.equal(news.length, 1);
  assert.equal(news[0].title, fixture().headlineOptions.engaging);
  assert.equal(news[0].manualApproval, true);
  assert.equal(news[0].autoPublish, false);
  assert.equal(news[0].paragraphs.length, 3);
  assert.equal(savedDraft.status, "published");
  assert.equal(savedDraft.publicationStatus, "published");
  assert.equal(savedDraft.publishedArticleId, news[0].id);
});

test("una segunda ejecución es idempotente y no duplica la noticia", () => {
  const files = workspace();
  approve(files);
  const options = {
    draftsFile: files.draftsFile,
    newsFile: files.newsFile,
    selector: fixture().headlineOptions.engaging,
    publisher: "publisher-test",
    confirmation: "PUBLICAR",
    publishNow: true
  };
  publishDraft(options);
  const second = publishDraft(options);
  assert.equal(second.alreadyPublished, true);
  assert.equal(readJson(files.newsFile, []).length, 1);
});

test("respeta un news.json con contenedor articles y su patrón de ruta", () => {
  const files = workspace({
    version: 1,
    articles: [{ id: "old", title: "Anterior", path: "/noticia/anterior.html" }]
  });
  approve(files);
  publishDraft({
    draftsFile: files.draftsFile,
    newsFile: files.newsFile,
    selector: fixture().headlineOptions.engaging,
    publisher: "publisher-test",
    confirmation: "PUBLICAR",
    publishNow: true
  });
  const root = readJson(files.newsFile, null);
  assert.equal(root.version, 1);
  assert.equal(root.articles.length, 2);
  assert.match(root.articles[0].path, /^\/noticia\/.+\.html$/);
  assert.equal(root.articles[1].id, "old");
});
