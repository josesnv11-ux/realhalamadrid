"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  COMPETITIONS,
  buildCompetitionPayload,
  buildPayload,
  canonicalPosition,
  collectAthleteNodes,
  currentSeasonStart,
  espnDateWindows,
  isCompletedMatch,
  isRealMadrid,
  loadCompetitionFromEspn,
  main,
  mapEspnAthlete,
  mapEspnEvent,
  mapFootballDataStanding,
  mergeOfficialPlayers,
  mergePlayers,
  parseOfficialSquad,
  snapshotPlayers,
  splitMatches
} = require("../scripts/update-sports-data");

test("calcula la temporada europea sin fijar un año en el código", () => {
  assert.equal(currentSeasonStart(new Date("2026-08-01T00:00:00Z")), 2026);
  assert.equal(currentSeasonStart(new Date("2027-03-01T00:00:00Z")), 2026);
});

test("divide el calendario de ESPN en ventanas cortas para evitar respuestas 400", () => {
  const windows = espnDateWindows(new Date("2026-12-07T12:00:00Z"));
  assert.ok(windows.length >= 4);
  for (const [from, to] of windows) {
    const start = new Date(`${from.slice(0, 4)}-${from.slice(4, 6)}-${from.slice(6, 8)}T00:00:00Z`);
    const end = new Date(`${to.slice(0, 4)}-${to.slice(4, 6)}-${to.slice(6, 8)}T00:00:00Z`);
    assert.ok((end - start) / 86_400_000 <= 27);
  }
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
  }, "LaLiga");
  assert.equal(match.homeTeam, "Real Madrid");
  assert.equal(match.completed, false);
  assert.equal(isRealMadrid(match.homeTeam), true);
  assert.equal(match.competition, "LaLiga");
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
    { id: "past-pending", utcDate: "2026-12-02T20:00:00Z", completed: false, status: "SCHEDULED", homeTeam: "Equipo 5", awayTeam: "Equipo 6", homeScore: null, awayScore: null },
    { id: "future", utcDate: "2026-12-12T20:00:00Z", completed: false, homeTeam: "Equipo 4", awayTeam: "Real Madrid", homeScore: null, awayScore: null }
  ];
  const now = new Date("2026-12-06T10:00:00Z");
  const split = splitMatches(matches, now);
  assert.equal(split.recentResults.length, 1);
  assert.equal(split.upcomingMatches.length, 1);
  assert.equal(split.recentResults.some((match) => match.id === "past-pending"), false);
  const payload = buildPayload({ standings, matches, source: "Prueba", sourceUrl: "https://example.test", now, seasonStart: 2026 });
  assert.equal(payload.realMadrid.position, 2);
  assert.equal(payload.realMadrid.nextMatch.id, "future");
  assert.equal(payload.competition.season, "2026-2027");
});

test("solo considera finalizado un partido con estado final o marcador definitivo", () => {
  const now = new Date("2026-12-06T10:00:00Z");
  assert.equal(isCompletedMatch({ utcDate: "2026-12-05T20:00:00Z", completed: false, status: "SCHEDULED", homeScore: null, awayScore: null }, now), false);
  assert.equal(isCompletedMatch({ utcDate: "2026-12-05T20:00:00Z", completed: false, status: "FINISHED", homeScore: 1, awayScore: 0 }, now), true);
  assert.equal(isCompletedMatch({ utcDate: "2026-12-05T20:00:00Z", completed: false, status: "", homeScore: 0, awayScore: 0 }, now), true);
});

test("construye de forma genérica las cuatro competiciones sin mezclar sus nombres", () => {
  const rows = Array.from({ length: 18 }, (_, index) => ({ position: index + 1, team: index === 4 ? "Real Madrid" : `Club ${index + 1}`, played: 6, won: 3, drawn: 2, lost: 1, goalDifference: 5, points: 11 }));
  const result = buildCompetitionPayload({ config: COMPETITIONS.womenChampions, standings: rows, matches: [], source: "UEFA", sourceUrl: "https://uefa.com", now: new Date("2026-12-07T12:00:00Z") });
  assert.equal(result.competition.name, "Champions femenina");
  assert.equal(result.competition.gender, "women");
  assert.equal(result.realMadrid.position, 5);
  assert.equal(result.availability, "available");
});

