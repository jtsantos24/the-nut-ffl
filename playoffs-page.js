/* ==========================================================================
   THE NUT FFL — PLAYOFFS PAGE REDESIGN
   Status header, Championship / Toilet Bowl bracket toggle, matchup cards with
   seeds and paths, 2027 draft order with current pick owners, champions history,
   and a link to The Iron Throne.
   All data is loaded live from Sleeper (league, users, rosters, brackets,
   matchups, traded picks). Nothing here is stored.
   ========================================================================== */
(function () {
  "use strict";

  const API = "https://api.sleeper.app/v1";
  const LEAGUES = { 2026: "1333691133745704960", 2025: "1180316624798797824", 2024: "1053587508728012800", 2023: "996112028718841856" };
  const YEARS = [2026, 2025, 2024, 2023];
  const CURRENT = 2026;
  const SEED_YEARS = [2026, 2023]; // seasons whose brackets match record-then-points seeding
  const DATES = { 15: "Dec 17–21", 16: "Dec 24–28", 17: "Dec 31–Jan 4" };

  const state = { year: CURRENT, bracket: "winners", round: 3, team: 0, roundTouched: false };
  const SEASONS = {};
  let nfl = null, traded = null, tradedFailed = false, loadError = null, loaded = false;
  let S = null;
  let ROOT = null, DLG = null;

  const $ = (s, r) => (r || ROOT || document).querySelector(s);
  const esc = v => String(v == null ? "" : v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ord = n => ({ 1: "1st", 2: "2nd", 3: "3rd" }[n] || n + "th");
  const fmt = n => Number(n).toFixed(2);
  const done = g => g.w !== null && g.w !== undefined;
  const T = (id, s) => (s || S).teams[id] || { id, name: "Team " + id, manager: "", avatar: "", record: "", seed: null };
  const nm = (id, s) => id == null ? "To be decided" : esc(T(id, s).name);
  const Bname = b => b === "winners" ? "Championship bracket" : "Toilet Bowl";
  const slot = (b, p) => b === "losers" ? p : 13 - p;
  const trustedSeeds = s => SEED_YEARS.indexOf(s.year) >= 0;
  const siteTeams = () => (typeof TEAMS !== "undefined" && Array.isArray(TEAMS)) ? TEAMS : [];

  function getJson(url) {
    return fetch(url).then(r => { if (!r.ok) throw new Error("HTTP " + r.status + " " + url); return r.json(); });
  }
  function points(m) {
    if (!m) return null;
    const v = (m.custom_points !== null && m.custom_points !== undefined) ? m.custom_points : m.points;
    return typeof v === "number" ? v : null;
  }

  // ------------------------------------------------------------------
  // Data
  // ------------------------------------------------------------------
  function buildSeason(year, league, users, rosters, winners, losers, matchupsByWeek) {
    const byUser = {};
    (users || []).forEach(u => { byUser[u.user_id] = u; });
    const site = year === CURRENT ? siteTeams() : [];
    const rankKey = r => {
      const st = r.settings || {};
      const g = (st.wins || 0) + (st.losses || 0) + (st.ties || 0);
      const pct = g ? ((st.wins || 0) + 0.5 * (st.ties || 0)) / g : 0;
      return [-pct, -((st.fpts || 0) + (st.fpts_decimal || 0) / 100)];
    };
    const ranked = rosters.slice().sort((a, b) => { const x = rankKey(a), y = rankKey(b); return (x[0] - y[0]) || (x[1] - y[1]); });
    const seeds = {};
    ranked.forEach((r, i) => { seeds[r.roster_id] = i + 1; });
    const teams = {};
    rosters.forEach(r => {
      const u = byUser[r.owner_id] || {};
      const md = u.metadata || {};
      let name = String(md.team_name || u.display_name || ("Team " + r.roster_id)).trim();
      let avatar = md.avatar || (u.avatar ? "https://sleepercdn.com/avatars/" + u.avatar : "");
      const st = r.settings || {};
      if (year === CURRENT) {
        const t = site.find(x => Number(x.rosterId) === Number(r.roster_id));
        if (t) { name = String(t.team || name).trim(); avatar = t.avatar || avatar; }
      }
      teams[r.roster_id] = {
        id: r.roster_id, name, manager: u.display_name || "", owner: r.owner_id, seed: seeds[r.roster_id],
        record: (st.wins || 0) + "–" + (st.losses || 0) + (st.ties ? "–" + st.ties : ""),
        avatar
      };
    });
    const start = (league.settings && league.settings.playoff_week_start) || 15;
    const lastScored = league.settings && league.settings.last_scored_leg;
    const brackets = {};
    [["winners", winners], ["losers", losers]].forEach(([b, arr]) => {
      brackets[b] = (arr || []).slice().sort((a, c) => a.m - c.m).map(m => {
        const week = start + (m.r || 1) - 1;
        const ms = {};
        (matchupsByWeek[week] || []).forEach(x => { ms[x.roster_id] = x; });
        const decided = m.w !== null && m.w !== undefined;
        const t = [typeof m.t1 === "number" ? m.t1 : null, typeof m.t2 === "number" ? m.t2 : null];
        let live = false;
        let s = [null, null];
        if (decided) s = t.map(id => points(ms[id]));
        else if (year === CURRENT && nfl && Number(nfl.season) === CURRENT && Number(nfl.week) === week &&
                 (lastScored == null || lastScored < week) && t[0] != null && t[1] != null) {
          const p = t.map(id => points(ms[id]));
          if (p.some(x => x > 0)) { live = true; s = p; }
        }
        return { id: m.m, r: m.r || 1, week, p: m.p == null ? null : m.p, t, s, w: decided ? m.w : null, l: decided ? m.l : null,
                 from: [m.t1_from || null, m.t2_from || null], live };
      });
    });
    return { year, status: league.status, reseed: !!(league.settings && league.settings.playoff_seed_type === 1), teams, winners: brackets.winners, losers: brackets.losers };
  }

  async function loadSeason(year) {
    const lid = LEAGUES[year];
    const league = await getJson(API + "/league/" + lid);
    const start = (league.settings && league.settings.playoff_week_start) || 15;
    const [users, rosters, winners, losers] = await Promise.all([
      getJson(API + "/league/" + lid + "/users"),
      getJson(API + "/league/" + lid + "/rosters"),
      getJson(API + "/league/" + lid + "/winners_bracket").catch(() => []),
      getJson(API + "/league/" + lid + "/losers_bracket").catch(() => [])
    ]);
    const weeks = [];
    winners.concat(losers).forEach(m => { const w = start + (m.r || 1) - 1; if (weeks.indexOf(w) < 0) weeks.push(w); });
    if (!weeks.length) [start, start + 1, start + 2].forEach(w => weeks.push(w));
    const matchupsByWeek = {};
    await Promise.all(weeks.map(w => getJson(API + "/league/" + lid + "/matchups/" + w).catch(() => []).then(x => { matchupsByWeek[w] = x || []; })));
    SEASONS[year] = { raw: { league, users, rosters, winners, losers, matchupsByWeek } };
    SEASONS[year].data = buildSeason(year, league, users, rosters, winners, losers, matchupsByWeek);
    return SEASONS[year].data;
  }

  function rebuildCurrent() {
    const s = SEASONS[CURRENT];
    if (!s) return;
    const r = s.raw;
    s.data = buildSeason(CURRENT, r.league, r.users, r.rosters, r.winners, r.losers, r.matchupsByWeek);
  }

  async function loadAll() {
    try {
      nfl = await getJson(API + "/state/nfl").catch(() => null);
      await loadSeason(CURRENT);
      loaded = true; loadError = null;
      render();
      await Promise.all(YEARS.filter(y => y !== CURRENT).map(y => loadSeason(y).catch(() => null)));
      traded = await getJson(API + "/league/" + LEAGUES[CURRENT] + "/traded_picks").catch(() => { tradedFailed = true; return null; });
      render();
    } catch (e) {
      loadError = String(e && e.message || e);
      render();
    }
  }

  // Current owner (roster id) of a 2027 round-1 pick originally held by roster "orig".
  function pickOwner(orig) {
    if (!Array.isArray(traded)) return orig;
    const t = traded.find(x => String(x.season) === "2027" && Number(x.round) === 1 && Number(x.roster_id) === Number(orig));
    return t ? Number(t.owner_id) : orig;
  }
  function currentName(rid) {
    const t = siteTeams().find(x => Number(x.rosterId) === Number(rid));
    if (t) return String(t.team).trim();
    const s = SEASONS[CURRENT] && SEASONS[CURRENT].data;
    return s && s.teams[rid] ? s.teams[rid].name : "Team " + rid;
  }
  function currentAvatar(rid) {
    const t = siteTeams().find(x => Number(x.rosterId) === Number(rid));
    if (t && t.avatar) return t.avatar;
    const s = SEASONS[CURRENT] && SEASONS[CURRENT].data;
    return s && s.teams[rid] ? s.teams[rid].avatar : "";
  }

  // ------------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------------
  function avatar(id, cls, s) {
    s = s || S;
    if (id == null) return '<span class="av ' + (cls || "") + ' empty" aria-hidden="true">–</span>';
    const t = T(id, s);
    return t.avatar ? '<img class="av ' + (cls || "") + '" src="' + esc(t.avatar) + '" alt="" loading="lazy">' : '<span class="av ' + (cls || "") + '"></span>';
  }
  function ownerAvatar(rid) {
    const a = currentAvatar(rid);
    return a ? '<img class="av" src="' + esc(a) + '" alt="" loading="lazy">' : '<span class="av"></span>';
  }
  function seed(id, s) {
    s = s || S;
    return (id != null && trustedSeeds(s)) ? '<span class="seed" title="Seed ' + T(id, s).seed + '" aria-label="Seed ' + T(id, s).seed + '">' + T(id, s).seed + "</span>" : "";
  }
  function game(b, p) { return S[b].find(g => g.p === p); }
  function prev(b, g, id) { return S[b].filter(x => x.r < g.r && x.t.includes(id)).sort((a, c) => c.r - a.r)[0]; }
  function byes(b) {
    const first = new Set(S[b].filter(g => g.r === 1).flatMap(g => g.t));
    return S[b].filter(g => g.r === 2 && !g.p).flatMap(g => g.t).filter(id => id != null && !first.has(id));
  }
  function title(b, g) {
    if (g.p === 1) return b === "winners" ? "Championship final" : "Toilet Bowl final";
    if (g.p) return ord(g.p) + "-place game";
    return g.r === 1 ? "First round" : g.r === 2 ? "Semifinal" : "Final";
  }
  function status(g) {
    if (done(g)) return '<span class="status final">Final</span>';
    if (g.live) return '<span class="status live"><i></i>Live</span>';
    return '<span class="status upcoming">Upcoming</span>';
  }
  function path(b, g, id) {
    if (id == null) return "Determined by semifinals";
    const p = prev(b, g, id);
    if (!p) return g.r === 2 ? "Week 15: first-round bye" : T(id).record + " regular season";
    const other = p.t.find(x => x !== id);
    if (p.live) return "Week " + p.week + ": in progress";
    if (!done(p)) return "Week " + p.week + ": vs. " + nm(other);
    if (p.w === id) return "W" + p.week + ": advanced past " + nm(other);
    return "W" + p.week + ": lost to " + nm(other);
  }
  function roundName(r) { return ["", "First round", "Semifinals", "Finals"][r]; }
  function currentRound() {
    for (const r of [1, 2, 3]) if (["winners", "losers"].some(b => S[b].some(g => g.r === r && !done(g)))) return r;
    return 3;
  }
  function outcome(b, g) {
    if (g.p) {
      const a = g.p, c = g.p + 1;
      if (done(g)) {
        if (S.year === CURRENT) return '<span><span class="picklabel">2027 picks:</span> <b>' + nm(g.w) + "</b> #" + slot(b, a) + " · <b>" + nm(g.l) + "</b> #" + slot(b, c) + "</span>";
        return "<span>" + ord(a) + ": <b>" + nm(g.w) + "</b> · " + ord(c) + ": <b>" + nm(g.l) + "</b></span>";
      }
      if (S.year === CURRENT) {
        if (b === "winners" && g.p === 1) return "<span>Champion picks 12th · runner-up picks 11th</span>";
        if (b === "losers" && g.p === 1) return "<span>Winner picks 1st · loser picks 2nd</span>";
        return "<span>Picks — winner #" + slot(b, a) + " · loser #" + slot(b, c) + "</span>";
      }
      return "<span>Decides " + ord(a) + " and " + ord(c) + " place</span>";
    }
    if (done(g)) return "<span><b>" + nm(g.w) + "</b> advances</span>";
    if (g.live) return "<span>Live · provisional score</span>";
    return "<span>Winner advances to " + (g.r === 1 ? "semifinals" : "final") + "</span>";
  }
  function placeholder(g, i) {
    const f = g.from && g.from[i];
    if (f && f.w) return "Winner of a semifinal";
    if (f && f.l) return "Loser of a semifinal";
    return "To be decided";
  }

  // ------------------------------------------------------------------
  // Render
  // ------------------------------------------------------------------
  function card(b, g, prefix) {
    prefix = prefix || "";
    const key = b + "-" + g.id;
    const mine = state.team && g.t.includes(state.team);
    let leader = null;
    if (g.live && g.s[0] != null && g.s[1] != null && g.s[0] !== g.s[1]) {
      leader = b === "losers" ? (g.s[0] < g.s[1] ? g.t[0] : g.t[1]) : (g.s[0] > g.s[1] ? g.t[0] : g.t[1]);
    }
    const rows = g.t.map((id, i) => {
      const win = done(g) && g.w === id, loss = done(g) && g.w !== id;
      let tag = "";
      if (win) tag = '<span class="mark" aria-label="Winner">✓</span>';
      else if (g.live && leader === id) tag = '<span class="lead">Ahead</span>';
      return '<span class="teamrow ' + (win ? "win" : "") + " " + (loss ? "loss" : "") + " " + (id && id === state.team ? "mine" : "") + '">' +
        (trustedSeeds(S) ? (seed(id) || '<span class="seed">–</span>') : "") +
        avatar(id) +
        '<span class="who"><span class="name">' + (id == null ? placeholder(g, i) : nm(id)) + "</span>" +
        '<span class="path">' + path(b, g, id) + "</span></span>" +
        tag + '<span class="score">' + (g.s[i] == null ? "—" : fmt(g.s[i])) + "</span></span>";
    }).join("");
    return '<button type="button" class="match ' + b + " " + (g.p === 1 ? "mainfinal" : "") + " " + (g.live ? "islive" : "") + " " + (mine ? "highlighted" : "") + '" id="' + prefix + "m-" + key + '" data-match="' + key + '">' +
      '<span class="matchtop"><span>' + title(b, g) + "</span>" + status(g) + "</span>" + rows +
      '<span class="matchfoot">' + outcome(b, g) + '<span class="more" aria-hidden="true">›</span></span></button>';
  }
  function bye(b, id, prefix) {
    prefix = prefix || "";
    const mine = id === state.team;
    return '<button type="button" class="bye ' + (mine ? "highlighted" : "") + '" id="' + prefix + "bye-" + b + "-" + id + '" data-team="' + b + "-" + id + '">' +
      seed(id) + avatar(id) + '<span class="who"><span class="name">' + nm(id) + '</span><span class="path">' + T(id).record + ' regular season</span></span><span class="byetag">Bye</span></button>';
  }
  function feature(b) {
    const g = game(b, 1);
    if (!g) return "";
    let body = "";
    if (done(g)) {
      const wi = g.t.indexOf(g.w), li = 1 - wi;
      body = '<div class="champion">' + avatar(g.w, "large") +
        '<div class="champcopy"><span class="resultlabel">' + S.year + " " + (b === "winners" ? "champion" : "Toilet Bowl winner") + "</span>" +
        "<h3>" + nm(g.w) + "</h3><p>" + esc(T(g.w).manager) + (trustedSeeds(S) ? " · Seed " + T(g.w).seed : "") + "</p></div>" +
        '<div class="finalscore"><b>' + fmt(g.s[wi]) + "</b><span>" + fmt(g.s[li]) + "</span></div></div>" +
        '<p class="featurefoot">Beat ' + nm(g.l) + (b === "losers" ? " with the lower score" : "") + (S.year === CURRENT ? " · " + (b === "winners" ? "Picks 12th" : "Picks 1st") + " in 2027" : "") + "</p>";
    } else if (g.t.some(x => x == null)) {
      const semis = S[b].filter(x => x.r === 2 && !x.p);
      body = '<div class="pendinghero"><h3>Finalists to be decided</h3><p>The semifinal winners meet in Week 17.</p></div>' +
        '<div class="pendinglist">' + semis.map(x => "<div>" + nm(x.t[0]) + " <span>vs.</span> " + nm(x.t[1]) + "</div>").join("") + "</div>";
    } else {
      body = '<div class="versus">' + g.t.map((id, i) => (i ? '<span class="vs">vs.</span>' : "") + '<div class="vteam">' + avatar(id, "large") + "<div><h3>" + nm(id) + '</h3><span class="vseed">' + (trustedSeeds(S) ? "Seed " + T(id).seed + " · " : "") + T(id).record + "</span></div></div>").join("") + "</div>";
      if (g.live) body += '<p class="featurefoot">Live score: ' + fmt(g.s[0]) + " – " + fmt(g.s[1]) + "</p>";
      body += '<p class="featurefoot">' + (S.year !== CURRENT
        ? (b === "winners" ? "Winner is the league champion" : "Lower score wins the Toilet Bowl")
        : (b === "winners" ? "Winner is champion and picks <b>12th</b> · 1st place: <b>$780</b>" : "Lower score wins and picks <b>1st</b> · other team picks <b>2nd</b>")) + "</p>";
    }
    const active = state.bracket === b;
    const label = mobileQuery.matches ? (active ? "Details" : "Open bracket") : (active ? "View final details" : "View " + (b === "winners" ? "Championship" : "Toilet Bowl") + " bracket");
    return '<div class="feature ' + b + '"><div class="featurehead"><span>' + title(b, g) + "</span>" + status(g) + "</div>" + body +
      '<button type="button" class="featurelink" data-feature="' + b + '">' + label + ' <span aria-hidden="true">→</span></button></div>';
  }
  function renderHero() {
    const all = S.winners.concat(S.losers);
    const count = all.filter(done).length;
    const complete = all.length > 0 && count === all.length;
    const r = currentRound();
    const liveNow = all.some(g => g.live);
    let eyebrow, heading, desc;
    if (complete) {
      eyebrow = S.year + " postseason · Complete";
      heading = S.year + " final results";
      desc = "All " + all.length + " games in both brackets are final.";
    } else if (liveNow) {
      eyebrow = S.year + " postseason · Week " + (14 + r);
      heading = roundName(r) + " in progress";
      desc = count + " of " + all.length + " games are final across both brackets. Scores shown for games in progress are live and provisional.";
    } else {
      eyebrow = S.year + " postseason · Week " + (14 + r);
      heading = r === 1 ? "First round is up next" : r === 2 ? "Semifinals are up next" : "Finals are up next";
      desc = count + " of " + all.length + " games are final across both brackets. " + (all.length - count) + " remain in Week " + (14 + r) + ".";
    }
    const steps = [1, 2, 3].map(rr => {
      const gs = all.filter(g => g.r === rr), fin = gs.length > 0 && gs.every(done), live = gs.some(g => g.live), active = !complete && rr === r;
      const label = fin ? "Final" : live ? "Live" : "Upcoming";
      return '<li class="' + (fin ? "complete" : "") + " " + (active ? "current" : "") + '" ' + (active ? 'aria-current="step"' : "") + '><button type="button" data-roundjump="' + rr + '">' +
        '<span class="stepicon" aria-hidden="true">' + (fin ? "✓" : rr) + "</span>" +
        "<span><b>Week " + (14 + rr) + '<span class="long"> · ' + roundName(rr) + "</span></b><small>" + label + (S.year === CURRENT ? '<span class="date"> · ' + DATES[14 + rr] + "</span>" : "") + "</small></span></button></li>";
    }).join("");
    return '<section class="hero" aria-label="Playoff status"><div class="herotop"><div><div class="eyebrow">' + eyebrow + "</div><h2>" + heading + "</h2><p>" + desc + "</p></div>" +
      '<ol class="timeline" aria-label="Playoff rounds">' + steps + "</ol></div>" +
      '<div class="features">' + feature("winners") + feature("losers") + "</div></section>";
  }
  function stake(b) {
    if (b === "winners") return '<div class="stakecard"><div class="stakenum"><img src="championship-trophy.webp" alt=""></div><div><b>' + (S.year === CURRENT ? "Champion picks 12th" : "League champion") + "</b><p>" + (S.year === CURRENT ? "The champion takes the 2026 title and the last original slot in the 2027 draft." : "The winner of this final is the league champion.") + "</p></div></div>";
    return '<div class="stakecard"><div class="stakenum pick">#1</div><div><b>' + (S.year === CURRENT ? "Toilet Bowl winner picks 1st" : "Lowest score wins") + "</b><p>The lower score advances in the Toilet Bowl." + (S.year === CURRENT ? " The final’s winner earns the first original slot in the 2027 draft." : "") + "</p></div></div>";
  }
  function teamStrip() {
    const id = state.team;
    const b = ["winners", "losers"].find(b => S[b].some(g => g.t.includes(id))) || state.bracket;
    return '<div class="teamstrip">' + avatar(id) + "<div><b>" + nm(id) + "</b><span>" + Bname(b) + " · " + T(id).record + ' regular season</span></div><button type="button" class="btn" data-team="' + b + "-" + id + '">View team path</button></div>';
  }
  function renderBracket() {
    const b = state.bracket;
    const semis = S[b].filter(g => g.r === 2 && !g.p);
    const final = game(b, 1);
    const groups = semis.map(semi => {
      const parts = [];
      for (const id of semi.t) if (id != null && !S[b].some(g => g.r === 1 && g.t.includes(id))) parts.push(bye(b, id));
      for (const id of semi.t) { const q = S[b].find(g => g.r === 1 && g.t.includes(id)); if (q && parts.indexOf(card) < 0 && !parts.some(p => p.indexOf('data-match="' + b + "-" + q.id + '"') >= 0)) parts.push(card(b, q)); }
      return '<div class="feedgroup">' + parts.join("") + "</div>";
    }).join("");
    const placements = S[b].filter(g => g.p && g.p !== 1).sort((a, c) => a.r - c.r);
    const header = [1, 2, 3].map(r => {
      const gs = S[b].filter(g => g.r === r);
      const st = gs.length && gs.every(done) ? "Final" : gs.some(g => g.live) ? "Live" : "Upcoming";
      return '<div class="roundhead"><h3>' + roundName(r) + "</h3><span>Week " + (14 + r) + " · " + st + "</span></div>";
    }).join("");
    const mobileRounds = [1, 2, 3].map(r => {
      const gs = S[b].filter(g => g.r === r);
      const st = gs.length && gs.every(done) ? "✓ Final" : gs.some(g => g.live) ? "Live" : "Upcoming";
      return '<button type="button" data-round="' + r + '" aria-pressed="' + (state.round === r) + '"><b>Week ' + (14 + r) + "</b><span>" + st + "</span></button>";
    }).join("") + '<button type="button" data-round="0" aria-pressed="' + (state.round === 0) + '"><b>All</b><span>Rounds</span></button>';
    const mobile = (state.round ? [state.round] : [1, 2, 3]).map(r => {
      const gs = S[b].filter(g => g.r === r).sort((a, c) => (a.p || 0) - (c.p || 0));
      return '<div class="mround"><div class="roundhead"><h3>' + roundName(r) + "</h3><span>Week " + (14 + r) + "</span></div>" +
        (r === 1 ? byes(b).map(id => bye(b, id, "mobile-")).join("") : "") +
        gs.map(g => card(b, g, "mobile-")).join("") + "</div>";
    }).join("");
    const teamOptions = Object.values(S.teams).sort((a, c) => a.seed - c.seed);
    return '<section class="panel bracketpanel ' + b + '" id="brackets"><div class="brackettools">' +
      '<div class="segment brackettoggle" role="group" aria-label="Choose bracket">' +
      '<button type="button" data-bracket="winners" aria-pressed="' + (b === "winners") + '"><span>Championship bracket</span><small><span class="desk-copy">Top 6 · higher score wins</span><span class="mob-copy">Higher score wins</span></small></button>' +
      '<button type="button" data-bracket="losers" aria-pressed="' + (b === "losers") + '"><span>Toilet Bowl</span><small><span class="desk-copy">Bottom 6 · lower score wins</span><span class="mob-copy">Lower score wins</span></small></button></div>' +
      '<div class="teamfilter"><label for="npTeamSelect">Highlight a team</label><select id="npTeamSelect"><option value="0">All teams</option>' + teamOptions.map(t => '<option value="' + t.id + '" ' + (state.team === t.id ? "selected" : "") + ">" + esc(t.name) + "</option>").join("") + "</select></div></div>" +
      '<div class="bracketintro"><div><h2>' + S.year + " " + Bname(b) + (b === "losers" ? " bracket" : "") + "</h2><p>" + (b === "winners" ? "Single elimination for the league title." : "The lower-scoring team advances.") + " " + (S.reseed ? "Semifinals were reseeded; " : "") + "each line follows a team’s actual path.</p></div>" +
      '<span class="legend">' + (trustedSeeds(S) ? '<span class="seed">1</span> League seed' : "Regular-season records shown") + "</span></div>" +
      (state.team ? teamStrip() : "") +
      (!trustedSeeds(S) ? '<p class="seednote">Sleeper doesn’t provide official seed numbers here. The ' + S.year + " bracket differs from a ranking by record and points, so this season shows regular-season records instead of estimated seeds.</p>" : "") +
      '<div class="desktopbracket"><div class="roundheads">' + header + '</div><div class="tree" id="tree">' +
      '<svg class="connectors" id="connectors" aria-hidden="true"></svg>' +
      '<div class="col firstcol">' + groups + "</div>" +
      '<div class="col semicol">' + semis.map(g => '<div class="semigroup">' + card(b, g) + "</div>").join("") + "</div>" +
      '<div class="col finalcol">' + (final ? card(b, final) : "") + stake(b) + "</div></div>" +
      '<div class="placements"><div class="placementhead"><h3>Placement games</h3><p>Teams that don’t advance to the final still play for their finishing position.</p></div>' +
      '<div class="placementgrid">' + placements.map(g => '<div class="placement"><div class="placeweek">Week ' + g.week + "</div>" + card(b, g) + "</div>").join("") + "</div></div></div>" +
      '<div class="mobilebracket"><div class="segment roundtoggle" role="group" aria-label="Choose round">' + mobileRounds + "</div>" + mobile +
      (state.round === 3 || state.round === 0 ? stake(b) : "") + "</div></section>";
  }
  function placementsFor(s, b) {
    const out = {};
    for (const g of s[b]) if (g.p && done(g)) { out[g.p] = g.w; out[g.p + 1] = g.l; }
    return out;
  }
  function ownerLine(orig) {
    const o = pickOwner(orig);
    if (Number(o) === Number(orig)) return "";
    return '<span class="draftowner">Pick owner: <b>' + esc(currentName(o)) + '</b> <span class="via">⇄ via ' + nm(orig) + "</span></span>";
  }
  function renderDraft() {
    const current = S.year === CURRENT;
    const group = b => {
      const ps = placementsFor(S, b);
      const places = b === "winners" ? [6, 5, 4, 3, 2, 1] : [1, 2, 3, 4, 5, 6];
      return '<div class="draftgroup"><div class="drafthead"><h3>' + (current ? (b === "losers" ? "Picks 1–6" : "Picks 7–12") : Bname(b)) + "</h3><span>" + (current ? (b === "losers" ? "Toilet Bowl" : "Championship bracket") : (b === "losers" ? "Lower score won" : "Higher score won")) + "</span></div><ol>" +
        places.map(p => {
          const id = ps[p], n = current ? slot(b, p) : p;
          const g = S[b].find(x => x.p && (x.p === p || x.p + 1 === p));
          let content;
          if (id != null) {
            const basis = b === "winners" && p === 1 ? "Champion" : Bname(b) + " · " + ord(p);
            content = avatar(id) + '<span class="draftteam"><b>' + nm(id) + "</b><small>" + basis + "</small>" + (current ? ownerLine(id) : "") + '</span><span class="draftstatus">✓ Final</span>';
          } else {
            const known = g && g.t.every(x => x != null);
            const candidates = known ? g.t.map(x => nm(x)).join(" or ") : "Teams to be decided";
            let owners = "";
            if (current && known && Array.isArray(traded)) {
              const os = g.t.map(x => pickOwner(x));
              if (os.some((o, i) => Number(o) !== Number(g.t[i]))) {
                owners = '<span class="draftowner">If it goes to ' + g.t.map((x, i) => nm(x) + ": <b>" + esc(currentName(os[i])) + "</b>" + (Number(os[i]) !== Number(x) ? ' <span class="via">⇄ via ' + nm(x) + "</span>" : "")).join("<br>If it goes to ") + "</span>";
              }
            }
            content = '<span class="av empty" aria-hidden="true">–</span><span class="draftteam"><b class="pendingname">' + candidates + "</b><small>" + (g ? title(b, g) : "") + " · " + ord(p) + " place</small>" + owners + '</span><span class="draftstatus pending">Pending</span>';
          }
          return '<li class="' + (state.team && id === state.team ? "mine" : "") + '"><span class="draftnum">' + (current ? "#" + n : ord(n)) + "</span>" + content + "</li>";
        }).join("") + "</ol></div>";
    };
    const fixed = ["winners", "losers"].reduce((n, b) => n + Object.keys(placementsFor(S, b)).length, 0);
    let note = current
      ? fixed + " of 12 original slots are locked in; the rest depend on unfinished games." + (Array.isArray(traded) ? " Traded picks show the current owner, with the original team as “via”." : (tradedFailed ? " Pick ownership could not be loaded from Sleeper right now." : ""))
      : "Finishing positions in each bracket, based on Sleeper results.";
    return '<section class="panel" id="draftorder"><div class="sectionhead"><div><h2>' + (current ? "2027 draft order" : "Final positions in " + S.year) + "</h2><p>" + note + "</p></div>" +
      '<button type="button" class="btn" data-goto="draft">Open Draft page</button></div>' +
      '<div class="draftgrid">' + group("losers") + group("winners") + "</div></section>";
  }
  function renderHistory() {
    const cards = YEARS.map(y => {
      const s = SEASONS[y] && SEASONS[y].data;
      if (!s) return '<article class="historycard"><div class="historytop"><span class="year">' + y + '</span></div><p class="loading">Unavailable</p></article>';
      const f = s.winners.find(g => g.p === 1), l = s.losers.find(g => g.p === 1);
      if (!f || !l) return "";
      const wi = f.t.indexOf(f.w);
      const top = '<div class="historytop"><span class="year">' + y + '</span><span class="status ' + (done(f) ? "final" : "upcoming") + '">' + (done(f) ? "Final" : "Final upcoming") + "</span></div>";
      const body = done(f)
        ? '<div class="historychamp">' + avatar(f.w, "large", s) + "<div><small>Champion</small><h3>" + nm(f.w, s) + "</h3><span>" + esc(T(f.w, s).manager) + "</span></div></div>" +
          '<div class="historyfinal"><span>Runner-up</span><b>' + nm(f.l, s) + '</b><span class="historyscore">Final: ' + fmt(f.s[wi]) + " – " + fmt(f.s[1 - wi]) + "</span></div>" +
          '<div class="historyloser"><small>Toilet Bowl winner</small><b>' + (done(l) ? nm(l.w, s) : "Pending") + "</b></div>"
        : '<div class="historychamp"><img class="smalltrophy" src="championship-trophy.webp" alt=""><div><small>Champion</small><h3>Not yet decided</h3><span>Week 17 final</span></div></div>' +
          '<div class="historyfinal"><span>Championship finalists</span>' + (f.t.every(x => x != null) ? "<b>" + nm(f.t[0], s) + "</b><b>" + nm(f.t[1], s) + "</b>" : "<b>To be decided</b>") + "</div>" +
          '<div class="historyloser"><small>Toilet Bowl finalists</small>' + (l.t.every(x => x != null) ? "<b>" + nm(l.t[0], s) + "</b><b>" + nm(l.t[1], s) + "</b>" : "<b>To be decided</b>") + "</div>";
      return '<article class="historycard ' + (state.year === y ? "active" : "") + '">' + top + body +
        '<button type="button" class="btn" data-season="' + y + '">View ' + y + " bracket</button></article>";
    }).join("");
    return '<section id="champions"><div class="sectionhead"><div><h2>Champions history</h2><p>Every season since 2023, with the team names used that year.</p></div></div>' +
      '<div class="historygrid">' + cards + "</div>" +
      '<div class="throne"><div><h3>The Iron Throne</h3><p>Meet the champion and the rest of the league in the interactive season throne.</p></div><button type="button" class="btn" data-throne>Open The Iron Throne</button></div></section>';
  }
  function render() {
    if (!ROOT) return;
    const sel = $("#npSeasonSelect");
    if (sel) sel.value = String(state.year);
    const app = $("#npApp");
    const data = SEASONS[state.year] && SEASONS[state.year].data;
    if (!data) {
      app.innerHTML = '<section class="panel loading">' + (loadError ? "Playoff data could not be loaded from Sleeper right now. Please refresh to try again." : (SEASONS[CURRENT] ? "Loading the " + state.year + " playoffs from Sleeper…" : "Loading playoffs from Sleeper…")) + "</section>";
      return;
    }
    S = data;
    if (!state.roundTouched) state.round = currentRound();
    app.innerHTML = renderHero() + renderBracket() + renderDraft() + renderHistory();
    requestAnimationFrame(draw);
  }

  function rect(a, base) { const r = a.getBoundingClientRect(); return { l: r.left - base.left, r: r.right - base.left, y: (r.top + r.bottom) / 2 - base.top }; }
  function draw() {
    const tree = $("#tree"); if (!tree || !tree.offsetWidth || !S) return;
    const base = tree.getBoundingClientRect(), b = state.bracket;
    let lines = "";
    const connect = (from, to, id) => {
      if (!from || !to) return;
      const a = rect(from, base), c = rect(to, base);
      const x1 = a.r, x2 = c.l, y1 = a.y, y2 = c.y, mx = (x1 + x2) / 2;
      const active = state.team && state.team === id;
      let d;
      if (Math.abs(y1 - y2) < 2) d = "M" + x1 + " " + y1 + "H" + x2;
      else {
        const dir = y2 > y1 ? 1 : -1, rad = Math.min(8, Math.abs(y2 - y1) / 2);
        d = "M" + x1 + " " + y1 + "H" + (mx - rad) + "Q" + mx + " " + y1 + " " + mx + " " + (y1 + dir * rad) + "V" + (y2 - dir * rad) + "Q" + mx + " " + y2 + " " + (mx + rad) + " " + y2 + "H" + x2;
      }
      lines += '<path d="' + d + '" fill="none" stroke="' + (active ? "#e8c978" : b === "winners" ? "#7d8ba3" : "#7297b4") + '" stroke-width="' + (active ? 3 : 1.5) + '"/>';
    };
    for (const g of S[b].filter(g => !g.p && g.r > 1)) {
      g.t.forEach((id, i) => {
        const to = $("#m-" + b + "-" + g.id);
        if (id == null) {
          const f = g.from[i];
          if (f && f.w) connect($("#m-" + b + "-" + f.w), to, null);
          return;
        }
        const p = prev(b, g, id);
        const from = p ? $("#m-" + b + "-" + p.id) : g.r === 2 ? $("#bye-" + b + "-" + id) : null;
        connect(from, to, id);
      });
    }
    const svg = tree.querySelector("#connectors");
    if (svg) svg.innerHTML = lines;
  }

  // ------------------------------------------------------------------
  // Dialogs
  // ------------------------------------------------------------------
  function pathList(b, id) {
    const games = S[b].filter(g => g.t.includes(id)).sort((a, c) => a.r - c.r);
    let rows = "";
    if (byes(b).includes(id)) rows += '<li><span class="pw">Week 15</span><div><b>First-round bye</b><small>Advanced directly to the semifinals</small></div></li>';
    for (const g of games) {
      const i = g.t.indexOf(id), j = 1 - i;
      let result = "Upcoming";
      if (done(g)) result = g.w === id ? (g.p === 1 ? "Won the final" : g.p ? "Finished " + ord(g.p) : "Advanced") : (g.p ? "Finished " + ord(g.p + 1) : "Moved to a placement game");
      if (g.live) result = "Live";
      rows += '<li><span class="pw">Week ' + g.week + "</span><div><b>" + title(b, g) + " vs. " + nm(g.t[j]) + "</b><small>" + result + (g.s[i] != null ? " · " + fmt(g.s[i]) + " – " + fmt(g.s[j]) : "") + "</small></div></li>";
    }
    return '<div class="pathblock"><div class="pathperson">' + avatar(id) + "<div><h4>" + nm(id) + "</h4><small>" + esc(T(id).manager) + " · " + T(id).record + (trustedSeeds(S) ? " · Seed " + T(id).seed : "") + '</small></div></div><ol class="pathitems">' + rows + "</ol></div>";
  }
  function showDialog(content) { DLG.innerHTML = content; if (!DLG.open) DLG.showModal(); }
  function openMatch(key) {
    const [b, id] = key.split("-"); const g = S[b].find(x => x.id === +id);
    if (!g) return;
    let stakes = "";
    if (g.p) {
      const a = g.p, c = g.p + 1;
      stakes = "<p>Winner finishes " + ord(a) + " in the " + Bname(b) + "; loser finishes " + ord(c) + "." + (S.year === CURRENT ? " These positions earn original 2027 draft picks <b>#" + slot(b, a) + "</b> and <b>#" + slot(b, c) + "</b>, respectively." : "") + "</p>";
    } else stakes = "<p>" + (g.r === 1 ? "Winner advances to the semifinals. Loser plays for 5th and 6th place in Week 16." : "Winner advances to the final. Loser plays for 3rd and 4th place in Week 17.") + "</p>";
    const scoreline = g.t.map((id, i) => '<div class="detailteam">' + avatar(id) + "<div><b>" + (id == null ? placeholder(g, i) : nm(id)) + "</b><small>" + (done(g) ? (g.w === id ? "✓ Winner" : "Lost") : g.live ? "Live" : "Upcoming") + "</small></div><strong>" + (g.s[i] == null ? "—" : fmt(g.s[i])) + "</strong></div>").join("");
    showDialog('<div class="dialoghead"><div><div class="eyebrow">' + S.year + " · " + Bname(b) + " · Week " + g.week + '</div><h2 id="nutPlayoffsDialogTitle">' + title(b, g) + '</h2></div><button type="button" class="close" data-close aria-label="Close">×</button></div>' +
      '<div class="detailscore">' + scoreline + "</div>" +
      '<div class="rulestext"><p><b>' + (b === "losers" ? "The lower score wins in the Toilet Bowl." : "The higher score wins in the Championship bracket.") + "</b></p>" + stakes + (!done(g) && !g.live ? "<p>This game has not started.</p>" : "") + "</div>" +
      '<h3 class="pathsTitle">Playoff history of these teams</h3>' +
      '<div class="dialogpaths">' + (g.t.filter(x => x != null).map(x => pathList(b, x)).join("") || "<p>Teams have not been decided.</p>") + "</div>");
  }
  function openTeam(key) {
    const [b, id0] = key.split("-"), id = +id0;
    showDialog('<div class="dialoghead"><div><div class="eyebrow">' + S.year + " · " + Bname(b) + '</div><h2 id="nutPlayoffsDialogTitle">Team path</h2></div><button type="button" class="close" data-close aria-label="Close">×</button></div>' + pathList(b, id));
  }
  function goBracket() {
    const el = $("#brackets");
    if (el) el.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  }
  function go(page) {
    if (typeof window.dsNavigate === "function") window.dsNavigate(page);
    else location.hash = page;
  }
  function openThrone() {
    const btn = document.querySelector('#ds-page-playoffs .ds-subtab[data-sub="playoffs-throne"]');
    if (btn) btn.click();
    window.scrollTo({ top: 0, behavior: "auto" });
  }
  function backToBrackets() {
    const btn = document.querySelector('#ds-page-playoffs .ds-subtab[data-sub="playoffs-brackets"]');
    if (btn) btn.click();
    try { history.replaceState({ ds: true, page: "playoffs", sub: "playoffs-brackets", rb: null }, "", "#playoffs"); } catch (_) {}
    window.scrollTo({ top: 0, behavior: "auto" });
  }

  document.addEventListener("click", e => {
    const el = e.target.closest("button"); if (!el) return;
    if (el.closest("[data-np-back]")) { backToBrackets(); return; }
    if (!ROOT || !(ROOT.contains(el) || (DLG && DLG.contains(el)))) return;
    const ds = el.dataset;
    if ("close" in ds) { DLG.close(); return; }
    if (!S) return;
    if (ds.match) { openMatch(ds.match); return; }
    if (ds.team) { openTeam(ds.team); return; }
    if ("throne" in ds) { openThrone(); return; }
    if (ds.goto) { go(ds.goto); return; }
    let restore = null, jump = false;
    if (ds.bracket) { state.bracket = ds.bracket; restore = '.brackettoggle [data-bracket="' + ds.bracket + '"]'; }
    else if (ds.round !== undefined) { state.round = +ds.round; state.roundTouched = true; restore = '[data-round="' + ds.round + '"]'; }
    else if (ds.roundjump) { state.round = +ds.roundjump; state.roundTouched = true; jump = true; }
    else if (ds.feature) {
      if (state.bracket === ds.feature) { openMatch(ds.feature + "-" + game(ds.feature, 1).id); return; }
      state.bracket = ds.feature; restore = '[data-feature="' + ds.feature + '"]';
    }
    else if (ds.season) { state.year = +ds.season; state.team = 0; state.roundTouched = false; jump = true; }
    else return;
    render();
    if (jump) goBracket();
    if (restore) { const n = [...ROOT.querySelectorAll(restore)].find(x => x.offsetParent !== null); if (n) n.focus({ preventScroll: true }); }
  });
  document.addEventListener("change", e => {
    if (!ROOT || !ROOT.contains(e.target)) return;
    if (e.target.id === "npSeasonSelect") { state.year = +e.target.value; state.team = 0; state.roundTouched = false; render(); }
    if (e.target.id === "npTeamSelect") {
      state.team = +e.target.value;
      if (state.team && S) { const b = ["winners", "losers"].find(b => S[b].some(g => g.t.includes(state.team))); if (b) state.bracket = b; }
      render();
      const s = $("#npTeamSelect"); if (s) s.focus({ preventScroll: true });
    }
  });

  const mobileQuery = matchMedia("(max-width:650px)");

  // ------------------------------------------------------------------
  // Mount
  // ------------------------------------------------------------------
  function hideLegacyBrackets() {
    ["champBracketScroll", "toiletBracketScroll"].forEach(id => {
      const sec = document.getElementById(id);
      const cardEl = sec && (sec.closest("#slot-playoffs-brackets .ds-card") || sec.closest(".bracket-section"));
      if (cardEl && !cardEl.classList.contains("np-legacy-bracket")) cardEl.classList.add("np-legacy-bracket");
    });
  }
  function addBackLink(sub, label) {
    const panel = document.querySelector('#ds-page-playoffs .ds-subpanel[data-sub="' + sub + '"]');
    if (!panel || panel.querySelector("[data-np-back]")) return;
    const d = document.createElement("div");
    d.className = "np-back";
    d.setAttribute("data-np-back", "");
    d.innerHTML = '<button type="button">← ' + label + "</button>";
    panel.insertBefore(d, panel.firstChild);
  }
  function mount() {
    const page = document.getElementById("ds-page-playoffs");
    const slot = document.getElementById("slot-playoffs-brackets");
    if (!page || !slot || document.getElementById("nutPlayoffs")) return;
    page.classList.add("np-on");
    const head = page.querySelector(".ds-page-head");
    if (head) {
      const h = head.querySelector("h2"); if (h) h.textContent = "Playoffs";
      const p = head.querySelector("p"); if (p) p.textContent = "Championship and Toilet Bowl brackets, the 2027 draft order, champions history, and The Iron Throne.";
    }
    const hero = document.getElementById("dsPlayoffsHero");
    if (hero) hero.style.display = "none";
    ROOT = document.createElement("div");
    ROOT.id = "nutPlayoffs";
    ROOT.innerHTML = '<div class="np-toolbar"><label for="npSeasonSelect">Season</label><select id="npSeasonSelect" aria-label="Playoff season">' +
      YEARS.map(y => '<option value="' + y + '">' + y + " season</option>").join("") + "</select></div>" +
      '<nav class="jumplinks" aria-label="On this page"><a href="#brackets" data-jump="brackets">Brackets</a><a href="#draftorder" data-jump="draftorder">Draft order</a><a href="#champions" data-jump="champions">Champions</a></nav>' +
      '<div class="content" id="npApp"></div>' +
      '<section class="panel notes" style="margin-top:24px"><details><summary>About the playoff brackets and draft order</summary><div class="detailsbody">' +
      "<p>Brackets, scores and results come live from Sleeper. In the Toilet Bowl, the lower score advances.</p>" +
      "<p>Under Article VI, next year’s draft order is set by this year’s playoff results: the Toilet Bowl sets picks 1–6, starting with its winner, and the Championship bracket sets picks 7–12, with the champion picking 12th. If a pick was traded, the team that owns it uses it.</p>" +
      "<p>Seeds are shown for 2026 and 2023. For 2024 and 2025, regular-season records are shown instead.</p>" +
      "</div></details></section>";
    slot.insertBefore(ROOT, slot.firstChild);
    ROOT.addEventListener("click", e => {
      const a = e.target.closest("a[data-jump]");
      if (!a) return;
      e.preventDefault();
      const t = document.getElementById(a.dataset.jump);
      if (t) t.scrollIntoView({ behavior: "auto", block: "start" });
    });
    DLG = document.createElement("dialog");
    DLG.id = "nutPlayoffsDialog";
    DLG.setAttribute("aria-labelledby", "nutPlayoffsDialogTitle");
    DLG.addEventListener("click", e => { if (e.target === DLG) DLG.close(); });
    document.body.appendChild(DLG);
    addBackLink("playoffs-throne", "Back to playoff brackets");
    addBackLink("playoffs-history", "Back to playoff brackets");
    hideLegacyBrackets();
    render();
    loadAll();
    // Team names and avatars arrive from Sleeper after first paint; legacy brackets are moved in by redesign.js.
    let n = 0;
    const t = setInterval(() => {
      n++;
      hideLegacyBrackets();
      if (n === 3 || n === 8) { rebuildCurrent(); render(); }
      if (n > 12) clearInterval(t);
    }, 1500);
  }

  window.addEventListener("resize", () => requestAnimationFrame(draw));
  window.addEventListener("ds-page-changed", () => { hideLegacyBrackets(); requestAnimationFrame(draw); });
  mobileQuery.addEventListener("change", () => render());
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(draw);

  window.NutPlayoffsPage = { state, SEASONS, render, get traded() { return traded; } };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount); else mount();
})();
