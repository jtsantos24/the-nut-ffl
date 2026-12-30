/* ==========================================================================
   THE NUT FFL — COMBINED SPORTSBOOK UI (Game Lines + League Props + Shared Slip)
   Safety:
   - Never alters or re-settles existing faab_wagers documents.
   - New markets (ML, O/U, Props) write to faab_market_wagers ONLY when
     ?sbtest=1 AND running against the local Firestore emulator (or test mock).
   - On production, spread bets work as today; ML, O/U, and Props
     are coming soon with selection, writes, and settlement disabled.
   ========================================================================== */
(function () {
  "use strict";

  const ENG = window.NutSportsbookEngine;
  if (!ENG) return;

  const ABBR_MAP = {
    1: "CIT", 2: "BTP", 3: "PAC", 4: "PW", 5: "LSS", 6: "NAN",
    7: "LH", 8: "WCR", 9: "MFS", 10: "GSS", 11: "PIW", 12: "BGD"
  };

  let MARKET_WAGERS = []; // live from faab_market_wagers (or emulator / local mock)
  let SERVER_ACCOUNTS = {}; // ownerId -> faab_accounts/{ownerId} (server mode)
  let MARKET_SUBSCRIBED = false;
  let FINAL_WEEK_CACHE = null; // cached previous-week matchups for Final view toggle
  let FINAL_WEEK_LOADING = false;

  const state = {
    tab: "lines",       // "lines" | "props"
    viewMode: "live",   // "live" (current week) | "final" (previous completed week)
    propFilter: "all",  // "all" | "league" | "winners"
    picks: [],          // [{ key, marketType, week, ... , stake }]
    myTab: "league",    // "open" | "settled" | "league"
    ledgerTab: "leaders", // "leaders" | "balances" | "ledger"
    period: "season",
    showAllMine: false,
    showAllLeague: false,
    showAllTeams: false,
    sheetOpen: false
  };

  // Server mode flag: switches slip submission to Cloud Function placeBets and enables ML / O/U / Props.
  function isServerMode() {
    if (window.SPORTSBOOK_SERVER_MODE === true) return true;
    try {
      const p = new URLSearchParams(window.location.search);
      // Test-only server mode: ?sbserver=1, only on localhost pages and only against the emulator.
      if (p.get("sbserver") === "1" && isLocalPage() && window.__FAAB_USING_EMULATOR) return true;
    } catch (_) {}
    return false;
  }

  // Emulator hooks are only honored when the page itself is served from localhost (PR #9 guard).
  function isLocalPage() {
    try {
      return /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);
    } catch (_) {
      return false;
    }
  }

  function getFunctionsBaseUrl() {
    if (window.__FAAB_USING_EMULATOR && isLocalPage()) {
      try {
        const p = new URLSearchParams(window.location.search);
        const reqHost = p.get("emuHost") || "127.0.0.1";
        const host = /^(localhost|127\.0\.0\.1)$/.test(reqHost) ? reqHost : "127.0.0.1";
        const reqPort = Number(p.get("emuFnPort") || 5001);
        const port = Number.isInteger(reqPort) && reqPort > 0 && reqPort < 65536 ? reqPort : 5001;
        const proj = (window.FIREBASE_CONFIG && window.FIREBASE_CONFIG.projectId) || "nut-league-faab";
        return "http://" + host + ":" + port + "/" + proj + "/us-west1";
      } catch (_) {}
    }
    return String(window.SPORTSBOOK_FUNCTIONS_URL || "https://us-west1-nut-league-faab.cloudfunctions.net").replace(/\/+$/, "");
  }

  // Feature flag: new markets (ML, O/U, League Props) are enabled ONLY in server mode.
  function isNewMarketsWriteEnabled() {
    return isServerMode();
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function fmtNum(n) {
    return Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 2 });
  }
  function fmtSigned(n) {
    const v = Number(n || 0);
    if (v > 0) return "▲ +" + fmtNum(v);
    if (v < 0) return "▼ −" + fmtNum(Math.abs(v));
    return "— 0";
  }
  function icon(d, cls) {
    return '<svg class="' + (cls || "") + '" viewBox="0 0 24 24" aria-hidden="true"><path d="' + d + '"/></svg>';
  }
  function lockSvg() {
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>';
  }
  function clockSvg() { return icon("M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18M12 7v5l3 2"); }
  function infoSvg() { return icon("M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18M12 11v6M12 7h.01"); }
  function checkSvg() { return icon("M5 12l4 4L19 6", "sb-check"); }

  function getTeams() {
    return (typeof TEAMS !== "undefined" && Array.isArray(TEAMS)) ? TEAMS : [];
  }
  function getTeamByRoster(id) {
    return getTeams().find(function (t) { return Number(t.rosterId) === Number(id); }) || null;
  }
  function getTeamByOwner(ownerId) {
    return getTeams().find(function (t) { return String(t.ownerId) === String(ownerId); }) || null;
  }
  function abbrOf(t) {
    if (!t) return "TM";
    if (ABBR_MAP[t.rosterId]) return ABBR_MAP[t.rosterId];
    return String(t.team || "TM").replace(/[^A-Za-z0-9]/g, "").slice(0, 3).toUpperCase() || "TM";
  }

  let selectedBettingOwnerId = null;

  function getActiveOwnerId() {
    return selectedBettingOwnerId || null;
  }

  function setActiveOwnerId(ownerId) {
    selectedBettingOwnerId = ownerId || null;
    state.myTab = selectedBettingOwnerId ? "open" : "league";
    state.showAllMine = false;
    render();
  }

  function getLegacyWagers() {
    if (typeof ensureFaabBook === "function") {
      const b = ensureFaabBook();
      if (b && Array.isArray(b.wagers)) return b.wagers;
    }
    return (typeof FAAB_WAGERS !== "undefined" && Array.isArray(FAAB_WAGERS)) ? FAAB_WAGERS : [];
  }

  function getAllWagers() {
    const legacy = getLegacyWagers().map(function (w) {
      return Object.assign({ marketType: "spread", _source: "faab_wagers" }, w);
    });
    const market = MARKET_WAGERS.map(function (w) {
      return Object.assign({ _source: "faab_market_wagers" }, w);
    });
    return legacy.concat(market).sort(function (a, b) {
      return new Date(b.placedAt || 0) - new Date(a.placedAt || 0);
    });
  }

  // Combined balance across BOTH faab_wagers and faab_market_wagers.
  // In server mode, prefers the authoritative server-maintained faab_accounts/{ownerId}.available.
  function getCombinedAvailableFaab(ownerId) {
    if (isServerMode() && SERVER_ACCOUNTS[ownerId] && typeof SERVER_ACCOUNTS[ownerId].available === "number") {
      return Math.round(SERVER_ACCOUNTS[ownerId].available * 100) / 100;
    }
    if (!isNewMarketsWriteEnabled() && typeof getAvailableFaab === "function") {
      return getAvailableFaab(ownerId);
    }
    const t = getTeamByOwner(ownerId);
    if (!t) return 0;
    const base = typeof faabRealRemainingForRoster === "function"
      ? faabRealRemainingForRoster(t.rosterId)
      : (typeof FAAB_STARTING_BUDGET !== "undefined" ? FAAB_STARTING_BUDGET : 4000);
    const netLegacy = ENG.computeNetEffect(getLegacyWagers(), ownerId);
    const netMarket = ENG.computeNetEffect(MARKET_WAGERS, ownerId);
    return Math.round((base + netLegacy + netMarket) * 100) / 100;
  }

  // Expose combined balance helper for tests & external consumers
  window.getCombinedAvailableFaab = getCombinedAvailableFaab;

  // Subscribe to faab_market_wagers only in the emulator/test path.
  function ensureMarketSubscription() {
    if (MARKET_SUBSCRIBED || !isNewMarketsWriteEnabled()) return;
    if (typeof FAAB_FIREBASE_ENABLED === "undefined" || !FAAB_FIREBASE_ENABLED || !window.__FAAB_FB) return;
    MARKET_SUBSCRIBED = true;
    const fb = window.__FAAB_FB;
    try {
      fb.onSnapshot(fb.collection(fb.db, "faab_market_wagers"), function (snap) {
        MARKET_WAGERS = snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); });
        render();
        if (isNewMarketsWriteEnabled() && !isServerMode()) {
          settleAllPendingMarketWagers();
        }
      }, function () {
        // Collection may not be readable on production before rules deploy; stay quiet.
        MARKET_WAGERS = [];
      });
      if (isServerMode()) {
        fb.onSnapshot(fb.collection(fb.db, "faab_accounts"), function (snap) {
          const next = {};
          snap.docs.forEach(function (d) { next[d.id] = d.data(); });
          SERVER_ACCOUNTS = next;
          render();
        }, function () {});
      }
    } catch (_) {}
  }

  // Idempotent settlement for faab_market_wagers ONLY. Never touches faab_wagers!
  function settlePendingMarketWagersForWeek(week, pairs) {
    if (isServerMode() || !isNewMarketsWriteEnabled()) return Promise.resolve(false);
    const targets = MARKET_WAGERS.filter(function (w) {
      return w.status === "pending" && Number(w.week) === Number(week);
    });
    if (!targets.length) return Promise.resolve(false);
    const fb = window.__FAAB_FB;
    const updates = [];
    targets.forEach(function (w) {
      const res = ENG.evaluateMarketWager(w, pairs);
      if (!res) return;
      const patch = {
        status: res.status,
        settledAt: new Date().toISOString(),
        finalPickScore: res.finalPickScore,
        finalOppScore: res.finalOppScore,
        finalMetric: res.finalMetric,
        resultSummary: res.resultSummary
      };
      if (fb && fb.db) {
        updates.push(
          fb.updateDoc(fb.doc(fb.db, "faab_market_wagers", w.id), patch).catch(function () {})
        );
      } else {
        Object.assign(w, patch);
      }
    });
    return Promise.all(updates).then(function () { return updates.length > 0; });
  }

  function settleAllPendingMarketWagers() {
    if (!isNewMarketsWriteEnabled()) return Promise.resolve(false);
    const currentWk = (typeof CURRENT_NFL_WEEK !== "undefined" && CURRENT_NFL_WEEK)
      || (typeof LAST_MATCHUPS !== "undefined" && LAST_MATCHUPS ? LAST_MATCHUPS.week : null);
    if (currentWk == null) return Promise.resolve(false);
    const weeks = [];
    MARKET_WAGERS.forEach(function (w) {
      if (w.status === "pending" && Number(w.week) < Number(currentWk) && weeks.indexOf(Number(w.week)) === -1) {
        weeks.push(Number(w.week));
      }
    });
    if (!weeks.length) return Promise.resolve(false);
    return Promise.all(weeks.map(function (wk) {
      if (typeof fetchMatchupPairs !== "function") return Promise.resolve(null);
      return fetchMatchupPairs(wk).then(function (pairs) {
        if (pairs && pairs.length > 0) return settlePendingMarketWagersForWeek(wk, pairs);
        return false;
      }).catch(function () { return false; });
    })).then(function (flags) {
      const changed = flags.some(Boolean);
      if (changed) render();
      return changed;
    });
  }

  window.settleAllPendingMarketWagers = settleAllPendingMarketWagers;
  window.settlePendingMarketWagersForWeek = settlePendingMarketWagersForWeek;

  // Fetch previous completed week (e.g. Week 16 when Week 17 is open) so user can inspect Final view.
  function ensureFinalWeekData() {
    if (FINAL_WEEK_CACHE || FINAL_WEEK_LOADING) return;
    if (typeof LAST_MATCHUPS === "undefined" || !LAST_MATCHUPS || LAST_MATCHUPS.week <= 1) return;
    const prevWk = LAST_MATCHUPS.week - 1;
    if (typeof fetchMatchupPairs !== "function") return;
    FINAL_WEEK_LOADING = true;
    fetchMatchupPairs(prevWk).then(function (pairs) {
      FINAL_WEEK_LOADING = false;
      if (pairs && pairs.length > 0) {
        FINAL_WEEK_CACHE = { week: prevWk, pairs: pairs };
        if (state.viewMode === "final") render();
      }
    }).catch(function () { FINAL_WEEK_LOADING = false; });
  }

  function currentBoardData() {
    if (typeof LAST_MATCHUPS === "undefined" || !LAST_MATCHUPS || !Array.isArray(LAST_MATCHUPS.pairs)) return null;
    if (state.viewMode === "final" && FINAL_WEEK_CACHE) {
      return { week: FINAL_WEEK_CACHE.week, pairs: FINAL_WEEK_CACHE.pairs, isFinal: true };
    }
    const wk = LAST_MATCHUPS.week;
    const pairs = LAST_MATCHUPS.pairs;
    const hasScores = pairs.some(function (p) { return (p.aPoints || 0) > 0 || (p.bPoints || 0) > 0; });
    const locked = typeof isWeekLocked === "function" ? isWeekLocked(wk) : false;
    return { week: wk, pairs: pairs, isFinal: hasScores && locked };
  }

  function countdownLabel(week, isFinal) {
    if (isFinal) return "Final · Settled";
    if (typeof isWeekLocked === "function" && isWeekLocked(week)) return "Locked at kickoff";
    if (typeof getWeekLockTime !== "function") return "Open";
    const diff = getWeekLockTime(week).getTime() - Date.now();
    if (diff <= 0) return "Locked at kickoff";
    const mins = Math.floor(diff / 60000);
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return "Locks in " + h + "h " + m + "m";
  }

  function buildMarketsForPair(week, pair) {
    const teamA = getTeamByRoster(pair.a) || { rosterId: pair.a, team: "Team " + pair.a };
    const teamB = getTeamByRoster(pair.b) || { rosterId: pair.b, team: "Team " + pair.b };
    const spreadA = typeof spreadForSide === "function" ? spreadForSide(week, pair, pair.a) : -0.5;
    const spreadB = typeof spreadForSide === "function" ? spreadForSide(week, pair, pair.b) : 0.5;
    const ppgA = typeof teamAvgPPG === "function" ? teamAvgPPG(teamA) : 170;
    const ppgB = typeof teamAvgPPG === "function" ? teamAvgPPG(teamB) : 170;
    const lockMs = typeof getWeekLockTime === "function" ? getWeekLockTime(week).getTime() : Date.now() + 3600000;
    return ENG.buildMatchupMarkets({
      week: week, pair: pair, spreadA: spreadA, spreadB: spreadB,
      ppgA: ppgA, ppgB: ppgB, lockTimeMs: lockMs
    });
  }

  function getPropsForBoard(board) {
    const teamsById = {};
    getTeams().forEach(function (t) { teamsById[t.rosterId] = t; });
    const scoresById = {};
    board.pairs.forEach(function (p) {
      if (typeof p.aPoints === "number") scoresById[p.a] = p.aPoints;
      if (typeof p.bPoints === "number") scoresById[p.b] = p.bPoints;
    });
    const lockMs = typeof getWeekLockTime === "function" ? getWeekLockTime(board.week).getTime() : Date.now() + 3600000;
    return ENG.buildWeeklyProps(board.week, board.pairs, teamsById, scoresById, lockMs);
  }

  function slipStats() {
    const ownerId = getActiveOwnerId();
    const avail = ownerId ? getCombinedAvailableFaab(ownerId) : 0;
    let totalStake = 0;
    let totalReturn = 0;
    let invalid = false;
    let hasPreviewOnly = false;
    const newEnabled = isNewMarketsWriteEnabled();

    state.picks.forEach(function (p) {
      const s = Number(p.stake);
      const valid = !newEnabled && p.marketType === "spread"
        ? (Number.isFinite(s) && s > 0)
        : (Number.isInteger(s) && s >= 1);
      if (!valid) {
        invalid = true;
      } else {
        totalStake += s;
        totalReturn += !newEnabled && p.marketType === "spread" ? s * 2 : ENG.calculatePotentialPayout(s, p.marketType, p.americanOdds);
      }
      if (p.marketType !== "spread" && !newEnabled) hasPreviewOnly = true;
    });

    const over = totalStake > avail;
    const board = currentBoardData();
    const locked = !board || board.isFinal || (typeof isWeekLocked === "function" && isWeekLocked(board.week));
    return {
      ownerId: ownerId,
      avail: avail,
      totalStake: totalStake,
      totalReturn: totalReturn,
      invalid: invalid,
      over: over,
      locked: locked,
      hasPreviewOnly: hasPreviewOnly,
      canSubmit: !!ownerId && state.picks.length > 0 && !invalid && !over && !locked && !hasPreviewOnly
    };
  }

  // ---------- SERVER-MODE LINE REFRESH ----------
  const LINE_MOVED_MSG = "Line moved, please review and confirm";
  const LOCKED_MSG = "Betting is locked for this week";
  let slipLineMoved = false;

  function displayedQuote(p) {
    if (p.marketType === "spread") return { line: Number(p.spread), odds: 100 };
    if (p.marketType === "ml") return { odds: Number(p.americanOdds) };
    if (p.marketType === "ou") return { line: Number(p.totalLine), odds: 100 };
    if (p.marketType === "prop") return { line: Number(p.threshold || 0), odds: p.propOdds != null ? Number(p.propOdds) : 100 };
    return {};
  }
  function quoteKey(q) {
    return JSON.stringify([q.line === undefined ? null : Number(q.line), Number(q.odds)]);
  }
  function normalizeOdds(v) {
    const n = Number(v);
    return Number.isFinite(n) && n !== 0 ? n : 100;
  }

  function localPickQuote(p) {
    if (typeof LAST_MATCHUPS === "undefined" || !LAST_MATCHUPS || !Array.isArray(LAST_MATCHUPS.pairs)) return null;
    if (Number(LAST_MATCHUPS.week) !== Number(p.week)) return null;
    const pairs = LAST_MATCHUPS.pairs;
    if (p.marketType === "prop") {
      const prop = getPropsForBoard({ week: p.week, pairs: pairs }).find(function (x) { return x.propId === p.propId; });
      const choice = prop && (prop.choices || []).find(function (c) { return c.side === p.side; });
      if (!choice) return null;
      return { line: Number(prop.threshold || 0), odds: normalizeOdds(choice.odds), label: choice.label, question: prop.question };
    }
    const a = Number(p.marketType === "ou" ? p.rosterA : p.pickRosterId);
    const b = Number(p.marketType === "ou" ? p.rosterB : p.oppRosterId);
    const pair = pairs.find(function (x) { return (x.a === a && x.b === b) || (x.a === b && x.b === a); });
    if (!pair) return null;
    const m = buildMarketsForPair(p.week, pair);
    if (p.marketType === "spread") return { line: Number(pair.a === a ? m.spread.a : m.spread.b), odds: 100 };
    if (p.marketType === "ml") return { odds: Number(pair.a === a ? m.ml.a : m.ml.b) };
    if (p.marketType === "ou") return { line: Number(m.ou.total), odds: 100 };
    return null;
  }

  function serverPickQuote(p, lines) {
    if (!lines || Number(lines.week) !== Number(p.week)) return null;
    if (p.marketType === "prop") {
      const prop = (lines.props || []).find(function (x) { return x.propId === p.propId; });
      const choice = prop && (prop.choices || []).find(function (c) { return c.side === p.side; });
      if (!choice) return null;
      return { line: Number(prop.threshold || 0), odds: normalizeOdds(choice.odds), label: choice.label, question: prop.question };
    }
    const a = Number(p.marketType === "ou" ? p.rosterA : p.pickRosterId);
    const b = Number(p.marketType === "ou" ? p.rosterB : p.oppRosterId);
    const m = (lines.matchups || []).find(function (x) {
      return (x.rosterA === a && x.rosterB === b) || (x.rosterA === b && x.rosterB === a);
    });
    if (!m) return null;
    const isA = m.rosterA === a;
    if (p.marketType === "ou") return { line: Number(m.totalLine), odds: 100 };
    const lo = Math.min(m.rosterA, m.rosterB);
    const stored = m.rosterA === lo ? m.spreadA : m.spreadB;
    let low = typeof m.autoSpreadLow === "number" ? m.autoSpreadLow : stored;
    const ovKey = p.week + ":" + lo + ":" + Math.max(m.rosterA, m.rosterB);
    if (typeof FAAB_LINE_OVERRIDES !== "undefined" && FAAB_LINE_OVERRIDES && typeof FAAB_LINE_OVERRIDES[ovKey] === "number") {
      low = FAAB_LINE_OVERRIDES[ovKey];
    }
    const spreadA = m.rosterA === lo ? low : -low;
    const mk = ENG.buildMatchupMarkets({
      week: p.week, pair: { a: m.rosterA, b: m.rosterB },
      spreadA: spreadA, spreadB: -spreadA, ppgA: m.ppgA, ppgB: m.ppgB, lockTimeMs: lines.lockTimeMs
    });
    if (p.marketType === "spread") return { line: Number(isA ? mk.spread.a : mk.spread.b), odds: 100 };
    if (p.marketType === "ml") return { odds: Number(isA ? mk.ml.a : mk.ml.b) };
    return null;
  }

  function applyPickQuote(p, q) {
    const before = quoteKey(displayedQuote(p));
    const beforeTitle = p.title;
    if (p.marketType === "spread") {
      p.spread = Number(q.line);
      p.title = (p.pickTeamName || "Team") + " " + ENG.formatSpread(p.spread);
    } else if (p.marketType === "ml") {
      p.americanOdds = Number(q.odds);
      p.title = (p.pickTeamName || "Team") + " ML (" + ENG.formatAmericanOdds(p.americanOdds) + ")";
    } else if (p.marketType === "ou") {
      p.totalLine = Number(q.line);
      p.title = (p.side === "over" ? "Over " : "Under ") + p.totalLine.toFixed(1);
    } else if (p.marketType === "prop") {
      p.threshold = Number(q.line);
      p.propOdds = normalizeOdds(q.odds);
      if (q.label) p.title = q.label;
      if (q.question) { p.propQuestion = q.question; p.detail = q.question; }
    }
    return before !== quoteKey(displayedQuote(p)) || beforeTitle !== p.title;
  }

  function localSignature(p) {
    const q = localPickQuote(p);
    if (!q) return null;
    return quoteKey(q) + "|" + overrideSignature(p);
  }
  function overrideSignature(p) {
    if (p.marketType === "prop") return "";
    const a = Number(p.marketType === "ou" ? p.rosterA : p.pickRosterId);
    const b = Number(p.marketType === "ou" ? p.rosterB : p.oppRosterId);
    const key = p.week + ":" + Math.min(a, b) + ":" + Math.max(a, b);
    const v = typeof FAAB_LINE_OVERRIDES !== "undefined" && FAAB_LINE_OVERRIDES ? FAAB_LINE_OVERRIDES[key] : null;
    return typeof v === "number" ? String(v) : "auto";
  }

  // Returns the quote the slip should show now. A server correction sticks until the local board changes.
  function desiredPickQuote(p) {
    const local = localPickQuote(p);
    if (!local) return null;
    if (p.serverCorrection) {
      if (p.serverCorrection.baseline === localSignature(p)) return p.serverCorrection.quote;
      delete p.serverCorrection;
    }
    return local;
  }

  function setServerCorrection(p, q) {
    p.serverCorrection = { baseline: localSignature(p), quote: q };
    return applyPickQuote(p, q);
  }

  function isConfirmDialogOpen() {
    const d = document.getElementById("sbDialog");
    return !!(d && d.open && d.dataset.sbConfirm === "1");
  }

  function confirmSummaryHtml() {
    const s = slipStats();
    return '<div class="sb-summarybox">' +
      state.picks.map(function (p) {
        let title = p.title;
        if (isServerMode() && p.marketType === "prop" && displayedQuote(p).odds !== 100) {
          title += " (" + ENG.formatAmericanOdds(displayedQuote(p).odds) + ")";
        }
        return '<div class="sb-totalrow"><span>' + esc(title) + '</span><b>' + fmtNum(p.stake) + ' FAAB</b></div>';
      }).join("") +
      '<div class="sb-totalrow big"><span>Potential return</span><b>' + fmtNum(s.totalReturn) + ' FAAB</b></div></div>';
  }

  function pickIsLocked(p) {
    return typeof isWeekLocked === "function" && !!isWeekLocked(p.week);
  }

  function updateConfirmDialog() {
    if (!isServerMode() || !isConfirmDialogOpen()) return;
    const d = document.getElementById("sbDialog");
    const box = d.querySelector(".sb-summarybox");
    if (box) box.outerHTML = confirmSummaryHtml();
    d.dataset.sbQuotes = JSON.stringify(state.picks.map(function (p) { return [p.key, quoteKey(displayedQuote(p))]; }));
    const errEl = document.getElementById("sbDialogErr");
    if (errEl && state.picks.some(pickIsLocked)) errEl.textContent = LOCKED_MSG;
    else if (errEl && slipLineMoved) errEl.textContent = LINE_MOVED_MSG;
  }

  function syncServerPicks() {
    if (!isServerMode() || !state.picks.length) return false;
    let changed = false;
    state.picks.forEach(function (p) {
      const q = desiredPickQuote(p);
      if (q && applyPickQuote(p, q)) changed = true;
    });
    if (changed) slipLineMoved = true;
    return changed;
  }

  let SERVER_LINES_SUBSCRIBED = false;
  let SERVER_LINES = {};
  function ensureServerLinesSubscription() {
    if (SERVER_LINES_SUBSCRIBED || !isServerMode()) return;
    if (typeof FAAB_FIREBASE_ENABLED === "undefined" || !FAAB_FIREBASE_ENABLED || !window.__FAAB_FB) return;
    const fb = window.__FAAB_FB;
    SERVER_LINES_SUBSCRIBED = true;
    try {
      fb.onSnapshot(fb.collection(fb.db, "sportsbook_lines"), function (snap) {
        const season = String(typeof FAAB_CURRENT_SEASON !== "undefined" ? FAAB_CURRENT_SEASON : "2026");
        let changed = false;
        snap.docs.forEach(function (d) {
          const data = d.data() || {};
          const prev = SERVER_LINES[d.id];
          SERVER_LINES[d.id] = data;
          // The first stored line set is created by the first bet. Existing picks follow the board
          // unless a previously posted server line actually changes.
          if (!prev) return;
          if (d.id !== season + "_" + data.week) return;
          state.picks.forEach(function (p) {
            if (Number(p.week) !== Number(data.week)) return;
            const before = serverPickQuote(p, prev);
            const after = serverPickQuote(p, data);
            if (before && after && (quoteKey(before) !== quoteKey(after) || before.label !== after.label)) {
              if (setServerCorrection(p, after)) changed = true;
            }
          });
        });
        if (changed) { slipLineMoved = true; render(); }
      }, function () {});
    } catch (_) {}
  }

  // Catch local data changes that did not themselves re-render the sportsbook.
  setInterval(function () {
    if (!isServerMode() || !state.picks.length) return;
    const changed = state.picks.some(function (p) {
      const local = localPickQuote(p);
      if (!local) return false;
      let q = local;
      if (p.serverCorrection && p.serverCorrection.baseline === localSignature(p)) q = p.serverCorrection.quote;
      return quoteKey(q) !== quoteKey(displayedQuote(p)) || (q.label && p.marketType === "prop" && q.label !== p.title);
    });
    const d = document.getElementById("sbDialog");
    const errEl = document.getElementById("sbDialogErr");
    const lockChanged = isConfirmDialogOpen() && state.picks.some(pickIsLocked) && errEl && errEl.textContent !== LOCKED_MSG;
    if (changed) render();
    else if (lockChanged && d) updateConfirmDialog();
  }, 1000);

  // Atomic multi-bet submission across faab_wagers (spread) + faab_market_wagers (ml/ou/prop).
  function slipSuccessMessage(picks) {
    if (isNewMarketsWriteEnabled() && picks.some(function (p) { return p.marketType !== "spread" && picks.length === 1; })) {
      return "Bet placed: " + Number(picks[0].stake) + " FAAB on " + picks[0].title + ".";
    }
    if (picks.length === 1) {
      const ctx = Object.assign({}, picks[0], { amount: Number(picks[0].stake), spread: Number(picks[0].spread) });
      return "Bet placed: " + ctx.amount + " FAAB on " + ctx.pickTeamName + " " + formatSpread(ctx.spread) + ".";
    }
    if (picks.every(function (p) { return p.marketType === "spread"; })) {
      const total = picks.reduce(function (sum, p) { return sum + Number(p.stake); }, 0);
      return "Bet placed: " + total + " FAAB on " + picks.map(function (p) {
        return p.pickTeamName + " " + formatSpread(Number(p.spread)) + " (" + Number(p.stake) + " FAAB)";
      }).join(", ") + ".";
    }
    const total = picks.reduce(function (sum, p) { return sum + Number(p.stake); }, 0);
    return "Placed " + picks.length + " bets (" + fmtNum(total) + " FAAB).";
  }

  function slipErrorMessage(err) {
    if (err && err.code === "line_moved") return LINE_MOVED_MSG;
    if (err && (err.code === "betting_locked" || err.reason === "betting_locked" ||
        (isServerMode() && /^(Betting is locked for Week |Betting is locked for this week)/.test(String(err.message || ""))))) return LOCKED_MSG;
    if (isServerMode() && err && err.code === "locked") return LOCKED_MSG;
    if (err && err.code === "permission-denied") return "Incorrect passcode — bet not placed.";
    if (err && err.code === "no-passcode") return "Enter your passcode first.";
    if (err && err.code === "resource-exhausted") return err.message || "Too many incorrect passcode attempts. Try again later.";
    if (err && err.message === "crypto-unavailable") return "Your browser can't verify a passcode on this connection.";
    if (err && (err.code === "coming-soon" || err.code === "invalid-slip")) return "That bet is no longer valid — check your available FAAB.";
    if (err && err.code === "locked") return "Betting for Week " + err.week + " is locked.";
    return "Couldn't reach the shared betting ledger — check your connection and try again.";
  }

  function submitSlipAtomic(rawPasscode) {
    if (isServerMode()) {
      if (state.picks.some(pickIsLocked)) return Promise.reject({ code: "betting_locked", message: LOCKED_MSG });
      if (state.submitting) return Promise.reject({ code: "submitting" });
      const d = document.getElementById("sbDialog");
      const shown = isConfirmDialogOpen() ? d.dataset.sbQuotes : null;
      const changed = syncServerPicks();
      const now = JSON.stringify(state.picks.map(function (p) { return [p.key, quoteKey(displayedQuote(p))]; }));
      if (changed || (shown != null && shown !== now)) {
        slipLineMoved = true;
        render();
        return Promise.reject({ code: "line_moved", message: LINE_MOVED_MSG });
      }
    }
    const stats = slipStats();
    if (!isNewMarketsWriteEnabled() && state.picks.some(function (p) { return p.marketType !== "spread"; })) {
      return Promise.reject({ code: "coming-soon" });
    }
    if (!stats.canSubmit) return Promise.reject({ code: "invalid-slip" });
    if (state.submitting) return Promise.reject({ code: "submitting" });
    const submitted = state.picks.map(function (p) { return Object.assign({}, p); });
    const ownerId = stats.ownerId;
    const season = typeof FAAB_CURRENT_SEASON !== "undefined" ? FAAB_CURRENT_SEASON : "2026";
    const nowIso = new Date().toISOString();

    if (!isNewMarketsWriteEnabled()) {
      const lockedPick = submitted.find(function (p) { return typeof isWeekLocked === "function" && isWeekLocked(p.week); });
      if (lockedPick) {
        const err = { code: "locked", week: lockedPick.week };
        if (typeof showBettingToast === "function") showBettingToast(slipErrorMessage(err));
        return Promise.reject(err);
      }
    }

    // Local-only fallback when Firebase is disabled
    if (typeof FAAB_FIREBASE_ENABLED === "undefined" || !FAAB_FIREBASE_ENABLED) {
      submitted.forEach(function (p) {
        if (p.marketType === "spread") {
          const w = buildSpreadDoc(ownerId, season, nowIso, p);
          w.id = "w" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
          if (typeof FAAB_WAGERS !== "undefined") FAAB_WAGERS.push(w);
        } else if (isNewMarketsWriteEnabled()) {
          const w = buildMarketDoc(ownerId, season, nowIso, p);
          w.id = "mw" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
          MARKET_WAGERS.push(w);
        }
      });
      if (typeof faabSaveLocalBook === "function") faabSaveLocalBook();
      state.picks = [];
      state.sheetOpen = false;
      render();
      if (typeof showBettingToast === "function") showBettingToast(slipSuccessMessage(submitted));
      return Promise.resolve();
    }

    // Server mode: call Cloud Function placeBets (enforces passcode, lock, lines, odds, and FAAB balance atomically).
    if (isServerMode()) {
      // Server mode accepts the plaintext passcode only (a cached hash is never a credential).
      if (!rawPasscode) {
        if (typeof showBettingToast === "function") showBettingToast("Enter your team passcode first.");
        return Promise.reject({ code: "no-passcode" });
      }
      const selections = state.picks.map(function (p) {
        const sel = { marketType: p.marketType, stake: Math.round(Number(p.stake)) };
        if (p.marketType === "spread" || p.marketType === "ml") {
          sel.pickRosterId = Number(p.pickRosterId);
          sel.oppRosterId = Number(p.oppRosterId);
        } else if (p.marketType === "ou") {
          sel.rosterA = Number(p.rosterA);
          sel.rosterB = Number(p.rosterB);
          sel.side = p.side;
        } else if (p.marketType === "prop") {
          sel.propId = p.propId;
          sel.side = p.side;
        }
        // Exact line and odds shown to the member; the server rejects the slip if either moved.
        sel.expected = displayedQuote(p);
        return sel;
      });
      const slipWeeks = Array.from(new Set(submitted.map(function (p) { return Number(p.week); })));
      if (slipWeeks.length !== 1 || !Number.isInteger(slipWeeks[0])) {
        const err = { code: "invalid-slip" };
        if (typeof showBettingToast === "function") showBettingToast(slipErrorMessage(err));
        return Promise.reject(err);
      }
      const reqBody = {
        ownerId: ownerId,
        season: season,
        week: slipWeeks[0],
        selections: selections,
        requestId: typeof faabNewProofId === "function" ? faabNewProofId() : ("req_" + Date.now().toString(36))
      };
      reqBody.passcode = rawPasscode;

      state.submitting = true;
      return fetch(getFunctionsBaseUrl() + "/placeBets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reqBody)
      }).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (!res.ok || !data.ok) {
            throw { code: data.code || "server-error", message: data.error || "Bet rejected.", reason: data.reason,
              currentSelections: data.currentSelections, lines: data.lines };
          }
          return data;
        });
      }).then(function (data) {
        state.submitting = false;
        slipLineMoved = false;
        // Server mode never stores the passcode hash.
        if (typeof faabForgetAllPasscodeHashes === "function") faabForgetAllPasscodeHashes();
        return Promise.resolve().then(function () {
          const count = data.placedCount || state.picks.length;
          state.picks = [];
          state.sheetOpen = false;
          render();
          if (typeof showBettingToast === "function") {
            showBettingToast("Placed " + count + (count === 1 ? " bet" : " bets") + " (" + fmtNum(data.totalStake || stats.totalStake) + " FAAB).");
          }
          return data;
        });
      }).catch(function (err) {
        state.submitting = false;
        if (err && err.code === "line_moved") {
          const current = Array.isArray(err.currentSelections) ? err.currentSelections : [];
          state.picks.forEach(function (p) {
            const idx = submitted.findIndex(function (x) { return x.key === p.key; });
            const q = current.find(function (c) { return c.index === idx && c.marketType === p.marketType; });
            if (idx >= 0 && q) setServerCorrection(p, q);
          });
          slipLineMoved = true;
          render();
          updateConfirmDialog();
        } else if (err && (err.code === "betting_locked" || err.reason === "betting_locked" ||
            /^Betting is locked for Week /.test(String(err.message || "")))) {
          const errEl = document.getElementById("sbDialogErr");
          if (errEl) errEl.textContent = LOCKED_MSG;
        }
        if (err && err.code === "permission-denied") {
          if (typeof faabForgetPasscodeHash === "function") faabForgetPasscodeHash(ownerId);
          if (typeof showBettingToast === "function") showBettingToast("Incorrect passcode — bet not placed.");
        } else if (err && (err.code === "betting_locked" || err.reason === "betting_locked" ||
            /^Betting is locked for Week /.test(String(err.message || "")))) {
          if (typeof showBettingToast === "function") showBettingToast(LOCKED_MSG);
        } else if (err && err.message) {
          if (typeof showBettingToast === "function") showBettingToast(err.message);
        } else {
          if (typeof showBettingToast === "function") showBettingToast("Could not place bet slip — check your connection.");
        }
        throw err;
      });
    }

    const hashPromise = rawPasscode
      ? faabHashPasscode(rawPasscode)
      : Promise.resolve(faabCachedPasscodeHash(ownerId));
    state.submitting = true;
    return hashPromise.then(function (hash) {
      if (!hash) return Promise.reject({ code: "no-passcode" });
      const fb = window.__FAAB_FB;
      const batch = fb.writeBatch(fb.db);

      submitted.forEach(function (p) {
        const proofId = faabNewProofId();
        batch.set(fb.doc(fb.db, "faab_write_proofs", proofId), {
          ownerId: ownerId,
          passcodeHash: hash
        });
        if (p.marketType === "spread") {
          const ref = fb.doc(fb.collection(fb.db, "faab_wagers"));
          const docData = buildSpreadDoc(ownerId, season, nowIso, p);
          docData.proofId = proofId;
          batch.set(ref, docData);
        } else {
          if (!isNewMarketsWriteEnabled()) throw { code: "coming-soon" };
          const ref = fb.doc(fb.collection(fb.db, "faab_market_wagers"));
          const docData = buildMarketDoc(ownerId, season, nowIso, p);
          docData.proofId = proofId;
          batch.set(ref, docData);
        }
      });

      return batch.commit().then(function () { return hash; });
    }).then(function (hash) {
      state.submitting = false;
      if (typeof faabRememberPasscodeHash === "function") faabRememberPasscodeHash(ownerId, hash);
      if (typeof FAAB_LOCAL_IDENTITY !== "undefined") FAAB_LOCAL_IDENTITY = ownerId;
      state.picks = [];
      state.sheetOpen = false;
      render();
      if (typeof showBettingToast === "function") {
        showBettingToast(slipSuccessMessage(submitted));
      }
    }).catch(function (err) {
      state.submitting = false;
      if (err && err.code === "permission-denied") {
        if (typeof faabForgetPasscodeHash === "function") faabForgetPasscodeHash(ownerId);
      }
      if (typeof showBettingToast === "function") showBettingToast(slipErrorMessage(err));
      throw err;
    });
  }

  function buildSpreadDoc(ownerId, season, nowIso, p) {
    const amt = isNewMarketsWriteEnabled() ? Math.round(Number(p.stake)) : Number(p.stake);
    return {
      ownerId: ownerId,
      season: season,
      week: Number(p.week),
      pickRosterId: Number(p.pickRosterId),
      pickTeamName: p.pickTeamName,
      oppRosterId: Number(p.oppRosterId),
      oppTeamName: p.oppTeamName,
      spread: Number(p.spread),
      amount: amt,
      potentialPayout: amt * 2,
      status: "pending",
      placedAt: nowIso,
      settledAt: null,
      finalPickScore: null,
      finalOppScore: null
    };
  }

  function buildMarketDoc(ownerId, season, nowIso, p) {
    if (!isNewMarketsWriteEnabled()) throw { code: "coming-soon" };
    const amt = Math.round(Number(p.stake));
    const payout = ENG.calculatePotentialPayout(amt, p.marketType, p.americanOdds);
    const base = {
      ownerId: ownerId,
      season: season,
      week: Number(p.week),
      marketType: p.marketType,
      pickLabel: p.title,
      side: p.side,
      amount: amt,
      potentialPayout: payout,
      lockTimeMs: Number(p.lockTimeMs),
      status: "pending",
      placedAt: nowIso,
      settledAt: null,
      finalPickScore: null,
      finalOppScore: null,
      finalMetric: null,
      resultSummary: null
    };
    if (p.marketType === "ml") {
      base.pickRosterId = Number(p.pickRosterId);
      base.oppRosterId = Number(p.oppRosterId);
      base.pickTeamName = p.pickTeamName;
      base.oppTeamName = p.oppTeamName;
      base.americanOdds = Number(p.americanOdds);
    } else if (p.marketType === "ou") {
      base.rosterA = Number(p.rosterA);
      base.rosterB = Number(p.rosterB);
      base.teamAName = p.teamAName;
      base.teamBName = p.teamBName;
      base.totalLine = Number(p.totalLine);
    } else if (p.marketType === "prop") {
      base.propId = p.propId;
      base.propKind = p.propKind;
      base.propQuestion = p.propQuestion;
      base.threshold = Number(p.threshold || 0);
      if (p.rosterA != null) base.rosterA = Number(p.rosterA);
      if (p.rosterB != null) base.rosterB = Number(p.rosterB);
    }
    return base;
  }

  // ---------- RENDERING ----------
  function renderIdentityHtml(selectId, extraCls) {
    const ownerId = getActiveOwnerId();
    const activeTeam = getTeamByOwner(ownerId);
    const sorted = getTeams().slice().sort(function (a, b) { return a.team.localeCompare(b.team); });
    return '<div class="sb-identity ' + (extraCls || "") + '">' +
      (activeTeam ? '<img class="sb-av" src="' + esc(activeTeam.avatar || "championship-trophy.webp") + '" alt="">' : '') +
      '<div style="flex:1;min-width:0">' +
        '<label for="' + selectId + '">Team for betting</label>' +
        '<select id="' + selectId + '" data-sb-identity="1">' +
          '<option value=""' + (!activeTeam ? " selected" : "") + '>Choose a team…</option>' +
          sorted.map(function (t) {
            return '<option value="' + esc(t.ownerId) + '"' + (t.ownerId === ownerId ? " selected" : "") + '>' + esc(t.team) + '</option>';
          }).join("") +
        '</select>' +
      '</div></div>';
  }

  function renderGameCard(board, pair) {
    const a = getTeamByRoster(pair.a) || { rosterId: pair.a, team: "Team " + pair.a, wins: 0, losses: 0, manager: "" };
    const b = getTeamByRoster(pair.b) || { rosterId: pair.b, team: "Team " + pair.b, wins: 0, losses: 0, manager: "" };
    const m = buildMarketsForPair(board.week, pair);
    const fin = board.isFinal;
    const locked = fin || (typeof isWeekLocked === "function" && isWeekLocked(board.week));
    const pa = typeof pair.aPoints === "number" ? pair.aPoints : 0;
    const pb = typeof pair.bPoints === "number" ? pair.bPoints : 0;
    const aCovered = fin && (pa + m.spread.a - pb > 0);
    const bCovered = fin && (pb + m.spread.b - pa > 0);
    const totalActual = fin ? (pa + pb) : 0;

    function isSel(key) {
      return !locked && state.picks.some(function (p) { return p.key === key; });
    }

    function oddsBtn(key, lineText, subText, disabled, selected, aria) {
      return '<button type="button" class="sb-odds' + (disabled ? " locked" : "") + (selected ? " selected" : "") + '"' +
        ' data-sb-pick="' + esc(key) + '"' +
        (disabled ? " disabled" : "") +
        ' aria-pressed="' + (selected ? "true" : "false") + '"' +
        ' aria-label="' + esc(aria) + '">' +
        '<span class="line">' + (disabled ? lockSvg() : (selected ? checkSvg() : "")) + esc(lineText) + '</span>' +
        '<small>' + esc(subText) + '</small>' +
      '</button>';
    }

    function marketLine(key, lineText, subText, aria) {
      if (!isNewMarketsWriteEnabled()) {
        return '<div class="sb-odds sb-comingsoon" aria-disabled="true" aria-label="' + esc(aria + " — Coming soon") + '">' +
          '<span class="line">' + esc(lineText) + '</span><small>Coming soon</small></div>';
      }
      return oddsBtn(key, lineText, subText, locked, isSel(key), aria);
    }

    const spKeyA = "spread:" + board.week + ":" + a.rosterId + ":" + b.rosterId;
    const spKeyB = "spread:" + board.week + ":" + b.rosterId + ":" + a.rosterId;
    const mlKeyA = "ml:" + board.week + ":" + a.rosterId + ":" + b.rosterId;
    const mlKeyB = "ml:" + board.week + ":" + b.rosterId + ":" + a.rosterId;
    const ouKeyO = "ou:" + board.week + ":" + a.rosterId + ":" + b.rosterId + ":over";
    const ouKeyU = "ou:" + board.week + ":" + a.rosterId + ":" + b.rosterId + ":under";

    const rowA =
      '<div class="sb-teamrow' + (fin ? " final" : "") + (aCovered ? " covered" : "") + '">' +
        '<img class="sb-av" src="' + esc(a.avatar || "championship-trophy.webp") + '" alt="">' +
        '<div class="sb-teamtext"><span class="sb-teamname">' + esc(a.team) + '</span>' +
          '<span class="sb-teammeta">' + (a.wins || 0) + '–' + (a.losses || 0) + (a.manager ? ' · ' + esc(a.manager) : '') + '</span></div>' +
        (fin ? '<span class="sb-score' + (pa > pb ? " win" : "") + '">' + pa.toFixed(2) + '</span>' : '') +
        oddsBtn(spKeyA, ENG.formatSpread(m.spread.a), abbrOf(a), locked, isSel(spKeyA), a.team + " spread " + ENG.formatSpread(m.spread.a)) +
        marketLine(mlKeyA, ENG.formatAmericanOdds(m.ml.a), Math.round(m.ml.probA * 100) + "%", a.team + " moneyline " + ENG.formatAmericanOdds(m.ml.a)) +
        marketLine(ouKeyO, "O " + m.ou.total.toFixed(1), "1:1", "Over " + m.ou.total.toFixed(1)) +
      '</div>';

    const rowB =
      '<div class="sb-teamrow' + (fin ? " final" : "") + (bCovered ? " covered" : "") + '">' +
        '<img class="sb-av" src="' + esc(b.avatar || "championship-trophy.webp") + '" alt="">' +
        '<div class="sb-teamtext"><span class="sb-teamname">' + esc(b.team) + '</span>' +
          '<span class="sb-teammeta">' + (b.wins || 0) + '–' + (b.losses || 0) + (b.manager ? ' · ' + esc(b.manager) : '') + '</span></div>' +
        (fin ? '<span class="sb-score' + (pb > pa ? " win" : "") + '">' + pb.toFixed(2) + '</span>' : '') +
        oddsBtn(spKeyB, ENG.formatSpread(m.spread.b), abbrOf(b), locked, isSel(spKeyB), b.team + " spread " + ENG.formatSpread(m.spread.b)) +
        marketLine(mlKeyB, ENG.formatAmericanOdds(m.ml.b), Math.round(m.ml.probB * 100) + "%", b.team + " moneyline " + ENG.formatAmericanOdds(m.ml.b)) +
        marketLine(ouKeyU, "U " + m.ou.total.toFixed(1), "1:1", "Under " + m.ou.total.toFixed(1)) +
      '</div>';

    let resultHtml;
    if (fin) {
      const covHtml = aCovered
        ? '<span class="sb-reslabel sb-good">✓ ' + esc(abbrOf(a)) + ' Covered</span> <span class="sb-reslabel sb-bad">× ' + esc(abbrOf(b)) + ' Didn’t cover</span>'
        : bCovered
          ? '<span class="sb-reslabel sb-good">✓ ' + esc(abbrOf(b)) + ' Covered</span> <span class="sb-reslabel sb-bad">× ' + esc(abbrOf(a)) + ' Didn’t cover</span>'
          : '<span class="sb-reslabel sb-neutral">＝ Push</span>';
      const ouLabel = totalActual > m.ou.total ? "Over " + m.ou.total.toFixed(1) : (totalActual < m.ou.total ? "Under " + m.ou.total.toFixed(1) : "O/U Push");
      resultHtml = '<div>' + covHtml + '</div><span>Total ' + totalActual.toFixed(1) + ' · ' + ouLabel + '</span>';
    } else {
      const fav = m.spread.a < 0 ? a : b;
      resultHtml = '<span>' + esc(fav.team) + ' favored by ' + Math.abs(m.spread.a).toFixed(1) + '</span>' +
        '<span>Proj. total ' + m.ou.total.toFixed(1) + '</span>';
    }

    return '<article class="sb-game">' +
      '<div class="sb-colheads' + (fin ? " final" : "") + '">' +
        '<span>Matchup</span>' + (fin ? '<span>Final</span>' : '') + '<span>Spread</span><span>ML</span><span>O/U</span>' +
      '</div>' +
      rowA + rowB +
      '<div class="sb-result">' + resultHtml + '</div>' +
    '</article>';
  }

  function renderPropsBoard(board) {
    const props = getPropsForBoard(board);
    const fin = board.isFinal;
    const locked = fin || (typeof isWeekLocked === "function" && isWeekLocked(board.week));
    const newEnabled = isNewMarketsWriteEnabled();

    const filtered = props.filter(function (p) {
      return state.propFilter === "all" || p.group === state.propFilter;
    });

    const cardsHtml = filtered.map(function (pr) {
      const choicesHtml = pr.choices.map(function (ch) {
        const key = "prop:" + board.week + ":" + pr.propId + ":" + ch.side;
        if (!newEnabled) {
          return '<div class="sb-propchoice sb-comingsoon" aria-disabled="true"><span>' + esc(ch.label) + '</span></div>';
        }
        const selected = !locked && state.picks.some(function (x) { return x.key === key; });
        const won = fin && pr.winningSide === ch.side;
        return '<button type="button" class="sb-propchoice' + (selected ? " selected" : "") + (won ? " won" : "") + '"' +
          ' data-sb-pick="' + esc(key) + '"' +
          (locked ? " disabled" : "") +
          ' aria-pressed="' + (selected ? "true" : "false") + '">' +
          '<span>' + esc(ch.label) + '</span>' +
          (locked ? lockSvg() : (selected ? checkSvg() : "")) +
        '</button>';
      }).join("");

      const resHtml = fin
        ? (pr.winningSide === "push"
            ? '<span class="sb-reslabel sb-neutral">＝ Push</span><span>' + esc(pr.resultText) + '</span>'
            : '<span class="sb-reslabel sb-good">✓ ' + esc((pr.choices.find(function (c) { return c.side === pr.winningSide; }) || {}).label || "Hit") + ' Covered</span><span>' + esc(pr.resultText) + '</span>')
        : '<span>' + esc(pr.detail) + '</span>';

      return '<article class="sb-game sb-prop">' +
        '<h4>' + esc(pr.question) + '</h4>' +
        '<div class="sb-propchoices">' + choicesHtml + '</div>' +
        '<div class="sb-result">' + resHtml + '</div>' +
      '</article>';
    }).join("");

    return '<div class="sb-propintro">' +
      '<p>' + (newEnabled
        ? 'League props pay 1:1 and settle automatically from final Sleeper scores.'
        : 'These prop lines are shown for information only.') + '</p>' +
      '<div class="sb-propfilters" role="group" aria-label="Filter league props">' +
        [['all', 'All'], ['league', 'League scoring'], ['winners', 'Matchup winners']].map(function (f) {
          return '<button type="button" data-sb-propfilter="' + f[0] + '" aria-pressed="' + (state.propFilter === f[0] ? "true" : "false") + '">' + f[1] + '</button>';
        }).join("") +
      '</div></div>' +
      '<div class="sb-props-grid">' + cardsHtml + '</div>';
  }

  function renderSlipHtml() {
    const s = slipStats();
    const activeTeam = getTeamByOwner(s.ownerId);
    const newEnabled = isNewMarketsWriteEnabled();

    let body = "";
    if (s.locked) {
      const board = currentBoardData();
      body = '<div class="sb-empty">' + lockSvg() + '<b>Week ' + (board ? board.week : "") + ' is closed</b>' +
        (state.viewMode === "final"
          ? 'Showing final scores and spread/O/U/prop results.<div style="margin-top:12px"><button type="button" class="sb-secondary" data-sb-view="live">View open Week ' + (LAST_MATCHUPS ? LAST_MATCHUPS.week : 17) + '</button></div>'
          : 'Betting locked at kickoff. Open bets settle once Sleeper posts final scores.') + '</div>';
    } else if (!state.picks.length) {
      body = '<div class="sb-empty"><b>Your bet slip is empty</b>' + (newEnabled ? 'Tap any Spread, ML, O/U, or League Prop button to build your slip.' : 'Tap any Spread button to build your slip.') + '</div>';
    } else {
      body = (isServerMode() && slipLineMoved ? '<div class="sb-warn sb-line-moved" role="status">' + LINE_MOVED_MSG + '</div>' : '') +
      state.picks.map(function (p, i) {
        const ret = !newEnabled && p.marketType === "spread" ? Number(p.stake || 0) * 2 : ENG.calculatePotentialPayout(p.stake, p.marketType, p.americanOdds);
        const tag = p.marketType === "spread" ? "Spread · 1:1"
          : p.marketType === "ml" ? "Moneyline · " + ENG.formatAmericanOdds(p.americanOdds)
          : p.marketType === "ou" ? "Over/Under · 1:1"
          : "League Prop · 1:1";
        return '<div class="sb-pick">' +
          '<div class="sb-picktop"><div>' +
            '<div class="sb-picktype">' + esc(tag) + (p.marketType !== "spread" && !newEnabled ? ' · <span style="color:var(--sb-gold)">Coming soon</span>' : '') + '</div>' +
            '<b>' + esc(p.title) + '</b>' +
            '<div class="opp">' + esc(p.detail) + '</div>' +
          '</div>' +
          '<button type="button" class="sb-iconbtn" data-sb-remove="' + i + '" aria-label="Remove pick">' + icon("M6 6l12 12M18 6L6 18") + '</button></div>' +
          '<div class="sb-staking">' +
            '<label for="sbStake-' + i + '" style="font-size:12.5px;color:var(--sb-slate)">Stake (FAAB)</label>' +
            '<div class="sb-stepper">' +
              '<button type="button" data-sb-step="-5" data-sb-idx="' + i + '" aria-label="Decrease stake by 5"' + (Number(p.stake) <= 1 ? " disabled" : "") + '>−</button>' +
              '<input id="sbStake-' + i + '" data-sb-stake="' + i + '" type="number" inputmode="' + (!newEnabled && p.marketType === "spread" ? 'decimal" min="0" step="any' : 'numeric" min="1" step="1') + '" value="' + esc(p.stake) + '">' +
              '<button type="button" data-sb-step="5" data-sb-idx="' + i + '" aria-label="Increase stake by 5">+</button>' +
            '</div>' +
          '</div>' +
          (state.picks.length === 1
            ? '<div class="sb-quick">' + [10, 25, 50, 100].map(function (v) {
                return '<button type="button" data-sb-quick="' + v + '" aria-pressed="' + (Number(p.stake) === v ? "true" : "false") + '">' + v + '</button>';
              }).join("") + '</div>'
            : '<div style="font-size:11.5px;color:var(--sb-muted);margin-top:6px;text-align:right">Returns ' + fmtNum(ret) + ' FAAB</div>') +
        '</div>';
      }).join("");

      body += '<div class="sb-totals">' +
        '<div class="sb-totalrow"><span>Total stake</span><b>' + fmtNum(s.totalStake) + ' FAAB</b></div>' +
        '<div class="sb-totalrow"><span>Balance after placing</span><b>' + (s.over ? "—" : fmtNum(s.avail - s.totalStake) + " FAAB") + '</b></div>' +
        '<div class="sb-totalrow big"><span>Potential return</span><b>' + fmtNum(s.totalReturn) + ' FAAB</b></div>' +
        '<div class="sb-totalrow"><span>Includes original stake</span><span>Profit +' + fmtNum(Math.max(0, s.totalReturn - s.totalStake)) + '</span></div>' +
      '</div>';

      if (s.hasPreviewOnly) {
        body += '<div class="sb-warn"><strong>Coming soon:</strong> Moneyline, over/under and prop bets are coming soon. Remove non-spread picks to place spread bets.</div>';
      }
      if (s.invalid) {
        body += '<div class="sb-err" role="alert">' + (newEnabled ? 'Enter a whole number of at least 1 FAAB for each pick.' : 'Enter a bet amount first.') + '</div>';
      } else if (!s.ownerId) {
        body += '<div class="sb-warn" role="status">Choose a team on this sportsbook page to see its available FAAB and place the bet.</div>';
      } else if (s.over) {
        body += '<div class="sb-err" role="alert">This slip exceeds your available FAAB by ' + fmtNum(s.totalStake - s.avail) + '.</div>';
      }

      body += '<button type="button" class="sb-primary" data-sb-action="confirm"' + (s.canSubmit ? "" : " disabled") + '>' +
        (s.hasPreviewOnly ? "Coming soon" : !s.ownerId ? "Choose a team to bet" : "Confirm " + fmtNum(s.totalStake) + " FAAB " + (state.picks.length === 1 ? "bet" : "bets")) +
      '</button>';
      if (state.picks.length > 1) {
        body += '<div class="sb-slipfoot">Each pick is an individual bet submitted atomically.</div>';
      }
    }

    return '<div class="sb-handle" aria-hidden="true"></div>' +
      '<div class="sb-sliphead">' +
        '<h3>Bet slip</h3>' +
        '<div style="display:flex;align-items:center;gap:8px">' +
          '<span class="sb-count">' + state.picks.length + (state.picks.length === 1 ? " pick" : " picks") + '</span>' +
          '<button type="button" class="sb-iconbtn sb-sheetclose" data-sb-action="closesheet" aria-label="Collapse bet slip">' + icon("M6 9l6 6 6-6") + '</button>' +
        '</div>' +
      '</div>' +
      '<div class="sb-bettor">' +
        (activeTeam
          ? '<div class="who"><img class="sb-av sm" src="' + esc(activeTeam.avatar || "championship-trophy.webp") + '" alt="">' +
              '<div><b>' + esc(activeTeam.team) + '</b><small>' + esc(activeTeam.manager || "") + '</small></div></div>' +
            '<div class="sb-balance"><b>' + fmtNum(s.avail) + '</b><small>Available FAAB</small></div>'
          : renderIdentityHtml("sbIdentitySlip", "sb-slip-team")) +
      '</div>' +
      body +
      '<div class="sb-slipfoot">' + lockSvg() + (newEnabled ? "Emulator test mode · all markets active" : "Live sync · spreads active, new markets coming soon") + '</div>';
  }

  function renderWagerRow(w, showBettor) {
    const sealed = w.status === "pending";
    const mkt = w.marketType === "ml" ? "ML" : w.marketType === "ou" ? "O/U" : w.marketType === "prop" ? "Prop" : "Spread";
    const bettor = getTeamByOwner(w.ownerId);
    const title = sealed
      ? "🔒 Sealed until final"
      : (w.pickLabel || ((w.pickTeamName || "Team") + " " + ENG.formatSpread(w.spread)));
    const subParts = [];
    if (showBettor && bettor) subParts.push(bettor.team);
    if (sealed) {
      subParts.push("Pick hidden until final");
    } else if (w.resultSummary) {
      subParts.push(w.resultSummary);
    } else if (w.oppTeamName) {
      subParts.push("vs. " + w.oppTeamName + (typeof w.finalPickScore === "number" ? " · " + w.finalPickScore.toFixed(1) + "–" + Number(w.finalOppScore || 0).toFixed(1) : ""));
    }
    const delta = w.status === "won" ? (Number(w.potentialPayout || w.amount * 2) - Number(w.amount)) : (w.status === "lost" ? -Number(w.amount) : 0);
    const badge = sealed
      ? '<span class="sb-badge sb-neutral">' + lockSvg() + 'Open</span>'
      : w.status === "won"
        ? '<span class="sb-badge sb-good">✓ Covered</span>'
        : w.status === "lost"
          ? '<span class="sb-badge sb-bad">× Didn’t cover</span>'
          : '<span class="sb-badge sb-neutral">＝ Push</span>';

    return '<div class="sb-betrow">' +
      '<span class="wk">Wk ' + esc(w.week) + '</span>' +
      '<div><b><span class="sb-mkt-tag">' + mkt + '</span>' + esc(title) + '</b><small>' + esc(subParts.join(" · ")) + '</small></div>' +
      '<div class="sb-amount"><b>' + fmtNum(w.amount) + ' FAAB</b><small>' + (sealed ? "Returns " + fmtNum(w.potentialPayout || w.amount * 2) : fmtSigned(delta) + " FAAB") + '</small></div>' +
      badge +
    '</div>';
  }

  function renderMyBetsHtml() {
    const ownerId = getActiveOwnerId();
    const activeTeam = getTeamByOwner(ownerId);
    const all = getAllWagers();
    const mine = all.filter(function (w) { return ownerId && w.ownerId === ownerId; });
    const open = mine.filter(function (w) { return w.status === "pending"; });
    const settled = mine.filter(function (w) { return w.status !== "pending"; });
    const list = state.myTab === "open" ? open : (state.myTab === "settled" ? settled : all);
    const shown = state.showAllMine ? list : list.slice(0, 5);

    let body = "";
    if (shown.length) {
      body = shown.map(function (w) { return renderWagerRow(w, state.myTab === "league"); }).join("");
      if (list.length > 5) {
        body += '<button type="button" class="sb-secondary" style="width:100%;margin-top:10px" data-sb-action="moremine">' +
          (state.showAllMine ? "Show fewer" : "Show all " + list.length + " bets") + '</button>';
      }
    } else {
      body = '<div class="sb-empty"><b>' + (state.myTab === "open" ? "No open bets" : "No settled bets") + '</b>' +
        esc(activeTeam ? activeTeam.team : "The league") + ' has no ' + state.myTab + ' wagers yet.</div>';
      if (!mine.length && all.length) {
        body += '<div style="margin-top:12px;padding-top:12px;border-top:1px solid var(--sb-line)"><b style="font-size:13px">Recent league activity</b>' +
          all.slice(0, 3).map(function (w) { return renderWagerRow(w, true); }).join("") + '</div>';
      }
    }

    return '<div class="sb-panelhead"><div><h3>' + (activeTeam ? 'Team Bets' : 'League Bets') + '</h3><p class="sb-panelsub">' + esc(activeTeam ? activeTeam.team : "All teams") + ' · Spreads, ML, O/U &amp; Props</p></div>' +
      '<button type="button" class="sb-secondary" data-sb-action="balances">All FAAB balances</button></div>' +
      '<div class="sb-tabs" role="tablist">' +
        (activeTeam
          ? [['open', 'Open', open.length], ['settled', 'Settled', settled.length], ['league', 'League activity', all.length]]
          : [['league', 'League activity', all.length]]).map(function (t) {
          return '<button type="button" role="tab" data-sb-mytab="' + t[0] + '" aria-selected="' + (state.myTab === t[0] ? "true" : "false") + '">' + t[1] + ' (' + t[2] + ')</button>';
        }).join("") +
      '</div>' + body;
  }

  function renderLeadersHtml() {
    const ownerId = getActiveOwnerId();
    const all = getAllWagers();
    const weeks = [];
    all.forEach(function (w) { if (weeks.indexOf(Number(w.week)) === -1) weeks.push(Number(w.week)); });
    weeks.sort(function (a, b) { return b - a; });

    const rows = getTeams().map(function (t) {
      const ws = all.filter(function (w) {
        return w.ownerId === t.ownerId && (state.period === "season" || String(w.week) === state.period);
      });
      const wins = ws.filter(function (w) { return w.status === "won"; }).length;
      const loss = ws.filter(function (w) { return w.status === "lost"; }).length;
      const net = ws.reduce(function (acc, w) {
        if (w.status === "won") return acc + (Number(w.potentialPayout || w.amount * 2) - Number(w.amount));
        if (w.status === "lost") return acc - Number(w.amount);
        return acc;
      }, 0);
      const rem = typeof faabRealRemainingForRoster === "function" ? faabRealRemainingForRoster(t.rosterId) : 4000;
      return { team: t, count: ws.length, wins: wins, loss: loss, net: net, rem: rem, avail: getCombinedAvailableFaab(t.ownerId) };
    }).sort(function (a, b) { return b.net - a.net || b.count - a.count; });

    let content = "";
    if (state.ledgerTab === "ledger") {
      const filtered = all.filter(function (w) { return state.period === "season" || String(w.week) === state.period; });
      const shown = state.showAllLeague ? filtered : filtered.slice(0, 8);
      content = shown.length
        ? shown.map(function (w) { return renderWagerRow(w, true); }).join("") +
          (filtered.length > 8 ? '<button type="button" class="sb-secondary" style="width:100%;margin-top:10px" data-sb-action="moreleague">' + (state.showAllLeague ? "Show fewer" : "Show all " + filtered.length + " wagers") + '</button>' : '')
        : '<div class="sb-empty">No wagers recorded for this period.</div>';
    } else {
      const isBal = state.ledgerTab === "balances";
      let list = isBal ? rows.slice().sort(function (a, b) { return b.avail - a.avail; }) : rows;
      if (!isBal && !state.showAllTeams) list = list.filter(function (r) { return r.count > 0; });
      content = '<table class="sb-table"><thead><tr><th>#</th><th>Team</th>' +
        (isBal ? '<th class="num">Sleeper</th><th class="num">Available</th>' : '<th class="num">W–L</th><th class="num">Net FAAB</th>') +
        '</tr></thead><tbody>' +
        list.map(function (r, idx) {
          const isMe = r.team.ownerId === ownerId;
          return '<tr class="' + (isMe ? "mine" : "") + '">' +
            '<td>' + (idx + 1) + '</td>' +
            '<td><div class="sb-cellteam"><img class="sb-av sm" src="' + esc(r.team.avatar || "championship-trophy.webp") + '" alt=""><span>' + esc(r.team.team) + (isMe ? '<span class="sb-you">Selected</span>' : '') + '</span></div></td>' +
            (isBal
              ? '<td class="num">' + fmtNum(r.rem) + '</td><td class="num"><b>' + fmtNum(r.avail) + '</b></td>'
              : '<td class="num">' + r.wins + '–' + r.loss + '</td><td class="num ' + (r.net > 0 ? "sb-good" : r.net < 0 ? "sb-bad" : "sb-neutral") + '"><b>' + fmtSigned(r.net) + '</b></td>') +
          '</tr>';
        }).join("") +
        '</tbody></table>' +
        (!isBal ? '<button type="button" class="sb-secondary" style="width:100%;margin-top:10px" data-sb-action="allteams">' + (state.showAllTeams ? "Show teams with bets only" : "Show all 12 teams") + '</button>' : '');
    }

    return '<div class="sb-panelhead"><div><h3>Betting leaderboard</h3><p class="sb-panelsub">Combined ledger across spreads, ML, O/U &amp; props</p></div>' +
      '<select class="sb-filterselect" data-sb-period="1" aria-label="Filter period">' +
        '<option value="season"' + (state.period === "season" ? " selected" : "") + '>2026 season</option>' +
        weeks.map(function (w) { return '<option value="' + w + '"' + (state.period === String(w) ? " selected" : "") + '>Week ' + w + '</option>'; }).join("") +
      '</select></div>' +
      '<div class="sb-tabs" role="tablist">' +
        [['leaders', 'Leaderboard'], ['balances', 'FAAB balances'], ['ledger', 'Betting ledger']].map(function (t) {
          return '<button type="button" role="tab" data-sb-ledgertab="' + t[0] + '" aria-selected="' + (state.ledgerTab === t[0] ? "true" : "false") + '">' + t[1] + '</button>';
        }).join("") +
      '</div>' + content +
      '<p class="sb-note">Available FAAB = Sleeper remaining budget + net betting adjustments. The commissioner applies settled adjustments to Sleeper every Tuesday.</p>';
  }

  function renderRulesHtml() {
    const cfg = ENG.CONFIG;
    return '<div class="sb-panelhead"><div><h3>How betting works</h3><p class="sb-panelsub">In-league FAAB game · no real money</p></div></div>' +
      '<ol class="sb-rules">' +
        '<li><span class="sb-rulenum">1</span><div><b>Spreads, Over/Under &amp; League Props pay 1:1</b><p>A 25 FAAB bet returns 50 FAAB (stake + 25 profit). Exact pushes return your stake.</p></div></li>' +
        '<li><span class="sb-rulenum">2</span><div><b>Moneyline uses fair American odds</b><p>Pick the straight-up winner at no-vig odds derived from the matchup spread. Favorites pay less than 1:1; underdogs pay more.</p></div></li>' +
        '<li><span class="sb-rulenum">3</span><div><b>Locks at kickoff, sealed until final</b><p>All markets lock at estimated Thursday kickoff. Open picks stay sealed in Team Bets and the ledger until final Sleeper scores post.</p></div></li>' +
        '<li><span class="sb-rulenum">4</span><div><b>Passcode-protected shared book</b><p>The league is the house. Confirming a bet slip uses your team passcode and checks your combined FAAB balance across all open bets.</p></div></li>' +
      '</ol>' +
      '<details class="sb-details"><summary>How lines work (formulas &amp; constants)</summary>' +
        '<p><strong>Spread:</strong> Season scoring average regressed 3 games toward Power Score estimate (<code>teamAvgPPG</code>), rounded to a half-point and capped at ±' + cfg.SPREAD_MAX_MARGIN + '.</p>' +
        '<p><strong>Moneyline:</strong> Win probability <code>p = Φ(−spread / σ)</code> using normal CDF with <code>σ = ' + cfg.SIGMA.toFixed(1) + '</code> pts (calibrated from 388 NUT FFL games, 2023–2026) and <code>vig = ' + cfg.VIG + '</code>. Fair American odds: favorites <code>−round(100·p/(1−p))</code>, underdogs <code>+round(100·(1−p)/p)</code>.</p>' +
        '<p><strong>Over/Under:</strong> <code>total = round((teamAvgPPG(A) + teamAvgPPG(B)) × 2) / 2</code>. Pays 1:1; exact totals push and refund the stake.</p>' +
        '<p><strong>League Props:</strong> Frozen at kickoff from scheduled matchups (High &gt; ' + cfg.PROP_THRESHOLDS.highScore + ', Low ≥ ' + cfg.PROP_THRESHOLDS.lowScore + ', Avg &gt; ' + cfg.PROP_THRESHOLDS.leagueAvg + ', Blowout ≥ ' + cfg.PROP_THRESHOLDS.blowoutMargin + ', plus straight-up matchup winners). Settled from final Sleeper scores; pushes refund.</p>' +
      '</details>' +
      '<div class="sb-ruleactions">' +
        '<button type="button" class="sb-secondary" data-sb-action="commissioner">Commissioner line editor</button>' +
        '<button type="button" class="sb-secondary" onclick="dsNavigate(\'faab\',\'faab-bonus\')">Weekly Bonus Games</button>' +
      '</div>';
  }

  function render() {
    ensureMarketSubscription();
    ensureServerLinesSubscription();
    const mount = document.getElementById("dsSportsbookRoot");
    if (!mount) return;
    if (!state.picks.length) slipLineMoved = false;
    syncServerPicks();
    const oldDialog = isServerMode() ? document.getElementById("sbDialog") : null;
    const keepDialog = oldDialog && oldDialog.open ? oldDialog : null;
    const focused = keepDialog && keepDialog.contains(document.activeElement) ? document.activeElement : null;

    const board = currentBoardData();
    if (!board || !getTeams().length) {
      mount.innerHTML = '<div class="sb-panel"><p style="margin:0;color:var(--sb-slate)">Loading live Sleeper matchups and FAAB balances…</p></div>';
      return;
    }

    ensureFinalWeekData();
    const all = getAllWagers();
    const settled = all.filter(function (w) { return w.status === "won" || w.status === "lost"; });
    const won = settled.filter(function (w) { return w.status === "won"; }).length;
    const lost = settled.filter(function (w) { return w.status === "lost"; }).length;
    const totalStaked = all.reduce(function (a, w) { return a + Number(w.amount || 0); }, 0);
    const ownerId = getActiveOwnerId();
    const activeTeam = getTeamByOwner(ownerId);
    const avail = ownerId ? getCombinedAvailableFaab(ownerId) : 0;
    const newEnabled = isNewMarketsWriteEnabled();

    const lockText = typeof formatLockTime === "function" ? formatLockTime(board.week) + " PT" : "";
    const propsCount = getPropsForBoard(board).length;
    const s = slipStats();

    const barHtml = s.locked
      ? '<span>Week ' + board.week + (board.isFinal ? ' · Final' : ' · Locked') + '</span><span class="review">Bet slip ' + icon("M6 15l6-6 6 6") + '</span>'
      : (!state.picks.length
          ? '<span>Bet slip · 0 picks</span><span class="review">' + (ownerId ? fmtNum(avail) + ' FAAB' : 'Open') + '</span>'
          : '<span>' + state.picks.length + (state.picks.length === 1 ? ' pick' : ' picks') + ' · ' + fmtNum(s.totalStake) + ' FAAB</span><span class="review">Review ' + icon("M6 15l6-6 6 6") + '</span>');

    mount.innerHTML =
      '<div class="sb-root">' +
        '<section class="sb-hero">' +
          '<div class="sb-hero-main">' +
            '<div class="sb-eyebrow">The NUT FFL · Shared FAAB Sportsbook</div>' +
            '<h2>FAAB Sportsbook</h2>' +
            '<p>' + (newEnabled ? 'Spreads, fair Moneylines, Over/Unders, and weekly League Props in one place.' : 'Place spread bets and follow upcoming markets in one place.') + '</p>' +
          '</div>' +
          renderIdentityHtml("sbIdentityDesktop", "desktop") +
        '</section>' +

        '<div class="sb-layout">' +
          '<div class="sb-left">' +
            '<section class="sb-board">' +
              '<div class="sb-boardhead">' +
                '<h3>Week ' + board.week + (state.tab === "lines" ? " Game Lines" : " League Props") + '</h3>' +
                '<div class="sb-boardstatus">' +
                  '<span class="sb-status">' + (board.isFinal ? lockSvg() : clockSvg()) + esc(countdownLabel(board.week, board.isFinal)) + '</span>' +
                  '<span class="sb-dot">·</span><span>' + (board.isFinal ? "Week " + board.week + " Final" : esc(lockText)) + '</span>' +
                  '<span class="sb-dot">·</span><span>' + (newEnabled ? 'Spread/O/U/Props 1:1 · ML fair odds' : 'Spread 1:1') + '</span>' +
                '</div>' +
              '</div>' +

              '<div class="sb-tabs sb-market-tabs" role="tablist" aria-label="Sportsbook markets">' +
                '<button type="button" role="tab" data-sb-tab="lines" aria-selected="' + (state.tab === "lines" ? "true" : "false") + '">Game Lines <span>' + board.pairs.length + '</span></button>' +
                '<button type="button" role="tab" data-sb-tab="props" aria-selected="' + (state.tab === "props" ? "true" : "false") + '">League Props ' +
                  (newEnabled ? '<span class="sb-pill emu">Active</span>' : '<span class="sb-pill">Coming soon</span>') +
                  ' <span>' + propsCount + '</span></button>' +
              '</div>' +

              '<div class="sb-toolbar">' +
                '<div class="sb-segment" role="group" aria-label="Week view">' +
                  '<button type="button" data-sb-view="live" aria-pressed="' + (state.viewMode === "live" ? "true" : "false") + '">Week ' + (LAST_MATCHUPS ? LAST_MATCHUPS.week : board.week) + ' · Live</button>' +
                  '<button type="button" data-sb-view="final" aria-pressed="' + (state.viewMode === "final" ? "true" : "false") + '">Week ' + ((LAST_MATCHUPS ? LAST_MATCHUPS.week : 17) - 1) + ' · Final</button>' +
                '</div>' +
                '<button type="button" class="sb-infolink" data-sb-action="info">' + infoSvg() + 'In-league FAAB only</button>' +
              '</div>' +

              (newEnabled ? '' : '<p class="sb-comingsoon-note">Moneyline, over/under and prop bets are coming soon. Greyed-out lines are informational only; spread bets are open.</p>') +
              '<div class="sb-marketpanel">' +
                (state.tab === "lines"
                  ? '<div class="sb-games">' + board.pairs.map(function (p) { return renderGameCard(board, p); }).join("") + '</div>'
                  : renderPropsBoard(board)) +
              '</div>' +
            '</section>' +

            '<section class="sb-stats" aria-label="Sportsbook stats">' +
              '<div class="sb-stat"><span>Available FAAB</span><b>' + fmtNum(avail) + ' FAAB</b><small>' + esc(activeTeam ? activeTeam.team : "") + '</small></div>' +
              '<div class="sb-stat"><span>League settled bets</span><b>' + won + '–' + lost + '</b><small>' + all.length + ' total wagers</small></div>' +
              '<div class="sb-stat"><span>Total FAAB staked</span><b>' + fmtNum(totalStaked) + ' FAAB</b><small>Shared league ledger</small></div>' +
            '</section>' +

            renderIdentityHtml("sbIdentityMobile", "sb-mobileidentity") +
            '<button type="button" class="sb-infolink sb-info-mobile" data-sb-action="info">' + infoSvg() + 'In-league FAAB only</button>' +

            '<section class="sb-panel sb-mybets">' + renderMyBetsHtml() + '</section>' +
          '</div>' +

          '<button type="button" class="sb-scrim" data-sb-action="closesheet" aria-label="Close bet slip"></button>' +
          '<aside class="sb-slip" id="sbSlip" aria-label="Shared bet slip">' + renderSlipHtml() + '</aside>' +
        '</div>' +

        '<div class="sb-lower">' +
          '<section class="sb-panel sb-leaders" id="sbLeadersPanel">' + renderLeadersHtml() + '</section>' +
          '<section class="sb-panel sb-rules-panel">' + renderRulesHtml() + '</section>' +
        '</div>' +

        '<button type="button" class="sb-slipbar" id="sbSlipBar" data-sb-action="opensheet">' + barHtml + '</button>' +
        '<dialog class="sb-dialog" id="sbDialog"></dialog>' +
      '</div>';

    if (keepDialog) {
      const replacement = document.getElementById("sbDialog");
      const staleConfirm = keepDialog.dataset.sbConfirm === "1" && !state.picks.length;
      if (replacement && !staleConfirm) {
        replacement.replaceWith(keepDialog);
        keepDialog.removeAttribute("open");
        keepDialog.showModal();
        updateConfirmDialog();
        if (focused) { try { focused.focus({ preventScroll: true }); } catch (_) {} }
      }
    }

    document.body.classList.toggle("sb-sheet-open", state.sheetOpen);
    updateBarVisibility();
  }

  function updateBarVisibility() {
    const page = document.getElementById("ds-page-faab");
    const bookPanel = page && page.querySelector('.ds-subpanel[data-sub="faab-book"]');
    const visible = !!(page && page.classList.contains("active") && bookPanel && bookPanel.style.display !== "none");
    document.body.classList.toggle("sb-hide-bar", !visible);
  }

  // ---------- PICK SELECTION ----------
  function togglePick(key) {
    if (String(key).split(":")[0] !== "spread" && !isNewMarketsWriteEnabled()) return;
    const board = currentBoardData();
    if (!board || board.isFinal) return;
    if (typeof isWeekLocked === "function" && isWeekLocked(board.week)) return;

    const existingIdx = state.picks.findIndex(function (p) { return p.key === key; });
    if (existingIdx >= 0) {
      state.picks.splice(existingIdx, 1);
      render();
      return;
    }

    const parts = key.split(":");
    const kind = parts[0];
    const wk = Number(parts[1]);
    const lockMs = typeof getWeekLockTime === "function" ? getWeekLockTime(wk).getTime() : Date.now() + 3600000;

    if (kind === "spread" || kind === "ml") {
      const pickId = Number(parts[2]);
      const oppId = Number(parts[3]);
      const pair = board.pairs.find(function (p) {
        return (p.a === pickId && p.b === oppId) || (p.b === pickId && p.a === oppId);
      });
      if (!pair) return;
      const m = buildMarketsForPair(wk, pair);
      const isA = pair.a === pickId;
      const pickTeam = getTeamByRoster(pickId);
      const oppTeam = getTeamByRoster(oppId);
      // Replace opposite side of same market+matchup if already in slip
      const groupPrefix = kind + ":" + wk + ":";
      state.picks = state.picks.filter(function (p) {
        if (!p.key.startsWith(groupPrefix)) return true;
        return !((p.pickRosterId === pickId && p.oppRosterId === oppId) || (p.pickRosterId === oppId && p.oppRosterId === pickId));
      });
      if (kind === "spread") {
        const sp = isA ? m.spread.a : m.spread.b;
        state.picks.push({
          key: key, marketType: "spread", week: wk, lockTimeMs: lockMs,
          pickRosterId: pickId, oppRosterId: oppId,
          pickTeamName: pickTeam ? pickTeam.team : "Team " + pickId,
          oppTeamName: oppTeam ? oppTeam.team : "Team " + oppId,
          spread: sp,
          title: (pickTeam ? pickTeam.team : "Team") + " " + ENG.formatSpread(sp),
          detail: "vs. " + (oppTeam ? oppTeam.team : "Opponent"),
          stake: 10
        });
      } else {
        const odds = isA ? m.ml.a : m.ml.b;
        state.picks.push({
          key: key, marketType: "ml", week: wk, lockTimeMs: lockMs,
          pickRosterId: pickId, oppRosterId: oppId,
          pickTeamName: pickTeam ? pickTeam.team : "Team " + pickId,
          oppTeamName: oppTeam ? oppTeam.team : "Team " + oppId,
          side: isA ? "a" : "b",
          americanOdds: odds,
          title: (pickTeam ? pickTeam.team : "Team") + " ML (" + ENG.formatAmericanOdds(odds) + ")",
          detail: "vs. " + (oppTeam ? oppTeam.team : "Opponent"),
          stake: 10
        });
      }
    } else if (kind === "ou") {
      const rA = Number(parts[2]);
      const rB = Number(parts[3]);
      const side = parts[4];
      const pair = board.pairs.find(function (p) { return p.a === rA && p.b === rB; });
      if (!pair) return;
      const m = buildMarketsForPair(wk, pair);
      const tA = getTeamByRoster(rA);
      const tB = getTeamByRoster(rB);
      state.picks = state.picks.filter(function (p) {
        return !(p.marketType === "ou" && p.rosterA === rA && p.rosterB === rB);
      });
      state.picks.push({
        key: key, marketType: "ou", week: wk, lockTimeMs: lockMs,
        rosterA: rA, rosterB: rB,
        teamAName: tA ? tA.team : "Team " + rA,
        teamBName: tB ? tB.team : "Team " + rB,
        totalLine: m.ou.total,
        side: side,
        title: (side === "over" ? "Over " : "Under ") + m.ou.total.toFixed(1),
        detail: (tA ? tA.team : "A") + " vs. " + (tB ? tB.team : "B"),
        stake: 10
      });
    } else if (kind === "prop") {
      const propId = parts[2];
      const side = parts[3];
      const prop = getPropsForBoard(board).find(function (pr) { return pr.propId === propId; });
      if (!prop) return;
      const choice = prop.choices.find(function (c) { return c.side === side; });
      if (!choice) return;
      state.picks = state.picks.filter(function (p) {
        return !(p.marketType === "prop" && p.propId === propId);
      });
      state.picks.push({
        key: key, marketType: "prop", week: wk, lockTimeMs: lockMs,
        propId: prop.propId, propKind: prop.propKind, propQuestion: prop.question,
        threshold: prop.threshold, rosterA: prop.rosterA, rosterB: prop.rosterB,
        side: side,
        title: choice.label,
        detail: prop.question,
        stake: 10
      });
    }
    if (isServerMode() && kind === "prop") {
      const added = state.picks.find(function (p) { return p.key === key; });
      const q = added && localPickQuote(added);
      if (q) added.propOdds = q.odds;
    }
    render();
  }

  // ---------- DIALOGS ----------
  function showDialog(title, bodyHtml, actionsHtml) {
    const dlg = document.getElementById("sbDialog");
    if (!dlg) return;
    delete dlg.dataset.sbConfirm;
    delete dlg.dataset.sbQuotes;
    dlg.innerHTML = '<div class="sb-panelhead"><h3>' + title + '</h3>' +
      '<button type="button" class="sb-iconbtn" data-sb-action="closedialog" aria-label="Close">' + icon("M6 6l12 12M18 6L6 18") + '</button></div>' +
      bodyHtml +
      (actionsHtml || '<div class="sb-dialogactions"><button type="button" class="sb-secondary" data-sb-action="closedialog">Close</button></div>');
    if (!dlg.open) dlg.showModal();
  }

  function openConfirmDialog() {
    if (isServerMode() && syncServerPicks()) render();
    const s = slipStats();
    if (!s.canSubmit) return;

    // Production spread bets share the live validation and confirmation dialog.
    if (!isNewMarketsWriteEnabled()) {
      const board = currentBoardData();
      const available = getAvailableFaab(s.ownerId);
      if (!(s.totalStake > 0)) { showBettingToast("Enter a bet amount first."); return; }
      if (s.totalStake > available) { showBettingToast("That's more than your available FAAB (" + available + ")."); return; }
      if (isWeekLocked(board.week)) { showBettingToast("Betting for this matchup has closed."); render(); return; }
      if (FAAB_FIREBASE_ENABLED && !FAAB_MEMBERS[s.ownerId]) {
        showBettingToast("This team hasn't been set up for betting yet — ask your commissioner.");
        return;
      }
      if (state.picks.length === 1 && typeof showBettingConfirm === "function") {
        const pick = state.picks[0];
        showBettingConfirm({
          ownerId: s.ownerId, week: pick.week,
          pickRosterId: pick.pickRosterId, pickTeamName: pick.pickTeamName,
          oppRosterId: pick.oppRosterId, oppTeamName: pick.oppTeamName,
          spread: pick.spread, amount: Number(pick.stake),
          onPlaced: function () {
            state.picks = state.picks.filter(function (p) { return p !== pick; });
            state.sheetOpen = false;
            render();
          }
        });
        return;
      }
    }

    const activeTeam = getTeamByOwner(s.ownerId);
    // Server mode always asks for the passcode, because placeBets only accepts the plaintext.
    const needsPasscode = isServerMode()
      ? !!(typeof FAAB_FIREBASE_ENABLED !== "undefined" && FAAB_FIREBASE_ENABLED)
      : !!(typeof FAAB_FIREBASE_ENABLED !== "undefined" && FAAB_FIREBASE_ENABLED &&
        typeof faabCachedPasscodeHash === "function" && !faabCachedPasscodeHash(s.ownerId));

    const summary = confirmSummaryHtml();

    const passcodeField = needsPasscode
      ? '<label for="sbPasscodeInput" style="display:block;font-size:12px;color:var(--sb-slate);margin-top:8px">Team passcode' + (isServerMode() ? '' : ' (remembered on this device)') + '</label>' +
        '<input type="password" id="sbPasscodeInput" class="sb-dialogfield" autocomplete="current-password" placeholder="Enter your team passcode">'
      : '';

    showDialog(
      !isNewMarketsWriteEnabled() ? "Confirm wager" : "Confirm " + (state.picks.length === 1 ? "bet" : state.picks.length + " bets"),
      '<p>Betting for <strong>' + esc(activeTeam ? activeTeam.team : "") + '</strong>. Losing bets permanently deduct FAAB from your waiver budget.</p>' +
        summary + passcodeField + '<div id="sbDialogErr" class="sb-err"></div>',
      '<div class="sb-dialogactions">' +
        '<button type="button" class="sb-secondary" data-sb-action="closedialog">Cancel</button>' +
        '<button type="button" class="sb-primary" data-sb-action="submitbet">Place ' + fmtNum(s.totalStake) + ' FAAB</button>' +
      '</div>'
    );
    if (isServerMode()) {
      const d = document.getElementById("sbDialog");
      if (d) {
        d.dataset.sbConfirm = "1";
        d.dataset.sbQuotes = JSON.stringify(state.picks.map(function (p) { return [p.key, quoteKey(displayedQuote(p))]; }));
        if (slipLineMoved) {
          const errEl = document.getElementById("sbDialogErr");
          if (errEl) errEl.textContent = LINE_MOVED_MSG;
        }
      }
    }
  }

  function openCommissionerEditor() {
    const board = currentBoardData();
    if (!board || board.isFinal) return;
    const locked = typeof isWeekLocked === "function" && isWeekLocked(board.week);
    const rows = board.pairs.map(function (p, i) {
      const a = getTeamByRoster(p.a), b = getTeamByRoster(p.b);
      const spA = typeof spreadForSide === "function" ? spreadForSide(board.week, p, p.a) : -0.5;
      return '<label for="sbEditLine-' + i + '" style="display:block;font-size:12px;color:var(--sb-slate);margin-top:8px">' +
        esc(a ? a.team : "A") + ' vs. ' + esc(b ? b.team : "B") + ' (spread for ' + esc(a ? a.team : "A") + ')</label>' +
        '<input type="number" step="0.5" id="sbEditLine-' + i + '" class="sb-dialogfield" value="' + spA.toFixed(1) + '"' + (locked ? " disabled" : "") + '>';
    }).join("");

    showDialog(
      "Commissioner line editor (Week " + board.week + ")",
      '<p>Override auto-generated spread lines before kickoff. Uses the existing shared <code>faab_line_overrides</code> collection.</p>' + rows,
      '<div class="sb-dialogactions">' +
        '<button type="button" class="sb-secondary" data-sb-action="closedialog">Cancel</button>' +
        (locked ? "" : '<button type="button" class="sb-primary" data-sb-action="savelines">Save overrides</button>') +
      '</div>'
    );
  }

  // ---------- EVENTS ----------
  document.addEventListener("click", function (e) {
    const btn = e.target.closest("[data-sb-pick],[data-sb-tab],[data-sb-view],[data-sb-propfilter],[data-sb-remove],[data-sb-step],[data-sb-quick],[data-sb-mytab],[data-sb-ledgertab],[data-sb-action]");
    if (!btn || btn.disabled) return;

    if (btn.dataset.sbPick) { togglePick(btn.dataset.sbPick); return; }
    if (btn.dataset.sbTab) {
      state.tab = btn.dataset.sbTab;
      const hash = state.tab === "props" ? "#props" : "#faab";
      try {
        history.pushState({ ds: true, page: "faab", sub: state.tab === "props" ? "faab-props" : "faab-book" }, "", hash);
      } catch (_) {}
      render();
      return;
    }
    if (btn.dataset.sbView) { state.viewMode = btn.dataset.sbView; render(); return; }
    if (btn.dataset.sbPropfilter) { state.propFilter = btn.dataset.sbPropfilter; render(); return; }
    if (btn.dataset.sbRemove !== undefined) { state.picks.splice(Number(btn.dataset.sbRemove), 1); render(); return; }
    if (btn.dataset.sbStep) {
      const idx = Number(btn.dataset.sbIdx);
      const p = state.picks[idx];
      if (p) { p.stake = Math.max(1, (Number(p.stake) || 0) + Number(btn.dataset.sbStep)); render(); }
      return;
    }
    if (btn.dataset.sbQuick) {
      if (state.picks[0]) { state.picks[0].stake = Number(btn.dataset.sbQuick); render(); }
      return;
    }
    if (btn.dataset.sbMytab) { state.myTab = btn.dataset.sbMytab; state.showAllMine = false; render(); return; }
    if (btn.dataset.sbLedgertab) { state.ledgerTab = btn.dataset.sbLedgertab; render(); return; }

    switch (btn.dataset.sbAction) {
      case "info":
        showDialog("In-league FAAB only",
          "<p>No real money is involved. Bets, balances, and lines are shared live with everyone in the league.</p>" +
          "<p>First time betting on a device asks for your team passcode from the commissioner. Spreads, O/U, and Props pay 1:1; Moneylines pay fair American odds. Open picks stay sealed until final.</p>");
        break;
      case "opensheet": state.sheetOpen = true; render(); break;
      case "closesheet": state.sheetOpen = false; render(); break;
      case "confirm": openConfirmDialog(); break;
      case "closedialog": { const d = document.getElementById("sbDialog"); if (d && d.open) d.close(); break; }
      case "submitbet": {
        if (isServerMode() && state.submitting) break;
        const pcInput = document.getElementById("sbPasscodeInput");
        const rawPc = pcInput ? pcInput.value.trim() : "";
        btn.disabled = true;
        submitSlipAtomic(rawPc).then(function () {
          const d = document.getElementById("sbDialog"); if (d && d.open) d.close();
        }).catch(function (err) {
          btn.disabled = isServerMode() && !!err && (err.code === "betting_locked" || err.reason === "betting_locked");
          if (isServerMode()) {
            const currentBtn = document.querySelector('#sbDialog [data-sb-action="submitbet"]');
            if (currentBtn) currentBtn.disabled = btn.disabled;
          }
          const errEl = document.getElementById("sbDialogErr");
          if (errEl) errEl.textContent = slipErrorMessage(err);
          if (!isNewMarketsWriteEnabled()) {
            const d = document.getElementById("sbDialog");
            if (d && d.open) d.close();
          }
        });
        break;
      }
      case "commissioner": openCommissionerEditor(); break;
      case "savelines": {
        const board = currentBoardData();
        if (!board) break;
        const fb = window.__FAAB_FB;
        const jobs = board.pairs.map(function (p, i) {
          const inp = document.getElementById("sbEditLine-" + i);
          if (!inp) return Promise.resolve();
          let v = Math.round(parseFloat(inp.value) * 2) / 2;
          if (!isFinite(v)) return Promise.resolve();
          if (Math.abs(v % 1) < 0.001) v += (v >= 0 ? 0.5 : -0.5);
          const lo = Math.min(p.a, p.b);
          const key = board.week + ":" + lo + ":" + Math.max(p.a, p.b);
          const signedForLo = p.a === lo ? v : -v;
          if (typeof FAAB_FIREBASE_ENABLED !== "undefined" && FAAB_FIREBASE_ENABLED && fb) {
            return fb.setDoc(fb.doc(fb.db, "faab_line_overrides", key), { value: signedForLo, updatedAt: new Date().toISOString() });
          }
          if (typeof FAAB_LINE_OVERRIDES !== "undefined") FAAB_LINE_OVERRIDES[key] = signedForLo;
          return Promise.resolve();
        });
        Promise.all(jobs).then(function () {
          const d = document.getElementById("sbDialog"); if (d && d.open) d.close();
          if (typeof showBettingToast === "function") showBettingToast("Spread lines updated.");
          render();
        });
        break;
      }
      case "moremine": state.showAllMine = !state.showAllMine; render(); break;
      case "moreleague": state.showAllLeague = !state.showAllLeague; render(); break;
      case "allteams": state.showAllTeams = !state.showAllTeams; render(); break;
      case "balances":
        state.ledgerTab = "balances";
        render();
        document.getElementById("sbLeadersPanel")?.scrollIntoView({ behavior: "smooth", block: "start" });
        break;
    }
  });

  document.addEventListener("input", function (e) {
    if (e.target && e.target.dataset && e.target.dataset.sbStake !== undefined) {
      const idx = Number(e.target.dataset.sbStake);
      if (state.picks[idx]) {
        state.picks[idx].stake = e.target.value === "" ? "" : Number(e.target.value);
        // Update totals without blowing away input focus
        const slip = document.getElementById("sbSlip");
        if (slip) {
          const focusedId = e.target.id;
          const pos = e.target.selectionStart;
          slip.innerHTML = renderSlipHtml();
          const next = document.getElementById(focusedId);
          if (next) { next.focus(); try { next.setSelectionRange(pos, pos); } catch (_) {} }
        }
      }
    }
  });

  document.addEventListener("change", function (e) {
    if (e.target && e.target.dataset && e.target.dataset.sbIdentity) {
      setActiveOwnerId(e.target.value);
    }
    if (e.target && e.target.dataset && e.target.dataset.sbPeriod) {
      state.period = e.target.value;
      state.showAllLeague = false;
      render();
    }
  });

  // Sync with redesign.js navigation & subtabs (#props -> League Props tab, #faab/#betting -> Game Lines tab)
  window.addEventListener("ds-page-changed", function (e) {
    const det = e.detail || {};
    if (det.page === "faab") {
      if (det.sub === "faab-props") state.tab = "props";
      else if (det.sub === "faab-book") state.tab = "lines";
      render();
    }
    updateBarVisibility();
  });

  window.addEventListener("ds-betting-updated", function () {
    ensureMarketSubscription();
    render();
  });

  window.addEventListener("faab-firebase-ready", function () {
    ensureMarketSubscription();
    setTimeout(render, 300);
  });

  // Export for testing / inspection
  window.NutSportsbook = {
    render: render,
    state: state,
    isServerMode: isServerMode,
    isNewMarketsWriteEnabled: isNewMarketsWriteEnabled,
    getCombinedAvailableFaab: getCombinedAvailableFaab,
    getMarketWagers: function () { return MARKET_WAGERS.slice(); },
    setTab: function (t) { state.tab = t; render(); },
    setViewMode: function (m) { state.viewMode = m; render(); },
    togglePick: togglePick
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", render);
  } else {
    setTimeout(render, 100);
  }
})();