test("consulta ESPN por ventanas y construye Liga F sin un rango largo", async () => {
  const urls = [];
  const entries = Array.from({ length: 16 }, (_, index) => ({
    team: { id: String(index + 1), displayName: index === 2 ? "Real Madrid" : `Equipo ${index + 1}` },
    stats: [
      { name: "rank", value: index + 1 }, { name: "gamesPlayed", value: 10 },
      { name: "wins", value: 6 }, { name: "ties", value: 2 }, { name: "losses", value: 2 },
      { name: "points", value: 20 }
    ]
  }));
  const event = {
    id: "women-match-1", date: "2026-12-12T18:00:00Z",
    status: { type: { completed: false, name: "STATUS_SCHEDULED" } },
    competitions: [{ competitors: [
      { homeAway: "home", team: { displayName: "Real Madrid" } },
      { homeAway: "away", team: { displayName: "Equipo 4" } }
    ] }]
  };
  const customFetch = async (url) => {
    urls.push(String(url));
    const body = String(url).includes("/standings") ? { children: [{ entries }] } : { events: [event] };
    return { ok: true, status: 200, statusText: "OK", json: async () => body };
  };
  const payload = await loadCompetitionFromEspn({ config: COMPETITIONS.ligaF, now: new Date("2026-12-07T12:00:00Z"), fetch: customFetch });
  const scoreboardUrls = urls.filter((url) => url.includes("/scoreboard?dates="));
  assert.ok(scoreboardUrls.length >= 4);
  assert.equal(urls.some((url) => /dates=\d{8}-\d{8}/.test(url)), true);
  assert.equal(payload.standings.length, 16);
  assert.equal(payload.upcomingMatches[0].id, "women-match-1");
});

test("extrae jugadoras de una respuesta agrupada y conserva dorsal, posición y foto", () => {
  const response = {
    groups: [{ athletes: [{
      id: "p1", fullName: "Jugadora Verificada", jersey: "10", age: 24,
      position: { displayName: "Centrocampista" },
      citizenship: { displayName: "España" },
      headshot: { href: "https://a.espncdn.com/i/headshots/soccer/players/full/p1.png" }
    }] }]
  };
  const nodes = collectAthleteNodes(response);
  assert.equal(nodes.length, 1);
  const player = mapEspnAthlete(nodes[0]);
  assert.equal(player.name, "Jugadora Verificada");
  assert.equal(player.shirtNumber, "10");
  assert.equal(player.position, "Centrocampista");
  assert.equal(player.photo, "https://a.espncdn.com/i/headshots/soccer/players/full/p1.png");
});

test("normaliza posiciones sin inventar foto ESPN cuando falta headshot", () => {
  const player = mapEspnAthlete({ id: "123", fullName: "Nombre Verificado", jersey: "4", position: { displayName: "Defence" } });
  assert.equal(player.position, "Defensa");
  assert.equal(player.photo, ""); // No inventar URLs de fotos sin headshot verificado.
  assert.equal(canonicalPosition("Forward"), "Delantero/a");
});

test("extrae únicamente futbolistas de la plantilla oficial y excluye el cuerpo técnico", () => {
  const html = `<main>Porteras 1 Frohms Portera 13 Laia Portera Defensas 2 Noe Defensa 3 Levels Defensa 4 S. Cristóbal Defensa 14 M. Méndez Defensa 19 Eva Navarro Defensa 21 Holmgaard Defensa 22 Andersson Defensa 23 Lakrar Defensa Centrocampistas 6 Toletti Centrocampista 8 Däbritz Centrocampista 15 Irune Centrocampista 16 Angeldahl Centrocampista 17 Andreia J. J. Centrocampista 20 Elisa Centrocampista 24 Caruso Centrocampista Delanteras 5 Pau C. Delantera 7 Keukelaar Delantera 9 Bruun Delantera 10 Athenea Delantera 11 Beerensteyn Delantera 12 Schröder Delantera 18 Linda C. Delantera Cuerpo técnico Pau Quesada Entrenador</main>`;
  const players = parseOfficialSquad(html, "women");
  assert.equal(players.length, 24);
  assert.equal(players.some((player) => player.name === "Pau Quesada"), false);
  assert.equal(players.find((player) => player.name === "Frohms").shirtNumber, "1");
});

