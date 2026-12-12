'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const editorial = require('../scripts/update-editorial-news.js');
const sports = require('../scripts/update-sports-data.js');
const now = new Date('2026-12-12T15:00:00Z');
const make = (title, more = {}) => ({
  title,
  sourceUrl: 'https://www.marca.com/futbol/futbol-femenino/2026/12/12/equipo.html',
  feedUrl: editorial.parseWomenFeedConfig()[0],
  publishedAt: '2026-12-12T12:00:00Z',
  description: title,
  articleBody: `${title}. `.repeat(70),
  sourceName: 'Marca',
  ...more
});
test('detecta noticia del femenino desde un canal específico, publica automáticamente con indicadores editoriales', () => {
  const candidate = make('El Real Madrid femenino prepara su próximo partido', { womenDiscovery: true });
  const decision = editorial.evaluateCandidate(candidate, { now });
  assert.equal(decision.accepted, true, decision.reason);
  assert.equal(decision.candidate.team, 'women');
  assert.equal(decision.candidate.section, 'noticias');
  assert.ok(decision.candidate.qualityFlags.includes('current'));
  assert.ok(decision.candidate.qualityFlags.includes('not-stale-preview'));
  const article = editorial.createArticle(decision.candidate, editorial.cleanDraft({}, decision.candidate), now);
  assert.equal(article.status, 'published');
  assert.equal(article.team, 'women');
  assert.equal(article.section, 'noticias');
});
test('fichajes femeninos: etiqueta, dirección, rumor y validación de actualidad', () => {
  const decision = editorial.evaluateCandidate(make('El Real Madrid femenino negocia el fichaje de una defensa', { womenDiscovery: true }), { now });
  assert.equal(decision.accepted, true, decision.reason);
  assert.equal(decision.candidate.section, 'fichajes');
  assert.equal(decision.candidate.transferDirection, 'incoming');
  assert.equal(decision.candidate.transferStatus, 'negotiation');
  assert.ok(decision.candidate.qualityFlags.includes('current'));
  assert.ok(decision.candidate.qualityFlags.includes('transfer-window-verified'));
  assert.equal(editorial.createArticle(decision.candidate, {}, now).team, 'women');
});
test('el femenino antiguo o de una fuente no fiable no se publica', () => {
  assert.equal(editorial.evaluateCandidate(make('El Real Madrid femenino prepara su próximo partido', { publishedAt: '2026-11-12T12:00:00Z', womenDiscovery: true }), { now }).accepted, false);
  assert.equal(editorial.evaluateCandidate(make('El Real Madrid femenino gana el partido', { sourceUrl: 'https://unknown.example/noticia', womenDiscovery: true }), { now }).accepted, false);
  assert.equal(editorial.evaluateCandidate(make('Fútbol femenino de otro equipo', { sourceUrl: 'https://www.marca.com/noticia', womenDiscovery: true, feedUrl: 'https://nottrusted.example/rss' }), { now }).accepted, false);
});
test('mantiene la selección masculina si no hay candidatas femeninas; reserva hueco sin superar límite', () => {
  const items = ['Victoria del Real Madrid contra Osasuna', 'Real Madrid prepara nueva sesión de entrenamiento', 'Real Madrid avanza en competición europea', 'El Real Madrid presenta informe de cantera'].map((title, i) => make(title, { sourceUrl: `https://www.marca.com/${i}`, section: 'noticias' }));
  assert.deepEqual(editorial.selectCandidatesWithWomen(items, 4), editorial.selectCandidates(items, 4));
  const womens = { ...items[0], title: 'El Real Madrid femenino gana', sourceUrl: 'https://marca.com/w', team: 'women' };
  const selected = editorial.selectCandidatesWithWomen([...items, womens], 4);
  assert.equal(selected.length, 4);
  assert.ok(selected.some(item => item.team === 'women'));
});
test('solo fotos reales HTTPS de proveedores conocidos; nunca deducir URLs de ID', () => {
  const sample = { id: '123', fullName: 'Test Player', position: { name: 'Forward' } };
  assert.equal(sports.mapEspnAthlete(sample).photo, '');
  assert.equal(sports.mapEspnAthlete({ ...sample, headshot: { href: 'https://a.espncdn.com/i/headshots/soccer/players/full/123.png' } }).photo, 'https://a.espncdn.com/i/headshots/soccer/players/full/123.png');
  assert.equal(sports.verifiedPlayerPhoto('http://a.espncdn.com/x.jpg'), '');
  assert.equal(sports.verifiedPlayerPhoto('https://untrusted.example/person.jpg'), '');
});
test('las fotos se unen por identidad, no por dorsal repetido en otro equipo', () => {
  const official = [{ name: 'Jugadora A', shirtNumber: '10', position: 'Delantero/a', photo: '' }];
  const wrong = [{ name: 'Jugadora B', shirtNumber: '10', position: 'Delantero/a', photo: 'https://a.espncdn.com/heads/b.jpg' }];
  assert.equal(sports.mergeOfficialPlayers(official, wrong)[0].photo, '');
  const match = [{ ...wrong[0], name: 'Jugadora A' }];
  assert.equal(sports.mergeOfficialPlayers(official, match)[0].photo, 'https://a.espncdn.com/heads/b.jpg');
});
test('las fichas oficiales permiten asociar retrato a un dorsal sin inventar nombres', () => {
  const html = '<a href="/es-ES/futbol/primer-equipo-femenino/plantilla/jugadora-a"><img src="https://www.realmadrid.com/img/jugadora-a.webp"><span>10 Jugadora A Delantera</span></a>';
  const links = sports.officialPhotoLinks(html, 'women');
  assert.equal(links.get('10').photo, 'https://www.realmadrid.com/img/jugadora-a.webp');
  assert.match(links.get('10').profileUrl, /jugadora-a$/);
});
