"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildPayload,
  currentSeasonStart,
  isRealMadrid,
  mapEspnEvent,
  mapFootballDataStanding,
  splitMatches
} = require("../scripts/update-sports-data");

test("calcula la temporada europea sin fijar un año en el código", () => {
  assert.equal(currentSeasonStart(new Date("2026-08-01T00:00:00Z")), 2026);
  assert.equal(currentSeasonStart(new Date("2027-03-01T00:00:00Z")), 2026);
});

test("normaliza una fila de football-data.org", () => {
  const row = mapFootballDataStanding({
    position: 2,
    team: { id: 86, name: "Real Madrid CF", shortName: "Real Madrid", crest: "https://example.test/rm.png" },
    playedGames: 15, won: 10, draw: 3, lost: 2, goalsFor: 34, goalsAgainst: 16, goalDifference: 18, points: 33, form: "W,W,D"
  });
  assert.equal(row.team, "Real Madrid CF");
  assert.equal(row.points, 33);
  assert.equal(row.goalDifference, 18);
});

test("normaliza un evento de ESPN y detecta al Real Madrid", () => {
  const match = mapEspnEvent({
    id: "match-1",
    date: "2026-12-12T20:00:00Z",
    status: { type: { completed: false, name: "STATUS_SCHEDULED" } },
    competitions: [{ competitors: [
      { homeAway: "home", team: { displayName: "Real Madrid", logo: "https://example.test/rm.png" } },
      { homeAway: "away", team: { displayName: "Sevilla", logo: "https://example.test/sev.png" } }
    ], venue: { fullName: "Santiago Bernabéu" } }]
  });
  assert.equal(match.homeTeam, "Real Madrid");
  assert.equal(match.completed, false);
  assert.equal(isRealMadrid(match.homeTeam), true);
});

test("separa resultados y próximos partidos y crea el resumen del Real Madrid", () => {
  const standings = Array.from({ length: 20 }, (_, index) => ({
    position: index + 1,
    team: index === 1 ? "Real Madrid" : `Equipo ${index + 1}`,
    played: 15,
    won: 10,
    drawn: 3,
    lost: 2,
    goalDifference: 18,
    points: 33
  }));
  const matches = [
    { id: "past", utcDate: "2026-12-01T20:00:00Z", completed: true, homeTeam: "Real Madrid", awayTeam: "Equipo 3", homeScore: 2, awayScore: 1 },
    { id: "future", utcDate: "2026-12-12T20:00:00Z", completed: false, homeTeam: "Equipo 4", awayTeam: "Real Madrid", homeScore: null, awayScore: null }
  ];
  const now = new Date("2026-12-06T10:00:00Z");
  const split = splitMatches(matches, now);
  assert.equal(split.recentResults.length, 1);
  assert.equal(split.upcomingMatches.length, 1);
  const payload = buildPayload({ standings, matches, source: "Prueba", sourceUrl: "https://example.test", now, seasonStart: 2026 });
  assert.equal(payload.realMadrid.position, 2);
  assert.equal(payload.realMadrid.nextMatch.id, "future");
  assert.equal(payload.competition.season, "2026-2027");
});
