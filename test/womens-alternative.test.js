"use strict";
const test = require('node:test');
const assert = require('node:assert/strict');
const { COMPETITIONS, loadCompetitionFromApiFootball } = require('../scripts/update-sports-data');
const NOW = new Date('2026-12-12T12:16:25Z');
const squads = {
  ligaF: Array.from({ length: 16 }, (_, i) => ({ rank: i + 1, team: { id: i + 1, name: i === 2 ? 'Real Madrid Femenino' : `Club ${i + 1}`, logo: '' }, points: 30 - i, goalsDiff: 10 - i, all: { played: 12, win: 8, draw: 3, lose: 1, goals: { for: 25, against: 8 } }, form: 'WWD' })),
  womenChampions: Array.from({ length: 18 }, (_, i) => ({ rank: i + 1, team: { id: i + 1, name: i === 5 ? 'Real Madrid Women' : `Club ${i + 1}`, logo: '' }, points: 30 - i, goalsDiff: i, all: { played: 5, win: 4, draw: 1, lose: 0, goals: { for: 10, against: 2 } }, form: 'WWD' }))
};
function fakeFetch(config, opts={}) {
  const urls=[];
  const mock = async (url, req) => {
    urls.push(url);
    assert.equal(req.headers['x-apisports-key'], 'test-token');
    let response;
    if (url.includes('/leagues?')) {
      response = { response: [{ league: { id: config.key === 'ligaF' ? 100 : 200, name: config.key === 'ligaF' ? 'Primera División Femenina' : "UEFA Women's Champions League" }, country: { name: config.key === 'ligaF' ? 'Spain' : 'World' }, seasons: [{ year: 2026 }] }] };
    } else if (url.includes('/standings?')) {
      const full = squads[config.key];
      response = { response: [{ league: { standings: [opts.partial ? full.slice(0, 6) : full] } }] };
    } else if (url.includes('/fixtures?')) {
      response = { response: opts.emptyMatches ? [] : [
        { fixture: { id: 33, date: '2026-12-04T20:00:00+00:00', status: { short: 'FT' }, venue: { name: 'Estadio' } }, league: { round: 'Round 4' }, teams: { home: { name: 'Real Madrid Women' }, away: { name: 'Club 2' } }, goals: { home: 3, away: 1 } },
        { fixture: { id: 34, date: '2026-12-20T20:00:00+00:00', status: { short: 'NS' } }, teams: { home: { name: 'Club 3' }, away: { name: 'Real Madrid Women' } }, goals: { home: null, away: null } }
      ] };
    } else { throw Error(`Unexpected URL ${url}`); }
    return { ok: true, json: async () => response };
  };
  return { mock, urls };
}
for (const key of ['ligaF','womenChampions']) {
  test(`${key}: datos y formato de salida`, async () => {
    const config = COMPETITIONS[key];
    const {mock,urls}=fakeFetch(config);
    process.env.API_FOOTBALL_KEY='test-token';
    delete process.env.LIGA_F_API_FOOTBALL_LEAGUE_ID;
    delete process.env.WOMEN_CHAMPIONS_API_FOOTBALL_LEAGUE_ID;
    const result=await loadCompetitionFromApiFootball({config, now:NOW, fetch:mock});
    assert.equal(result.standings.length,key==='ligaF'?16:18);
    assert.equal(result.availability,'available');
    assert.equal(result.source.name,'API-Football');
    assert.equal(result.recentResults.length,1);
    assert.equal(result.upcomingMatches.length,1);
    assert.equal(result.recentResults[0].homeScore,3);
    assert.equal(result.upcomingMatches[0].homeScore,null);
    assert.equal(result.competition.season,'2026-2027');
    assert.equal(urls.length,3);
  });
  test(`${key}: no publica una clasificación parcial`,async()=>{
    process.env.API_FOOTBALL_KEY='test-token';
    const {mock}=fakeFetch(COMPETITIONS[key],{partial:true});
    await assert.rejects(()=>loadCompetitionFromApiFootball({config:COMPETITIONS[key],now:NOW,fetch:mock}),/clasificación completa/);
  });
  test(`${key}: exige resultados o calendario comprobables`,async()=>{
    process.env.API_FOOTBALL_KEY='test-token';
    const {mock}=fakeFetch(COMPETITIONS[key],{emptyMatches:true});
    await assert.rejects(()=>loadCompetitionFromApiFootball({config:COMPETITIONS[key],now:NOW,fetch:mock}),/partidos verificables/);
  });
}
test('No permite usar API-Football para LaLiga masculina', async()=>{
  await assert.rejects(()=>loadCompetitionFromApiFootball({config:COMPETITIONS.laliga}),/solo admite competiciones femeninas/);
});
test('La fuente requiere una clave privada', async()=>{
  delete process.env.API_FOOTBALL_KEY;
  await assert.rejects(()=>loadCompetitionFromApiFootball({config:COMPETITIONS.ligaF}),/API_FOOTBALL_KEY no configurada/);
});
