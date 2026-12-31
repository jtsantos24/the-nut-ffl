/* ==========================================================================
   THE NUT FFL — FRANCHISES PAGE REDESIGN (live)
   Default view: picker grid of all 12 franchises. ?team=N opens one franchise;
   picking a team pushes a history entry so browser Back returns to the picker.
   Every number is computed in the browser from Sleeper and the site's existing
   logic: dynasty Trade Value model (NutDynasty / computePlayerValue, market
   values from Stats Guy Fantasy), the existing Manager Rating calculation
   (redesign.js computeAdvancedMetrics), Power Rankings, draft grades, traded
   picks, brackets, head-to-head, trades, Bonus, FAAB and the Ledger.
   Nothing is stored and nothing implies sign-in.
   ========================================================================== */
(function () {
  "use strict";

  const API = "https://api.sleeper.app/v1";
  const LEAGUE_2026 = "1333691133745704960";

  // Trophy layout. "compact" is the approved tile in the hero. "big" renders the
  // restyled trophy-case artwork section instead of the tile; switch this one
  // constant (or call NutFranchisePage.setTrophyVariant("big")) to swap later.
  let TROPHY_VARIANT = "compact";

  const S = {
    core: null, dyn: null, players: null, tx: null,
    league: null, lineups: {}, lineupWeek: null,
    loaded: false, loading: null, errors: [], dynastyFailed: false
  };
  let rendered = "";
  let started = false;

  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = n => (n == null || !isFinite(n)) ? "—" : Math.round(n).toLocaleString("en-US");
  const fmt1 = n => (n == null || !isFinite(n)) ? "—" : Number(n).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  function ord(n) { if (n == null) return "—"; const s = ["th", "st", "nd", "rd"], v = n % 100; return n + "<sup>" + (s[(v - 20) % 10] || s[v] || s[0]) + "</sup>"; }
  const clean = s => String(s || "").trim();
  const G = name => { try { return (0, eval)("typeof " + name + " !== 'undefined' ? " + name + " : undefined"); } catch (_) { return undefined; } };
  const TREND = { up: ["↑", "Rising"], flat: ["→", "Steady"], down: ["↓", "Falling"] };
  const ORD_WORD = ["", "1st", "2nd", "3rd", "4th"];

  function getJson(url) { return fetch(url).then(r => { if (!r.ok) throw new Error("HTTP " + r.status + " " + url); return r.json(); }); }

  // ------------------------------------------------------------------
  // URL / navigation
  // ------------------------------------------------------------------
  function teamFromUrl() {
    const q = new URLSearchParams(location.search).get("team");
    if (!q || !/^[0-9]+$/.test(q)) return null;
    const n = Number(q);
    return n >= 1 && n <= 12 ? n : null;
  }
  function teamUrl(id) {
    const u = new URL(location.href);
    if (id) u.searchParams.set("team", String(id)); else u.searchParams.delete("team");
    u.hash = "#franchise";
    return u.pathname + u.search + u.hash;
  }
  function onFranchisePage() {
    const p = document.getElementById("ds-page-franchise");
    return !!(p && p.classList.contains("active"));
  }
  function navigateTeam(id, focus) {
    try { history.pushState({ ds: true, page: "franchise", sub: "franchise-profile", rb: null, nfTeam: id || null }, "", teamUrl(id)); } catch (_) {}
    if ((!onFranchisePage() || raBoardActive()) && typeof window.dsNavigate === "function") window.dsNavigate("franchise", "franchise-profile", true);
    render(true);
    if (focus) {
      window.scrollTo(0, 0);
      const h = document.querySelector("#nfRoot h2");
      if (h) { h.setAttribute("tabindex", "-1"); h.focus({ preventScroll: true }); }
    }
  }

  // ------------------------------------------------------------------
  // Data loading (lazy: only once the Franchises page is opened)
  // ------------------------------------------------------------------
  async function playersDb(core) {
    if (core && core.players && Object.keys(core.players).length) return core.players;
    try { if (typeof getAllPlayers === "function") { const p = await getAllPlayers(); if (p) return p; } } catch (_) {}
    return {};
  }

  async function loadLineups() {
    const lg = await getJson(API + "/league/" + LEAGUE_2026);
    S.league = lg;
    const leg = Math.max(1, Math.min(18, Number(lg.settings && lg.settings.leg) || 1));
    const weeks = [];
    for (let w = leg; w >= 1; w--) weeks.push(w);
    const data = {};
    // Fetch newest first; stop once every team has a lineup.
    const has = st => Array.isArray(st) && st.some(x => x && String(x) !== "0");
    for (const w of weeks) {
      data[w] = await getJson(API + "/league/" + LEAGUE_2026 + "/matchups/" + w).catch(() => []);
      const ids = [];
      for (let i = 1; i <= 12; i++) ids.push(i);
      const done = ids.every(rid => {
        for (let x = leg; x >= w; x--) {
          const m = (data[x] || []).find(e => Number(e.roster_id) === rid);
          if (m && has(m.starters)) return true;
        }
        return false;
      });
      if (done) break;
    }
    S.lineupWeek = leg;
    S.lineups = {};
    for (let rid = 1; rid <= 12; rid++) {
      let chosen = null, st = null;
      for (let w = leg; w >= 1; w--) {
        if (!data[w]) break;
        const m = (data[w] || []).find(e => Number(e.roster_id) === rid);
        if (m && has(m.starters)) { chosen = w; st = m.starters; break; }
      }
      S.lineups[rid] = { week: chosen, fallback: chosen != null && chosen !== leg, starters: st || [] };
    }
  }

  function load() {
    if (S.loading) return S.loading;
    S.loading = (async () => {
      const NR = window.NutRecords;
      try {
        S.core = await NR.NutArchive.loadCore();
        try { if (!S.core.players || !Object.keys(S.core.players).length) await NR.NutArchive.ensurePlayers(); } catch (_) {}
        const players = await playersDb(S.core);
        if ((players && Object.keys(players).length) || !S.players || !Object.keys(S.players).length) S.players = players;
      } catch (e) { S.errors.push("archive: " + (e && e.message || e)); }
      S.baseLoaded = true;
      if (raBoardActive()) render(false);
      const jobs = [];
      jobs.push((async () => {
        try {
          if (!S.core || !window.NutDynasty) throw new Error("dynasty model unavailable");
          S.dyn = await window.NutDynasty.loadDynasty(S.core);
        } catch (e) { S.dynastyFailed = true; S.errors.push("dynasty: " + (e && e.message || e)); }
      })());
      jobs.push((async () => {
        try { S.tx = await NR.NutArchive.loadTransactions(); } catch (e) { S.errors.push("transactions: " + (e && e.message || e)); }
      })());
      jobs.push((async () => {
        try { await loadLineups(); } catch (e) { S.errors.push("lineups: " + (e && e.message || e)); }
        if (raBoardActive()) render(false);
      })());
      jobs.push((async () => {
        try {
          const b = window.NutFranchiseBridge;
          if (b && b.ensureWeeklyScores) {
            await b.ensureWeeklyScores();
            for (let i = 0; i < 60 && !b.weeklyReady(); i++) await new Promise(r => setTimeout(r, 250));
          }
        } catch (_) {}
      })());
      await Promise.all(jobs);
      S.loaded = true;
      render(true);
    })();
    return S.loading;
  }

  // ------------------------------------------------------------------
  // Model
  // ------------------------------------------------------------------
  function rankDesc(map) {
    const keys = Object.keys(map);
    const out = {};
    keys.forEach(k => { out[k] = 1 + keys.filter(j => map[j] > map[k]).length; });
    return out;
  }
  function rankAsc(map) { const m = {}; Object.keys(map).forEach(k => { m[k] = -map[k]; }); return rankDesc(m); }

  function pInfo(pid) {
    const q = (S.players && S.players[pid]) || {};
    return q;
  }
  function pname(pid) {
    const q = pInfo(pid);
    return q.full_name || [q.first_name, q.last_name].filter(Boolean).join(" ") || String(pid);
  }
  function pgroup(pid) {
    const v = S.dyn && S.dyn.values && S.dyn.values[pid];
    if (v && v.group) return v.group;
    const q = pInfo(pid);
    const x = q.position;
    if (["QB", "RB", "WR", "TE"].indexOf(x) >= 0) return x;
    if (["DL", "DE", "DT", "NT", "EDGE"].indexOf(x) >= 0) return "DL";
    if (["LB", "ILB", "OLB", "MLB"].indexOf(x) >= 0) return "LB";
    if (["DB", "CB", "S", "SS", "FS"].indexOf(x) >= 0) return "DB";
    return x;
  }
  function pval(pid) { const v = S.dyn && S.dyn.values && S.dyn.values[pid]; return (v && Number(v.value)) || 0; }

  function liveTeams() {
    const list = (typeof TEAMS !== "undefined" && Array.isArray(TEAMS)) ? TEAMS : [];
    return list;
  }

  function seasonRosterForOwner(season, owner) {
    const hit = Object.entries(season.rosters || {}).find(([, r]) => r.ownerId === owner);
    return hit ? { rid: Number(hit[0]), r: hit[1] } : null;
  }

  function standings(season) {
    const rows = Object.entries(season.rosters || {}).map(([rid, r]) => {
      const st = r.settings || {};
      return { rid: Number(rid), owner: r.ownerId, w: Number(st.wins || 0), l: Number(st.losses || 0), t: Number(st.ties || 0), pf: Math.round((Number(st.fpts || 0) + Number(st.fpts_decimal || 0) / 100) * 100) / 100 };
    });
    rows.sort((a, b) => ((b.w + 0.5 * b.t) - (a.w + 0.5 * a.t)) || (b.pf - a.pf));
    return rows;
  }

  const ptsOf = e => e.custom_points != null ? Number(e.custom_points) : Number(e.points || 0);

  function postseason(season, rid) {
    const out = { bracket: null, games: [] };
    const wk = {};
    (season.weeks || []).forEach(w => { wk[w.week] = w.entries || []; });
    [["winnersBracket", "Championship"], ["losersBracket", "Toilet Bowl"]].forEach(([key, label]) => {
      (season[key] || []).forEach(m => {
        if (m.t1 !== rid && m.t2 !== rid) return;
        const w = season.playoffStart + (m.r || 1) - 1;
        const pm = {};
        (wk[w] || []).forEach(e => { pm[e.roster_id] = ptsOf(e); });
        const opp = m.t2 === rid ? m.t1 : m.t2;
        let res = null;
        if (m.w != null) res = m.w === rid ? "W" : "L";
        out.bracket = label;
        out.games.push({ week: w, p: m.p, round: m.r, opp, pts: pm[rid], oppPts: pm[opp], res });
      });
    });
    out.games.sort((a, b) => a.week - b.week);
    return out;
  }

  function inWinnersBracket(season, rid) {
    return (season.winnersBracket || []).some(m => m.t1 === rid || m.t2 === rid);
  }

  function buildModel() {
    const core = S.core;
    if (!core || !Array.isArray(core.seasons) || !core.seasons.length) return null;
    const seasons = core.seasons.slice().sort((a, b) => a.season - b.season);
    const cur = seasons[seasons.length - 1];
    const teams = liveTeams();
    const ids = Object.keys(cur.rosters || {}).map(Number).sort((a, b) => a - b);
    const T = {};
    ids.forEach(rid => {
      const r = cur.rosters[rid];
      const lt = teams.find(t => Number(t.rosterId) === rid) || {};
      T[rid] = {
        rid, owner: r.ownerId,
        name: clean(lt.team) || clean(r.teamName) || ("Team " + rid),
        manager: lt.manager || r.username || "",
        avatar: lt.avatar || (r.avatar ? "https://sleepercdn.com/avatars/thumbs/" + r.avatar : ""),
        roster: r
      };
    });
    const nameOf = rid => T[rid] ? T[rid].name : "Team " + rid;
    const ridOfOwner = {};
    ids.forEach(rid => { ridOfOwner[T[rid].owner] = rid; });

    // ---- Manager Rating (existing calculation from redesign.js) ----
    const bridge = window.NutFranchiseBridge;
    const ratingReady = !!(bridge && bridge.weeklyReady && bridge.weeklyReady());
    let ratings = {};
    if (bridge && bridge.computeAdvancedMetrics) {
      try {
        const { rows } = bridge.computeAdvancedMetrics();
        rows.forEach(row => { ratings[Number(row.team.rosterId)] = row; });
      } catch (_) {}
    }
    const ratingVals = {};
    ids.forEach(rid => { if (ratings[rid]) ratingVals[rid] = ratings[rid].managerRating; });
    const ratingRank = rankDesc(ratingVals);

    // ---- Standings / season ----
    const std = standings(cur);

    // ---- Power rankings ----
    const PS = G("POWER_SCORES") || {};
    const PT = G("POWER_TRENDS") || {};
    const powerReady = Object.keys(PS).length > 0;
    const powerVals = {};
    ids.forEach(rid => { powerVals[rid] = Number(PS[rid] || 0); });
    const powerRank = rankDesc(powerVals);

    // ---- Dynasty values ----
    const dynReady = !!(S.dyn && S.dyn.values);
    const groups = ["QB", "RB", "WR", "TE", "IDP"];
    const total = {}, bypos = {}, wage = {};
    ids.forEach(rid => {
      const pl = T[rid].roster.players || [];
      total[rid] = pl.reduce((n, p) => n + pval(p), 0);
      const bp = {}; groups.forEach(g => { bp[g] = 0; });
      pl.forEach(p => { const g = pgroup(p); const k = ["DL", "LB", "DB"].indexOf(g) >= 0 ? "IDP" : g; if (bp[k] != null) bp[k] += pval(p); });
      bypos[rid] = bp;
      const a = pl.map(p => [Number(pInfo(p).age), pval(p)]).filter(x => x[0]);
      const den = a.reduce((n, x) => n + x[1], 0);
      wage[rid] = den ? a.reduce((n, x) => n + x[0] * x[1], 0) / den : 0;
    });
    const picks = (S.dyn && S.dyn.owned && S.dyn.owned.picks) || [];
    const years = [2027, 2028, 2029];
    const pickVal = {}, pickCnt = {};
    picks.forEach(p => {
      const k = p.ownerRosterId + "|" + p.year;
      pickVal[k] = (pickVal[k] || 0) + (Number(p.value) || 0);
      pickCnt[k] = (pickCnt[k] || 0) + 1;
    });
    const capTotal = {}, dynTotal = {};
    ids.forEach(rid => { capTotal[rid] = years.reduce((n, y) => n + (pickVal[rid + "|" + y] || 0), 0); dynTotal[rid] = total[rid] + capTotal[rid]; });
    const R = { total: rankDesc(total), young: rankAsc(wage), cap: rankDesc(capTotal), dyn: rankDesc(dynTotal) };
    years.forEach(y => { const m = {}; ids.forEach(rid => { m[rid] = pickVal[rid + "|" + y] || 0; }); R["cap" + y] = rankDesc(m); });
    groups.forEach(g => { const m = {}; ids.forEach(rid => { m[rid] = bypos[rid][g]; }); R["pos" + g] = rankDesc(m); });
    const avg = m => ids.reduce((n, rid) => n + m[rid], 0) / (ids.length || 1);

    // ---- Sleeper lineups ----
    const lineupVal = {};
    ids.forEach(rid => {
      const l = S.lineups[rid];
      lineupVal[rid] = l ? l.starters.reduce((n, p) => n + (p && String(p) !== "0" ? pval(p) : 0), 0) : 0;
    });
    const lineupRank = rankDesc(lineupVal);
    const lineupAvg = avg(lineupVal);
    const slots = cur.starterSlots || [];

    // ---- Head-to-head by owner, all games including postseason ----
    const h2h = {};
    const add = (a, b) => { h2h[a] = h2h[a] || {}; return h2h[a][b] = h2h[a][b] || { w: 0, l: 0, pf: 0, pa: 0 }; };
    seasons.forEach(s => {
      const own = {};
      Object.entries(s.rosters || {}).forEach(([rid, r]) => { own[rid] = r.ownerId; });
      (s.weeks || []).forEach(w => {
        const by = {};
        (w.entries || []).forEach(e => { if (e.matchup_id != null) (by[e.matchup_id] = by[e.matchup_id] || []).push(e); });
        Object.values(by).forEach(es => {
          if (es.length !== 2) return;
          const a = es[0], b = es[1], pa = ptsOf(a), pb = ptsOf(b);
          if (pa === pb) return;
          const oa = own[a.roster_id], ob = own[b.roster_id];
          if (!oa || !ob) return;
          const x = add(oa, ob), y = add(ob, oa);
          x.pf += pa; x.pa += pb; y.pf += pb; y.pa += pa;
          if (pa > pb) { x.w++; y.l++; } else { y.w++; x.l++; }
        });
      });
    });

    // ---- Trades ----
    const txAll = (S.tx && S.tx.all) || [];

    // ---- Money ----
    const TXS = G("TRANSACTION_STATS");
    const bonusResults = G("BONUS_RESULTS");
    const bonusGames = G("BONUS_GAMES") || [];
    const bettingReady = G("FAAB_FIREBASE_ENABLED") !== null && G("FAAB_FIREBASE_ENABLED") !== undefined;
    let bettingNet = {};
    try { if (typeof computeBettingNetAllTeams === "function") bettingNet = computeBettingNetAllTeams(); } catch (_) {}
    const bonusTotals = {};
    if (bonusResults) {
      Object.values(bonusResults).forEach(r => {
        if (!r) return;
        const w = Array.isArray(r.rosterIds) && r.rosterIds.length > 1 ? r.rosterIds : [r.rosterId];
        w.forEach(id => { bonusTotals[id] = (bonusTotals[id] || 0) + 25 / w.length; });
      });
    }
    const budget = Number((S.league && S.league.settings && S.league.settings.waiver_budget) || (cur.league && cur.league.settings && cur.league.settings.waiver_budget) || 0);

    ids.forEach(rid => {
      const t = T[rid];
      const owner = t.owner;
      // season
      const si = std.findIndex(x => x.rid === rid);
      const st = t.roster.settings || {};
      t.season2026 = {
        w: Number(st.wins || 0), l: Number(st.losses || 0), seed: si + 1,
        pf: Number(st.fpts || 0) + Number(st.fpts_decimal || 0) / 100,
        pa: Number(st.fpts_against || 0) + Number(st.fpts_against_decimal || 0) / 100
      };
      t.power = { ready: powerReady, score: powerVals[rid], rank: powerReady ? powerRank[rid] : null, trend: PT[rid] || "flat" };
      const rr = ratings[rid];
      t.managerRating = rr ? {
        ready: ratingReady, value: rr.managerRating, rank: ratingRank[rid],
        tied: ids.filter(j => ratingVals[j] === rr.managerRating).length > 1,
        bars: [
          { label: "2026 Win % (30%)", value: Math.round(rr.winPct * 100) },
          { label: "All-Play % (30%)", value: Math.round(rr.apPct * 100) },
          { label: "Scoring Rank (20%)", value: Math.round(rr.pfPct * 100) },
          { label: "Power Index (20%)", value: Math.round(rr.pwrPct * 100) }
        ]
      } : { ready: false, value: null, bars: [] };

      // history + trophies from brackets
      const hist = [];
      let titles = 0, rus = 0, apps = 0;
      const appYears = [], titleYears = [], ruYears = [];
      seasons.forEach(s => {
        const hit = seasonRosterForOwner(s, owner);
        if (!hit) return;
        const ridS = hit.rid;
        const stdy = standings(s);
        const pos = stdy.findIndex(x => x.rid === ridS) + 1;
        const row = stdy[pos - 1];
        const p = postseason(s, ridS);
        let finish = null;
        if (p.bracket === "Championship") {
          if (s.champRosterId === ridS) finish = "Champion";
          else if (s.runnerUpRosterId === ridS) finish = "Runner-up";
          else {
            const last = p.games[p.games.length - 1];
            if (last && last.p === 3) finish = last.res === "W" ? "3rd place" : "4th place";
            else if (last && last.p === 5) finish = last.res === "W" ? "5th place" : "6th place";
            else if (last && last.res == null) finish = "In progress";
          }
        } else if (p.bracket === "Toilet Bowl") finish = "Missed playoffs · Toilet Bowl";
        const made = inWinnersBracket(s, ridS);
        if (made) { apps++; appYears.push(s.season); }
        if (s.champRosterId === ridS) { titles++; titleYears.push(s.season); }
        if (s.runnerUpRosterId === ridS) { rus++; ruYears.push(s.season); }
        const games = p.games.map(g => {
          const or = s.rosters[g.opp];
          const curRid = or ? ridOfOwner[or.ownerId] : null;
          return Object.assign({}, g, { oppName: (curRid && nameOf(curRid)) || (or ? clean(or.teamName) : "") });
        });
        hist.push({ year: s.season, name: clean(hit.r.teamName), w: row.w, l: row.l, pf: row.pf, regRank: pos, bracket: p.bracket, finish, games, made });
      });
      t.history = hist;
      t.titles = titles; t.runnerUps = rus; t.playoffApps = apps;
      t.appYears = appYears; t.titleYears = titleYears; t.ruYears = ruYears;
      const ps = postseason(cur, rid);
      ps.games.forEach(g => {
        const or = cur.rosters[g.opp];
        const curRid = or ? ridOfOwner[or.ownerId] : null;
        g.oppName = (curRid && nameOf(curRid)) || (or ? clean(or.teamName) : "");
      });
      t.post2026 = ps;

      // roster
      const players = (t.roster.players || []).map(p => {
        const q = pInfo(p);
        return { pid: p, name: pname(p), pos: q.position || "", group: pgroup(p), nfl: q.team || "", age: q.age || null, value: pval(p) };
      }).sort((a, b) => b.value - a.value);
      t.players = players;
      t.rv = {
        ready: dynReady,
        total: total[rid], rank: R.total[rid], leagueAvgTotal: Math.round(avg(total)),
        bypos: bypos[rid], posRank: Object.fromEntries(groups.map(g => [g, R["pos" + g][rid]])),
        leagueAvgPos: Object.fromEntries(groups.map(g => { const m = {}; ids.forEach(j => { m[j] = bypos[j][g]; }); return [g, Math.round(avg(m))]; })),
        wage: Math.round(wage[rid] * 10) / 10, youngRank: R.young[rid],
        dynastyTotal: dynTotal[rid], dynastyRank: R.dyn[rid]
      };
      const l = S.lineups[rid] || { week: null, fallback: false, starters: [] };
      t.lineup = {
        week: l.week, fallback: l.fallback, value: lineupVal[rid], rank: lineupRank[rid], avg: Math.round(lineupAvg),
        filled: l.starters.filter(p => p && String(p) !== "0").length,
        players: l.starters.map((p, i) => {
          const empty = !p || String(p) === "0";
          return { slot: slots[i] || "", name: empty ? "Empty slot" : pname(p), value: empty ? 0 : pval(p) };
        })
      };

      // picks
      const mine = picks.filter(p => Number(p.ownerRosterId) === rid);
      t.picks = {
        ready: dynReady && !!(S.dyn && S.dyn.owned),
        years: Object.fromEntries(years.map(y => [y, {
          value: pickVal[rid + "|" + y] || 0, rank: R["cap" + y][rid], count: pickCnt[rid + "|" + y] || 0,
          picks: mine.filter(p => Number(p.year) === y).map(p => ({ round: p.round, orig: Number(p.originalRosterId), origName: nameOf(Number(p.originalRosterId)), slot: p.slot, value: p.value, basis: p.basis }))
            .sort((a, b) => a.round - b.round || a.orig - b.orig)
        }])),
        total: capTotal[rid], rank: R.cap[rid]
      };

      // draft grades (existing live grading logic)
      t.draftGrades = seasons.map(s => {
        const hit = seasonRosterForOwner(s, owner);
        let g = null;
        try {
          const all = G("DRAFT_GRADES_BY_YEAR");
          if (hit && all && all[String(s.season)]) g = all[String(s.season)].byTeam[hit.rid] || null;
        } catch (_) {}
        if (!g) return { year: s.season, letter: null };
        const gp = g.gradedPicks || [];
        const dv = gp.slice().sort((a, b) => b.grade.valueDelta - a.grade.valueDelta);
        const bv = dv[0] && dv[0].grade.valueDelta > 0.06 ? dv[0] : null;
        const pickName = x => x.pick.name || pname(x.pick.player_id);
        return { year: s.season, letter: g.letter, picks: g.totalPicks, bestValue: bv ? { name: pickName(bv), n: bv.pick.pick } : null };
      });

      // h2h
      t.h2h = ids.filter(j => j !== rid).map(j => {
        const rec = (h2h[owner] || {})[T[j].owner];
        return rec && (rec.w + rec.l) ? { rid: j, team: T[j].name, avatar: T[j].avatar, w: rec.w, l: rec.l, pf: Math.round(rec.pf * 10) / 10, pa: Math.round(rec.pa * 10) / 10 } : null;
      }).filter(Boolean);

      // trades
      const trades = [];
      seasons.forEach(s => {
        const hit = seasonRosterForOwner(s, owner);
        if (!hit) return;
        const me = hit.rid;
        const names = {};
        Object.entries(s.rosters || {}).forEach(([k, r]) => { const c = ridOfOwner[r.ownerId]; names[k] = (c && nameOf(c)) || clean(r.teamName); });
        txAll.forEach(tx => {
          if (Number(tx._season) !== Number(s.season) || tx.type !== "trade" || tx.status !== "complete") return;
          if (!(tx.roster_ids || []).map(Number).includes(me)) return;
          const partners = [];
          tx.roster_ids.forEach(o => {
            o = Number(o);
            if (o === me) return;
            const got = Object.entries(tx.adds || {}).filter(([, v]) => Number(v) === me).map(([k]) => pname(k));
            const pg = (tx.draft_picks || []).filter(p => Number(p.owner_id) === me && Number(p.previous_owner_id) === o).map(p => p.season + " R" + p.round + (Number(p.roster_id) !== o ? " (via " + names[p.roster_id] + ")" : ""));
            const gave = Object.entries(tx.drops || {}).filter(([, v]) => Number(v) === me).map(([k]) => pname(k));
            const pp = (tx.draft_picks || []).filter(p => Number(p.previous_owner_id) === me && Number(p.owner_id) === o).map(p => p.season + " R" + p.round + (Number(p.roster_id) !== me ? " (via " + names[p.roster_id] + ")" : ""));
            const fb = (tx.waiver_budget || []).filter(b => [Number(b.sender), Number(b.receiver)].includes(me)).map(b => ({ dir: Number(b.receiver) === me ? "in" : "out", amount: b.amount }));
            partners.push({ team: names[o] || "Team " + o, got: got.concat(pg), gave: gave.concat(pp), faab: fb });
          });
          const d = new Date(tx.status_updated);
          trades.push({ season: s.season, week: tx._week, ts: tx.status_updated, date: d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }), partners });
        });
      });
      trades.sort((a, b) => b.ts - a.ts);
      t.trades = trades;
      t.tradesReady = !!S.tx;

      // bonus + ledger
      const bw = [];
      if (bonusResults) {
        bonusGames.forEach(g => {
          const r = bonusResults[g.week];
          if (!r) return;
          const w = Array.isArray(r.rosterIds) && r.rosterIds.length > 1 ? r.rosterIds : [r.rosterId];
          if (w.map(Number).includes(rid)) bw.push({ week: g.week, name: g.name, detail: r.detail || "", split: w.length > 1 });
        });
      }
      t.bonus = { ready: !!bonusResults, wins: bw, total: bonusTotals[rid] || 0 };
      let faab = null;
      try { if (typeof getAvailableFaab === "function" && G("FAAB_REAL_REMAINING")) faab = getAvailableFaab(owner); } catch (_) {}
      t.faab = { available: faab, budget };
      const txReady = TXS !== null && TXS !== undefined;
      let tax = null;
      if (txReady && TXS !== "error") {
        const s = TXS[rid] || { trades: 0, waivers: 0 };
        try { tax = transactionTaxTotal(s); } catch (_) { tax = null; }
      }
      t.ledger = { ready: txReady, tax, bettingReady, betting: bettingNet[owner] || 0 };
    });
    const rosterAge = window.NutRosterAge ? window.NutRosterAge.compute({ teams: T, ids }, S.players, S.lineups) : null;
    return { rosterAge, teams: T, ids, seasons: seasons.map(s => s.season), market: S.dyn && S.dyn.market };
  }

  // ------------------------------------------------------------------
  // Rendering (markup mirrors the approved mockup)
  // ------------------------------------------------------------------
  function postseasonLabel(t) {
    const p = t.post2026;
    if (!p.bracket) return { big: "—", sub: "Postseason not set yet" };
    if (p.bracket === "Toilet Bowl") return { big: "Toilet Bowl", sub: "Missed the championship bracket" };
    const last = p.games[p.games.length - 1];
    if (!last) return { big: "Playoffs", sub: "" };
    if (last.res === null) {
      const opp = last.oppName;
      if (last.p === 1) return { big: "In the final", sub: "Week " + last.week + " championship vs " + opp };
      return { big: "Still alive", sub: "Week " + last.week + " vs " + opp };
    }
    const h = t.history.find(x => x.year === 2026);
    const won = h && (h.finish === "Champion" || h.finish === "3rd place" || h.finish === "5th place");
    return { big: h ? h.finish : "Playoffs", sub: h && h.finish === "Champion" ? "Championship bracket · league champion" : (won ? "Championship bracket" : "Championship bracket · eliminated") };
  }
  function finishShort(h) {
    if (!h.finish) return "—";
    if (h.finish.indexOf("Missed") === 0) return "Toilet Bowl";
    if (h.finish === "In progress") return "In the final";
    return h.finish;
  }
  const av = src => src ? esc(src) : "championship-trophy.webp";

  function trophyTile(t) {
    return '<div class="kpi nf-trophy-compact"><span class="kl">Trophy case</span><b class="kv">' + t.titles + ' <small>title' + (t.titles === 1 ? '' : 's') + '</small></b><span class="ks">' + t.runnerUps + ' runner-up' + (t.runnerUps === 1 ? '' : 's') + ' · ' + t.playoffApps + ' playoff berth' + (t.playoffApps === 1 ? '' : 's') + '</span></div>';
  }
  function trophySection(t) {
    const b = window.NutFranchiseBridge;
    let art = "owner-trophy-case.webp";
    try { if (b && b.getTrophyBg) art = b.getTrophyBg(t.owner); } catch (_) {}
    const items = [["Championships", t.titles, t.titleYears], ["Runner-ups", t.runnerUps, t.ruYears], ["Playoff berths", t.playoffApps, t.appYears]];
    return '<section class="panel trophycase nf-trophy-big" id="trophy"><div class="sectionhead"><div><div class="eyebrow">Franchise honors</div><h2>Owner trophy case</h2><p>' + esc(t.name) + ' · ' + esc(t.manager) + '</p></div></div>' +
      '<div class="trophybody"><div class="trophyart"><img src="' + esc(art) + '" alt="' + esc(t.name) + ' trophy case artwork" loading="lazy"></div>' +
      '<dl class="trophycounts">' + items.map(x => '<div><dt>' + x[0] + '</dt><dd><b>' + x[1] + '</b><span>' + (x[2].length ? x[2].join(", ") : "None yet") + '</span></dd></div>').join('') + '</dl></div></section>';
  }

  // ------------------------------------------------------------------
  // Roster Age board and franchise tile
  // ------------------------------------------------------------------
  let raMode = "full";
  let raSort = { key: "rank", dir: "asc" };
  let raHtml = "";
  let raTimer = null;
  let raTimedOut = false;
  let raRetrying = false;
  let raRetryFailed = false;
  let raAttempt = 0;
  let raHighlight = null;
  let raScrollPending = false;
  const RA_TIMEOUT_MS = 20000;

  function raClearTimer() {
    if (raTimer) clearTimeout(raTimer);
    raTimer = null;
  }
  function raStartTimer() {
    if (raTimer) return;
    raTimer = setTimeout(() => {
      raTimer = null;
      raTimedOut = true;
      raRetrying = false;
      raAttempt++;
      if (raBoardActive()) render(false);
    }, RA_TIMEOUT_MS);
  }
  function raStatus(error) {
    if (error) {
      return '<div class="ra-panel ra-empty" role="alert"><p>' +
        (raTimedOut ? 'Roster ages are taking too long to load from Sleeper.' : 'Roster ages could not be loaded from Sleeper.') +
        ' Check your connection and try again.</p><button type="button" class="ra-retry" data-ra-retry>Try again</button></div>';
    }
    return '<div class="ra-panel ra-empty" role="status" aria-live="polite">Loading roster ages from Sleeper…</div>';
  }
  async function raFetchPlayers() {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    let timer;
    try {
      const request = fetch(API + "/players/nfl", controller ? { signal: controller.signal } : {})
        .then(r => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
        .then(p => {
          if (!p || typeof p !== "object" || Array.isArray(p) || !Object.keys(p).length) throw new Error("No player data");
          return p;
        });
      return await Promise.race([request, new Promise((_, reject) => {
        timer = setTimeout(() => { if (controller) controller.abort(); reject(new Error("Request timed out")); }, RA_TIMEOUT_MS);
      })]);
    } finally { clearTimeout(timer); }
  }
  async function retryRosterAge() {
    if (raRetrying) return;
    // A reload also recovers missing scripts and a failed or stalled league archive.
    if (!window.NutRosterAge || !S.core || !Array.isArray(S.core.seasons) || !S.core.seasons.length ) {
      window.location.reload();
      return;
    }
    const attempt = ++raAttempt;
    raClearTimer();
    raTimedOut = false;
    raRetryFailed = false;
    raRetrying = true;
    raStartTimer();
    render(false);
    try {
      const players = await raFetchPlayers();
      if (attempt !== raAttempt) return;
      S.players = players;
      S.core.players = players;
      raClearTimer();
      raRetrying = false;
      raTimedOut = false;
      render(true);
      if (!Object.keys(S.lineups || {}).length) {
        loadLineups().then(() => render(false)).catch(() => {});
      }
    } catch (e) {
      if (attempt !== raAttempt) return;
      raClearTimer();
      raRetrying = false;
      raRetryFailed = true;
      render(false);
    }
  }
  function raRevealHighlight() {
    if (!raScrollPending || !raHighlight || !raBoardActive()) return;
    const row = document.querySelector('#raRoot tr[data-roster="' + raHighlight + '"].ra-highlighted');
    if (!row) return;
    requestAnimationFrame(() => {
      if (!raScrollPending || !raBoardActive()) return;
      const current = document.querySelector('#raRoot tr[data-roster="' + raHighlight + '"].ra-highlighted');
      if (!current) return;
      raScrollPending = false;
      current.focus({ preventScroll: true });
      current.scrollIntoView({ block: "center" });
    });
  }

  const raWord = n => { const v = n % 100, s = ["th", "st", "nd", "rd"]; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
  function raRankText(A, t, key) {
    const rank = t && t.ranks[key];
    if (rank == null) return "Age unavailable";
    const L = A.league[key];
    const prefix = t.ties[key] ? "Tied " : "";
    if (L.rankedTeams > 1 && L.min !== L.max) {
      if (rank === 1) return prefix + "youngest of " + A.rows.length;
      if (t[key].avg === L.max) return prefix + "oldest of " + A.rows.length;
    }
    return prefix + raWord(rank) + " youngest";
  }
  function raCap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
  function raDiff(n) {
    if (n == null || !isFinite(n)) return "—";
    const v = Math.abs(n).toFixed(1);
    return v === "0.0" ? "0.0" : (n < 0 ? "−" : "+") + v;
  }
  function raBoardActive() {
    const p = document.querySelector('#ds-page-franchise .ds-subpanel[data-sub="franchise-age"]');
    return !!(p && p.style.display !== "none");
  }
  function openRosterAge(rid) {
    if (typeof window.dsNavigate !== "function") return;
    if (rid) {
      raMode = "full";
      raSort = { key: "rank", dir: "asc" };
      raHighlight = Number(rid);
      raScrollPending = true;
    }
    window.dsNavigate("roster-age");
    clearAgeTeamQuery();
    render(false);
    raRevealHighlight();
  }
  function clearAgeTeamQuery() {
    try {
      const u = new URL(location.href);
      if (u.searchParams.has("team")) {
        u.searchParams.delete("team");
        history.replaceState(history.state, "", u.pathname + u.search + u.hash);
      }
    } catch (_) {}
  }

  function rosterAgeTile(M, t) {
    const A = M.rosterAge, x = A && A.teams[t.rid];
    const ok = A && A.ready && x && x.full.avg != null;
    return '<a class="kpi agekpi" id="franchiseAgeTile" href="#roster-age"' +
      (ok ? ' aria-label="Avg Age (full roster) ' + fmt1(x.full.avg) + ' · ' + esc(raRankText(A, x, "full")) + '. View roster age rankings"' : '') + '>' +
      '<span class="kl">Avg Age (full roster)</span>' +
      (ok ? '<b class="kv">' + fmt1(x.full.avg) + ' <small>years</small></b><span class="ks">' + esc(raCap(raRankText(A, x, "full"))) + '</span>' :
        '<b class="kv">—</b><span class="ks">' + (S.loaded ? 'Unavailable' : 'Loading…') + '</span>') +
      '</a>';
  }

  function renderRosterAge(M) {
    const root = document.getElementById("raRoot");
    if (!root || !raBoardActive()) return;
    try {
      renderRosterAgeContent(M, root);
    } catch (e) {
      console.error("Roster Age", e);
      raClearTimer();
      root.innerHTML = '<div class="ra-panel ra-empty" role="alert"><p>Roster ages could not be displayed. Try again to reload the rankings.</p><button type="button" class="ra-retry" data-ra-retry data-ra-reload>Try again</button></div>';
      raHtml = "";
      raBind(root);
    }
  }

  // Both views read the same Trade Value-weighted age and rank from the franchise model.
  function weightedAge(M, rid) {
    const r = M.teams[rid] && M.teams[rid].rv;
    return r && r.ready ? r : null;
  }

  function renderRosterAgeContent(M, root) {
    let html;
    const A = M && M.rosterAge;
    if (!A || !A.ready) {
      const failed = raTimedOut || raRetryFailed || !window.NutRosterAge || (!raRetrying && (S.loaded || S.baseLoaded));
      if (failed) raClearTimer(); else raStartTimer();
      html = raStatus(failed);
    } else {
      raClearTimer();
      const key = raMode, L = A.league[key];
      const modeName = key === "full" ? "Full roster" : "Starters";
      const secondary = key === "full" ? "starters" : "full";
      const secondaryName = key === "full" ? "Starters" : "Full roster";
      const sorted = A.rows.slice().sort((a, b) => {
        let cmp = 0;
        if (raSort.key === "name") cmp = a.name.localeCompare(b.name);
        else {
          const value = t => {
            if (raSort.key === "weighted") {
              const w = weightedAge(M, t.rid);
              return w ? w.youngRank : null;
            }
            return raSort.key === "rank" ? t.ranks[key] : t[raSort.key].avg;
          };
          const av = value(a), bv = value(b);
          if (av == null && bv != null) return 1;
          if (bv == null && av != null) return -1;
          if (av != null && bv != null) cmp = av - bv;
        }
        if (cmp) return raSort.dir === "desc" ? -cmp : cmp;
        return (a.ranks[key] || 99) - (b.ranks[key] || 99) || a.name.localeCompare(b.name);
      });
      const scale = Math.max(1, ...A.rows.map(t => t[key].avg == null || L.avg == null ? 0 : Math.abs(t[key].avg - L.avg)));
      const extremes = A.rows.filter(t => t[key].avg != null).sort((a, b) => a[key].avg - b[key].avg);
      const youngest = extremes[0], oldest = extremes[extremes.length - 1];
      const isYoung = t => extremes.length > 1 && L.min !== L.max && t[key].avg === L.min;
      const isOld = t => extremes.length > 1 && L.min !== L.max && t[key].avg === L.max;
      const dateText = A.date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
      const weeks = Array.from(new Set(A.rows.map(t => t.week).filter(w => w != null))).sort((a, b) => a - b);

      if (!A.rows.length) {
        raHtml = '<div class="ra-panel ra-empty" role="alert"><p>No rosters were returned by Sleeper.</p><button type="button" class="ra-retry" data-ra-retry data-ra-reload>Try again</button></div>';
        root.innerHTML = raHtml;
        const retry = root.querySelector("[data-ra-reload]");
        retry.addEventListener("click", () => window.location.reload());
        return;
      }
      const sortHead = (sortKey, label, cls) => {
        const active = raSort.key === sortKey;
        const aria = active ? (raSort.dir === "asc" ? "ascending" : "descending") : "none";
        return '<th scope="col" role="columnheader" class="' + cls + '" aria-sort="' + aria + '"><button type="button" class="ra-sort" data-ra-sort="' + sortKey + '">' + label + '<span aria-hidden="true">' + (active ? (raSort.dir === "asc" ? " ↑" : " ↓") : "") + '</span></button></th>';
      };
      const person = p => p ? '<span class="ra-person"><b>' + esc(p.name) + '</b><small>' + esc(p.position) + (p.position ? ' · ' : '') + fmt1(p.age) + '</small></span>' : '<span class="ra-person">—</span>';
      const shortPerson = (label, p) => '<span><small>' + label + '</small> ' + (p ? esc(p.name) + ' <b>' + fmt1(p.age) + '</b>' : '—') + '</span>';

      const rows = sorted.map(t => {
        const v = t[key].avg;
        const w = weightedAge(M, t.rid);
        const wTied = w && M.ids.filter(id => M.teams[id].rv.youngRank === w.youngRank).length > 1;
        const d = v != null && L.avg != null ? v - L.avg : null;
        const width = d == null ? 0 : Math.abs(d) / scale * 50;
        const rankBadge = isYoung(t) ? '<span class="ra-badge ra-young">Youngest</span>' : isOld(t) ? '<span class="ra-badge ra-old">Oldest</span>' : '';
        const badge = (Number(raHighlight) === Number(t.rid) ? '<span class="ra-badge ra-selected">Selected franchise</span>' : '') + rankBadge;
        const desc = d == null ? "No age comparison available" : Math.abs(d).toFixed(1) === "0.0" ? "Same as league average" : Math.abs(d).toFixed(1) + " years " + (d < 0 ? "younger" : "older") + " than league average";
        const highlighted = Number(raHighlight) === Number(t.rid);
        return '<tr role="row" data-roster="' + t.rid + '"' + (highlighted ? ' class="ra-highlighted" aria-current="true" tabindex="-1"' : '') + '>' +
          '<td role="cell" class="ra-rank">' + (t.ranks[key] == null ? "—" : (t.ties[key] ? "=" : "") + t.ranks[key]) + '</td>' +
          '<th role="rowheader" scope="row" class="ra-team"><a href="' + esc(teamUrl(t.rid)) + '" data-ra-team="' + t.rid + '"><img src="' + av(t.avatar) + '" alt="" loading="lazy"><span class="ra-teamcopy"><span class="ra-name">' + esc(t.name) + '</span><span class="ra-meta">' + badge + '<span>' + t[key].count + ' players' + (t[key].missing ? ' · ' + t[key].missing + ' excluded' : '') + '</span></span></span></a></th>' +
          '<td role="cell" class="ra-main"><b>' + fmt1(v) + '</b><small class="ra-mobilelabel">' + modeName + ' avg</small></td>' +
          '<td role="cell" class="ra-weighted"><small class="ra-mobilelabel">Value-weighted</small><span class="ra-wvalue"><b>' + (w ? fmt1(w.wage) : "—") + '</b><small class="ra-wrank">' +
            (w ? (wTied ? "=#" : "#") + w.youngRank : (S.loaded ? "Unavailable" : "Loading…")) +
            '</small></span></td>' +
          '<td role="cell" class="ra-diff"><div class="ra-diffinner" role="img" aria-label="' + esc(desc) + '" title="' + esc(desc) + '"><span class="ra-track"><i class="' + (d != null && d < 0 ? 'ra-younger' : 'ra-older') + '" style="' + (d != null && d < 0 ? 'right:50%;' : 'left:50%;') + 'width:' + width.toFixed(2) + '%"></i></span><span class="ra-delta">' + raDiff(d) + '</span></div></td>' +
          '<td role="cell" class="ra-secondary"><small class="ra-mobilelabel">' + secondaryName + '</small><b>' + fmt1(t[secondary].avg) + '</b></td>' +
          '<td role="cell" class="ra-offense"><small class="ra-mobilelabel">Offense</small><b>' + fmt1(t.offense.avg) + '</b></td>' +
          '<td role="cell" class="ra-idp"><small class="ra-mobilelabel">IDP</small><b>' + fmt1(t.idp.avg) + '</b></td>' +
          '<td role="cell" class="ra-youngest"><span class="ra-desktop">' + person(t.full.youngest) + '</span><span class="ra-mobile">' + shortPerson("Youngest", t.full.youngest) + '</span></td>' +
          '<td role="cell" class="ra-oldest"><span class="ra-desktop">' + person(t.full.oldest) + '</span><span class="ra-mobile">' + shortPerson("Oldest", t.full.oldest) + '</span></td>' +
        '</tr>';
      }).join("");

      const options = [
        ["rank:asc", "Youngest → oldest"],
        ["rank:desc", "Oldest → youngest"],
        ["weighted:asc", "Value-weighted: youngest first"],
        ["weighted:desc", "Value-weighted: oldest first"],
        [secondary + ":asc", secondaryName + ": youngest first"],
        [secondary + ":desc", secondaryName + ": oldest first"],
        ["offense:asc", "Offense: youngest first"],
        ["offense:desc", "Offense: oldest first"],
        ["idp:asc", "IDP: youngest first"],
        ["idp:desc", "IDP: oldest first"],
        ["name:asc", "Team name: A → Z"],
        ["name:desc", "Team name: Z → A"]
      ];
      const selected = raSort.key + ":" + raSort.dir;
      const fallback = A.rows.filter(t => t.fallback);
      html =
        '<section class="ra-panel ra-intro"><div class="ra-introtop"><div><div class="ra-eyebrow">Dynasty outlook · 2026</div><h2 id="raHeading" tabindex="-1">Roster Age</h2><p>Every roster ranked from youngest to oldest. Select a franchise to see its profile.</p></div>' +
        '<div class="ra-toggle" role="group" aria-label="Roster used for age rankings"><button type="button" data-ra-mode="full" aria-pressed="' + (key === "full") + '">Full roster</button><button type="button" data-ra-mode="starters" aria-pressed="' + (key === "starters") + '">Starters</button></div></div>' +
        '<div class="ra-summary">' +
          '<div class="ra-stat"><span class="ra-label">League average<span class="ra-summary-wide"> · ' + modeName + '</span></span><b>' + fmt1(L.avg) + ' <small>years</small></b><span class="ra-sub">' + L.count.toLocaleString("en-US") + ' players<span class="ra-summary-wide"> with a known age</span></span></div>' +
          '<div class="ra-stat"><span class="ra-label ra-c-young">Youngest team</span><b>' + fmt1(youngest ? youngest[key].avg : null) + ' <small>years</small></b><span class="ra-sub">' + (youngest ? esc(youngest.name) + (youngest.ties[key] ? ' (tied)' : '') : '—') + '</span></div>' +
          '<div class="ra-stat"><span class="ra-label ra-c-old">Oldest team</span><b>' + fmt1(oldest ? oldest[key].avg : null) + ' <small>years</small></b><span class="ra-sub">' + (oldest ? esc(oldest.name) + (oldest.ties[key] ? ' (tied)' : '') : '—') + '</span></div>' +
        '</div></section>' +
        '<section class="ra-panel ra-board" aria-label="' + modeName + ' age rankings">' +
        '<p class="ra-explain"><span><b>Avg. age:</b> straight average; ' + (key === "full" ? 'every rostered player counts equally.' : 'every starter counts equally.') + '</span> <span><b>Value-weighted:</b> weighted by Trade Value, so stars count more.' + (key === "starters" ? ' Always uses the full roster.' : '') + '</span></p>' +
        '<div class="ra-toolbar"><div class="ra-legend"><span><i class="ra-sw-young"></i>Younger<span class="ra-desktop-inline"> than league avg.</span></span><span><i class="ra-sw-old"></i>Older<span class="ra-desktop-inline"> than league avg.</span></span><span class="ra-centerkey"><i></i>Center: ' + fmt1(L.avg) + '</span></div>' +
        '<label class="ra-sortlabel"><span>Sort</span><select id="raSort">' + options.map(o => '<option value="' + o[0] + '"' + (o[0] === selected ? ' selected' : '') + '>' + esc(o[1]) + '</option>').join('') + '</select></label></div>' +
        '<table class="ra-table" role="table"><caption class="ra-sr">Average player age by franchise, ' + modeName + '</caption><colgroup><col class="c-rank"><col class="c-team"><col class="c-main"><col class="c-weighted"><col class="c-diff"><col class="c-secondary"><col class="c-off"><col class="c-idp"><col class="c-extremes"><col class="c-extremes"></colgroup>' +
        '<thead role="rowgroup"><tr role="row">' + sortHead("rank", '<span aria-hidden="true">#</span><span class="ra-sr">Rank</span>', "ra-rank") + sortHead("name", "Franchise", "ra-team") + sortHead(key === "full" ? "full" : "starters", "Avg. age", "ra-main") + sortHead("weighted", "Value-weighted", "ra-weighted") +
        '<th scope="col" role="columnheader" class="ra-diff">vs. league avg.</th>' + sortHead(secondary, secondaryName, "ra-secondary") + sortHead("offense", "Offense", "ra-offense") + sortHead("idp", "IDP", "ra-idp") +
        '<th scope="col" role="columnheader" class="ra-youngest">Youngest player</th><th scope="col" role="columnheader" class="ra-oldest">Oldest player</th></tr></thead>' +
        '<tbody role="rowgroup">' + rows + '</tbody></table>' +
        '<details class="ra-method" id="raMethod"><summary>How roster age is calculated</summary><div>' +
        '<p><b>Full roster</b> counts every rostered player equally, including bench, taxi squad and IR players. These remain part of a dynasty roster. <b>Starters</b> uses the same Sleeper lineup shown on each Franchise page' + (weeks.length ? ' (Week ' + weeks.join(", ") + ')' : '') + '. Empty lineup slots are ignored.</p>' +
        '<p>Age is calculated in years from Sleeper’s birth date as of ' + esc(dateText) + '. If there is no valid birth date, Sleeper’s age field is used. Players with neither, such as team defenses, are excluded rather than counted as zero. ' +
        (L.missing ? L.missing + ' player' + (L.missing === 1 ? ' is' : 's are') + ' currently excluded from this view. ' : 'No players are currently excluded from this view. ') + '</p>' +
        '<p>The league average is the average age of all counted players across the league in the selected view. Rankings use exact ages, so teams that display the same rounded age can have different ranks. Only exact ties share a rank.</p>' +
        '<p>Offense (QB, RB, WR, TE), IDP, and youngest and oldest players always refer to the full roster. These are unweighted averages.</p>' +
        '<p><b>Value-weighted</b> age uses the full roster in both views and is the same number shown in each Franchise profile’s Age profile box. Players with higher Trade Values have more influence. It uses Sleeper’s age field for each player. In every column, #1 is the youngest team.</p>' +
        (fallback.length ? '<p>' + fallback.length + ' team' + (fallback.length === 1 ? ' uses its' : 's use their') + ' most recent available lineup because no starters are set for the current week.</p>' : '') +
        '</div></details></section>';
    }

    raBind(root);
    if (html === raHtml && root.innerHTML) { raRevealHighlight(); return; }
    const active = document.activeElement && root.contains(document.activeElement) ? document.activeElement : null;
    let selector = null;
    if (active) {
      if (active.id) selector = "#" + active.id;
      else if (active.dataset.raMode) selector = '[data-ra-mode="' + active.dataset.raMode + '"]';
      else if (active.dataset.raSort) selector = '[data-ra-sort="' + active.dataset.raSort + '"]';
      else if (active.dataset.raTeam) selector = '[data-ra-team="' + active.dataset.raTeam + '"]';
    }
    const detailsOpen = !!(root.querySelector("#raMethod") && root.querySelector("#raMethod").open);
    raHtml = html;
    root.innerHTML = html;
    const details = root.querySelector("#raMethod");
    if (details) details.open = detailsOpen;
    if (selector) { const el = root.querySelector(selector); if (el) el.focus({ preventScroll: true }); }
    raRevealHighlight();
  }
  function raBind(root) {
    if (!root.dataset.bound) {
      root.dataset.bound = "1";
      root.addEventListener("click", e => {
        const retry = e.target.closest("[data-ra-retry]");
        if (retry) {
          if (retry.hasAttribute("data-ra-reload")) window.location.reload();
          else retryRosterAge();
          return;
        }
        const mode = e.target.closest("[data-ra-mode]");
        const sort = e.target.closest("[data-ra-sort]");
        const team = e.target.closest("[data-ra-team]");
        if (team) {
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          navigateTeam(Number(team.dataset.raTeam), true);
          return;
        }
        if (mode) {
          raMode = mode.dataset.raMode;
          raSort = { key: "rank", dir: "asc" };
        } else if (sort) {
          const k = sort.dataset.raSort;
          const current = (k === raMode && raSort.key === "rank") || (k === "rank" && raSort.key === raMode);
          const normalized = k === raMode ? "rank" : k;
          if (raSort.key === k || current) raSort.dir = raSort.dir === "asc" ? "desc" : "asc";
          else raSort = { key: normalized, dir: "asc" };
        } else return;
        render(false);
      });
      root.addEventListener("change", e => {
        if (e.target.id !== "raSort") return;
        const parts = e.target.value.split(":");
        raSort = { key: parts[0], dir: parts[1] };
        render(false);
      });
    }
  }

  function hero(M, t) {
    const s = t.season2026, tr = TREND[t.power.trend] || TREND.flat, ps = postseasonLabel(t);
    const teams = M.ids.map(i => M.teams[i]).sort((a, b) => a.name.localeCompare(b.name));
    const opts = teams.map(x => '<option value="' + x.rid + '"' + (x.rid === t.rid ? ' selected' : '') + '>' + esc(x.name) + ' (' + esc(x.manager) + ')</option>').join('');
    const former = [];
    t.history.filter(h => h.name && h.name !== t.name).forEach(h => { const x = h.year + ' ' + h.name; if (!former.includes(x)) former.push(x); });
    const mr = t.managerRating;
    return '<nav class="backnav" aria-label="Franchise navigation"><a class="backlink" data-nav="0" id="backToAll" href="' + teamUrl(0) + '">← All 12 franchises</a></nav><section class="hero" id="overview"><div class="herotop">' +
      '<div class="ident"><img class="avatar" src="' + av(t.avatar) + '" alt="' + esc(t.name) + ' avatar"><div class="identcopy">' +
        '<div class="eyebrow">Franchise profile</div><h2>' + esc(t.name) + '</h2>' +
        '<div class="mgr">Manager <b>' + esc(t.manager) + '</b></div>' +
        (former.length ? '<div class="former">Formerly ' + former.map(esc).join(' · ') + '</div>' : '') +
      '</div></div>' +
      '<div class="switch"><label for="teamSelect">Viewing franchise</label><select id="teamSelect">' + opts + '</select><span class="switchnote">Pick any of the 12 franchises. No sign-in needed.</span></div>' +
    '</div>' +
    '<div class="kpis agekpis">' +
      '<div class="kpi"><span class="kl">2026 record</span><b class="kv">' + s.w + '–' + s.l + '</b><span class="ks">' + ord(s.seed) + ' in regular season</span></div>' +
      '<div class="kpi"><span class="kl">Points for</span><b class="kv">' + fmt1(s.pf) + '</b><span class="ks">Against ' + fmt1(s.pa) + '</span></div>' +
      '<div class="kpi"><span class="kl">Power rank</span>' + (t.power.ready ? '<b class="kv">' + ord(t.power.rank) + ' <small>of 12</small></b><span class="ks">Score ' + fmt1(t.power.score) + ' · <span class="trend ' + esc(t.power.trend) + '">' + tr[0] + ' ' + tr[1] + '</span></span>' : '<b class="kv">—</b><span class="ks">Loading…</span>') + '</div>' +
      '<div class="kpi ratingkpi"><span class="kl">Manager Rating</span>' + (mr.value != null ? '<b class="kv">' + mr.value + ' <small>/ 100</small></b><span class="ks">' + (mr.tied ? 'Tied ' : '') + ord(mr.rank) + ' of 12 · 2026</span>' : '<b class="kv">—</b><span class="ks">Loading…</span>') + '</div>' +
      '<div class="kpi"><span class="kl">2026 postseason</span><b class="kv">' + esc(ps.big) + '</b><span class="ks">' + esc(ps.sub) + '</span></div>' +
      rosterAgeTile(M, t) + (TROPHY_VARIANT === "big" ? '' : trophyTile(t)) +
    '</div>' +
    (mr.value != null ? '<details class="ratingdetail"><summary>How the Manager Rating is calculated</summary><div class="ratingbars">' + mr.bars.map(b => '<div class="ratingbar"><div><span>' + esc(b.label) + '</span><b>' + b.value + '</b></div><div class="ratingtrack"><i style="width:' + b.value + '%"></i></div></div>').join('') + '</div><p class="fineprint">League-calculated metric: weighted blend of 2026 Win%, All-Play%, Points-For Percentile, and Power Rank Percentile from live Sleeper data.</p></details>' : '') +
    '<nav class="quick" aria-label="Franchise shortcuts"><span>Jump to this franchise’s</span>' +
      '<a href="#faab" data-goto="faab">Sportsbook bets →</a><a href="#draft" data-goto="draft">Draft recap →</a><a href="#transactions" data-goto="transactions">Trades →</a><a href="#history" data-scroll="history">Season history ↓</a></nav>' +
    '</section>';
  }

  function lineupNote(l) {
    if (!l.week) return "No starting lineup is available from Sleeper.";
    return l.fallback ? "No starters are set for the current week. Showing the last lineup from Week " + l.week + "." : "Starters currently set in Sleeper for Week " + l.week + ".";
  }
  function lineupBlock(t) {
    const l = t.lineup;
    if (!l.week) return '<p class="fineprint">' + (S.loaded ? "No starting lineup is available from Sleeper." : "Loading the Sleeper lineup…") + '</p>';
    const diff = l.value - l.avg;
    const slot = { SUPER_FLEX: "SUPERFLEX", IDP_FLEX: "IDP FLEX" };
    return '<div class="lineuphead"><div><span class="kl">Current Sleeper lineup · Week ' + l.week + (l.fallback ? ' (fallback)' : '') + '</span><b class="lineupval">' + fmt(l.value) + ' <small>' + ord(l.rank) + ' of 12</small></b></div>' +
      '<p>' + l.filled + ' starters · League average ' + fmt(l.avg) + ' · <b class="' + (diff >= 0 ? 'pos' : 'neg') + '">' + (diff >= 0 ? '+' : '−') + fmt(Math.abs(diff)) + '</b><br>' + esc(lineupNote(l)) + '</p></div>' +
      '<details class="lineuplist"><summary>View Week ' + l.week + ' starters</summary><ol>' + l.players.map(p => '<li><span class="lslot">' + esc(slot[p.slot] || p.slot) + '</span><span class="lname">' + esc(p.name) + '</span><b>' + fmt(p.value) + '</b></li>').join('') + '</ol></details>';
  }

  function roster(M, t) {
    const r = t.rv, groups = ["QB", "RB", "WR", "TE", "IDP"];
    if (!r.ready) return '<section class="panel" id="roster"><div class="sectionhead"><div><div class="eyebrow">Dynasty outlook</div><h2>Roster value</h2><p>' + (S.loaded ? 'Trade Values are unavailable right now.' : 'Loading Trade Values…') + '</p></div></div></section>';
    const maxBy = {};
    groups.forEach(g => { maxBy[g] = Math.max.apply(null, M.ids.map(i => M.teams[i].rv.bypos[g])) || 1; });
    const bars = groups.map(g => {
      const v = r.bypos[g], avg = r.leagueAvgPos[g], rk = r.posRank[g];
      return '<li class="posrow"><span class="poslbl">' + g + '</span><div class="track" role="img" aria-label="' + g + ' value ' + fmt(v) + ', league average ' + fmt(avg) + ', ' + rk + ' of 12">' +
        '<div class="fill' + (v - avg < 0 ? ' below' : '') + '" style="width:' + (v / maxBy[g] * 100).toFixed(1) + '%"></div>' +
        '<div class="avgmark" style="left:' + (avg / maxBy[g] * 100).toFixed(1) + '%"></div></div>' +
        '<span class="posval">' + fmt(v) + '</span><span class="posrank">' + ord(rk) + '</span></li>';
    }).join('');
    const top = t.players.slice(0, 6);
    const maxTop = (top[0] && top[0].value) || 1;
    const tops = top.map((p, i) => '<li><span class="rk">' + (i + 1) + '</span><div class="pname"><b>' + esc(p.name) + '</b><small>' + esc(p.pos || '') + (p.nfl ? ' · ' + esc(p.nfl) : '') + (p.age ? ' · age ' + p.age : '') + '</small><div class="minibar"><i style="width:' + (p.value / maxTop * 100).toFixed(1) + '%"></i></div></div><span class="pval">' + fmt(p.value) + '</span></li>').join('');
    const youngWord = r.youngRank <= 4 ? 'one of the younger rosters' : (r.youngRank >= 9 ? 'one of the older rosters' : 'near the middle of the league');
    const l = t.lineup;
    return '<section class="panel" id="roster"><div class="sectionhead"><div><div class="eyebrow">Dynasty outlook</div><h2>Roster value</h2><p>Trade Value of every rostered player, from the site’s dynasty model.</p></div></div>' +
      '<div class="rostergrid">' +
      '<div class="valuehero"><span class="kl">Total roster value</span><div class="bignum">' + fmt(r.total) + '</div><div class="rankpill">' + ord(r.rank) + ' of 12</div>' +
        '<div class="vsavg">League average ' + fmt(r.leagueAvgTotal) + ' · <b class="' + (r.total >= r.leagueAvgTotal ? 'pos' : 'neg') + '">' + (r.total >= r.leagueAvgTotal ? '+' : '−') + fmt(Math.abs(r.total - r.leagueAvgTotal)) + '</b></div>' +
        '<dl class="ministats"><div><dt>With draft picks</dt><dd>' + fmt(r.dynastyTotal) + ' <small>' + ord(r.dynastyRank) + '</small></dd></div>' +
        '<div><dt>Sleeper lineup' + (l.week ? '<small class="dtsub">Week ' + l.week + '</small>' : '') + '</dt><dd>' + (l.week ? fmt(l.value) + ' <small>' + ord(l.rank) + '</small>' : '—') + '</dd></div></dl>' +
        '<p class="fineprint">' + esc(lineupNote(l)) + '</p></div>' +
      '<div class="posblock"><h3>Value by position</h3><ul class="poslist">' + bars + '</ul><div class="legend"><span><i class="lg-fill"></i>This franchise</span><span><i class="lg-avg"></i>League average</span></div></div>' +
      '<div class="topblock"><h3>Most valuable players</h3><ol class="toplist">' + tops + '</ol></div>' +
      '</div>' +
      '<div class="lineup">' + lineupBlock(t) + '</div>' +
      '<div class="agebar"><div><span class="kl">Age profile:</span><div class="agepair"><b>' + fmt1(r.wage) + ' <small>value-weighted</small></b><span class="agesep" aria-hidden="true">·</span><b>' +
        (M.rosterAge && M.rosterAge.ready && M.rosterAge.teams[t.rid] ? fmt1(M.rosterAge.teams[t.rid].full.avg) : "—") + ' <small>full-roster avg</small></b></div></div><p>Value-weighted: ' + ord(r.youngRank) + ' youngest of 12 · ' + youngWord + '. Weighted by each player’s Trade Value. The full-roster average counts every rostered player equally.</p></div>' +
      '</section>';
  }

  function picker(M) {
    const list = M.ids.map(i => M.teams[i]).sort((a, b) => a.season2026.seed - b.season2026.seed);
    return '<section class="hero pickerintro"><div class="eyebrow">The NUT FFL · 2026 season</div><h2>Choose a franchise</h2><p>See any team’s roster value, Sleeper lineup, draft picks, history and trades. Open to everyone, with no sign-in needed.</p></section>' +
      '<section id="picker" aria-label="All 12 franchises"><div class="pickerhead"><h2>All 12 franchises</h2><span>Sorted by 2026 regular-season standings</span></div><ul class="pickergrid">' + list.map(t =>
        '<li><a class="pickcard" data-nav="' + t.rid + '" href="' + teamUrl(t.rid) + '">' +
        '<div class="picktop"><img src="' + av(t.avatar) + '" alt="" loading="lazy"><div class="pickmeta"><b>' + esc(t.name) + '</b><small>' + esc(t.manager) + '</small></div></div>' +
        '<div class="pickstats"><span><small>2026 record</small><b>' + t.season2026.w + '–' + t.season2026.l + '</b></span><span><small>Standings</small><b>' + ord(t.season2026.seed) + '</b></span><span><small>Power rank</small><b>' + (t.power.ready ? ord(t.power.rank) : '—') + '</b></span></div>' +
        '<span class="pickgo">View franchise <span aria-hidden="true">→</span></span></a></li>').join('') + '</ul></section>';
  }

  function picksSection(t) {
    const p = t.picks, years = ["2027", "2028", "2029"];
    const cols = !p.ready ? '<p class="fineprint">' + (S.loaded ? 'Draft pick ownership is unavailable right now.' : 'Loading draft picks…') + '</p>' : years.map(y => {
      const Y = p.years[y];
      const owned = Y.picks.map(k => {
        const via = k.orig !== t.rid ? ' <small>via ' + esc(k.origName) + '</small>' : '';
        const slot = y === '2027' && k.slot ? '<small>Slot ' + k.slot + (k.basis === 'estimated' ? ' (projected)' : '') + '</small>' : '';
        return '<li><span class="pickno">R' + k.round + '</span><span class="pickwho">' + ORD_WORD[k.round] + '-round pick' + via + slot + '</span><span class="pickval">' + fmt(k.value) + '</span></li>';
      }).join('');
      const missing = [];
      for (let rd = 1; rd <= 4; rd++) { if (!Y.picks.some(k => k.round === rd && k.orig === t.rid)) missing.push(rd); }
      const join = ms => ms.length > 1 ? ms.slice(0, -1).join(', ') + ' and ' + ms[ms.length - 1] : ms[0];
      return '<div class="yearcol"><div class="yearhead"><b>' + y + '</b><span>' + Y.count + ' pick' + (Y.count === 1 ? '' : 's') + ' · ' + ord(Y.rank) + '</span></div>' +
        '<div class="yearval">' + fmt(Y.value) + '<small>pick value</small></div>' +
        '<ul class="picklist">' + (owned || '<li class="none">No picks owned</li>') + '</ul>' +
        (missing.length ? '<div class="tradedaway">Own ' + join(missing.map(r => ORD_WORD[r])) + ' traded away</div>' : '') +
        '</div>';
    }).join('');
    const g = t.draftGrades.map(x => '<li><span>' + x.year + '</span><b class="grade' + (x.letter && x.letter[0] === 'B' ? ' good' : '') + '">' + (x.letter ? esc(x.letter) : '—') + '</b><small>' + (x.picks != null ? x.picks + ' picks' : (x.letter ? '' : 'No grade')) + '</small></li>').join('');
    const g26 = t.draftGrades.find(x => x.year === 2026);
    return '<section class="panel" id="picks"><div class="sectionhead"><div><div class="eyebrow">Future capital</div><h2>Draft picks &amp; draft grades</h2><p>Picks currently owned for 2027–2029, valued by the dynasty model, plus this franchise’s rookie-draft grades.</p></div>' + (p.ready ? '<div class="totalchip"><span>2027–29 pick value</span><b>' + fmt(p.total) + '</b><small>' + ord(p.rank) + ' of 12</small></div>' : '') + '</div>' +
      '<div class="pickgrid">' + cols + '</div>' +
      '<div class="grades"><div class="gradeshead"><h3>Rookie draft grades</h3>' + (g26 && g26.bestValue ? '<span>2026 best value: ' + esc(g26.bestValue.name) + ', Pick ' + g26.bestValue.n + '</span>' : '') + '</div><ul class="gradelist">' + g + '</ul></div>' +
      '</section>';
  }

  function historySection(t) {
    const maxpf = Math.max.apply(null, t.history.map(h => h.pf)) || 1;
    const rows = t.history.map(h => '<tr><th scope="row"><b>' + h.year + '</b>' + (h.name !== t.name ? '<small>' + esc(h.name) + '</small>' : '') + '</th>' +
      '<td class="n">' + h.w + '–' + h.l + '</td><td class="n pfcell"><span>' + fmt1(h.pf) + '</span><i style="width:' + (h.pf / maxpf * 100).toFixed(0) + '%"></i></td>' +
      '<td class="n">' + ord(h.regRank) + '</td><td>' + esc(finishShort(h)) + '</td></tr>').join('');
    const cards = t.history.map(h => '<li><div class="hc-top"><b>' + h.year + '</b><span>' + esc(finishShort(h)) + '</span></div>' + (h.name !== t.name ? '<div class="hc-name">' + esc(h.name) + '</div>' : '') +
      '<div class="hc-stats"><span><small>Record</small>' + h.w + '–' + h.l + '</span><span><small>Points for</small>' + fmt1(h.pf) + '</span><span><small>Reg. season</small>' + ord(h.regRank) + '</span></div></li>').join('');
    return '<section class="panel" id="history"><div class="sectionhead"><div><div class="eyebrow">Season by season</div><h2>Franchise history</h2><p>Regular-season record, points for, regular-season finish and postseason result.</p></div></div>' +
      '<div class="tablewrap"><table class="hist"><thead><tr><th>Season</th><th class="n">Record</th><th class="n">Points for</th><th class="n">Reg. finish</th><th>Postseason</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<ul class="histcards">' + cards + '</ul></section>';
  }

  function rivals(t) {
    const list = t.h2h.slice().sort((a, b) => (b.w - b.l) - (a.w - a.l) || b.w - a.w || a.team.localeCompare(b.team));
    const best = list.filter(x => x.w > x.l).slice(0, 3);
    const worst = list.filter(x => x.w < x.l).sort((a, b) => (a.w - a.l) - (b.w - b.l) || a.w - b.w).slice(0, 3);
    const tot = list.reduce((a, x) => ({ w: a.w + x.w, l: a.l + x.l }), { w: 0, l: 0 });
    const row = x => '<li><img src="' + av(x.avatar) + '" alt="" loading="lazy"><span class="rname">' + esc(x.team) + '</span><b class="' + (x.w > x.l ? 'pos' : x.w < x.l ? 'neg' : '') + '">' + x.w + '–' + x.l + '</b></li>';
    const all = list.slice().sort((a, b) => a.team.localeCompare(b.team)).map(x => '<tr><th scope="row">' + esc(x.team) + '</th><td class="n">' + x.w + '–' + x.l + '</td><td class="n">' + fmt1(x.pf) + '</td><td class="n">' + fmt1(x.pa) + '</td></tr>').join('');
    return '<section class="panel" id="rivals"><div class="sectionhead"><div><div class="eyebrow">All-time head-to-head</div><h2>Rivals &amp; nemeses</h2><p>Every meeting since 2023, including playoffs and Toilet Bowl. Overall ' + tot.w + '–' + tot.l + '.</p></div></div>' +
      '<div class="rivalgrid"><div><h3>Best records against</h3><ul class="rlist">' + (best.map(row).join('') || '<li class="none">No winning records</li>') + '</ul></div>' +
      '<div><h3>Toughest opponents</h3><ul class="rlist">' + (worst.map(row).join('') || '<li class="none">No losing records</li>') + '</ul></div></div>' +
      '<details class="allh2h"><summary>All head-to-head records</summary><div class="tablewrap"><table class="hist"><thead><tr><th>Opponent</th><th class="n">W–L</th><th class="n">PF</th><th class="n">PA</th></tr></thead><tbody>' + all + '</tbody></table></div></details></section>';
  }

  function tradesSection(t) {
    const list = t.trades;
    const recent = list.slice(0, 5);
    const item = tr => {
      const p = tr.partners[0] || { team: '', got: [], gave: [], faab: [] };
      const more = tr.partners.length > 1 ? ' + ' + (tr.partners.length - 1) + ' more' : '';
      const got = p.got.concat((p.faab || []).filter(f => f.dir === 'in').map(f => f.amount + ' FAAB'));
      const gave = p.gave.concat((p.faab || []).filter(f => f.dir === 'out').map(f => f.amount + ' FAAB'));
      return '<li><div class="tdate"><b>' + esc(tr.date) + '</b><small>' + tr.season + ' · Wk ' + tr.week + '</small></div><div class="tbody"><div class="tpartner">With <b>' + esc(p.team) + '</b>' + more + '</div>' +
        '<div class="tline"><span class="tin">Received</span><span>' + (got.map(esc).join(', ') || '—') + '</span></div>' +
        '<div class="tline"><span class="tout">Sent</span><span>' + (gave.map(esc).join(', ') || '—') + '</span></div></div></li>';
    };
    const seasons = [2026, 2025, 2024, 2023].map(y => y + ': ' + list.filter(x => x.season === y).length).join(' · ');
    return '<section class="panel" id="trades"><div class="sectionhead"><div><div class="eyebrow">Trade history</div><h2>Recent trades</h2><p>' + (t.tradesReady ? list.length + ' trades since 2023 (' + seasons + ').' : (S.loaded ? 'Trade history is unavailable right now.' : 'Loading trade history…')) + '</p></div><a class="btn" href="#transactions" data-goto="transactions">All transactions →</a></div>' +
      '<ul class="tradelist">' + (recent.map(item).join('') || '<li class="none">' + (t.tradesReady ? 'No trades on record' : '') + '</li>') + '</ul>' +
      '<p class="fineprint">Net trade value isn’t shown: past trades would need values from the day of each trade, which aren’t stored.</p></section>';
  }

  const money = n => n < 0 ? '-$' + Math.abs(n).toFixed(0) : '$' + Number(n).toFixed(0);
  function moneySection(t) {
    const L = t.ledger;
    const bw = t.bonus.wins.map(w => '<li><span>Week ' + w.week + '</span><b>' + esc(w.name) + '</b>' + (w.detail ? '<small>' + esc(w.detail) + (w.split ? ' · shared' : '') + '</small>' : '') + '</li>').join('');
    const bonusTxt = t.bonus.ready ? money(t.bonus.total) : '—';
    const fa = t.faab.available;
    const bet = L.betting;
    return '<section class="panel" id="money"><div class="sectionhead"><div><div class="eyebrow">Money &amp; FAAB</div><h2>Bonus, FAAB &amp; Ledger</h2><p>2026 season, matching the League Ledger.</p></div></div>' +
      '<div class="moneygrid">' +
      '<div class="mcard"><span class="kl">Weekly bonus won</span><b class="mv gold">' + bonusTxt + '</b><ul class="bonuslist">' + (bw || '<li class="none">' + (t.bonus.ready ? 'No bonus wins' : 'Loading…') + '</li>') + '</ul></div>' +
      '<div class="mcard"><span class="kl">Available FAAB</span><b class="mv">' + (fa == null ? '—' : fmt(fa)) + '</b><small>of ' + (t.faab.budget ? fmt(t.faab.budget) : '—') + ' season budget · play money</small>' + (fa != null && t.faab.budget ? '<div class="faabtrack"><i style="width:' + Math.max(0, Math.min(100, fa / t.faab.budget * 100)).toFixed(1) + '%"></i></div>' : '') + '</div>' +
      '<div class="mcard"><span class="kl">Transaction tax</span><b class="mv">' + (L.tax == null ? '—' : money(L.tax)) + '</b><small>Trades $1 per team, waiver/FA moves $1 · goes to the League Bank</small></div>' +
      '<div class="mcard"><span class="kl">Betting ledger</span><b class="mv">' + (L.bettingReady ? (bet > 0 ? '+' : '') + bet + ' FAAB' : '—') + '</b><small>Net FAAB from Sportsbook bets · play money</small></div>' +
      '</div></section>';
  }

  function credit(M) {
    const src = M && M.market ? M.market.source : null;
    const asOf = M && M.market && M.market.asOf ? " (updated " + esc(String(M.market.asOf).slice(0, 10)) + ")" : "";
    let txt;
    if (src === "statsguy" || src === "snapshot") txt = 'Market values' + (src === "snapshot" ? " from a saved snapshot" : "") + ' provided by <a href="https://statsguyfantasy.com" target="_blank" rel="noopener">Stats Guy Fantasy</a>' + asOf + '.';
    else if (src === "dynastyprocess") txt = 'Market values from <a href="https://github.com/dynastyprocess/data" target="_blank" rel="noopener">DynastyProcess</a> (GPL-3.0)' + asOf + ', fallback because <a href="https://statsguyfantasy.com" target="_blank" rel="noopener">Stats Guy Fantasy</a> was unavailable.';
    else if (src === "none") txt = 'Market values unavailable; Trade Value uses league production only.';
    else txt = 'Market values by <a href="https://statsguyfantasy.com" target="_blank" rel="noopener">Stats Guy Fantasy</a>.';
    return '<p class="nf-credit">Trade Values blend the site’s dynasty model with league scoring. ' + txt + '</p>';
  }

  // ------------------------------------------------------------------
  function mountEl() {
    const mount = document.getElementById("dsFranchiseMount");
    if (!mount) return null;
    let root = document.getElementById("nfRoot");
    if (!root) {
      mount.innerHTML = '<div id="nfRoot"></div>';
      root = document.getElementById("nfRoot");
    }
    return root;
  }

  function render(force) {
    const root = mountEl();
    if (!root) return;
    if (!started) { started = true; load(); }
    let M = null;
    try { M = buildModel(); } catch (e) { S.errors.push("model: " + (e && e.message || e)); console.error("Franchises page", e); }
    renderRosterAge(M);
    if (!M) {
      root.innerHTML = '<div class="nf-loading">' + (S.loaded ? 'Franchise data could not be loaded from Sleeper. Please refresh to try again.' : 'Loading franchises from Sleeper…') + '</div>';
      return;
    }
    const cur = teamFromUrl();
    const t = cur && M.teams[cur] ? M.teams[cur] : null;
    let html;
    if (!t) {
      html = picker(M) + credit(M);
    } else {
      html = '<div class="detailhead">' + hero(M, t) + '</div>' + (TROPHY_VARIANT === "big" ? trophySection(t) : '') +
        '<div class="cols"><div class="colmain">' + roster(M, t) + historySection(t) + tradesSection(t) + '</div><div class="colside">' + picksSection(t) + rivals(t) + moneySection(t) + '</div></div>' + credit(M);
    }
    if (!force && html === rendered) return;
    // keep open <details> state across refreshes
    const open = Array.from(root.querySelectorAll("details[open]")).map(d => d.className);
    const active = document.activeElement && root.contains(document.activeElement) ? document.activeElement.id : null;
    rendered = html;
    root.innerHTML = html;
    open.forEach(c => { const d = root.querySelector("details." + c.split(" ")[0]); if (d) d.open = true; });
    if (active) { const el = document.getElementById(active); if (el) el.focus({ preventScroll: true }); }
    bind(root);
  }

  function bind(root) {
    root.querySelectorAll("[data-nav]").forEach(a => a.addEventListener("click", e => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      navigateTeam(Number(a.dataset.nav) || null, true);
    }));
    const sel = root.querySelector("#teamSelect");
    if (sel) sel.addEventListener("change", e => { navigateTeam(Number(e.target.value) || null, false); const s = document.getElementById("teamSelect"); if (s) s.focus({ preventScroll: true }); });
    const ageTile = root.querySelector("#franchiseAgeTile");
    if (ageTile) ageTile.addEventListener("click", e => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      openRosterAge(teamFromUrl());
      const h = document.getElementById("raHeading");
      if (h && !raHighlight) h.focus({ preventScroll: true });
    });
    root.querySelectorAll("[data-goto]").forEach(a => a.addEventListener("click", e => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      if (typeof window.dsNavigate === "function") window.dsNavigate(a.dataset.goto);
    }));
    root.querySelectorAll("[data-scroll]").forEach(a => a.addEventListener("click", e => {
      e.preventDefault();
      const el = document.getElementById(a.dataset.scroll);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
    }));
  }

  function start() {
    // Deep link ?team=N opens the Franchises page on that team.
    if (teamFromUrl() && location.hash !== "#roster-age" && typeof window.dsNavigate === "function") {
      window.dsNavigate("franchise", "franchise-profile", true);
      // The legacy loader rewrites unknown hashes to #home; keep the address on #franchise.
      if (location.hash !== "#franchise") { try { history.replaceState({ ds: true, page: "franchise", sub: "franchise-profile", rb: null }, "", teamUrl(teamFromUrl())); } catch (_) {} }
    }
    // Clicking Franchises in the nav returns to the picker.
    document.querySelectorAll('[data-page="franchise"]').forEach(btn => btn.addEventListener("click", () => {
      // Defer so the nav's own history entry is written first.
    setTimeout(() => {
      if (teamFromUrl()) {
        try { history.replaceState(history.state, "", teamUrl(0)); } catch (_) {}
        render(true);
      }
    }, 0);
      setTimeout(() => render(true), 0);
    }));
    document.querySelectorAll('#ds-page-franchise .ds-subtab').forEach(btn => btn.addEventListener("click", () => {
      raHighlight = null;
      raScrollPending = false;
      if (raBoardActive()) render(false);
    }));
    window.addEventListener("popstate", () => setTimeout(() => render(true), 0));
    window.addEventListener("ds-page-changed", e => {
      if (e.detail && e.detail.page === "franchise") {
        render(false);
        if (e.detail.sub === "franchise-age") setTimeout(() => { if (raBoardActive() && location.hash === "#roster-age") clearAgeTeamQuery(); }, 0);
      }
    });
    window.addEventListener("faab-firebase-ready", () => render(false));
    window.addEventListener("ds-betting-updated", () => render(false));
    // Refresh as async site data (teams, power rankings, bonus, ledger, grades) settles.
    let n = 0;
    const timer = setInterval(() => {
      n++;
      if (started && onFranchisePage()) render(false);
      if (n > 40) clearInterval(timer);
    }, 1500);
    if (onFranchisePage() || teamFromUrl()) render(true);
  }

  window.NutFranchisePage = {
    render: () => render(true),
    state: S,
    model: buildModel,
    trophyVariant: () => TROPHY_VARIANT,
    setTrophyVariant: v => { TROPHY_VARIANT = v === "big" ? "big" : "compact"; render(true); }
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
