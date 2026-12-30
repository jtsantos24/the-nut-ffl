/* ==========================================================================
   THE NUT FFL — DRAFT PAGE REDESIGN
   Next-draft hub, projected 2027 order (Article VI), owned picks 2027–2029,
   past draft boards, recaps with the existing slot-relative grades and a
   deterministic overall verdict, and rookie class history.
   Grades and team summaries come from the existing live logic in index.html
   (computeDraftGradesForYear / buildDraftNarrative). Nothing here is stored.
   ========================================================================== */
(function () {
  "use strict";

  const API = "https://api.sleeper.app/v1";
  const LEAGUES = { 2026: "1333691133745704960", 2025: "1180316624798797824", 2024: "1053587508728012800", 2023: "996112028718841856" };
  const SHORT = { 1: "Contenders", 2: "Boston Tea Party", 3: "Points Against", 4: "Prestige Worldwide", 5: "Lickety Splitz", 6: "Nandolorian", 7: "Love Hurts", 8: "White Center Rats", 9: "Many-Faced Squad", 10: "Gus Swayze", 11: "Price is wrong", 12: "Boom Goes" };
  const mq = window.matchMedia("(max-width: 760px)");

  const state = { me: null, meChosen: false, orderRound: 1, year: 2026, view: "round", pos: "all", q: "", showAway: false, allOwned: false, limit: 4 };
  const D = { teams: {}, order: null, future: null, drafts: {}, players: null, stats: {}, scoring: {}, pointsReady: false, valuesLabel: "", valuesAsOf: null, errors: [] };

  const $ = (s, r) => (r || document).querySelector(s);
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = n => (n == null || !isFinite(n)) ? "—" : Math.round(n).toLocaleString("en-US");
  const pts = n => Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  const team = i => D.teams[String(i)] || { name: "Team " + i, short: "Team " + i, manager: "", avatar: "" };
  const name = i => esc(team(i).name);
  const short = i => esc(team(i).short);
  const full = p => esc((p.first + " " + p.last).trim() || p.name || "");
  const code = (r, s) => r + "." + String(s).padStart(2, "0");
  const sum = a => a.reduce((n, p) => n + (Number(p.value) || 0), 0);
  const you = i => Number(i) === state.me ? '<span class="youtag">Selected</span>' : "";
  const av = i => team(i).avatar ? '<img class="av" src="' + esc(team(i).avatar) + '" alt="" loading="lazy">' : '<span class="av"></span>';
  const via = (o, c) => Number(o) !== Number(c) ? '<span class="via">⇄ via ' + short(o) + "</span>" : "";
  const posBadge = p => '<span class="pos ' + esc(p.group) + '">' + esc(p.pos) + "</span>";
  const owned = (i, y) => (D.future || []).filter(p => p.owner === i && (!y || p.year === y)).sort((a, b) => a.year - b.year || a.round - b.round || (a.slot || 0) - (b.slot || 0) || a.orig - b.orig);
  const teamIds = () => Object.keys(D.teams).map(Number).sort((a, b) => a - b);
  const teamsFirst = () => [state.me, ...teamIds().filter(i => i !== state.me)].filter(i => D.teams[String(i)]);
  const pickLabel = p => p.slot ? code(p.round, p.slot) : "R" + p.round;
  const overallNo = p => (p.round - 1) * 12 + p.slot;

  function getJson(url) {
    return fetch(url).then(r => { if (!r.ok) throw new Error("HTTP " + r.status + " " + url); return r.json(); });
  }

  function posGroup(p) {
    if (["QB", "RB", "WR", "TE"].indexOf(p) >= 0) return p;
    if (p === "K") return "K";
    if (p === "DEF" || p === "DST") return "DEF";
    if (["DL", "DE", "DT", "NT", "EDGE", "LB", "ILB", "OLB", "MLB", "DB", "CB", "S", "SS", "FS"].indexOf(p) >= 0) return "IDP";
    return p || "Other";
  }

  // ------------------------------------------------------------------
  // Teams (current names, from the site's live TEAMS list)
  // ------------------------------------------------------------------
  function refreshTeams() {
    const list = (typeof TEAMS !== "undefined" && Array.isArray(TEAMS)) ? TEAMS : [];
    list.forEach(t => {
      const id = Number(t.rosterId);
      const nm = String(t.team || t.manager || ("Team " + id)).trim();
      D.teams[String(id)] = { id, ownerId: t.ownerId, name: nm, short: SHORT[id] || nm, manager: t.manager || "", avatar: t.avatar || "" };
    });
  }

  // ------------------------------------------------------------------
  // Article VI projected order for the next rookie draft
  // ------------------------------------------------------------------
  function ordinal(n) { return n === 1 ? "1st" : n === 2 ? "2nd" : n === 3 ? "3rd" : n + "th"; }
  function strength(r) {
    const s = (r && r.settings) || {};
    return [(Number(s.wins) || 0) + 0.5 * (Number(s.ties) || 0), (Number(s.fpts) || 0) + (Number(s.fpts_decimal) || 0) / 100];
  }
  function better(a, b, rosters) {
    const sa = strength(rosters[a]), sb = strength(rosters[b]);
    if (sa[0] !== sb[0]) return sa[0] > sb[0] ? a : b;
    return sa[1] >= sb[1] ? a : b;
  }
  function buildOrder(rostersById, wb, lb) {
    const order = {};
    [["Loser", lb], ["Championship", wb]].forEach(([label, br]) => {
      (br || []).forEach(m => {
        if (m.p == null) return;
        if (typeof m.t1 !== "number" || typeof m.t2 !== "number") return;
        const final = typeof m.w === "number" && typeof m.l === "number";
        const win = final ? m.w : better(m.t1, m.t2, rostersById);
        const lose = final ? m.l : (win === m.t1 ? m.t2 : m.t1);
        [[m.p, win], [m.p + 1, lose]].forEach(([place, rid]) => {
          const slot = label === "Loser" ? place : 13 - place;
          const basis = (label === "Championship" && place === 1) ? "Champion" : label + " bracket " + ordinal(place);
          order[slot] = { slot, orig: Number(rid), final, bracket: label, place, basis };
        });
      });
    });
    const slots = Object.keys(order).map(Number).sort((a, b) => a - b);
    if (slots.length !== 12) return null;
    return slots.map(s => order[s]);
  }

  // ------------------------------------------------------------------
  // Pick values: Stats Guy Fantasy through the site's dynasty model
  // ------------------------------------------------------------------
  function tierFor(ctx, year, round, nextYear) {
    const t = ctx.tiers || {};
    if (t.base) {
      const b = t.base[round];
      if (!b) return null;
      const f = Math.pow(0.8, Math.max(0, year - nextYear));
      return { early: b.early * f, mid: b.mid * f, late: b.late * f };
    }
    if (t[year] && t[year][round] && t[year][round].mid != null) return t[year][round];
    const earlier = Object.keys(t).map(Number).filter(y => isFinite(y) && y < year && t[y] && t[y][round]).sort((a, b) => b - a);
    if (earlier.length) {
      const y0 = earlier[0], src = t[y0][round], f = Math.pow(0.8, year - y0);
      return { early: src.early * f, mid: src.mid * f, late: src.late * f };
    }
    return null;
  }

  function valuePicks(ctx, order) {
    if (!ctx || !ctx.owned || !ctx.owned.picks) return null;
    const ND = window.NutDynasty;
    const nextYear = ctx.slots ? ctx.slots.nextDraftYear : (ctx.owned.firstYear || 2027);
    const byOrig = {};
    (order || []).forEach(o => { byOrig[o.orig] = o; });
    return ctx.owned.picks.map(p => {
      const q = { year: p.year, round: p.round, orig: Number(p.originalRosterId), owner: Number(p.ownerRosterId), slot: null, final: false, value: null };
      const tv = tierFor(ctx, p.year, p.round, nextYear);
      if (p.year === nextYear && order && byOrig[q.orig]) {
        const o = byOrig[q.orig];
        q.slot = o.slot; q.final = o.final;
        if (tv && ND && ND.slotValue) {
          const w = o.final ? 1 : 0.9;
          q.value = Math.round(w * ND.slotValue(tv, o.slot) + (1 - w) * tv.mid);
        }
      } else if (tv) {
        q.value = Math.round(tv.mid);
      } else if (p.value != null) {
        q.value = p.value;
      }
      return q;
    });
  }

  // ------------------------------------------------------------------
  // Past drafts
  // ------------------------------------------------------------------
  async function loadDraftYear(year) {
    const lid = LEAGUES[year];
    const [drafts, rosters, leagueTrades] = await Promise.all([
      getJson(API + "/league/" + lid + "/drafts"),
      getJson(API + "/league/" + lid + "/rosters"),
      getJson(API + "/league/" + lid + "/traded_picks").catch(() => [])
    ]);
    const d = (drafts || []).find(x => x.status === "complete") || (drafts || [])[0];
    if (!d) throw new Error("no draft " + year);
    const [picks, draftTrades] = await Promise.all([
      getJson(API + "/draft/" + d.draft_id + "/picks"),
      getJson(API + "/draft/" + d.draft_id + "/traded_picks").catch(() => [])
    ]);
    const slotOwner = {};
    rosters.forEach(r => {
      const s = d.draft_order ? d.draft_order[r.owner_id] : null;
      if (s) slotOwner[Number(s)] = Number(r.roster_id);
    });
    const traded = {};
    [].concat(leagueTrades || [], draftTrades || []).forEach(t => {
      if (String(t.season) === String(year)) traded[t.round + ":" + t.roster_id] = Number(t.owner_id);
    });
    const players = D.players || {};
    const out = picks.slice().sort((a, b) => a.pick_no - b.pick_no).map(p => {
      const m = p.metadata || {};
      const pl = players[String(p.player_id)] || {};
      const orig = slotOwner[Number(p.draft_slot)] || null;
      const pos = m.position || pl.position || "";
      return {
        n: p.pick_no, round: p.round, slot: p.draft_slot, pid: String(p.player_id),
        first: m.first_name || pl.first_name || "", last: m.last_name || pl.last_name || "",
        pos, group: posGroup(pos), nfl: pl.team || "FA", draftNfl: m.team || "FA",
        owner: Number(p.roster_id), orig: orig == null ? Number(p.roster_id) : orig
      };
    });
    return { year, type: d.type, rounds: out.reduce((a, p) => Math.max(a, p.round), 0), slots: slotOwner, picks: out, draftId: d.draft_id };
  }

  function computePoints() {
    if (!D.pointsReady) return;
    const rostered = {};
    Object.values(D.currentRosters || {}).forEach(r => {
      [].concat(r.players || [], r.reserve || []).forEach(pid => { rostered[String(pid)] = Number(r.roster_id); });
    });
    Object.values(D.drafts).forEach(dr => {
      dr.picks.forEach(p => {
        let total = 0, gp = 0; const seasons = {};
        for (let y = dr.year; y <= 2026; y++) {
          const st = (D.stats[y] || {})[p.pid] || {};
          const sc = D.scoring[y] || {};
          let s = 0;
          Object.keys(sc).forEach(k => { const v = st[k]; if (sc[k] && typeof v === "number") s += Number(sc[k]) * v; });
          seasons[y] = { pts: Math.round(s * 100) / 100, gp: Number(st.gp) || 0 };
          total += s; gp += Number(st.gp) || 0;
        }
        p.pts = Math.round(total * 10) / 10; p.gp = gp; p.seasons = seasons;
        p.now = rostered[p.pid] || null;
      });
      const ranked = dr.picks.slice().sort((a, b) => (b.pts - a.pts) || (a.n - b.n));
      ranked.forEach((p, i) => { p.rank = i + 1; p.value = p.n - p.rank; });
    });
  }

  // ------------------------------------------------------------------
  // Existing grades (live logic from index.html)
  // ------------------------------------------------------------------
  function gradesFor(year) {
    try {
      if (typeof DRAFT_GRADES_BY_YEAR === "undefined") return null;
      return DRAFT_GRADES_BY_YEAR[String(year)] || null;
    } catch (_) { return null; }
  }
  function gradeTeams(year) {
    const g = gradesFor(year);
    if (!g) return null;
    let yd;
    try { yd = getDraftYearPicks(String(year)); } catch (_) { return null; }
    const out = {};
    yd.rosterIds.forEach(rid => {
      const t = g.byTeam[rid];
      if (!t) return;
      const gp = t.gradedPicks || [];
      const dv = gp.slice().sort((a, b) => b.grade.valueDelta - a.grade.valueDelta);
      const raw = gp.slice().sort((a, b) => b.grade.rawAchievedValue - a.grade.rawAchievedValue);
      const reach = dv[dv.length - 1];
      const tm = yd.teamLookup(rid) || {};
      out[rid] = {
        rid: Number(rid), letter: t.letter, score: t.score, narrative: t.narrative, totalPicks: t.totalPicks,
        team: tm.team || "", manager: tm.manager || "",
        best: raw[0] || null,
        reach: reach && reach.grade.valueDelta < -0.08 ? reach : null,
        graded: gp
      };
    });
    return out;
  }

  function letterFor(score) {
    try { return gradeLetterFromScore(score); } catch (_) { return ""; }
  }

  function pickName(gp) { return gp && gp.pick ? gp.pick.name : ""; }

  // Deterministic overall verdict built from the existing grades.
  function buildOverallVerdict(year) {
    const teams = gradeTeams(year);
    if (!teams) return null;
    const ids = Object.keys(teams).map(Number);
    const graded = ids.filter(i => teams[i].letter && typeof teams[i].score === "number");
    if (!graded.length) return null;
    const g = gradesFor(year);
    const all = [];
    ids.forEach(i => (teams[i].graded || []).forEach(gp => all.push({ gp, rid: i })));
    const avg = graded.reduce((s, i) => s + teams[i].score, 0) / graded.length;
    const avgLetter = letterFor(avg);
    const tone = avg >= 56 ? "a strong class" : avg >= 44 ? "a middle-of-the-pack class" : "a softer class";
    const sorted = graded.slice().sort((a, b) => teams[b].score - teams[a].score || a - b);
    const bestScore = teams[sorted[0]].score, worstScore = teams[sorted[sorted.length - 1]].score;
    const best = sorted.filter(i => Math.abs(teams[i].score - bestScore) < 1e-9);
    const worst = sorted.filter(i => Math.abs(teams[i].score - worstScore) < 1e-9 && best.indexOf(i) < 0);
    const list = arr => arr.map(i => team(i).name + " (" + teams[i].letter + ")").join(" and ");
    const sentences = [];
    const kind = Number(year) === 2023 ? "startup draft" : "rookie draft";
    sentences.push("The " + year + " " + kind + " grades out as " + tone + ", with an average team grade of " + avgLetter + " across the " + graded.length + " teams that made picks.");
    if (best.length) sentences.push((best.length > 1 ? "The best drafts belong to " : "The best draft belongs to ") + list(best) + ".");
    if (worst.length) sentences.push((worst.length > 1 ? "The lowest grades go to " : "The lowest grade goes to ") + list(worst) + ".");
    const steals = all.filter(x => x.gp.grade.valueDelta > 0.06).sort((a, b) => b.gp.grade.valueDelta - a.gp.grade.valueDelta);
    const reaches = all.filter(x => x.gp.grade.valueDelta < -0.08).sort((a, b) => a.gp.grade.valueDelta - b.gp.grade.valueDelta);
    if (steals.length) {
      const s = steals[0];
      sentences.push("Biggest steal: " + pickName(s.gp) + ", taken by " + team(s.rid).name + " at Pick " + s.gp.pick.pick + " but graded as the #" + s.gp.grade.achievedRank + " player in the class.");
    } else {
      sentences.push("No pick graded out as a real steal relative to its slot.");
    }
    if (reaches.length) {
      const r = reaches[0];
      sentences.push("Biggest reach: " + pickName(r.gp) + " by " + team(r.rid).name + " at Pick " + r.gp.pick.pick + ", who's graded out closer to a Pick " + r.gp.grade.achievedRank + "-caliber player in this class.");
    } else {
      sentences.push("No real reaches — every pick landed within a reasonable range of its slot.");
    }
    sentences.push(steals.length + " pick" + (steals.length === 1 ? "" : "s") + " graded as steals and " + reaches.length + " as reaches.");
    // Positional runs in draft order
    const ordered = all.slice().sort((a, b) => a.gp.pick.pick - b.gp.pick.pick);
    let bestRun = null, cur = null;
    ordered.forEach(x => {
      const b = (typeof draftPosBucketKey === "function") ? draftPosBucketKey(x.gp.pick.pos) : x.gp.pick.pos;
      if (cur && cur.pos === b && x.gp.pick.pick === cur.end + 1) { cur.len++; cur.end = x.gp.pick.pick; }
      else cur = { pos: b, len: 1, start: x.gp.pick.pick, end: x.gp.pick.pick };
      if (!bestRun || cur.len > bestRun.len) bestRun = Object.assign({}, cur);
    });
    if (bestRun && bestRun.len >= 3) sentences.push("Longest positional run: " + bestRun.len + " straight " + bestRun.pos + " picks, from Pick " + bestRun.start + " to Pick " + bestRun.end + ".");
    const counts = {};
    ordered.forEach(x => { const b = (typeof draftPosBucketKey === "function") ? draftPosBucketKey(x.gp.pick.pos) : x.gp.pick.pos; counts[b] = (counts[b] || 0) + 1; });
    const topPos = Object.keys(counts).sort((a, b) => counts[b] - counts[a] || a.localeCompare(b))[0];
    if (topPos) sentences.push("Most drafted position: " + topPos + " (" + counts[topPos] + " of " + ordered.length + " picks).");
    const noPicks = ids.filter(i => !teams[i].totalPicks);
    if (noPicks.length) sentences.push(noPicks.map(i => team(i).name).join(" and ") + " made no picks in this draft.");
    if (Number(year) === 2023) sentences.push("Note: the 2023 startup ran 38 rounds; these grades cover only its first 4 rounds.");
    return { text: sentences.join(" "), avg, avgLetter, best, worst };
  }

  // ------------------------------------------------------------------
  // Rendering helpers
  // ------------------------------------------------------------------
  function seg(items, current, action, label) {
    return '<div class="segment" role="group" aria-label="' + esc(label) + '">' + items.map(([v, t]) => '<button type="button" data-action="' + action + '" data-value="' + v + '" aria-pressed="' + (String(v) === String(current)) + '">' + t + "</button>").join("") + "</div>";
  }
  function priority(arr, get) {
    get = get || (x => x.owner);
    return arr.slice().sort((a, b) => Number(get(b) === state.me) - Number(get(a) === state.me));
  }
  function sourceLine() {
    const label = D.valuesLabel || "Stats Guy Fantasy";
    const when = D.valuesAsOf ? new Date(D.valuesAsOf).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "America/Los_Angeles" }) : "";
    return '<span>Pick value: <a href="https://statsguyfantasy.com/" target="_blank" rel="noopener">' + esc(label) + "</a>" + (when ? ", " + esc(when) : "") + " · via the league’s trade-value model</span>";
  }
  const loading = msg => '<div class="nd-loading">' + esc(msg) + "</div>";

  function renderToolbar() {
    const sel = $("#ndTeamSelect");
    if (!sel) return;
    const ids = teamIds();
    sel.innerHTML = '<option value=""' + (state.me == null ? " selected" : "") + '>All teams</option>' + ids.map(i => '<option value="' + i + '"' + (i === state.me ? " selected" : "") + ">" + name(i) + "</option>").join("");
  }

  function renderHub() {
    const el = $("#ndHub"); if (!el) return;
    let right = "";
    if (D.future && state.me == null) {
      const next = D.future.filter(p => p.year === 2027);
      right = '<div class="hubpick"><div><div class="you" style="font-weight:800">All ' + teamIds().length + ' teams</div><p>' + next.length + ' picks in 2027 · choose a team above to highlight its picks</p></div>' +
        '<button class="hubpicklink" data-action="jump" data-value="ndOwned">All picks ↓</button></div>';
    } else if (D.future) {
      const mine = owned(state.me, 2027), first = mine[0];
      right = '<div class="hubpick"><div><div class="you" style="font-weight:800">' + (first ? short(state.me) + " picks #" + overallNo(first) : "No 2027 picks") + "</div>" +
        "<p>" + (first ? (first.final ? "" : "Projected ") + code(first.round, first.slot) + (first.orig !== state.me ? " · ⇄ via " + short(first.orig) : "") + " · " + mine.length + " pick" + (mine.length === 1 ? "" : "s") + " in 2027" : name(state.me)) + "</p></div>" +
        '<button class="hubpicklink" data-action="jump" data-value="ndOwned">Team picks ↓</button></div>';
    } else {
      right = '<div class="hubpick"><div><div class="you" style="font-weight:800">' + (state.me == null ? "All teams" : name(state.me)) + '</div><p>' + (D.futureFailed ? "Pick ownership unavailable right now" : "Loading picks…") + "</p></div></div>";
    }
    el.innerHTML = '<div><h2><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 11h18"/></svg>2027 Rookie Draft · Date TBD</h2><p class="hubformat">4 rounds · Linear · 48 picks · 90-second timer</p></div>' + right;
  }

  function renderOrder() {
    const el = $("#ndOrderBody"); if (!el) return;
    if (!D.future || !D.order) { el.innerHTML = '<div class="sectionhead"><div><h2>Projected 2027 draft order</h2></div></div>' + loading(D.futureFailed ? "The projected order could not be loaded from Sleeper right now." : "Loading the projected order…"); return; }
    const r = state.orderRound;
    const ps = D.future.filter(p => p.year === 2027 && p.round === r).sort((a, b) => a.slot - b.slot);
    const ordered = priority(ps);
    const hasMine = ps.some(p => p.owner === state.me);
    let pin = "";
    if (state.me != null && !hasMine) {
      const first = owned(state.me, 2027)[0];
      pin = '<div class="pinbar"><span class="pintitle"><b>' + short(state.me) + "</b> has no Round " + r + ' pick.</span><div class="pinlist">' + (first ? '<button class="hubpicklink" data-action="order" data-value="' + first.round + '">First pick: ' + code(first.round, first.slot) + " →</button>" : "") + "</div></div>";
    }
    const setCount = D.order.filter(o => o.final).length;
    const hasVals = ps.some(p => p.value != null);
    el.innerHTML = '<div class="sectionhead"><div><h2>Projected 2027 draft order</h2><p>Article VI · ' + setCount + " slot" + (setCount === 1 ? "" : "s") + " set, " + (12 - setCount) + " decided in Week 17." + (state.me != null ? ' Selected team picks are pinned first.' : "") + "</p></div><div class=\"headtools\">" + seg([1, 2, 3, 4].map(n => [n, "Round " + n]), r, "order", "Projected draft round") + "</div></div>" +
      pin + '<div class="ordergrid">' + ordered.map(p => {
        const o = D.order.find(x => x.slot === p.slot) || {};
        return '<div class="orderitem ' + (p.owner === state.me ? "mine" : "") + '"><span class="slotnum">' + code(r, p.slot) + "</span>" + av(p.owner) + '<div class="orderteam"><span class="owner">' + name(p.owner) + you(p.owner) + "</span>" + via(p.orig, p.owner) + '<span class="orderbasis">' + (o.final ? "✓ Set" : "◌ Projected") + " · " + esc(String(o.basis || "").replace(" bracket", "")) + "</span></div>" + (p.value != null ? '<span class="val" aria-label="Pick value ' + p.value + '">' + fmt(p.value) + "</span>" : "") + "</div>";
      }).join("") + "</div>" + (hasVals ? '<div class="source">' + sourceLine() + "<span>Right-hand numbers: pick values</span></div>" : "");
  }

  function chip(p) {
    return '<div class="chip" title="' + esc(p.year + " " + pickLabel(p) + " · " + team(p.owner).name + (p.orig !== p.owner ? " · via " + team(p.orig).name : "")) + '"><div class="chipline"><b>' + pickLabel(p) + "</b>" + (p.value != null ? '<span class="val">' + fmt(p.value) + "</span>" : "") + "</div>" + via(p.orig, p.owner) + "</div>";
  }

  function renderOwned() {
    const el = $("#ndOwnedBody"); if (!el) return;
    if (!D.future) { el.innerHTML = '<div class="sectionhead"><div><h2>Picks owned, 2027–2029</h2></div></div>' + loading(D.futureFailed ? "Pick ownership could not be loaded from Sleeper right now." : "Loading picks…"); return; }
    const mine = owned(state.me);
    const years = [...new Set(D.future.map(p => p.year))].sort().slice(0, 3);
    const visibleTeams = state.allOwned ? teamsFirst() : teamsFirst().slice(0, mq.matches ? 3 : 5);
    const rows = visibleTeams.map(i => {
      const all = owned(i).filter(p => years.indexOf(p.year) >= 0);
      return '<tr class="' + (i === state.me ? "mine" : "") + '"><td class="frozen"><div class="teamid">' + av(i) + '<span><span class="teamname">' + name(i) + you(i) + '</span><span class="manager">' + esc(team(i).manager) + "</span></span></div></td>" +
        years.map(y => {
          const ps = owned(i, y);
          const away = D.future.filter(p => p.year === y && p.orig === i && p.owner !== i).sort((a, b) => a.round - b.round);
          let h = ps.map(chip).join("");
          if (state.showAway) h += away.map(p => '<div class="empty">' + pickLabel(p) + " · ⇄ traded to " + short(p.owner) + "</div>").join("");
          if (!ps.length && !state.showAway) h = '<div class="empty">No ' + y + " picks</div>";
          else if (!state.showAway && i === state.me && y === years[0]) {
            h += away.map(p => '<div class="empty">' + pickLabel(p) + " · ⇄ to " + short(p.owner) + "</div>").join("");
          }
          return '<td><div class="chips">' + h + "</div></td>";
        }).join("") + '<td class="total"><b>' + fmt(sum(all)) + "</b><small>" + all.length + " picks</small></td></tr>";
    }).join("");
    el.innerHTML = '<div class="sectionhead"><div><h2>Picks owned, ' + years[0] + "–" + years[years.length - 1] + '</h2><p>' + (state.me == null
          ? '<b style="color:var(--ink)">All teams</b> · ' + D.future.length + " picks"
          : '<b style="color:var(--ink)">' + name(state.me) + "</b> · " + mine.length + " picks · " + fmt(sum(mine)) + " total value") + '</p></div><div class="headtools">' + seg([["0", "Owned picks"], ["1", "Include traded-away"]], state.showAway ? "1" : "0", "away", "Show traded-away picks") + "</div></div>" +
      '<div class="scroll" tabindex="0" role="region" aria-label="Owned draft picks by team"><table class="owned"><thead><tr><th class="frozen" scope="col">Team</th>' +
      years.map(y => '<th scope="col"><div class="ownedyear"><span>' + y + '</span><span style="font-weight:400;color:var(--muted)">' + (y === years[0] && D.order ? "Projected order" : "Slots not set") + "</span></div></th>").join("") +
      '<th class="total" scope="col">Total value</th></tr></thead><tbody>' + rows + "</tbody></table></div>" +
      '<button class="morebtn" data-action="allowned" aria-expanded="' + state.allOwned + '">' + (state.allOwned ? "Show fewer teams" : "Show all " + teamIds().length + " teams") + "</button>" +
      '<div class="source">' + sourceLine() + "<span>⇄ via = acquired trade · Dashed = not held</span></div>" +
      '<p class="sub swipehint">Swipe the table sideways to see all years and totals →</p>';
  }

  function filtered() {
    const dr = D.drafts[state.year]; if (!dr) return [];
    const q = state.q.trim().toLowerCase();
    return dr.picks.filter(p => {
      if (state.pos !== "all" && p.group !== state.pos) return false;
      if (!q) return true;
      return [p.first, p.last, p.pos, p.nfl, p.draftNfl, team(p.owner).name, team(p.owner).manager, code(p.round, p.slot)].join(" ").toLowerCase().includes(q);
    });
  }
  function boardColumns(dr) {
    const ss = Object.keys(dr.slots).map(Number).sort((a, b) => a - b);
    return ss.sort((a, b) => Number(dr.slots[b] === state.me) - Number(dr.slots[a] === state.me));
  }
  function grid(dr, mini) {
    const cols = boardColumns(dr);
    const matches = new Set(filtered().map(p => p.n));
    const filtering = state.q.trim() || state.pos !== "all";
    const map = new Map(dr.picks.map(p => [p.round + ":" + p.slot, p]));
    let h = '<div class="scroll ' + (mini ? "minigrid" : "boardscroll") + '" tabindex="0" role="region" aria-label="' + dr.year + ' draft board"><table class="board"><colgroup><col class="roundcol">' + cols.map(() => "<col>").join("") + '</colgroup><thead><tr><th class="roundlabel" scope="col">Rd</th>';
    h += cols.map(s => { const i = dr.slots[s]; return '<th scope="col" class="' + (i === state.me ? "mine" : "") + '" title="Original slot ' + s + ": " + name(i) + '"><span class="colslot">Slot ' + s + (i === state.me ? " · Selected" : "") + '</span><span class="colteam">' + short(i) + "</span></th>"; }).join("");
    h += "</tr></thead><tbody>";
    for (let r = 1; r <= dr.rounds; r++) {
      const rev = dr.type === "snake" && r % 2 === 0;
      h += '<tr><th class="roundlabel" scope="row">' + r + (dr.type === "snake" ? '<small aria-label="' + (rev ? "Reverse slots" : "Forward slots") + '">' + (rev ? "←" : "→") + "</small>" : "") + "</th>";
      for (const s of cols) {
        const p = map.get(r + ":" + s);
        if (!p) { h += '<td><div class="empty">No selection</div></td>'; continue; }
        const traded = p.orig !== p.owner;
        h += '<td><button type="button" class="cell ' + p.group + (p.owner === state.me ? " mine" : "") + (filtering && !matches.has(p.n) ? " dim" : "") + '" data-player="' + dr.year + ":" + p.n + '" aria-label="' + esc("Pick " + p.n + ", " + p.first + " " + p.last + ", " + p.pos + ", " + p.nfl + ", " + team(p.owner).name + (traded ? ", via " + team(p.orig).name : "")) + '">' +
          '<span class="celltop"><span>' + (traded ? '<span class="tradeicon" title="Traded pick">⇄</span>' : "") + '</span><span class="num">' + code(p.round, p.slot) + "</span></span>" +
          '<span class="player"><span class="first">' + esc(p.first) + "</span>" + esc(p.last) + "</span>" +
          '<span class="cellmeta">' + posBadge(p) + "<span>" + esc(p.nfl) + "</span></span>" +
          (traded ? '<span class="cellowner"><b>' + short(p.owner) + '</b><span class="via">⇄ via ' + short(p.orig) + "</span></span>" : "") +
          "</button></td>";
      }
      h += "</tr>";
    }
    return h + "</tbody></table></div>";
  }
  function listItem(p) {
    return '<button type="button" class="miniitem ' + p.group + (p.owner === state.me ? " mine" : "") + '" data-player="' + state.year + ":" + p.n + '"><span class="pn">' + code(p.round, p.slot) + '</span><span><span class="mp">' + full(p) + '</span><span class="mt">' + name(p.owner) + you(p.owner) + "</span>" + via(p.orig, p.owner) + '</span><span class="miniright"><span class="posline">' + posBadge(p) + "<span>" + esc(p.nfl) + "</span></span>" + (D.pointsReady && p.pts != null ? "<span>" + fmt(p.pts) + " pts</span>" : "") + "</span></button>";
  }
  function mobileList(dr) {
    const ps = filtered();
    if (!ps.length) return '<div class="nothing">No picks match these filters.</div>';
    let h = "";
    if (state.view === "team") {
      for (const i of teamsFirst()) {
        const tp = ps.filter(p => p.owner === i);
        if (!tp.length && (i !== state.me || state.q || state.pos !== "all")) continue;
        h += '<div class="listgroup"><h3 class="grouphead ' + (i === state.me ? "mine" : "") + '"><span>' + name(i) + you(i) + "</span><small>" + tp.length + " picks</small></h3><div class=\"plist\">" + (tp.map(listItem).join("") || '<div class="empty">No picks in this draft</div>') + "</div></div>";
      }
      return h;
    }
    const limited = !state.q && state.pos === "all" && dr.rounds > state.limit;
    const rounds = [...new Set(ps.map(p => p.round))].sort((a, b) => a - b);
    const mine = ps.filter(p => p.owner === state.me);
    if (state.me != null) h += '<div class="listgroup"><h3 class="grouphead mine"><span>' + name(state.me) + you(state.me) + "</span><small>" + mine.length + ' picks</small></h3><div class="plist">' +
      (mine.length ? mine.map(listItem).join("") : '<div class="empty">No matching picks for this team</div>') + "</div></div>";
    for (const r of rounds) {
      if (limited && r > state.limit) break;
      const others = ps.filter(p => p.round === r && p.owner !== state.me);
      const own = ps.filter(p => p.round === r && p.owner === state.me);
      h += '<div class="listgroup"><h3 class="grouphead"><span>Round ' + r + "</span><small>" + (dr.type === "snake" ? (r % 2 === 0 ? "← Slots 12 to 1" : "→ Slots 1 to 12") : "→ Slots 1 to 12") + '</small></h3><div class="plist">' +
        others.map(listItem).join("") + (own.length ? '<div class="empty">' + short(state.me) + (own.length > 1 ? " picks " : " pick ") + own.map(p => code(p.round, p.slot)).join(", ") + " shown at the top</div>" : "") + "</div></div>";
    }
    if (limited) h += '<button type="button" class="morebtn" data-action="more">Show more rounds (' + (dr.rounds - state.limit) + " left)</button>";
    return h;
  }
  function renderBoard() {
    const el = $("#ndBoardBody"); if (!el) return;
    const dr = D.drafts[state.year];
    if (!dr) { el.innerHTML = '<div class="sectionhead"><div><h2>Past draft boards</h2></div></div>' + loading(D.draftsFailed ? "Past draft boards could not be loaded from Sleeper right now." : "Loading past drafts…"); return; }
    const legend = ["QB", "RB", "WR", "TE", "IDP"].map(g => '<span class="pos ' + g + '">' + g + "</span>").join("");
    const active = document.activeElement && document.activeElement.id;
    el.innerHTML = '<div class="sectionhead"><div><h2>Past draft boards</h2><p>' + state.year + " · " + (dr.type === "snake" ? "Snake · Inaugural startup draft" : "Linear · Rookie draft") + " · " + dr.rounds + " rounds · " + dr.picks.length + ' picks</p></div><div class="headtools">' + seg([2026, 2025, 2024, 2023].map(y => [y, y]), state.year, "year", "Draft year") + "</div></div>" +
      '<div class="boardtoolbar"><input type="search" id="ndBoardSearch" aria-label="Search draft board" placeholder="Search player, team, or position…" value="' + esc(state.q) + '"><div class="headtools" style="margin:0"><select id="ndPosFilter" aria-label="Filter by position"><option value="all">All positions</option>' + ["QB", "RB", "WR", "TE", "IDP"].map(g => "<option " + (state.pos === g ? "selected" : "") + ">" + g + "</option>").join("") + '</select><div class="mobileonly" style="flex:1">' + seg([["round", "By round"], ["team", "By team"]], state.view, "view", "Board view") + "</div></div></div>" +
      '<div class="boardmeta"><div class="legend">' + legend + '<span>⇄ Traded pick</span></div><span class="sub" style="margin:0"><span class="desktopinline">Columns are original slots · ' + (state.me != null ? 'Selected team first · ' : '') + '</span>Current NFL team</span></div>' +
      '<div id="ndBoardContent"></div>';
    renderBoardContent();
    if (active === "ndBoardSearch") { const s = $("#ndBoardSearch"); s.focus(); s.setSelectionRange(s.value.length, s.value.length); }
    if (active === "ndPosFilter") $("#ndPosFilter").focus();
  }
  function renderBoardContent() {
    const dr = D.drafts[state.year];
    const el = $("#ndBoardContent");
    if (!dr || !el) return;
    if (mq.matches) {
      el.innerHTML = mobileList(dr) + '<details class="minidetail"><summary>Show mini-grid</summary><p class="sub" style="margin-bottom:6px">Swipe sideways to see all 12 slots.</p>' + grid(dr, true) + "</details>";
    } else {
      el.innerHTML = grid(dr) + (filtered().length === 0 ? '<p class="sub">No picks match these filters.</p>' : "<p class=\"sub\">Select a player for details. " + (dr.type === "snake" ? "The 2023 startup alternated direction; arrows show the order within each round." : "Every round ran in the same order, from slot 1 to slot 12.") + "</p>");
    }
  }

  // ------------------------------------------------------------------
  // Recaps
  // ------------------------------------------------------------------
  function gradeChip(letter) {
    if (!letter) return '<span class="gradechip grade-none" aria-label="No grade">—</span>';
    return '<span class="gradechip grade-' + esc(letter[0]) + '" aria-label="Grade ' + esc(letter) + '">' + esc(letter) + "</span>";
  }
  function splitNarrative(text) {
    return String(text || "").split(/(?<=\.) (?=Best value:|Biggest reach:|No real reaches|Strongest position group:|[A-Z]{2} was the softest|[A-Z].* was both the best player)/);
  }
  function shortOpinion(t) {
    if (!t) return "";
    const parts = splitNarrative(t.narrative);
    if (parts.length > 1 && parts[0].indexOf("Best asset on the roster from this class:") === 0) return parts.slice(1).join(" ");
    return t.narrative;
  }
  function gradedPick(gp) {
    if (!gp) return '<span class="mutedtext">—</span>';
    return '<b class="gpname">' + esc(gp.pick.name) + '</b><span class="gpmeta">' + esc(gp.pick.pos) + " · #" + gp.pick.pick + " overall</span>";
  }
  function teaser(text) {
    const t = String(text || "");
    return t.length > 190 ? t.slice(0, 187).replace(/\s+\S*$/, "") + "…" : t;
  }
  function renderRecaps() {
    const el = $("#ndRecapCards"); if (!el) return;
    el.innerHTML = [2026, 2025, 2024, 2023].map(y => {
      const dr = D.drafts[y];
      const top = dr ? dr.picks[0] : null;
      const teams = gradeTeams(y);
      const t = teams ? teams[state.me] : null;
      const v = buildOverallVerdict(y);
      return '<article class="recap"><div class="recaphead"><h3>' + y + '</h3><span class="tag">' + (y === 2023 ? "Startup" : "Rookie draft") + "</span></div>" +
        (top ? '<div><div class="caption">First overall pick</div><div class="recplayer">' + posBadge(top) + "<div><b>" + full(top) + "</b><small>" + name(top.owner) + "</small></div></div></div>" : "") +
        (state.me == null ? "" :
        '<div class="recmine"><div class="recgradehead">' + gradeChip(t && t.letter) + '<div><div class="caption">' + short(state.me) + '</div><div class="recgradesub">Team draft grade</div></div></div>' +
        '<p class="teaser">' + esc(t ? t.narrative : (teams ? "No grade for this team." : "Grading against live player data…")) + "</p></div>") +
        '<div class="overallsmall' + (v ? " hasverdict" : "") + '"><b>Overall draft verdict' + (v ? " · avg " + esc(v.avgLetter) : "") + "</b><span>" + (v ? esc(teaser(v.text)) : "Grading…") + "</span></div>" +
        '<button type="button" class="readbtn" data-recap="' + y + '">Read full recap <span aria-hidden="true">→</span></button></article>';
    }).join("");
  }

  function counts(ps) { const c = {}; ps.forEach(p => { c[p.group] = (c[p.group] || 0) + 1; }); return c; }
  function distribution(ps) {
    const c = counts(ps), gs = ["QB", "RB", "WR", "TE", "IDP"].filter(g => c[g]);
    return '<div class="bar" aria-hidden="true">' + gs.map(g => '<span class="' + g + '" style="width:' + (100 * c[g] / ps.length) + '%"></span>').join("") + '</div><div class="barlabels">' + gs.map(g => "<span>" + g + " " + c[g] + "</span>").join("") + "</div>";
  }
  function topScorer(ps) { return ps.slice().sort((a, b) => b.pts - a.pts)[0] || null; }
  function bestValue(ps) { return ps.filter(p => p.value > 0 && p.pts > 0).sort((a, b) => b.value - a.value || b.pts - a.pts)[0] || null; }
  function renderHistory() {
    const el = $("#ndHistoryBody"); if (!el) return;
    const years = [2026, 2025, 2024].filter(y => D.drafts[y]);
    if (!years.length) { el.innerHTML = loading(D.draftsFailed ? "Rookie class history could not be loaded right now." : "Loading rookie classes…"); return; }
    const P = D.pointsReady;
    el.innerHTML = '<div class="scroll" tabindex="0" role="region" aria-label="Rookie class history"><table class="history"><thead><tr><th scope="col">Class</th><th scope="col">Positions drafted</th>' + (P ? '<th scope="col">Leading scorer</th><th scope="col">Best value (computed)</th><th scope="col" class="right">Still rostered</th>' : "") + "</tr></thead><tbody>" +
      years.map(y => {
        const ps = D.drafts[y].picks;
        let extra = "";
        if (P) {
          const t = topScorer(ps), b = bestValue(ps);
          extra = "<td>" + full(t) + '<span class="manager">' + fmt(t.pts) + " pts</span></td><td>" + (b ? full(b) + '<span class="manager">Pick ' + code(b.round, b.slot) + " · #" + b.rank + " in points</span>" : "—") + '</td><td class="right">' + ps.filter(p => p.now).length + " / " + ps.length + "</td>";
        }
        return '<tr><th scope="row"><button type="button" data-action="history" data-value="' + y + '" style="min-height:44px;min-width:44px;text-decoration:underline;text-underline-offset:4px;font-weight:700">' + y + "</button></th><td>" + distribution(ps) + "</td>" + extra + "</tr>";
      }).join("") + "</tbody></table></div>" +
      (P ? '<p class="sub">Points are league-scored NFL regular-season points from each draft year through the available 2026 games, for the player regardless of fantasy team. Best value = draft position minus rank by points in the same class.</p>' : "");
  }

  function dialog() { return $("#nutDraftDialog"); }
  function openDialog(title, body, small) {
    const d = dialog();
    d.className = small ? "small" : "";
    d.innerHTML = '<div class="dialoghead"><h2 id="nutDraftDialogTitle">' + title + '</h2><button type="button" class="close" data-action="close" aria-label="Close">×</button></div>' + body;
    if (!d.open) d.showModal();
    d.scrollTop = 0;
    return d;
  }
  function showPlayer(y, n) {
    const dr = D.drafts[y]; if (!dr) return;
    const p = dr.picks.find(x => x.n === n); if (!p) return;
    const traded = p.orig !== p.owner;
    let body = "<p>" + posBadge(p) + " &nbsp; Current NFL: " + esc(p.nfl) + " · At draft: " + esc(p.draftNfl) + "</p><p>" + y + " draft · Pick " + code(p.round, p.slot) + " (#" + p.n + ' overall)<br><b style="color:var(--ink)">' + name(p.owner) + "</b>" + (traded ? via(p.orig, p.owner) : "") + "</p>";
    const gy = gradesFor(y);
    const gpk = gy && gy.byPick ? gy.byPick[p.n] : null;
    if (gpk && gpk.available) body += '<p>Slot-relative grade: ' + gradeChip(gpk.letter) + ' <span class="mutedtext">Value rank #' + gpk.achievedRank + " of " + gpk.poolSize + " in the " + y + " class</span></p>";
    if (D.pointsReady && p.pts != null) {
      body += '<div class="kpis"><div class="kpi"><small>Points since drafted</small><b>' + pts(p.pts) + '</b></div><div class="kpi"><small>Games</small><b>' + p.gp + '</b></div><div class="kpi"><small>Points rank in class</small><b>#' + p.rank + "</b></div></div>" +
        '<table class="detailtable"><thead><tr><th>Season</th><th class="right">Games</th><th class="right">Points</th></tr></thead><tbody>' + Object.entries(p.seasons).map(([s, v]) => "<tr><td>" + s + (s === "2026" ? " (in progress)" : "") + '</td><td class="right">' + v.gp + '</td><td class="right">' + pts(v.pts) + "</td></tr>").join("") + "</tbody></table>" +
        '<p>Current league roster: <b style="color:var(--ink)">' + (p.now ? name(p.now) : "Not rostered") + "</b></p>";
    }
    openDialog(full(p), body, true);
  }

  function recapProduction(y) {
    const dr = D.drafts[y];
    if (!dr || !D.pointsReady) return "<p>Points since being drafted are not available right now.</p>";
    const ps = dr.picks, mine = ps.filter(p => p.owner === state.me);
    const top = topScorer(ps), b = bestValue(ps);
    const rows = teamsFirst().map(i => {
      const tp = ps.filter(p => p.owner === i), v = bestValue(tp) || topScorer(tp);
      return '<tr class="' + (i === state.me ? "mine" : "") + '"><td>' + name(i) + you(i) + '</td><td class="right">' + tp.length + "</td><td>" + (v ? full(v) : "—") + '</td><td class="right">' + fmt(tp.reduce((a, p) => a + p.pts, 0)) + "</td></tr>";
    }).join("");
    return "<p>" + (dr.type === "snake" ? "The inaugural startup draft: " + dr.rounds + " rounds, snake order." : "Four-round linear rookie draft.") + " " + name(ps[0].owner) + " made the first selection, " + full(ps[0]) + ". " + ps.filter(p => p.owner !== p.orig).length + " of " + ps.length + " picks were used by a different team than the original slot owner.</p>" +
      '<div class="kpis"><div class="kpi"><small>Leading scorer</small><b style="font-size:16px">' + full(top) + "</b><small>" + fmt(top.pts) + ' pts</small></div><div class="kpi"><small>Best value (computed)</small><b style="font-size:16px">' + (b ? full(b) : "—") + "</b><small>" + (b ? "Pick #" + b.n + " → points #" + b.rank : "") + '</small></div>' + (state.me == null
        ? '<div class="kpi"><small>All teams</small><b>' + ps.length + "</b><small>picks · " + fmt(ps.reduce((a, p) => a + p.pts, 0)) + " pts</small></div>"
        : '<div class="kpi"><small>' + short(state.me) + "</small><b>" + mine.length + "</b><small>picks · " + fmt(mine.reduce((a, p) => a + p.pts, 0)) + " pts</small></div>") + "</div>" +
      (state.me == null ? "" :
      "<h3>" + name(state.me) + ' selections</h3><div class="detailscroll"><table class="detailtable"><thead><tr><th>Pick</th><th>Player</th><th class="right">Points</th><th class="right">Rank</th></tr></thead><tbody>' +
      (mine.map(p => '<tr class="mine"><td>' + code(p.round, p.slot) + "</td><td>" + full(p) + " " + posBadge(p) + via(p.orig, p.owner) + '</td><td class="right">' + fmt(p.pts) + '</td><td class="right">#' + p.rank + "</td></tr>").join("") || '<tr><td colspan="4">No picks in this draft.</td></tr>') + "</tbody></table></div>") +
      '<h3 style="margin-top:20px">Team totals</h3><div class="detailscroll"><table class="detailtable"><thead><tr><th>Team</th><th class="right">Picks</th><th>Best value / top scorer</th><th class="right">Points</th></tr></thead><tbody>' + rows + "</tbody></table></div>" +
      "<p>Computed from league-scored NFL regular-season points, starting with the draft year. Rank gain = draft position − position when ranked by points within the same draft. This differs from the slot-relative grades above.</p>";
  }

  function showRecap(y) {
    const teams = gradeTeams(y);
    const v = buildOverallVerdict(y);
    let rows = "";
    if (teams) {
      const ids = teamsFirst().filter(i => teams[i]);
      rows = ids.map(i => {
        const t = teams[i];
        const so = shortOpinion(t);
        const historical = t.team && t.team.trim() !== team(i).name;
        return '<tr class="' + (i === state.me ? "mine" : "") + '">' +
          '<th scope="row" class="gteam"><span class="gteaminner">' + gradeChip(t.letter) + '<span><span class="teamname">' + name(i) + you(i) + "</span>" +
          '<span class="manager">' + esc(t.manager) + (historical ? " · then " + esc(t.team) : "") + "</span></span></span></th>" +
          '<td class="gopinion" data-label="Summary"><span class="opiniontext">' + esc(so) + "</span>" +
          (so !== t.narrative ? '<details class="fullexp"><summary>Full team summary</summary><p>' + esc(t.narrative) + "</p></details>" : "") + "</td>" +
          '<td class="gbest" data-label="Best pick">' + gradedPick(t.best) + "</td>" +
          '<td class="greach" data-label="Biggest reach">' + (t.reach ? gradedPick(t.reach) : '<span class="mutedtext">' + (t.letter ? "No major reach" : "—") + "</span>") + "</td></tr>";
      }).join("");
    }
    const body = '<div class="recaptop"><div class="segment recapyears" role="group" aria-label="Recap year">' +
      [2026, 2025, 2024, 2023].map(n => '<button type="button" data-recap="' + n + '" aria-pressed="' + (n === y) + '">' + n + "</button>").join("") +
      '</div><span class="sub" style="margin:0">' + (y === 2023 ? "Startup draft · Grades cover rounds 1–4 (48 picks)" : "Rookie draft · Grades cover all 48 picks") + "</span></div>" +
      '<div class="verdict' + (v ? " written" : "") + '"><div><div class="caption">Overall ' + y + " draft verdict" + (v ? " · average grade " + esc(v.avgLetter) : "") + "</div>" +
      "<p>" + (v ? esc(v.text) : "Grading against live player data…") + "</p></div></div>" +
      '<div class="gradetablehead"><h3>Team grades</h3><span>Slot-relative grades, calculated from live Sleeper data</span></div>' +
      (teams ? '<table class="gradetable"><colgroup><col class="gc1"><col class="gc2"><col class="gc3"><col class="gc4"></colgroup><thead><tr><th scope="col">Grade and team</th><th scope="col">Summary</th><th scope="col">Best pick</th><th scope="col">Biggest reach</th></tr></thead><tbody>' + rows + "</tbody></table>" : loading("Grading against live player data…")) +
      '<details class="grademethod"><summary>How these grades are calculated</summary><div class="detailsbody"><p>Each pick is graded relative to the other picks in the same draft class, using age and Sleeper’s live player-relevance ranking alongside positional scarcity. Team grades weight earlier rounds more heavily. The team summaries are generated from that data by fixed templates, not written by AI.</p><p>Best pick is the team’s highest-rated player under that method. A biggest reach appears only when the method identifies one. The overall verdict is also assembled by fixed templates from these grades.' + (y === 2023 ? " The 2023 startup lasted 38 rounds, but the grades cover only its first four rounds." : "") + "</p></div></details>" +
      (D.pointsReady ? '<details class="grademethod"><summary>Points since being drafted (computed)</summary>' + recapProduction(y) + "</details>" : "") +
      '<button type="button" class="readbtn recapbottom" data-action="recapboard" data-value="' + y + '">View ' + y + ' draft board <span>→</span></button>';
    const d = openDialog(y + " draft recap", body);
    d.classList.add("recapdialog");
    d.querySelector(".dialoghead").insertAdjacentHTML("beforebegin", '<div class="sheethandle" aria-hidden="true"></div>');
  }

  function renderAll() {
    refreshTeams();
    renderToolbar(); renderHub(); renderOrder(); renderOwned(); renderBoard(); renderRecaps(); renderHistory();
  }
  function jump(id) { const el = document.getElementById(id); if (el) el.scrollIntoView({ behavior: "auto", block: "start" }); }

  // ------------------------------------------------------------------
  // Events (scoped to the draft page and its dialog)
  // ------------------------------------------------------------------
  document.addEventListener("click", e => {
    const b = e.target.closest && e.target.closest("button"); if (!b) return;
    if (!b.closest("#nutDraft") && !b.closest("#nutDraftDialog")) return;
    if (b.dataset.player) { const [y, n] = b.dataset.player.split(":").map(Number); showPlayer(y, n); return; }
    if (b.dataset.recap) { showRecap(Number(b.dataset.recap)); return; }
    const a = b.dataset.action, v = b.dataset.value; if (!a) return;
    if (a === "close") dialog().close();
    if (a === "jump") jump(v);
    if (a === "order") { state.orderRound = Number(v); renderOrder(); }
    if (a === "away") { state.showAway = v === "1"; renderOwned(); }
    if (a === "year") { state.year = Number(v); state.limit = 4; renderBoard(); }
    if (a === "view") { state.view = v; renderBoard(); }
    if (a === "allowned") { state.allOwned = !state.allOwned; renderOwned(); const x = document.querySelector('[data-action=allowned]'); if (x) x.focus({ preventScroll: true }); }
    if (a === "more") { state.limit += 6; renderBoardContent(); }
    if (a === "history" || a === "recapboard") {
      if (dialog().open) dialog().close();
      state.year = Number(v); state.q = ""; state.pos = "all"; state.limit = 4; renderBoard(); jump("ndBoards");
    }
    if (["order", "away", "year", "view"].indexOf(a) >= 0) {
      const x = document.querySelector('[data-action="' + a + '"][data-value="' + v + '"]');
      if (x) x.focus({ preventScroll: true });
    }
  });
  document.addEventListener("input", e => { if (e.target.id === "ndBoardSearch") { state.q = e.target.value; renderBoardContent(); } });
  document.addEventListener("change", e => {
    if (e.target.id === "ndPosFilter") { state.pos = e.target.value; renderBoardContent(); }
    if (e.target.id === "ndTeamSelect") { state.me = e.target.value === "" ? null : Number(e.target.value); state.meChosen = true; renderAll(); }
  });

  // ------------------------------------------------------------------
  // Boot + data loading
  // ------------------------------------------------------------------
  function mount() {
    const page = document.getElementById("ds-page-draft");
    if (!page || document.getElementById("nutDraft")) return;
    const root = document.createElement("div");
    root.id = "nutDraft";
    root.innerHTML =
      '<div class="nd-toolbar"><label for="ndTeamSelect">Highlight a team</label><select id="ndTeamSelect" aria-label="Highlight a team"><option value="">All teams</option></select></div>' +
      '<div class="content">' +
      '<section id="ndHub" class="panel hub" aria-label="Next draft"></section>' +
      '<section id="ndOrder"><div class="panel" id="ndOrderBody"></div></section>' +
      '<section id="ndOwned"><div class="panel" id="ndOwnedBody"></div></section>' +
      '<section id="ndBoards"><div class="panel" id="ndBoardBody"></div></section>' +
      '<section id="ndRecaps"><div class="sectionhead"><div><h2>Draft recaps</h2><p>Slot-relative team grades and summaries, plus an overall verdict for each draft.</p></div><span class="swipehint">Swipe for earlier drafts →</span></div><div class="recaps" id="ndRecapCards"></div></section>' +
      '<section id="ndHistory"><div class="panel"><div class="sectionhead"><div><h2>Rookie class history</h2><p>2024–2026 rookie drafts. The 2023 startup is available separately in Past draft boards.</p></div></div><div id="ndHistoryBody"></div></div></section>' +
      '<section class="panel" id="ndNotes"><details><summary>About the draft order, values, and grades</summary><div class="detailsbody">' +
      "<p><b>Next draft:</b> Draft date TBD. The commissioner will announce the date. The 2027 draft is a four-round linear rookie draft with a 90-second pick timer, per the league constitution.</p>" +
      "<p><b>Draft order:</b> Article VI gives slots 1–6 to the Loser bracket, starting with its winner, and slots 7–12 to the Championship bracket, starting with its sixth-place team. The champion picks 12th. Slots still being decided are projected from the Week 17 placement games, assuming the team with the better record (then more points) wins. If a pick was traded, the team that owns it uses it.</p>" +
      "<p><b>Pick values:</b> dynasty pick values from Stats Guy Fantasy through the league’s trade-value model, on a 0–10,000 scale. Projected 2027 values blend 90% of the projected slot value with 10% of that round’s mid-round value; set slots use their exact slot value. Later years use the mid-round value.</p>" +
      "<p><b>Grades:</b> the slot-relative grades and team summaries are the same ones calculated on this page before, from Sleeper’s live player data.</p>" +
      "</div></details></section></div>";
    const head = page.querySelector(".ds-page-head");
    if (head && head.nextSibling) page.insertBefore(root, head.nextSibling); else page.appendChild(root);
    const dlg = document.createElement("dialog");
    dlg.id = "nutDraftDialog";
    dlg.setAttribute("aria-labelledby", "nutDraftDialogTitle");
    dlg.addEventListener("click", e => { if (e.target === dlg) dlg.close(); });
    document.body.appendChild(dlg);
    if (head) {
      const h = head.querySelector("h2"); if (h) h.textContent = "Draft";
      const p = head.querySelector("p"); if (p) p.textContent = "The next rookie draft, projected order, owned picks, past draft boards, and draft grades.";
      const eb = head.querySelector(".ds-eyebrow"); if (eb) eb.textContent = "Rookie & Startup History";
    }
  }

  async function loadFuture() {
    try {
      const lid = LEAGUES[2026];
      const [rosters, wb, lb] = await Promise.all([
        getJson(API + "/league/" + lid + "/rosters"),
        getJson(API + "/league/" + lid + "/winners_bracket"),
        getJson(API + "/league/" + lid + "/losers_bracket")
      ]);
      D.currentRosters = {};
      rosters.forEach(r => { D.currentRosters[r.roster_id] = r; });
      D.order = buildOrder(D.currentRosters, wb, lb);
      const core = (window.NutRecords && window.NutRecords.NutArchive) ? await window.NutRecords.NutArchive.loadCore() : null;
      if (!core || !window.NutDynasty) throw new Error("dynasty model unavailable");
      if (!core.players || !Object.keys(core.players).length) {
        try { await window.NutRecords.NutArchive.ensurePlayers(); } catch (_) {}
      }
      const ctx = await window.NutDynasty.loadDynasty(core);
      D.valuesLabel = (ctx.market && ctx.market.label) || "Stats Guy Fantasy";
      D.valuesAsOf = ctx.market && ctx.market.asOf;
      const picks = valuePicks(ctx, D.order);
      if (!picks) throw new Error("pick ownership unavailable");
      D.future = picks;
      if (!D.players && core.players) D.players = core.players;
    } catch (e) {
      D.futureFailed = true;
      D.errors.push(String(e && e.message || e));
    }
    renderHub(); renderOrder(); renderOwned();
  }

  async function loadBoards() {
    try {
      if (!D.players) {
        try {
          if (typeof getAllPlayers === "function") D.players = await getAllPlayers();
        } catch (_) {}
        if (!D.players) D.players = await getJson(API + "/players/nfl").catch(() => ({}));
      }
      const years = [2026, 2025, 2024, 2023];
      const res = await Promise.all(years.map(y => loadDraftYear(y).catch(e => { D.errors.push(String(e)); return null; })));
      res.forEach(dr => { if (dr) D.drafts[dr.year] = dr; });
      if (!Object.keys(D.drafts).length) D.draftsFailed = true;
      if (!D.drafts[state.year]) state.year = Number(Object.keys(D.drafts)[0]) || 2026;
    } catch (e) {
      D.draftsFailed = true;
    }
    renderBoard(); renderRecaps(); renderHistory();
    loadPoints();
  }

  async function loadPoints() {
    try {
      const years = [2023, 2024, 2025, 2026];
      const res = await Promise.all(years.map(y => Promise.all([
        getJson(API + "/stats/nfl/regular/" + y),
        getJson(API + "/league/" + LEAGUES[y]).catch(() => null)
      ])));
      years.forEach((y, i) => { D.stats[y] = res[i][0] || {}; D.scoring[y] = (res[i][1] && res[i][1].scoring_settings) || {}; });
      if (!D.currentRosters) {
        const rs = await getJson(API + "/league/" + LEAGUES[2026] + "/rosters");
        D.currentRosters = {}; rs.forEach(r => { D.currentRosters[r.roster_id] = r; });
      }
      if (years.some(y => !Object.keys(D.scoring[y]).length)) return;
      D.pointsReady = true;
      computePoints();
      renderBoard(); renderHistory();
    } catch (e) { /* points are optional; leave them out */ }
  }

  function hookGrades() {
    try {
      if (typeof renderDraftSummary === "function" && !renderDraftSummary.__nutDraft) {
        const orig = renderDraftSummary;
        const wrapped = function () { const r = orig.apply(this, arguments); try { renderRecaps(); } catch (_) {} return r; };
        wrapped.__nutDraft = true;
        renderDraftSummary = wrapped;
      }
    } catch (_) {}
  }

  function start() {
    mount();
    hookGrades();
    renderAll();
    loadFuture();
    loadBoards();
    // Team names arrive from Sleeper after first paint.
    let n = 0;
    const t = setInterval(() => { n++; refreshTeams(); if (n === 3 || n === 8) renderAll(); if (n > 12) clearInterval(t); }, 1500);
    mq.addEventListener("change", () => { renderOwned(); renderBoardContent(); });
  }

  window.NutDraftPage = { state, D, buildOverallVerdict, gradeTeams, renderAll };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
