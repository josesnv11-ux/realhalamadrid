'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseFeed, canonicalUrl, titleSimilarity, classifyTransfer, categoryFor,
  extractArticle, isDuplicate, selectBalanced, buildArticle, chooseFeatured
} = require('../scripts/update-editorial-news');

test('parsea RSS, conserva fuente, fecha, enlace e imagen', () => {
  const xml = `<?xml version="1.0"?><rss><channel><item>
    <title><![CDATA[El Real Madrid prepara su próximo partido - MARCA]]></title>
    <link>https://example.com/noticia?utm_source=rss</link>
    <pubDate>Sun, 06 Dec 2026 12:00:00 GMT</pubDate>
    <description><![CDATA[<p>Información sobre el Real Madrid.</p>]]></description>
    <source url="https://www.marca.com">MARCA</source>
    <media:content url="https://example.com/image.jpg" />
  </item></channel></rss>`;
  const items = parseFeed(xml, 'https://example.com/rss');
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'El Real Madrid prepara su próximo partido - MARCA');
  assert.equal(items[0].url, 'https://example.com/noticia');
  assert.equal(items[0].sourceName, 'MARCA');
  assert.equal(items[0].image, 'https://example.com/image.jpg');
});

test('normaliza URL y elimina parámetros de seguimiento sin eliminar parámetros editoriales', () => {
  assert.equal(
    canonicalUrl('https://example.com/a?utm_campaign=x&id=42&fbclid=y#fragmento'),
    'https://example.com/a?id=42'
  );
});

test('detecta títulos que cuentan la misma historia', () => {
  assert.ok(titleSimilarity(
    'El Real Madrid prepara una oferta por el jugador este verano',
    'Real Madrid prepara oferta por el jugador para el verano'
  ) >= 0.72);
  assert.ok(titleSimilarity('Parte médico del delantero', 'El Castilla gana su partido') < 0.3);
});

test('clasifica fichajes confirmados solo con respaldo oficial', () => {
  assert.equal(classifyTransfer(
    'Comunicado oficial: el Real Madrid anuncia el fichaje confirmado',
    'Real Madrid', 'https://www.realmadrid.com/noticias/fichaje'
  ), 'confirmed');
  assert.equal(classifyTransfer(
    'El Real Madrid negocia y prepara una oferta por el jugador',
    'MARCA', 'https://marca.com/noticia'
  ), 'negotiation');
  assert.equal(classifyTransfer(
    'Rumor de mercado: posible fichaje para el Real Madrid',
    'AS', 'https://as.com/noticia'
  ), 'rumor');
});

test('no trata como confirmado un rumor de un medio no oficial', () => {
  assert.equal(classifyTransfer(
    'El medio da por confirmado el fichaje del Real Madrid',
    'MARCA', 'https://marca.com/noticia'
  ), 'rumor');
  assert.equal(categoryFor('posible fichaje', 'rumor'), 'Fichajes · Rumor');
});

test('extrae articleBody, descripción, imagen y canonical del HTML', () => {
  const html = `<html><head>
    <meta property="og:description" content="Resumen fiable del artículo">
    <meta property="og:image" content="https://cdn.example.com/a.jpg">
    <link rel="canonical" href="https://example.com/noticia">
    <script type="application/ld+json">{"@type":"NewsArticle","articleBody":"Texto principal suficientemente descriptivo sobre el Real Madrid."}</script>
  </head><body><p>Texto alternativo.</p></body></html>`;
  const article = extractArticle(html);
  assert.match(article.text, /Texto principal/);
  assert.equal(article.description, 'Resumen fiable del artículo');
  assert.equal(article.image, 'https://cdn.example.com/a.jpg');
  assert.equal(article.canonical, 'https://example.com/noticia');
});

test('deduplica por URL canónica o similitud de titular', () => {
  const existing = [{
    title: 'El Real Madrid prepara una oferta por un defensa',
    sourceUrl: 'https://example.com/a'
  }];
  assert.equal(isDuplicate({ title: 'Otra noticia', canonical: 'https://example.com/a' }, existing), true);
  assert.equal(isDuplicate({ title: 'Real Madrid prepara oferta por un defensa', canonical: 'https://other.com/b' }, existing), true);
  assert.equal(isDuplicate({ title: 'El Castilla gana en casa', canonical: 'https://other.com/c' }, existing), false);
});

test('selecciona hasta cuatro noticias con equilibrio entre actualidad y fichajes', () => {
  const now = new Date('2026-12-06T16:00:00Z');
  const base = { publishedAt: '2026-12-06T15:00:00Z', sourceName: 'MARCA', sourceUrl: 'https://marca.com/a', sourceText: '' };
  const candidates = [
    { ...base, title: 'Rumor uno', transferStatus: 'rumor' },
    { ...base, title: 'Negociación dos', transferStatus: 'negotiation' },
    { ...base, title: 'Actualidad uno', transferStatus: null },
    { ...base, title: 'Actualidad dos', transferStatus: null },
    { ...base, title: 'Actualidad tres', transferStatus: null }
  ];
  const selected = selectBalanced(candidates, now);
  assert.equal(selected.length, 4);
  assert.equal(selected.filter((item) => item.transferStatus).length, 2);
  assert.equal(selected.filter((item) => !item.transferStatus).length, 2);
});

test('crea un artículo compatible, atribuido y con estado de fichaje', () => {
  const item = {
    title: 'El Real Madrid negocia una incorporación',
    sourceName: 'Cadena SER', sourceUrl: 'https://cadenaser.com/noticia',
    sourceText: 'El Real Madrid negocia una incorporación.',
    publishedAt: '2026-12-06T15:00:00Z', transferStatus: 'negotiation', image: 'https://example.com/a.jpg'
  };
  const generated = {
    title: 'El Madrid mantiene conversaciones por una incorporación',
    summary: 'Según Cadena SER, el club mantiene conversaciones abiertas.',
    paragraphs: ['Párrafo de información contrastada número uno.', 'Párrafo de información contrastada número dos.', 'Párrafo de información contrastada número tres.', 'Párrafo de información contrastada número cuatro.'],
    importance: 4
  };
  const article = buildArticle(item, generated, [], new Date('2026-12-06T16:00:00Z'));
  assert.equal(article.status, 'published');
  assert.equal(article.section, 'fichajes');
  assert.equal(article.transferStatus, 'negotiation');
  assert.equal(article.sourceName, 'Cadena SER');
  assert.equal(article.paragraphs.length, 4);
  assert.match(article.id, /^rhm-/);
});

test('mantiene exactamente una noticia destacada y no prioriza un rumor débil', () => {
  const items = [
    { id: 'rumor', status: 'published', importance: 3, section: 'fichajes', transferStatus: 'rumor', sourceName: 'MARCA', sourceUrl: 'https://marca.com/a', publishedAt: new Date().toISOString() },
    { id: 'official', status: 'published', importance: 4, section: 'noticias', sourceName: 'Real Madrid', sourceUrl: 'https://www.realmadrid.com/a', publishedAt: new Date().toISOString() },
    { id: 'draft', status: 'draft', featured: true }
  ];
  const output = chooseFeatured(items);
  assert.equal(output.filter((item) => item.status === 'published' && item.featured).length, 1);
  assert.equal(output.find((item) => item.featured).id, 'official');
});
