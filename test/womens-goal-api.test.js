"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { COMPETITIONS, loadCompetitionFromGoalApi } = require("../scripts/update-sports-data.js");

const now = new Date("2026-12-12T12:00:00Z");
const oldKey = process.env.GOAL_API_KEY;
const oldLiga = process.env.LIGA_F_GOAL_LEAGUE_ID;
const oldUwcl = process.env.WOMEN_CHAMPIONS_GOAL_LEAGUE_ID;
process.env.GOAL_API_KEY = "fake-test-secret";
delete process.env.LIGA_F_GOAL_LEAGUE_ID;
delete process.env.WOMEN_CHAMPIONS_GOAL_LEAGUE_ID;
process.on("exit", () => {
  if (oldKey === undefined) delete process.env.GOAL_API_KEY; else process.env.GOAL_API_KEY = oldKey;
  if (oldLiga === undefined) delete process.env.LIGA_F_GOAL_LEAGUE_ID; else process.env.LIGA_F_GOAL_LEAGUE_ID = oldLiga;
  if (oldUwcl === undefined) delete process.env.WOMEN_CHAMPIONS_GOAL_LEAGUE_ID; else process.env.WOMEN_CHAMPIONS_GOAL_LEAGUE_ID = oldUwcl;
});

const leagues = [
  { id: 10, name: "Primera División Femenina", country: { name: "Spain" } },
  { id: 20, name: "UEFA Women's Champions League", country: { name: "International" } },
  { id: 30, name: "UEFA Champions League", country: { name: "International" } },
  { id: 40, name: "La Liga", country: { name: "Spain" } }
];
function table(size) {
  return Array.from({ length: size }, (_, i) => ({
    overallLeaguePosition: i + 1,
    team: { id: i + 1, name: i === 4 ? "Real Madrid" : `Club ${i + 1}` },
    overallLeaguePlayed: 10, overallLeagueW: 5, overallLeagueD: 2, overallLeagueL: 3,
    overallLeagueGF: 15, overallLeagueGA: 8, overallLeaguePTS: 17
  }));
}
function fixture(id, status, timestamp, homeScore, awayScore) {
  return {
    id, kickoffUtc: timestamp, matchStatus: status,
    homeTeam: { name: "Real Madrid" }, awayTeam: { name: "Club 2" },
    homeScore, awayScore
  };
}
function mockApi(config, opts = {}) {
  const seen = [];
  const id = config.key === "ligaF" ? 10 : 20;
  const standings = opts.standings || table(config.key === "ligaF" ? 16 : 18);
  const page1 = opts.page1 || [
    fixture(1, "FINISHED", "2026-12-08T19:00:00Z", 3, 1),
    fixture(2, "SCHEDULED", "2026-12-20T19:00:00Z", null, null)
  ];
  const fetch = async (url, options) => {
    assert.equal(options.headers.Authorization, "Bearer fake-test-secret");
    seen.push(url);
    let data;
    let pagination;
    if (url.includes("/leagues?search=")) data = [leagues[2], ...leagues.filter((l) => l.id === id)];
    else if (url.includes(`/leagues/${id}/standings`)) data = standings;
    else if (url.includes(`/leagues/${id}/fixtures`)) {
      const offset = Number(new URL(url).searchParams.get("offset"));
      data = offset ? (opts.page2 || []) : page1;
      pagination = { hasMore: Boolean(opts.paginate && !offset) };
    } else throw new Error(`Unexpected request ${url}`);
    return { ok: true, json: async () => ({ success: true, data, pagination }) };
  };
  return { fetch, seen };
}

