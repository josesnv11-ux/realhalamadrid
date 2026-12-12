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
    sfkStageKey: "league-phase", stageName: "League Phase",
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
    else if (url.includes(`/leagues/${id}/teams`)) data = opts.teams || [];
    else if (url.includes(`/leagues/${id}/results`)) {
      const offset = Number(new URL(url).searchParams.get("offset"));
      data = offset ? (opts.resultsPage2 || []) : (opts.results || []);
      pagination = { hasMore: Boolean(opts.paginateResults && !offset) };
    }
    else if (url.includes(`/leagues/${id}/fixtures`)) {
      const offset = Number(new URL(url).searchParams.get("offset"));
      data = offset ? (opts.page2 || []) : page1;
      pagination = { hasMore: Boolean(opts.paginate && !offset) };
    } else if (url.includes("/site/v2/sports/soccer/")) data = { sports: [{ leagues: [] }] };
    else if (url.includes("/scoreboard")) data = { events: [] };
    else throw new Error(`Unexpected request ${url}`);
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
  await assert.rejects(loadCompetitionFromGoalApi({ config: COMPETITIONS.womenChampions, now, fetch: mock.fetch }), /fase de liga completa|clasificación general completa/);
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

test("loads genuine women crests by team ID and name from GOAL /teams without changing table data", async () => {
  const standings = table(16);
  standings[0].team.name = "Real Madrid W";
  const teams = [
    { id: 1, name: "Real Madrid W", logo: "https://cdn.goal-api.com/women/real-madrid.png" },
    { id: 2, name: "Club 2 W", logoUrl: "https://cdn.goal-api.com/women/club-2.png" }
  ];
  const data = await loadCompetitionFromGoalApi({ config: COMPETITIONS.ligaF, now, fetch: mockApi(COMPETITIONS.ligaF, { standings, teams }).fetch });
  assert.equal(data.standings.length, 16);
  assert.equal(data.standings[0].crest, teams[0].logo);
  assert.equal(data.upcomingMatches[0].homeCrest, teams[0].logo);
  assert.equal(data.upcomingMatches[0].awayCrest, teams[1].logoUrl);
  assert.equal(data.standings[0].points, 17);
});

test("loads real completed scores from /results and prefers them to stale scheduled duplicates", async () => {
  const result = fixture(1, "FT", "2026-12-08T19:00:00Z", 2, 1);
  const mock = mockApi(COMPETITIONS.ligaF, { results: [result] });
  const data = await loadCompetitionFromGoalApi({ config: COMPETITIONS.ligaF, now, fetch: mock.fetch });
  assert.equal(data.recentResults.length, 1);
  assert.equal(data.recentResults[0].homeScore, 2);
  assert.equal(data.recentResults[0].awayScore, 1);
  assert.equal(data.upcomingMatches.length, 1);
  assert.ok(mock.seen.some((url) => url.includes("/leagues/10/results?")));
});

test("paginates results and excludes records without valid final scores", async () => {
  const first = fixture(3, "FT", "2026-12-07T19:00:00Z", 1, 0);
  const second = fixture(4, "FT", "2026-12-04T19:00:00Z", 0, 2);
  const bad = fixture(5, "FT", "2026-12-03T19:00:00Z", null, null);
  const mock = mockApi(COMPETITIONS.ligaF, { results: [first, bad], resultsPage2: [second], paginateResults: true });
  const data = await loadCompetitionFromGoalApi({ config: COMPETITIONS.ligaF, now, fetch: mock.fetch });
  assert.equal(data.recentResults.length, 3); // includes baseline 8 Dec completed fixture
  assert.ok(data.recentResults.some((match) => match.id === "4" && match.homeScore === 0));
  assert.ok(data.recentResults.every((match) => match.id !== "5"));
  assert.ok(mock.seen.some((url) => url.includes("/results?") && url.includes("offset=2")));
});

test("does not turn unverified scores or unsafe crest schemes into visible data", async () => {
  const rows = table(16);
  rows[0].team.logo = "javascript:alert(1)";
  const mock = mockApi(COMPETITIONS.ligaF, {
    standings: rows,
    teams: [{ id: 1, name: "Club 1", logo: "http://insecure.example/a.svg" }],
    results: [fixture(5, "SCHEDULED", "2026-12-05T19:00:00Z", null, null)]
  });
  const data = await loadCompetitionFromGoalApi({ config: COMPETITIONS.ligaF, now, fetch: mock.fetch });
  assert.equal(data.standings[0].crest, "");
  assert.ok(data.recentResults.every((match) => match.id !== "5"));
});

