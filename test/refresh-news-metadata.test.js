"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  extractImageFromHtml,
  isDemoArticle,
  isTransferArticle,
  main,
  refreshArticles
} = require("../scripts/refresh-news-metadata");

test("extrae og:image aunque sea una URL relativa", () => {
  const html = '<html><head><meta property="og:image" content="/media/foto.jpg"></head></html>';
  assert.equal(extractImageFromHtml(html, "https://medio.test/noticia"), "https://medio.test/media/foto.jpg");
});

test("detecta demostraciones y noticias de mercado", () => {
  assert.equal(isDemoArticle({ category: "DEMOSTRACIÓN", title: "Artículo de ejemplo" }), true);
  assert.equal(isTransferArticle({ title: "El mercado prepara una posible cesión" }), true);
  assert.equal(isTransferArticle({ title: "El equipo prepara el próximo partido" }), false);
});

test("elimina la demostración, corrige fechas y añade imágenes", async () => {
  const items = await refreshArticles([
    { id: "demo", category: "DEMOSTRACIÓN", title: "Así se verá una noticia completa" },
    { id: "one", title: "El club confirma un fichaje", date: "2026-12-06T08:33:04.044Z", sourceUrl: "https://medio.test/noticia" }
  ], {
    limit: 2,
    fetch: async () => new Response('<meta property="og:image" content="https://medio.test/foto.jpg">', { headers: { "content-type": "text/html" } })
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].category, "Fichajes");
  assert.equal(items[0].imageUrl, "https://medio.test/foto.jpg");
  assert.equal(items[0].publishedAt, "2026-12-06T08:33:04.044Z");
});

test("conserva el contenedor news.json existente", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rhm-news-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "news.json");
  fs.writeFileSync(file, JSON.stringify({ news: [{ id: "one", title: "Noticia deportiva", summary: "Resumen", publishedAt: "2026-12-06T08:00:00Z" }], version: 1 }));
  await main({ newsFile: file, limit: 0 });
  const value = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(value.version, 1);
  assert.equal(value.news.length, 1);
  assert.equal(value.news[0].imageUrl, "/assets/news-default.svg");
});
