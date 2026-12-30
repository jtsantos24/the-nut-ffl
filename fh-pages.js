/* ==========================================================================
   THE NUT FFL — EXTENDED PAGES (Awards, Timeline, Players, Props, Lineup,
   Waivers, Trades, Global Rank, Playoff History, All-Time Transactions)
   Powered by live Sleeper 2023–2026 archive via window.NutRecords.NutArchive.
   ========================================================================== */
(function () {
  "use strict";

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function fmt(v, d) {
    if (v == null || !isFinite(v)) return "—";
    return Number(v).toLocaleString("en-US", { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 });
  }
  function fmtSigned(v, d) {
    if (v == null || !isFinite(v)) return "—";
    return (v > 0 ? "+" : (v < 0 ? "−" : "")) + fmt(Math.abs(v), d == null ? 1 : d);
  }
  function getNR() { return window.NutRecords; }

  // =========================================================================
  // 1. HISTORY > AWARDS (Awards Gallery + 10-Trophy Season Recap)
  // =========================================================================
  let selectedRecapSeason = null;

  function computeSeasonAwards(core, txData, s) {
    const NR = getNR();
    const rosters = s.rosters;
    const st = {};
    Object.values(rosters).forEach(r => {
      st[r.ownerId] = {
        ownerId: r.ownerId, rosterId: r.rosterId, username: r.username, teamName: r.teamName,
        w: 0, l: 0, t: 0, pts: 0, oppPts: 0, apW: 0, apL: 0, apT: 0, expWins: 0,
        startedPts: 0, optimalPts: 0, benchLeft: 0, games: 0
      };
    });

    const playerSeasonPts = {}; // pid -> { pid, info, pts, ownerId }
    const bigWeeks = [];
    let biggestWin = null, closestGame = null;
    const startedByOwner = {};

    s.weeks.forEach(wk => {
      if (!wk.isReg) return;
      const scores = wk.entries.map(e => ({
        rosterId: e.roster_id, ownerId: (rosters[e.roster_id] || {}).ownerId, pts: Number(e.points || 0)
      })).filter(x => x.ownerId && x.pts > 0);
      if (!scores.length) return;

      scores.forEach(a => {
        let apw = 0, apl = 0, apt = 0;
        scores.forEach(b => {
          if (b.ownerId === a.ownerId) return;
          if (a.pts > b.pts) apw++; else if (a.pts < b.pts) apl++; else apt++;
        });
        const o = st[a.ownerId];
        if (o) {
          o.apW += apw; o.apL += apl; o.apT += apt;
          o.expWins += scores.length > 1 ? (apw + 0.5 * apt) / (scores.length - 1) : 0.5;
        }
        bigWeeks.push({ ownerId: a.ownerId, username: (o || {}).username || a.ownerId, week: wk.week, pts: a.pts });
      });

      wk.games.forEach(g => {
        const a = st[g.aOwnerId], b = st[g.bOwnerId];
        if (a && b) {
          a.games++; b.games++;
          a.pts += g.aPts; a.oppPts += g.bPts;
          b.pts += g.bPts; b.oppPts += g.aPts;
          if (g.aPts > g.bPts) { a.w++; b.l++; } else if (g.bPts > g.aPts) { b.w++; a.l++; } else { a.t++; b.t++; }
          const margin = Math.abs(g.aPts - g.bPts);
          const winA = g.aPts >= g.bPts;
          const desc = {
            week: wk.week, margin,
            winner: winA ? a.username : b.username, loser: winA ? b.username : a.username,
            wPts: winA ? g.aPts : g.bPts, lPts: winA ? g.bPts : g.aPts
          };
          if (!biggestWin || margin > biggestWin.margin) biggestWin = desc;
          if (margin > 0 && (!closestGame || margin < closestGame.margin)) closestGame = desc;
        }
      });

      wk.entries.forEach(e => {
        const r = rosters[e.roster_id];
        if (!r) return;
        const pPts = e.players_points || {};
        const starters = new Set(e.starters || []);
        const allPids = (e.players && e.players.length) ? e.players : Object.keys(pPts);
        allPids.forEach(pid => {
          if (!pid || pid === "0") return;
          const pts = Number(pPts[pid] || 0);
          if (!playerSeasonPts[pid]) playerSeasonPts[pid] = { pid, info: NR.getPlayerInfo(core.players, pid), pts: 0, ownerId: r.ownerId };
          playerSeasonPts[pid].pts += pts;
          if (starters.has(pid)) {
            const k = r.ownerId + "_" + pid;
            (startedByOwner[k] = startedByOwner[k] || []).push({ week: wk.week, pts });
          }
        });
        const startedPts = Number(e.points || 0);
        if (startedPts > 0 && allPids.length >= s.starterSlots.length) {
          const rPlayers = allPids.map(pid => {
            const info = NR.getPlayerInfo(core.players, pid);
            return { id: pid, posList: info.posList, pts: Number(pPts[pid] || 0) };
          });
          const opt = NR.computeOptimalLineup(s.starterSlots, rPlayers);
          const optPts = Math.max(startedPts, opt.optimalPts);
          const o = st[r.ownerId];
          if (o) {
            o.startedPts += startedPts;
            o.optimalPts += optPts;
            o.benchLeft += Math.max(0, optPts - startedPts);
          }
        }
      });
    });

    // GM of the Year: starter points gained from in-season pickups
    const gmByOwner = {};
    const topPickups = [];
    const sTxs = (txData && txData.bySeason && txData.bySeason[s.season]) || [];
    sTxs.forEach(tx => {
      if (tx.type !== "waiver" && tx.type !== "free_agent") return;
      const adds = tx.adds || {};
      Object.keys(adds).forEach(pid => {
        const rid = adds[pid];
        const r = rosters[rid];
        if (!r) return;
        const arr = (startedByOwner[r.ownerId + "_" + pid] || []).filter(x => x.week >= tx._week);
        const pts = arr.reduce((sum, x) => sum + x.pts, 0);
        if (!gmByOwner[r.ownerId]) gmByOwner[r.ownerId] = { ownerId: r.ownerId, username: r.username, pts: 0, count: 0 };
        if (pts > 0) {
          gmByOwner[r.ownerId].pts += pts;
          gmByOwner[r.ownerId].count++;
          topPickups.push({ player: NR.getPlayerInfo(core.players, pid).name, username: r.username, week: tx._week, pts });
        }
      });
    });

    const teamList = Object.values(st).filter(x => x.games > 0);
    const byRec = teamList.slice().sort((a, b) => (b.w + 0.5 * b.t) - (a.w + 0.5 * a.t) || b.pts - a.pts);
    const byPts = teamList.slice().sort((a, b) => b.pts - a.pts);
    const byCoach = teamList.slice().filter(x => x.optimalPts > 0).sort((a, b) => (b.startedPts / b.optimalPts) - (a.startedPts / a.optimalPts));
    const byLuck = teamList.slice().sort((a, b) => (b.w - b.expWins) - (a.w - a.expWins));
    const byBench = teamList.slice().sort((a, b) => b.benchLeft - a.benchLeft);
    const byGm = Object.values(gmByOwner).sort((a, b) => b.pts - a.pts);
    const byPlayer = Object.values(playerSeasonPts).sort((a, b) => b.pts - a.pts);

    const champR = s.champRosterId ? rosters[s.champRosterId] : null;
    const ruR = s.runnerUpRosterId ? rosters[s.runnerUpRosterId] : null;
    let champScore = null, ruScore = null;
    if (s.finalsMatch && champR && ruR) {
      const finalsWk = s.playoffStart + (s.finalsMatch.r || 1) - 1;
      const wkObj = s.weeks.find(w => w.week === finalsWk);
      if (wkObj) {
        const g = wkObj.games.find(x => (x.aRosterId === champR.rosterId && x.bRosterId === ruR.rosterId) || (x.bRosterId === champR.rosterId && x.aRosterId === ruR.rosterId));
        if (g) {
          champScore = g.aRosterId === champR.rosterId ? g.aPts : g.bPts;
          ruScore = g.aRosterId === ruR.rosterId ? g.aPts : g.bPts;
        }
      }
    }

    // Champion draft slot
    let champDraftPos = null;
    if (champR && s.drafts.length && s.drafts[0].draft && s.drafts[0].draft.slot_to_roster_id) {
      const slots = s.drafts[0].draft.slot_to_roster_id;
      Object.keys(slots).forEach(sl => { if (slots[sl] === champR.rosterId) champDraftPos = Number(sl); });
    }

    return {
      season: s.season,
      completed: !!(champR && ruR),
      champion: champR,
      runnerUp: ruR,
      runnerUpStats: ruR ? st[ruR.ownerId] : null,
      champScore, ruScore, champDraftPos,
      bestReg: byRec[0],
      scoringTitle: byPts[0],
      gm: byGm[0] || null,
      coach: byCoach[0] || null,
      player: byPlayer[0] || null,
      luckiest: byLuck[0] || null,
      hardestLuck: byLuck[byLuck.length - 1] || null,
      mostBenched: byBench[0] || null,
      lastPlace: byRec[byRec.length - 1] || null,
      topPickups: topPickups.sort((a, b) => b.pts - a.pts).slice(0, 5),
      bigWeeks: bigWeeks.sort((a, b) => b.pts - a.pts).slice(0, 5),
      biggestWin, closestGame,
      standings: byRec
    };
  }

  async function renderAwardsPage() {
    const mount = document.getElementById("dsAwardsMount");
    if (!mount || !getNR()) return;
    const NR = getNR();

    if (!NR.NutArchive.core || !NR.NutArchive.txData) {
      mount.innerHTML = '<article class="ds-card" style="text-align:center;padding:30px"><div class="ds-eyebrow">Honors &amp; Hardware</div><h3 class="ds-serif" style="color:#fff">Computing 2023–2026 Season Awards &amp; Recaps…</h3></article>';
    }

    const core = await NR.NutArchive.loadCore();
    await NR.NutArchive.ensurePlayers();
    const txData = await NR.NutArchive.loadTransactions();

    const seasonsDesc = core.seasons.slice().reverse();
    const awardsBySeason = seasonsDesc.map(s => computeSeasonAwards(core, txData, s));

    // Title count per manager up to each season
    const titleCounts = {};
    core.seasons.forEach(s => {
      if (s.champRosterId && s.rosters[s.champRosterId]) {
        const oid = s.rosters[s.champRosterId].ownerId;
        titleCounts[oid] = (titleCounts[oid] || 0) + 1;
      }
    });

    const ord = n => n === 1 ? "1st" : (n === 2 ? "2nd" : (n === 3 ? "3rd" : n + "th"));

    // Gallery cards
    const galleryHtml = awardsBySeason.map(a => {
      const champTitle = a.completed
        ? '<div class="ds-aw-champ">' +
            '<img src="championship-trophy.webp" alt="Champion Trophy" class="ds-aw-trophy">' +
            '<div>' +
              '<div class="ds-eyebrow" style="margin:0">' + a.season + ' LEAGUE CHAMPION · ' + ord(titleCounts[a.champion.ownerId] || 1).toUpperCase() + ' TITLE</div>' +
              '<h3 class="ds-serif" style="font-size:24px;margin:4px 0 2px;color:#fff">' + esc(a.champion.username) + '</h3>' +
              '<div style="color:var(--ds-gold);font-weight:700">' + esc(a.champion.teamName) + '</div>' +
              '<div style="color:var(--ds-slate);font-size:13px;margin-top:4px">' +
                (a.champScore != null ? (fmt(a.champScore, 1) + ' – ' + fmt(a.ruScore, 1) + ' def. ' + esc(a.runnerUp.username)) : ('def. ' + esc(a.runnerUp.username))) +
                (a.champDraftPos ? (' · Drafted ' + ord(a.champDraftPos)) : '') +
              '</div>' +
            '</div>' +
          '</div>'
        : '<div class="ds-aw-champ">' +
            '<img src="championship-trophy.webp" alt="2026 Chase" class="ds-aw-trophy">' +
            '<div>' +
              '<div class="ds-eyebrow" style="margin:0">' + a.season + ' SEASON · IN PROGRESS / PLAYOFFS</div>' +
              '<h3 class="ds-serif" style="font-size:24px;margin:4px 0 2px;color:#fff">' + (a.bestReg ? esc(a.bestReg.username) + ' (#1 Seed)' : '2026 Chase') + '</h3>' +
              '<div style="color:var(--ds-slate);font-size:13px">Championship not finalized yet — live regular-season awards calculated below.</div>' +
            '</div>' +
          '</div>';

      const plaques = [
        { lbl: "GM of the Year", val: a.gm ? a.gm.username : "—", sub: a.gm ? ("+" + fmt(a.gm.pts, 1) + " starter pts · " + a.gm.count + " pickups") : "" },
        { lbl: "Coach of the Year", val: a.coach ? a.coach.username : "—", sub: a.coach ? (fmt((a.coach.startedPts / a.coach.optimalPts) * 100, 1) + "% optimal · " + a.coach.w + "-" + a.coach.l) : "" },
        { lbl: "Player of the Year", val: a.player ? a.player.info.name : "—", sub: a.player ? (fmt(a.player.pts, 1) + " pts (" + a.player.info.pos + ")") : "" },
        { lbl: "Last Place", val: a.lastPlace ? a.lastPlace.teamName : "—", sub: a.lastPlace ? (a.lastPlace.username + " · " + a.lastPlace.w + "-" + a.lastPlace.l) : "" }
      ].map(p =>
        '<div class="ds-aw-plaque"><span>' + p.lbl + '</span><b>' + esc(p.val) + '</b><small>' + esc(p.sub) + '</small></div>'
      ).join("");

      const isOpen = selectedRecapSeason === a.season;
      return '<article class="ds-card ds-aw-banner">' +
        champTitle +
        '<div class="ds-aw-plaques">' + plaques + '</div>' +
        '<div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap">' +
          '<button type="button" class="ds-btn ' + (isOpen ? 'gold' : 'emerald') + '" data-aw-recap="' + a.season + '">' +
            (isOpen ? 'Hide ' + a.season + ' Season Recap' : 'Open ' + a.season + ' Season Recap (10 Trophies) →') +
          '</button>' +
          '<button type="button" class="ds-btn ghost" data-nav-records="1">Record Book →</button>' +
        '</div>' +
      '</article>';
    }).join("");

    // Detailed 10-Trophy Season Recap panel
    let recapHtml = "";
    const active = awardsBySeason.find(x => x.season === selectedRecapSeason) || awardsBySeason[0];
    if (selectedRecapSeason && active) {
      const trophies = [
        { name: "Runner-Up", who: active.runnerUp ? active.runnerUp.username : "TBD", val: active.runnerUpStats ? (active.runnerUpStats.w + "-" + active.runnerUpStats.l) : "—" },
        { name: "Best Regular Season", who: active.bestReg ? active.bestReg.username : "—", val: active.bestReg ? (active.bestReg.w + "-" + active.bestReg.l) : "—" },
        { name: "Scoring Title", who: active.scoringTitle ? active.scoringTitle.username : "—", val: active.scoringTitle ? (fmt(active.scoringTitle.pts, 0) + " pts") : "—" },
        { name: "GM of the Year", who: active.gm ? active.gm.username : "—", val: active.gm ? (fmt(active.gm.pts, 1) + " pts (" + active.gm.count + " pickups)") : "—" },
        { name: "Coach of the Year", who: active.coach ? active.coach.username : "—", val: active.coach ? (fmt((active.coach.startedPts / active.coach.optimalPts) * 100, 1) + "% optimal") : "—" },
        { name: "Player of the Year", who: active.player ? active.player.info.name : "—", val: active.player ? (fmt(active.player.pts, 1) + " pts") : "—" },
        { name: "Luckiest Manager", who: active.luckiest ? active.luckiest.username : "—", val: active.luckiest ? (fmtSigned(active.luckiest.w - active.luckiest.expWins, 1) + " wins") : "—" },
        { name: "Most Points Benched", who: active.mostBenched ? active.mostBenched.username : "—", val: active.mostBenched ? (fmt(active.mostBenched.benchLeft, 0) + " pts") : "—" },
        { name: "Hardest Luck", who: active.hardestLuck ? active.hardestLuck.username : "—", val: active.hardestLuck ? (fmtSigned(active.hardestLuck.w - active.hardestLuck.expWins, 1) + " wins") : "—" },
        { name: "Last Place", who: active.lastPlace ? active.lastPlace.username : "—", val: active.lastPlace ? (active.lastPlace.w + "-" + active.lastPlace.l) : "—" }
      ];

      recapHtml =
        '<article class="ds-card" style="margin-top:16px;border-color:rgba(245,158,11,0.45)">' +
          '<div class="ds-chead"><div><div class="ds-eyebrow" style="margin:0">' + active.season + ' SEASON RECAP</div><h3 class="ds-serif" style="font-size:22px;margin:2px 0 0;color:#fff">All 10 Season Trophies &amp; Highlights</h3></div><span class="ds-badge gold">' + active.season + '</span></div>' +
          '<div class="ds-aw-trophy-grid">' +
            trophies.map(t => '<div class="ds-aw-tcard"><span>' + t.name + '</span><b>' + esc(t.who) + '</b><small>' + esc(t.val) + '</small></div>').join("") +
          '</div>' +
          '<div class="ds-grid-2" style="margin-top:16px">' +
            '<div class="ds-subcard"><h4 style="margin:0 0 10px;color:#fff">Top-Scoring Pickups</h4>' +
              (active.topPickups.map(p => '<div class="ds-kv-row"><span><b>' + esc(p.player) + '</b> · ' + esc(p.username) + ' (W' + p.week + ')</span><b style="color:var(--ds-emerald)">+' + fmt(p.pts, 1) + '</b></div>').join("") || '<p style="color:var(--ds-slate)">No data</p>') +
            '</div>' +
            '<div class="ds-subcard"><h4 style="margin:0 0 10px;color:#fff">Biggest Weeks &amp; The Race</h4>' +
              (active.biggestWin ? '<div class="ds-kv-row"><span>Biggest Win (W' + active.biggestWin.week + ')</span><b>' + esc(active.biggestWin.winner) + ' +' + fmt(active.biggestWin.margin, 1) + '</b></div>' : '') +
              (active.closestGame ? '<div class="ds-kv-row"><span>Closest Game (W' + active.closestGame.week + ')</span><b>' + esc(active.closestGame.winner) + ' +' + fmt(active.closestGame.margin, 2) + '</b></div>' : '') +
              active.bigWeeks.slice(0, 3).map(bw => '<div class="ds-kv-row"><span>High Week (W' + bw.week + ') · ' + esc(bw.username) + '</span><b style="color:var(--ds-gold)">' + fmt(bw.pts, 1) + '</b></div>').join("") +
            '</div>' +
          '</div>' +
          '<div style="margin-top:16px;overflow-x:auto"><h4 style="margin:0 0 8px;color:#fff">Every Team&rsquo;s ' + active.season + ' Season</h4>' +
            '<table class="ds-table"><thead><tr><th>#</th><th>Manager</th><th>Record</th><th>PF</th><th>All-Play</th><th>Luck</th><th>Coach %</th></tr></thead><tbody>' +
            active.standings.map((t, i) => '<tr><td>' + (i + 1) + '</td><td><b>' + esc(t.username) + '</b><br><small style="color:var(--ds-slate)">' + esc(t.teamName) + '</small></td><td>' + t.w + '-' + t.l + '</td><td>' + fmt(t.pts, 1) + '</td><td>' + t.apW + '-' + t.apL + '</td><td>' + fmtSigned(t.w - t.expWins, 1) + '</td><td>' + (t.optimalPts ? fmt((t.startedPts / t.optimalPts) * 100, 1) + '%' : '—') + '</td></tr>').join("") +
            '</tbody></table></div>' +
        '</article>';
    }

    mount.innerHTML = '<div class="ds-aw-gallery">' + galleryHtml + '</div>' + recapHtml;

    mount.querySelectorAll("[data-nav-records]").forEach(btn => btn.addEventListener("click", () => window.dsNavigate && window.dsNavigate("records")));
    mount.querySelectorAll("[data-aw-recap]").forEach(btn => {
      btn.addEventListener("click", () => {
        const yr = Number(btn.dataset.awRecap);
        selectedRecapSeason = selectedRecapSeason === yr ? null : yr;
        renderAwardsPage();
      });
    });
  }

  // =========================================================================
  // 2. HISTORY > TIMELINE (All 5 FantasyHoff Event Types Computed from Sleeper)
  // =========================================================================
  function countSlots(arr) {
    const m = {};
    (arr || []).forEach(p => { m[p] = (m[p] || 0) + 1; });
    return m;
  }

  function diffSlots(prevArr, curArr) {
    const a = countSlots(prevArr), b = countSlots(curArr);
    const keys = Array.from(new Set([...Object.keys(a), ...Object.keys(b)]));
    const diffs = [];
    const pretty = k => k === "BN" ? "Bench" : (k === "FLEX" ? "Flex" : k);
    keys.forEach(k => {
      const va = a[k] || 0, vb = b[k] || 0;
      if (va === vb) return;
      if (va === 0) diffs.push(pretty(k) + " added (" + vb + ")");
      else if (vb === 0) diffs.push(pretty(k) + " removed");
      else diffs.push(pretty(k) + " " + va + " → " + vb);
    });
    return diffs;
  }

  async function renderTimelinePage() {
    const mount = document.getElementById("dsTimelineMount");
    if (!mount || !getNR()) return;
    const NR = getNR();
    if (!NR.NutArchive.core) {
      mount.innerHTML = '<article class="ds-card" style="text-align:center;padding:24px"><div class="ds-eyebrow">League Timeline</div><p style="color:var(--ds-slate);margin:0">Loading 2023–2026 Sleeper history…</p></article>';
    }
    const core = await NR.NutArchive.loadCore();
    const seasonsAsc = core.seasons; // 2023 -> 2026
    const timelineBlocks = [];

    seasonsAsc.forEach((s, idx) => {
      const events = [];
      const prev = idx > 0 ? seasonsAsc[idx - 1] : null;

      // Champion event
      if (s.champRosterId && s.rosters[s.champRosterId]) {
        const ch = s.rosters[s.champRosterId];
        events.push({ type: "title", badge: "Champion", icon: "🏆", text: ch.username + " took the title", sub: ch.teamName + (s.runnerUpRosterId && s.rosters[s.runnerUpRosterId] ? (" · def. " + s.rosters[s.runnerUpRosterId].username) : "") });
      }

      // Manager joins & departures
      if (prev) {
        const prevOwners = new Set(Object.values(prev.rosters).map(r => r.ownerId));
        const curOwners = new Set(Object.values(s.rosters).map(r => r.ownerId));
        Object.values(s.rosters).forEach(r => {
          if (!prevOwners.has(r.ownerId)) {
            events.push({ type: "new", badge: "New manager", icon: "➕", text: "New manager: " + r.username, sub: "Joined the league (" + r.teamName + ")" });
          }
        });
        Object.values(prev.rosters).forEach(r => {
          if (!curOwners.has(r.ownerId)) {
            events.push({ type: "departed", badge: "Departed", icon: "👋", text: "Departed: " + r.username, sub: "Left after the " + prev.season + " season" });
          }
        });

        // Roster slot changes
        const slotDiffs = diffSlots(prev.league.roster_positions, s.league.roster_positions);
        if (slotDiffs.length) {
          events.push({ type: "slots", badge: "Roster slots changed", icon: "⚙️", text: "Roster slots changed", sub: slotDiffs.join("; ") });
        }
      } else {
        events.push({ type: "founded", badge: "Founded", icon: "🏛️", text: "Founded on Sleeper", sub: (s.league.total_rosters || 12) + " franchises · Inaugural dynasty draft" });
      }

      timelineBlocks.push({ season: s.season, teams: s.league.total_rosters || 12, events });
    });

    // Newest season first
    timelineBlocks.reverse();

    mount.innerHTML = '<div class="ds-tl-list">' + timelineBlocks.map(b =>
      '<article class="ds-card ds-tl-season">' +
        '<div class="ds-chead"><div><h3 class="ds-serif" style="font-size:24px;margin:0;color:#fff">' + b.season + ' Season</h3></div><span class="ds-badge gold">Sleeper · ' + b.teams + ' teams</span></div>' +
        '<div class="ds-tl-events">' +
          b.events.map(ev =>
            '<div class="ds-tl-ev">' +
              '<span class="ds-tl-ico">' + ev.icon + '</span>' +
              '<div><div class="ds-tl-ev-title"><b>' + esc(ev.text) + '</b> <span class="ds-badge">' + esc(ev.badge) + '</span></div>' +
              '<div class="ds-tl-ev-sub">' + esc(ev.sub) + '</div></div>' +
            '</div>'
          ).join("") +
        '</div>' +
      '</article>'
    ).join("") + '</div>';
  }

  // =========================================================================
  // 3. SEASON > PLAYOFFS HISTORY SUB-TAB (2023–2026)
  // =========================================================================
  async function renderPlayoffsHistory() {
    const mount = document.getElementById("dsPlayoffsHistoryMount");
    if (!mount || !getNR()) return;
    const core = await getNR().NutArchive.loadCore();
    const seasonsDesc = core.seasons.slice().reverse();

    mount.innerHTML = seasonsDesc.map(s => {
      const champ = s.champRosterId ? s.rosters[s.champRosterId] : null;
      const ru = s.runnerUpRosterId ? s.rosters[s.runnerUpRosterId] : null;
      const wGames = (s.winnersBracket || []).map(m => {
        const t1 = s.rosters[m.t1], t2 = s.rosters[m.t2], w = s.rosters[m.w];
        const rName = m.p === 1 ? "Championship" : (m.r === 1 ? "Quarterfinal" : (m.r === 2 ? "Semifinal" : "Round " + m.r));
        return '<div class="ds-kv-row"><span><span class="ds-badge">' + rName + '</span> ' + esc(t1 ? t1.username : "TBD") + ' vs ' + esc(t2 ? t2.username : "TBD") + '</span><b style="color:var(--ds-emerald)">' + esc(w ? (w.username + " won") : "Pending") + '</b></div>';
      }).join("");
      return '<article class="ds-card" style="margin-bottom:14px">' +
        '<div class="ds-chead"><div><div class="ds-eyebrow" style="margin:0">' + s.season + ' POSTSEASON</div><h3 class="ds-serif" style="margin:2px 0 0;color:#fff">' +
          (champ ? ('🏆 ' + esc(champ.username) + ' (' + esc(champ.teamName) + ')') : (s.season + ' Playoffs')) +
        '</h3></div>' + (ru ? '<span class="ds-badge gold">def. ' + esc(ru.username) + '</span>' : '<span class="ds-badge">In Progress</span>') + '</div>' +
        (wGames || '<p style="color:var(--ds-slate);margin:0">No bracket matches recorded.</p>') +
      '</article>';
    }).join("");
  }

  // =========================================================================
  // 4. MOVES > PLAYERS (Search, Hall of Famers, Player of the Day, Best of Wk, One-Week Wonders)
  // =========================================================================
  let playerSearchQuery = "";
  async function renderPlayersPage() {
    const mount = document.getElementById("dsPlayersMount");
    if (!mount || !getNR()) return;
    const NR = getNR();
    if (!NR.NutArchive.core) {
      mount.innerHTML = '<article class="ds-card" style="text-align:center;padding:28px"><h3 class="ds-serif" style="color:#fff">Loading League Player Archive…</h3></article>';
    }
    const core = await NR.NutArchive.loadCore();
    await NR.NutArchive.ensurePlayers();

    const careerMap = {};
    const latestSeason = core.seasons[core.seasons.length - 1];
    const latestWeek = latestSeason.weeks[latestSeason.weeks.length - 1];
    const latestWeekBest = [];
    const oneWeekWonders = [];

    core.seasons.forEach(s => {
      s.weeks.forEach(wk => {
        wk.entries.forEach(e => {
          const r = s.rosters[e.roster_id];
          if (!r) return;
          const pPts = e.players_points || {};
          const starters = new Set(e.starters || []);
          Object.keys(pPts).forEach(pid => {
            const pts = Number(pPts[pid] || 0);
            if (!careerMap[pid]) careerMap[pid] = { pid, info: NR.getPlayerInfo(core.players, pid), pts: 0, starts: 0, games: 0, maxPts: 0, maxCtx: "", latestOwner: r.username };
            const c = careerMap[pid];
            c.pts += pts; c.games++;
            if (starters.has(pid)) c.starts++;
            c.latestOwner = r.username;
            if (pts > c.maxPts) { c.maxPts = pts; c.maxCtx = s.season + " W" + wk.week + " (" + r.username + ")"; }
            if (s === latestSeason && wk === latestWeek && pts > 0) {
              latestWeekBest.push({ pid, info: c.info, pts, owner: r.username, started: starters.has(pid) });
            }
          });
        });
      });
    });

    const allPlayers = Object.values(careerMap);
    allPlayers.forEach(p => {
      const avg = p.games > 0 ? p.pts / p.games : 0;
      if (p.games >= 5 && p.maxPts >= 28 && avg > 0) {
        oneWeekWonders.push({ info: p.info, maxPts: p.maxPts, avg, spike: p.maxPts - avg, ctx: p.maxCtx });
      }
    });

    const hof = allPlayers.slice().sort((a, b) => b.pts - a.pts).slice(0, 12);
    latestWeekBest.sort((a, b) => b.pts - a.pts);
    oneWeekWonders.sort((a, b) => b.spike - a.spike);

    // Deterministic Player of the Day
    const dayIdx = Math.floor(Date.now() / 86400000) % Math.max(1, hof.length);
    const potd = hof[dayIdx] || allPlayers[0];

    const q = playerSearchQuery.trim().toLowerCase();
    const searchHits = q ? allPlayers.filter(p => p.info.name.toLowerCase().includes(q) || p.info.pos.toLowerCase().includes(q) || p.latestOwner.toLowerCase().includes(q)).sort((a, b) => b.pts - a.pts).slice(0, 20) : [];

    mount.innerHTML =
      '<article class="ds-card" style="margin-bottom:16px">' +
        '<div class="ds-rb-cover-actions">' +
          '<input type="search" id="dsPlayerSearch" class="ds-rb-search" placeholder="Find a player by name, position, or manager…" value="' + esc(playerSearchQuery) + '">' +
        '</div>' +
        (q ? ('<div style="margin-top:12px">' + (searchHits.length
          ? searchHits.map(p => '<div class="ds-kv-row"><span><b>' + esc(p.info.name) + '</b> <span class="ds-badge">' + esc(p.info.pos) + '</span> · ' + esc(p.latestOwner) + '</span><b>' + fmt(p.pts, 1) + ' pts (' + p.starts + ' starts)</b></div>').join("")
          : '<p style="color:var(--ds-slate);margin:0">No rostered players matched "' + esc(playerSearchQuery) + '".</p>') + '</div>') : '') +
      '</article>' +
      (potd ? '<article class="ds-card" style="margin-bottom:16px;border-color:rgba(16,185,129,0.4)">' +
        '<div class="ds-eyebrow">PLAYER OF THE DAY</div>' +
        '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px">' +
          '<div><h3 class="ds-serif" style="font-size:24px;margin:2px 0;color:#fff">' + esc(potd.info.name) + ' <span class="ds-badge gold">' + esc(potd.info.pos) + '</span></h3><p style="color:var(--ds-slate);margin:0">Latest manager: ' + esc(potd.latestOwner) + ' · Career High: ' + fmt(potd.maxPts, 1) + ' (' + esc(potd.maxCtx) + ')</p></div>' +
          '<div style="text-align:right"><div style="font-size:26px;font-weight:800;color:var(--ds-emerald)">' + fmt(potd.pts, 1) + ' pts</div><small style="color:var(--ds-slate)">' + potd.starts + ' league starts</small></div>' +
        '</div>' +
      '</article>' : '') +
      '<div class="ds-grid-2">' +
        '<article class="ds-card"><div class="ds-chead"><h3>Your Hall of Famers</h3><span class="ds-badge gold">All-Time</span></div>' +
          hof.slice(0, 10).map((p, i) => '<div class="ds-kv-row"><span><b>' + (i + 1) + '. ' + esc(p.info.name) + '</b> <span class="ds-badge">' + esc(p.info.pos) + '</span></span><b>' + fmt(p.pts, 1) + ' pts</b></div>').join("") +
        '</article>' +
        '<article class="ds-card"><div class="ds-chead"><h3>Best of Week ' + (latestWeek ? latestWeek.week : '16') + '</h3><span class="ds-badge emerald">' + latestSeason.season + '</span></div>' +
          latestWeekBest.slice(0, 10).map((p, i) => '<div class="ds-kv-row"><span><b>' + (i + 1) + '. ' + esc(p.info.name) + '</b> (' + esc(p.owner) + ')</span><b style="color:var(--ds-emerald)">' + fmt(p.pts, 1) + '</b></div>').join("") +
        '</article>' +
      '</div>' +
      '<article class="ds-card" style="margin-top:16px"><div class="ds-chead"><h3>One-Week Wonders</h3><span class="ds-badge">Biggest Spikes vs Avg</span></div>' +
        '<div class="ds-rb-grid">' + oneWeekWonders.slice(0, 8).map(w =>
          '<div class="ds-subcard"><b>' + esc(w.info.name) + ' <span class="ds-badge">' + esc(w.info.pos) + '</span></b><div style="font-size:20px;font-weight:800;color:var(--ds-gold);margin:4px 0">' + fmt(w.maxPts, 1) + ' pts</div><small style="color:var(--ds-slate)">+' + fmt(w.spike, 1) + ' over ' + fmt(w.avg, 1) + ' avg · ' + esc(w.ctx) + '</small></div>'
        ).join("") + '</div>' +
      '</article>';

    const inp = document.getElementById("dsPlayerSearch");
    if (inp) {
      inp.addEventListener("input", e => {
        playerSearchQuery = e.target.value;
        renderPlayersPage();
        const a = document.getElementById("dsPlayerSearch");
        if (a) { a.focus(); a.setSelectionRange(a.value.length, a.value.length); }
      });
    }
  }

  // =========================================================================
  // 5. SEASON > PROPS (Focus Mode 10-Prop Weekly Board from Sleeper Matchups)
  // =========================================================================
  let propIdx = 0;
  let propWeek = null;
  const propPicks = {};

  async function renderPropsPage() {
    const mount = document.getElementById("dsPropsMount");
    if (!mount || !getNR()) return;
    const core = await getNR().NutArchive.loadCore();
    const s = core.seasons[core.seasons.length - 1];
    if (!propWeek || !s.weeks.find(w => w.week === propWeek)) {
      propWeek = s.weeks[s.weeks.length - 1].week;
    }
    const wk = s.weeks.find(w => w.week === propWeek) || s.weeks[s.weeks.length - 1];

    // Build 10 props from real Sleeper matchups in this week
    const props = [];
    wk.games.forEach((g, i) => {
      const na = (s.rosters[g.aRosterId] || {}).username || "Team A";
      const nb = (s.rosters[g.bRosterId] || {}).username || "Team B";
      const winA = g.aPts >= g.bPts;
      props.push({
        id: "w" + wk.week + "_m" + i,
        q: "Matchup Winner: " + na + " vs " + nb,
        choices: [na, nb],
        result: (winA ? na : nb) + " (" + fmt(g.aPts, 1) + " – " + fmt(g.bPts, 1) + ")"
      });
    });
    const scores = wk.entries.map(e => ({ name: (s.rosters[e.roster_id] || {}).username || "Team", pts: Number(e.points || 0) })).filter(x => x.pts > 0).sort((a, b) => b.pts - a.pts);
    const high = scores[0], low = scores[scores.length - 1];
    const totalPts = scores.reduce((sum, x) => sum + x.pts, 0);
    const avgPts = scores.length ? totalPts / scores.length : 180;
    props.push({ id: "w" + wk.week + "_hi", q: "Will the Week " + wk.week + " High Scorer top 230 points?", choices: ["Over 230 pts", "Under 230 pts"], result: high ? (high.name + " scored " + fmt(high.pts, 1) + " pts") : "—" });
    props.push({ id: "w" + wk.week + "_lo", q: "Will the Week " + wk.week + " Low Scorer stay above 135 points?", choices: ["Yes (135+)", "No (Under 135)"], result: low ? (low.name + " scored " + fmt(low.pts, 1) + " pts") : "—" });
    props.push({ id: "w" + wk.week + "_avg", q: "League Average Score Over/Under 185.0 pts?", choices: ["Over 185.0", "Under 185.0"], result: "Actual avg: " + fmt(avgPts, 1) + " pts" });
    props.push({ id: "w" + wk.week + "_blow", q: "Will any Week " + wk.week + " game be decided by 50+ points?", choices: ["Yes (50+ blowout)", "No (All under 50)"], result: wk.games.some(g => Math.abs(g.aPts - g.bPts) >= 50) ? "Yes — blowout occurred" : "No — widest margin under 50" });

    const list = props.slice(0, 10);
    if (propIdx >= list.length) propIdx = 0;
    const cur = list[propIdx];
    const chosen = propPicks[cur.id];

    mount.innerHTML =
      '<article class="ds-card">' +
        '<div class="ds-chead">' +
          '<div><div class="ds-eyebrow" style="margin:0">FOCUS MODE · ' + s.season + ' PROPS BOARD</div><h3 class="ds-serif" style="margin:2px 0 0;color:#fff">Week ' + wk.week + ' League Props</h3></div>' +
          '<select id="dsPropWeekSel" class="ds-select">' + s.weeks.slice().reverse().map(w => '<option value="' + w.week + '"' + (w.week === wk.week ? ' selected' : '') + '>Week ' + w.week + '</option>').join("") + '</select>' +
        '</div>' +
        '<div class="ds-prop-jumps">' + list.map((p, i) => '<button type="button" class="ds-prop-jbtn' + (i === propIdx ? ' active' : '') + (propPicks[p.id] ? ' picked' : '') + '" data-prop-i="' + i + '">' + (i + 1) + '</button>').join("") + '</div>' +
        '<div class="ds-subcard" style="margin-top:14px">' +
          '<div class="ds-eyebrow">PROP ' + (propIdx + 1) + ' OF ' + list.length + '</div>' +
          '<h4 class="ds-serif" style="font-size:20px;margin:4px 0 14px;color:#fff">' + esc(cur.q) + '</h4>' +
          '<div style="display:flex;gap:10px;flex-wrap:wrap">' +
            cur.choices.map(c => '<button type="button" class="ds-btn ' + (chosen === c ? 'emerald' : 'ghost') + '" data-prop-pick="' + esc(c) + '">' + esc(c) + '</button>').join("") +
          '</div>' +
          '<div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--ds-line);color:var(--ds-gold);font-size:13px"><b>Sleeper Final:</b> ' + esc(cur.result) + '</div>' +
        '</div>' +
        '<div class="ds-rb-pager" style="margin-top:14px">' +
          '<button type="button" class="ds-btn ghost" id="dsPropPrev"' + (propIdx === 0 ? ' disabled' : '') + '>← Previous</button>' +
          '<span class="ds-badge">' + (propIdx + 1) + ' / ' + list.length + '</span>' +
          '<button type="button" class="ds-btn emerald" id="dsPropNext"' + (propIdx === list.length - 1 ? ' disabled' : '') + '>Next →</button>' +
        '</div>' +
      '</article>';

    document.getElementById("dsPropWeekSel")?.addEventListener("change", e => { propWeek = Number(e.target.value); propIdx = 0; renderPropsPage(); });
    document.getElementById("dsPropPrev")?.addEventListener("click", () => { if (propIdx > 0) { propIdx--; renderPropsPage(); } });
    document.getElementById("dsPropNext")?.addEventListener("click", () => { if (propIdx < list.length - 1) { propIdx++; renderPropsPage(); } });
    mount.querySelectorAll("[data-prop-i]").forEach(b => b.addEventListener("click", () => { propIdx = Number(b.dataset.propI); renderPropsPage(); }));
    mount.querySelectorAll("[data-prop-pick]").forEach(b => b.addEventListener("click", () => { propPicks[cur.id] = b.dataset.propPick; renderPropsPage(); }));
  }

  // =========================================================================
  // 6. MY TEAM > LINEUP (Lineup Optimizer / Weekly Audit)
  // =========================================================================
  let lineupOwnerId = null;
  let lineupWeekNum = null;

  async function renderLineupPage() {
    const mount = document.getElementById("dsLineupMount");
    if (!mount || !getNR()) return;
    const NR = getNR();
    const core = await NR.NutArchive.loadCore();
    await NR.NutArchive.ensurePlayers();
    const s = core.seasons[core.seasons.length - 1];
    const rosterList = Object.values(s.rosters);
    if (!lineupOwnerId || !rosterList.find(r => r.ownerId === lineupOwnerId)) {
      lineupOwnerId = rosterList[0].ownerId;
    }
    if (!lineupWeekNum || !s.weeks.find(w => w.week === lineupWeekNum)) {
      lineupWeekNum = s.weeks[s.weeks.length - 1].week;
    }
    const wk = s.weeks.find(w => w.week === lineupWeekNum) || s.weeks[s.weeks.length - 1];
    const roster = rosterList.find(r => r.ownerId === lineupOwnerId) || rosterList[0];
    const entry = wk.entries.find(e => e.roster_id === roster.rosterId);
    const pPts = (entry && entry.players_points) || {};
    const starters = (entry && entry.starters) || [];
    const starterSet = new Set(starters);
    const allPids = (entry && entry.players && entry.players.length) ? entry.players : Object.keys(pPts);

    const rosterPlayers = allPids.map(pid => {
      const info = NR.getPlayerInfo(core.players, pid);
      return { id: pid, name: info.name, pos: info.pos, posList: info.posList, pts: Number(pPts[pid] || 0), started: starterSet.has(pid) };
    });
    const opt = NR.computeOptimalLineup(s.starterSlots, rosterPlayers);
    const optIds = new Set(opt.chosen.map(c => c.player.id));
    const startedPts = entry ? Number(entry.points || 0) : 0;
    const optPts = Math.max(startedPts, opt.optimalPts);
    const eff = optPts > 0 ? (startedPts / optPts) * 100 : 100;

    const startRows = starters.map((pid, idx) => {
      const info = NR.getPlayerInfo(core.players, pid);
      const pts = Number(pPts[pid] || 0);
      const call = optIds.has(pid) ? '<span class="ds-badge emerald">Optimal</span>' : '<span class="ds-badge gold">Swap</span>';
      return '<tr><td><span class="ds-badge">' + esc(s.starterSlots[idx] || "START") + '</span></td><td><b>' + esc(info.name) + '</b></td><td>' + esc(info.pos) + '</td><td><b>' + fmt(pts, 1) + '</b></td><td>' + call + '</td></tr>';
    }).join("");

    const benchRows = rosterPlayers.filter(p => !p.started).sort((a, b) => b.pts - a.pts).map(p => {
      const call = optIds.has(p.id) ? '<span class="ds-badge gold">Should Start</span>' : '<span class="ds-badge">Bench</span>';
      return '<tr><td><b>' + esc(p.name) + '</b></td><td>' + esc(p.pos) + '</td><td>' + fmt(p.pts, 1) + '</td><td>' + call + '</td></tr>';
    }).join("");

    mount.innerHTML =
      '<article class="ds-card" style="margin-bottom:16px">' +
        '<div class="ds-rb-filters">' +
          '<label class="ds-rb-f"><span>Manager</span><select id="dsLineupMgr">' + rosterList.map(r => '<option value="' + esc(r.ownerId) + '"' + (r.ownerId === lineupOwnerId ? ' selected' : '') + '>' + esc(r.username) + '</option>').join("") + '</select></label>' +
          '<label class="ds-rb-f"><span>2026 Week</span><select id="dsLineupWk">' + s.weeks.slice().reverse().map(w => '<option value="' + w.week + '"' + (w.week === wk.week ? ' selected' : '') + '>Week ' + w.week + '</option>').join("") + '</select></label>' +
        '</div>' +
        '<div class="ds-kpi-strip" style="margin-top:14px">' +
          '<div class="ds-kpi"><span>Started Lineup</span><b>' + fmt(startedPts, 1) + '</b></div>' +
          '<div class="ds-kpi"><span>Optimal Legal</span><b style="color:var(--ds-emerald)">' + fmt(optPts, 1) + '</b></div>' +
          '<div class="ds-kpi"><span>Left on Bench</span><b style="color:var(--ds-gold)">' + fmt(Math.max(0, optPts - startedPts), 1) + '</b></div>' +
          '<div class="ds-kpi"><span>Efficiency</span><b>' + fmt(eff, 1) + '%</b></div>' +
        '</div>' +
      '</article>' +
      '<div class="ds-grid-2">' +
        '<article class="ds-card" style="overflow-x:auto"><div class="ds-chead"><h3>Starting Lineup</h3><span class="ds-badge emerald">' + starters.length + ' slots</span></div>' +
          '<table class="ds-table"><thead><tr><th>Slot</th><th>Player</th><th>Pos</th><th>Pts</th><th>Call</th></tr></thead><tbody>' + startRows + '</tbody></table>' +
        '</article>' +
        '<article class="ds-card" style="overflow-x:auto"><div class="ds-chead"><h3>Bench</h3><span class="ds-badge">' + rosterPlayers.filter(p => !p.started).length + ' players</span></div>' +
          '<table class="ds-table"><thead><tr><th>Player</th><th>Pos</th><th>Pts</th><th>Call</th></tr></thead><tbody>' + benchRows + '</tbody></table>' +
        '</article>' +
      '</div>';

    document.getElementById("dsLineupMgr")?.addEventListener("change", e => { lineupOwnerId = e.target.value; renderLineupPage(); });
    document.getElementById("dsLineupWk")?.addEventListener("change", e => { lineupWeekNum = Number(e.target.value); renderLineupPage(); });
  }

  // =========================================================================
  // 7. MY TEAM > WAIVERS (Waiver Wire by Position + FAAB Remaining)
  // =========================================================================
  let waiverPos = "RB";

  async function renderWaiversPage() {
    const mount = document.getElementById("dsWaiversMount");
    if (!mount || !getNR()) return;
    const NR = getNR();
    const core = await NR.NutArchive.loadCore();
    await NR.NutArchive.ensurePlayers();
    const txData = await NR.NutArchive.loadTransactions();
    const s = core.seasons[core.seasons.length - 1];

    // FAAB budgets from Sleeper roster settings
    const faabBudget = (s.league.settings && s.league.settings.waiver_budget) || 1000;
    const budgets = Object.values(s.rosters).map(r => {
      const used = Number((r.settings && r.settings.waiver_budget_used) || 0);
      return { username: r.username, teamName: r.teamName, rem: Math.max(0, faabBudget - used), used };
    }).sort((a, b) => b.rem - a.rem);

    // Recent 2026 waiver/FA pickups grouped by position with starter points returned
    const pickupsByPos = { RB: [], QB: [], WR: [], TE: [], LB: [], DB: [], DL: [] };
    const sTxs = (txData.bySeason && txData.bySeason[s.season]) || [];
    const seen = new Set();
    sTxs.slice().reverse().forEach(tx => {
      if (tx.type !== "waiver" && tx.type !== "free_agent") return;
      const adds = tx.adds || {};
      const bid = Number((tx.settings && tx.settings.waiver_bid) || 0);
      Object.keys(adds).forEach(pid => {
        if (seen.has(pid)) return;
        seen.add(pid);
        const info = NR.getPlayerInfo(core.players, pid);
        if (!pickupsByPos[info.pos]) return;
        const r = s.rosters[adds[pid]];
        pickupsByPos[info.pos].push({
          name: info.name, pos: info.pos, team: info.team,
          manager: r ? r.username : "—", week: tx._week, bid
        });
      });
    });

    const posTabs = ["RB", "QB", "WR", "TE", "LB", "DB", "DL"].map(p =>
      '<button type="button" class="ds-rb-chtab' + (waiverPos === p ? ' active' : '') + '" data-wpos="' + p + '">' + p + ' (' + pickupsByPos[p].length + ')</button>'
    ).join("");

    const rows = (pickupsByPos[waiverPos] || []).slice(0, 15).map(x =>
      '<tr><td><b>' + esc(x.name) + '</b> <small style="color:var(--ds-slate)">' + esc(x.team) + '</small></td><td>' + esc(x.manager) + '</td><td>W' + x.week + '</td><td>' + (x.bid ? ('$' + x.bid) : 'FA') + '</td></tr>'
    ).join("");

    mount.innerHTML =
      '<div class="ds-grid-2">' +
        '<article class="ds-card" style="overflow-x:auto">' +
          '<div class="ds-chead"><h3>2026 Waiver Wire by Position</h3><span class="ds-badge emerald">' + waiverPos + '</span></div>' +
          '<div class="ds-rb-chtabs" style="margin-bottom:12px">' + posTabs + '</div>' +
          '<table class="ds-table"><thead><tr><th>Player</th><th>Claimed By</th><th>Week</th><th>Bid</th></tr></thead><tbody>' +
            (rows || '<tr><td colspan="4" style="color:var(--ds-slate)">No recent ' + waiverPos + ' claims.</td></tr>') +
          '</tbody></table>' +
        '</article>' +
        '<article class="ds-card" style="overflow-x:auto">' +
          '<div class="ds-chead"><h3>Sleeper FAAB Remaining</h3><span class="ds-badge gold">2026</span></div>' +
          '<table class="ds-table"><thead><tr><th>Manager</th><th>Remaining</th><th>Spent</th></tr></thead><tbody>' +
            budgets.map(b => '<tr><td><b>' + esc(b.username) + '</b></td><td style="color:var(--ds-emerald)"><b>$' + fmt(b.rem) + '</b></td><td>$' + fmt(b.used) + '</td></tr>').join("") +
          '</tbody></table>' +
        '</article>' +
      '</div>';

    mount.querySelectorAll("[data-wpos]").forEach(b => b.addEventListener("click", () => { waiverPos = b.dataset.wpos; renderWaiversPage(); }));
  }

  // =========================================================================
  // 8. MY TEAM > TRADES (Trade Ideas Builder + Trade Values)
  // =========================================================================
  let tradeTab = "ideas";
  let tradeMgrA = null, tradeMgrB = null;
  const tradeGive = new Set(), tradeGet = new Set();
  // "weighted" = preview weighted PPG 2024–26 (formula under review); "total26" = old 2026 season total
  let tradeMetric = "weighted";
  let tvData = null;        // seasonsData from NutTradeValues
  let tvState = "idle";     // idle | loading | ready | error
  let tvError = "";

  const TV_LABEL = "Preview: weighted PPG 2024–26 (formula under review)";

  function tvStartLoad(core) {
    if (tvState !== "idle" || !window.NutTradeValues) return;
    tvState = "loading";
    window.NutTradeValues.loadSeasonsData(core).then(d => {
      tvData = d; tvState = "ready";
    }).catch(err => {
      tvState = "error"; tvError = String((err && err.message) || err);
      tradeMetric = "total26";
    }).then(() => {
      const page = document.getElementById("ds-page-trades");
      if (page && page.classList.contains("active")) renderTradesPage();
    });
  }

  function tvValue(pid) {
    if (!tvData || !window.NutTradeValues) return null;
    return window.NutTradeValues.computePlayerValue(pid, tvData);
  }

  function tvBreakdownTitle(res) {
    if (!res || res.value == null) return "No NFL games played 2024–26";
    return res.seasons.map(r => r.season + ": " + (r.ppg == null ? "no games" :
      fmt(r.ppg, 1) + " PPG (" + fmt(r.pts, 1) + " pts / " + r.gp + " GP, weight " + Math.round(r.usedWeight * 100) + "%)")).join(" · ");
  }

  function tvControlsHtml() {
    const ready = tvState === "ready";
    const status = tvState === "loading" || tvState === "idle"
      ? '<span class="tv-status" role="status">Loading 2024–26 NFL stats…</span>'
      : tvState === "error"
        ? '<span class="tv-status tv-err" role="status">Career stats unavailable, showing 2026 totals.</span>'
        : (tvData && tvData.errors && tvData.errors.length ? '<span class="tv-status tv-err">Some seasons failed to load: ' + esc(tvData.errors.join("; ")) + '</span>' : '');
    return '<article class="ds-card tv-controls" style="margin-bottom:14px">' +
      '<div class="tv-controls-row">' +
        '<div><div class="tv-label">' + esc(TV_LABEL) + '</div>' + status + '</div>' +
        '<div class="tv-toggle" role="group" aria-label="Value shown">' +
          '<button type="button" class="ds-rb-chtab' + (tradeMetric === "weighted" ? ' active' : '') + '" data-tvmetric="weighted"' + (ready ? '' : ' disabled') + '>Weighted PPG 2024–26</button>' +
          '<button type="button" class="ds-rb-chtab' + (tradeMetric === "total26" ? ' active' : '') + '" data-tvmetric="total26">2026 Total</button>' +
        '</div>' +
      '</div>' +
      '<details class="tv-how"><summary>How it\'s calculated</summary>' +
        '<p>Each NFL game is scored with this league\'s own scoring settings (including IDP) from Sleeper\'s NFL stats, so a player\'s value does not depend on whether he was on a league roster. ' +
        'For each season (2026, 2025, 2024) we divide his league points by the games he actually played. ' +
        'The seasons are blended <b>2026 × 50% + 2025 × 30% + 2024 × 20%</b>. If a player has no games in a season (for example a rookie), the weights are rescaled across the seasons he did play. ' +
        'A game counts as played when Sleeper lists games played (gp) for that week; weeks where he was only active or off a roster do not count. ' +
        'Regular-season NFL weeks 1–18 are included. The <b>2026 Total</b> column is the old value: his total 2026 points while on a league roster.</p>' +
        '<p class="tv-note">This formula is a preview and still under review.</p>' +
      '</details>' +
    '</article>';
  }

  async function renderTradesPage() {
    const mount = document.getElementById("dsTradesMount");
    if (!mount || !getNR()) return;
    const NR = getNR();
    const core = await NR.NutArchive.loadCore();
    await NR.NutArchive.ensurePlayers();
    const txData = await NR.NutArchive.loadTransactions();
    const s = core.seasons[core.seasons.length - 1];
    const rosterList = Object.values(s.rosters);
    tvStartLoad(core);

    if (!tradeMgrA) tradeMgrA = rosterList[0].ownerId;
    if (!tradeMgrB || tradeMgrB === tradeMgrA) tradeMgrB = (rosterList[1] || rosterList[0]).ownerId;

    // Compute 2026 season points per player as live value proxy (kept for comparison)
    const pts26 = {};
    s.weeks.forEach(wk => {
      wk.entries.forEach(e => {
        const mp = e.players_points || {};
        Object.keys(mp).forEach(pid => { pts26[pid] = (pts26[pid] || 0) + Number(mp[pid] || 0); });
      });
    });

    const useWeighted = tradeMetric === "weighted" && tvState === "ready";
    const loadingWeighted = tradeMetric === "weighted" && (tvState === "loading" || tvState === "idle");
    // Primary metric used for sorting and builder sums
    const metricOf = pid => {
      if (!useWeighted) return pts26[pid] || 0;
      const r = tvValue(pid);
      return r && r.value != null ? r.value : -1; // players with no games sort last
    };
    const wText = pid => {
      if (loadingWeighted) return "…";
      const r = tvValue(pid);
      return r && r.value != null ? fmt(r.value, 1) : "—";
    };
    const metricName = useWeighted ? "Weighted PPG" : "2026 Total";

    // Most traded players across 2023–2026
    const tradedCnt = {};
    txData.all.forEach(tx => {
      if (tx.type !== "trade") return;
      Object.keys(tx.adds || {}).forEach(pid => { tradedCnt[pid] = (tradedCnt[pid] || 0) + 1; });
    });
    const mostTraded = Object.keys(tradedCnt).map(pid => ({
      pid, info: NR.getPlayerInfo(core.players, pid), cnt: tradedCnt[pid], pts: pts26[pid] || 0
    })).sort((a, b) => b.cnt - a.cnt || b.pts - a.pts).slice(0, 12);

    let bodyHtml = "";
    if (tradeTab === "ideas") {
      const rA = rosterList.find(r => r.ownerId === tradeMgrA) || rosterList[0];
      const rB = rosterList.find(r => r.ownerId === tradeMgrB) || rosterList[1];
      const listRoster = (r, set, side) => (r.players || []).map(pid => ({ pid, info: NR.getPlayerInfo(core.players, pid), m: metricOf(pid), t26: pts26[pid] || 0 }))
        .sort((a, b) => b.m - a.m || b.t26 - a.t26).slice(0, 22)
        .map(p => {
          const res = tvData ? tvValue(p.pid) : null;
          const main = useWeighted ? wText(p.pid) : fmt(Math.round(p.t26), 0);
          const sub = useWeighted ? fmt(Math.round(p.t26), 0) + " '26" : wText(p.pid) + " PPG";
          return '<button type="button" class="ds-trade-pbtn' + (set.has(p.pid) ? ' active' : '') + '" data-tside="' + side + '" data-tpid="' + p.pid + '" title="' + esc(tvBreakdownTitle(res)) + '">' +
            '<span><b>' + esc(p.info.name) + '</b> <small>' + esc(p.info.pos) + '</small></span>' +
            '<span class="tv-vals"><b>' + main + (useWeighted ? ' <small>PPG</small>' : ' <small>val</small>') + '</b><small class="tv-sub">' + sub + '</small></span></button>';
        }).join("");

      let giveSum = 0, getSum = 0, give26 = 0, get26 = 0;
      const addVal = pid => { const m = metricOf(pid); return m < 0 ? 0 : m; };
      tradeGive.forEach(pid => { giveSum += addVal(pid); give26 += pts26[pid] || 0; });
      tradeGet.forEach(pid => { getSum += addVal(pid); get26 += pts26[pid] || 0; });
      const dec = useWeighted ? 1 : 0;
      const diff = getSum - giveSum;
      const diff26 = get26 - give26;
      const pend = loadingWeighted ? "…" : null;

      bodyHtml =
        '<article class="ds-card" style="margin-bottom:14px">' +
          '<div class="ds-rb-filters">' +
            '<label class="ds-rb-f"><span>Your Team</span><select id="dsTradeA">' + rosterList.map(r => '<option value="' + esc(r.ownerId) + '"' + (r.ownerId === tradeMgrA ? ' selected' : '') + '>' + esc(r.username) + '</option>').join("") + '</select></label>' +
            '<label class="ds-rb-f"><span>Trade Partner</span><select id="dsTradeB">' + rosterList.map(r => '<option value="' + esc(r.ownerId) + '"' + (r.ownerId === tradeMgrB ? ' selected' : '') + '>' + esc(r.username) + '</option>').join("") + '</select></label>' +
            '<button type="button" class="ds-btn ghost" id="dsTradeReset">Clear Selection</button>' +
          '</div>' +
          '<div class="ds-kpi-strip" style="margin-top:12px">' +
            '<div class="ds-kpi"><span>You Give (' + tradeGive.size + ') · ' + metricName + '</span><b>' + (pend || fmt(giveSum, dec)) + '</b><small class="tv-kpi-sub">2026 total: ' + fmt(Math.round(give26), 0) + '</small></div>' +
            '<div class="ds-kpi"><span>You Get (' + tradeGet.size + ') · ' + metricName + '</span><b style="color:var(--ds-emerald)">' + (pend || fmt(getSum, dec)) + '</b><small class="tv-kpi-sub">2026 total: ' + fmt(Math.round(get26), 0) + '</small></div>' +
            '<div class="ds-kpi"><span>Net · ' + metricName + '</span><b style="color:' + (diff >= 0 ? 'var(--ds-emerald)' : '#f87171') + '">' + (pend || fmtSigned(diff, dec)) + '</b><small class="tv-kpi-sub">2026 total net: ' + fmtSigned(Math.round(diff26), 0) + '</small></div>' +
          '</div>' +
          '<p class="tv-caption">Sorted by ' + metricName + '. Each player shows ' + (useWeighted ? 'weighted PPG with his 2026 total underneath' : 'his 2026 total with weighted PPG underneath') + '.</p>' +
        '</article>' +
        '<div class="ds-grid-2">' +
          '<article class="ds-card"><div class="ds-chead"><h3>You Give (' + esc(rA.username) + ')</h3></div><div class="ds-trade-plist">' + listRoster(rA, tradeGive, "give") + '</div></article>' +
          '<article class="ds-card"><div class="ds-chead"><h3>You Get (' + esc(rB.username) + ')</h3></div><div class="ds-trade-plist">' + listRoster(rB, tradeGet, "get") + '</div></article>' +
        '</div>';
    } else {
      const topByPos = {};
      ["QB", "RB", "WR", "TE", "LB", "DB", "DL"].forEach(pos => {
        topByPos[pos] = Object.keys(pts26).map(pid => ({ pid, info: NR.getPlayerInfo(core.players, pid), t26: pts26[pid], m: metricOf(pid) }))
          .filter(x => x.info.pos === pos).sort((a, b) => b.m - a.m || b.t26 - a.t26).slice(0, 6);
      });
      const head = '<div class="tv-row tv-head"><span># Player</span><span class="' + (useWeighted ? 'tv-primary' : '') + '">Wtd PPG</span><span class="' + (!useWeighted ? 'tv-primary' : '') + '">2026 Total</span></div>';
      bodyHtml =
        '<article class="ds-card" style="margin-bottom:16px"><div class="ds-chead"><h3>Most Traded in League History</h3><span class="ds-badge gold">2023–2026</span></div>' +
          '<div class="ds-rb-grid">' + mostTraded.map(m => '<div class="ds-subcard"><b>' + esc(m.info.name) + '</b> <span class="ds-badge">' + esc(m.info.pos) + '</span><div style="color:var(--ds-gold);font-weight:800;margin-top:4px">' + m.cnt + ' trades</div><div class="tv-sub">' + wText(m.pid) + ' wtd PPG · ' + fmt(m.pts, 1) + ' 2026 pts</div></div>').join("") + '</div>' +
        '</article>' +
        '<div class="ds-grid-2">' +
          Object.keys(topByPos).map(pos => '<article class="ds-card"><div class="ds-chead"><h3>' + pos + ' Trade Values</h3><span class="ds-badge">' + metricName + '</span></div>' + head +
            topByPos[pos].map((p, i) => {
              const res = tvData ? tvValue(p.pid) : null;
              return '<div class="tv-row" title="' + esc(tvBreakdownTitle(res)) + '"><span>' + (i + 1) + '. <b>' + esc(p.info.name) + '</b></span>' +
                '<span class="' + (useWeighted ? 'tv-primary' : 'tv-secondary') + '">' + wText(p.pid) + '</span>' +
                '<span class="' + (!useWeighted ? 'tv-primary' : 'tv-secondary') + '">' + fmt(p.t26, 1) + '</span></div>';
            }).join("") +
          '</article>').join("") +
        '</div>';
    }

    mount.innerHTML =
      '<div class="ds-rb-chtabs" style="margin-bottom:14px">' +
        '<button type="button" class="ds-rb-chtab' + (tradeTab === "ideas" ? ' active' : '') + '" data-trtab="ideas">Trade Ideas (Builder)</button>' +
        '<button type="button" class="ds-rb-chtab' + (tradeTab === "values" ? ' active' : '') + '" data-trtab="values">Trade Values &amp; Most Traded</button>' +
      '</div>' + tvControlsHtml() + bodyHtml;

    mount.querySelectorAll("[data-trtab]").forEach(b => b.addEventListener("click", () => { tradeTab = b.dataset.trtab; renderTradesPage(); }));
    mount.querySelectorAll("[data-tvmetric]").forEach(b => b.addEventListener("click", () => { tradeMetric = b.dataset.tvmetric; renderTradesPage(); }));
    document.getElementById("dsTradeA")?.addEventListener("change", e => { tradeMgrA = e.target.value; tradeGive.clear(); renderTradesPage(); });
    document.getElementById("dsTradeB")?.addEventListener("change", e => { tradeMgrB = e.target.value; tradeGet.clear(); renderTradesPage(); });
    document.getElementById("dsTradeReset")?.addEventListener("click", () => { tradeGive.clear(); tradeGet.clear(); renderTradesPage(); });
    mount.querySelectorAll("[data-tpid]").forEach(b => b.addEventListener("click", () => {
      const set = b.dataset.tside === "give" ? tradeGive : tradeGet;
      if (set.has(b.dataset.tpid)) set.delete(b.dataset.tpid); else set.add(b.dataset.tpid);
      renderTradesPage();
    }));
  }

  // =========================================================================
  // 9. HISTORY > GLOBAL RANK (Composite Manager Rating Across All 13 Managers)
  // =========================================================================
  async function renderGlobalRankPage() {
    const mount = document.getElementById("dsGlobalRankMount");
    if (!mount || !getNR()) return;
    const NR = getNR();
    if (!NR.NutArchive.core || !NR.NutArchive.txData) {
      mount.innerHTML = '<article class="ds-card" style="text-align:center;padding:28px"><h3 class="ds-serif" style="color:#fff">Calculating Composite Global Rank…</h3></article>';
    }
    const core = await NR.NutArchive.loadCore();
    await NR.NutArchive.ensurePlayers();
    const txData = await NR.NutArchive.loadTransactions();

    const fAll = { seasonMode: "all", manager: "all", stage: "all", position: "all" };
    const ch1 = NR.computeChapterData(core, txData, null, "I", fAll);
    const ch4 = NR.computeChapterData(core, txData, null, "IV", fAll);
    const ch6 = NR.computeChapterData(core, txData, null, "VI", fAll);

    function normScore(rows, ownerId) {
      if (!rows || !rows.length) return 50;
      const idx = rows.findIndex(r => r.ownerId === ownerId);
      if (idx < 0) return 50;
      return Math.round(100 - (idx / Math.max(1, rows.length - 1)) * 60);
    }

    const mgrRows = Object.values(core.managers).map(m => {
      const results = Math.round((normScore(ch1["career-wins"], m.ownerId) + normScore(ch1["career-allplay-wins"], m.ownerId) + normScore(ch1["career-points"], m.ownerId)) / 3);
      const startSit = normScore(ch4["lineup-efficiency"], m.ownerId);
      const moves = Math.round((normScore(ch6["front-waiver-value"], m.ownerId) + normScore(ch6["front-trade-value"], m.ownerId)) / 2);
      const draft = normScore(ch6["front-best-drafter"], m.ownerId);
      const score = Math.round(0.40 * results + 0.20 * startSit + 0.20 * moves + 0.20 * draft);
      const tier = score >= 85 ? "Hall of Fame" : (score >= 75 ? "All-Pro" : (score >= 65 ? "Starter" : "Practice Squad"));
      return { ownerId: m.ownerId, username: m.username, seasons: m.seasons.length, score, tier, results, startSit, moves, draft };
    }).sort((a, b) => b.score - a.score);

    const top = mgrRows[0];
    mount.innerHTML =
      '<article class="ds-card" style="margin-bottom:16px">' +
        '<div class="ds-eyebrow">LEAGUE COMPOSITE RANKINGS (2023–2026)</div>' +
        '<h3 class="ds-serif" style="font-size:24px;margin:4px 0 6px;color:#fff">#1 ' + esc(top.username) + ' · ' + top.score + ' (' + top.tier + ')</h3>' +
        '<p style="color:var(--ds-slate);margin:0">Weighted across Results (40%), Start &amp; Sit Efficiency (20%), Trades &amp; Pickups (20%), and Slot-Relative Draft Value (20%).</p>' +
      '</article>' +
      '<article class="ds-card" style="overflow-x:auto">' +
        '<div class="ds-chead"><h3>Your League, Ranked</h3><span class="ds-badge gold">' + mgrRows.length + ' managers</span></div>' +
        '<table class="ds-table"><thead><tr><th>#</th><th>Manager</th><th>Score</th><th>Tier</th><th>Results</th><th>Start &amp; Sit</th><th>Moves</th><th>Draft</th></tr></thead><tbody>' +
          mgrRows.map((r, i) => '<tr><td>' + (i + 1) + '</td><td><b>' + esc(r.username) + '</b><br><small style="color:var(--ds-slate)">' + r.seasons + ' seasons</small></td><td><b style="color:var(--ds-emerald)">' + r.score + '</b></td><td><span class="ds-badge">' + r.tier + '</span></td><td>' + r.results + '</td><td>' + r.startSit + '</td><td>' + r.moves + '</td><td>' + r.draft + '</td></tr>').join("") +
        '</tbody></table>' +
      '</article>';
  }

  // =========================================================================
  // 10. UPGRADED TRANSACTIONS (All-Time + Type Tabs + League Leaders)
  // =========================================================================
  const txState = { type: "all", season: "2026", manager: "all", limit: 30 };

  async function renderEnhancedTransactions() {
    const mount = document.getElementById("dsTransactionsMount");
    if (!mount || !getNR()) return;
    const NR = getNR();
    if (!NR.NutArchive.core || !NR.NutArchive.txData) {
      mount.innerHTML = '<article class="ds-card" style="text-align:center;padding:28px"><h3 class="ds-serif" style="color:#fff">Loading 2023–2026 Transaction Archive…</h3></article>';
    }
    const core = await NR.NutArchive.loadCore();
    await NR.NutArchive.ensurePlayers();
    const txData = await NR.NutArchive.loadTransactions();

    const ch6 = NR.computeChapterData(core, txData, null, "VI", {
      seasonMode: txState.season === "all" ? "all" : "single",
      seasonYear: txState.season === "all" ? "2026" : txState.season,
      manager: "all", stage: "all", position: "all"
    });

    const topOf = id => {
      const r = ch6[id] && ch6[id][0];
      return r ? { who: r.holder, val: NR.formatRecordValue(NR.RECORD_BY_ID[id], r.val, "total") } : { who: "—", val: "—" };
    };

    const leaders = [
      { lbl: "Waiver Value", d: topOf("front-waiver-value") },
      { lbl: "Best Pickup", d: topOf("front-best-pickup") },
      { lbl: "Trade Heist", d: topOf("front-trade-heist") },
      { lbl: "Biggest Bid", d: topOf("front-faab-bid") },
      { lbl: "Most Active", d: topOf("front-moves") }
    ];

    const seasonMap = {};
    core.seasons.forEach(s => { seasonMap[s.season] = s; });

    const filtered = txData.all.filter(tx => {
      if (txState.season !== "all" && String(tx._season) !== txState.season) return false;
      if (txState.type === "trades" && tx.type !== "trade") return false;
      if (txState.type === "picks" && !(tx.draft_picks && tx.draft_picks.length)) return false;
      if (txState.type === "waivers" && tx.type !== "waiver") return false;
      if (txState.type === "fa" && tx.type !== "free_agent") return false;
      if (txState.manager !== "all") {
        const s = seasonMap[tx._season];
        const owners = (tx.roster_ids || []).map(rid => (s && s.rosters[rid] && s.rosters[rid].ownerId) || "");
        if (!owners.includes(txState.manager)) return false;
      }
      return true;
    }).sort((a, b) => (b._season - a._season) || (b._week - a._week) || ((b.status_updated || 0) - (a.status_updated || 0)));

    const rowsHtml = filtered.slice(0, txState.limit).map(tx => {
      const s = seasonMap[tx._season];
      const names = (tx.roster_ids || []).map(rid => (s && s.rosters[rid] && s.rosters[rid].username) || ("Team " + rid)).join(" ↔ ");
      const added = Object.keys(tx.adds || {}).map(pid => "+ " + NR.getPlayerInfo(core.players, pid).name);
      const dropped = Object.keys(tx.drops || {}).map(pid => "− " + NR.getPlayerInfo(core.players, pid).name);
      const picks = (tx.draft_picks || []).map(pk => pk.season + " Rd " + pk.round + " pick");
      const bid = tx.settings && tx.settings.waiver_bid ? (" · $" + tx.settings.waiver_bid + " FAAB") : "";
      return '<div class="ds-tx-item">' +
        '<div class="ds-tx-head"><span class="ds-badge ' + (tx.type === "trade" ? "gold" : (tx.type === "waiver" ? "emerald" : "")) + '">' + esc(tx.type.replace("_", " ").toUpperCase()) + '</span><b>' + esc(names) + '</b><small>' + tx._season + ' W' + tx._week + bid + '</small></div>' +
        '<div class="ds-tx-body">' + esc([...added, ...picks, ...dropped].join(" · ") || "Roster move") + '</div>' +
      '</div>';
    }).join("");

    const typeTabs = [["all","All"],["trades","Trades"],["picks","Picks"],["waivers","Waivers"],["fa","FA"]].map(([v, l]) =>
      '<button type="button" class="ds-rb-chtab' + (txState.type === v ? ' active' : '') + '" data-txtype="' + v + '">' + l + '</button>'
    ).join("");

    const mgrOpts = Object.values(core.managers).sort((a, b) => a.username.localeCompare(b.username))
      .map(m => '<option value="' + esc(m.ownerId) + '"' + (txState.manager === m.ownerId ? ' selected' : '') + '>' + esc(m.username) + '</option>').join("");

    mount.innerHTML =
      '<div class="ds-kpi-strip" style="margin-bottom:14px">' +
        leaders.map(l => '<div class="ds-kpi"><span>' + l.lbl + '</span><b>' + esc(l.d.val) + '</b><small style="color:var(--ds-slate)">' + esc(l.d.who) + '</small></div>').join("") +
      '</div>' +
      '<article class="ds-card" style="margin-bottom:14px">' +
        '<div class="ds-rb-chtabs" style="margin-bottom:12px">' + typeTabs + '</div>' +
        '<div class="ds-rb-filters">' +
          '<label class="ds-rb-f"><span>Season</span><select id="dsTxSeason"><option value="all"' + (txState.season === "all" ? ' selected' : '') + '>All-Time (2023–2026)</option>' +
            core.seasons.slice().reverse().map(s => '<option value="' + s.season + '"' + (txState.season === String(s.season) ? ' selected' : '') + '>' + s.season + '</option>').join("") +
          '</select></label>' +
          '<label class="ds-rb-f"><span>Manager</span><select id="dsTxMgr"><option value="all">All managers</option>' + mgrOpts + '</select></label>' +
        '</div>' +
      '</article>' +
      '<article class="ds-card">' +
        '<div class="ds-chead"><h3>Transaction Wire</h3><span class="ds-badge">' + filtered.length + ' moves</span></div>' +
        '<div class="ds-tx-list">' + (rowsHtml || '<p style="color:var(--ds-slate);margin:0">No transactions match this filter.</p>') + '</div>' +
        (filtered.length > txState.limit ? '<div style="text-align:center;margin-top:12px"><button type="button" class="ds-btn ghost" id="dsTxMore">Show more moves</button></div>' : '') +
      '</article>';

    mount.querySelectorAll("[data-txtype]").forEach(b => b.addEventListener("click", () => { txState.type = b.dataset.txtype; txState.limit = 30; renderEnhancedTransactions(); }));
    document.getElementById("dsTxSeason")?.addEventListener("change", e => { txState.season = e.target.value; txState.limit = 30; renderEnhancedTransactions(); });
    document.getElementById("dsTxMgr")?.addEventListener("change", e => { txState.manager = e.target.value; txState.limit = 30; renderEnhancedTransactions(); });
    document.getElementById("dsTxMore")?.addEventListener("click", () => { txState.limit += 30; renderEnhancedTransactions(); });
  }

  // =========================================================================
  // ROUTER HOOK: Render lazily when user visits any page / sub-tab
  // =========================================================================
  window.NutPages = {
    onPageChange(pageKey, subKey) {
      if (pageKey === "records") getNR()?.renderRecordBook();
      else if (pageKey === "awards") renderAwardsPage();
      else if (pageKey === "timeline") renderTimelinePage();
      else if (pageKey === "playoffs" && subKey === "playoffs-history") renderPlayoffsHistory();
      else if (pageKey === "transactions") renderEnhancedTransactions();
      else if (pageKey === "players") renderPlayersPage();
      else if (pageKey === "props") renderPropsPage();
      else if (pageKey === "lineup") renderLineupPage();
      else if (pageKey === "waivers") renderWaiversPage();
      else if (pageKey === "trades") renderTradesPage();
      else if (pageKey === "globalrank") renderGlobalRankPage();
    },
    renderPlayoffsHistory
  };

  window.addEventListener("ds-page-changed", (e) => {
    const d = (e && e.detail) || {};
    window.NutPages.onPageChange(d.page, d.sub);
  });
})();
