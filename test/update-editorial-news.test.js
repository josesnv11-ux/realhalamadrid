'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseFeed, normalizeUrl, titleSimilarity, isDuplicate, extractArticle, validateImage,
  sourceIsReliable, classifyTransfer, isStalePreview, evaluateCandidate, selectCandidates,
  createArticle, ensureFeatured, flattenFixtures, unpackNews
} = require('../scripts/update-editorial-news.js');

const NOW = new Date('2026-12-07T08:00:00.000Z');
const LONG_TEXT = `El Real Madrid analiza la operación con prudencia. ${'La información procede de fuentes identificadas y explica el contexto deportivo y contractual sin añadir hechos no publicados. '.repeat(7)}`;

function base(overrides = {}) {
  return {
    title: 'El Real Madrid prepara su próximo movimiento deportivo',
    description: LONG_TEXT,
    articleBody: LONG_TEXT,
    paragraphs: [LONG_TEXT],
    sourceName: 'Marca',
    sourceUrl: 'https://www.marca.com/futbol/real-madrid/noticia.html',
    canonicalUrl: 'https://marca.com/futbol/real-madrid/noticia.html',
    publishedAt: '2026-12-07T06:00:00.000Z',
    image: 'https://e00-marca.uecdn.es/assets/multimedia/imagenes/real-madrid-entrenamiento.jpg',
    imageEvidence: 'newsArticle',
    imageAlt: 'Entrenamiento del Real Madrid',
    ...overrides
  };
}

test('parsea RSS y conserva fuente, fecha, enlace e imagen', () => {
  const xml = `<?xml version="1.0"?><rss><channel><title>Marca</title><item><title><![CDATA[El Madrid negocia por un delantero]]></title><link>https://marca.com/a?utm_source=rss</link><pubDate>Sun, 07 Dec 2026 06:00:00 GMT</pubDate><description><![CDATA[<p>Información del Real Madrid</p><img src="https://e00-marca.uecdn.es/madrid.jpg">]]></description></item></channel></rss>`;
  const [item] = parseFeed(xml, 'https://marca.com/feed.xml');
  assert.equal(item.sourceName, 'Marca');
  assert.equal(item.publishedAt, '2026-12-07T06:00:00.000Z');
  assert.equal(item.feedImage, 'https://e00-marca.uecdn.es/madrid.jpg');
  assert.match(item.sourceUrl, /marca\.com\/a/);
});

test('normaliza URL eliminando seguimiento pero conservando parámetros editoriales', () => {
  assert.equal(normalizeUrl('https://www.marca.com/a/?id=7&utm_source=x&fbclid=y#top'), 'https://marca.com/a?id=7');
});

test('detecta títulos que cuentan la misma historia', () => {
  assert.ok(titleSimilarity('El Real Madrid negocia el fichaje de Nico Paz', 'Nico Paz: el Madrid negocia su fichaje') >= 0.72);
  assert.equal(isDuplicate({ title: 'El Real Madrid negocia el fichaje de Nico Paz', sourceUrl: 'https://as.com/nueva' }, [{ title: 'Nico Paz: el Madrid negocia su fichaje', sourceUrl: 'https://marca.com/otra' }]), true);
});

test('clasifica como fichaje solo una operación explícita', () => {
  assert.equal(classifyTransfer('El Real Madrid prepara el partido y publica su convocatoria', 'https://marca.com/a').isTransfer, false);
  const transfer = classifyTransfer('El Real Madrid negocia una oferta para incorporar al delantero', 'https://marca.com/a');
  assert.equal(transfer.isTransfer, true);
  assert.equal(transfer.transferStatus, 'negotiation');
  assert.equal(transfer.transferDirection, 'incoming');
});

