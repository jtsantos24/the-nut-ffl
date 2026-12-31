/* ==========================================================================
   THE NUT FFL — DARK SPORTSBOOK REDESIGN CONTROLLER (Live Data + 12-Page Shell)
   ========================================================================== */
(function () {
  "use strict";

  const PAGE_META = {
    home:         { label: "Home / The NUT Hall",           tab: "home" },
    nutcast:      { label: "Home / The Nutcast & Ledger",   tab: "home" },
    standings:    { label: "Season / Standings",            tab: "season" },
    playoffs:     { label: "Season / Playoffs",             tab: "season" },
    matchups:     { label: "Season / Matchups",             tab: "season" },
    transactions: { label: "Moves / Transactions",          tab: "more" },
    draft:        { label: "Moves / Draft",                 tab: "more" },
    franchise:    { label: "Teams / Franchises",        tab: "team" },
    faab:         { label: "Teams / Sportsbook",          tab: "betting" },
    records:      { label: "History / Record Book",         tab: "more" },
    awards:       { label: "History / Awards",              tab: "more" },
    timeline:     { label: "History / Timeline",            tab: "more" },
    props:        { label: "Teams / Sportsbook",          tab: "betting" },
    players:      { label: "Moves / Players",               tab: "more" },
    lineup:       { label: "Teams / Lineup",              tab: "team" },
    waivers:      { label: "Teams / Waivers",             tab: "team" },
    trades:       { label: "Teams / Trades",              tab: "team" },
    globalrank:   { label: "History / Global Rank",         tab: "more" }
  };

  // Map every legacy section name to { page, subtab }
  const LEGACY_MAP = {
    home:         { page: "home",         sub: null },
    nutcast:      { page: "nutcast",      sub: "nutcast-main" },
    ledger:       { page: "nutcast",      sub: "nutcast-ledger" },
    proposals:    { page: "nutcast",      sub: "nutcast-proposals" },
    chat:         { page: "nutcast",      sub: "nutcast-chat" },
    standings:    { page: "standings",    sub: "standings-main" },
    power:        { page: "standings",    sub: "standings-power" },
    "power-rankings": { page: "standings", sub: "standings-power" },
    playoffs:     { page: "playoffs",     sub: "playoffs-brackets" },
    throne:       { page: "playoffs",     sub: "playoffs-throne" },
    matchups:     { page: "matchups",     sub: "matchups-slate" },
    rivalry:      { page: "matchups",     sub: "matchups-rivalry" },
    schedule:     { page: "matchups",     sub: "matchups-schedule" },
    transactions: { page: "transactions", sub: null },
    draft:        { page: "draft",        sub: "draft-grades" },
    draftsummary: { page: "draft",        sub: "draft-grades" },
    franchise:    { page: "franchise",    sub: "franchise-profile" },
    teams:        { page: "franchise",    sub: "franchise-profile" },
    "franchise-all":  { page: "franchise", sub: "franchise-profile" },
    "franchises-all": { page: "franchise", sub: "franchise-profile" },
    "section-teams":  { page: "franchise", sub: "franchise-profile" },
    "roster-age": { page: "franchise",    sub: "franchise-age" },
    faab:         { page: "faab",         sub: "faab-book" },
    betting:      { page: "faab",         sub: "faab-book" },
    sportsbook:   { page: "faab",         sub: "faab-book" },
    props:        { page: "faab",         sub: "faab-props" },
    bonus:        { page: "faab",         sub: "faab-bonus" },
    records:      { page: "records",      sub: "records-book" },
    champions:    { page: "records",      sub: "records-book" },
    constitution: { page: "records",      sub: "records-constitution" },
    contact:      { page: "records",      sub: "records-contact" },
    awards:       { page: "awards",       sub: null },
    timeline:     { page: "timeline",     sub: null }
  };

  let currentPage = "home";
  let selectedFranchiseOwnerId = null;
  let compareOwnerA = null;
  let compareOwnerB = null;
  let txFilterType = "all";
  let txFilterTeam = "all";
  let txCache = null;
  let txLoading = false;
  let weeklyScoresCache = null; // { rosterId: [ {week, pts, oppPts, win} ] }
  let weeklyScoresFetching = false;
  let homeAudioEl = null;
  let nutcastPageAudioEl = null;
  let selectedNutcastIdx = 0;

  function resolveEpisodeAudio(ep) {
    if (!ep) return "";
    if (ep.audio) return ep.audio;
    if (ep.audioFile) {
      return /^https?:|^recaps\//i.test(ep.audioFile) ? ep.audioFile : ("recaps/" + ep.audioFile);
    }
    return "";
  }

  // Optional per-episode video (manifest fields: video, poster). Paths are relative to
  // recaps/ (e.g. "video/2026-wk17-preview.mp4"), like audioFile. Episodes without a
  // video keep the original audio player.
  function resolveRecapAsset(p) {
    if (!p || typeof p !== "string") return "";
    if (/^https?:/i.test(p)) return p;
    return /^recaps\//i.test(p) ? p : ("recaps/" + p.replace(/^\/+/, ""));
  }
  function resolveEpisodeVideo(ep) {
    return ep && ep.video ? resolveRecapAsset(ep.video) : "";
  }
  function resolveEpisodePoster(ep) {
    return ep && ep.poster ? resolveRecapAsset(ep.poster) : "";
  }
  function episodeWeekLabel(ep) {
    if (ep && ep.kind === "preview") return "PREVIEW";
    return "WK " + (ep ? ep.week : "");
  }

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function getTeams() {
    return (typeof TEAMS !== "undefined" && Array.isArray(TEAMS) && TEAMS.length)
      ? TEAMS
      : (typeof FALLBACK_TEAMS !== "undefined" ? FALLBACK_TEAMS : []);
  }

  function getActiveOwnerId() {
    return selectedFranchiseOwnerId || null;
  }

  function getTeamByOwner(ownerId) {
    const list = getTeams();
    return list.find(t => t.ownerId === ownerId) || list[0] || null;
  }

  function getTeamByRoster(rosterId) {
    const list = getTeams();
    return list.find(t => Number(t.rosterId) === Number(rosterId)) || null;
  }

  function getTrophyBg(ownerId) {
    if (typeof TROPHY_CASE_OWNER_BG !== "undefined" && TROPHY_CASE_OWNER_BG[ownerId]) {
      return TROPHY_CASE_OWNER_BG[ownerId];
    }
    return "owner-trophy-case.webp";
  }

  // =========================================================================
  // LIVE WEEKLY SLEEPER MATCHUP FETCHER (FOR ALL-PLAY, LUCK, AWARDS)
  // =========================================================================
  async function ensureWeeklyScores() {
    if (weeklyScoresCache || weeklyScoresFetching) return;
    if (typeof LEAGUE_ID === "undefined") return;
    weeklyScoresFetching = true;
    try {
      const weeks = [];
      for (let w = 1; w <= 17; w++) weeks.push(w);
      const results = await Promise.all(weeks.map(w =>
        fetch("https://api.sleeper.app/v1/league/" + LEAGUE_ID + "/matchups/" + w)
          .then(r => r.ok ? r.json() : [])
          .catch(() => [])
      ));
      const byWeek = [];
      results.forEach((arr, idx) => {
        if (!Array.isArray(arr) || !arr.length) return;
        const hasPoints = arr.some(x => Number(x.points || 0) > 0);
        if (!hasPoints) return;
        byWeek.push({ week: idx + 1, entries: arr });
      });
      weeklyScoresCache = byWeek;
      renderAllLiveViews();
    } catch (_) {
      weeklyScoresCache = [];
    } finally {
      weeklyScoresFetching = false;
    }
  }

  // Compute documented League-Calculated Metrics for all teams
  function computeAdvancedMetrics() {
    const teams = getTeams();
    const allPlay = {};
    teams.forEach(t => {
      allPlay[t.rosterId] = { w: 0, l: 0, t: 0, weeks: 0, high: 0, highWeek: 0 };
    });

    let topSingleWeek = null;
    let biggestBlowout = null;

    if (Array.isArray(weeklyScoresCache)) {
      weeklyScoresCache.forEach(wk => {
        const scores = wk.entries.map(e => ({
          rosterId: e.roster_id,
          matchupId: e.matchup_id,
          pts: Number(e.points || 0)
        }));
        scores.forEach(a => {
          const rec = allPlay[a.rosterId];
          if (!rec) return;
          rec.weeks += 1;
          if (a.pts > rec.high) { rec.high = a.pts; rec.highWeek = wk.week; }
          if (!topSingleWeek || a.pts > topSingleWeek.pts) {
            topSingleWeek = { rosterId: a.rosterId, pts: a.pts, week: wk.week };
          }
          scores.forEach(b => {
            if (b.rosterId === a.rosterId) return;
            if (a.pts > b.pts) rec.w += 1;
            else if (a.pts < b.pts) rec.l += 1;
            else rec.t += 1;
          });
        });
        // Pairwise blowout check
        const groups = {};
        scores.forEach(s => {
          if (s.matchupId == null) return;
          (groups[s.matchupId] = groups[s.matchupId] || []).push(s);
        });
        Object.values(groups).forEach(pair => {
          if (pair.length !== 2) return;
          const diff = Math.abs(pair[0].pts - pair[1].pts);
          const winner = pair[0].pts >= pair[1].pts ? pair[0] : pair[1];
          const loser = pair[0].pts >= pair[1].pts ? pair[1] : pair[0];
          if (!biggestBlowout || diff > biggestBlowout.margin) {
            biggestBlowout = {
              week: wk.week,
              winnerId: winner.rosterId,
              loserId: loser.rosterId,
              wPts: winner.pts,
              lPts: loser.pts,
              margin: diff
            };
          }
        });
      });
    }

    // Career PF ranking for Legacy Score
    const careerObj = (typeof CAREER_STATS !== "undefined") ? CAREER_STATS : {};
    const playoffObj = (typeof PLAYOFF_STATS !== "undefined") ? PLAYOFF_STATS : {};
    const pfSorted = teams.slice().sort((a, b) => Number(b.fpts || 0) - Number(a.fpts || 0));
    const powerOrder = (typeof POWER_RANK_ORDER !== "undefined" && POWER_RANK_ORDER.length)
      ? POWER_RANK_ORDER
      : pfSorted.map(t => t.rosterId);

    const rows = teams.map(t => {
      const ap = allPlay[t.rosterId] || { w: 0, l: 0, t: 0, weeks: 0, high: 0, highWeek: 0 };
      const apGames = ap.w + ap.l + ap.t;
      const apPct = apGames > 0 ? (ap.w + 0.5 * ap.t) / apGames : 0.5;
      const gp = Number(t.wins || 0) + Number(t.losses || 0) + Number(t.ties || 0);
      const winPct = gp > 0 ? (Number(t.wins || 0) + 0.5 * Number(t.ties || 0)) / gp : 0.5;
      const expWins = gp > 0 ? apPct * gp : 0;
      const luck = gp > 0 && apGames > 0 ? (Number(t.wins || 0) - expWins) : 0;

      // Career & Legacy Score (exact CAREER_STATS / PLAYOFF_STATS shapes)
      const cs = careerObj[t.ownerId] || null;
      const ps = playoffObj[t.ownerId] || null;
      const csSeasons = (cs && Array.isArray(cs.seasons)) ? cs.seasons : [];
      const psSeasons = (ps && Array.isArray(ps.seasons)) ? ps.seasons : [];
      const histWins = csSeasons.reduce((s, x) => s + Number(x.wins || 0), 0);
      const histLosses = csSeasons.reduce((s, x) => s + Number(x.losses || 0), 0);
      const cWins = histWins + Number(t.wins || 0);
      const cLosses = histLosses + Number(t.losses || 0);
      const cPct = (cWins + cLosses) > 0 ? cWins / (cWins + cLosses) : winPct;
      const titles = (cs && Array.isArray(cs.titles)) ? cs.titles.length : 0;
      const runnerUps = (cs && Array.isArray(cs.runnerUps)) ? cs.runnerUps.length : 0;
      const playoffApps = psSeasons.filter(x => x && x.made).length;
      const seasonsPlayed = Math.max(1, psSeasons.length || csSeasons.length || 1);
      const playoffRate = Math.min(1, playoffApps / seasonsPlayed);

      const pfIdx = pfSorted.findIndex(x => x.rosterId === t.rosterId);
      const pfPct = teams.length > 1 ? 1 - (pfIdx / (teams.length - 1)) : 0.5;
      const pwrIdx = powerOrder.indexOf(t.rosterId);
      const pwrPct = (pwrIdx >= 0 && teams.length > 1) ? 1 - (pwrIdx / (teams.length - 1)) : pfPct;

      const pedigree = Math.min(100, titles * 35 + runnerUps * 15);
      const legacyScore = Math.round(Math.min(100,
        0.40 * (cPct * 100) +
        0.30 * (playoffRate * 100) +
        0.20 * pedigree +
        0.10 * (pfPct * 100)
      ));

      const managerRating = Math.round(Math.min(100,
        0.30 * (winPct * 100) +
        0.30 * (apPct * 100) +
        0.20 * (pfPct * 100) +
        0.20 * (pwrPct * 100)
      ));

      return {
        team: t,
        wins: Number(t.wins || 0),
        losses: Number(t.losses || 0),
        ties: Number(t.ties || 0),
        fpts: Number(t.fpts || 0),
        ptsAgainst: Number(t.ptsAgainst || 0),
        apW: ap.w,
        apL: ap.l,
        apPct,
        luck,
        legacyScore,
        managerRating,
        winPct,
        pfPct,
        pwrPct,
        titles,
        runnerUps,
        playoffApps,
        highWeekPts: ap.high,
        highWeekNum: ap.highWeek
      };
    });

    rows.sort((a, b) => (b.wins - a.wins) || (b.fpts - a.fpts));
    return { rows, topSingleWeek, biggestBlowout };
  }

  // =========================================================================
  // SLOT EXISTING LEGACY SECTIONS INTO THE 12 DARK SPORTSBOOK PAGES
  // =========================================================================
  function mountLegacySections() {
    const slots = [
      ["section-nutcast",      "slot-nutcast-archive"],
      ["section-ledger",       "slot-nutcast-ledger"],
      ["section-proposals",    "slot-nutcast-proposals"],
      ["section-chat",         "slot-nutcast-chat"],
      ["section-power",        "slot-standings-power"],
      ["section-throne",       "slot-playoffs-throne"],
      ["section-rivalry",      "slot-matchups-rivalry"],
      ["section-schedule",     "slot-matchups-schedule"],
      ["section-draftsummary", "slot-draft-grades"],
      ["section-draft",        "slot-draft-board"],
      ["section-betting",      "slot-faab-book"],
      ["section-bonus",        "slot-faab-bonus"],
      ["section-champions",    "slot-records-legacy"],
      ["section-constitution", "slot-records-constitution"],
      ["section-contact",      "slot-records-contact"]
    ];
    slots.forEach(([secId, slotId]) => {
      const sec = document.getElementById(secId);
      const slot = document.getElementById(slotId);
      if (sec && slot) {
        sec.classList.add("active");
        slot.appendChild(sec);
      }
    });

    // Also slot GOTW, MatchupsGrid, Weekly Recap, and Key Dates into their dedicated homes
    const moveEl = (id, slotId) => {
      const el = document.getElementById(id);
      const slot = document.getElementById(slotId);
      if (el && slot) slot.appendChild(el);
    };
    moveEl("gotwPanel", "slot-matchups-gotw");
    const matchupsPanel = document.getElementById("matchupsGrid")?.closest(".panel");
    if (matchupsPanel) {
      const s = document.getElementById("slot-matchups-slate");
      if (s) s.appendChild(matchupsPanel);
    }
    const recapPanel = document.getElementById("recapCard")?.closest(".panel") || document.getElementById("recapTitle")?.closest(".panel");
    if (recapPanel) {
      const s = document.getElementById("slot-nutcast-recap");
      if (s) {
        const details = document.createElement("details");
        details.className = "ds-card ds-full-recap";
        details.id = "dsFullRecap";
        const summary = document.createElement("summary");
        summary.className = "ds-full-recap-toggle";
        summary.innerHTML = '<span class="ds-full-recap-labels"><strong class="when-closed">Read full recap</strong><strong class="when-open">Hide full recap</strong><small id="dsFullRecapSub">Written recap of every game</small></span><span class="ds-full-recap-chevron" aria-hidden="true">▾</span>';
        const body = document.createElement("div");
        body.className = "ds-full-recap-body";
        body.appendChild(recapPanel);
        details.appendChild(summary);
        details.appendChild(body);
        s.appendChild(details);
      }
    }
    moveEl("keyDatesPanel", "slot-timeline-keydates");

    // Hide the leftover empty shell of #section-home so it doesn't duplicate
    const legacyHome = document.getElementById("section-home");
    if (legacyHome) legacyHome.style.display = "none";
  }

  // =========================================================================
  // NAVIGATION & SUB-TABS
  // =========================================================================
  function setSubTab(pageKey, subKey) {
    const pageEl = document.getElementById("ds-page-" + pageKey);
    if (!pageEl) return;
    const btns = pageEl.querySelectorAll(".ds-subtab[data-sub]");
    const panels = pageEl.querySelectorAll(".ds-subpanel[data-sub]");
    if (!btns.length) return;
    const requested = subKey || btns[0].dataset.sub;
    const chosen = (pageKey === "franchise" && isOldFranchiseRoute(requested)) ? "franchise-profile" : requested;
    const domSub = (pageKey === "faab" && chosen === "faab-props") ? "faab-book" : chosen;
    btns.forEach(b => b.classList.toggle("active", b.dataset.sub === domSub));
    panels.forEach(p => {
      p.style.display = (p.dataset.sub === domSub) ? "block" : "none";
    });
    window.dispatchEvent(new CustomEvent("ds-page-changed", { detail: { page: pageKey, sub: chosen } }));
  }

  function closeDrawer() {
    document.getElementById("dsDrawer")?.classList.remove("open");
    document.getElementById("dsDrawerBackdrop")?.classList.remove("open");
  }
  function openDrawer() {
    document.getElementById("dsDrawer")?.classList.add("open");
    document.getElementById("dsDrawerBackdrop")?.classList.add("open");
  }

  function aliasForSubTab(subKey) {
    if (subKey === "franchise-age") return "roster-age";
    if (subKey === "records-constitution") return "constitution";
    if (subKey === "nutcast-ledger") return "ledger";
    if (subKey === "faab-props") return "props";
    if (subKey === "faab-bonus") return "bonus";
    return null;
  }

  // The former All 12 Franchises tab and its links now open the 12-team picker.
  function isOldFranchiseRoute(key) {
    return key === "teams" || key === "franchise-all" || key === "franchises-all" || key === "section-teams";
  }

  function navigate(targetKey, subOverride, skipHash) {
    const mapped = LEGACY_MAP[targetKey] || { page: PAGE_META[targetKey] ? targetKey : "home", sub: null };
    const pageKey = mapped.page;
    let subKey = subOverride || mapped.sub;
    const oldFranchiseLink = pageKey === "franchise" && (isOldFranchiseRoute(targetKey) || isOldFranchiseRoute(subOverride));
    if (oldFranchiseLink) subKey = "franchise-profile";
    currentPage = pageKey;
    if (pageKey !== "home") pauseHomeVideoMedia(document.querySelector(".ds-home-video-card"));

    document.querySelectorAll(".ds-page").forEach(p => {
      p.classList.toggle("active", p.id === "ds-page-" + pageKey);
    });

    if (subKey) setSubTab(pageKey, subKey);

    // Highlight sidebar & drawer nav buttons
    document.querySelectorAll(".ds-nav button[data-page]").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.page === pageKey);
    });

    // Highlight mobile bottom tab bar
    const meta = PAGE_META[pageKey] || PAGE_META.home;
    document.querySelectorAll(".ds-tabbar button[data-tab]").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.tab === meta.tab);
    });

    // Breadcrumb
    const crumb = document.getElementById("dsCrumb");
    if (crumb) crumb.textContent = (pageKey === "standings" && subKey === "standings-power") ? "Season / Standings / Power Rankings & Lines" : meta.label;

    closeDrawer();

    if (!skipHash) {
      // Push a history entry so browser Back returns to the previous in-app view
      // instead of leaving the site.
      try {
        const rb = pageKey === "records" && window.NutRecords && window.NutRecords.getHistory
          ? window.NutRecords.getHistory() : null;
        const prev = history.state;
        const alias = aliasForSubTab(subKey);
        const url = alias ? "#" + alias : (pageKey === "standings" && subKey === "standings-power") ? "#power" : "#" + pageKey + (rb && rb.view && rb.view !== "contents"
          ? (rb.view === "detail" ? "/rec/" + rb.recordId : "/ch/" + rb.chapterId) : "");
        const st = { ds: true, page: pageKey, sub: subKey || null, rb };
        if (prev && prev.ds && prev.page === pageKey && (prev.sub || null) === (subKey || null)) {
          history.replaceState(st, "", url);
        } else {
          history.pushState(st, "", url);
        }
      } catch (_) {}
    }

    // Notify extended records & pages engine
    window.dispatchEvent(new CustomEvent("ds-page-changed", { detail: { page: pageKey, sub: subKey } }));
    // Trigger page-specific live loads
    if (oldFranchiseLink) {
      try {
        const u = new URL(location.href);
        const oldHash = isOldFranchiseRoute(u.hash.slice(1).split("/")[0]);
        const oldQuery = isOldFranchiseRoute(u.searchParams.get("page"));
        if (u.searchParams.has("team") || oldHash || oldQuery) {
          const hadTeam = u.searchParams.has("team");
          u.searchParams.delete("team");
          if (oldHash || oldQuery || !skipHash) u.hash = "#franchise";
          history.replaceState(history.state, "", u.pathname + u.search + u.hash);
          if (hadTeam && window.NutFranchisePage) window.NutFranchisePage.render();
        }
      } catch (_) {}
    }

    if (pageKey === "transactions" && !window.NutPages && !txCache && !txLoading) {
      loadTransactionsFeed();
    }
    if (pageKey === "standings" || pageKey === "awards" || pageKey === "home" || pageKey === "franchise") {
      ensureWeeklyScores();
    }
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  // Expose globally & bridge legacy goToSection / goToTeam
  window.dsNavigate = navigate;
  window.goToSection = function (section, skipPush) {
    navigate(section, null, !!skipPush);
  };
  const origGoToTeam = window.goToTeam;
  window.goToTeam = function (teamName, skipPush) {
    const t = getTeams().find(x => x.team === teamName);
    if (t) selectedFranchiseOwnerId = t.ownerId;
    navigate("franchise", "franchise-profile", !!skipPush);
    renderFranchisePage();
    if (typeof origGoToTeam === "function" && !t) origGoToTeam(teamName, skipPush);
  };

  // =========================================================================
  // RENDER: HOME ("THE NUT HALL")
  // =========================================================================
  function renderHomePage() {
    const mount = document.getElementById("dsHomeMount");
    if (!mount) return;
    const prevHomeCard = mount.querySelector(".ds-home-video-card");
    const { rows } = computeAdvancedMetrics();
    const activeOwner = getActiveOwnerId();
    const activeRow = activeOwner ? (rows.find(r => r.team.ownerId === activeOwner) || null) : null;
    const latestEp = (typeof NUTCAST_MANIFEST !== "undefined" && Array.isArray(NUTCAST_MANIFEST) && NUTCAST_MANIFEST[0]) ? NUTCAST_MANIFEST[0] : null;
    const wkLabel = latestEp ? ("Week " + latestEp.week + " · " + latestEp.season) : "2026 Season";
    const champObj = (typeof FALLBACK_HISTORY !== "undefined" && FALLBACK_HISTORY[0]) ? FALLBACK_HISTORY[0].champion : null;
    const champName = champObj ? (typeof champObj === "string" ? champObj : (champObj.team || "2025 Champion")) : "2025 Champion";

    // Top 6 standings preview
    const stRowsHtml = rows.slice(0, 6).map((r, idx) => {
      const isMe = false;
      const luckStr = (r.luck >= 0 ? "+" : "") + r.luck.toFixed(1);
      const luckCls = r.luck >= 0 ? "ds-luck-pos" : "ds-luck-neg";
      return '<tr class="' + (isMe ? "ds-row-me" : "") + '">' +
        '<td>' + (idx + 1) + '</td>' +
        '<td><div class="ds-team-cell">' +
          '<img src="' + esc(r.team.avatar || "championship-trophy.webp") + '" alt="" loading="lazy">' +
          '<span>' + esc(r.team.team) + (isMe ? ' <span class="ds-you-tag">YOU</span>' : '') + '</span>' +
        '</div></td>' +
        '<td class="n"><b>' + r.wins + '-' + r.losses + '</b></td>' +
        '<td class="n">' + r.fpts.toFixed(1) + '</td>' +
        '<td class="n">' + (r.apW + r.apL > 0 ? (r.apW + '-' + r.apL) : "—") + '</td>' +
        '<td class="n ' + luckCls + '">' + (r.apW + r.apL > 0 ? luckStr : "—") + '</td>' +
        '<td class="n"><span class="ds-badge gold">' + r.legacyScore + '</span></td>' +
      '</tr>';
    }).join("");

    // Home features the league's first rivalry, independent of the visitor.
    const firstRivalry = (typeof RIVALRIES !== "undefined" && Array.isArray(RIVALRIES)) ? RIVALRIES[0] : null;
    const teamA = firstRivalry ? (getTeams().find(t => t.ownerId === firstRivalry[0]) || getTeams()[0]) : getTeams()[0];
    const rivalId = firstRivalry ? firstRivalry[1] : null;
    const teamB = getTeamByOwner(rivalId) || getTeams()[1] || teamA;
    const h2h = (typeof HEAD_TO_HEAD !== "undefined" && HEAD_TO_HEAD && teamA && teamB && HEAD_TO_HEAD[teamA.ownerId] && HEAD_TO_HEAD[teamA.ownerId][teamB.ownerId])
      ? HEAD_TO_HEAD[teamA.ownerId][teamB.ownerId]
      : { wins: 0, losses: 0, ties: 0 };
    const totalH2h = Math.max(1, (h2h.wins || 0) + (h2h.losses || 0));
    const pctA = Math.round(((h2h.wins || 0) / totalH2h) * 100);

    // FAAB preview
    const wagers = (typeof FAAB_WAGERS !== "undefined" && Array.isArray(FAAB_WAGERS)) ? FAAB_WAGERS : [];
    const totalPool = wagers.reduce((acc, w) => acc + Number(w.amount || 0), 0);

    // Nutcast waveform bars
    let waveHtml = "";
    for (let i = 0; i < 48; i++) {
      const h = Math.min(32, 7 + Math.abs(Math.sin(i * 0.58) * 17 + Math.sin(i * 1.6) * 7));
      waveHtml += '<i data-i="' + i + '" style="height:' + h.toFixed(1) + 'px"></i>';
    }

    mount.innerHTML =
      '<section class="ds-hero">' +
        '<div class="ds-hero-left">' +
          '<div class="ds-hero-art">' +
            '<img src="hero-banner.webp" alt="The NUT Fantasy Football League — Year 4 Dynasty League">' +
          '</div>' +
          '<div class="ds-hero-copy">' +
            '<div class="ds-eyebrow">2026 Dynasty Season · Year 4</div>' +
            '<h2>The <em>NUT</em> Hall</h2>' +
            '<p>Live Sleeper standings, Nutcast weekly broadcasts, rivalry ledgers, and the real-time FAAB sportsbook — all in one dark sportsbook hub.</p>' +
            '<div class="ds-hero-meta">' +
              '<span><b>12</b> Franchises</span>' +
              '<span><b>' + esc(wkLabel) + '</b></span>' +
              '<span>Reigning Champ: <b>' + esc(champName) + '</b></span>' +
            '</div>' +
          '</div>' +
        '</div>' +
        (resolveEpisodeVideo(latestEp)
        ? '<div class="ds-hero-right ds-home-video-card">' +
          '<div class="ds-home-video-frame">' +
            '<video id="dsHomeVideo" controls playsinline webkit-playsinline preload="metadata"' +
              (resolveEpisodePoster(latestEp) ? ' poster="' + esc(resolveEpisodePoster(latestEp)) + '"' : '') +
              ' aria-label="' + esc(latestEp.title || ("Week " + latestEp.week + " Recap")) + '">' +
              '<source src="' + esc(resolveEpisodeVideo(latestEp)) + '" type="video/mp4">' +
              'Your browser does not support video playback.' +
            '</video>' +
          '</div>' +
          '<div class="ds-nc-body ds-home-video-body">' +
            '<div class="ds-nc-lbl">' +
              '<span>🎬 The Nutcast · Duke Callahan</span>' +
              '<span class="live">● VIDEO · ' + (latestEp.kind === "preview" ? "PREVIEW" : ("WK " + esc(latestEp.week))) + '</span>' +
            '</div>' +
            '<h3 class="ds-nc-title">' + esc(latestEp.title || ("Week " + latestEp.week + " Recap")) + '</h3>' +
            '<div class="ds-nc-foot">' +
              '<button type="button" class="ds-nc-audio-link" id="dsHomeAudioOnlyBtn" aria-expanded="false" aria-controls="dsHomeAudioOnly">&#127911; Listen to audio only</button>' +
              '<a class="ds-btn ghost" id="dsHomeWatchLink" href="#nutcast">Watch on the Nutcast page →</a>' +
            '</div>' +
            '<div class="ds-nc-audio-only ds-home-audio-only" id="dsHomeAudioOnly" hidden>' +
              '<audio controls preload="none" src="' + esc(resolveEpisodeAudio(latestEp) || resolveEpisodeVideo(latestEp)) + '" aria-label="Listen to audio only"></audio>' +
            '</div>' +
          '</div>' +
        '</div>'
        : '' +
        '<div class="ds-hero-right">' +
          '<div class="ds-nc-art">' +
            '<picture>' +
              '<source media="(max-width:600px)" srcset="nutcast-banner-mobile.webp">' +
              '<img src="nutcast-banner-desk.webp" alt="The Nutcast — Duke The Nutcracker Callahan">' +
            '</picture>' +
          '</div>' +
          '<div class="ds-nc-body">' +
            '<div class="ds-nc-lbl">' +
              '<span>🎙️ The Nutcast · Duke Callahan</span>' +
              '<span class="live">' + (latestEp ? ("● EPISODE READY · WK " + latestEp.week) : "● LOADING") + '</span>' +
            '</div>' +
            '<h3 class="ds-nc-title">' + esc(latestEp ? (latestEp.title || ("Week " + latestEp.week + " Recap")) : "Loading latest Nutcast episode…") + '</h3>' +
            '<div class="ds-nc-controls">' +
              '<button type="button" class="ds-play-btn" id="dsHomePlayBtn" aria-label="Play or pause Nutcast episode">▶</button>' +
              '<div class="ds-bars" id="dsHomeWave" title="Seek episode">' + waveHtml + '</div>' +
            '</div>' +
            '<div class="ds-nc-foot">' +
              '<span id="dsHomeAudioTime">' + (latestEp ? "0:00 / Ready" : "Syncing manifest…") + '</span>' +
              '<button type="button" class="ds-btn ghost" onclick="dsNavigate(\'nutcast\')">Full Archive &amp; Ledger →</button>' +
            '</div>' +
          '</div>' +
        '</div>') +
      '</section>' +

      '<div class="ds-grid-2">' +
        '<article class="ds-card">' +
          '<div class="ds-chead">' +
            '<h3>2026 Standings Snapshot</h3>' +
            '<div style="display:flex;gap:8px;align-items:center">' +
              '<span class="ds-badge emerald">Live Sleeper</span>' +
              '<button type="button" class="ds-btn ghost" onclick="dsNavigate(\'standings\')">All 12 + Power →</button>' +
            '</div>' +
          '</div>' +
          '<div class="ds-table-wrap">' +
            '<table class="ds-table">' +
              '<thead><tr><th>#</th><th>Franchise</th><th class="n">W-L</th><th class="n">PF</th><th class="n">All-Play*</th><th class="n">Luck*</th><th class="n">Legacy*</th></tr></thead>' +
              '<tbody>' + stRowsHtml + '</tbody>' +
            '</table>' +
          '</div>' +
          '<div class="ds-formula-note">* <b>League-calculated metrics</b> from live Sleeper scores. Open <b>Standings</b> for full 12-team breakdown, Power Rankings &amp; Playoff Odds.</div>' +
        '</article>' +

        '<article class="ds-card">' +
          '<div class="ds-chead">' +
            '<h3>Rivalry Matchup Hub</h3>' +
            '<button type="button" class="ds-btn ghost" onclick="dsNavigate(\'matchups\',\'matchups-rivalry\')">Compare Any Two →</button>' +
          '</div>' +
          (teamA && teamB ? (
            '<div class="ds-riv-box">' +
              '<div class="ds-riv-side">' +
                '<div class="ds-riv-who"><img src="' + esc(teamA.avatar || "championship-trophy.webp") + '" alt="" loading="lazy"><div><b>' + esc(teamA.team) + '</b><div style="font-size:11px;color:var(--ds-slate)">' + esc(teamA.manager) + '</div></div></div>' +
                '<div class="ds-riv-pts win">' + Number(teamA.fpts || 0).toFixed(1) + '</div>' +
              '</div>' +
              '<div class="ds-riv-mid">ALL-TIME<br>' + (h2h.wins || 0) + '–' + (h2h.losses || 0) + '<small>H2H SERIES</small></div>' +
              '<div class="ds-riv-side r">' +
                '<div class="ds-riv-who"><img src="' + esc(teamB.avatar || "championship-trophy.webp") + '" alt="" loading="lazy"><div><b>' + esc(teamB.team) + '</b><div style="font-size:11px;color:var(--ds-slate)">' + esc(teamB.manager) + '</div></div></div>' +
                '<div class="ds-riv-pts">' + Number(teamB.fpts || 0).toFixed(1) + '</div>' +
              '</div>' +
            '</div>' +
            '<div class="ds-sbar"><div class="a" style="width:' + pctA + '%"></div><div class="b" style="width:' + (100 - pctA) + '%"></div></div>' +
            '<div style="display:flex;justify-content:space-between;font-size:12px;color:var(--ds-slate);margin-bottom:12px">' +
              '<span>' + esc(teamA.team) + ' (' + teamA.wins + '-' + teamA.losses + ')</span>' +
              '<span>' + esc(teamB.team) + ' (' + teamB.wins + '-' + teamB.losses + ')</span>' +
            '</div>'
          ) : '') +
          '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
            '<button type="button" class="ds-btn" onclick="dsNavigate(\'matchups\',\'matchups-slate\')">Weekly Slate &amp; GOTW</button>' +
            '<button type="button" class="ds-btn ghost" onclick="dsNavigate(\'playoffs\')">Playoff Brackets</button>' +
          '</div>' +
        '</article>' +
      '</div>' +

      '<div class="ds-grid-2-eq">' +
        '<article class="ds-card">' +
          '<div class="ds-chead">' +
            '<h3>League Franchises</h3>' +
            '<button type="button" class="ds-btn ghost" onclick="dsNavigate(\'teams\')">All 12 Franchises →</button>' +
          '</div>' +
          '<div class="ds-shelf">' +
            '<img class="ds-shelf-bg" src="owner-trophy-case.webp" alt="" loading="lazy">' +
            '<div class="ds-shelf-overlay">' +
              '<div class="ds-plaque"><b>' + getTeams().length + '</b> franchises</div>' +
              (rows[0] ? '<div class="ds-plaque">2026 leader: <b>' + esc(rows[0].team.team) + '</b> · ' + rows[0].wins + '-' + rows[0].losses + '</div>' : '') +
              '<div class="ds-plaque">Reigning champ: <b>' + esc(champName) + '</b></div>' +
            '</div>' +
          '</div>' +
        '</article>' +

        '<article class="ds-card">' +
          '<div class="ds-chead">' +
            '<h3>FAAB Betting · Focus Mode</h3>' +
            '<button type="button" class="ds-btn emerald" onclick="dsNavigate(\'faab\')">Open Sportsbook →</button>' +
          '</div>' +
          '<div class="ds-art-banner" style="margin-bottom:10px">' +
            '<img src="gotw-header.webp" alt="Dynasty Game of the Week &amp; FAAB Sportsbook" loading="lazy" style="height:122px">' +
            '<div class="ds-art-banner-cap">' +
              '<div>' +
                '<div style="font-weight:700;color:#fff">Live Shared Firestore Sportsbook</div>' +
                '<div style="font-size:12px;color:var(--ds-slate)">' + wagers.length + ' wagers logged · $' + totalPool + ' FAAB action · Passcode-protected writes</div>' +
              '</div>' +
              '<span class="ds-badge emerald">Live Sync</span>' +
            '</div>' +
          '</div>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
            '<button type="button" class="ds-btn ghost" onclick="dsNavigate(\'faab\',\'faab-bonus\')">Weekly Bonus Games</button>' +
            '<button type="button" class="ds-btn ghost" onclick="dsNavigate(\'nutcast\',\'nutcast-chat\')">League Chat</button>' +
            '<button type="button" class="ds-btn ghost" onclick="dsNavigate(\'nutcast\',\'nutcast-proposals\')">Proposals &amp; Voting</button>' +
          '</div>' +
        '</article>' +
      '</div>' +

      '<article class="ds-card">' +
        '<div class="ds-chead">' +
          '<h3>The 6-Chapter Record Book &amp; League History</h3>' +
          '<button type="button" class="ds-btn ghost" onclick="dsNavigate(\'records\')">Open Record Book →</button>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:120px 1fr;gap:16px;align-items:center">' +
          '<img src="throne-trophy.webp" alt="The Iron Throne Trophy" loading="lazy" style="width:120px;height:110px;object-fit:cover;object-position:center 20%;border-radius:10px;border:1px solid rgba(212,168,67,.65)">' +
          '<div>' +
            '<p style="margin:0 0 10px;color:var(--ds-slate);font-size:13.5px">Explore all-time single-week explosions, season crowns, playoff milestones, rivalries, and the 4-season timeline from 2023 through 2026.</p>' +
            '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
              '<button type="button" class="ds-btn ghost" onclick="dsNavigate(\'records\')">Record Book</button>' +
              '<button type="button" class="ds-btn ghost" onclick="dsNavigate(\'awards\')">Season Awards</button>' +
              '<button type="button" class="ds-btn ghost" onclick="dsNavigate(\'timeline\')">League Timeline</button>' +
              '<button type="button" class="ds-btn ghost" onclick="dsNavigate(\'records\',\'records-constitution\')">Constitution</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</article>';

    // Keep the home video (and its playback) across background refreshes of the home page.
    const newHomeCard = mount.querySelector(".ds-home-video-card");
    if (newHomeCard) {
      const html = newHomeCard.outerHTML;
      if (prevHomeCard && prevHomeCard._homeVideoHtml === html) {
        newHomeCard.replaceWith(prevHomeCard);
      } else {
        newHomeCard._homeVideoHtml = html;
        pauseHomeVideoMedia(prevHomeCard);
        if (homeAudioEl) { try { homeAudioEl.pause(); } catch (_) {} }
        wireHomeVideoPlayer();
      }
    } else {
      pauseHomeVideoMedia(prevHomeCard);
    }

    // Wire Home Nutcast audio player to real MP3
    wireHomeAudioPlayer(latestEp);
  }

  function pauseHomeVideoMedia(card) {
    if (!card) return;
    card.querySelectorAll("video, audio").forEach(el => { try { el.pause(); } catch (_) {} });
  }

  function wireHomeVideoPlayer() {
    const video = document.getElementById("dsHomeVideo");
    const btn = document.getElementById("dsHomeAudioOnlyBtn");
    const box = document.getElementById("dsHomeAudioOnly");
    const link = document.getElementById("dsHomeWatchLink");
    const audio = box ? box.querySelector("audio") : null;

    if (btn && box && audio) {
      btn.addEventListener("click", () => {
        const open = box.hidden;
        box.hidden = !open;
        btn.setAttribute("aria-expanded", open ? "true" : "false");
        btn.innerHTML = open ? "&#127911; Hide audio player" : "&#127911; Listen to audio only";
        if (open) {
          if (video) { try { video.pause(); } catch (_) {} }
          const pr = audio.play();
          if (pr && pr.catch) pr.catch(() => {});
        } else {
          try { audio.pause(); } catch (_) {}
        }
      });
      if (video) video.addEventListener("play", () => { try { audio.pause(); } catch (_) {} });
    }
    if (link) {
      link.addEventListener("click", e => {
        e.preventDefault();
        pauseHomeVideoMedia(document.querySelector(".ds-home-video-card"));
        if (selectedNutcastIdx !== 0) {
          selectedNutcastIdx = 0;
          if (nutcastPageAudioEl) { try { nutcastPageAudioEl.pause(); } catch (_) {} }
          renderNutcastPage();
        }
        navigate("nutcast", "nutcast-main");
      });
    }
  }

  function wireHomeAudioPlayer(ep) {
    const btn = document.getElementById("dsHomePlayBtn");
    const wave = document.getElementById("dsHomeWave");
    const timeEl = document.getElementById("dsHomeAudioTime");
    const src = resolveEpisodeAudio(ep);
    if (!btn || !src) return;

    if (!homeAudioEl || homeAudioEl.getAttribute("data-src") !== src) {
      if (homeAudioEl) { try { homeAudioEl.pause(); } catch (_) {} }
      homeAudioEl = new Audio(src);
      homeAudioEl.preload = "metadata";
      homeAudioEl.setAttribute("data-src", src);
    }

    const fmt = s => {
      if (!isFinite(s)) return "0:00";
      const m = Math.floor(s / 60);
      const sec = Math.floor(s % 60);
      return m + ":" + (sec < 10 ? "0" : "") + sec;
    };

    const syncUi = () => {
      btn.textContent = homeAudioEl.paused ? "▶" : "❚❚";
      const dur = homeAudioEl.duration || 0;
      const cur = homeAudioEl.currentTime || 0;
      const durFallback = (ep && ep.durationLabel) ? ep.durationLabel : "MP3";
      if (timeEl) timeEl.textContent = fmt(cur) + " / " + (dur ? fmt(dur) : durFallback);
      if (wave && dur > 0) {
        const bars = wave.querySelectorAll("i");
        const activeCount = Math.round((cur / dur) * bars.length);
        bars.forEach((b, i) => b.classList.toggle("on", i < activeCount));
      }
    };

    homeAudioEl.ontimeupdate = syncUi;
    homeAudioEl.onplay = syncUi;
    homeAudioEl.onpause = syncUi;
    homeAudioEl.onended = syncUi;
    homeAudioEl.onloadedmetadata = syncUi;

    btn.onclick = () => {
      if (homeAudioEl.paused) {
        const p = homeAudioEl.play();
        if (p && typeof p.then === "function") p.then(syncUi).catch(syncUi);
      } else {
        homeAudioEl.pause();
      }
      syncUi();
    };

    if (wave) {
      wave.onclick = e => {
        if (!homeAudioEl.duration) return;
        const rect = wave.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        homeAudioEl.currentTime = ratio * homeAudioEl.duration;
        syncUi();
      };
    }
    syncUi();
  }

  // =========================================================================
  // RENDER: STANDINGS ADVANCED METRICS (All-Play, Luck, Legacy, PF Bars)
  // =========================================================================
  function renderStandingsMetrics() {
    const mount = document.getElementById("dsStandingsMetrics");
    if (!mount) return;
    const { rows } = computeAdvancedMetrics();
    const activeOwner = getActiveOwnerId();
    const maxPf = Math.max(1, ...rows.map(r => r.fpts));

    const trs = rows.map((r, i) => {
      const isMe = false;
      const luckStr = (r.luck >= 0 ? "+" : "") + r.luck.toFixed(1);
      const luckCls = r.luck >= 0 ? "ds-luck-pos" : "ds-luck-neg";
      const apStr = (r.apW + r.apL > 0) ? (r.apW + "-" + r.apL) : "—";
      const odds = (typeof PLAYOFF_ODDS !== "undefined" && PLAYOFF_ODDS && PLAYOFF_ODDS[r.team.rosterId] != null)
        ? (Math.round(PLAYOFF_ODDS[r.team.rosterId]) + "%")
        : "—";
      return '<tr class="' + (isMe ? "ds-row-me" : "") + '" style="cursor:pointer" data-go-owner="' + esc(r.team.ownerId) + '">' +
        '<td>' + (i + 1) + '</td>' +
        '<td><div class="ds-team-cell"><img src="' + esc(r.team.avatar || "championship-trophy.webp") + '" alt="" loading="lazy"><span><b>' + esc(r.team.team) + '</b>' + (isMe ? ' <span class="ds-you-tag">YOU</span>' : '') + '<br><small style="color:var(--ds-slate)">' + esc(r.team.manager) + '</small></span></div></td>' +
        '<td class="n"><b>' + r.wins + '-' + r.losses + (r.ties ? ('-' + r.ties) : '') + '</b></td>' +
        '<td class="n">' + r.fpts.toFixed(1) + '</td>' +
        '<td class="n">' + r.ptsAgainst.toFixed(1) + '</td>' +
        '<td class="n">' + apStr + '</td>' +
        '<td class="n ' + luckCls + '">' + (r.apW + r.apL > 0 ? luckStr : "—") + '</td>' +
        '<td class="n">' + odds + '</td>' +
        '<td class="n"><span class="ds-badge gold">' + r.legacyScore + '</span></td>' +
      '</tr>';
    }).join("");

    const barHtml = list => list.map(r =>
      '<div class="ds-bar-row">' +
        '<span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + esc(r.team.team) + '</span>' +
        '<div class="ds-bar-track"><div class="ds-bar-fill' + (r.fpts === maxPf ? ' gold' : '') + '" style="width:' + Math.round((r.fpts / maxPf) * 100) + '%"></div></div>' +
        '<span style="text-align:right;font-weight:700">' + r.fpts.toFixed(0) + '</span>' +
      '</div>'
    ).join("");

    mount.innerHTML =
      '<article class="ds-card" style="margin-bottom:16px">' +
        '<div class="ds-chead">' +
          '<h3>2026 Standings &amp; Advanced Metrics</h3>' +
          '<span class="ds-badge emerald">Live Sleeper API</span>' +
        '</div>' +
        '<div class="ds-table-wrap">' +
          '<table class="ds-table">' +
            '<thead><tr><th>#</th><th>Franchise</th><th class="n">W-L</th><th class="n">PF</th><th class="n">PA</th><th class="n">All-Play*</th><th class="n">Luck*</th><th class="n">Playoff %</th><th class="n">Legacy*</th></tr></thead>' +
            '<tbody>' + trs + '</tbody>' +
          '</table>' +
        '</div>' +
        '<div class="ds-formula-note">' +
          '* <b>League-Calculated Metrics:</b> ' +
          '<b>All-Play</b> = weekly record against all 11 other teams across completed 2026 weeks. ' +
          '<b>Luck</b> = Actual Wins &minus; Expected Wins (All-Play Win% &times; Games Played). ' +
          '<b>Legacy Score (0–100)</b> = 40% Career Win% + 30% Playoff App Rate + 20% Championship Pedigree (35/title, 15/runner-up) + 10% PF Percentile.' +
        '</div>' +
      '</article>' +
      '<div class="ds-grid-2-eq">' +
        '<article class="ds-card"><div class="ds-chead"><h3>Points-For Comparison (Seeds 1–6)</h3></div><div class="ds-bar-list">' + barHtml(rows.slice(0, 6)) + '</div></article>' +
        '<article class="ds-card"><div class="ds-chead"><h3>Points-For Comparison (Seeds 7–12)</h3></div><div class="ds-bar-list">' + barHtml(rows.slice(6, 12)) + '</div></article>' +
      '</div>';
    mount.querySelectorAll("tr[data-go-owner]").forEach(tr => {
      tr.addEventListener("click", () => {
        selectedFranchiseOwnerId = tr.getAttribute("data-go-owner");
        navigate("franchise", "franchise-profile");
        renderFranchisePage();
      });
    });
  }

  // =========================================================================
  // RENDER: MATCHUPS — COMPARE ANY TWO RIVALRY HUB
  // =========================================================================
  function renderRivalryCompare() {
    const mount = document.getElementById("dsRivalryCompare");
    if (!mount) return;
    const teams = getTeams();
    if (teams.length < 2) return;

    if (!compareOwnerA) compareOwnerA = teams[0].ownerId;
    if (!compareOwnerB || compareOwnerB === compareOwnerA) {
      const other = teams.find(t => t.ownerId !== compareOwnerA);
      compareOwnerB = other ? other.ownerId : teams[1].ownerId;
    }

    const tA = getTeamByOwner(compareOwnerA);
    const tB = getTeamByOwner(compareOwnerB);
    const h2h = (typeof HEAD_TO_HEAD !== "undefined" && HEAD_TO_HEAD && HEAD_TO_HEAD[tA.ownerId] && HEAD_TO_HEAD[tA.ownerId][tB.ownerId])
      ? HEAD_TO_HEAD[tA.ownerId][tB.ownerId]
      : { wins: 0, losses: 0, ties: 0 };
    const total = Math.max(1, (h2h.wins || 0) + (h2h.losses || 0));
    const pctA = Math.round(((h2h.wins || 0) / total) * 100);

    // Recent meetings from ALL_PAIR_GAMES if available
    const meetings = [];
    if (typeof ALL_PAIR_GAMES !== "undefined" && Array.isArray(ALL_PAIR_GAMES)) {
      ALL_PAIR_GAMES.forEach(g => {
        if ((g.ownerA === tA.ownerId && g.ownerB === tB.ownerId) || (g.ownerA === tB.ownerId && g.ownerB === tA.ownerId)) {
          const aIsFirst = g.ownerA === tA.ownerId;
          const aPts = aIsFirst ? g.ptsA : g.ptsB;
          const bPts = aIsFirst ? g.ptsB : g.ptsA;
          meetings.push({ season: g.season, week: g.week, aPts, bPts, aWon: aPts > bPts });
        }
      });
    }
    meetings.sort((x, y) => (Number(y.season) - Number(x.season)) || (Number(y.week) - Number(x.week)));

    const opts = sel => teams.map(t =>
      '<option value="' + esc(t.ownerId) + '"' + (t.ownerId === sel ? ' selected' : '') + '>' + esc(t.team) + ' (' + esc(t.manager) + ')</option>'
    ).join("");

    mount.innerHTML =
      '<article class="ds-card" style="margin-bottom:16px">' +
        '<div class="ds-chead">' +
          '<h3>Compare Any Two Franchises</h3>' +
          '<span class="ds-badge gold">All-Time H2H (2023–2026)</span>' +
        '</div>' +
        '<div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px">' +
          '<select id="dsCmpA" class="ds-select" aria-label="Franchise A">' + opts(tA.ownerId) + '</select>' +
          '<select id="dsCmpB" class="ds-select" aria-label="Franchise B">' + opts(tB.ownerId) + '</select>' +
        '</div>' +
        '<div class="ds-riv-box">' +
          '<div class="ds-riv-side">' +
            '<div class="ds-riv-who"><img src="' + esc(tA.avatar || "championship-trophy.webp") + '" alt="" loading="lazy"><div><b>' + esc(tA.team) + '</b><div style="font-size:11.5px;color:var(--ds-slate)">' + esc(tA.manager) + ' · ' + tA.wins + '-' + tA.losses + '</div></div></div>' +
            '<div class="ds-riv-pts' + ((h2h.wins || 0) >= (h2h.losses || 0) ? ' win' : '') + '">' + (h2h.wins || 0) + ' W</div>' +
          '</div>' +
          '<div class="ds-riv-mid">VS<small>' + ((h2h.wins || 0) + (h2h.losses || 0)) + ' GAMES</small></div>' +
          '<div class="ds-riv-side r">' +
            '<div class="ds-riv-who"><img src="' + esc(tB.avatar || "championship-trophy.webp") + '" alt="" loading="lazy"><div><b>' + esc(tB.team) + '</b><div style="font-size:11.5px;color:var(--ds-slate)">' + esc(tB.manager) + ' · ' + tB.wins + '-' + tB.losses + '</div></div></div>' +
            '<div class="ds-riv-pts' + ((h2h.losses || 0) > (h2h.wins || 0) ? ' win' : '') + '">' + (h2h.losses || 0) + ' W</div>' +
          '</div>' +
        '</div>' +
        '<div class="ds-sbar"><div class="a" style="width:' + pctA + '%"></div><div class="b" style="width:' + (100 - pctA) + '%"></div></div>' +
        (meetings.length ? (
          '<div class="ds-meetings">' +
            meetings.slice(0, 8).map(m =>
              '<span class="' + (m.aWon ? 'w' : '') + '">' + esc(m.season) + ' Wk' + m.week + ': ' + Number(m.aPts).toFixed(1) + '–' + Number(m.bPts).toFixed(1) + '</span>'
            ).join("") +
          '</div>'
        ) : '<div style="font-size:12px;color:var(--ds-slate)">Historical game-by-game meetings load automatically from Sleeper archive.</div>') +
      '</article>';

    document.getElementById("dsCmpA")?.addEventListener("change", e => { compareOwnerA = e.target.value; renderRivalryCompare(); });
    document.getElementById("dsCmpB")?.addEventListener("change", e => { compareOwnerB = e.target.value; renderRivalryCompare(); });
  }

  // =========================================================================
  // RENDER: TRANSACTIONS (Live Sleeper Trades & Waivers)
  // =========================================================================
  async function loadTransactionsFeed() {
    if (txLoading) return;
    txLoading = true;
    renderTransactionsPage();
    try {
      let raw = [];
      if (typeof LEAGUE_ID !== "undefined") {
        const rounds = [];
        for (let r = 1; r <= 18; r++) rounds.push(r);
        const batches = await Promise.all(rounds.map(r =>
          fetch("https://api.sleeper.app/v1/league/" + LEAGUE_ID + "/transactions/" + r)
            .then(res => res.ok ? res.json() : [])
            .catch(() => [])
        ));
        batches.forEach(arr => { if (Array.isArray(arr)) raw = raw.concat(arr); });
      }
      // Deduplicate by transaction_id and sort newest first
      const seen = new Set();
      txCache = raw.filter(tx => {
        if (!tx || tx.status !== "complete") return false;
        const id = tx.transaction_id || JSON.stringify(tx);
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      }).sort((a, b) => Number(b.status_updated || b.created || 0) - Number(a.status_updated || a.created || 0));
    } catch (_) {
      txCache = [];
    } finally {
      txLoading = false;
      renderTransactionsPage();
    }
  }

  function renderTransactionsPage() {
    const mount = document.getElementById("dsTransactionsMount");
    if (!mount) return;
    const teams = getTeams();
    const list = Array.isArray(txCache) ? txCache : [];
    const tradesCount = list.filter(x => x.type === "trade").length;
    const waiversCount = list.filter(x => x.type === "waiver").length;
    const faCount = list.filter(x => x.type === "free_agent").length;

    const filtered = list.filter(tx => {
      if (txFilterType !== "all" && tx.type !== txFilterType) return false;
      if (txFilterTeam !== "all") {
        const rid = Number(txFilterTeam);
        if (!Array.isArray(tx.roster_ids) || !tx.roster_ids.includes(rid)) return false;
      }
      return true;
    });

    const teamOpts = '<option value="all">All 12 Franchises</option>' +
      teams.map(t => '<option value="' + t.rosterId + '"' + (String(t.rosterId) === String(txFilterTeam) ? ' selected' : '') + '>' + esc(t.team) + '</option>').join("");

    const rowsHtml = filtered.slice(0, 60).map(tx => {
      const dt = tx.status_updated || tx.created ? new Date(tx.status_updated || tx.created).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "2026";
      const involved = (tx.roster_ids || []).map(rid => {
        const tm = getTeamByRoster(rid);
        return tm ? tm.team : ("Roster #" + rid);
      });
      const bid = tx.settings && tx.settings.waiver_bid != null ? ("$" + tx.settings.waiver_bid + " FAAB") : "";
      const addsCount = tx.adds ? Object.keys(tx.adds).length : 0;
      const dropsCount = tx.drops ? Object.keys(tx.drops).length : 0;
      const picksCount = Array.isArray(tx.draft_picks) ? tx.draft_picks.length : 0;
      const badgeCls = tx.type === "trade" ? "gold" : (tx.type === "waiver" ? "emerald" : "");
      const label = tx.type === "trade" ? "TRADE" : (tx.type === "waiver" ? "WAIVER" : "FREE AGENT");
      const summary = tx.type === "trade"
        ? (addsCount + " player" + (addsCount === 1 ? "" : "s") + (picksCount ? (" + " + picksCount + " pick" + (picksCount === 1 ? "" : "s")) : ""))
        : ("+" + addsCount + " added" + (dropsCount ? (" / -" + dropsCount + " dropped") : "") + (bid ? (" · " + bid) : ""));
      return '<tr>' +
        '<td>' + esc(dt) + '</td>' +
        '<td><span class="ds-badge ' + badgeCls + '">' + label + '</span></td>' +
        '<td><b>' + esc(involved.join(" ⇄ ")) + '</b></td>' +
        '<td>' + esc(summary) + '</td>' +
        '<td class="n">Wk ' + esc(tx.leg || "—") + '</td>' +
      '</tr>';
    }).join("");

    mount.innerHTML =
      '<div class="ds-grid-3">' +
        '<div class="ds-card"><div class="ds-eyebrow">2026 Trades</div><div style="font-size:28px;font-weight:700;color:var(--ds-gold-hi)">' + tradesCount + '</div><div style="font-size:12px;color:var(--ds-slate)">$1 per team ($2 total) per trade</div></div>' +
        '<div class="ds-card"><div class="ds-eyebrow">Waiver Claims</div><div style="font-size:28px;font-weight:700;color:#4ade80">' + waiversCount + '</div><div style="font-size:12px;color:var(--ds-slate)">$1 league tax per claim</div></div>' +
        '<div class="ds-card"><div class="ds-eyebrow">Free Agent Moves</div><div style="font-size:28px;font-weight:700;color:#fff">' + faCount + '</div><div style="font-size:12px;color:var(--ds-slate)">Live from Sleeper API</div></div>' +
      '</div>' +
      '<article class="ds-card">' +
        '<div class="ds-chead">' +
          '<h3>2026 Transaction Wire</h3>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
            '<select id="dsTxType" class="ds-select" aria-label="Filter by type">' +
              '<option value="all"' + (txFilterType === "all" ? " selected" : "") + '>All Moves</option>' +
              '<option value="trade"' + (txFilterType === "trade" ? " selected" : "") + '>Trades Only</option>' +
              '<option value="waiver"' + (txFilterType === "waiver" ? " selected" : "") + '>Waivers Only</option>' +
              '<option value="free_agent"' + (txFilterType === "free_agent" ? " selected" : "") + '>Free Agents</option>' +
            '</select>' +
            '<select id="dsTxTeam" class="ds-select" aria-label="Filter by franchise">' + teamOpts + '</select>' +
          '</div>' +
        '</div>' +
        (txLoading
          ? '<p style="color:var(--ds-slate)">Loading 2026 transactions from Sleeper…</p>'
          : (filtered.length
              ? '<div class="ds-table-wrap"><table class="ds-table"><thead><tr><th>Date</th><th>Type</th><th>Franchise(s)</th><th>Details</th><th class="n">Week</th></tr></thead><tbody>' + rowsHtml + '</tbody></table></div>'
              : '<p style="color:var(--ds-slate)">No completed 2026 transactions match this filter yet.</p>')) +
      '</article>';

    document.getElementById("dsTxType")?.addEventListener("change", e => { txFilterType = e.target.value; renderTransactionsPage(); });
    document.getElementById("dsTxTeam")?.addEventListener("change", e => { txFilterTeam = e.target.value; renderTransactionsPage(); });
  }

  // =========================================================================
  // RENDER: MY FRANCHISE
  // =========================================================================
  // Bridge for the Franchises redesign (franchise-page.js): exposes the existing
  // Manager Rating calculation and weekly-score loader without changing them.
  window.NutFranchiseBridge = {
    computeAdvancedMetrics,
    ensureWeeklyScores,
    weeklyReady: function () { return Array.isArray(weeklyScoresCache); },
    getTrophyBg
  };

  function renderFranchisePage() {
    if (window.NutFranchisePage) { window.NutFranchisePage.render(); return; }
    const mount = document.getElementById("dsFranchiseMount");
    if (!mount) return;
    const { rows } = computeAdvancedMetrics();
    if (!rows.length) return;

    const ownerId = getActiveOwnerId();
    const row = ownerId ? (rows.find(r => r.team.ownerId === ownerId) || null) : null;
    const teamOpts = '<option value="">Choose a franchise…</option>' + rows.map(r =>
      '<option value="' + esc(r.team.ownerId) + '"' + (row && r.team.ownerId === row.team.ownerId ? ' selected' : '') + '>' + esc(r.team.team) + ' (' + esc(r.team.manager) + ')</option>'
    ).join("");
    const bindPicker = () => {
      document.querySelectorAll("#dsFranchisePicker, [data-ds-franchise]").forEach(el => {
        if (el.tagName === "SELECT") el.addEventListener("change", e => {
          selectedFranchiseOwnerId = e.target.value || null;
          renderFranchisePage();
        });
        else el.addEventListener("click", () => {
          selectedFranchiseOwnerId = el.getAttribute("data-ds-franchise");
          renderFranchisePage();
        });
      });
    };
    if (!row) {
      mount.innerHTML =
        '<article class="ds-card" style="margin-bottom:16px">' +
          '<div class="ds-team-picker">' +
            '<label for="dsFranchisePicker">Franchise</label>' +
            '<select id="dsFranchisePicker" class="ds-select">' + teamOpts + '</select>' +
          '</div>' +
          '<p style="margin:0;color:var(--ds-slate)">Choose any team to see its franchise profile.</p>' +
          '<div class="ds-team-grid">' + getTeams().map(team =>
            '<button type="button" data-ds-franchise="' + esc(team.ownerId) + '">' +
              '<img src="' + esc(team.avatar || "championship-trophy.webp") + '" alt="" loading="lazy">' +
              '<span><b>' + esc(team.team) + '</b><small>' + esc(team.manager || "") + ' · ' + team.wins + '-' + team.losses + '</small></span>' +
            '</button>'
          ).join("") + '</div>' +
        '</article>';
      bindPicker();
      return;
    }
    const t = row.team;

    // Best rivals & toughest nemeses from HEAD_TO_HEAD
    const h2hList = [];
    if (typeof HEAD_TO_HEAD !== "undefined" && HEAD_TO_HEAD && HEAD_TO_HEAD[t.ownerId]) {
      Object.entries(HEAD_TO_HEAD[t.ownerId]).forEach(([oppId, rec]) => {
        const opp = getTeamByOwner(oppId);
        if (!opp) return;
        const g = (rec.wins || 0) + (rec.losses || 0);
        if (!g) return;
        h2hList.push({ opp, wins: rec.wins || 0, losses: rec.losses || 0, diff: (rec.wins || 0) - (rec.losses || 0) });
      });
    }
    const bestRivals = h2hList.slice().sort((a, b) => b.diff - a.diff).slice(0, 3);
    const nemeses = h2hList.slice().sort((a, b) => a.diff - b.diff).slice(0, 3);

    const ratingBars = [
      { lbl: "2026 Win % (30%)", val: Math.round(row.winPct * 100) },
      { lbl: "All-Play % (30%)", val: Math.round(row.apPct * 100) },
      { lbl: "Scoring Rank (20%)", val: Math.round(row.pfPct * 100) },
      { lbl: "Power Index (20%)", val: Math.round(row.pwrPct * 100) }
    ].map(b =>
      '<div class="ds-bar-row"><span>' + b.lbl + '</span><div class="ds-bar-track"><div class="ds-bar-fill" style="width:' + b.val + '%"></div></div><span style="text-align:right;font-weight:700">' + b.val + '</span></div>'
    ).join("");

    mount.innerHTML =
      '<article class="ds-card" style="margin-bottom:16px">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap">' +
          '<div style="display:flex;align-items:center;gap:14px">' +
            '<img src="' + esc(t.avatar || "championship-trophy.webp") + '" alt="' + esc(t.team) + '" style="width:62px;height:62px;border-radius:50%;object-fit:cover;border:2px solid var(--ds-gold)">' +
            '<div>' +
              '<div class="ds-eyebrow">Franchise Profile</div>' +
              '<h3 class="ds-serif" style="margin:0;font-size:24px;color:#fff">' + esc(t.team) + '</h3>' +
              '<div style="font-size:13px;color:var(--ds-slate)">Manager: <b>' + esc(t.manager) + '</b> · 2026 Record: <b>' + row.wins + '-' + row.losses + '</b> · PF: <b>' + row.fpts.toFixed(1) + '</b></div>' +
            '</div>' +
          '</div>' +
          '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">' +
            '<select id="dsFranchisePicker" class="ds-select" aria-label="Switch franchise">' + teamOpts + '</select>' +
          '</div>' +
        '</div>' +
      '</article>' +

      '<div class="ds-grid-2-eq">' +
        '<article class="ds-card">' +
          '<div class="ds-chead"><h3>Owner Trophy Case</h3><span class="ds-badge gold">' + row.titles + ' Title' + (row.titles === 1 ? '' : 's') + '</span></div>' +
          '<div class="ds-shelf">' +
            '<img class="ds-shelf-bg" src="' + esc(getTrophyBg(t.ownerId)) + '" alt="' + esc(t.team) + ' Trophy Case" loading="lazy">' +
            '<div class="ds-shelf-overlay">' +
              '<div class="ds-plaque">Championships: <b>' + row.titles + '</b></div>' +
              '<div class="ds-plaque">Runner-Ups: <b>' + row.runnerUps + '</b></div>' +
              '<div class="ds-plaque">Playoff Apps: <b>' + row.playoffApps + '</b></div>' +
            '</div>' +
          '</div>' +
        '</article>' +

        '<article class="ds-card">' +
          '<div class="ds-chead"><h3>2026 Manager Rating*</h3><span class="ds-badge emerald" style="font-size:14px">' + row.managerRating + ' / 100</span></div>' +
          '<div class="ds-bar-list">' + ratingBars + '</div>' +
          '<div class="ds-formula-note">* <b>League-calculated metric:</b> Weighted blend of 2026 Win%, All-Play%, Points-For Percentile, and Power Rank Percentile from live Sleeper data.</div>' +
        '</article>' +
      '</div>' +

      '<div class="ds-grid-2-eq">' +
        '<article class="ds-card">' +
          '<div class="ds-chead"><h3>Best Matchup Rivals</h3><span class="ds-badge emerald">All-Time H2H</span></div>' +
          (bestRivals.length ? bestRivals.map(x =>
            '<div style="display:flex;justify-content:space-between;padding:7px 0;border-bottom:1px solid #222d40"><span>' + esc(x.opp.team) + '</span><b class="ds-luck-pos">' + x.wins + '–' + x.losses + '</b></div>'
          ).join("") : '<p style="color:var(--ds-slate);margin:0">Loading H2H history…</p>') +
        '</article>' +
        '<article class="ds-card">' +
          '<div class="ds-chead"><h3>Toughest Nemeses</h3><span class="ds-badge gold">All-Time H2H</span></div>' +
          (nemeses.length ? nemeses.map(x =>
            '<div style="display:flex;justify-content:space-between;padding:7px 0;border-bottom:1px solid #222d40"><span>' + esc(x.opp.team) + '</span><b class="ds-luck-neg">' + x.wins + '–' + x.losses + '</b></div>'
          ).join("") : '<p style="color:var(--ds-slate);margin:0">Loading H2H history…</p>') +
        '</article>' +
      '</div>';

    bindPicker();
  }

  // =========================================================================
  // RENDER: AWARDS (Auto-Calculated + Past Champions)
  // =========================================================================
  function renderAwardsPage() { if (window.NutPages) return;
    const mount = document.getElementById("dsAwardsMount");
    if (!mount) return;
    const { rows, topSingleWeek, biggestBlowout } = computeAdvancedMetrics();
    const scoringLeader = rows.slice().sort((a, b) => b.fpts - a.fpts)[0];
    const seed1 = rows[0];
    const luckiest = rows.slice().sort((a, b) => b.luck - a.luck)[0];
    const unluckiest = rows.slice().sort((a, b) => a.luck - b.luck)[0];
    const swTeam = topSingleWeek ? getTeamByRoster(topSingleWeek.rosterId) : null;
    const boW = biggestBlowout ? getTeamByRoster(biggestBlowout.winnerId) : null;
    const boL = biggestBlowout ? getTeamByRoster(biggestBlowout.loserId) : null;

    const awards = [
      { title: "Scoring Champion", winner: scoringLeader ? scoringLeader.team.team : "—", stat: scoringLeader ? (scoringLeader.fpts.toFixed(1) + " PF") : "—", tag: "Auto-calculated" },
      { title: "Regular Season #1 Seed", winner: seed1 ? seed1.team.team : "—", stat: seed1 ? (seed1.wins + "-" + seed1.losses) : "—", tag: "Live Standings" },
      { title: "Luckiest Schedule", winner: luckiest ? luckiest.team.team : "—", stat: luckiest ? ("+" + luckiest.luck.toFixed(1) + " vs All-Play") : "—", tag: "Auto-calculated" },
      { title: "Unluckiest Schedule", winner: unluckiest ? unluckiest.team.team : "—", stat: unluckiest ? (unluckiest.luck.toFixed(1) + " vs All-Play") : "—", tag: "Auto-calculated" },
      { title: "Single-Week Explosion", winner: swTeam ? swTeam.team : "Loading…", stat: topSingleWeek ? (topSingleWeek.pts.toFixed(1) + " pts (Wk " + topSingleWeek.week + ")") : "—", tag: "Live Sleeper" },
      { title: "Biggest Blowout", winner: boW ? boW.team : "Loading…", stat: biggestBlowout && boL ? ("+" + biggestBlowout.margin.toFixed(1) + " over " + boL.team + " (Wk " + biggestBlowout.week + ")") : "—", tag: "Live Sleeper" }
    ];

    const history = (typeof FALLBACK_HISTORY !== "undefined" && Array.isArray(FALLBACK_HISTORY)) ? FALLBACK_HISTORY : [];

    mount.innerHTML =
      '<div class="ds-grid-3">' +
        awards.map(a =>
          '<article class="ds-card">' +
            '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">' +
              '<span class="ds-eyebrow" style="margin:0">' + esc(a.title) + '</span>' +
              '<span class="ds-badge">' + esc(a.tag) + '</span>' +
            '</div>' +
            '<div class="ds-serif" style="font-size:20px;color:#fff;font-weight:700">' + esc(a.winner) + '</div>' +
            '<div style="font-size:13px;color:var(--ds-gold-hi);margin-top:4px;font-weight:600">' + esc(a.stat) + '</div>' +
          '</article>'
        ).join("") +
      '</div>' +

      '<article class="ds-card">' +
        '<div class="ds-chead">' +
          '<h3>Past Champions &amp; Runners-Up (2023–2026)</h3>' +
          '<span class="ds-badge gold">League Hall of Fame</span>' +
        '</div>' +
        '<div class="ds-grid-3">' +
          history.map(h => {
            const yr = h.season || h.year || "";
            const chName = h.champion && typeof h.champion === "object" ? h.champion.team : (h.champion || "—");
            const chMgr = h.champion && typeof h.champion === "object" ? h.champion.manager : "";
            const ruName = h.runnerUp && typeof h.runnerUp === "object" ? h.runnerUp.team : (h.runnerUp || "—");
            const tbName = h.toiletBowlChamp && typeof h.toiletBowlChamp === "object" ? h.toiletBowlChamp.team : "";
            return '<div style="background:#0f1521;border:1px solid #2b374d;border-radius:12px;padding:14px">' +
              '<div style="display:flex;align-items:center;gap:10px;margin-bottom:10px">' +
                '<img src="championship-trophy.webp" alt="Championship Trophy" loading="lazy" style="width:42px;height:42px;object-fit:contain">' +
                '<div><div class="ds-eyebrow" style="margin:0">' + esc(yr) + ' Season</div><b style="color:#fff;font-size:15px">' + esc(chName) + '</b>' + (chMgr ? '<div style="font-size:11.5px;color:var(--ds-slate)">' + esc(chMgr) + '</div>' : '') + '</div>' +
              '</div>' +
              '<div style="font-size:12.5px;color:var(--ds-slate)">Runner-Up: <b style="color:#e2e8f0">' + esc(ruName) + '</b></div>' +
              (tbName ? '<div style="font-size:12px;color:var(--ds-gold);margin-top:3px">Toilet Bowl: ' + esc(tbName) + '</div>' : '') +
            '</div>';
          }).join("") +
        '</div>' +
      '</article>';
  }

  // =========================================================================
  // RENDER: NUTCAST & LEDGER HERO PLAYER + ARCHIVE (Matches Mockup Page 02)
  // =========================================================================
  function renderNutcastPage() {
    const mount = document.getElementById("dsNutcastHero");
    if (!mount) return;
    const list = (typeof NUTCAST_MANIFEST !== "undefined" && Array.isArray(NUTCAST_MANIFEST)) ? NUTCAST_MANIFEST : [];
    if (!list.length) {
      mount.innerHTML = '<article class="ds-card" style="margin-bottom:16px"><p style="margin:0;color:var(--ds-slate)">Loading Nutcast episodes…</p></article>';
      return;
    }
    if (selectedNutcastIdx >= list.length) selectedNutcastIdx = 0;
    const ep = list[selectedNutcastIdx];
    const audioSrc = resolveEpisodeAudio(ep);

    let waveHtml = "";
    for (let i = 0; i < 64; i++) {
      const h = Math.min(34, 7 + Math.abs(Math.sin(i * 0.52) * 18 + Math.sin(i * 1.45) * 7));
      waveHtml += '<i data-i="' + i + '" style="height:' + h.toFixed(1) + 'px"></i>';
    }

    // Build ledger recap highlights from LAST_RECAP or LAST_MATCHUPS
    const pairsSrc = (typeof LAST_RECAP !== "undefined" && LAST_RECAP && Array.isArray(LAST_RECAP.pairs) && LAST_RECAP.pairs.length)
      ? LAST_RECAP
      : ((typeof LAST_MATCHUPS !== "undefined" && LAST_MATCHUPS && Array.isArray(LAST_MATCHUPS.pairs)) ? LAST_MATCHUPS : { week: ep.week, pairs: [] });

    const recapItems = (pairsSrc.pairs || []).map(m => {
      const a = getTeamByRoster(m.a) || { team: "Team " + m.a };
      const b = getTeamByRoster(m.b) || { team: "Team " + m.b };
      const aPts = typeof m.aPoints === "number" ? m.aPoints : null;
      const bPts = typeof m.bPoints === "number" ? m.bPoints : null;
      if (aPts !== null && bPts !== null) {
        const winA = aPts >= bPts;
        const w = winA ? a : b, l = winA ? b : a;
        const wp = winA ? aPts : bPts, lp = winA ? bPts : aPts;
        const margin = (wp - lp).toFixed(2);
        return '<div class="ds-ledger-item">' +
          '<div class="ds-ledger-item-title">' + esc(w.team) + ' (' + wp.toFixed(2) + ') defeats ' + esc(l.team) + ' (' + lp.toFixed(2) + ')</div>' +
          '<div class="ds-ledger-item-sub">Margin: +' + margin + ' pts · Week ' + (pairsSrc.week || ep.week) + ' Sleeper Final</div>' +
        '</div>';
      }
      return '<div class="ds-ledger-item">' +
        '<div class="ds-ledger-item-title">' + esc(a.team) + ' vs ' + esc(b.team) + '</div>' +
        '<div class="ds-ledger-item-sub">Week ' + (pairsSrc.week || ep.week) + ' Matchup</div>' +
      '</div>';
    }).join("");

    const archiveRows = list.slice(0, 10).map((item, idx) => {
      const itemVideo = resolveEpisodeVideo(item);
      const itemPoster = resolveEpisodePoster(item);
      const media = itemVideo
        ? '<span class="ds-ep-thumb" aria-hidden="true">' +
            (itemPoster ? '<img src="' + esc(itemPoster) + '" alt="" loading="lazy">' : '') +
            '<span class="ds-ep-thumb-play">&#9654;</span>' +
          '</span>'
        : '';
      return '<button type="button" class="ds-ep-row' + (itemVideo ? ' has-video' : '') + (idx === selectedNutcastIdx ? ' active' : '') + '" data-ep-idx="' + idx + '">' +
        '<span class="ds-ep-wk">' + esc(episodeWeekLabel(item)) + '</span>' +
        media +
        '<span class="ds-ep-title">' + esc(item.title || ("Week " + item.week + " Recap")) + '</span>' +
        (itemVideo
          ? '<span class="ds-ep-dur ds-ep-video-badge">&#9654; VIDEO</span>'
          : '<span class="ds-ep-dur">' + esc(item.durationLabel || "MP3") + '</span>') +
      '</button>';
    }).join("");

    const videoSrc = resolveEpisodeVideo(ep);
    const posterSrc = resolveEpisodePoster(ep);
    const eyebrow = 'THE NUTCAST · ' + (ep.label ? esc(ep.label) : 'WEEK ' + esc(ep.week)) + ' · ' + esc(ep.season || "2026");
    const epTitle = esc(ep.title || ("Week " + ep.week + " Recap"));

    let stageHtml;
    if (videoSrc) {
      // Video episode: 16:9 HTML5 player is the hero.
      stageHtml =
        '<article class="ds-card ds-nutcast-stage-card ds-nc-video-card" style="padding:0;overflow:hidden;margin-bottom:16px">' +
          '<div class="ds-nc-video-frame">' +
            '<video class="ds-nc-video" id="dsNutcastVideo" controls playsinline webkit-playsinline preload="metadata"' +
              (posterSrc ? ' poster="' + esc(posterSrc) + '"' : '') +
              ' aria-label="' + epTitle + '">' +
              '<source src="' + esc(videoSrc) + '" type="video/mp4">' +
              'Your browser does not support video playback.' +
            '</video>' +
          '</div>' +
          '<div class="ds-nc-stage-bar ds-nc-video-bar">' +
            '<div class="ds-nc-stage-top">' +
              '<div class="ds-nc-video-meta">' +
                '<div class="ds-nc-video-eyebrow-row">' +
                  '<span class="ds-eyebrow" style="margin:0">' + eyebrow + '</span>' +
                  '<span class="ds-nc-video-chip">&#9654; VIDEO</span>' +
                  (ep.placeholder ? '<span class="ds-nc-video-chip placeholder">PLACEHOLDER CLIP</span>' : '') +
                '</div>' +
                '<h3 class="ds-serif" style="margin:4px 0 0;font-size:22px;color:#fff">' + epTitle + '</h3>' +
                (ep.synopsis ? '<p class="ds-nc-video-synopsis">' + esc(ep.synopsis) + '</p>' : '') +
              '</div>' +
              '<div class="ds-nc-video-actions">' +
                (audioSrc ? '<button type="button" class="ds-nc-audio-link" id="dsNutcastAudioOnlyBtn" aria-expanded="false" aria-controls="dsNutcastAudioOnly">&#127911; Listen to audio only</button>' : '') +
              '</div>' +
            '</div>' +
            (audioSrc
              ? '<div class="ds-nc-audio-only" id="dsNutcastAudioOnly" hidden>' +
                  '<audio controls preload="none" src="' + esc(audioSrc) + '" aria-label="Audio-only version"></audio>' +
                '</div>'
              : '') +
          '</div>' +
        '</article>';
    } else {
      stageHtml =
      '<article class="ds-card ds-nutcast-stage-card" style="padding:0;overflow:hidden;margin-bottom:16px">' +
        '<div class="ds-nc-hero-banner">' +
          '<picture>' +
            '<source media="(max-width:600px)" srcset="nutcast-banner-mobile.webp">' +
            '<img src="nutcast-banner-desk.webp" alt="The Nutcast Studio Banner">' +
          '</picture>' +
        '</div>' +
        '<div class="ds-nc-stage-bar">' +
          '<div class="ds-nc-stage-top">' +
            '<div>' +
              '<div class="ds-eyebrow" style="margin:0">THE NUTCAST · WEEK ' + esc(ep.week) + ' · ' + esc(ep.season || "2026") + '</div>' +
              '<h3 class="ds-serif" style="margin:4px 0 0;font-size:22px;color:#fff">' + esc(ep.title || ("Week " + ep.week + " Recap")) + '</h3>' +
            '</div>' +
            '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
              '<button type="button" class="ds-btn emerald" id="dsNutcastPagePlayBtn">▶ Play Episode</button>' +
              (audioSrc ? '<a class="ds-btn ghost" href="' + esc(audioSrc) + '" download>Download MP3</a>' : '') +
            '</div>' +
          '</div>' +
          '<div class="ds-nc-controls" style="margin-top:12px">' +
            '<div class="ds-bars" id="dsNutcastPageWave" title="Seek episode">' + waveHtml + '</div>' +
            '<span id="dsNutcastPageTime" style="font-size:12px;color:var(--ds-slate);white-space:nowrap;min-width:74px;text-align:right">0:00 / ' + esc(ep.durationLabel || "MP3") + '</span>' +
          '</div>' +
        '</div>' +
      '</article>';
    }

    mount.innerHTML =
      stageHtml +
      '</article>' +
      '<div class="ds-grid-2" style="margin-bottom:16px">' +
        '<article class="ds-card">' +
          '<div class="ds-chead"><h3>The Week ' + esc(pairsSrc.week || ep.week) + ' Ledger</h3><span class="ds-badge gold">' + esc((pairsSrc.pairs || []).length + ' GAMES') + '</span></div>' +
          '<div class="ds-ledger-list">' + (recapItems || '<p style="color:var(--ds-slate);margin:0">Loading weekly recap scores…</p>') + '</div>' +
        '</article>' +
        '<article class="ds-card">' +
          '<div class="ds-chead"><h3>' + esc(ep.season || "2026") + ' Episode Archive</h3><span class="ds-badge">' + list.length + ' Episodes</span></div>' +
          '<div class="ds-ep-list">' + archiveRows + '</div>' +
        '</article>' +
      '</div>';

    // Wire episode switcher
    mount.querySelectorAll(".ds-ep-row[data-ep-idx]").forEach(btn => {
      btn.addEventListener("click", () => {
        const nextIdx = Number(btn.getAttribute("data-ep-idx") || 0);
        if (nextIdx === selectedNutcastIdx) return;
        selectedNutcastIdx = nextIdx;
        if (nutcastPageAudioEl) { try { nutcastPageAudioEl.pause(); } catch (_) {} }
        renderNutcastPage();
        const pBtn = document.getElementById("dsNutcastPagePlayBtn");
        if (pBtn) pBtn.click();
        const vid = document.getElementById("dsNutcastVideo");
        if (vid) {
          const card = vid.closest(".ds-nutcast-stage-card");
          if (card && card.scrollIntoView) card.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      });
    });

    // Video episode: "Listen to audio only" reveals the MP3 player; keep the two from overlapping.
    const audioOnlyBtn = document.getElementById("dsNutcastAudioOnlyBtn");
    const audioOnlyBox = document.getElementById("dsNutcastAudioOnly");
    const videoEl = document.getElementById("dsNutcastVideo");
    if (audioOnlyBtn && audioOnlyBox) {
      const audioOnlyEl = audioOnlyBox.querySelector("audio");
      audioOnlyBtn.addEventListener("click", () => {
        const open = audioOnlyBox.hidden;
        audioOnlyBox.hidden = !open;
        audioOnlyBtn.setAttribute("aria-expanded", open ? "true" : "false");
        audioOnlyBtn.innerHTML = open ? "&#127911; Hide audio player" : "&#127911; Listen to audio only";
        if (open) {
          if (videoEl) { try { videoEl.pause(); } catch (_) {} }
          if (audioOnlyEl) { const pr = audioOnlyEl.play(); if (pr && pr.catch) pr.catch(() => {}); }
        } else if (audioOnlyEl) {
          try { audioOnlyEl.pause(); } catch (_) {}
        }
      });
      if (videoEl && audioOnlyEl) {
        videoEl.addEventListener("play", () => { try { audioOnlyEl.pause(); } catch (_) {} });
      }
    }

    // Wire page audio player
    const playBtn = document.getElementById("dsNutcastPagePlayBtn");
    const wave = document.getElementById("dsNutcastPageWave");
    const timeEl = document.getElementById("dsNutcastPageTime");
    if (playBtn && audioSrc) {
      if (!nutcastPageAudioEl || nutcastPageAudioEl.getAttribute("data-src") !== audioSrc) {
        if (nutcastPageAudioEl) { try { nutcastPageAudioEl.pause(); } catch (_) {} }
        nutcastPageAudioEl = new Audio(audioSrc);
        nutcastPageAudioEl.preload = "metadata";
        nutcastPageAudioEl.setAttribute("data-src", audioSrc);
      }
      const fmt = s => {
        if (!isFinite(s)) return "0:00";
        const m = Math.floor(s / 60);
        const sec = Math.floor(s % 60);
        return m + ":" + (sec < 10 ? "0" : "") + sec;
      };
      const syncUi = () => {
        playBtn.textContent = nutcastPageAudioEl.paused ? "▶ Play Episode" : "❚❚ Pause Episode";
        const dur = nutcastPageAudioEl.duration || 0;
        const cur = nutcastPageAudioEl.currentTime || 0;
        if (timeEl) timeEl.textContent = fmt(cur) + " / " + (dur ? fmt(dur) : (ep.durationLabel || "MP3"));
        if (wave && dur > 0) {
          const bars = wave.querySelectorAll("i");
          const activeCount = Math.round((cur / dur) * bars.length);
          bars.forEach((b, i) => b.classList.toggle("on", i < activeCount));
        }
      };
      nutcastPageAudioEl.ontimeupdate = syncUi;
      nutcastPageAudioEl.onplay = syncUi;
      nutcastPageAudioEl.onpause = syncUi;
      nutcastPageAudioEl.onended = syncUi;
      nutcastPageAudioEl.onloadedmetadata = syncUi;
      playBtn.onclick = () => {
        if (nutcastPageAudioEl.paused) {
          const p = nutcastPageAudioEl.play();
          if (p && typeof p.then === "function") p.then(syncUi).catch(syncUi);
        } else {
          nutcastPageAudioEl.pause();
        }
        syncUi();
      };
      if (wave) {
        wave.onclick = e => {
          if (!nutcastPageAudioEl.duration) return;
          const rect = wave.getBoundingClientRect();
          const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
          nutcastPageAudioEl.currentTime = ratio * nutcastPageAudioEl.duration;
          syncUi();
        };
      }
      syncUi();
    }
  }

  // =========================================================================
  // RENDER: PLAYOFFS CHAMPIONSHIP SPOTLIGHT (Matches Mockup Page 04)
  // =========================================================================
  function renderPlayoffsHero() {
    const mount = document.getElementById("dsPlayoffsHero");
    if (!mount) return;
    const { rows } = computeAdvancedMetrics();
    const s1 = rows[0] ? rows[0].team.team : "#1 Seed";
    const s2 = rows[2] ? rows[2].team.team : (rows[1] ? rows[1].team.team : "#2 Seed");
    mount.innerHTML =
      '<div class="ds-playoffs-spotlight">' +
        '<img src="championship-trophy.webp" alt="Championship Trophy" class="ds-po-trophy">' +
        '<div class="ds-po-center">' +
          '<div class="ds-eyebrow" style="margin:0">THE NUT CHAMPIONSHIP · 2026 POSTSEASON</div>' +
          '<h3 class="ds-serif" style="margin:4px 0 6px;font-size:24px;color:#fff">#1 ' + esc(s1) + ' vs. Top Contenders</h3>' +
          '<p style="margin:0;color:var(--ds-slate);font-size:13px">Top 6 seeds battle in single-elimination for The NUT Championship; bottom 6 fight to avoid the Toilet Bowl.</p>' +
        '</div>' +
        '<img src="runnerup-trophy.webp" alt="Runner-Up Trophy" class="ds-po-trophy">' +
      '</div>';
  }

  // =========================================================================
  // RENDER: MATCHUPS DARK SPORTSBOOK SCOREBOARD (Matches Mockup Page 05)
  // =========================================================================
  function renderMatchupsSlate() {
    const mount = document.getElementById("dsMatchupsSlate");
    if (!mount) return;
    const lm = (typeof LAST_MATCHUPS !== "undefined" && LAST_MATCHUPS) ? LAST_MATCHUPS : null;
    if (!lm || !Array.isArray(lm.pairs) || !lm.pairs.length) {
      mount.innerHTML = '<article class="ds-card" style="margin-bottom:16px"><p style="margin:0;color:var(--ds-slate)">Loading live Sleeper scoreboard…</p></article>';
      return;
    }

    const gotw = (typeof GOTW_PICK !== "undefined") ? GOTW_PICK : null;
    const cardsHtml = lm.pairs.map((m, idx) => {
      const a = getTeamByRoster(m.a) || { team: "Team " + m.a, wins: 0, losses: 0 };
      const b = getTeamByRoster(m.b) || { team: "Team " + m.b, wins: 0, losses: 0 };
      const hasScores = typeof m.aPoints === "number" && typeof m.bPoints === "number";
      const aLead = hasScores && m.aPoints > m.bPoints;
      const bLead = hasScores && m.bPoints > m.aPoints;
      const margin = hasScores ? Math.abs(m.aPoints - m.bPoints).toFixed(2) : null;
      const isGotw = gotw && ((gotw.a === m.a && gotw.b === m.b) || (gotw.a === m.b && gotw.b === m.a));

      return '<article class="ds-mu-card' + (isGotw ? ' gotw' : '') + '">' +
        '<div class="ds-mu-head">' +
          '<span>' + (isGotw ? '★ GAME OF THE WEEK' : ('MATCHUP ' + (idx + 1))) + '</span>' +
          '<span>' + (margin !== null ? ('MARGIN ' + margin) : ('WEEK ' + lm.week)) + '</span>' +
        '</div>' +
        '<div class="ds-mu-row' + (aLead ? ' lead' : '') + '">' +
          '<div class="ds-mu-team">' +
            '<img src="' + esc(a.avatar || "championship-trophy.webp") + '" alt="" loading="lazy">' +
            '<span><b>' + esc(a.team) + '</b> <small>(' + (a.wins || 0) + '-' + (a.losses || 0) + ')</small></span>' +
          '</div>' +
          '<div class="ds-mu-score">' + (typeof m.aPoints === "number" ? m.aPoints.toFixed(2) : "—") + '</div>' +
        '</div>' +
        '<div class="ds-mu-row' + (bLead ? ' lead' : '') + '">' +
          '<div class="ds-mu-team">' +
            '<img src="' + esc(b.avatar || "championship-trophy.webp") + '" alt="" loading="lazy">' +
            '<span><b>' + esc(b.team) + '</b> <small>(' + (b.wins || 0) + '-' + (b.losses || 0) + ')</small></span>' +
          '</div>' +
          '<div class="ds-mu-score">' + (typeof m.bPoints === "number" ? m.bPoints.toFixed(2) : "—") + '</div>' +
        '</div>' +
      '</article>';
    }).join("");

    const statusBadge = lm.isFinalFallback
      ? '<span class="ds-badge gold">Week ' + lm.week + ' Finals · Season Complete</span>'
      : '<span class="ds-badge emerald">Week ' + lm.week + ' · Live Sleeper</span>';

    mount.innerHTML =
      '<div class="ds-mu-topbar">' +
        '<div>' +
          '<div class="ds-eyebrow" style="margin:0">WEEK ' + lm.week + ' SCOREBOARD</div>' +
          '<div style="font-size:13px;color:var(--ds-slate);margin-top:2px">' + esc(lm.statusNote || "Live scores & margins from Sleeper.") + '</div>' +
        '</div>' +
        statusBadge +
      '</div>' +
      '<div class="ds-mu-grid">' + cardsHtml + '</div>';
  }

  // =========================================================================
  // RENDER: FAAB BETTING 4 KPI CARDS (Matches Mockup Page 09)
  // =========================================================================
  function renderFaabKpis() {
    const mount = document.getElementById("dsFaabKpis");
    if (!mount) return;
    const wagers = (typeof FAAB_WAGERS !== "undefined" && Array.isArray(FAAB_WAGERS))
      ? FAAB_WAGERS
      : ((typeof getFaabBook === "function" && getFaabBook() && Array.isArray(getFaabBook().wagers)) ? getFaabBook().wagers : []);
    const activeOwner = (typeof FAAB_LOCAL_IDENTITY !== "undefined" && FAAB_LOCAL_IDENTITY) || null;
    const bankroll = (typeof getAvailableFaab === "function" && activeOwner)
      ? Math.round(getAvailableFaab(activeOwner))
      : 4000;

    const settled = wagers.filter(w => w.status === "won" || w.status === "lost");
    const won = settled.filter(w => w.status === "won").length;
    const lost = settled.filter(w => w.status === "lost").length;
    const winPct = settled.length ? Math.round((won / settled.length) * 100) : 0;
    const totalStaked = wagers.reduce((acc, w) => acc + Number(w.amount || 0), 0);

    // Top bettor by net P/L
    const netByTeam = {};
    wagers.forEach(w => {
      const k = w.ownerId != null ? String(w.ownerId) : (w.team || "Unknown");
      if (!netByTeam[k]) netByTeam[k] = { ownerId: w.ownerId, team: w.team || "", net: 0, w: 0, l: 0 };
      const amt = Number(w.amount || 0);
      if (w.status === "won") { netByTeam[k].net += amt; netByTeam[k].w++; }
      else if (w.status === "lost") { netByTeam[k].net -= amt; netByTeam[k].l++; }
    });
    const topBettor = Object.values(netByTeam).sort((a, b) => b.net - a.net)[0] || null;
    if (topBettor) {
      const owner = topBettor.ownerId != null
        ? getTeams().find(t => String(t.ownerId) === String(topBettor.ownerId))
        : null;
      const member = topBettor.ownerId != null && typeof FAAB_MEMBERS !== "undefined" && FAAB_MEMBERS
        ? FAAB_MEMBERS[topBettor.ownerId]
        : null;
      const readable = v => v && !/^\d{8,}$/.test(String(v).trim()) ? String(v) : "";
      topBettor.team = (owner && owner.team) || readable(member && member.team) || readable(topBettor.team) || "A manager";
      topBettor.manager = owner && owner.manager ? owner.manager : "";
    }

    mount.innerHTML =
      '<div class="ds-kpi-grid">' +
        '<div class="ds-kpi-card"><div class="ds-kpi-lbl">AVAILABLE FAAB BANKROLL</div><div class="ds-kpi-val gold">$' + bankroll.toLocaleString() + '</div><div class="ds-kpi-sub">Active franchise balance</div></div>' +
        '<div class="ds-kpi-card"><div class="ds-kpi-lbl">LEAGUE SETTLED SLIPS</div><div class="ds-kpi-val emerald">' + won + '–' + lost + (settled.length ? (' (' + winPct + '%)') : '') + '</div><div class="ds-kpi-sub">' + wagers.length + ' total wagers logged</div></div>' +
        '<div class="ds-kpi-card"><div class="ds-kpi-lbl">TOTAL FAAB STAKED</div><div class="ds-kpi-val">$' + totalStaked.toLocaleString() + '</div><div class="ds-kpi-sub">Shared Firestore sportsbook</div></div>' +
        '<div class="ds-kpi-card" id="dsTopBettor"><div class="ds-kpi-lbl">TOP BETTOR (2026)</div><div class="ds-kpi-val emerald" style="font-size:18px;white-space:normal;overflow-wrap:anywhere;line-height:1.2">' + esc(topBettor ? topBettor.team : "Open Race") + '</div><div class="ds-kpi-sub">' + (topBettor ? (topBettor.manager ? esc(topBettor.manager) + ' · ' : '') + (topBettor.w + '–' + topBettor.l + ' · ' + (topBettor.net >= 0 ? '+$' : '-$') + Math.abs(topBettor.net) + ' net') : 'Place a wager below') + '</div></div>' +
      '</div>';
  }

  // =========================================================================
  // RENDER: TIMELINE (4-Column Season Cards + 4 KPIs, Matches Mockup Page 12)
  // =========================================================================
  function renderTimelinePage() { if (window.NutPages) return;
    const mount = document.getElementById("dsTimelineMount");
    if (!mount) return;
    const history = (typeof FALLBACK_HISTORY !== "undefined" && Array.isArray(FALLBACK_HISTORY)) ? FALLBACK_HISTORY : [];
    const byYr = {};
    history.forEach(h => { byYr[String(h.season || h.year || "")] = h; });
    const epCount = (typeof NUTCAST_MANIFEST !== "undefined" && Array.isArray(NUTCAST_MANIFEST)) ? NUTCAST_MANIFEST.length : 16;

    const champOf = yr => {
      const h = byYr[yr];
      if (!h) return null;
      return {
        champ: h.champion && typeof h.champion === "object" ? h.champion.team : (h.champion || "Champion"),
        runnerUp: h.runnerUp && typeof h.runnerUp === "object" ? h.runnerUp.team : (h.runnerUp || "—")
      };
    };
    const c23 = champOf("2023");
    const c24 = champOf("2024");
    const c25 = champOf("2025");

    const seasons = [
      {
        year: "2023", tag: "INAUGURAL", tagCls: "gold", art: "hero-banner.webp",
        events: [
          { t: "League Founded · Est. 2023", b: "12 friends launch The NUT Fantasy Football League dynasty format on Sleeper." },
          { t: "Closest Game Ever (Wk 2)", b: "Points Against Champion edges Prestige Worldwide 154.95–154.89 by 0.06 pts." },
          { t: "Contenders Claim #1 Seed", b: "BillsMafia1480 finishes 10–4 to win the inaugural regular-season crown." }
        ],
        footerTitle: "Champion: " + (c23 ? c23.champ : "THE NANDOLORIAN"),
        footerBody: "Defeats " + (c23 ? c23.runnerUp : "Gus Swayze's Squad") + " in the first NUT Championship Game.",
        footerCls: "gold"
      },
      {
        year: "2024", tag: "YEAR 2", tagCls: "", art: "rivalry-white-center-vs-lickety-splitz.webp",
        events: [
          { t: "Josh Allen Drops 51.88 (Wk 14)", b: "Highest single-player week in league history powers Lickety Splitz into playoffs." },
          { t: "Ja'Marr Chase 49.90 (Wk 10)", b: "Second-highest player explosion ever — also on Lickety Splitz's roster." },
          { t: "0.22-Pt Nailbiter (Wk 10)", b: "Boom Goes The Dynamite edges White Center Rats 193.10–192.88." }
        ],
        footerTitle: "Champion: " + (c24 ? c24.champ : "Lickety Splitz Squad"),
        footerBody: "Takes down " + (c24 ? c24.runnerUp : "Boom Goes The Dynamite") + " to claim the Year 2 trophy.",
        footerCls: "gold"
      },
      {
        year: "2025", tag: "YEAR 3", tagCls: "", art: "championship-trophy.webp",
        events: [
          { t: "Myles Garrett 48.00 IDP (Wk 8)", b: "Price is Wrong gets the greatest defensive-player week in NUT history." },
          { t: "Record Playoff Blowout (Wk 16)", b: "The Many-Faced Squad hangs 279.11 on Boom Goes The Dynamite (+124.79 margin)." },
          { t: "Prestige 13-Game Win Streak", b: "Sets the all-time regular-season winning streak record." }
        ],
        footerTitle: "Champion: " + (c25 ? c25.champ : "The Many-Faced Squad"),
        footerBody: "Defeats " + (c25 ? c25.runnerUp : "Lickety Splitz Squad") + " to claim the Year 3 throne.",
        footerCls: "gold"
      },
      {
        year: "2026", tag: "CURRENT", tagCls: "emerald", art: "nutcast-banner-desk.webp",
        events: [
          { t: "The Nutcast & FAAB Book Launch", b: epCount + " weekly Duke Callahan recap episodes + live 2.0× FAAB spread betting." },
          { t: "First 300-Point Game (Wk 4)", b: "Prestige Worldwide explodes for 300.25 vs Gus Swayze's Squad (all-time high)." },
          { t: "Wk 11 Blockbuster Trade", b: "7-asset swap sends Nico Collins to Prestige and J. Taylor + B. Thomas Jr. to Boom." }
        ],
        footerTitle: "Year 4 Dynasty Postseason",
        footerBody: "Live Sleeper standings, brackets, and full 2026 history archived in real time.",
        footerCls: "emerald"
      }
    ];

    mount.innerHTML =
      '<div class="ds-tl-cols">' +
        seasons.map(s =>
          '<article class="ds-tl-col' + (s.year === "2026" ? ' current' : '') + '">' +
            '<div class="ds-tl-art"><img src="' + esc(s.art) + '" alt="' + s.year + ' Season" loading="lazy"></div>' +
            '<div class="ds-tl-body">' +
              '<div class="ds-tl-head"><b class="ds-serif">' + s.year + '</b><span class="ds-badge ' + s.tagCls + '">' + s.tag + '</span></div>' +
              s.events.map(ev => '<div class="ds-tl-ev"><b>' + esc(ev.t) + '</b><p>' + esc(ev.b) + '</p></div>').join("") +
              '<div class="ds-tl-champ ' + s.footerCls + '"><b>' + esc(s.footerTitle) + '</b><p>' + esc(s.footerBody) + '</p></div>' +
            '</div>' +
          '</article>'
        ).join("") +
      '</div>' +
      '<div class="ds-kpi-grid" style="margin-top:16px">' +
        '<div class="ds-kpi-card"><div class="ds-kpi-lbl">TOTAL GAMES PLAYED</div><div class="ds-kpi-val">396+</div><div class="ds-kpi-sub">Regular season &amp; playoffs (2023–2026)</div></div>' +
        '<div class="ds-kpi-card"><div class="ds-kpi-lbl">ALL-TIME TRADES</div><div class="ds-kpi-val gold">150+</div><div class="ds-kpi-sub">Active dynasty trade market</div></div>' +
        '<div class="ds-kpi-card"><div class="ds-kpi-lbl">NUTCAST EPISODES</div><div class="ds-kpi-val emerald">' + epCount + '</div><div class="ds-kpi-sub">Every week of 2026 covered by Duke</div></div>' +
        '<div class="ds-kpi-card"><div class="ds-kpi-lbl">ACTIVE DYNASTY CORE</div><div class="ds-kpi-val">12 Teams</div><div class="ds-kpi-sub">4 consecutive seasons since 2023</div></div>' +
      '</div>';
  }

  // =========================================================================
  // RENDER: RECORD BOOK HERO OVERVIEW (6 Chapters, Matches Mockup Page 10)
  // =========================================================================
  function renderRecordsOverview() { if (window.NutRecords) return;
    const mount = document.getElementById("dsRecordsOverview");
    if (!mount) return;
    const { rows, topSingleWeek } = computeAdvancedMetrics();
    const topPf = rows.slice().sort((a, b) => b.fpts - a.fpts)[0];
    const swTeam = topSingleWeek ? getTeamByRoster(topSingleWeek.rosterId) : null;

    const tiles = [
      { num: "01 · CAREERS", val: "38–18", who: "The Many-Faced Squad", sub: "Most regular-season wins · 2023–2026" },
      { num: "02 · SEASONS", val: topPf ? topPf.fpts.toFixed(2) : "3,033.97", who: topPf ? topPf.team.team : "Prestige Worldwide", sub: "Highest regular-season PF · 2026" },
      { num: "03 · MATCHUPS", val: topSingleWeek ? topSingleWeek.pts.toFixed(2) : "300.25", who: swTeam ? swTeam.team : "Prestige Worldwide", sub: topSingleWeek ? ("Single-week high · 2026 Wk " + topSingleWeek.week) : "Single-week record · 2026 Wk 4" },
      { num: "04 · PLAYERS", val: "51.88 pts", who: "Josh Allen (QB)", sub: "2024 Wk 14 · Lickety Splitz Squad" },
      { num: "05 · STREAKS", val: "13 Wins", who: "Prestige Worldwide", sub: "Longest regular-season win streak" },
      { num: "06 · FRONT OFFICE", val: "67 Trades", who: "Prestige Worldwide", sub: "Most active dynasty GM" }
    ];

    mount.innerHTML =
      '<article class="ds-card ds-rec-hero" style="margin-bottom:16px">' +
        '<div class="ds-rec-hero-grid">' +
          '<img src="throne-trophy.webp" alt="The Iron Throne Record Book" class="ds-rec-throne" loading="lazy">' +
          '<div>' +
            '<div class="ds-eyebrow" style="margin:0">ALL-TIME HALL OF RECORDS · 2023–2026</div>' +
            '<h3 class="ds-serif" style="margin:4px 0 12px;font-size:24px;color:#fff">Six Chapters of League Immortality</h3>' +
            '<div class="ds-rec-tiles">' +
              tiles.map(t =>
                '<div class="ds-rec-tile">' +
                  '<div class="ds-rec-tile-k">' + t.num + '</div>' +
                  '<div class="ds-rec-tile-v">' + esc(t.val) + '</div>' +
                  '<div class="ds-rec-tile-who">' + esc(t.who) + '</div>' +
                  '<div class="ds-rec-tile-sub">' + esc(t.sub) + '</div>' +
                '</div>'
              ).join("") +
            '</div>' +
          '</div>' +
        '</div>' +
      '</article>';
  }

  function renderAllLiveViews() {
    renderHomePage();
    renderNutcastPage();
    renderStandingsMetrics();
    renderPlayoffsHero();
    renderMatchupsSlate();
    renderRivalryCompare();
    renderFranchisePage();
    renderFaabKpis();
    renderAwardsPage();
    renderTimelinePage();
    renderRecordsOverview();
    if (txCache) renderTransactionsPage();
  }

  // =========================================================================
  // BOOTSTRAP & EVENT WIRING
  // =========================================================================
  function wireUi() {
    // Desktop sidebar + Mobile drawer buttons
    document.querySelectorAll(".ds-nav button[data-page]").forEach(btn => {
      btn.addEventListener("click", () => navigate(btn.dataset.page));
    });

    // Sub-tabs on every page
    document.querySelectorAll(".ds-subtab[data-sub]").forEach(btn => {
      btn.addEventListener("click", () => {
        const page = btn.closest(".ds-page");
        if (!page) return;
        const pageKey = page.id.replace("ds-page-", "");
        const wasActive = btn.classList.contains("active");
        setSubTab(pageKey, btn.dataset.sub);
        if (pageKey === "standings") {
          const crumb = document.getElementById("dsCrumb");
          if (crumb) crumb.textContent = btn.dataset.sub === "standings-power" ? "Season / Standings / Power Rankings & Lines" : PAGE_META.standings.label;
        }
        if (!wasActive) {
          try { history.pushState({ ds: true, page: pageKey, sub: btn.dataset.sub, rb: null }, "", aliasForSubTab(btn.dataset.sub) ? "#" + aliasForSubTab(btn.dataset.sub) : btn.dataset.sub === "standings-power" ? "#power" : "#" + pageKey); } catch (_) {}
        }
      });
    });

    // Mobile bottom tab bar
    document.querySelectorAll(".ds-tabbar button[data-tab]").forEach(btn => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.tab;
        if (tab === "home") navigate("home");
        else if (tab === "season") navigate("standings");
        else if (tab === "betting") navigate("faab");
        else if (tab === "team") navigate("franchise");
        else if (tab === "more") openDrawer();
      });
    });

    // Mobile menu button & drawer close
    document.getElementById("dsMobileMenuBtn")?.addEventListener("click", openDrawer);
    document.getElementById("dsDrawerClose")?.addEventListener("click", closeDrawer);
    document.getElementById("dsDrawerBackdrop")?.addEventListener("click", closeDrawer);

    // Brand click -> home
    document.querySelectorAll(".ds-brand, .ds-mobilehead-brand").forEach(el => {
      el.addEventListener("click", () => navigate("home"));
    });

    // Sidebar Rivalry art -> Matchups Rivalry
    document.getElementById("dsSideRivalry")?.addEventListener("click", () => navigate("matchups", "matchups-rivalry"));

    // Lazy-load below-the-fold images across the document
    document.querySelectorAll("img").forEach(img => {
      if (!img.hasAttribute("loading") && !img.closest(".ds-hero") && !img.closest(".ds-brand")) {
        img.setAttribute("loading", "lazy");
      }
    });

    // Preserve an explicitly chosen betting team's franchise independence.
    document.getElementById("bettingIdentitySelect")?.addEventListener("change", () => {
      setTimeout(renderFaabKpis, 150);
    });
  }

  function parseRecordHash() {
    const parts = (window.location.hash || "").replace(/^#/, "").split("/");
    if (parts[0] !== "records") return null;
    if (parts[1] === "ch" && parts[2]) return { view: "chapter", chapterId: parts[2] };
    if (parts[1] === "rec" && parts[2]) return { view: "detail", recordId: decodeURIComponent(parts[2]) };
    return { view: "contents" };
  }

  window.addEventListener("popstate", function (e) {
    const st = e.state && e.state.ds ? e.state : null;
    const hPage = (window.location.hash || "").replace(/^#/, "").split("/")[0];
    const page = st ? st.page : (hPage || "home");
    navigate(page || "home", st ? st.sub : null, true);
    if ((page === "records") && window.NutRecords && window.NutRecords.applyHistory) {
      const rb = st && st.rb ? st.rb : (parseRecordHash() || { view: "contents" });
      window.NutRecords.applyHistory(rb);
    }
  });

  // Support manually edited or linked Power Rankings hashes as well as initial loads.
  window.addEventListener("hashchange", function () {
    const h = (window.location.hash || "").replace(/^#/, "");
    const key = h.split("/")[0];
    if (key === "power" || key === "power-rankings") {
      navigate(key, null, true);
      if (h === "power/lines") {
        const lines = document.getElementById("powerLines");
        if (lines) lines.scrollIntoView({ behavior: "instant", block: "start" });
      }
    } else if (key === "roster-age" || isOldFranchiseRoute(key)) {
      navigate(key, null, true);
    } else if (key === "props" || key === "faab" || key === "betting" || key === "bonus" || key === "sportsbook") {
      navigate(key, null, true);
    }
  });

  window.dsPushRecordHistory = function (rb) {
    try {
      const url = "#records" + (rb && rb.view === "detail" ? "/rec/" + rb.recordId : (rb && rb.view === "chapter" ? "/ch/" + rb.chapterId : ""));
      const prev = history.state;
      if (prev && prev.ds && prev.page === "records" && JSON.stringify(prev.rb || null) === JSON.stringify(rb || null)) return;
      history.pushState({ ds: true, page: "records", sub: null, rb }, "", url);
    } catch (_) {}
  };

  function init() {
    mountLegacySections();
    wireUi();
    renderAllLiveViews();
    ensureWeeklyScores();

    // Respect ?page=... or #hash on load
    const params = new URLSearchParams(window.location.search);
    const qPage = params.get("page");
    const hPage = (window.location.hash || "").replace(/^#/, "").split("/")[0];
    const startPage = qPage || hPage || "home";
    navigate(startPage, null, true);
    try {
      const rb0 = parseRecordHash();
      const initialMapped = LEGACY_MAP[startPage];
      const initialSub = initialMapped && (initialMapped.page === "standings" || aliasForSubTab(initialMapped.sub)) ? initialMapped.sub : null;
      const initialUrl = qPage === "props" ? location.pathname + location.search + "#props" : (location.hash || ("#" + currentPage));
      history.replaceState({ ds: true, page: currentPage, sub: initialSub, rb: rb0 }, "", initialUrl);
      if (rb0 && window.NutRecords && window.NutRecords.applyHistory) window.NutRecords.applyHistory(rb0);
    } catch (_) {}

    // Progressive refresh as async Sleeper / Nutcast / Firestore calls settle
    [1200, 3000, 6500].forEach(ms => setTimeout(renderAllLiveViews, ms));
    window.addEventListener("faab-firebase-ready", () => setTimeout(renderAllLiveViews, 1500));
    window.addEventListener("ds-matchups-updated", () => { renderMatchupsSlate(); renderNutcastPage(); renderFaabKpis(); });
    window.addEventListener("ds-betting-updated", () => { renderFaabKpis(); });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