test("la instantánea oficial filtra nombres ajenos y completa fotos por nombre o dorsal", () => {
  const official = snapshotPlayers("men");
  const merged = mergeOfficialPlayers(official, [
    { name: "Thibaut Courtois", shirtNumber: "1", position: "Goalkeeper", photo: "https://www.realmadrid.com/courtois.png", nationality: "Bélgica" },
    { name: "Jugador ajeno", shirtNumber: "99", position: "Defensa", photo: "https://example.test/ajeno.png" }
  ]);
  assert.equal(merged.length, official.length);
  assert.equal(merged.some((player) => player.name === "Jugador ajeno"), false);
  assert.equal(merged.find((player) => player.name === "Courtois").photo, "https://www.realmadrid.com/courtois.png");
});

test("fusiona fuentes de plantilla sin duplicar personas y completa la fotografía", () => {
  const players = mergePlayers(
    [{ id: "86", name: "Jugador Verificado", shirtNumber: "8", position: "Midfielder", nationality: "España", photo: "" }],
    [{ id: "86", name: "Jugador Verificado", shirtNumber: "", position: "Midfielder", nationality: "", photo: "https://example.test/player.png" }]
  );
  assert.equal(players.length, 1);
  assert.equal(players[0].shirtNumber, "8");
  assert.equal(players[0].photo, "https://example.test/player.png");
});

test("genera de una sola vez el esquema completo usando fuentes JSON fiables configuradas", async () => {
  const previous = Object.fromEntries(Object.keys(process.env).filter((key) => /^(LALIGA_DATA_URL|CHAMPIONS_DATA_URL|LIGA_F_DATA_URL|WOMEN_CHAMPIONS_DATA_URL|MEN_SQUAD_URL|WOMEN_SQUAD_URL)$/.test(key)).map((key) => [key, process.env[key]]));
  process.env.LALIGA_DATA_URL = "https://laliga.com/data.json";
  process.env.CHAMPIONS_DATA_URL = "https://uefa.com/champions.json";
  process.env.LIGA_F_DATA_URL = "https://laliga.com/liga-f.json";
  process.env.WOMEN_CHAMPIONS_DATA_URL = "https://uefa.com/women.json";
  process.env.MEN_SQUAD_URL = "https://realmadrid.com/men.json";
  process.env.WOMEN_SQUAD_URL = "https://realmadrid.com/women.json";
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "real-hala-sports-"));
  const output = path.join(temp, "sports.json");
  const mirror = path.join(temp, "public-sports.json");
  const rows = Array.from({ length: 20 }, (_, index) => ({ position: index + 1, team: index === 2 ? "Real Madrid" : `Equipo ${index + 1}`, played: 10, won: 6, drawn: 2, lost: 2, goalDifference: 8, points: 20 }));
  const players = Array.from({ length: 20 }, (_, index) => ({ id: `p${index}`, name: `Persona ${index + 1}`, shirtNumber: index + 1, position: index === 0 ? "Portero" : "Defensa", photo: `https://realmadrid.com/p${index}.jpg` }));
  const customFetch = async (url) => ({
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => String(url).includes("realmadrid.com")
      ? { source: { name: "Real Madrid", url: "https://realmadrid.com" }, players }
      : { source: { name: "Fuente oficial", url: String(url).includes("uefa.com") ? "https://uefa.com" : "https://laliga.com" }, standings: rows, matches: [] }
  });
  try {
    const result = await main({ outputFile: output, publicOutputFile: mirror, now: new Date("2026-12-07T12:00:00Z"), fetch: customFetch });
    assert.deepEqual(Object.keys(result.competitions), ["laliga", "champions", "ligaF", "womenChampions"]);
    assert.equal(result.squads.men.players.length, 20);
    assert.equal(result.squads.women.players.length, 20);
    assert.equal(result.refresh.freshParts, 6);
    assert.equal(JSON.parse(fs.readFileSync(mirror, "utf8")).schemaVersion, 2);
  } finally {
    for (const key of ["LALIGA_DATA_URL", "CHAMPIONS_DATA_URL", "LIGA_F_DATA_URL", "WOMEN_CHAMPIONS_DATA_URL", "MEN_SQUAD_URL", "WOMEN_SQUAD_URL"]) {
      if (Object.hasOwn(previous, key)) process.env[key] = previous[key]; else delete process.env[key];
    }
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
