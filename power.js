/* Power Rankings & Power Lines. Uses the existing live Sleeper power calculation. */
(function () {
  "use strict";
  const root = document.getElementById("powerGrid");
  if (!root) return;
  const mq = matchMedia("(max-width:760px)");
  const reducedMQ = matchMedia("(prefers-reduced-motion: reduce)");
  const state = { selected: null, hover: null, pos: 0, playing: false, mobileMode: "overview", all: false, rankWeek: null };
  let T = [], byId = {}, weeks = [], N = 0, production = {}, initialized = false;
  let raf = 0, geom = null, lastWidth = 0, observer = null;
  const POST_START = 15, CUTOFF = 6;
  const $ = s => root.querySelector(s);
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const num = v => typeof v === "number" && Number.isFinite(v);
  const cats = [["production", "Production"], ["roster", "Roster strength"], ["dynasty", "Dynasty value"], ["draft", "Draft capital"], ["recent", "Recent form"], ["record", "Record"]];
  const trends = { up: "↑ Rising", flat: "→ Steady", down: "↓ Falling" };
  const weekName = i => !i ? "Preseason" : "Week " + weeks[i];
  const rec = t => t.wins + "–" + t.losses + (t.ties ? "–" + t.ties : "");
  const activeId = () => state.hover != null ? state.hover : state.selected;
  const initials = t => String(t.name || "?").replace(/[^\p{L}\p{N} ]/gu, "").trim().split(/\s+/).slice(0, 2).map(x => x[0] || "").join("").toUpperCase() || "?";
  const av = (t, cls = "") => '<span class="av ' + cls + '" aria-hidden="true"><span' + (t.avatar ? ' hidden' : '') + '>' + esc(initials(t)) + '</span>' +
    (t.avatar ? '<img src="' + esc(t.avatar) + '" alt="" loading="lazy">' : "") + '</span>';
  const rankText = r => r == null ? "—" : "#" + r;

  let ownId = null;
  const MINE = "#67c7ff", FOCUS = "#6ee7a0";
  function findOwnTeam() {
    let owner = null;
    try {
      if (typeof FAAB_LOCAL_IDENTITY !== "undefined" && FAAB_LOCAL_IDENTITY) owner = FAAB_LOCAL_IDENTITY;
      else owner = localStorage.getItem("nutLeagueFaabIdentity_v1");
    } catch (_) {}
    if (owner && typeof TEAMS !== "undefined") {
      const team = TEAMS.find(t => String(t.ownerId) === String(owner));
      if (team && byId[team.rosterId]) return team.rosterId;
    }
    const fallback = T.find(t => t.name === "Contenders in Theory");
    return fallback ? fallback.id : (T[0] ? T[0].id : null);
  }
  const teamColor = t => t.id === ownId ? MINE : FOCUS;
  const viewWeek = () => state.rankWeek == null ? N : state.rankWeek;
  const displayRank = t => state.rankWeek == null ? t.rank : (t.series[state.rankWeek] || T.length);
  const displayTeams = () => state.rankWeek == null ? [...T] : [...T].sort((a, b) => displayRank(a) - displayRank(b));

  function change(t) {
    const w = viewWeek();
    if ((state.rankWeek == null && N < 2) || w < 1) return '<span class="change flat" aria-label="No weekly change available">—</span>';
    const a = t.series[w - 1], b = t.series[w];
    if (a == null || b == null) return '<span class="change flat">—</span>';
    const d = a - b;
    if (d > 0) return '<span class="change up" aria-label="Up ' + d + ' places">▲ ' + d + '</span>';
    if (d < 0) return '<span class="change down" aria-label="Down ' + (-d) + ' places">▼ ' + (-d) + '</span>';
    return '<span class="change flat" aria-label="No change">' + (mq.matches ? "—" : "— 0") + '</span>';
  }

  function tangents(p) {
    const n = p.length, d = [], m = new Array(n).fill(0);
    if (n < 2) return m;
    for (let i = 0; i < n - 1; i++) d[i] = (p[i + 1][1] - p[i][1]) / (p[i + 1][0] - p[i][0]);
    m[0] = d[0]; m[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
    for (let i = 0; i < n - 1; i++) {
      if (d[i] === 0) { m[i] = m[i + 1] = 0; continue; }
      const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
      if (s > 9) { const k = 3 / Math.sqrt(s); m[i] = k * a * d[i]; m[i + 1] = k * b * d[i]; }
    }
    return m;
  }
  function path(p) {
    if (!p.length) return "";
    const m = tangents(p);
    let s = "M" + p[0][0].toFixed(2) + " " + p[0][1].toFixed(2);
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[i], b = p[i + 1], dx = b[0] - a[0];
      s += " C" + (a[0] + dx / 3).toFixed(2) + " " + (a[1] + m[i] * dx / 3).toFixed(2) + " " +
        (b[0] - dx / 3).toFixed(2) + " " + (b[1] - m[i + 1] * dx / 3).toFixed(2) + " " + b[0].toFixed(2) + " " + b[1].toFixed(2);
    }
    return s;
  }
  function interp(p, f) {
    const i = Math.min(p.length - 1, Math.floor(f));
    if (i === p.length - 1 || f === i) return p[i];
    const m = tangents(p), u = f - i, dx = p[i + 1][0] - p[i][0];
    const y = (2 * u ** 3 - 3 * u ** 2 + 1) * p[i][1] + (u ** 3 - 2 * u ** 2 + u) * dx * m[i] +
      (-2 * u ** 3 + 3 * u ** 2) * p[i + 1][1] + (u ** 3 - u ** 2) * dx * m[i + 1];
    return [p[i][0] + dx * u, y];
  }

  function spark(t, i) {
    const mobile = mq.matches, W = mobile ? 96 : 170, H = mobile ? 24 : 36;
    const count = Math.max(1, T.length - 1);
    const p = [];
    const start = N >= 1 ? 1 : 0;
    t.series.forEach((r, j) => { if (r != null && j >= start) p.push([3 + (j - start) * (W - 6) / Math.max(1, N - start), 3 + (r - 1) * (H - 6) / count]); });
    if (!p.length) return "";
    const sel = state.selected === t.id;
    const color = t.id === ownId ? MINE : sel ? FOCUS : t.rank === 1 ? "#f3d27f" : "#c3d0e0";
    const d = path(p), id = "np-spark-" + t.id, end = p[p.length - 1];
    return '<svg viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" aria-label="' + esc(t.name) +
      ' standings trend from ' + weekName(start) + ' to ' + weekName(N) + '" role="img"><defs><linearGradient id="' + id +
      '" x1="0" y1="0" x2="0" y2="1"><stop stop-color="' + color + '" stop-opacity=".18"/><stop offset="1" stop-color="' + color +
      '" stop-opacity="0"/></linearGradient></defs>' +
      (sel ? '<path d="' + d + " L" + end[0] + " " + H + " L" + p[0][0] + " " + H + 'Z" fill="url(#' + id + ')"/>' : "") +
      '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="' + (sel ? 2.4 : 2) +
      '" stroke-linecap="round" stroke-linejoin="round"/><circle cx="' + end[0] + '" cy="' + end[1] + '" r="2.6" fill="' + color + '"/></svg>';
  }

  function buildShell() {
    const l = T[0];
    const when = N ? "2026 · Week " + weeks[N] : "2026 · Preseason";
    const post = weeks.filter(w => w >= POST_START);
    const postLabel = post.length ? (post.length === 1 ? "Week " + post[0] : "Weeks " + post[0] + "–" + post[post.length - 1]) : "";
    const tickIdx = N ? Array.from(new Set([0, 1, 2, 3, 4].map(k => Math.round(k * N / 4)))) : [0];
    root.innerHTML =
      '<section class="hero"><div class="hero-copy"><div class="eyebrow">2026 Dynasty Season</div><h2>Power Rankings &amp; Lines</h2>' +
      '<p>See who leads the league today and follow every team across the season.</p></div>' +
      '<button type="button" class="leader" data-select="' + l.id + '" aria-label="Select ' + esc(l.name) + ', number one in power rankings">' +
      av(l, "goldring") + '<span class="leader-copy"><span class="eyebrow">No. 1 power ranking</span><span class="leader-name">' + esc(l.name) +
      '</span><small>' + esc(l.manager) + " · " + rec(l) + ' regular season</small></span><span class="leader-score">' + l.score.toFixed(1) +
      '<small>Power score</small></span><img class="trophy" src="championship-trophy.webp" alt=""></button></section>' +
      '<div class="power-nav"><div class="jump"><button type="button" data-jump="power">Jump to Power Rankings</button>' +
      '<button type="button" data-jump="lines">Jump to Power Lines</button><button type="button" class="bettingjump" data-nav="faab">FAAB Betting Lines →</button></div>' +
      '<div class="mobileswitch"><button type="button" class="active" data-jump="power">Power Rankings</button><button type="button" data-jump="lines">Power Lines</button></div></div>' +
      '<div class="ranklayout" id="powerRankings"><section class="card"><div class="cardhead"><div><h3>Power Rankings</h3><p id="npRankDescription">All ' + T.length +
      ' teams, ranked by their current Power Score — a league-calculated metric.</p></div>' +
      '<div class="weekpicker" role="group" aria-label="Switch ranking week"><button type="button" data-rank-step="-1" aria-label="Previous week">‹</button>' +
      '<select id="npRankWeek" aria-label="Rank teams by week"><option value="current">Current power</option>' +
      weeks.map((w, i) => '<option value="' + i + '">' + weekName(i) + (i ? ' standings' : '') + '</option>').join("") +
      '</select><button type="button" data-rank-step="1" aria-label="Next week">›</button></div></div>' +
      '<div class="tablehead" aria-hidden="true"><span>#</span><span>Team</span><span>W–L</span><span>Standings<br>change</span><span>Standings trend<small class="sparkheader">' + (N ? "W" + weeks[1] + "–W" + weeks[N] : "Preseason") + '</small></span><span class="outlookcol">Outlook</span><span>Power score</span></div>' +
      '<div class="ranklist" id="npRankList"></div><div class="tablefoot">W–L is the regular-season record. ' +
      (N >= 2 ? "Change compares the cumulative standings in Week " + weeks[N] + " with Week " + weeks[N - 1] + ". " : "") +
      (N ? "Sparklines run from Week " + weeks[1] + " through Week " + weeks[N] : "Sparklines show preseason") +
      "; higher is better. All trends, outlooks and scores are league-calculated from live Sleeper data.</div></section>" +
      '<aside class="card detail" id="npDetail" aria-label="Selected team score breakdown"></aside></div>' +
      '<section class="card linescard" id="powerLines"><div class="cardhead"><div><h3>Power Lines</h3><p>Every team’s journey through the 2026 season. League-calculated standings history.</p></div>' +
      '<div class="segmented" id="npControls"></div></div>' +
      '<div class="mobilechoose" id="npChoose" aria-label="Choose a team to highlight"></div>' +
      '<div class="chartwrap"><div class="chart-inner" id="npChart"></div></div>' +
      '<div id="npMobileEnd" class="mobile-end-strip"></div><div class="heatmap-note"><span class="legenddot" id="npMineLegend"><i class="mine"></i><span>Your team: ' + esc(byId[ownId] ? byId[ownId].name : "") + '</span></span><span class="legenddot" id="npFocusLegendWrap"><i></i><span id="npFocusLegend">Highlighted team</span></span>' +
      '<span class="legenddot" id="npOtherLegend"><i class="other"></i>Other teams</span><span class="legenddot"><i class="cut"></i>Top 6 cutoff</span>' +
      (post.length ? '<span class="legenddot"><i class="post"></i>' + postLabel + ': postseason</span>' : "") +
      '<span id="npSwipeHint"></span></div>' +
      '<div class="playback"><button type="button" class="play" id="npPlay" aria-label="Play season"></button><div class="rangebox">' +
      '<input class="range" id="npScrub" type="range" min="0" max="' + N + '" step="0.01" aria-label="Season week scrubber"' + (N ? "" : " disabled") + '>' +
      '<div class="rangeticks">' + tickIdx.map(i => "<span>" + (i === 0 ? "Preseason" : (mq.matches ? "W" : "Week ") + weeks[i]) + "</span>").join("") +
      '</div></div><div class="weekread" id="npWeekRead"></div></div>' +
      '<div class="chartfoot">PRE is the preseason estimate. Later weeks show cumulative standings position' +
      (post.length ? ", including postseason games in " + postLabel : "") + ". The current Power Score is a separate measure.</div></section>";

    renderRanks(true); renderDetail(); renderControls(); renderChart();
  }

  function renderRanks(animate) {
    const list = $("#npRankList");
    const slide = animate === "slide";
    const focusId = document.activeElement && root.contains(document.activeElement) && document.activeElement.matches(".rankrow")
      ? document.activeElement.dataset.row : null;
    const before = new Map();
    if (slide && !reducedMQ.matches) {
      list.querySelectorAll(".rankrow").forEach(el => before.set(el.dataset.row, el.getBoundingClientRect().top));
    }
    const w = viewWeek();
    const range = N ? "standings, W" + weeks[1] + "–" + weeks[N] : "standings, preseason";
    list.innerHTML = displayTeams().map((t, i) => {
      const rank = displayRank(t);
      const rankcls = rank === 1 ? " gold" : rank === 2 ? " second" : rank === 3 ? " third" : "";
      return '<button type="button" class="rankrow' + (animate === true ? " enter" : "") + (state.selected === t.id ? " selected" : "") +
        (t.id === ownId ? " mine" : "") +
        '" style="--i:' + i + '" data-row="' + t.id + '" data-select="' + t.id + '" aria-pressed="' + (state.selected === t.id) + '">' +
        '<span class="rank' + rankcls + '"><span>' + rank + '</span></span><span class="team">' + av(t, rank === 1 ? "goldring" : "") +
        '<span class="teamtext"><span class="teamname">' + esc(t.name) + (t.id === ownId ? '<span class="youtag">You</span>' : "") + '</span><span class="teammeta">' + esc(t.manager) + '</span>' +
        '<span class="mobileonly"><span>' + rec(t) + '</span>' + (w >= 1 && (state.rankWeek != null || N >= 2) ? "<span>·</span>" + change(t) + "<span>vs. " + (w === 1 ? "preseason" : "W" + weeks[w - 1]) + "</span>" : "") +
        '</span></span></span><span class="wl desktoponly">' + rec(t) + '</span><span class="desktoponly">' + change(t) + '</span>' +
        '<span class="spark">' + spark(t, i) + '<span class="sparklabel">' + range + '</span></span><span class="outlookcol"><span class="trend ' + t.trend + '">' + trends[t.trend] +
        '</span></span><span class="score' + (t.rank === 1 ? " goldscore" : "") + '"><span class="scorebar"><i style="width:' +
        clamp(t.score, 0, 100) + '%"></i></span><span class="scorewrap"><span class="scoretext">' + t.score.toFixed(1) + '</span><span class="scorelabel">Power</span></span></span></button>';
    }).join("");
    const sel = $("#npRankWeek");
    if (sel) {
      sel.value = state.rankWeek == null ? "current" : String(state.rankWeek);
      $('[data-rank-step="-1"]').disabled = w <= 0;
      $('[data-rank-step="1"]').disabled = state.rankWeek == null;
      $("#npRankDescription").textContent = state.rankWeek == null
        ? "All " + T.length + " teams, ranked by their current Power Score. Select a team for its breakdown."
        : "Showing " + (w ? "Week " + weeks[w] + " cumulative standings" : "preseason estimates") + ". Power Scores remain current.";
    }
    if (slide && !reducedMQ.matches) {
      list.querySelectorAll(".rankrow").forEach(el => {
        const old = before.get(el.dataset.row);
        if (old == null) return;
        const dy = old - el.getBoundingClientRect().top;
        if (Math.abs(dy) > .5) {
          el.classList.add("sliding");
          const anim = el.animate([{ transform: "translateY(" + dy + "px)" }, { transform: "translateY(0)" }],
            { duration: 250, easing: "cubic-bezier(.22,1,.36,1)" });
          anim.onfinish = anim.oncancel = () => el.classList.remove("sliding");
        }
      });
    }
    if (focusId != null) {
      const el = root.querySelector('.rankrow[data-row="' + CSS.escape(focusId) + '"]');
      if (el) el.focus({ preventScroll: true });
    }
  }

  function setRankWeek(w, syncScrubber = true) {
    if (w != null) w = clamp(Number(w), 0, N);
    if (state.rankWeek === w) return;
    state.rankWeek = w;
    renderRanks("slide");
    if (syncScrubber) {
      state.playing = false;
      cancelAnimationFrame(raf);
      raf = 0;
      state.pos = w == null ? N : w;
      clearTip();
      updateProgress();
    }
  }

  function renderDetail() {
    const t = byId[state.selected];
    if (!t) {
      $("#npDetail").innerHTML = '<div class="detail-empty"><div class="eyebrow">All teams</div><h3>Follow any team</h3><p>Select a team to see its Power Score breakdown and highlight its path through the season.</p></div>';
      return;
    }
    const best = Math.min(...t.series.filter(v => v != null));
    $("#npDetail").innerHTML =
      '<div class="detailtop"><div class="detailheading"><div class="eyebrow">' + (t.id === ownId ? "Selected team · Your team" : "Selected team") + '</div>' +
      (t.id !== ownId && byId[ownId] ? '<button type="button" class="backmine" data-select="' + ownId + '">← Back to my team</button>' : "") + '</div><span class="trend ' + t.trend + '">' + trends[t.trend] + '</span></div>' +
      '<div class="detailteam">' + av(t, t.rank === 1 ? "goldring" : "") + '<div><h3>' + esc(t.name) + '</h3><p>' + esc(t.manager) + " · " + rec(t) + ' regular season</p></div></div>' +
      '<div class="bigscore"><div><p>Current Power Score</p><div class="num">' + t.score.toFixed(1) + '<span>/ 100</span></div></div><span class="rankbadge">Power #' + t.rank + '</span></div>' +
      '<h4>Score breakdown <span>League-calculated</span></h4><div class="categories">' + cats.map(c => {
        const v = num(t.cats[c[0]]) ? t.cats[c[0]] : 0;
        return '<div class="cat"><div class="catline"><span>' + c[1] + '<small>' + Math.round(POWER_WEIGHTS[c[0]] * 100) + '%</small></span><b>' + v.toFixed(0) +
          '</b></div><div class="catbar"><i style="width:' + clamp(v, 0, 100) + '%"></i></div></div>';
      }).join("") + '</div>' +
      '<div class="detailstats"><div class="stat"><b>' + rankText(t.series[0]) + '</b><span>Preseason</span></div><div class="stat"><b>' +
      rankText(Number.isFinite(best) ? best : null) + '</b><span>Best position</span></div>' +
      (N ? '<div class="stat"><b>' + rankText(t.series[N]) + '</b><span>' + weekName(N) + '</span></div>' : "") + '</div>' +
      '<p class="detailnote">' + (num(production.production && production.production[t.id])
        ? production.production[t.id].toFixed(1) + " points per game across the season · " + production.recent[t.id].toFixed(1) + " over the last three games."
        : "Scoring averages will appear after the first week.") + '</p>';
  }

  function renderControls() {
    const c = $("#npControls");
    if (mq.matches) {
      c.innerHTML = '<button type="button" data-mode="overview" class="' + (state.mobileMode === "overview" ? "active" : "") + '" aria-pressed="' + (state.mobileMode === "overview") + '">Full season</button>' +
        '<button type="button" data-mode="detailed" class="' + (state.mobileMode === "detailed" ? "active" : "") + '" aria-pressed="' + (state.mobileMode === "detailed") + '">Detailed · swipe</button>';
    } else {
      c.innerHTML = '<button type="button" data-focus="focus" class="' + (state.selected != null ? "active" : "") + '" aria-pressed="' + (state.selected != null) + '">Focus team</button>' +
        '<button type="button" data-focus="all" class="' + (state.selected == null ? "active" : "") + '" aria-pressed="' + (state.selected == null) + '">All teams</button>';
    }
    const mc = $("#npChoose"), old = mc.scrollLeft;
    mc.innerHTML = T.map(t => '<button type="button" data-chip="' + t.id + '" data-select="' + t.id + '" class="' + (state.selected === t.id ? "active" : "") +
      '" aria-pressed="' + (state.selected === t.id) + '">' + av(t) + esc(t.name) + '</button>').join("") +
      '<button type="button" data-focus="all" class="' + (state.selected == null ? "active" : "") + '">All teams</button>';
    mc.scrollLeft = old;
    const chosen = mc.querySelector("button.active");
    if (chosen && mq.matches) {
      // Keep the selected chip visible inside its own scroller without moving the page.
      const a = chosen.getBoundingClientRect(), b = mc.getBoundingClientRect();
      if (a.left < b.left || a.right > b.right) mc.scrollLeft += a.left - b.left - 14;
    }
  }

  let hoverTimer = 0;
  function setHover(id) {
    if (state.hover === id) return;
    state.hover = id;
    clearTip();
    renderChart();
  }

  function select(id) {
    if (id != null && !byId[id]) return;
    clearTimeout(hoverTimer);
    state.selected = id;
    state.hover = null;
    syncSelection();
  }

  function syncSelection() {
    // Update existing rows instead of replacing them, preserving focus and pointer targets.
    root.querySelectorAll(".rankrow").forEach((el, i) => {
      const t = byId[findId(el.dataset.row)];
      const on = state.selected === t.id;
      el.classList.toggle("selected", on);
      el.setAttribute("aria-pressed", String(on));
      el.querySelector(".spark svg").outerHTML = spark(t, i);
    });
    renderDetail(); renderControls(); renderChart();
  }

  function mobileLabel(name, max, x, y, color, bold) {
    const chars = Array.from(name);
    if (chars.length <= max) return '<text x="' + x + '" y="' + (y + 4) + '" fill="' + color + '" font-size="11" font-weight="' + (bold ? 700 : 500) + '">' + esc(name) + '</text>';
    const words = name.split(/\s+/);
    let first = "";
    while (words.length && Array.from(first ? first + " " + words[0] : words[0]).length <= max) first += (first ? " " : "") + words.shift();
    if (!first) first = words.shift() || "";
    const second = truncate(words.join(" "), max);
    return '<text x="' + x + '" y="' + (y - 2) + '" fill="' + color + '" font-size="11" font-weight="' + (bold ? 700 : 500) + '"><tspan x="' + x + '">' + esc(first) + '</tspan><tspan x="' + x + '" dy="12">' + esc(second) + '</tspan></text>';
  }

  function truncate(name, max) {
    const chars = Array.from(String(name));
    return chars.length > max ? chars.slice(0, max - 1).join("") + "…" : String(name);
  }

  function renderChart() {
    const el = $("#npChart");
    if (!el || !T.length) return;
    const mobile = mq.matches, detailed = mobile && state.mobileMode === "detailed";
    const avail = el.clientWidth;
    const W = mobile ? (detailed ? Math.max(760, 204 + N * 34) : Math.max(280, avail || 330)) : Math.max(Math.min(640, avail || 640), avail || 1000);
    const rows = T.length;
    const H = mobile ? (detailed ? 500 : 480) : 510;
    const left = mobile ? 31 : 38;
    const right = mobile ? (detailed ? 214 : Math.min(124, Math.round((avail || 330) * .36))) : Math.min(226, Math.max(175, Math.round(W * .24)));
    const top = 44, bottom = H - 18, end = W - right;
    const cutGap = rows > CUTOFF ? (mobile ? 24 : 16) : 0;
    const step = (bottom - top - cutGap) / Math.max(1, rows - 1);
    const X = i => N ? left + i * (end - left) / N : left;
    const Y = r => top + (r - 1) * step + cutGap * clamp(r - CUTOFF, 0, 1);
    const a = activeId(), focus = a != null ? byId[a] : null;
    const pts = t => {
      // Preseason and every recorded week normally have a rank; carry forward any gap.
      let prev = t.series.find(v => v != null) || rows;
      return t.series.map((r, i) => { if (r != null) prev = r; return [X(i), Y(prev)]; });
    };
    const focusEl = document.activeElement;
    const focusLabel = focusEl && el.contains(focusEl) && focusEl.matches(".chartlabel") ? focusEl.dataset.line : null;

    let s = '<svg viewBox="0 0 ' + W + " " + H + '" width="' + W + '" height="' + H + '" role="group" aria-label="Weekly cumulative standings for all ' + rows + ' teams">';
    s += '<defs><linearGradient id="npAreaGrad" gradientUnits="userSpaceOnUse" x1="0" y1="' + top + '" x2="0" y2="' + bottom +
      '"><stop offset="0" stop-color="#22c55e" stop-opacity=".30"/><stop offset=".65" stop-color="#22c55e" stop-opacity=".10"/><stop offset="1" stop-color="#22c55e" stop-opacity="0"/></linearGradient>' +
      '<linearGradient id="npLineGrad" x1="0" x2="1"><stop stop-color="#22c55e"/><stop offset="1" stop-color="#86efac"/></linearGradient>' +
      '<clipPath id="npReveal"><rect id="npRevealRect" x="0" y="0" width="' + W + '" height="' + H + '"/></clipPath>' +
      '<clipPath id="npFocusDraw" clipPathUnits="userSpaceOnUse"><rect id="npFocusDrawRect" x="0" y="0" width="' + W + '" height="' + H + '"/></clipPath>';
    T.forEach(t => {
      const y = Y(t.series[N] || rows);
      s += '<clipPath id="npEndAv' + t.id + '" clipPathUnits="userSpaceOnUse"><circle cx="' + (end + 34) + '" cy="' + y + '" r="11"/></clipPath>';
    });
    s += "</defs>";
    const cutoff = Math.min(CUTOFF, rows);
    s += '<rect x="' + left + '" y="' + (top - step * .45) + '" width="' + (end - left) + '" height="' + (Y(cutoff + .5) - top + step * .45) + '" fill="#22c55e" opacity=".025" rx="6"/>';
    const pi = weeks.findIndex((w, i) => i > 0 && w >= POST_START);
    if (pi > 0) {
      const px = X(pi - .5);
      s += '<rect x="' + px + '" y="' + (top - 22) + '" width="' + (end - px + 8) + '" height="' + (bottom - top + 40) + '" fill="#d4a843" opacity=".055" rx="6"/>';
    }
    for (let r = 1; r <= rows; r++) {
      s += '<line x1="' + left + '" x2="' + end + '" y1="' + Y(r) + '" y2="' + Y(r) + '" stroke="#ffffff" stroke-opacity=".055"/>';
      s += '<text x="' + (left - 13) + '" y="' + (Y(r) + 4) + '" text-anchor="end" fill="#a0acbe" font-size="12">' + r + "</text>";
    }
    let labelWeeks;
    if (mobile && !detailed) {
      labelWeeks = Array.from(new Set([0, 1, 2, 3, 4].map(k => Math.round(k * N / 4))));
    } else {
      const every = mobile ? 1 : Math.max(1, Math.ceil(N / Math.max(1, Math.floor((end - left) / 38))));
      labelWeeks = weeks.map((_, i) => i).filter(i => i === 0 || i === N || (i % every === 0 && N - i >= every / 2));
    }
    for (const i of labelWeeks) {
      s += '<text class="np-week" data-week="' + i + '" x="' + X(i) + '" y="' + (top - 20) + '" text-anchor="' +
        (mobile && !detailed && i === N && N > 0 ? "end" : mobile && !detailed && i === 0 ? "start" : "middle") +
        '" fill="#a0acbe" font-size="' + (mobile ? 11 : 12) + '">' + (i === 0 ? "PRE" : "W" + weeks[i]) + "</text>";
    }
    s += '<line x1="' + left + '" x2="' + end + '" y1="' + Y(cutoff + .5) + '" y2="' + Y(cutoff + .5) + '" stroke="#d4a843" stroke-opacity=".65" stroke-dasharray="5 6"/>';
    s += '<g id="npGhost" visibility="hidden">' + (focus ? [focus] : T).map(t => '<path d="' + path(pts(t)) + '" fill="none" stroke="' +
      (focus ? teamColor(focus) : "#64748b") + '" stroke-opacity="' + (focus ? ".25" : ".12") + '" stroke-width="' + (focus ? "2" : "1") + '" stroke-dasharray="4 5"/>').join("") + "</g>";
    s += '<g clip-path="url(#npReveal)">';
    [...T].reverse().filter(t => t.id !== a && !(focus && t.id === ownId)).forEach(t => {
      const d = path(pts(t));
      s += '<g class="series' + (focus ? ' dimmed' : '') + '" data-line="' + t.id + '"' + (focus ? ' opacity=".25"' : '') + '"><path d="' + d + '" fill="none" stroke="' + t.color +
        '" stroke-opacity="' + (focus ? '1' : '.85') + '" stroke-width="' + (focus ? 1.5 : 2.2) + '" stroke-linecap="round"/></g>';
    });
    if (focus && byId[ownId] && a !== ownId) {
      const mine = byId[ownId];
      s += '<g class="series ownline" data-line="' + mine.id + '"><path d="' + path(pts(mine)) + '" fill="none" stroke="' + MINE +
        '" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></g>';
    }
    if (focus) {
      const p = pts(focus), d = path(p), color = teamColor(focus);
      s += '<g clip-path="url(#npFocusDraw)"><path d="' + d + " L" + X(N) + " " + bottom + " L" + X(0) + " " + bottom + ' Z" fill="' + color + '" opacity=".045"/>';
      s += '<g class="series focused" data-line="' + focus.id + '"><path d="' + d + '" fill="none" stroke="' + color + '" stroke-opacity=".13" stroke-width="11" stroke-linecap="round"/>' +
        '<path class="focus-line" d="' + d + '" fill="none" stroke="' + color + '" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>';
      p.forEach((q, i) => {
        if (!mobile || detailed || labelWeeks.includes(i)) s += '<circle cx="' + q[0] + '" cy="' + q[1] + '" r="' + (mobile ? 2.6 : 3.4) + '" fill="#10251e" stroke="' + color + '" stroke-width="1.8"/>';
      });
      s += "</g></g>";
    }
    s += "</g>";

    // Put the playoff cutoff label directly on its line, where it covers the fewest lines.
    {
      const cy = Y(cutoff + .5), lw = mobile ? 126 : 154, lh = 21;
      let bestX = left + 8, bestCost = Infinity;
      for (let k = 0; k <= 20; k++) {
        const x = left + 8 + Math.max(0, end - left - lw - 16) * k / 20;
        let cost = Math.abs(k - 9) * .12;
        for (let j = 0; j <= 8; j++) {
          const xx = x + lw * j / 8, f = N ? clamp((xx - left) / (end - left) * N, 0, N) : 0;
          T.forEach(t => {
            const q = interp(pts(t), f);
            if (Math.abs(q[1] - cy) < lh / 2 + 7) cost += (t.id === ownId || t.id === a) ? 12 : 1;
          });
        }
        if (cost < bestCost) { bestCost = cost; bestX = x; }
      }
      s += '<g id="npCutoffLabel" pointer-events="none"><rect x="' + bestX + '" y="' + (cy - lh / 2) + '" width="' + lw + '" height="' + lh +
        '" rx="5" fill="#131926" stroke="#a98740"/><text x="' + (bestX + lw / 2) + '" y="' + (cy + 4) +
        '" text-anchor="middle" fill="#f3d27f" font-size="' + (mobile ? 10.5 : 11.5) + '" font-weight="600">Playoff cutoff · Top ' + cutoff + '</text></g>';
    }

    s += '<line id="npCursor" x1="0" x2="0" y1="' + (top - 10) + '" y2="' + (bottom + 12) + '" stroke="#f2d17e" stroke-width="1.3" stroke-dasharray="3 4" visibility="hidden"/>';
    if (focus) {
      const color = teamColor(focus);
      s += '<g id="npMarker" pointer-events="none"><circle class="pulse" cx="0" cy="0" r="13" fill="' + color + '" opacity=".22"/><circle cx="0" cy="0" r="6" fill="' + color + '" stroke="#10251e" stroke-width="2.5"/></g>';
    }
    // End labels always refer to the latest week, so their order stays stable during playback.
    const ordered = [...T].sort((x, y) => (x.series[N] || rows) - (y.series[N] || rows));
    if (!mobile || detailed) {
      s += '<text x="' + (end + 23) + '" y="' + (top - 20) + '" fill="#a0acbe" font-size="12" font-weight="600">TEAM</text>';
      const maxChars = Math.max(12, Math.floor((W - end - 58) / 6.8));
      ordered.forEach(t => {
        const y = Y(t.series[N] || rows), sel = t.id === a, mine = !!focus && t.id === ownId;
        const highlighted = sel || mine, color = teamColor(t);
        if (highlighted) s += '<rect x="' + (end + 15) + '" y="' + (y - Math.min(18, step / 2)) + '" width="' + (W - end - 16) + '" height="' + Math.min(36, step) + '" rx="9" fill="' +
          (mine ? '#153047' : '#173b2c') + '" stroke="' + (mine ? '#3d789c' : '#3d825a') + '"/>';
        s += '<line class="np-connector" x1="' + (end + 5) + '" y1="' + y + '" x2="' + (end + 18) + '" y2="' + y + '" stroke="' +
          (highlighted ? color : focus ? "#536078" : t.color) + '" stroke-width="' + (highlighted ? 2.5 : 1.5) + '"/>';
        s += '<g class="chartlabel' + (highlighted ? ' active' : '') + '" data-line="' + t.id + '" tabindex="0" role="button" aria-label="Select ' + esc(t.name) + (mine ? ', your team' : '') + '"><title>' + esc(t.name) + "</title>" +
          '<rect class="labelhit" x="' + (end + 15) + '" y="' + (y - step / 2) + '" width="' + (W - end - 16) + '" height="' + step + '" fill="transparent"/>' +
          '<circle cx="' + (end + 34) + '" cy="' + y + '" r="11" fill="#263145"/><text x="' + (end + 34) + '" y="' + (y + 3) + '" text-anchor="middle" fill="#f3f6fb" font-size="8"' + (t.avatar ? ' visibility="hidden"' : '') + '">' + esc(initials(t)) + "</text>" +
          (t.avatar ? '<image href="' + esc(t.avatar) + '" x="' + (end + 23) + '" y="' + (y - 11) + '" width="22" height="22" preserveAspectRatio="xMidYMid slice" clip-path="url(#npEndAv' + t.id + ')"/>' : "") +
          '<text x="' + (end + 52) + '" y="' + (y + 4) + '" fill="' + (highlighted ? color : focus ? "#b0bbcc" : "#f3f6fb") + '" font-size="12" font-weight="' + (sel ? 700 : 500) + '">' + esc(truncate(t.name, maxChars)) + "</text></g>";
      });
    } else {
      s += '<text x="' + (end + 12) + '" y="' + (top - 20) + '" fill="#b0bbcc" font-size="11" font-weight="600">TEAM</text>';
      ordered.forEach(t => {
        const y = Y(t.series[N] || rows), sel = t.id === a, mine = !!focus && t.id === ownId;
        const highlighted = sel || mine, color = teamColor(t);
        const name = String(t.name).replace(/^[^\p{L}\p{N}]+/u, "").replace(/^The /i, "");
        const max = Math.max(10, Math.floor((W - end - 18) / 5.7));
        if (highlighted) s += '<rect x="' + (end + 8) + '" y="' + (y - step / 2 + 2) + '" width="' + (W - end - 8) + '" height="' + (step - 4) + '" rx="7" fill="' +
          (mine ? '#153047' : '#173b2c') + '" stroke="' + (mine ? '#3d789c' : '#3d825a') + '"/>';
        s += '<line class="np-connector" x1="' + (end + 2) + '" y1="' + y + '" x2="' + (end + 9) + '" y2="' + y + '" stroke="' +
          (highlighted ? color : focus ? "#536078" : t.color) + '" stroke-width="' + (highlighted ? 2 : 1) + '"/>';
        s += '<g class="chartlabel" data-line="' + t.id + '" tabindex="0" role="button" aria-label="Select ' + esc(t.name) + '"><title>' + esc(t.name) + '</title>' +
          '<rect x="' + (end + 6) + '" y="' + (y - step / 2) + '" width="' + (W - end - 6) + '" height="' + step + '" fill="transparent"/>' +
          mobileLabel(name, max, end + 13, y, highlighted ? color : "#c3d0e0", sel) + '</g>';
      });
    }
    s += "</svg>";
    const oldScroll = el.scrollLeft;
    el.className = "chart-inner" + (detailed ? " detailed" : "");
    el.innerHTML = s;
    el.scrollLeft = oldScroll;
    $("#npSwipeHint").textContent = detailed ? "Swipe horizontally to see every week →" : "";
    $("#npOtherLegend").style.display = focus ? "" : "none";
    $("#npMineLegend").style.display = focus ? "" : "none";
    $("#npFocusLegendWrap").style.display = focus && focus.id === ownId ? "none" : "";
    $("#npFocusLegend").textContent = focus ? "Highlighted: " + focus.name : "All teams";
    const firstLegend = $("#npFocusLegend").previousElementSibling;
    if (firstLegend) firstLegend.style.display = focus ? "" : "none";
    const svg = el.querySelector("svg");
    geom = { el, svg, W, H, X, Y, left, end, top, bottom, pts, focus, mobile, detailed, lastMid: null };

    if (focusLabel != null) {
      const g = svg.querySelector('.chartlabel[data-line="' + CSS.escape(focusLabel) + '"]');
      if (g) g.focus({ preventScroll: true });
    }

    function locate(e) {
      const r = svg.getBoundingClientRect(), x = (e.clientX - r.left) * W / r.width, y = (e.clientY - r.top) * H / r.height;
      if (x < left - 8 || x > end + 8 || y < top - 18 || y > bottom + 18) return null;
      const w = N ? Math.max(0, Math.min(Math.round(state.pos), Math.round((x - left) / (end - left) * N))) : 0;
      let best = null, dist = Infinity;
      T.forEach(t => {
        if (t.series[w] == null) return;
        const dd = Math.abs(Y(t.series[w]) - y);
        if (dd < dist) { dist = dd; best = t; }
      });
      return dist < 22 ? { t: best, w } : null;
    }
    svg.addEventListener("pointermove", e => {
      if (e.pointerType !== "mouse" || state.playing) return;
      const hit = locate(e);
      if (hit) showTip(hit.t, hit.w); else clearTip();
    });
    svg.addEventListener("pointerleave", clearTip);
    svg.addEventListener("click", e => {
      const label = e.target.closest(".chartlabel");
      if (label) { select(findId(label.dataset.line)); return; }
      const hit = locate(e);
      if (hit) {
        select(hit.t.id);
        if (mobile) {
          // On touch, leave a short-lived tooltip for the point that was tapped.
          showTip(hit.t, hit.w);
          clearTimeout(tipTimer);
          tipTimer = setTimeout(clearTip, 2500);
        }
      }
    });
    svg.querySelectorAll(".chartlabel").forEach(g => {
      g.addEventListener("keydown", e => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(findId(g.dataset.line)); }
      });
    });
    updateProgress();
    prepareDraw();
  }

  let drawKey, drawRAF = 0, drawStarted = 0, drawWaiting = false, drawObserver = null;
  function finishDraw() {
    cancelAnimationFrame(drawRAF);
    drawRAF = 0;
    drawWaiting = false;
    if (drawObserver) { drawObserver.disconnect(); drawObserver = null; }
    if (!geom) return;
    const rect = geom.svg.querySelector("#npFocusDrawRect");
    if (rect) rect.setAttribute("width", geom.W);
    const marker = geom.svg.querySelector("#npMarker");
    if (marker) marker.style.opacity = "";
  }
  function paintDraw() {
    if (!geom || !geom.focus) return;
    const rect = geom.svg.querySelector("#npFocusDrawRect"), marker = geom.svg.querySelector("#npMarker");
    if (drawWaiting) {
      rect.setAttribute("width", "0");
      if (marker) marker.style.opacity = "0";
      return;
    }
    const elapsed = performance.now() - drawStarted;
    const f = reducedMQ.matches ? 1 : clamp(elapsed / 600, 0, 1);
    const eased = 1 - Math.pow(1 - f, 3);
    rect.setAttribute("width", f >= 1 ? geom.W : String(geom.left - 4 + (geom.end - geom.left + 12) * eased));
    if (marker) marker.style.opacity = f >= 1 ? "" : String(f > .8 ? (f - .8) / .2 : 0);
    if (f < 1) drawRAF = requestAnimationFrame(paintDraw);
    else finishDraw();
  }
  function beginDraw() {
    drawWaiting = false;
    drawStarted = performance.now();
    cancelAnimationFrame(drawRAF);
    paintDraw();
  }
  function prepareDraw() {
    const key = geom.focus ? String(geom.focus.id) : "all";
    const changed = key !== drawKey;
    drawKey = key;
    if (!geom.focus || reducedMQ.matches) { finishDraw(); return; }
    cancelAnimationFrame(drawRAF);
    if (!changed && !drawWaiting && performance.now() - drawStarted >= 600) { finishDraw(); return; }
    if (changed) {
      if (drawObserver) { drawObserver.disconnect(); drawObserver = null; }
      const r = geom.el.getBoundingClientRect();
      const inView = r.height > 0 && r.bottom > 0 && r.top < innerHeight;
      if (!inView && window.IntersectionObserver) {
        drawWaiting = true;
        drawObserver = new IntersectionObserver(entries => {
          if (entries.some(e => e.isIntersecting)) {
            drawObserver.disconnect(); drawObserver = null;
            beginDraw();
          }
        }, { threshold: .2 });
        drawObserver.observe(geom.el);
        paintDraw();
        return;
      }
      beginDraw();
    } else if (drawWaiting) {
      if (drawObserver) drawObserver.observe(geom.el);
      paintDraw();
    } else paintDraw();
  }

  let tipTimer = 0;
  function clearTip() { const t = $(".tooltip"); if (t) t.remove(); }
  function findId(v) { const t = T.find(x => String(x.id) === String(v)); return t ? t.id : null; }

  function showTip(t, w) {
    if (!geom) return;
    clearTip();
    const { el, svg, W, X, Y, end } = geom;
    const scale = svg.getBoundingClientRect().width / W;
    const tip = document.createElement("div");
    tip.className = "tooltip";
    tip.setAttribute("role", "tooltip");
    const wk = t.weekly[w];
    tip.innerHTML = "<b>" + esc(t.name) + '</b><div class="tv">' + weekName(w) + " · " + rankText(t.series[w]) + (w > 0 ? " in standings" : " preseason estimate") + "</div>" +
      (wk ? "<p>" + wk.points.toFixed(2) + " points" + (wk.opponent != null && byId[wk.opponent] ? " vs. " + esc(byId[wk.opponent].name) : "") + "</p>" : "");
    el.appendChild(tip);
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let x = X(w) * scale + 14, y = Y(t.series[w] || 1) * scale - th - 16;
    if (x + tw > end * scale) x = X(w) * scale - tw - 14;
    if (y < 4) y = Y(t.series[w] || 1) * scale + 18;
    x = clamp(x, el.scrollLeft + 4, Math.max(el.scrollLeft + 4, el.scrollLeft + el.clientWidth - tw - 4));
    tip.style.left = x + "px";
    tip.style.top = y + "px";
  }

  function updateProgress() {
    if (!geom) return;
    const { svg, X, W, pts, focus, detailed, el } = geom;
    const mid = N > 0 && state.pos < N - .0001;
    const cutX = X(state.pos);
    svg.querySelector("#npRevealRect").setAttribute("width", mid ? Math.max(0, cutX) : W);
    svg.querySelector("#npGhost").setAttribute("visibility", mid ? "visible" : "hidden");
    const cursor = svg.querySelector("#npCursor");
    cursor.setAttribute("x1", cutX); cursor.setAttribute("x2", cutX);
    cursor.setAttribute("visibility", mid ? "visible" : "hidden");
    if (geom.lastMid !== mid) {
      svg.querySelectorAll(".np-connector").forEach(c => c.setAttribute("visibility", mid ? "hidden" : "visible"));
      const mr = svg.querySelector("#npMobileRank");
      if (mr) mr.setAttribute("visibility", mid ? "hidden" : "visible");
      geom.lastMid = mid;
    }
    if (focus) {
      const q = interp(pts(focus), state.pos);
      svg.querySelector("#npMarker").setAttribute("transform", "translate(" + q[0].toFixed(2) + " " + q[1].toFixed(2) + ")");
    }
    const w = Math.min(N, Math.floor(state.pos + 1e-6));
    svg.querySelectorAll(".np-week").forEach(t => {
      const on = Number(t.dataset.week) === w;
      t.setAttribute("fill", on ? "#86efac" : "#a0acbe");
      t.setAttribute("font-weight", on ? "700" : "500");
    });
    const r = $("#npScrub");
    r.value = String(state.pos);
    r.style.setProperty("--np-progress", (N ? state.pos / N * 100 : 100) + "%");
    r.setAttribute("aria-valuetext", weekName(w));
    $("#npWeekRead").innerHTML = "<b>" + weekName(w) + "</b><small>" + (state.playing ? "Playing season" : !N ? "Season not started" : !mid ? "Latest week" : "Paused") + "</small>";
    const play = $("#npPlay");
    if (play.dataset.playing !== String(state.playing)) {
      play.dataset.playing = String(state.playing);
      play.innerHTML = state.playing
        ? '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h4v14H7zM14 5h4v14h-4z" fill="currentColor"/></svg>'
        : '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5l12 7-12 7z" fill="currentColor"/></svg>';
      play.setAttribute("aria-label", state.playing ? "Pause season" : "Play season");
      play.disabled = !N;
    }
    const me = $("#npMobileEnd");
    const key = geom.mobile && focus ? focus.id + ":" + w : "";
    if (me.dataset.key !== key || me.dataset.generation !== String(generation)) {
      me.dataset.key = key;
      me.dataset.generation = String(generation);
      me.innerHTML = key ? "<div>" + av(focus) + "<span><b>" + esc(focus.name) + "</b><small>" + weekName(w) + (w ? " · Standings" : "") + "</small></span></div><strong>" + rankText(focus.series[w]) + "</strong>" : "";
    }
    if (detailed && state.playing) {
      const scale = svg.getBoundingClientRect().width / W;
      const x = cutX * scale;
      if (x > el.scrollLeft + el.clientWidth - 30 || x < el.scrollLeft) el.scrollLeft = Math.max(0, x - 30);
    }
  }

  function stop() {
    state.playing = false;
    cancelAnimationFrame(raf);
    raf = 0;
    updateProgress();
  }
  function togglePlay() {
    if (state.playing) { stop(); return; }
    if (!N) return;
    if (state.pos >= N - .0001) state.pos = 0;
    state.playing = true;
    clearTip();
    let last = performance.now(), acc = 0;
    function tick(now) {
      if (!state.playing) return;
      if (!root.getClientRects().length) { stop(); return; }
      const dt = Math.min(100, Math.max(0, now - last));
      last = now;
      if (reducedMQ.matches) {
        acc += dt;
        if (acc >= 800) { state.pos = Math.min(N, Math.floor(state.pos) + 1); acc = 0; }
      } else {
        state.pos = Math.min(N, state.pos + dt / 850);
      }
      if (state.pos >= N) { state.pos = N; stop(); followScrubber(); return; }
      updateProgress();
      followScrubber();
      raf = requestAnimationFrame(tick);
    }
    updateProgress();
    raf = requestAnimationFrame(tick);
  }

  let generation = 0;
  function visible() { return root.getClientRects().length > 0; }

  function jump(which, smooth) {
    updateSticky();
    const target = document.getElementById(which === "lines" ? "powerLines" : "powerRankings");
    if (!target) return;
    root.querySelectorAll(".mobileswitch button").forEach(b => b.classList.toggle("active", b.dataset.jump === which));
    target.scrollIntoView({ behavior: smooth && !reducedMQ.matches ? "smooth" : "instant", block: "start" });
  }

  root.addEventListener("click", e => {
    const b = e.target.closest("button");
    if (!b || !root.contains(b)) return;
    if (b.dataset.rankStep) {
      const w = viewWeek(), step = Number(b.dataset.rankStep);
      if (step < 0) setRankWeek(Math.max(0, w - 1));
      else setRankWeek(w + 1 > N ? null : w + 1);
    } else if (b.hasAttribute("data-select")) select(findId(b.dataset.select));
    else if (b.dataset.focus) select(b.dataset.focus === "all" ? null : (state.selected != null ? state.selected : T[0].id));
    else if (b.dataset.mode) {
      state.mobileMode = b.dataset.mode;
      renderControls(); renderChart();
      const f = root.querySelector('[data-mode="' + state.mobileMode + '"]');
      if (f) f.focus({ preventScroll: true });
    } else if (b.dataset.jump) jump(b.dataset.jump, true);
    else if (b.dataset.nav && window.dsNavigate) window.dsNavigate(b.dataset.nav);
    else if (b.id === "npPlay") togglePlay();
  });
  root.addEventListener("pointerover", e => {
    if (e.pointerType !== "mouse") return;
    const label = e.target.closest(".chartlabel");
    if (!label || !root.contains(label)) return;
    clearTimeout(hoverTimer);
    setHover(findId(label.dataset.line));
  });
  root.addEventListener("pointerout", e => {
    if (e.pointerType !== "mouse") return;
    const label = e.target.closest(".chartlabel");
    if (!label || !root.contains(label)) return;
    const next = e.relatedTarget && e.relatedTarget.closest ? e.relatedTarget.closest(".chartlabel") : null;
    if (next === label) return;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => setHover(null), 60);
  });
  root.addEventListener("focusin", e => {
    const label = e.target.closest(".chartlabel");
    if (label && label.matches(":focus-visible")) {
      clearTimeout(hoverTimer);
      setHover(findId(label.dataset.line));
    }
  });
  root.addEventListener("focusout", e => {
    const label = e.target.closest(".chartlabel");
    if (!label) return;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      const active = document.activeElement;
      if (!active || !active.matches || !active.matches("#powerGrid .chartlabel")) setHover(null);
    }, 80);
  });
  root.addEventListener("change", e => {
    if (e.target.id === "npRankWeek") setRankWeek(e.target.value === "current" ? null : Number(e.target.value));
  });

  root.addEventListener("input", e => {
    if (e.target.id !== "npScrub") return;
    state.playing = false;
    cancelAnimationFrame(raf);
    state.pos = clamp(Number(e.target.value) || 0, 0, N);
    clearTip();
    updateProgress();
    followScrubber();
  });
  function followScrubber() {
    const w = Math.floor(state.pos + 1e-6);
    setRankWeek(state.pos >= N - .0001 ? null : w, false);
  }
  // Hide broken avatars so the initials underneath remain visible.
  root.addEventListener("error", e => {
    const img = e.target;
    if (img instanceof HTMLImageElement && img.closest(".av")) {
      img.style.display = "none";
      const fallback = img.parentElement.querySelector("span");
      if (fallback) fallback.hidden = false;
    } else if (img instanceof SVGElement && img.tagName.toLowerCase() === "image") {
      img.setAttribute("visibility", "hidden");
      const fallback = img.previousElementSibling;
      if (fallback) fallback.removeAttribute("visibility");
    }
  }, true);

  function resize() {
    if (!initialized || !visible()) return;
    const chart = $("#npChart");
    const width = chart ? chart.clientWidth : 0;
    if (width === lastWidth && resize.mobile === mq.matches) return;
    lastWidth = width;
    const modeChanged = resize.mobile !== mq.matches;
    resize.mobile = mq.matches;
    if (modeChanged) renderRanks(false);
    renderControls();
    renderChart();
  }

  window.NutPower = {
    render(finalScores, linesData) {
      const wasLatest = !initialized || state.pos >= N - .0001;
      if (state.playing) { state.playing = false; cancelAnimationFrame(raf); }
      const previousSelected = state.selected;
      const previousAll = initialized && previousSelected == null;
      weeks = linesData.weekLabels.map((label, i) => i === 0 ? 0 : Number(String(label).replace(/\D/g, "")));
      N = weeks.length - 1;
      production = computeProductionAndRecent();
      const ids = finalScores.map(f => f.team.rosterId);
      T = finalScores.map((f, i) => ({
        id: f.team.rosterId, name: f.team.team || ("Team " + f.team.rosterId), manager: f.team.manager || "",
        avatar: f.team.avatar || "", wins: f.team.wins || 0, losses: f.team.losses || 0, ties: f.team.ties || 0,
        score: f.score, cats: f.cats, trend: trends[f.trend] ? f.trend : "flat", rank: i + 1,
        series: linesData.series[f.team.rosterId] || [], color: plColorForRoster(f.team.rosterId, ids), weekly: [null]
      }));
      byId = {};
      T.forEach(t => { byId[t.id] = t; });
      (Array.isArray(RIVALRY_HISTORY) ? RIVALRY_HISTORY : []).forEach(entry => {
        if (String(entry.season) !== "2026" || !Array.isArray(entry.data)) return;
        const idx = weeks.indexOf(Number(entry.week), 1);
        if (idx < 1) return;
        entry.data.forEach(m => {
          const t = byId[m.roster_id];
          if (!t || typeof m.points !== "number") return;
          const opp = m.matchup_id == null ? null : entry.data.find(o => o.roster_id !== m.roster_id && o.matchup_id === m.matchup_id);
          t.weekly[idx] = { points: m.points, opponent: opp ? opp.roster_id : null };
        });
      });
      if (!T.length) { root.innerHTML = ""; return; }
      state.hover = null;
      ownId = findOwnTeam();
      state.selected = previousAll ? null : (byId[previousSelected] ? previousSelected : (ownId != null ? ownId : T[0].id));
      if (state.rankWeek != null && state.rankWeek > N) state.rankWeek = null;
      state.pos = wasLatest ? N : Math.min(state.pos, N);
      generation++;
      initialized = true;
      buildShell();
      updateSticky();
      lastWidth = $("#npChart").clientWidth;
      resize.mobile = mq.matches;
      if (!observer && window.ResizeObserver) {
        observer = new ResizeObserver(() => resize());
        observer.observe(root);
      }
      if (window.location.hash === "#power/lines") requestAnimationFrame(() => jump("lines", false));
    }
  };

  function updateSticky() {
    if (!initialized) return;
    const header = document.querySelector(".ds-mobilehead");
    let nav = $(".power-nav");
    if (!nav) return;
    let spacer = $("#npNavSpacer");
    if (!spacer) {
      spacer = document.createElement("div");
      spacer.id = "npNavSpacer";
      nav.before(spacer);
    }
    // The site's phone header scrolls away, so pin the toggle to the top.
    // If that header remains visible, sit directly beneath it.
    const hr = header && header.getClientRects().length ? header.getBoundingClientRect() : null;
    const pinned = nav.classList.contains("pinned");
    const naturalTop = pinned ? spacer.getBoundingClientRect().top : nav.getBoundingClientRect().top;
    let top = 0;
    if (mq.matches && hr) {
      const hs = getComputedStyle(header);
      top = hs.position === "fixed" ? Math.max(0, hr.bottom) : Math.max(0, hr.bottom);
      // Ignore the header's initial position when it would already have scrolled away.
      if (hs.position !== "fixed") {
        const headerIsSticky = hr.top <= 1 && hr.bottom > 0;
        top = headerIsSticky ? hr.bottom : 0;
      }
    }
    const nh = nav.getBoundingClientRect().height;
    root.style.setProperty("--np-header", top + "px");
    root.style.setProperty("--np-sticky-space", (top + (mq.matches ? nh : 0) + 8) + "px");

    const rr = root.getBoundingClientRect();
    const shouldPin = mq.matches && rr.height > 0 && naturalTop <= top && rr.bottom > top + nh;
    nav.classList.toggle("pinned", shouldPin);
    if (shouldPin) {
      const ns = getComputedStyle(nav);
      spacer.style.height = (nh + (spacer.dataset.margins ? Number(spacer.dataset.margins) : 0)) + "px";
      spacer.style.display = "block";
      nav.style.left = (rr.left - 12) + "px";
      nav.style.width = (rr.width + 24) + "px";
      nav.style.top = top + "px";
    } else {
      spacer.style.display = "none";
      nav.style.left = ""; nav.style.width = ""; nav.style.top = "";
    }
    if (!mq.matches) return;
    const line = $("#powerLines");
    if (!line) return;
    const which = line.getBoundingClientRect().top <= top + nh + 24 ? "lines" : "power";
    root.querySelectorAll(".mobileswitch button").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.jump === which);
      btn.setAttribute("aria-pressed", String(btn.dataset.jump === which));
    });
  }
  window.addEventListener("scroll", updateSticky, { passive: true });
  document.addEventListener("scroll", updateSticky, { passive: true, capture: true });
  window.addEventListener("resize", updateSticky);
  reducedMQ.addEventListener("change", () => {
    if (!reducedMQ.matches || !initialized) return;
    finishDraw();
    root.querySelectorAll(".rankrow").forEach(el => el.getAnimations().forEach(a => a.cancel()));
  });

  window.addEventListener("ds-page-changed", e => {
    const d = e.detail || {};
    if (!initialized) return;
    if (d.page !== "standings" || (d.sub && d.sub !== "standings-power")) {
      if (state.playing) stop();
      return;
    }
    requestAnimationFrame(resize);
  });
  window.addEventListener("resize", () => { clearTimeout(resize.timer); resize.timer = setTimeout(resize, 120); });
  document.addEventListener("visibilitychange", () => { if (document.hidden && state.playing) stop(); });
})();