test("the two women competitions remain separate and have their original full standings", async () => {
  for (const key of ["ligaF", "womenChampions"]) {
    const mock = mockApi(COMPETITIONS[key], { results: [fixture(6, "FINISHED", "2026-12-04T15:00:00Z", 1, 0)] });
    const data = await loadCompetitionFromGoalApi({ config: COMPETITIONS[key], now, fetch: mock.fetch });
    assert.equal(data.standings.length, key === "ligaF" ? 16 : 18);
    assert.equal(data.competition.gender, "women");
    assert.equal(data.recentResults[0].competition, COMPETITIONS[key].name);
    assert.ok(mock.seen.every((url) => !url.includes("/soccer/esp.1/") && !url.includes("/soccer/uefa.champions/")));
  }
});

test("uses verified ESPN women results only when GOAL has no completed fixtures", async () => {
  const mock = mockApi(COMPETITIONS.ligaF, { page1: [fixture(2, "SCHEDULED", "2026-12-20T19:00:00Z", null, null)] });
  const seen = [];
  const fetch = async (url, options) => {
    seen.push(url);
    if (url.includes("/scoreboard")) return {
      ok: true, json: async () => ({ events: [{
        id: "espn-final-1", date: "2026-12-05T18:00:00Z",
        status: { type: { completed: true, name: "STATUS_FINAL" } },
        competitions: [{ competitors: [
          { homeAway: "home", team: { displayName: "Real Madrid W", logo: "https://espncdn.com/real-w.png" }, score: 2 },
          { homeAway: "away", team: { displayName: "Barcelona W", logo: "https://espncdn.com/barca-w.png" }, score: 1 }
        ] }]
      }] })
    };
    return mock.fetch(url, options);
  };
  const data = await loadCompetitionFromGoalApi({ config: COMPETITIONS.ligaF, now, fetch });
  assert.equal(data.recentResults.length, 1);
  assert.equal(data.recentResults[0].homeScore, 2);
  assert.equal(data.recentResults[0].awayScore, 1);
  assert.equal(data.recentResults[0].sourceUrl, "https://www.espn.com/soccer/");
  assert.match(data.source.name, /ESPN/);
  assert.ok(seen.some((url) => url.includes("/soccer/esp.w.1/scoreboard")));
  assert.ok(seen.every((url) => !url.includes("/soccer/esp.1/") && !url.includes("/soccer/uefa.champions/")));
  assert.equal(data.standings.length, 16);
});

test("uses ESPN women team logos by normalized name but never replaces GOAL standings", async () => {
  const mock = mockApi(COMPETITIONS.womenChampions);
  const fetch = async (url, options) => {
    if (url.includes("/soccer/uefa.wchampions/teams")) return {
      ok: true, json: async () => ({ sports: [{ leagues: [{ teams: [
        { team: { id: "e-1", displayName: "Club 1 W", logos: [{ href: "https://a.espncdn.com/club1.png" }] } },
        { team: { id: "e-2", displayName: "Club 2 W", logos: [{ href: "https://a.espncdn.com/club2.png" }] } }
      ] }] }] })
    };
    return mock.fetch(url, options);
  };
  const data = await loadCompetitionFromGoalApi({ config: COMPETITIONS.womenChampions, now, fetch });
  assert.equal(data.standings[0].crest, "https://a.espncdn.com/club1.png");
  assert.equal(data.standings[1].crest, "https://a.espncdn.com/club2.png");
  assert.equal(data.standings.length, 18);
  assert.equal(data.source.name, "GOAL API");
});

test("a GOAL result replaces the same previously scheduled fixture", async () => {
  const scheduled = fixture(991, "SCHEDULED", "2026-12-08T19:00:00Z", null, null);
  const finished = fixture(991, "FINISHED", "2026-12-08T19:00:00Z", 4, 0);
  const mock = mockApi(COMPETITIONS.ligaF, { page1: [scheduled], results: [finished] });
  const data = await loadCompetitionFromGoalApi({ config: COMPETITIONS.ligaF, now, fetch: mock.fetch });
  assert.equal(data.recentResults.length, 1);
  assert.equal(data.upcomingMatches.length, 0);
  assert.equal(data.recentResults[0].homeScore, 4);
});

test("matches with missing final scores cannot be shown as verified results", async () => {
  const mock = mockApi(COMPETITIONS.ligaF, {
    page1: [fixture(10, "SCHEDULED", "2026-12-20T19:00:00Z", null, null)],
    results: [fixture(11, "FT", "2026-12-02T19:00:00Z", null, null)]
  });
  const data = await loadCompetitionFromGoalApi({ config: COMPETITIONS.ligaF, now, fetch: mock.fetch });
  assert.equal(data.recentResults.length, 0);
  assert.equal(data.upcomingMatches.length, 1);
});
