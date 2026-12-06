"use strict";

const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const outputFile = process.env.SPORTS_FILE || path.join(root, "data", "sports.json");
const publicOutputFile = process.env.PUBLIC_SPORTS_FILE || path.join(root, "public", "data", "sports.json");
const FOOTBALL_DATA_BASE = "https://api.football-data.org/v4";
const ESPN_BASE = "https://site.api.espn.com/apis";
const LALIGA_CODE = "PD";
const ESPN_LEAGUE = "esp.1";
const REAL_MADRID_ESPN_ID = "86";
const REQUEST_TIMEOUT_MS = 20_000;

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
      headers: { "user-agent": "RealHalaMadrid/1.0 (+sports-data)", ...(options.headers || {}) },
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`${response.status} ${response.statusText} al consultar ${url}`);
    return await response.json();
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

function mapFootballDataMatch(match) {
  const completed = match.status === "FINISHED";
  return {
    id: clean(match.id),
    utcDate: match.utcDate || null,
    competition: clean(match.competition?.name || "LaLiga"),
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

function mapEspnEvent(event) {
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
    competition: clean(event.league?.name || competition.type?.text || "LaLiga"),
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
  const recentResults = sorted
    .filter((match) => isCompletedMatch(match, now))
    .slice(-20)
    .reverse();
  const upcomingMatches = sorted
    .filter((match) => !isCompletedMatch(match, now) && Date.parse(match.utcDate) >= nowMs - 3_600_000)
    .slice(0, 20);
  return { recentResults, upcomingMatches };
}

function realMadridSummary(standings, recentResults, upcomingMatches) {
  const standing = standings.find((row) => isRealMadrid(row.team)) || null;
  const relevant = (match) => isRealMadrid(match.homeTeam) || isRealMadrid(match.awayTeam);
  return {
    ...(standing || {}),
    recentResults: recentResults.filter(relevant).slice(0, 5),
    nextMatch: upcomingMatches.find(relevant) || null
  };
}

function buildPayload({ standings, matches, source, sourceUrl, now = new Date(), seasonStart = currentSeasonStart(now) }) {
  const orderedStandings = standings
    .filter((row) => row.team)
    .sort((a, b) => a.position - b.position);
  const { recentResults, upcomingMatches } = splitMatches(matches, now);
  return {
    competition: { code: LALIGA_CODE, name: "LaLiga", country: "España", season: seasonLabel(seasonStart) },
    updatedAt: now.toISOString(),
    source: { name: source, url: sourceUrl, retrievedAt: now.toISOString() },
    standings: orderedStandings,
    recentResults,
    upcomingMatches,
    realMadrid: realMadridSummary(orderedStandings, recentResults, upcomingMatches)
  };
}

async function loadFromFootballData({ token, now = new Date(), fetch: customFetch } = {}) {
  if (!token) throw new Error("FOOTBALL_DATA_TOKEN no configurado");
  const headers = { "X-Auth-Token": token };
  const from = isoDate(addDays(now, -30));
  const to = isoDate(addDays(now, 60));
  const [standingBody, matchBody] = await Promise.all([
    fetchJson(`${FOOTBALL_DATA_BASE}/competitions/${LALIGA_CODE}/standings`, { headers, fetch: customFetch }),
    fetchJson(`${FOOTBALL_DATA_BASE}/competitions/${LALIGA_CODE}/matches?dateFrom=${from}&dateTo=${to}`, { headers, fetch: customFetch })
  ]);
  const total = (standingBody.standings || []).find((item) => item.type === "TOTAL") || standingBody.standings?.[0];
  const standings = (total?.table || []).map(mapFootballDataStanding);
  const matches = (matchBody.matches || []).map(mapFootballDataMatch);
  if (standings.length < 10) throw new Error("football-data.org no devolvió una clasificación completa");
  return buildPayload({ standings, matches, source: "football-data.org", sourceUrl: "https://www.football-data.org/", now });
}

async function loadFromEspn({ now = new Date(), fetch: customFetch } = {}) {
  const season = currentSeasonStart(now);
  const from = compactDate(addDays(now, -30));
  const to = compactDate(addDays(now, 60));
  const standingsUrl = `${ESPN_BASE}/v2/sports/soccer/${ESPN_LEAGUE}/standings?region=es&lang=es&contentorigin=espn&isqualified=true&level=2&sort=rank:asc`;
  const scoreboardUrl = `${ESPN_BASE}/site/v2/sports/soccer/${ESPN_LEAGUE}/scoreboard?dates=${from}-${to}&limit=200`;
  const teamScheduleUrl = `${ESPN_BASE}/site/v2/sports/soccer/${ESPN_LEAGUE}/teams/${REAL_MADRID_ESPN_ID}/schedule?season=${season}`;
  const [standingBody, scoreboardBody, teamBody] = await Promise.all([
    fetchJson(standingsUrl, { fetch: customFetch }),
    fetchJson(scoreboardUrl, { fetch: customFetch }),
    fetchJson(teamScheduleUrl, { fetch: customFetch })
  ]);
  const standings = flattenStandingEntries(standingBody).map(mapEspnStanding);
  const matches = [...(scoreboardBody.events || []), ...(teamBody.events || [])].map(mapEspnEvent);
  if (standings.length < 10) throw new Error("ESPN no devolvió una clasificación completa");
  return buildPayload({ standings, matches, source: "ESPN", sourceUrl: "https://www.espn.com/soccer/league/_/name/esp.1", now, seasonStart: season });
}

async function main(options = {}) {
  const now = options.now || new Date();
  const existing = readExisting(options.outputFile || outputFile);
  const errors = [];
  let payload;

  try {
    payload = await loadFromFootballData({ token: options.token ?? process.env.FOOTBALL_DATA_TOKEN, now, fetch: options.fetch });
  } catch (error) {
    errors.push(`football-data.org: ${error.message}`);
    console.warn(`Fuente principal no disponible: ${error.message}`);
  }

  if (!payload) {
    try {
      payload = await loadFromEspn({ now, fetch: options.fetch });
    } catch (error) {
      errors.push(`ESPN: ${error.message}`);
      console.warn(`Fuente alternativa no disponible: ${error.message}`);
    }
  }

  if (!payload) {
    if (!existing?.standings?.length) throw new Error(`No fue posible actualizar los datos deportivos. ${errors.join(" | ")}`);
    payload = {
      ...existing,
      refresh: { status: "stale", attemptedAt: now.toISOString(), errors }
    };
    console.warn("Se conserva la última instantánea deportiva válida.");
  } else {
    payload.refresh = { status: "fresh", attemptedAt: now.toISOString(), errors };
  }

  const targetFile = options.outputFile || outputFile;
  writeJsonAtomic(targetFile, payload);
  const mirrorFile = options.publicOutputFile !== undefined
    ? options.publicOutputFile
    : (options.outputFile || (process.env.SPORTS_FILE && !process.env.PUBLIC_SPORTS_FILE) ? null : publicOutputFile);
  if (mirrorFile) writeJsonAtomic(mirrorFile, payload);
  console.log(`Datos deportivos guardados: ${payload.standings?.length || 0} equipos, ${payload.recentResults?.length || 0} resultados y ${payload.upcomingMatches?.length || 0} próximos partidos.`);
  return payload;
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  });
}

module.exports = {
  buildPayload,
  currentSeasonStart,
  flattenStandingEntries,
  isCompletedMatch,
  isRealMadrid,
  loadFromEspn,
  loadFromFootballData,
  main,
  mapEspnEvent,
  mapEspnStanding,
  mapFootballDataMatch,
  mapFootballDataStanding,
  splitMatches
};