test('diferencia incorporaciones y salidas', () => {
  assert.equal(classifyTransfer('El Real Madrid estudia el fichaje de un refuerzo', 'https://as.com/a').transferDirection, 'incoming');
  assert.equal(classifyTransfer('El Real Madrid negocia la salida y el traspaso del jugador', 'https://as.com/a').transferDirection, 'outgoing');
});

test('solo confirma una operación con respaldo oficial', () => {
  const medio = classifyTransfer('Fichaje confirmado: el Real Madrid anuncia el fichaje', 'https://marca.com/a');
  assert.notEqual(medio.transferStatus, 'confirmed');
  const oficial = classifyTransfer('Comunicado oficial: el Real Madrid anuncia el fichaje y la firma', 'https://realmadrid.com/es-ES/noticias/a');
  assert.equal(oficial.transferStatus, 'confirmed');
});

test('extrae cuerpo, descripción, imagen y canonical del HTML', () => {
  const html = `<html><head><link rel="canonical" href="https://marca.com/canonica"><meta property="og:description" content="Descripción verificada"><meta property="og:image" content="https://e00-marca.uecdn.es/madrid.jpg"><script type="application/ld+json">{"@type":"NewsArticle","headline":"Titular","datePublished":"2026-12-07T06:00:00Z","articleBody":"${LONG_TEXT}","image":"https://e00-marca.uecdn.es/madrid.jpg"}</script></head><body><article><p>${LONG_TEXT}</p></article></body></html>`;
  const item = extractArticle(html, 'https://marca.com/original');
  assert.equal(item.canonicalUrl, 'https://marca.com/canonica');
  assert.equal(item.imageEvidence, 'newsArticle');
  assert.match(item.articleBody, /fuentes identificadas/);
});

test('acepta una foto del artículo y rechaza logos, placeholders y hosts ajenos', () => {
  assert.equal(validateImage({ url: 'https://e00-marca.uecdn.es/real-madrid.jpg', sourceUrl: 'https://marca.com/a', evidence: 'og', title: 'Real Madrid' }).valid, true);
  assert.equal(validateImage({ url: 'https://marca.com/assets/logo.png', sourceUrl: 'https://marca.com/a', evidence: 'og', title: 'Real Madrid' }).valid, false);
  assert.equal(validateImage({ url: 'https://random.example/photo.jpg', sourceUrl: 'https://marca.com/a', evidence: 'og', title: 'Real Madrid' }).valid, false);
});

test('rechaza una previa cuando el partido ya ha terminado', () => {
  const candidate = base({ title: 'Previa: el Real Madrid visita al Athletic', eventStart: '2026-12-06T20:00:00Z' });
  assert.equal(isStalePreview(candidate, NOW, []), true);
});

test('usa los resultados deportivos para bloquear una previa terminada', () => {
  const candidate = base({ title: 'Previa: el Real Madrid visita al Athletic Club', publishedAt: '2026-12-07T05:00:00Z' });
  const fixtures = [{ date: '2026-12-06T20:00:00Z', home: 'Athletic Club', away: 'Real Madrid', status: 'finished' }];
  assert.equal(isStalePreview(candidate, NOW, fixtures), true);
});

test('evalúa actualidad, fuente fiable y texto suficiente', () => {
  const ok = evaluateCandidate(base(), { now: NOW, minSourceText: 100, finishedFixtures: [] });
  assert.equal(ok.accepted, true);
  const stale = evaluateCandidate(base({ publishedAt: '2026-11-01T06:00:00Z' }), { now: NOW, minSourceText: 100, lookbackHours: 72 });
  assert.equal(stale.accepted, false);
  assert.equal(stale.reason, 'stale-or-invalid-date');
  const unreliable = evaluateCandidate(base({ sourceUrl: 'https://rumores-sin-fuente.example/a' }), { now: NOW, minSourceText: 100 });
  assert.equal(unreliable.reason, 'untrusted-source');
});

