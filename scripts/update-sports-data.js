
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const outputFile = process.env.SPORTS_FILE || path.join(root, "data", "sports.json");
const publicOutputFile = process.env.PUBLIC_SPORTS_FILE || path.join(root, "public", "data", "sports.json");
const FOOTBALL_DATA_BASE = "https://api.football-data.org/v4";
const ESPN_BASE = "https://site.api.espn.com/apis";
const REQUEST_TIMEOUT_MS = 20_000;
const REAL_MADRID_ESPN_ID = "86";
const OFFICIAL_SQUAD_URLS = {
  men: "https://www.realmadrid.com/es-ES/futbol/primer-equipo-masculino/plantilla",
  women: "https://www.realmadrid.com/es-ES/futbol/primer-equipo-femenino/plantilla"
};
// Respaldo verificado contra las páginas oficiales el 7 de diciembre de 2026.
// Solo se usa si la web oficial no responde; la siguiente ejecución vuelve a
// intentar la lectura en vivo para que este bloque no sustituya la automatización.
const OFFICIAL_SQUAD_SNAPSHOTS = {
  men: [
    [1, "Courtois", "Portero"], [13, "Lunin", "Portero"],
    [2, "Asencio", "Defensa"], [3, "E. Militão", "Defensa"], [4, "Huijsen", "Defensa"],
    [12, "Trent", "Defensa"], [16, "Konaté", "Defensa"], [17, "Cucurella", "Defensa"],
    [18, "Á. Carreras", "Defensa"], [22, "Rüdiger", "Defensa"], [23, "F. Mendy", "Defensa"],
    [24, "Dumfries", "Defensa"], [5, "Bellingham", "Centrocampista"],
    [6, "Camavinga", "Centrocampista"], [8, "Valverde", "Centrocampista"],
    [14, "Tchouameni", "Centrocampista"], [15, "Arda Güler", "Centrocampista"],
    [20, "Bernardo", "Centrocampista"], [27, "Thiago", "Centrocampista"],
    [7, "Vini Jr.", "Delantero"], [9, "Endrick", "Delantero"], [10, "Mbappé", "Delantero"],
    [11, "Rodrygo", "Delantero"], [19, "C. Espí", "Delantero"], [21, "Brahim", "Delantero"],
    [25, "Yan Diomande", "Delantero"]
  ],
  women: [
    [1, "Frohms", "Portera"], [13, "Laia", "Portera"],
    [2, "Noe", "Defensa"], [3, "Levels", "Defensa"], [4, "S. Cristóbal", "Defensa"],
    [14, "M. Méndez", "Defensa"], [19, "Eva Navarro", "Defensa"], [21, "Holmgaard", "Defensa"],
    [22, "Andersson", "Defensa"], [23, "Lakrar", "Defensa"], [6, "Toletti", "Centrocampista"],
    [8, "Däbritz", "Centrocampista"], [15, "Irune", "Centrocampista"],
    [16, "Angeldahl", "Centrocampista"], [17, "Andreia J. J.", "Centrocampista"],
    [20, "Elisa", "Centrocampista"], [24, "Caruso", "Centrocampista"],
    [5, "Pau C.", "Delantera"], [7, "Keukelaar", "Delantera"], [9, "Bruun", "Delantera"],
    [10, "Athenea", "Delantera"], [11, "Beerensteyn", "Delantera"],
    [12, "Schröder", "Delantera"], [18, "Linda C.", "Delantera"]
  ]
};
const COMPETITIONS = {
  laliga: { key: "laliga", code: "PD", name: "LaLiga", country: "España", espnLeague: "esp.1", minTeams: 10, gender: "men" },
  champions: { key: "champions", code: "CL", name: "Champions League", country: "Europa", espnLeague: "uefa.champions", minTeams: 8, gender: "men" },
  ligaF: { key: "ligaF", code: "", name: "Liga F", country: "España", espnLeague: "esp.w.1", minTeams: 8, gender: "women" },
  womenChampions: { key: "womenChampions", code: "", name: "Champions femenina", country: "Europa", espnLeague: "uefa.wchampions", minTeams: 4, gender: "women" }
};
const CUSTOM_URL_ENV = {
  laliga: "LALIGA_DATA_URL",
  champions: "CHAMPIONS_DATA_URL",
  ligaF: "LIGA_F_DATA_URL",
  womenChampions: "WOMEN_CHAMPIONS_DATA_URL"
};
const DEFAULT_TRUSTED_SPORTS_DOMAINS = [
  "football-data.org", "espn.com", "uefa.com", "laliga.com", "rfef.es", "realmadrid.com"
];
function clean(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}
function normalize(value) {
  return clean(value).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}