test("Liga F GOAL API matches canonical schema, splits results and upcoming, uses Bearer key", async () => {
  const mock = mockApi(COMPETITIONS.ligaF);
  const data = await loadCompetitionFromGoalApi({ config: COMPETITIONS.ligaF, now, fetch: mock.fetch });
  assert.equal(data.source.name, "GOAL API");
  assert.equal(data.standings.length, 16);
  assert.equal(data.standings[0].goalDifference, 7);
  assert.equal(data.realMadrid.position, 5);
  assert.equal(data.recentResults.length, 1);
  assert.equal(data.recentResults[0].homeScore, 3);
  assert.equal(data.upcomingMatches.length, 1);
  assert.equal(data.upcomingMatches[0].homeScore, null);
  assert.ok(mock.seen.every((url) => url.startsWith("https://api.goal-api.com/v1/")));
});

test("UWCL resolves Women's competition, not men's, and loads all standings", async () => {
  const mock = mockApi(COMPETITIONS.womenChampions);
  const data = await loadCompetitionFromGoalApi({ config: COMPETITIONS.womenChampions, now, fetch: mock.fetch });
  assert.equal(data.competition.gender, "women");
  assert.equal(data.standings.length, 18);
  assert.ok(mock.seen.some((url) => url.includes("/leagues/20/standings")));
});

test("does not call GOAL API for men's competitions", async () => {
  await assert.rejects(loadCompetitionFromGoalApi({ config: COMPETITIONS.laliga, now, fetch: () => { throw Error("should not call"); } }), /solo se utiliza/);
  await assert.rejects(loadCompetitionFromGoalApi({ config: COMPETITIONS.champions, now, fetch: () => { throw Error("should not call"); } }), /solo se utiliza/);
});

test("rejects partial women's tables instead of publishing a group as a full table", async () => {
  const mock = mockApi(COMPETITIONS.womenChampions, { standings: table(4) });
  await assert.rejects(loadCompetitionFromGoalApi({ config: COMPETITIONS.womenChampions, now, fetch: mock.fetch }), /clasificación general completa/);
});

test("rejects missing required statistics", async () => {
  const rows = table(16);
  delete rows[3].overallLeaguePTS;
  const mock = mockApi(COMPETITIONS.ligaF, { standings: rows });
  await assert.rejects(loadCompetitionFromGoalApi({ config: COMPETITIONS.ligaF, now, fetch: mock.fetch }), /clasificación general completa/);
});

test("rejects duplicate and missing team identifiers", async () => {
  const rows = table(16);
  rows[1].team.id = 1;
  const mock = mockApi(COMPETITIONS.ligaF, { standings: rows });
  await assert.rejects(loadCompetitionFromGoalApi({ config: COMPETITIONS.ligaF, now, fetch: mock.fetch }), /clasificación general completa/);
});

test("retrieves next fixture page and preserves UTC kickoff", async () => {
  const mock = mockApi(COMPETITIONS.ligaF, { paginate: true, page2: [fixture(3, "SCHEDULED", "2027-01-01T12:00:00Z", null, null)] });
  const data = await loadCompetitionFromGoalApi({ config: COMPETITIONS.ligaF, now, fetch: mock.fetch });
  assert.equal(data.upcomingMatches.length, 2);
  assert.equal(data.upcomingMatches[1].utcDate, "2027-01-01T12:00:00Z");
  assert.ok(mock.seen.some((url) => url.includes("offset=2")));
});

test("fails closed if GOAL API returns no usable fixtures", async () => {
  const mock = mockApi(COMPETITIONS.ligaF, { page1: [fixture(1, "SCHEDULED", null, null, null)] });
  await assert.rejects(loadCompetitionFromGoalApi({ config: COMPETITIONS.ligaF, now, fetch: mock.fetch }), /partidos verificables/);
});

test("requires GOAL_API_KEY but never adds it to URLs", async () => {
  delete process.env.GOAL_API_KEY;
  try {
    const mock = mockApi(COMPETITIONS.ligaF);
    await assert.rejects(loadCompetitionFromGoalApi({ config: COMPETITIONS.ligaF, now, fetch: mock.fetch }), /GOAL_API_KEY no configurada/);
    assert.equal(mock.seen.length, 0);
  } finally { process.env.GOAL_API_KEY = "fake-test-secret"; }
});
