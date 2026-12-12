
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
  { id: "cmr-ligaf-10", name: "Primera División Femenina", country: { name: "Spain" } },
  { id: "cmr-uwcl-20", name: "UEFA Women's Champions League", country: { name: "International" } },
  { id: "cmr-mens-30", name: "UEFA Champions League", country: { name: "International" } },
  { id: "cmr-laliga-40", name: "La Liga", country: { name: "Spain" } }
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
  const id = config.key === "ligaF" ? leagues[0].id : leagues[1].id;
  const standings = opts.standings || table(config.key === "ligaF" ? 16 : 18).map((row) =>
    config.key === "womenChampions" ? { ...row, stageName: "League Phase", sfkStageKey: "league-phase-2026" } : row);
  const page1 = opts.page1 || [
    fixture(1, "FINISHED", "2026-12-08T19:00:00Z", 3, 1),
    fixture(2, "SCHEDULED", "2026-12-20T19:00:00Z", null, null)
  ];
  const fetch = async (url, options) => {
    assert.equal(options.headers.Authorization, "Bearer fake-test-secret");
    seen.push(url);
    const parsed = new URL(url);
    let data;
    let pagination;
    if (parsed.pathname === "/v1/leagues") {
      assert.match(parsed.searchParams.get("search"), /^[A-Za-z0-9 .'-]{2,100}$/);
      data = opts.emptyFirstSearch && parsed.searchParams.get("search").startsWith("Primera Division")
        ? [] : [leagues[2], ...leagues.filter((l) => l.id === id)];
    }
    else if (parsed.pathname === `/v1/leagues/${id}`) data = leagues.find((league) => league.id === id);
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
  assert.ok(mock.seen.some((url) => url.includes("search=Primera%20Division%20Femenina")));
  assert.ok(mock.seen.some((url) => url.includes("/leagues/cmr-ligaf-10/standings")));
  assert.ok(mock.seen.some((url) => url.includes("/leagues/cmr-ligaf-10/fixtures?from=2026-10-28&to=2027-02-25")));
});
test("UWCL resolves Women's competition, not men's, and loads all standings", async () => {
  const mock = mockApi(COMPETITIONS.womenChampions);
  const data = await loadCompetitionFromGoalApi({ config: COMPETITIONS.womenChampions, now, fetch: mock.fetch });
  assert.equal(data.competition.gender, "women");
  assert.equal(data.standings.length, 18);
  assert.ok(mock.seen.some((url) => url.includes("/leagues/cmr-uwcl-20/standings")));
  assert.ok(mock.seen.some((url) => url.includes("/leagues/cmr-uwcl-20/fixtures")));
});
test("when one league alias is absent, tries the next valid GOAL search term", async () => {
  const mock = mockApi(COMPETITIONS.ligaF, { emptyFirstSearch: true });
  const data = await loadCompetitionFromGoalApi({ config: COMPETITIONS.ligaF, now, fetch: mock.fetch });
  assert.equal(data.standings.length, 16);
  const searches = mock.seen.filter((url) => new URL(url).pathname === "/v1/leagues");
  assert.equal(searches.length, 2);
  assert.equal(new URL(searches[1]).searchParams.get("search"), "Liga F");
});
test("configured alphanumeric GOAL league IDs are verified by league detail", async () => {
  process.env.LIGA_F_GOAL_LEAGUE_ID = "cmr-ligaf-10";
  try {
    const mock = mockApi(COMPETITIONS.ligaF);
    const data = await loadCompetitionFromGoalApi({ config: COMPETITIONS.ligaF, now, fetch: mock.fetch });
    assert.equal(data.standings.length, 16);
    assert.ok(mock.seen.some((url) => url.endsWith("/leagues/cmr-ligaf-10")));
    assert.ok(!mock.seen.some((url) => url.includes("/leagues?search=")));
  } finally { delete process.env.LIGA_F_GOAL_LEAGUE_ID; }
});
test("rejects injected and wrong-competition fixed league IDs", async () => {
  process.env.LIGA_F_GOAL_LEAGUE_ID = "10?leagueId=99";
  try {
    const mock = mockApi(COMPETITIONS.ligaF);
    await assert.rejects(loadCompetitionFromGoalApi({ config: COMPETITIONS.ligaF, now, fetch: mock.fetch }), /ID válido/);
    assert.equal(mock.seen.length, 0);
  } finally { delete process.env.LIGA_F_GOAL_LEAGUE_ID; }
  process.env.LIGA_F_GOAL_LEAGUE_ID = "cmr-uwcl-20";
  try {
    const mock = mockApi(COMPETITIONS.womenChampions);
    await assert.rejects(loadCompetitionFromGoalApi({ config: COMPETITIONS.ligaF, now, fetch: mock.fetch }), /no corresponde a Liga F/);
  } finally { delete process.env.LIGA_F_GOAL_LEAGUE_ID; }
});
test("does not call GOAL API for men's competitions", async () => {
  await assert.rejects(loadCompetitionFromGoalApi({ config: COMPETITIONS.laliga, now, fetch: () => { throw Error("should not call"); } }), /solo se utiliza/);
  await assert.rejects(loadCompetitionFromGoalApi({ config: COMPETITIONS.champions, now, fetch: () => { throw Error("should not call"); } }), /solo se utiliza/);
});
test("rejects partial women's tables instead of publishing a group as a full table", async () => {
  const mock = mockApi(COMPETITIONS.womenChampions, { standings: table(4).map((row) => ({ ...row, stageName: "League Phase", sfkStageKey: "league-phase-2026" })) });
  await assert.rejects(loadCompetitionFromGoalApi({ config: COMPETITIONS.womenChampions, now, fetch: mock.fetch }), /única fase de liga completa/);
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
// Captura del diagnóstico GOAL: 36 filas con teamId/teamName y métricas planas;
// stageName y sfkStageKey identifican a qué fase pertenece cada fila.
function flatStage(size, stageName, stageKey, prefix) {
  return Array.from({ length: size }, (_, i) => ({
    teamId: `${prefix}-club-${i + 1}`, teamName: i === 6 && prefix === "liga" ? "Real Madrid" : `${prefix} Club ${i + 1}`,
    sfkStageKey: stageKey, stageName,
    overallLeaguePosition: String(i + 1), overallLeaguePlayed: "6",
    overallLeagueW: "3", overallLeagueD: "2", overallLeagueL: "1",
    overallLeagueGF: "12", overallLeagueGA: "5", overallLeaguePTS: "11"
  }));
}
test("36 registros planos: solo muestra la fase de liga con sus 18 posiciones y goles", async () => {
  const rows = [
    ...flatStage(18, "Qualifying Round", "qualification", "qualifier"),
    ...flatStage(18, "League Phase", "league", "liga")
  ];
  const mock = mockApi(COMPETITIONS.womenChampions, { standings: rows });
  const result = await loadCompetitionFromGoalApi({ config: COMPETITIONS.womenChampions, now, fetch: mock.fetch });
  assert.equal(result.standings.length, 18);
  assert.equal(result.realMadrid.position, 7);
  assert.deepEqual(result.standings.map((r) => r.position), Array.from({ length: 18 }, (_, i) => i + 1));
  assert.ok(result.standings.every((r) => r.teamId.startsWith("liga-")));
  assert.deepEqual(result.standings[0], {
    position: 1, teamId: "liga-club-1", team: "liga Club 1", shortName: "liga Club 1", crest: "",
    played: 6, won: 3, drawn: 2, lost: 1, goalsFor: 12, goalsAgainst: 5,
    goalDifference: 7, points: 11, form: ""
  });
});
test("fase de liga de 17 equipos es incompleta aunque otras fases sumen más de 18", async () => {
  const rows = [...flatStage(17, "League Stage", "league", "liga"), ...flatStage(19, "Knockout", "knockout", "other")];
  const mock = mockApi(COMPETITIONS.womenChampions, { standings: rows });
  await assert.rejects(loadCompetitionFromGoalApi({ config: COMPETITIONS.womenChampions, now, fetch: mock.fetch }), /única fase de liga completa/);
});
test("no mezcla grupos y no elige arbitrariamente entre fases ambiguas", async () => {
  const rows = [...flatStage(18, "Stage A", "stageA", "one"), ...flatStage(18, "Stage B", "stageB", "two")];
  const mock = mockApi(COMPETITIONS.womenChampions, { standings: rows });
  await assert.rejects(loadCompetitionFromGoalApi({ config: COMPETITIONS.womenChampions, now, fetch: mock.fetch }), /única fase de liga completa/);
});
test("no combina duplicados aunque sumen 18 posiciones", async () => {
  const rows = [...flatStage(18, "Fase de Liga", "league", "liga")];
  rows[1].teamId = rows[0].teamId;
  const mock = mockApi(COMPETITIONS.womenChampions, { standings: rows });
  await assert.rejects(loadCompetitionFromGoalApi({ config: COMPETITIONS.womenChampions, now, fetch: mock.fetch }), /única fase de liga completa/);
});
test("fase correcta con punto faltante no se publica", async () => {
  const rows = [...flatStage(18, "Fase de Liga", "league", "liga")];
  delete rows[0].overallLeaguePTS;
  const mock = mockApi(COMPETITIONS.womenChampions, { standings: rows });
  await assert.rejects(loadCompetitionFromGoalApi({ config: COMPETITIONS.womenChampions, now, fetch: mock.fetch }), /clasificación general completa/);
});

test("36 registros reales mixtos: ignora 18 sin fase y publica solo los 18 de League Phase", async () => {
  const withoutStage = flatStage(18, "", "", "sin-fase");
  const leaguePhase = flatStage(18, "League Phase", "league-2026", "liga");
  const mixed = leaguePhase.flatMap((row, i) => [withoutStage[i], row]);
  const mock = mockApi(COMPETITIONS.womenChampions, { standings: mixed });
  const result = await loadCompetitionFromGoalApi({ config: COMPETITIONS.womenChampions, now, fetch: mock.fetch });
  assert.equal(result.standings.length, 18);
  assert.deepEqual(result.standings.map((row) => row.teamId), leaguePhase.map((row) => row.teamId));
  assert.equal(result.realMadrid.position, 7);
});

test("admite fase de liga con solo sfkStageKey, sin stageName", async () => {
  const rows = [
    ...flatStage(18, "", "qualification", "qualifier"),
    ...flatStage(18, "", "league-phase-2026", "liga")
  ];
  const mock = mockApi(COMPETITIONS.womenChampions, { standings: rows });
  const result = await loadCompetitionFromGoalApi({ config: COMPETITIONS.womenChampions, now, fetch: mock.fetch });
  assert.equal(result.standings.length, 18);
  assert.ok(result.standings.every((row) => row.teamId.startsWith("liga-")));
});

test("no infiere la fase desde 18 registros completamente sin etiquetas", async () => {
  const rows = flatStage(18, "", "", "sin-fase");
  const mock = mockApi(COMPETITIONS.womenChampions, { standings: rows });
  await assert.rejects(loadCompetitionFromGoalApi({ config: COMPETITIONS.womenChampions, now, fetch: mock.fetch }), /única fase de liga completa.*18 sin fase/);
});

test("no rellena una fase incompleta con registros sin fase", async () => {
  const rows = [
    ...flatStage(17, "League Phase", "league-2026", "liga"),
    ...flatStage(19, "", "", "sin-fase")
  ];
  const mock = mockApi(COMPETITIONS.womenChampions, { standings: rows });
  await assert.rejects(loadCompetitionFromGoalApi({ config: COMPETITIONS.womenChampions, now, fetch: mock.fetch }), /única fase de liga completa/);
});

test("no selecciona una fase de clasificación etiquetada y 18 filas sin fase", async () => {
  const rows = [
    ...flatStage(18, "Qualifying Round", "qualification", "qualifier"),
    ...flatStage(18, "", "", "sin-fase")
  ];
  const mock = mockApi(COMPETITIONS.womenChampions, { standings: rows });
  await assert.rejects(loadCompetitionFromGoalApi({ config: COMPETITIONS.womenChampions, now, fetch: mock.fetch }), /única fase de liga completa/);
});