function isRealMadrid(value) {
  const name = normalize(value);
  return name === "real madrid" || name === "real madrid cf" || name.includes("real madrid");
}
function currentSeasonStart(now = new Date()) {
  const year = now.getUTCFullYear();
  return now.getUTCMonth() >= 6 ? year : year - 1;
}
function seasonLabel(start) {
  return `${start}-${start + 1}`;
}
function isoDate(date) {
  return date.toISOString().slice(0, 10);
}
function addDays(date, days) {
  return new Date(date.getTime() + days * 86_400_000);
}
function compactDate(date) {
  return isoDate(date).replaceAll("-", "");
}
function readExisting(file = outputFile) {
  if (!fs.existsSync(file)) return null;
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}
function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(temp, file);
}
async function fetchJson(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || REQUEST_TIMEOUT_MS);
  try {
    const response = await (options.fetch || fetch)(url, {
      headers: {
        accept: "application/json",
        "user-agent": "RealHalaMadrid/2.0 (+verified-sports-data)",
        ...(options.headers || {})
      },
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`${response.status} ${response.statusText} al consultar ${url}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}
async function fetchText(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || REQUEST_TIMEOUT_MS);
  try {
    const response = await (options.fetch || fetch)(url, {
      headers: {
        accept: "text/html,application/xhtml+xml",
        "user-agent": "Mozilla/5.0 (compatible; RealHalaMadrid/2.1; +verified-sports-data)",
        ...(options.headers || {})
      },
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`${response.status} ${response.statusText} al consultar ${url}`);
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
}
function toNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}
function mapFootballDataStanding(row) {
  return {
    position: toNumber(row.position),
    teamId: clean(row.team?.id),
    team: clean(row.team?.name || row.team?.shortName),
    shortName: clean(row.team?.shortName || row.team?.tla || row.team?.name),
    crest: clean(row.team?.crest),
    played: toNumber(row.playedGames),
    won: toNumber(row.won),
    drawn: toNumber(row.draw),
    lost: toNumber(row.lost),
    goalsFor: toNumber(row.goalsFor),
    goalsAgainst: toNumber(row.goalsAgainst),
    goalDifference: toNumber(row.goalDifference),
    points: toNumber(row.points),
    form: clean(row.form)
  };
}
function mapFootballDataMatch(match, fallbackCompetition = "") {
  const completed = match.status === "FINISHED";
  return {
    id: clean(match.id),
    utcDate: match.utcDate || null,
    competition: clean(match.competition?.name || fallbackCompetition),
    matchday: match.matchday ?? null,
    stage: clean(match.stage),
    venue: clean(match.venue),
    status: clean(match.status),
    completed,
    homeTeam: clean(match.homeTeam?.name || match.homeTeam?.shortName),
    awayTeam: clean(match.awayTeam?.name || match.awayTeam?.shortName),
    homeCrest: clean(match.homeTeam?.crest),
    awayCrest: clean(match.awayTeam?.crest),
    homeScore: completed ? match.score?.fullTime?.home ?? null : null,
    awayScore: completed ? match.score?.fullTime?.away ?? null : null,
    sourceUrl: "https://www.football-data.org/"
  };
}
function findStat(entry, names, fallback = 0) {
  const wanted = new Set(names.map(normalize));
  const stat = (entry.stats || []).find((item) => wanted.has(normalize(item.name || item.abbreviation || item.displayName)));
  return stat ? toNumber(stat.value ?? stat.displayValue, fallback) : fallback;
}
function flattenStandingEntries(node, result = []) {
  if (!node || typeof node !== "object") return result;
  if (Array.isArray(node.entries)) result.push(...node.entries);
  for (const child of node.children || []) flattenStandingEntries(child, result);
  return result;
}
function mapEspnStanding(entry, index) {
  const team = entry.team || {};
  const crest = team.logos?.[0]?.href || team.logo || "";
  const position = findStat(entry, ["rank", "position"], index + 1);
  const goalsFor = findStat(entry, ["pointsFor", "goalsFor", "GF"]);
  const goalsAgainst = findStat(entry, ["pointsAgainst", "goalsAgainst", "GA"]);
  return {
    position,
    teamId: clean(team.id),
    team: clean(team.displayName || team.name || team.shortDisplayName),
    shortName: clean(team.shortDisplayName || team.abbreviation || team.name),
    crest: clean(crest),
    played: findStat(entry, ["gamesPlayed", "played", "GP"]),
    won: findStat(entry, ["wins", "W"]),
    drawn: findStat(entry, ["ties", "draws", "D"]),
    lost: findStat(entry, ["losses", "L"]),
    goalsFor,
    goalsAgainst,
    goalDifference: findStat(entry, ["pointDifferential", "goalDifference", "GD"], goalsFor - goalsAgainst),
    points: findStat(entry, ["points", "PTS"]),
    form: clean((entry.stats || []).find((item) => normalize(item.name).includes("form"))?.displayValue)
  };
}
function mapEspnEvent(event, fallbackCompetition = "") {
  const competition = event.competitions?.[0] || {};
  const competitors = competition.competitors || [];
  const home = competitors.find((item) => item.homeAway === "home") || competitors[0] || {};
  const away = competitors.find((item) => item.homeAway === "away") || competitors[1] || {};
  const completed = Boolean(event.status?.type?.completed);
  const scoreValue = (side) => {
    if (!completed) return null;
    const raw = side.score?.value ?? side.score?.displayValue ?? side.score;
    const numeric = Number(raw);
    return Number.isFinite(numeric) ? numeric : null;
  };
  return {
    id: clean(event.id),
    utcDate: event.date || null,
    competition: clean(event.league?.name || competition.type?.text || fallbackCompetition),
    matchday: event.season?.type ?? null,
    stage: clean(competition.type?.text || event.seasonType?.name),
    venue: clean(competition.venue?.fullName || competition.venue?.address?.city),
    status: clean(event.status?.type?.name || event.status?.type?.description),
    completed,
    homeTeam: clean(home.team?.displayName || home.team?.name),
    awayTeam: clean(away.team?.displayName || away.team?.name),
    homeCrest: clean(home.team?.logo || home.team?.logos?.[0]?.href),
    awayCrest: clean(away.team?.logo || away.team?.logos?.[0]?.href),
    homeScore: scoreValue(home),
    awayScore: scoreValue(away),
    sourceUrl: clean(event.links?.[0]?.href || "https://www.espn.com/soccer/")
  };
}
function uniqueMatches(matches) {
  const seen = new Set();
  return matches.filter((match) => {
    const key = match.id || [match.utcDate, match.homeTeam, match.awayTeam].join("|");
    if (!match.utcDate || !match.homeTeam || !match.awayTeam || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
function hasFinalScore(match) {
  return [match?.homeScore, match?.awayScore].every((value) => (
    value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value))
  ));
}
function isCompletedMatch(match, now = new Date()) {
  if (match?.completed === true) return true;
  const status = normalize(match?.status).replace(/[\s-]+/g, "_");
  const finalStatus = /^(finished|full_time|final|completed|awarded|after_extra_time|after_penalties|status_final|status_full_time)$/.test(status);
  if (finalStatus) return true;
  const start = Date.parse(match?.utcDate);
  return hasFinalScore(match) && Number.isFinite(start) && start <= now.getTime();
}
function splitMatches(matches, now = new Date()) {
  const nowMs = now.getTime();
  const sorted = uniqueMatches(matches).sort((a, b) => Date.parse(a.utcDate) - Date.parse(b.utcDate));
  const recentResults = sorted.filter((match) => isCompletedMatch(match, now)).slice(-30).reverse();
  const upcomingMatches = sorted.filter((match) => !isCompletedMatch(match, now) && Date.parse(match.utcDate) >= nowMs - 3_600_000).slice(0, 30);
  return { recentResults, upcomingMatches };
}
function realMadridSummary(standings, recentResults, upcomingMatches) {
  const standing = standings.find((row) => isRealMadrid(row.team)) || null;
  const relevant = (match) => isRealMadrid(match.homeTeam) || isRealMadrid(match.awayTeam);
  return {
    ...(standing || {}),
    recentResults: recentResults.filter(relevant).slice(0, 8),
    nextMatch: upcomingMatches.find(relevant) || null
  };
}
function buildCompetitionPayload({ config, standings, matches, source, sourceUrl, now = new Date(), seasonStart = currentSeasonStart(now) }) {
  const orderedStandings = standings.filter((row) => row.team).sort((a, b) => a.position - b.position);
  const { recentResults, upcomingMatches } = splitMatches(matches, now);
  return {
    competition: { code: config.code, name: config.name, country: config.country, season: seasonLabel(seasonStart), gender: config.gender },
    updatedAt: now.toISOString(),
    source: { name: source, url: sourceUrl, retrievedAt: now.toISOString() },
    standings: orderedStandings,
    recentResults,
    upcomingMatches,
    realMadrid: realMadridSummary(orderedStandings, recentResults, upcomingMatches),
    availability: "available",
    refresh: { status: "fresh", attemptedAt: now.toISOString(), errors: [] }
  };
}
function buildPayload({ standings, matches, source, sourceUrl, now = new Date(), seasonStart = currentSeasonStart(now) }) {
  return buildCompetitionPayload({ config: COMPETITIONS.laliga, standings, matches, source, sourceUrl, now, seasonStart });
}
function hostAllowed(value) {
  let host;
  try { host = new URL(value).hostname.toLowerCase().replace(/^www\./, ""); } catch { return false; }
  const configured = clean(process.env.SPORTS_TRUSTED_DOMAINS).split(/[\s,;]+/).filter(Boolean);
  return [...DEFAULT_TRUSTED_SPORTS_DOMAINS, ...configured].some((domain) => host === domain || host.endsWith(`.${domain}`));
}
function validateCustomStanding(row, index) {
  return {
    position: toNumber(row.position, index + 1), teamId: clean(row.teamId), team: clean(row.team || row.name),
    shortName: clean(row.shortName || row.team || row.name), crest: clean(row.crest || row.logo),
    played: toNumber(row.played), won: toNumber(row.won), drawn: toNumber(row.drawn), lost: toNumber(row.lost),
    goalsFor: toNumber(row.goalsFor), goalsAgainst: toNumber(row.goalsAgainst), goalDifference: toNumber(row.goalDifference), points: toNumber(row.points), form: clean(row.form)
  };
}
function validateCustomMatch(match, competitionName) {
  return {
    id: clean(match.id), utcDate: match.utcDate || match.date || null, competition: clean(match.competition || competitionName),
    matchday: match.matchday ?? null, stage: clean(match.stage), venue: clean(match.venue), status: clean(match.status),
    completed: Boolean(match.completed), homeTeam: clean(match.homeTeam), awayTeam: clean(match.awayTeam),
    homeCrest: clean(match.homeCrest), awayCrest: clean(match.awayCrest),
    homeScore: match.homeScore ?? null, awayScore: match.awayScore ?? null, sourceUrl: clean(match.sourceUrl)
  };
}
async function loadCustomCompetition({ config, url, now = new Date(), fetch: customFetch }) {
  if (!url || !hostAllowed(url)) throw new Error("URL personalizada ausente o dominio no autorizado");
  const body = await fetchJson(url, { fetch: customFetch });
  const standings = (body.standings || []).map(validateCustomStanding);
  const matches = [...(body.recentResults || []), ...(body.upcomingMatches || []), ...(body.matches || [])].map((item) => validateCustomMatch(item, config.name));
  if (standings.length < config.minTeams) throw new Error(`la fuente no devolvió una clasificación completa de ${config.name}`);
  const sourceName = clean(body.source?.name || new URL(url).hostname);
  const sourceUrl = clean(body.source?.url || url);
  return buildCompetitionPayload({ config, standings, matches, source: sourceName, sourceUrl, now });
}
async function loadCompetitionFromFootballData({ config, token, now = new Date(), fetch: customFetch }) {
  if (!config.code) throw new Error(`football-data.org no está configurado para ${config.name}`);
  if (!token) throw new Error("FOOTBALL_DATA_TOKEN no configurado");
  const headers = { "X-Auth-Token": token };
  const from = isoDate(addDays(now, -45));
  const to = isoDate(addDays(now, 75));
  const [standingBody, matchBody] = await Promise.all([
    fetchJson(`${FOOTBALL_DATA_BASE}/competitions/${config.code}/standings`, { headers, fetch: customFetch }),
    fetchJson(`${FOOTBALL_DATA_BASE}/competitions/${config.code}/matches?dateFrom=${from}&dateTo=${to}`, { headers, fetch: customFetch })
  ]);
  const total = (standingBody.standings || []).find((item) => item.type === "TOTAL") || standingBody.standings?.[0];
  const standings = (total?.table || []).map(mapFootballDataStanding);
  const matches = (matchBody.matches || []).map((match) => mapFootballDataMatch(match, config.name));
  if (standings.length < config.minTeams) throw new Error(`football-data.org no devolvió una clasificación completa de ${config.name}`);
  return buildCompetitionPayload({ config, standings, matches, source: "football-data.org", sourceUrl: "https://www.football-data.org/", now });
}
// Fuente alternativa exclusivamente para las competiciones femeninas.
// Las competiciones masculinas conservan sus rutas football-data.org/ESPN.
const API_FOOTBALL_BASE = "https://v3.football.api-sports.io";
const API_FOOTBALL_SEARCHES = {
  ligaF: "Primera Division",
  womenChampions: "Champions League"
};
function apiFootballRows(body) {
  if (!body || !Array.isArray(body.response) ||
      (Array.isArray(body.errors) && body.errors.length) ||
      (body.errors && !Array.isArray(body.errors) && Object.keys(body.errors).length)) {
    throw new Error(`API-Football: respuesta no válida o error del proveedor: ${JSON.stringify(body?.errors || {})}`);
  }
  return body.response;
}
function isWomenLeague(league, config) {
  const title = normalize(league.league?.name);
  const country = normalize(league.country?.name);
  if (config.key === "ligaF") {
    return country === "spain" && /primera|liga f|division/.test(title) &&
      (/women|femenin|femeni|female/.test(title) || title === "liga f");
  }
  return /champions/.test(title) && /women|femenin|femeni|female/.test(title) &&
    /world|europe|uefa/.test(country + " " + title);
}
function apiFootballLeagueId(config) {
  const raw = process.env[config.key === "ligaF" ? "LIGA_F_API_FOOTBALL_LEAGUE_ID" : "WOMEN_CHAMPIONS_API_FOOTBALL_LEAGUE_ID"];
  if (!raw) return null;
  if (!/^\d+$/.test(raw)) throw new Error(`ID de competición no válido para ${config.name}`);
  return raw;
}
async function resolveApiFootballLeague({ config, season, headers, fetch: customFetch }) {
  const fixedId = apiFootballLeagueId(config);
  const query = fixedId ? `id=${fixedId}` : `search=${encodeURIComponent(API_FOOTBALL_SEARCHES[config.key])}`;
  const candidates = apiFootballRows(await fetchJson(`${API_FOOTBALL_BASE}/leagues?${query}`, { headers, fetch: customFetch }));
  const match = candidates.find((candidate) =>
    isWomenLeague(candidate, config) && candidate.seasons?.some((item) => item.year === season));
  if (!match) throw new Error(`no se ha identificado la temporada ${season} de ${config.name} en API-Football`);
  return String(match.league.id);
}
function mapApiFootballStanding(row) {
  return {
    position: toNumber(row.rank), teamId: clean(row.team?.id), team: clean(row.team?.name),
    shortName: clean(row.team?.name), crest: clean(row.team?.logo),
    played: toNumber(row.all?.played), won: toNumber(row.all?.win),
    drawn: toNumber(row.all?.draw), lost: toNumber(row.all?.lose),
    goalsFor: toNumber(row.all?.goals?.for), goalsAgainst: toNumber(row.all?.goals?.against),
    goalDifference: toNumber(row.goalsDiff), points: toNumber(row.points), form: clean(row.form)
  };
}
function mapApiFootballFixture(item, competitionName) {
  const status = clean(item.fixture?.status?.short);
  const completed = ["FT", "AET", "PEN", "AWD", "WO"].includes(status);
  return {
    id: clean(item.fixture?.id), utcDate: item.fixture?.date || null,
    competition: competitionName, matchday: item.league?.round || null,
    stage: clean(item.league?.round), venue: clean(item.fixture?.venue?.name),
    status, completed, homeTeam: clean(item.teams?.home?.name),
    awayTeam: clean(item.teams?.away?.name), homeCrest: clean(item.teams?.home?.logo),
    awayCrest: clean(item.teams?.away?.logo),
    homeScore: completed ? item.goals?.home ?? null : null,
    awayScore: completed ? item.goals?.away ?? null : null,
    sourceUrl: "https://www.api-football.com/"
  };
}
async function loadCompetitionFromApiFootball({ config, now = new Date(), fetch: customFetch }) {
  if (config.gender !== "women") throw new Error("La fuente alternativa solo admite competiciones femeninas");
  const token = clean(process.env.API_FOOTBALL_KEY);
  if (!token) throw new Error("API_FOOTBALL_KEY no configurada");
  const season = currentSeasonStart(now);
  const headers = { "x-apisports-key": token };
  const leagueId = await resolveApiFootballLeague({ config, season, headers, fetch: customFetch });
  const suffix = `league=${leagueId}&season=${season}`;
  const [standingBody, fixtureBody] = await Promise.all([
    fetchJson(`${API_FOOTBALL_BASE}/standings?${suffix}`, { headers, fetch: customFetch }),
    fetchJson(`${API_FOOTBALL_BASE}/fixtures?${suffix}`, { headers, fetch: customFetch })
  ]);
  const standingsGroups = apiFootballRows(standingBody).flatMap((record) => record.league?.standings || []);
  // Una tabla general prevalece sobre grupos cortos: no se mezclan clasificaciones.
  const group = standingsGroups.sort((a, b) => b.length - a.length)[0] || [];
  const standings = group.map(mapApiFootballStanding);
  const matches = apiFootballRows(fixtureBody).map((item) => mapApiFootballFixture(item, config.name));
  const uniqueTeams = new Set(standings.map((row) => row.teamId || normalize(row.team)));
  // La Liga F actual consta de 16 clubes y la fase liga de la UWCL de 18.
  // Rechazar una clasificación parcial evita publicar un único grupo como tabla general.
  const expectedTeams = config.key === "ligaF" ? 16 : season >= 2025 ? 18 : config.minTeams;
  if (standings.length < expectedTeams || uniqueTeams.size !== standings.length ||
      standings.some((row) => !row.team || row.position < 1 || row.played < 0 || row.points < 0)) {
    throw new Error(`API-Football no devolvió una clasificación completa de ${config.name}`);
  }
  if (!matches.some((item) => item.utcDate && item.homeTeam && item.awayTeam)) {
    throw new Error(`API-Football no devolvió partidos verificables de ${config.name}`);
  }
  return buildCompetitionPayload({ config, standings, matches, source: "API-Football",
    sourceUrl: "https://www.api-football.com/", now, seasonStart: season });
}
// GOAL API: fuente principal para Liga F y Champions femenina. No se consulta
// para LaLiga/Champions masculinas ni para las plantillas o noticias.
const GOAL_API_BASE = "https://api.goal-api.com/v1";
const GOAL_SEARCHES = {
  ligaF: ["Primera División Femenina", "Liga F"],
  womenChampions: ["UEFA Women's Champions League", "Women's Champions League"]
};
// GOAL API valida search con caracteres ASCII (letras, números, espacios,
// guion, apóstrofo y punto). Una búsqueda con «División» provoca HTTP 400.
function goalSearchQuery(term) {
  const search = clean(term).normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (!/^[A-Za-z0-9 .'-]{2,100}$/.test(search)) {
    throw new Error("GOAL API: término de búsqueda no admitido");
  }
  return encodeURIComponent(search);
}
function goalData(body, label, array = true) {
  if (!body || body.success !== true || !body.data ||
      (array ? !Array.isArray(body.data) : Array.isArray(body.data) || typeof body.data !== "object")) {
    throw new Error(`GOAL API: respuesta no válida de ${label}`);
  }
  return body.data;
}
function goalLeagueMatches(league, config) {
  const name = normalize(league?.name);
  const country = normalize(typeof league?.country === "string" ? league.country : league?.country?.name);
  if (config.key === "ligaF") {
    return /primera.*(femenin|women)|liga f\b|division.*(femenin|women)/.test(name) &&
      /^(spain|espana|esp)$/.test(country);
  }
  return /champions/.test(name) && /women|femenin|femeni/.test(name) &&
    (/uefa/.test(name) || (/^women.s champions league$/.test(name) && /europe|international|world/.test(country)));
}
async function goalLeagueId({ config, headers, fetch: customFetch }) {
  const variable = config.key === "ligaF" ? "LIGA_F_GOAL_LEAGUE_ID" : "WOMEN_CHAMPIONS_GOAL_LEAGUE_ID";
  const fixed = clean(process.env[variable]);
  // Los IDs de GOAL API son cadenas alfanuméricas (p. ej. cmr77...), no enteros.
  // No permitir separadores de ruta ni parámetros inyectados desde GitHub vars.
  if (fixed && !/^[A-Za-z0-9_-]+$/.test(fixed)) throw new Error(`${variable} no es un ID válido`);
  if (fixed) {
    const league = goalData(await fetchJson(`${GOAL_API_BASE}/leagues/${fixed}`, { headers, fetch: customFetch }), "liga", false);
    if (!goalLeagueMatches(league, config)) throw new Error(`${variable} no corresponde a ${config.name}`);
    return String(league.id);
  }
  for (const search of GOAL_SEARCHES[config.key]) {
    const url = `${GOAL_API_BASE}/leagues?search=${goalSearchQuery(search)}&limit=100`;
    let offset = 0;
    for (let page = 0; page < 10; page++) {
      const response = await fetchJson(`${url}&offset=${offset}`, { headers, fetch: customFetch });
      const leagues = goalData(response, "búsqueda de liga");
      const found = leagues.find((league) => goalLeagueMatches(league, config));
      if (found?.id) return String(found.id);
      if (!response.pagination?.hasMore) break;
      if (!leagues.length) throw new Error("GOAL API: paginación de ligas vacía");
      offset += leagues.length;
    }
  }
  throw new Error(`GOAL API: no se identificó ${config.name} (puedes fijar ${variable} como variable de GitHub)`);
}
function goalStanding(row) {
  return {
    position: toNumber(row.overallLeaguePosition), teamId: clean(row.team?.id ?? row.teamId),
    team: clean(row.team?.name ?? row.teamName), shortName: clean(row.team?.shortName ?? row.teamShortName ?? row.team?.name ?? row.teamName),
    crest: goalImage(row.team?.logo || row.team?.logoUrl || row.team?.crest || row.teamLogo || row.teamLogoUrl),
    played: toNumber(row.overallLeaguePlayed), won: toNumber(row.overallLeagueW),
    drawn: toNumber(row.overallLeagueD), lost: toNumber(row.overallLeagueL),
    goalsFor: toNumber(row.overallLeagueGF), goalsAgainst: toNumber(row.overallLeagueGA),
    goalDifference: toNumber(row.overallLeagueGF) - toNumber(row.overallLeagueGA),
    points: toNumber(row.overallLeaguePTS), form: clean(typeof row.formGuide === "string" ? row.formGuide : "")
  };
}
// GOAL no incluye necesariamente imágenes en /standings ni en /fixtures.
// Solo se conservan URLs reales HTTPS recibidas de un proveedor; nunca se
// construye una URL ficticia a partir del ID interno del equipo.
function goalImage(value) {
  const image = typeof value === "string" ? value : value?.url || value?.href || value?.src || "";
  try {
    const url = new URL(image);
    return url.protocol === "https:" ? url.href : "";
  } catch { return ""; }
}
function goalTeamName(team) {
  return clean(typeof team === "string" ? team : team?.name || team?.teamName || team?.displayName);
}
function goalTeamId(team) {
  return clean(team?.id || team?.teamId);
}
function normalizedWomenTeam(name) {
  return normalize(name).replace(/\b(women|woman|femenino|femenina|ladies|w)\b/g, "")
    .replace(/\b(fc|cf|club de futbol|football club|de|del)\b/g, "")
    .replace(/[^a-z0-9]/g, "").trim();
}
function goalTeamRecord(value) {
  const team = value?.team || value;
  return {
    id: goalTeamId(team) || clean(value?.teamId),
    name: goalTeamName(team) || clean(value?.teamName),
    crest: goalImage(team?.logo || team?.logoUrl || team?.crest || team?.badge || team?.image || value?.teamLogo || value?.teamLogoUrl)
  };
}
function goalTeamImages(rows) {
  const byId = new Map();
  const byName = new Map();
  for (const value of rows) {
    const team = goalTeamRecord(value);
    if (!team.crest) continue;
    if (team.id) byId.set(team.id, team.crest);
    if (team.name) byName.set(normalizedWomenTeam(team.name), team.crest);
  }
  return { byId, byName };
}
function applyWomenTeamImages(standings, matches, sources) {
  const byId = new Map();
  const byName = new Map();
  // Primero GOAL, después ESPN de la competición femenina (nunca masculina).
  for (const source of sources) {
    for (const [id, image] of source.byId) if (!byId.has(id)) byId.set(id, image);
    for (const [name, image] of source.byName) if (!byName.has(name)) byName.set(name, image);
  }
  for (const row of standings) {
    row.crest ||= byId.get(row.teamId) || byName.get(normalizedWomenTeam(row.team)) || "";
    if (row.crest) byName.set(normalizedWomenTeam(row.team), row.crest);
  }
  for (const match of matches) {
    match.homeCrest ||= byName.get(normalizedWomenTeam(match.homeTeam)) || "";
    match.awayCrest ||= byName.get(normalizedWomenTeam(match.awayTeam)) || "";
  }
}
function mergeGoalWomenMatches(results, fixtures) {
  // Un resultado siempre sustituye su copia «SCHEDULED»; evita mantener un
  // partido finalizado entre los próximos, conservando la cronología original.
  const seen = new Set();
  return [...results, ...fixtures].filter((match) => {
    const key = [match.utcDate, normalizedWomenTeam(match.homeTeam), normalizedWomenTeam(match.awayTeam)].join("|");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
async function goalWomenImages({ config, leagueId, headers, fetch: customFetch }) {
  const sources = [];
  // Una consulta por liga obtiene las imágenes oficiales si GOAL las ofrece.
  try {
    const teams = goalData(await fetchJson(`${GOAL_API_BASE}/leagues/${leagueId}/teams?limit=100`,
      { headers, fetch: customFetch }), "equipos");
    sources.push(goalTeamImages(teams));
  } catch (error) { console.warn(`${config.name}: imágenes GOAL no disponibles: ${error.message}`); }
  // Respaldo gratuito y exclusivamente femenino; no altera clasificaciones ni
  // resultados de GOAL. Si ESPN no reconoce el equipo, no se inventa el escudo.
  try {
    const body = await fetchJson(`${ESPN_BASE}/site/v2/sports/soccer/${config.espnLeague}/teams?limit=200`,
      { fetch: customFetch });
    const teams = collectTeamNodes(body).map((team) => ({
      name: clean(team.displayName || team.name || team.shortDisplayName),
      logo: team.logo || team.logos?.[0]?.href
    }));
    sources.push(goalTeamImages(teams));
  } catch (error) { console.warn(`${config.name}: imágenes ESPN no disponibles: ${error.message}`); }
  return sources;
}
// GOAL devuelve varias fases en un mismo array (p. ej. 36 filas). La tabla
// general de Champions femenina debe proceder de UNA sola fase de liga.
// sfkStageKey identifica la fase con mayor precisión que el nombre visible.
function selectGoalWomenChampionsStandings(raw, required) {
  const groups = new Map();
  let withoutStage = 0;
  for (const row of raw) {
    const key = clean(row.sfkStageKey);
    const name = normalize(row.stageName);
    // Algunos registros de otras fases llegan sin ninguna etiqueta. No deben
    // invalidar una fase de liga completa, pero tampoco se pueden asignar a
    // ella por posición, por orden de respuesta o por pertenencia al equipo.
    if (!key && !name) {
      withoutStage++;
      continue;
    }
    const groupId = key ? `key:${key}` : `name:${name}`;
    if (!groups.has(groupId)) groups.set(groupId, []);
    groups.get(groupId).push(row);
  }
  const stageText = (row) => normalize(`${row.stageName || ""} ${row.sfkStageKey || ""}`).replace(/[-_]/g, " ");
  const stageIsLeague = (row) => {
    const stage = stageText(row);
    return /\b(league phase|league stage|fase de liga|fase liga|liga|regular season|ligaphase)\b/.test(stage) &&
      !/\b(qualif|qualifying|qualification|preliminar|preliminary|playoff|play off|group|grupo|knockout|eliminator)\b/.test(stage);
  };
  const partialStage = (row) => /\b(qualif\w*|preliminar\w*|preliminary|playoff|play off|group\w*|grupo\w*|knockout|eliminator\w*|quarter\w*|semi\w*|final\w*|round of)\b/.test(stageText(row));
  const validTable = (rows) => {
    if (rows.length !== required) return false;
    const mapped = rows.map(goalStanding);
    return new Set(mapped.map((row) => row.teamId)).size === required &&
      new Set(mapped.map((row) => row.position)).size === required &&
      mapped.every((row) => row.team && row.teamId && row.position >= 1 && row.position <= required);
  };
  // Si el proveedor no etiqueta expresamente «fase de liga», solo aceptar una
  // fase completa inequívoca; jamás sumar grupos ni elegir el primero a ciegas.
  const candidates = [...groups.values()].filter(validTable);
  const hasExplicitLeaguePhase = [...groups.values()].some((rows) => rows.some(stageIsLeague));
  const namedLeaguePhases = candidates.filter((rows) => rows.every(stageIsLeague));
  const selected = hasExplicitLeaguePhase ? namedLeaguePhases
    : candidates.filter((rows) => rows.every((row) => !partialStage(row)));
  if (selected.length !== 1) {
    throw new Error(`GOAL API: no se pudo identificar una única fase de liga completa de Champions femenina (${raw.length} registros, ${groups.size} fases identificadas, ${withoutStage} sin fase)`);
  }
  return selected[0];
}
function goalFixture(item, competitionName, fromResults = false, now = new Date()) {
  const status = clean(item.matchStatus || item.status);
  const final = /^(FT|AET|PEN|AWD|WO|FINISHED|MATCH[_ -]?FINISHED|FULL[_ -]?TIME|FINAL|COMPLETED|AFTER[_ -]?EXTRA[_ -]?TIME|AFTER[_ -]?PENALTIES)$/i.test(status);
  const scores = item.score || item.scores || {};
  const score = (value) => {
    const numeric = value?.value ?? value?.score ?? value;
    return numeric !== null && numeric !== undefined && numeric !== "" &&
      Number.isInteger(Number(numeric)) && Number(numeric) >= 0 ? Number(numeric) : null;
  };
  const homeScore = score(item.homeScore ?? scores.home ?? scores.homeScore);
  const awayScore = score(item.awayScore ?? scores.away ?? scores.awayScore);
  const hasScore = homeScore !== null && awayScore !== null;
  const notFinal = /^(SCHEDULED|TIMED|NOT[_ -]?STARTED|NS|POSTPONED|CANCELLED|CANCELED|HT|HALF[_ -]?TIME|LIVE|IN[_ -]?PLAY|IN[_ -]?PROGRESS|1H|2H)$/i.test(status);
  const completed = hasScore && !notFinal && (final || item.completed === true || fromResults &&
    Number.isFinite(Date.parse(item.kickoffUtc || item.utcDate)) && Date.parse(item.kickoffUtc || item.utcDate) <= now.getTime());
  return {
    id: clean(item.id), utcDate: item.kickoffUtc || item.utcDate || null, competition: competitionName,
    matchday: item.round ?? item.matchday ?? null, stage: clean(item.stage || item.round),
    venue: clean(item.venue?.name || item.venue), status, completed,
    homeTeam: goalTeamName(item.homeTeam), awayTeam: goalTeamName(item.awayTeam),
    homeCrest: goalImage(item.homeTeam?.logo || item.homeTeam?.logoUrl),
    awayCrest: goalImage(item.awayTeam?.logo || item.awayTeam?.logoUrl),
    homeScore: completed ? homeScore : null,
    awayScore: completed ? awayScore : null,
    sourceUrl: "https://goal-api.com/"
  };
}
// /leagues/:id/fixtures puede devolver solo encuentros futuros aunque se
// envíe `from`. Los resultados finalizados tienen su propio endpoint GOAL.
async function goalResults({ leagueId, headers, now, fetch: customFetch }) {
  const result = [];
  let offset = 0;
  const from = isoDate(addDays(now, -120));
  const to = isoDate(now);
  for (let page = 0; page < 10; page++) {
    const url = `${GOAL_API_BASE}/leagues/${leagueId}/results?from=${from}&to=${to}&limit=100&offset=${offset}`;
    const body = await fetchJson(url, { headers, fetch: customFetch });
    const items = goalData(body, "resultados");
    result.push(...items);
    if (!body.pagination?.hasMore) return result;
    if (!items.length) throw new Error("GOAL API: paginación de resultados vacía");
    offset += items.length;
  }
  throw new Error("GOAL API: límite de paginación de resultados excedido");
}
async function espnWomenRecentResults({ config, now, fetch: customFetch }) {
  // ESPN es solo respaldo para partidos ya jugados de la MISMA competición.
  const body = await loadEspnScoreboards({ config, now, fetch: customFetch });
  return (body.events || []).map((event) => mapEspnEvent(event, config.name))
    .filter((match) => match.utcDate && Number.isFinite(Date.parse(match.utcDate)) &&
      Date.parse(match.utcDate) <= now.getTime() && match.homeTeam && match.awayTeam &&
      isCompletedMatch(match, now) && hasFinalScore(match));
}
async function goalFixtures({ leagueId, headers, now, fetch: customFetch }) {
  const from = isoDate(addDays(now, -45));
  const to = isoDate(addDays(now, 75));
  const result = [];
  let offset = 0;
  for (let page = 0; page < 30; page++) {
    const url = `${GOAL_API_BASE}/leagues/${leagueId}/fixtures?from=${from}&to=${to}&limit=100&offset=${offset}`;
    const body = await fetchJson(url, { headers, fetch: customFetch });
    const items = goalData(body, "partidos");
    result.push(...items);
    if (!body.pagination?.hasMore) return result;
    if (!items.length) throw new Error("GOAL API: paginación de partidos vacía");
    offset += items.length;
  }
  throw new Error("GOAL API: límite de paginación excedido");
}
async function loadCompetitionFromGoalApi({ config, now = new Date(), fetch: customFetch }) {
  if (config.gender !== "women") throw new Error("GOAL API solo se utiliza para competiciones femeninas");
  const key = clean(process.env.GOAL_API_KEY);
  if (!key) throw new Error("GOAL_API_KEY no configurada");
  const headers = { Authorization: `Bearer ${key}` };
  const leagueId = await goalLeagueId({ config, headers, fetch: customFetch });
  const [standingBody, fixtures, resultResponse, imageSources] = await Promise.all([
    fetchJson(`${GOAL_API_BASE}/leagues/${leagueId}/standings`, { headers, fetch: customFetch }),
    goalFixtures({ leagueId, headers, now, fetch: customFetch }),
    goalResults({ leagueId, headers, now, fetch: customFetch })
      .catch((error) => { console.warn(`${config.name}: resultados GOAL no disponibles: ${error.message}`); return []; }),
    goalWomenImages({ config, leagueId, headers, fetch: customFetch })
  ]);
  const raw = goalData(standingBody, "clasificación");
  const required = config.key === "ligaF" ? 16 : currentSeasonStart(now) >= 2025 ? 18 : config.minTeams;
  const selectedRows = config.key === "womenChampions"
    ? selectGoalWomenChampionsStandings(raw, required) : raw;
  const standings = selectedRows.map(goalStanding);
  const positions = new Set(standings.map((row) => row.position));
  const teams = new Set(standings.map((row) => row.teamId || normalize(row.team)));
  // Rechazar una fase de grupos, equipos repetidos o estadísticas ausentes:
  // nunca presentar una tabla parcial como clasificación general de 16/18 equipos.
  if (standings.length !== required || teams.size !== required || positions.size !== required ||
      standings.some((row) => !row.team || !row.teamId || row.position < 1 || row.position > required ||
        row.played < 0 || row.points < 0 || row.goalsFor < 0 || row.goalsAgainst < 0) ||
      selectedRows.some((row) => ["overallLeaguePosition", "overallLeaguePlayed", "overallLeagueW", "overallLeagueD",
        "overallLeagueL", "overallLeagueGF", "overallLeagueGA", "overallLeaguePTS"].some((field) =>
          row[field] === null || row[field] === undefined || row[field] === "" || !Number.isFinite(Number(row[field]))))) {
    throw new Error(`GOAL API no devolvió una clasificación general completa de ${config.name}`);
  }
  // Prioridad para /results ante duplicados: /fixtures puede conservar una
  // versión antigua «SCHEDULED» del mismo encuentro ya finalizado.
  const matches = mergeGoalWomenMatches(resultResponse.map((item) => goalFixture(item, config.name, true, now)),
    fixtures.map((item) => goalFixture(item, config.name)))
    .filter((item) => item.utcDate && Number.isFinite(Date.parse(item.utcDate)) && item.homeTeam && item.awayTeam)
    .filter((item) => !/^(FT|AET|PEN|AWD|WO|FINISHED|MATCH[_ -]?FINISHED|FULL[_ -]?TIME|FINAL|COMPLETED|AFTER[_ -]?EXTRA[_ -]?TIME|AFTER[_ -]?PENALTIES)$/i.test(item.status) || hasFinalScore(item));
  let usedEspnResults = false;
  if (!matches.some((item) => isCompletedMatch(item, now) && hasFinalScore(item))) {
    try {
      const fallback = await espnWomenRecentResults({ config, now, fetch: customFetch });
      if (fallback.length) {
        matches.push(...fallback);
        usedEspnResults = true;
      }
    } catch (error) { console.warn(`${config.name}: resultados ESPN no disponibles: ${error.message}`); }
  }
  if (!matches.length) throw new Error(`GOAL API no devolvió partidos verificables de ${config.name}`);
  applyWomenTeamImages(standings, matches, imageSources);
  return buildCompetitionPayload({ config, standings, matches, source: usedEspnResults ? "GOAL API + ESPN (resultados)" : "GOAL API",
    sourceUrl: "https://goal-api.com/", now });
}
async function loadCompetitionFromEspn({ config, now = new Date(), fetch: customFetch }) {
  const season = currentSeasonStart(now);
  const standingsUrl = `${ESPN_BASE}/v2/sports/soccer/${config.espnLeague}/standings?region=es&lang=es&contentorigin=espn&isqualified=true&level=2&sort=rank:asc`;
  const standingBody = await fetchJson(standingsUrl, { fetch: customFetch });
  const scoreboardBody = await loadEspnScoreboards({ config, now, fetch: customFetch });
  const standings = flattenStandingEntries(standingBody).map(mapEspnStanding);
  const matches = (scoreboardBody.events || []).map((event) => mapEspnEvent(event, config.name));
  if (standings.length < config.minTeams) throw new Error(`ESPN no devolvió una clasificación completa de ${config.name}`);
  return buildCompetitionPayload({ config, standings, matches, source: "ESPN", sourceUrl: `https://www.espn.com/soccer/league/_/name/${config.espnLeague}`, now, seasonStart: season });
}
function espnDateWindows(now = new Date(), daysBack = 45, daysAhead = 75, windowDays = 28) {
  const windows = [];
  let start = addDays(now, -daysBack);
  const end = addDays(now, daysAhead);
  while (start <= end) {
    const windowEnd = new Date(Math.min(addDays(start, windowDays - 1).getTime(), end.getTime()));
    windows.push([compactDate(start), compactDate(windowEnd)]);
    start = addDays(windowEnd, 1);
  }
  return windows;
}
async function loadEspnScoreboards({ config, now = new Date(), fetch: customFetch }) {
  const base = `${ESPN_BASE}/site/v2/sports/soccer/${config.espnLeague}/scoreboard`;
  const results = await Promise.all(espnDateWindows(now).map(async ([from, to]) => {
    try {
      return await fetchJson(`${base}?dates=${from}-${to}&limit=100`, { fetch: customFetch });
    } catch (error) {
      return { events: [], error };
    }
  }));
  const events = uniqueMatches(results.flatMap((body) => body.events || []).map((event) => ({
    ...event,
    utcDate: event.date,
    homeTeam: event.competitions?.[0]?.competitors?.find((item) => item.homeAway === "home")?.team?.displayName,
    awayTeam: event.competitions?.[0]?.competitors?.find((item) => item.homeAway === "away")?.team?.displayName
  }))).map(({ utcDate, homeTeam, awayTeam, ...event }) => event);
  if (events.length) return { events };
  // ESPN rechaza en algunas ligas rangos largos o ventanas futuras. La llamada
  // sin fechas sigue ofreciendo la jornada actual y evita dejar el bloque vacío.
  return fetchJson(`${base}?limit=100`, { fetch: customFetch });
}
async function loadFromFootballData({ token, now = new Date(), fetch: customFetch } = {}) {
  return loadCompetitionFromFootballData({ config: COMPETITIONS.laliga, token, now, fetch: customFetch });
}
async function loadFromEspn({ now = new Date(), fetch: customFetch } = {}) {
  return loadCompetitionFromEspn({ config: COMPETITIONS.laliga, now, fetch: customFetch });
}
function collectTeamNodes(node, result = []) {
  if (!node || typeof node !== "object") return result;
  if (node.id && (node.displayName || node.name) && (node.logo || node.logos || node.abbreviation)) result.push(node);
  if (Array.isArray(node)) node.forEach((item) => collectTeamNodes(item, result));
  else Object.values(node).forEach((item) => collectTeamNodes(item, result));
  return result;
}
function collectAthleteNodes(node, result = [], seen = new Set()) {
  if (!node || typeof node !== "object") return result;
  const looksLikePlayer = node.id && (node.fullName || node.displayName || node.shortName) && (node.position || node.jersey || node.headshot || node.dateOfBirth || node.age);
  if (looksLikePlayer) {
    const key = clean(node.id || node.fullName || node.displayName);
    if (!seen.has(key)) { seen.add(key); result.push(node); }
  }
  if (Array.isArray(node)) node.forEach((item) => collectAthleteNodes(item, result, seen));
  else Object.values(node).forEach((item) => collectAthleteNodes(item, result, seen));
  return result;
}
function mapEspnAthlete(athlete) {
  const nationality = athlete.citizenship || athlete.nationality || athlete.birthPlace?.country || {};
  const id = clean(athlete.id);
  return {
    id, name: clean(athlete.fullName || athlete.displayName || athlete.shortName),
    shirtNumber: clean(athlete.jersey || athlete.number), position: canonicalPosition(athlete.position?.displayName || athlete.position?.name || athlete.position?.abbreviation),
    nationality: clean(typeof nationality === "string" ? nationality : nationality.displayName || nationality.name),
    age: toNumber(athlete.age, null), dateOfBirth: clean(athlete.dateOfBirth),
    // No deducir la foto a partir del ID: puede ser un 404 o un marcador genérico.
    photo: verifiedPlayerPhoto(athlete.headshot?.href || athlete.headshot || athlete.image?.href || ""),
    sourceId: "espn"
  };
}
function mapFootballDataPlayer(player) {
  return {
    id: clean(player.id), name: clean(player.name), shirtNumber: clean(player.shirtNumber), position: canonicalPosition(player.position),
    nationality: clean(player.nationality), age: null, dateOfBirth: clean(player.dateOfBirth), photo: "", sourceId: "football-data"
  };
}
function canonicalPosition(value) {
  const position = normalize(value);
  if (/goalkeeper|keeper|portero|portera|arquero|arquera/.test(position)) return "Portero/a";
  if (/defender|defence|defensa|back/.test(position)) return "Defensa";
  if (/midfielder|midfield|centrocampista|medio/.test(position)) return "Centrocampista";
  if (/forward|attacker|striker|delantero|delantera|ataque/.test(position)) return "Delantero/a";
  return clean(value);
}
function decodeHtml(value) {
  const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return String(value || "")
    .replace(/&#(x?[0-9a-f]+);/gi, (_, code) => String.fromCodePoint(code[0].toLowerCase() === "x" ? parseInt(code.slice(1), 16) : parseInt(code, 10)))
    .replace(/&([a-z]+);/gi, (match, name) => named[name.toLowerCase()] ?? match);
}
function visibleText(html) {
  return clean(decodeHtml(String(html || "")
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")));
}
function snapshotPlayers(gender) {
  return OFFICIAL_SQUAD_SNAPSHOTS[gender].map(([shirtNumber, name, position]) => ({
    id: `official-${gender}-${shirtNumber}`,
    name,
    shirtNumber: String(shirtNumber),
    position: canonicalPosition(position),
    nationality: "",
    age: null,
    dateOfBirth: "",
    photo: "",
    sourceId: "realmadrid-official-snapshot"
  }));
}
function verifiedPlayerPhoto(value) {
  const image = clean(value);
  if (!image) return "";
  try {
    const url = new URL(image);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || !["realmadrid.com", "espncdn.com"].some((domain) => host === domain || host.endsWith(`.${domain}`))) return "";
    if (/\b(logo|crest|avatar|placeholder|default|generic|badge|escudo)\b/i.test(url.pathname)) return "";
    return url.href;
  } catch { return ""; }
}
function imageAttribute(tag, key) {
  return decodeHtml(tag.match(new RegExp(`\\b${key}=["']([^"']+)["']`, 'i'))?.[1] || "");
}
function officialPhotoFromHtml(block, url, requireMatch = false) {
  const tags = [...String(block).matchAll(/<img\b[^>]*>/gi)];
  const slugTokens = normalize(new URL(url).pathname.split('/').at(-1)).split(/[-\s]+/).filter(token => token.length >= 4);
  for (const match of tags) {
    const tag = match[0];
    const context = normalize([imageAttribute(tag, 'alt'), imageAttribute(tag, 'title'), imageAttribute(tag, 'data-name')].join(' '));
    const sources = [imageAttribute(tag, 'data-src'), imageAttribute(tag, 'src'), imageAttribute(tag, 'srcset').split(',')[0]?.trim().split(/\s/)[0]].filter(Boolean);
    for (const source of sources) {
      try {
        const candidate = new URL(source, url).href;
        const verified = verifiedPlayerPhoto(candidate);
        const evidence = `${context} ${normalize(new URL(verified).pathname)}`;
        if (verified && (!requireMatch || slugTokens.some(token => evidence.includes(token)))) return verified;
      } catch { /* next candidate */ }
    }
  }
  return "";
}
function officialPhotoLinks(html, gender) {
  const base = OFFICIAL_SQUAD_URLS[gender];
  const result = new Map();
  // Enlaces de fichas del club: no cruzar imágenes entre jugadores ni equipos.
  const links = [...String(html).matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)];
  for (const match of links) {
    const href = imageAttribute(match[1], 'href');
    let profileUrl;
    try { profileUrl = new URL(href, base); } catch { continue; }
    if (profileUrl.origin !== 'https://www.realmadrid.com' || !profileUrl.pathname.startsWith(new URL(base).pathname + '/')) continue;
    const label = visibleText(match[2]);
    const shirt = label.match(/(?:^|\s)(\d{1,2})\s/);
    if (!shirt) continue;
    result.set(shirt[1], { profileUrl: profileUrl.href, photo: officialPhotoFromHtml(match[2], base) });
  }
  return result;
}
function parseOfficialSquad(html, gender) {
  const text = visibleText(html);
  const photoLinks = officialPhotoLinks(html, gender);
  const headings = gender === "women"
    ? [["Porteras", "Defensas", "Portera"], ["Defensas", "Centrocampistas", "Defensa"], ["Centrocampistas", "Delanteras", "Centrocampista"], ["Delanteras", "Cuerpo técnico", "Delantera"]]
    : [["Porteros", "Defensas", "Portero"], ["Defensas", "Centrocampistas", "Defensa"], ["Centrocampistas", "Delanteros", "Centrocampista"], ["Delanteros", "Cuerpo técnico", "Delantero"]];
  const players = [];
  for (const [startLabel, endLabel, position] of headings) {
    const start = text.indexOf(startLabel);
    const end = text.indexOf(endLabel, start + startLabel.length);
    if (start < 0 || end < 0) continue;
    const block = text.slice(start + startLabel.length, end).trim();
    const pattern = new RegExp(`(\\d{1,2})\\s+(.+?)\\s+${position}(?=\\s+\\d{1,2}\\s+|$)`, "g");
    for (const match of block.matchAll(pattern)) {
      players.push({
        id: `official-${gender}-${match[1]}`,
        name: clean(match[2]),
        shirtNumber: match[1],
        position: canonicalPosition(position),
        nationality: "",
        age: null,
        dateOfBirth: "",
        photo: photoLinks.get(match[1])?.photo || "",
        profileUrl: photoLinks.get(match[1])?.profileUrl || "",
        sourceId: "realmadrid-official"
      });
    }
  }
  return mergePlayers(players);
}
function namesMatch(official, candidate) {
  const a = normalize(official.name).replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  const b = normalize(candidate.name).replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  if (!a.length || !b.length) return false;
  const aa = a.join(" ");
  const bb = b.join(" ");
  if (aa === bb || (aa.length >= 5 && bb.includes(aa)) || (bb.length >= 5 && aa.includes(bb))) return true;
  // Apellidos inequívocos solo cuando uno de los nombres es una abreviatura
  // reconocible. Evita emparejar jugadores distintos por una palabra común.
  const compact = a.length <= b.length ? a : b;
  const extended = a.length <= b.length ? b : a;
  return compact.length === 1 && compact[0].length >= 5 && extended.includes(compact[0]);
}
function mergeOfficialPlayers(officialPlayers, ...supportingLists) {
  const supporting = supportingLists.flat().filter(Boolean);
  return officialPlayers.map((official) => {
    const match = supporting.find((candidate) => namesMatch(official, candidate))
      || supporting.find((candidate) => clean(candidate.shirtNumber) === clean(official.shirtNumber)
        && canonicalPosition(candidate.position) === canonicalPosition(official.position));
    return {
      ...(match || {}),
      ...official,
      nationality: clean(match?.nationality),
      age: match?.age ?? null,
      dateOfBirth: clean(match?.dateOfBirth),
      // Un dorsal compartido no verifica una identidad. Las fotos se unen
      // exclusivamente si coincide el nombre, o proceden de la ficha oficial.
      photo: verifiedPlayerPhoto(official.photo) || (namesMatch(official, match || {}) ? verifiedPlayerPhoto(match?.photo) : "")
    };
  });
}
async function loadOfficialSquad({ gender, now = new Date(), fetch: customFetch }) {
  const url = OFFICIAL_SQUAD_URLS[gender];
  const html = await fetchText(url, { fetch: customFetch });
  const players = parseOfficialSquad(html, gender);
  if (players.length < 20) throw new Error("la web oficial no devolvió una plantilla completa");
  return {
    updatedAt: now.toISOString(),
    availability: "available",
    source: { name: "Real Madrid CF", url, retrievedAt: now.toISOString() },
    players
  };
}
async function fillOfficialPhotos(players, customFetch, previousPlayers = []) {
  // Conservar una foto ya contrastada evita pedirla otra vez en cada ciclo.
  const known = new Map(previousPlayers.filter(player => verifiedPlayerPhoto(player.photo)).map(player => [normalize(player.name), verifiedPlayerPhoto(player.photo)]));
  const enriched = players.map(player => ({ ...player, photo: verifiedPlayerPhoto(player.photo) || known.get(normalize(player.name)) || "" }));
  const missing = enriched.filter(player => !player.photo && player.profileUrl);
  // Máximo cuatro solicitudes simultáneas, sin bloquear las actualizaciones
  // de competiciones si falla una página de ficha individual.
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(4, missing.length) }, async () => {
    while (index < missing.length) {
      const player = missing[index++];
      try { player.photo = officialPhotoFromHtml(await fetchText(player.profileUrl, { fetch: customFetch, timeoutMs: 8000 }), player.profileUrl, true); }
      catch { /* conservar las iniciales */ }
    }
  }));
  return enriched;
}
function mergePlayers(...lists) {
  const merged = new Map();
  for (const player of lists.flat()) {
    if (!clean(player?.name)) continue;
    const key = normalize(player.name);
    const existing = merged.get(key) || {};
    merged.set(key, Object.fromEntries(Object.entries({ ...existing, ...player }).map(([field, value]) => [field, value || existing[field] || ""])));
  }
  const positionOrder = { goalkeeper: 1, portero: 1, "portero/a": 1, defender: 2, defence: 2, defensa: 2, midfielder: 3, centrocampista: 3, midfield: 3, attacker: 4, delantero: 4, delantera: 4, "delantero/a": 4, forward: 4 };
  return [...merged.values()].sort((a, b) => (positionOrder[normalize(a.position)] || 9) - (positionOrder[normalize(b.position)] || 9) || toNumber(a.shirtNumber, 999) - toNumber(b.shirtNumber, 999) || a.name.localeCompare(b.name, "es"));
}
async function findEspnRealMadridTeamId(config, customFetch) {
  if (config.gender === "men" && config.espnLeague === "esp.1") return REAL_MADRID_ESPN_ID;
  const body = await fetchJson(`${ESPN_BASE}/site/v2/sports/soccer/${config.espnLeague}/teams?region=es&lang=es&limit=200`, { fetch: customFetch });
  const team = collectTeamNodes(body).find((item) => isRealMadrid(item.displayName || item.name));
  if (!team?.id) throw new Error(`no se localizó al Real Madrid en ${config.name}`);
  return clean(team.id);
}
async function loadEspnSquad({ config, now = new Date(), fetch: customFetch }) {
  const teamId = await findEspnRealMadridTeamId(config, customFetch);
  const body = await fetchJson(`${ESPN_BASE}/site/v2/sports/soccer/${config.espnLeague}/teams/${teamId}/roster?region=es&lang=es`, { fetch: customFetch });
  const players = mergePlayers(collectAthleteNodes(body).map(mapEspnAthlete))
    .filter((player) => canonicalPosition(player.position) && clean(player.name).length >= 3);
  if (players.length < 10) throw new Error(`ESPN no devolvió una plantilla completa para ${config.gender === "women" ? "el femenino" : "el masculino"}`);
  return { updatedAt: now.toISOString(), availability: "available", source: { name: "ESPN", url: `https://www.espn.com/soccer/team/squad/_/id/${teamId}`, retrievedAt: now.toISOString() }, players };
}
async function loadFootballDataSquad({ competition, token, now = new Date(), fetch: customFetch }) {
  if (!token) throw new Error("FOOTBALL_DATA_TOKEN no configurado");
  const teamId = competition?.standings?.find((row) => isRealMadrid(row.team))?.teamId;
  if (!teamId) throw new Error("no se obtuvo el identificador del Real Madrid");
  const body = await fetchJson(`${FOOTBALL_DATA_BASE}/teams/${teamId}`, { headers: { "X-Auth-Token": token }, fetch: customFetch });
  const players = mergePlayers((body.squad || []).map(mapFootballDataPlayer));
  if (players.length < 10) throw new Error("football-data.org no devolvió una plantilla masculina completa");
  return { updatedAt: now.toISOString(), availability: "available", source: { name: "football-data.org", url: "https://www.football-data.org/", retrievedAt: now.toISOString() }, players };
}
function validateCustomPlayer(player) {
  return {
    id: clean(player.id), name: clean(player.name || player.displayName), shirtNumber: clean(player.shirtNumber || player.jersey || player.number),
    position: clean(player.position), nationality: clean(player.nationality), age: toNumber(player.age, null),
    dateOfBirth: clean(player.dateOfBirth), photo: clean(player.photo || player.headshot || player.image), sourceId: "custom"
  };
}
async function loadCustomSquad({ url, gender, now = new Date(), fetch: customFetch }) {
  if (!url || !hostAllowed(url)) throw new Error("URL de plantilla ausente o dominio no autorizado");
  const body = await fetchJson(url, { fetch: customFetch });
  const players = mergePlayers((body.players || body.squad || []).map(validateCustomPlayer));
  if (players.length < 10) throw new Error(`la fuente no devolvió una plantilla ${gender === "women" ? "femenina" : "masculina"} completa`);
  return { updatedAt: now.toISOString(), availability: "available", source: { name: clean(body.source?.name || new URL(url).hostname), url: clean(body.source?.url || url), retrievedAt: now.toISOString() }, players };
}
function staleCopy(existing, now, errors, label) {
  if (existing && ((existing.standings?.length || 0) >= 4 || (existing.players?.length || 0) >= 10)) {
    return { ...existing, availability: "stale", refresh: { status: "stale", attemptedAt: now.toISOString(), errors } };
  }
  return {
    competition: label ? { name: label, season: seasonLabel(currentSeasonStart(now)) } : undefined,
    updatedAt: existing?.updatedAt || null,
    availability: "pending",
    source: existing?.source || { name: "Pendiente de una fuente fiable", url: "", retrievedAt: null },
    standings: label ? [] : undefined,
    recentResults: label ? [] : undefined,
    upcomingMatches: label ? [] : undefined,
    realMadrid: label ? { recentResults: [], nextMatch: null } : undefined,
    players: label ? undefined : [],
    refresh: { status: "unavailable", attemptedAt: now.toISOString(), errors }
  };
}
function existingCompetitions(existing) {
  if (existing?.competitions) return existing.competitions;
  if (existing?.standings) return { laliga: existing };
  return {};
}
async function updateCompetition(config, { existing, token, now, fetch: customFetch }) {
  const errors = [];
  // Las dos competiciones femeninas prueban primero GOAL API. Las fuentes
  // personalizadas anteriores siguen disponibles si este proveedor falla.
  if (config.gender === "women") {
    try { return await loadCompetitionFromGoalApi({ config, now, fetch: customFetch }); }
    catch (error) { errors.push(`GOAL API: ${error.message}`); }
  }
  const customUrl = process.env[CUSTOM_URL_ENV[config.key]];
  if (customUrl) {
    try { return await loadCustomCompetition({ config, url: customUrl, now, fetch: customFetch }); }
    catch (error) { errors.push(`fuente configurada: ${error.message}`); }
  }
  if (config.code) {
    try { return await loadCompetitionFromFootballData({ config, token, now, fetch: customFetch }); }
    catch (error) { errors.push(`football-data.org: ${error.message}`); }
  }
  if (config.gender === "women") {
    // Mantiene la alternativa antigua, sin exigir otra clave ni suscripción.
    if (process.env.API_FOOTBALL_KEY) {
      try { return await loadCompetitionFromApiFootball({ config, now, fetch: customFetch }); }
      catch (error) { errors.push(`API-Football: ${error.message}`); }
    }
  }
  try { return await loadCompetitionFromEspn({ config, now, fetch: customFetch }); }
  catch (error) { errors.push(`ESPN: ${error.message}`); }
  console.warn(`${config.name}: se conserva la última instantánea válida. ${errors.join(" | ")}`);
  return staleCopy(existing, now, errors, config.name);
}
async function updateSquad(gender, { existing, competition, token, now, fetch: customFetch }) {
  const errors = [];
  const customUrl = process.env[gender === "women" ? "WOMEN_SQUAD_URL" : "MEN_SQUAD_URL"];
  if (customUrl) {
    try { return await loadCustomSquad({ url: customUrl, gender, now, fetch: customFetch }); }
    catch (error) { errors.push(`fuente configurada: ${error.message}`); }
  }
  let footballDataSquad = null;
  if (gender === "men") {
    try { footballDataSquad = await loadFootballDataSquad({ competition, token, now, fetch: customFetch }); }
    catch (error) { errors.push(`football-data.org: ${error.message}`); }
  }
  let espnSquad = null;
  try { espnSquad = await loadEspnSquad({ config: gender === "women" ? COMPETITIONS.ligaF : COMPETITIONS.laliga, now, fetch: customFetch }); }
  catch (error) { errors.push(`ESPN: ${error.message}`); }
  try {
    const official = await loadOfficialSquad({ gender, now, fetch: customFetch });
    return {
      ...official,
      source: { ...official.source, name: `Real Madrid CF${footballDataSquad || espnSquad ? " + datos biográficos de proveedores deportivos" : ""}` },
      players: await fillOfficialPhotos(mergeOfficialPlayers(official.players, footballDataSquad?.players || [], espnSquad?.players || []), customFetch, existing?.players || [])
    };
  } catch (error) { errors.push(`Real Madrid CF: ${error.message}`); }
  // La lista oficial verificada evita mostrar futbolistas de filiales, cuerpos
  // técnicos o plantillas antiguas si un proveedor devuelve nodos mezclados.
  const snapshot = snapshotPlayers(gender);
  if (snapshot.length >= 20) {
    console.warn(`Plantilla ${gender}: se usa la instantánea oficial verificada. ${errors.join(" | ")}`);
    return {
      updatedAt: "2026-12-07T00:00:00.000Z",
      availability: "stale",
      source: { name: "Real Madrid CF (instantánea oficial verificada)", url: OFFICIAL_SQUAD_URLS[gender], retrievedAt: "2026-12-07T00:00:00.000Z" },
      players: await fillOfficialPhotos(mergeOfficialPlayers(snapshot, footballDataSquad?.players || [], espnSquad?.players || []), customFetch, existing?.players || []),
      refresh: { status: "stale", attemptedAt: now.toISOString(), errors }
    };
  }
  if (footballDataSquad) return footballDataSquad;
  if (espnSquad) return espnSquad;
  console.warn(`Plantilla ${gender}: se conserva la última instantánea válida. ${errors.join(" | ")}`);
  return staleCopy(existing, now, errors);
}
async function main(options = {}) {
  const now = options.now || new Date();
  const targetFile = options.outputFile || outputFile;
  const existing = readExisting(targetFile) || {};
  const previousCompetitions = existingCompetitions(existing);
  const token = options.token ?? process.env.FOOTBALL_DATA_TOKEN;
  const competitions = {};
  for (const config of Object.values(COMPETITIONS)) {
    competitions[config.key] = await updateCompetition(config, { existing: previousCompetitions[config.key], token, now, fetch: options.fetch });
  }
  if (!competitions.laliga?.standings?.length && !previousCompetitions.laliga?.standings?.length) {
    throw new Error("No fue posible obtener ni conservar una clasificación válida de LaLiga.");
  }
  const squads = {
    men: await updateSquad("men", { existing: existing.squads?.men, competition: competitions.laliga, token, now, fetch: options.fetch }),
    women: await updateSquad("women", { existing: existing.squads?.women, competition: competitions.ligaF, token, now, fetch: options.fetch })
  };
  const freshParts = [...Object.values(competitions), ...Object.values(squads)].filter((part) => part.availability === "available").length;
  const laliga = competitions.laliga;
  const payload = {
    schemaVersion: 2,
    updatedAt: freshParts ? now.toISOString() : existing.updatedAt || null,
    competitions,
    squads,
    refresh: { status: freshParts ? "fresh" : "stale", attemptedAt: now.toISOString(), freshParts, totalParts: 6 },
    // Alias de compatibilidad para versiones anteriores de la portada.
    competition: laliga.competition,
    source: laliga.source,
    standings: laliga.standings,
    recentResults: laliga.recentResults,
    upcomingMatches: laliga.upcomingMatches,
    realMadrid: laliga.realMadrid
  };
  writeJsonAtomic(targetFile, payload);
  const mirrorFile = options.publicOutputFile !== undefined ? options.publicOutputFile : (options.outputFile || (process.env.SPORTS_FILE && !process.env.PUBLIC_SPORTS_FILE) ? null : publicOutputFile);
  if (mirrorFile) writeJsonAtomic(mirrorFile, payload);
  console.log(`Datos deportivos guardados: ${Object.keys(competitions).length} competiciones; plantillas masculina y femenina; ${freshParts}/6 bloques actualizados.`);
  return payload;
}
if (require.main === module) {
  main().catch((error) => {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  });
}
module.exports = {
  COMPETITIONS,
  buildCompetitionPayload,
  buildPayload,
  collectAthleteNodes,
  collectTeamNodes,
  canonicalPosition,
  currentSeasonStart,
  espnDateWindows,
  flattenStandingEntries,
  isCompletedMatch,
  isRealMadrid,
  loadCompetitionFromEspn,
  loadCompetitionFromFootballData,
  loadCompetitionFromApiFootball,
  loadCompetitionFromGoalApi,
  loadFromEspn,
  loadFromFootballData,
  main,
  mapEspnAthlete,
  mapEspnEvent,
  mapEspnStanding,
  mapFootballDataMatch,
  mapFootballDataPlayer,
  mapFootballDataStanding,
  mergeOfficialPlayers,
  verifiedPlayerPhoto,
  officialPhotoLinks,
  fillOfficialPhotos,
  mergePlayers,
  parseOfficialSquad,
  snapshotPlayers,
  splitMatches
};