test('impide que una noticia deportiva normal entre en fichajes', () => {
  const evaluated = evaluateCandidate(base({ title: 'El Real Madrid gana y prepara la próxima jornada', articleBody: LONG_TEXT }), { now: NOW, minSourceText: 100 });
  assert.equal(evaluated.accepted, true);
  assert.equal(evaluated.candidate.section, 'noticias');
  assert.equal(evaluated.candidate.transferStatus, null);
});

test('selecciona hasta cuatro sin duplicados y con máximo dos fichajes', () => {
  const candidates = [
    base({ title: 'Negociación por A', sourceUrl: 'https://marca.com/a', canonicalUrl: 'https://marca.com/a', section: 'fichajes', transferStatus: 'negotiation', score: 50 }),
    base({ title: 'Salida de B', sourceUrl: 'https://marca.com/b', canonicalUrl: 'https://marca.com/b', section: 'fichajes', transferStatus: 'rumor', score: 45 }),
    base({ title: 'Fichaje de C', sourceUrl: 'https://marca.com/c', canonicalUrl: 'https://marca.com/c', section: 'fichajes', transferStatus: 'rumor', score: 40 }),
    base({ title: 'Entrenamiento antes de la jornada', sourceUrl: 'https://marca.com/d', canonicalUrl: 'https://marca.com/d', section: 'noticias', transferStatus: null, score: 35 }),
    base({ title: 'Declaraciones tras la victoria', sourceUrl: 'https://marca.com/e', canonicalUrl: 'https://marca.com/e', section: 'noticias', transferStatus: null, score: 30 })
  ];
  const selected = selectCandidates(candidates, 4);
  assert.equal(selected.length, 4);
  assert.ok(selected.filter(item => item.section === 'fichajes').length <= 2);
});

test('crea un artículo compatible, atribuido y con metadatos editoriales', () => {
  const candidate = { ...base(), section: 'fichajes', transferStatus: 'negotiation', transferDirection: 'incoming', qualityFlags: ['reliable-source', 'current', 'related-image'] };
  const article = createArticle(candidate, { title: 'El Madrid abre una negociación por un refuerzo', summary: 'La operación está abierta y no se presenta como cerrada.', paragraphs: [LONG_TEXT] }, NOW);
  assert.equal(article.status, 'published');
  assert.equal(article.section, 'fichajes');
  assert.equal(article.transferStatus, 'negotiation');
  assert.equal(article.imageSourceUrl, candidate.sourceUrl);
  assert.match(article.sourceUrl, /^https:\/\//);
});

test('mantiene exactamente una destacada y no prioriza un rumor débil', () => {
  const items = [
    { id: 'rumor', status: 'published', section: 'fichajes', transferStatus: 'rumor', publishedAt: '2026-12-07T07:00:00Z', featured: true },
    { id: 'news', status: 'published', section: 'noticias', publishedAt: '2026-12-07T06:00:00Z', featured: false }
  ];
  ensureFeatured(items);
  assert.equal(items.filter(item => item.featured).length, 1);
  assert.equal(items.find(item => item.featured).id, 'news');
});

test('conserva la envoltura existente de news.json y detecta resultados finalizados', () => {
  const raw = { updatedAt: 'old', news: [{ id: 1 }] };
  const state = unpackNews(raw);
  assert.deepEqual(state.items, [{ id: 1 }]);
  assert.equal(state.wrap([{ id: 2 }]).news[0].id, 2);
  const fixtures = flattenFixtures({ results: [{ status: 'FINISHED', utcDate: '2026-12-06T20:00:00Z', homeTeam: { name: 'Athletic Club' }, awayTeam: { name: 'Real Madrid' } }] });
  assert.equal(fixtures.length, 1);
});

test('solo considera fiables los dominios editoriales permitidos', () => {
  assert.equal(sourceIsReliable('https://as.com/futbol/real_madrid/noticia.html'), true);
  assert.equal(sourceIsReliable('https://blog-anonimo.example/rumor'), false);
});
