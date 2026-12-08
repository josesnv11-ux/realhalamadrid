(() => {
  "use strict";

  const state = {
    news: [],
    sports: null,
    activeMenCompetition: "laliga",
    activeSquad: "men"
  };
  const routes = new Set(["inicio", "noticias", "fichajes", "partidos", "clasificacion-resultados", "plantillas", "femenino"]);
  const competitionNames = {
    laliga: "LaLiga",
    champions: "Champions League",
    ligaF: "Liga F",
    womenChampions: "Champions femenina"
  };
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

  function clean(value) {
    return String(value ?? "").replace(/\s+/g, " ").trim();
  }

  function escapeHtml(value) {
    return clean(value).replace(/[&<>'"]/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;"
    })[character]);
  }

  function safeUrl(value, fallback = "") {
    try {
      const url = new URL(clean(value), window.location.origin);
      if (!["http:", "https:"].includes(url.protocol)) return fallback;
      return url.href;
    } catch {
      return fallback;
    }
  }

  function normalizeText(value) {
    return clean(value).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  }

  function isRealMadrid(value) {
    return normalizeText(value).includes("real madrid");
  }

  function isDemo(article) {
    return /demostracion|articulo de ejemplo|asi se vera una noticia completa/.test(normalizeText(`${article.category} ${article.title} ${article.summary}`));
  }

  function isTransfer(article) {
    return /\b(fichaje|fichajes|traspaso|mercado|rumor|renovacion|cesion|cedido|agente|contrato|clausula|oferta)\b/.test(
      normalizeText([article.category, article.section, article.informationType, article.title, article.summary, article.excerpt].join(" "))
    );
  }

  function isWomenArticle(article) {
    if (["women", "women-team", "femenino", "rm-femenino"].includes(normalizeText(article.team || article.audience || article.section))) return true;
    return /\b(real madrid femenino|equipo femenino|futbol femenino|liga f|champions femenina|women'?s champions|uwcl|primera division femenina)\b/.test(
      normalizeText([article.category, article.section, article.title, article.summary, article.excerpt, article.content].join(" "))
    );
  }

  function articleDate(article) {
    for (const value of [article.publishedAt, article.date, article.createdAt, article.updatedAt]) {
      const parsed = Date.parse(value);
      if (Number.isFinite(parsed)) return parsed;
    }
    return 0;
  }

  function imageFor(article) {
    const candidates = [article.imageUrl, article.image, article.coverImage, article.thumbnail, article.heroImage];
    const external = candidates.map((value) => safeUrl(value)).find(Boolean);
    if (external) return external;
    return isTransfer(article) ? "/assets/transfer-default.svg" : "/assets/news-default.svg";
  }

  function categoryFor(article) {
    if (isWomenArticle(article) && isTransfer(article)) return "Femenino · Fichajes";
    if (isWomenArticle(article)) return "Femenino";
    return isTransfer(article) ? "Fichajes" : clean(article.category) || "Noticias";
  }

  function articleSummary(article) {
    return clean(article.summary || article.excerpt || article.description || (article.paragraphs || [])[0]);
  }

  function articleSlug(article) {
    return clean(article.slug || article.id || article.title)
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 100);
  }

  function dateTime(value, options = {}) {
    if (value === null || value === undefined || value === "" || value === 0) return "Fecha pendiente";
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return "Fecha pendiente";
    return new Intl.DateTimeFormat("es-ES", {
      timeZone: "Europe/Madrid",
      day: "numeric",
      month: "short",
      year: options.year === false ? undefined : "numeric",
      hour: options.time ? "2-digit" : undefined,
      minute: options.time ? "2-digit" : undefined
    }).format(date);
  }

  function compactMatchDate(value) {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return "Fecha pendiente";
    const parts = new Intl.DateTimeFormat("es-ES", {
      timeZone: "Europe/Madrid", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false
    }).formatToParts(date);
    const part = (type) => parts.find((item) => item.type === type)?.value || "";
    return `${part("day")} ${part("month").replace(".", "")} · ${part("hour")}:${part("minute")}`;
  }

  function relativeFreshness(value) {
    const timestamp = Date.parse(value);
    if (!Number.isFinite(timestamp)) return "pendiente de la primera actualización";
    const hours = Math.max(0, (Date.now() - timestamp) / 3_600_000);
    if (hours < 1) return "actualizado hace menos de una hora";
    if (hours < 24) return `actualizado hace ${Math.round(hours)} h`;
    return `actualizado el ${dateTime(value)}`;
  }

  async function fetchFirst(urls) {
    let lastError;
    for (const url of urls) {
      try {
        const response = await fetch(url, { cache: "no-store" });
        if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
        return await response.json();
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new Error("No se encontraron datos");
  }

  function unwrapNews(value) {
    if (Array.isArray(value)) return value;
    for (const key of ["news", "articles", "items", "posts"]) if (Array.isArray(value?.[key])) return value[key];
    return [];
  }

  function normalizeSports(value) {
    const emptyCompetition = (name) => ({
      competition: { name, season: "actual" }, standings: [], recentResults: [], upcomingMatches: [],
      source: { name: "Pendiente de una fuente fiable", url: "" }, availability: "pending"
    });
    const legacyLaLiga = value?.standings || value?.recentResults || value?.upcomingMatches ? value : null;
    const competitions = {
      laliga: value?.competitions?.laliga || legacyLaLiga || emptyCompetition("LaLiga"),
      champions: value?.competitions?.champions || emptyCompetition("Champions League"),
      ligaF: value?.competitions?.ligaF || emptyCompetition("Liga F"),
      womenChampions: value?.competitions?.womenChampions || emptyCompetition("Champions femenina")
    };
    return {
      ...value,
      updatedAt: value?.updatedAt || competitions.laliga?.updatedAt || null,
      competitions,
      squads: {
        men: value?.squads?.men || { players: [], source: { name: "Pendiente de una fuente fiable", url: "" }, availability: "pending" },
        women: value?.squads?.women || { players: [], source: { name: "Pendiente de una fuente fiable", url: "" }, availability: "pending" }
      }
    };
  }

  function newsCard(article) {
    const slug = articleSlug(article);
    return `<article class="news-card">
      <a href="#articulo/${escapeHtml(slug)}" aria-label="Leer ${escapeHtml(article.title)}">
        <div class="image"><img src="${escapeHtml(imageFor(article))}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.src='/assets/news-default.svg'"></div>
        <div class="body"><span class="eyebrow">${escapeHtml(categoryFor(article))}</span><h3>${escapeHtml(article.title)}</h3><p>${escapeHtml(articleSummary(article).slice(0, 190))}</p>
          <div class="meta"><time datetime="${escapeHtml(article.publishedAt || article.date || "")}">${escapeHtml(dateTime(articleDate(article)))}</time><span>${escapeHtml(article.sourceName || article.sources?.[0]?.sourceName || "Real Hala Madrid")}</span></div>
        </div>
      </a>
    </article>`;
  }

  function compactCard(article) {
    return `<a class="compact-card" href="#articulo/${escapeHtml(articleSlug(article))}"><img src="${escapeHtml(imageFor(article))}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.src='/assets/transfer-default.svg'"><span><strong>${escapeHtml(article.title)}</strong><small>${escapeHtml(dateTime(articleDate(article)))}</small></span></a>`;
  }

  function renderFeatured(article) {
    const target = $("#featured-story");
    target.classList.remove("skeleton");
    target.removeAttribute("aria-busy");
    if (!article) {
      target.innerHTML = `<div><span class="eyebrow">ACTUALIDAD</span><h1>La actualidad del Madrid, en un solo lugar</h1><p>Las noticias publicadas aparecerán aquí automáticamente.</p></div>`;
      return;
    }
    target.style.setProperty("--featured-image", `url("${imageFor(article).replace(/["\\]/g, "")}")`);
    target.innerHTML = `<a class="featured-link" href="#articulo/${escapeHtml(articleSlug(article))}" aria-label="Leer ${escapeHtml(article.title)}"></a><div><span class="eyebrow">DESTACADO · ${escapeHtml(categoryFor(article))}</span><h1>${escapeHtml(article.title)}</h1><p>${escapeHtml(articleSummary(article).slice(0, 245))}</p><div class="meta"><time>${escapeHtml(dateTime(articleDate(article), { time: true }))}</time><span>${escapeHtml(article.sourceName || article.sources?.[0]?.sourceName || "Real Hala Madrid")}</span></div></div>`;
  }

  function selectFeatured(news) {
    if (!news.length) return null;
    const now = Date.now();
    return [...news].sort((a, b) => {
      const score = (article) => {
        const hours = Math.max(0, (now - articleDate(article)) / 3_600_000);
        const recency = Math.max(0, 120 - hours);
        const type = normalizeText(article.informationType);
        const title = normalizeText(article.title);
        return recency + (/oficial|confirmado/.test(type) ? 30 : 0) + (/lesion|fichaje|partido|resultado|convocatoria|renovacion/.test(title) ? 12 : 0) + (imageFor(article).startsWith("http") ? 8 : 0);
      };
      return score(b) - score(a);
    })[0];
  }

  function renderNews() {
    const featured = selectFeatured(state.news);
    renderFeatured(featured);
    const latest = state.news.filter((item) => item !== featured).slice(0, 6);
    $("#latest-news").innerHTML = latest.length ? latest.map(newsCard).join("") : `<p class="empty-state">Las próximas noticias aparecerán aquí al publicarse.</p>`;
    $("#all-news").innerHTML = state.news.length ? state.news.map(newsCard).join("") : `<p class="empty-state">Todavía no hay noticias publicadas.</p>`;
    const transfers = state.news.filter(isTransfer);
    $("#home-transfers").innerHTML = transfers.slice(0, 4).map(compactCard).join("") || `<p class="empty-state">No hay novedades de mercado en este momento.</p>`;
    $("#all-transfers").innerHTML = transfers.length ? transfers.map(newsCard).join("") : `<p class="empty-state">No hay noticias de fichajes publicadas.</p>`;
    const womenNews = state.news.filter(isWomenArticle);
    $("#women-news").innerHTML = womenNews.length ? womenNews.slice(0, 12).map(newsCard).join("") : `<p class="empty-state">No hay noticias femeninas verificadas en este momento. Solo se mostrarán artículos identificados de forma explícita y con fuente.</p>`;
    const womenTransfers = womenNews.filter(isTransfer);
    $("#women-transfers").innerHTML = womenTransfers.length ? womenTransfers.slice(0, 6).map(compactCard).join("") : `<p class="empty-state">No hay novedades verificadas de mercado del femenino.</p>`;
  }

  function matchDate(match) {
    return Date.parse(match?.utcDate || match?.date || match?.startTime || 0);
  }

  function isCompletedMatch(match) {
    if (match?.completed === true) return true;
    const status = normalizeText(match?.status).replace(/[\s-]+/g, "_");
    if (/^(finished|full_time|final|completed|awarded|after_extra_time|after_penalties|status_final|status_full_time)$/.test(status)) return true;
    const hasScore = [match?.homeScore, match?.awayScore].every((value) => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value)));
    return hasScore && matchDate(match) <= Date.now();
  }

  function teamLine(name, crest) {
    const logo = safeUrl(crest);
    return `<span class="team-line">${logo ? `<img src="${escapeHtml(logo)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ""}<span>${escapeHtml(name)}</span></span>`;
  }

  function fixture(match) {
    const complete = isCompletedMatch(match);
    const realMadrid = isRealMadrid(match.homeTeam) || isRealMadrid(match.awayTeam);
    const score = complete ? `${match.homeScore ?? "–"} · ${match.awayScore ?? "–"}` : compactMatchDate(match.utcDate);
    return `<article class="fixture${realMadrid ? " highlight" : ""}"><time datetime="${escapeHtml(match.utcDate || "")}">${escapeHtml(dateTime(matchDate(match), { year: false }))}<br>${escapeHtml(match.matchday ? `Jornada ${match.matchday}` : clean(match.stage || match.competition || "Competición"))}</time><div class="teams">${teamLine(match.homeTeam, match.homeCrest)}${teamLine(match.awayTeam, match.awayCrest)}</div><div class="score">${escapeHtml(score)}<small>${complete ? "Final" : "Próximo"}</small></div></article>`;
  }

  function renderFixtureList(selectorOrNode, matches, emptyText) {
    const target = typeof selectorOrNode === "string" ? $(selectorOrNode) : selectorOrNode;
    target.innerHTML = matches.length ? matches.map(fixture).join("") : `<p class="empty-state">${escapeHtml(emptyText)}</p>`;
  }

  function validCompetition(key) {
    return state.sports?.competitions?.[key] || null;
  }

  function allMadridMatches(keys, field) {
    const seen = new Set();
    return keys.flatMap((key) => validCompetition(key)?.[field] || []).filter((match) => {
      const relevant = isRealMadrid(match.homeTeam) || isRealMadrid(match.awayTeam);
      const id = match.id || [match.utcDate, match.homeTeam, match.awayTeam].join("|");
      if (!relevant || seen.has(id)) return false;
      seen.add(id);
      return true;
    }).sort((a, b) => field === "recentResults" ? matchDate(b) - matchDate(a) : matchDate(a) - matchDate(b));
  }

  function renderNextMatch(match) {
    const target = $("#next-match-card");
    target.classList.remove("skeleton");
    target.removeAttribute("aria-busy");
    if (!match) {
      target.innerHTML = `<div><span class="label">PRÓXIMO PARTIDO</span><strong>Calendario pendiente</strong><time>Se actualizará cuando exista una fuente disponible.</time></div>`;
      return;
    }
    target.innerHTML = `<div><span class="label">PRÓXIMO PARTIDO</span><strong>${escapeHtml(dateTime(match.utcDate, { time: true }))}</strong><time>${escapeHtml(match.venue || "Estadio por confirmar")}</time></div><div class="match-teams"><span class="team">${teamLine(match.homeTeam, match.homeCrest)}</span><span class="versus">VS</span><span class="team">${teamLine(match.awayTeam, match.awayCrest)}</span></div><div class="competition">${escapeHtml(match.competition || "Competición")}<br>${escapeHtml(match.matchday ? `Jornada ${match.matchday}` : match.stage || "")}</div>`;
  }

  function renderTableSummary(realMadrid) {
    const target = $("#table-summary");
    target.classList.remove("skeleton");
    target.removeAttribute("aria-busy");
    if (!realMadrid?.position) {
      target.innerHTML = `<div><span class="label">LALIGA</span><strong>Clasificación</strong><p>Consulta la tabla completa.</p></div><span class="position-badge">—</span>`;
      return;
    }
    target.innerHTML = `<div><span class="label">LALIGA · REAL MADRID</span><strong>${escapeHtml(realMadrid.points)} puntos</strong><p>${escapeHtml(realMadrid.played)} partidos · diferencia ${realMadrid.goalDifference > 0 ? "+" : ""}${escapeHtml(realMadrid.goalDifference)}</p></div><span class="position-badge">${escapeHtml(realMadrid.position)}º</span>`;
  }

  function zoneClass(key, position, length) {
    if (key === "champions" || key === "womenChampions") {
      if (position <= 8) return " direct";
      if (position <= Math.min(24, length)) return " playoff";
      return " eliminated";
    }
    if (position <= 4) return " champions";
    if (position > length - 3) return " relegation";
    return "";
  }

  function legendFor(key) {
    if (key === "champions" || key === "womenChampions") return `<span class="dot direct"></span>Octavos <span class="dot playoff"></span>Playoff <span class="dot eliminated"></span>Eliminación`;
    return `<span class="dot champions"></span>Champions <span class="dot relegation"></span>Descenso`;
  }

  function standingsRows(competition, key) {
    const rows = competition?.standings || [];
    return rows.map((row, index) => {
      const position = Number(row.position) || index + 1;
      const realMadrid = isRealMadrid(row.team);
      const crest = safeUrl(row.crest);
      return `<tr class="${realMadrid ? "real-madrid" : ""}${zoneClass(key, position, rows.length)}"><td>${escapeHtml(position)}</td><td class="team-cell">${crest ? `<img src="${escapeHtml(crest)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ""}<span>${escapeHtml(row.team)}${realMadrid ? " · RM" : ""}</span></td><td>${escapeHtml(row.played)}</td><td>${escapeHtml(row.won)}</td><td>${escapeHtml(row.drawn)}</td><td>${escapeHtml(row.lost)}</td><td>${Number(row.goalDifference) > 0 ? "+" : ""}${escapeHtml(row.goalDifference)}</td><td><strong>${escapeHtml(row.points)}</strong></td></tr>`;
    }).join("") || `<tr><td colspan="8">Clasificación temporalmente no disponible. No se mostrarán datos sin verificar.</td></tr>`;
  }

  function competitionSource(competition) {
    const sourceName = clean(competition?.source?.name || "fuente fiable pendiente");
    const sourceUrl = safeUrl(competition?.source?.url);
    const updatedAt = competition?.updatedAt || competition?.source?.retrievedAt;
    return `Fuente: ${sourceUrl ? `<a href="${escapeHtml(sourceUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(sourceName)}</a>` : escapeHtml(sourceName)} · ${escapeHtml(relativeFreshness(updatedAt))}.`;
  }

  function competitionPanelMarkup(competition, key) {
    const name = competition?.competition?.name || competitionNames[key] || "Competición";
    const recent = (competition?.recentResults || []).filter(isCompletedMatch);
    const upcoming = (competition?.upcomingMatches || []).filter((match) => !isCompletedMatch(match) && matchDate(match) >= Date.now() - 3_600_000);
    return `<p class="source-line">${competitionSource(competition)}</p><div class="standings-panel"><div class="panel-title"><div><h2>Clasificación de ${escapeHtml(name)}</h2><p>${escapeHtml(competition?.competition?.season ? `Temporada ${competition.competition.season}` : "Temporada actual")}</p></div><div class="legend">${legendFor(key)}</div></div><div class="table-scroll"><table class="standings-table"><thead><tr><th>Pos.</th><th>Equipo</th><th>PJ</th><th>G</th><th>E</th><th>P</th><th>DG</th><th>Pts.</th></tr></thead><tbody>${standingsRows(competition, key)}</tbody></table></div></div><div class="sports-columns results-area"><section><h2>Últimos resultados</h2><div class="fixtures-list">${recent.length ? recent.slice(0, 20).map(fixture).join("") : `<p class="empty-state">No hay resultados verificados disponibles.</p>`}</div></section><section><h2>Próximos partidos</h2><div class="fixtures-list">${upcoming.length ? upcoming.slice(0, 20).map(fixture).join("") : `<p class="empty-state">No hay próximos partidos verificados disponibles.</p>`}</div></section></div>`;
  }

  function renderMenCompetition() {
    const key = state.activeMenCompetition;
    const competition = validCompetition(key) || {};
    const name = competition.competition?.name || competitionNames[key];
    $("#men-competition-title").textContent = `Clasificación de ${name}`;
    $("#competition-season").textContent = competition.competition?.season ? `Temporada ${competition.competition.season}` : "Temporada actual";
    $("#men-legend").innerHTML = legendFor(key);
    $("#standings-body").innerHTML = standingsRows(competition, key);
    $("#men-results-title").textContent = `Últimos resultados de ${name}`;
    $("#men-upcoming-title").textContent = `Próximos partidos de ${name}`;
    renderFixtureList("#league-results", (competition.recentResults || []).filter(isCompletedMatch).slice(0, 20), "No hay resultados verificados disponibles.");
    renderFixtureList("#league-upcoming", (competition.upcomingMatches || []).filter((match) => !isCompletedMatch(match)).slice(0, 20), "No hay próximos partidos verificados disponibles.");
    $("#sports-source").innerHTML = competitionSource(competition);
  }

  function renderSports() {
    const laliga = validCompetition("laliga") || {};
    const upcoming = allMadridMatches(["laliga", "champions"], "upcomingMatches").filter((match) => !isCompletedMatch(match));
    const recent = allMadridMatches(["laliga", "champions"], "recentResults").filter(isCompletedMatch);
    renderNextMatch(upcoming[0] || laliga.realMadrid?.nextMatch || null);
    renderTableSummary(laliga.realMadrid || null);
    renderFixtureList("#madrid-upcoming", upcoming.slice(0, 12), "No hay próximos partidos verificados disponibles.");
    renderFixtureList("#madrid-results", recent.slice(0, 12), "No hay resultados verificados disponibles.");
    renderMenCompetition();
    $("#liga-f-panel").innerHTML = competitionPanelMarkup(validCompetition("ligaF"), "ligaF");
    $("#women-champions-panel").innerHTML = competitionPanelMarkup(validCompetition("womenChampions"), "womenChampions");
    renderSquads();
  }

  function playerInitials(name) {
    return clean(name).split(" ").filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "RM";
  }

  function displayPosition(value) {
    const position = normalizeText(value);
    if (/goalkeeper|keeper|portero|portera|arquero|arquera/.test(position)) return "Portero/a";
    if (/defender|defence|defensa|back/.test(position)) return "Defensa";
    if (/midfielder|midfield|centrocampista|medio/.test(position)) return "Centrocampista";
    if (/forward|attacker|striker|delantero|delantera|ataque/.test(position)) return "Delantero/a";
    return clean(value) || "Posición no facilitada";
  }

  function displayNationality(value) {
    const countries = {
      spain: "España", spanish: "España", belgium: "Bélgica", belgian: "Bélgica",
      germany: "Alemania", german: "Alemania", ukraine: "Ucrania", ukrainian: "Ucrania",
      netherlands: "Países Bajos", dutch: "Países Bajos", france: "Francia", french: "Francia",
      brazil: "Brasil", brazilian: "Brasil", portugal: "Portugal", portuguese: "Portugal",
      england: "Inglaterra", english: "Inglaterra", sweden: "Suecia", swedish: "Suecia",
      denmark: "Dinamarca", danish: "Dinamarca", scotland: "Escocia", scottish: "Escocia"
    };
    return countries[normalizeText(value)] || clean(value);
  }

  function playerCard(player) {
    const name = clean(player.name || player.displayName);
    const photo = safeUrl(player.photo || player.headshot || player.image);
    const shirt = clean(player.shirtNumber || player.jersey || player.number);
    const position = displayPosition(player.position);
    const details = [displayNationality(player.nationality), clean(player.age ? `${player.age} años` : "")].filter(Boolean).join(" · ");
    return `<article class="player-card"><div class="player-photo">${photo ? `<img src="${escapeHtml(photo)}" alt="${escapeHtml(name)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentElement.innerHTML='<span>${escapeHtml(playerInitials(name))}</span>'">` : `<span>${escapeHtml(playerInitials(name))}</span>`}${shirt ? `<b aria-label="Dorsal ${escapeHtml(shirt)}">${escapeHtml(shirt)}</b>` : ""}</div><div class="player-info"><p>${escapeHtml(position)}</p><h3>${escapeHtml(name)}</h3>${details ? `<small>${escapeHtml(details)}</small>` : ""}</div></article>`;
  }

  function squadSourceLine(squad) {
    const sourceName = clean(squad?.source?.name || "Fuente fiable pendiente");
    const sourceUrl = safeUrl(squad?.source?.url);
    const freshness = relativeFreshness(squad?.updatedAt || squad?.source?.retrievedAt);
    return `${sourceUrl ? `<a href="${escapeHtml(sourceUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(sourceName)}</a>` : escapeHtml(sourceName)} · ${escapeHtml(freshness)}. Las fotografías solo aparecen cuando las facilita la fuente.`;
  }

  function renderSquadInto(target, squad, inline = false) {
    const players = Array.isArray(squad?.players) ? squad.players.filter((player) => clean(player.name || player.displayName)) : [];
    target.innerHTML = players.length ? players.map(playerCard).join("") : `<p class="empty-state wide">Plantilla temporalmente no disponible. No se mostrarán nombres, dorsales o fotografías sin una fuente fiable.</p>`;
    if (!inline) $("#squad-source").innerHTML = squadSourceLine(squad);
  }

  function renderSquads() {
    const squad = state.sports?.squads?.[state.activeSquad] || {};
    renderSquadInto($("#squad-grid"), squad);
  }

  function renderArticle(slug) {
    const article = state.news.find((item) => articleSlug(item) === slug);
    const target = $("#article-content");
    $(".back-link").href = article && isWomenArticle(article) ? "#femenino" : "#noticias";
    $(".back-link").textContent = article && isWomenArticle(article) ? "← Volver a Femenino" : "← Volver a noticias";
    if (!article) {
      target.innerHTML = `<div class="article-body"><h1>Noticia no encontrada</h1><p>Puede que el artículo se haya actualizado o retirado.</p></div>`;
      return;
    }
    const paragraphs = Array.isArray(article.paragraphs) && article.paragraphs.length ? article.paragraphs : clean(article.content || article.body).split(/\n{2,}/).filter(Boolean);
    const sources = (article.sources || []).map((source) => ({ name: clean(source.sourceName || source.name || "Fuente original"), url: safeUrl(source.sourceUrl || source.url) })).filter((source) => source.url);
    if (!sources.length && safeUrl(article.sourceUrl)) sources.push({ name: clean(article.sourceName || "Fuente original"), url: safeUrl(article.sourceUrl) });
    target.innerHTML = `<img class="article-hero" src="${escapeHtml(imageFor(article))}" alt="" referrerpolicy="no-referrer" onerror="this.src='/assets/news-default.svg'"><div class="article-body"><span class="eyebrow">${escapeHtml(categoryFor(article))}</span><h1>${escapeHtml(article.title)}</h1><p class="lead">${escapeHtml(articleSummary(article))}</p><div class="article-meta">Publicado ${escapeHtml(dateTime(articleDate(article), { time: true }))}</div><div class="copy">${paragraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join("")}</div>${sources.length ? `<aside class="sources"><h2>Fuentes</h2>${sources.map((source) => `<a href="${escapeHtml(source.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(source.name)}</a>`).join(" · ")}</aside>` : ""}</div>`;
    document.title = `${article.title} — Real Hala Madrid`;
  }

  function activateButtons(selector, activeButton) {
    $$(selector).forEach((button) => button.setAttribute("aria-selected", String(button === activeButton)));
  }

  function setupTabs() {
    $$('[data-competition-tab]').forEach((button) => button.addEventListener("click", () => {
      state.activeMenCompetition = button.dataset.competitionTab;
      activateButtons('[data-competition-tab]', button);
      renderMenCompetition();
    }));
    $$('[data-women-tab]').forEach((button) => button.addEventListener("click", () => {
      activateButtons('[data-women-tab]', button);
      $$('[data-women-panel]').forEach((panel) => { panel.hidden = panel.dataset.womenPanel !== button.dataset.womenTab; });
    }));
    $$('[data-squad-tab]').forEach((button) => button.addEventListener("click", () => {
      state.activeSquad = button.dataset.squadTab;
      activateButtons('[data-squad-tab]', button);
      renderSquads();
    }));
  }

  function route() {
    const raw = location.hash.replace(/^#/, "") || "inicio";
    const [name, ...parts] = raw.split("/");
    const routeName = name === "articulo" ? "article" : routes.has(name) ? name : "inicio";
    $$(".view").forEach((view) => { view.hidden = view.dataset.view !== routeName; });
    $$(".main-nav a").forEach((link) => {
      const activeRoute = routeName === "article" ? (isWomenArticle(state.news.find((item) => articleSlug(item) === parts.join("/")) || {}) ? "femenino" : "noticias") : routeName;
      if (link.dataset.route === activeRoute) link.setAttribute("aria-current", "page"); else link.removeAttribute("aria-current");
    });
    if (routeName === "article") renderArticle(parts.join("/"));
    else document.title = routeName === "inicio" ? "Real Hala Madrid — Actualidad madridista" : `${$("[data-view='${routeName}'] h1")?.textContent || "Real Hala Madrid"} — Real Hala Madrid`;
    $("#main-nav").classList.remove("open");
    $(".menu-toggle").setAttribute("aria-expanded", "false");
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function setupNavigation() {
    $(".menu-toggle").addEventListener("click", (event) => {
      const nav = $("#main-nav");
      const open = nav.classList.toggle("open");
      event.currentTarget.setAttribute("aria-expanded", String(open));
    });
    window.addEventListener("hashchange", route);
  }

  async function init() {
    setupNavigation();
    setupTabs();
    const status = $("#data-status");
    const [newsResult, sportsResult] = await Promise.allSettled([
      fetchFirst(["/data/news.json", "../data/news.json", "/api/news"]),
      fetchFirst(["/data/sports.json", "../data/sports.json", "/api/sports"])
    ]);
    if (newsResult.status === "fulfilled") state.news = unwrapNews(newsResult.value).filter((article) => article && article.title && !isDemo(article)).sort((a, b) => articleDate(b) - articleDate(a));
    state.sports = normalizeSports(sportsResult.status === "fulfilled" ? sportsResult.value : {});
    renderNews();
    renderSports();
    route();
    const problems = [newsResult, sportsResult].filter((result) => result.status === "rejected").length;
    status.textContent = problems ? "Algunos datos no están disponibles" : relativeFreshness(state.sports?.updatedAt || state.news[0]?.publishedAt);
  }

  document.addEventListener("DOMContentLoaded", init);
})();
