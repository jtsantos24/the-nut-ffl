/* ==========================================================================
   THE NUT FFL — SPORTSBOOK ENGINE (Odds Math, Markets, Props & Settlement)
   Pure logic module: works in browser (window.NutSportsbookEngine) and Node.
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.NutSportsbookEngine = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // League-calibrated config constants.
  // SIGMA = 42.0 is calibrated from 388 real NUT FFL matchups (2023-2026),
  // where the raw scoring margin standard deviation was 43.86 pts.
  const CONFIG = Object.freeze({
    SIGMA: 42.0,
    VIG: 0.0, // Fair American odds (no vig)
    MIN_WIN_PROB: 0.04,
    MAX_WIN_PROB: 0.96,
    MIN_STAKE: 1,
    MAX_STAKE: 4000,
    SPREAD_MAX_MARGIN: 29.5,
    PROP_THRESHOLDS: Object.freeze({
      highScore: 230,
      lowScore: 135,
      leagueAvg: 185,
      blowoutMargin: 50
    })
  });

  // Standard normal CDF via Abramowitz & Stegun 7.1.26 (max error ~1.5e-7).
  function normalCdf(z) {
    const x = Number(z);
    if (!isFinite(x)) return 0.5;
    const sign = x < 0 ? -1 : 1;
    const ax = Math.abs(x) / Math.SQRT2;
    const t = 1 / (1 + 0.3275911 * ax);
    const poly =
      (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
    const erf = 1 - poly * Math.exp(-ax * ax);
    return 0.5 * (1 + sign * erf);
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  // Given a team's spread (negative = favorite, positive = underdog),
  // returns win probability under N(expectedMargin, sigma^2).
  function winProbFromSpread(spreadForSide, sigma) {
    const s = typeof sigma === "number" && sigma > 0 ? sigma : CONFIG.SIGMA;
    const expectedMargin = -Number(spreadForSide || 0);
    const p = normalCdf(expectedMargin / s);
    return clamp(p, CONFIG.MIN_WIN_PROB, CONFIG.MAX_WIN_PROB);
  }

  // Converts win probability (0..1) to American odds.
  // With vig = 0 (default), odds are fair: favorite = -round(100*p/(1-p)), dog = +round(100*(1-p)/p).
  // With vig > 0, implied probability is scaled by (1 + vig/2) before conversion.
  function probToAmericanOdds(prob, vig) {
    const v = typeof vig === "number" && vig >= 0 ? vig : CONFIG.VIG;
    const pRaw = clamp(Number(prob), CONFIG.MIN_WIN_PROB, CONFIG.MAX_WIN_PROB);
    const p = clamp(pRaw * (1 + v / 2), 0.01, 0.99);
    if (Math.abs(p - 0.5) < 1e-9) return 100;
    if (p > 0.5) {
      const odds = -Math.round((p / (1 - p)) * 100);
      return Math.min(-100, odds);
    }
    const odds = Math.round(((1 - p) / p) * 100);
    return Math.max(100, odds);
  }

  function formatAmericanOdds(odds) {
    const n = Math.round(Number(odds || 100));
    return n > 0 ? "+" + n : String(n);
  }

  function formatSpread(v) {
    const n = Number(v || 0);
    return (n > 0 ? "+" : "") + n.toFixed(1);
  }

  // Computes potential return (including original stake) in integer FAAB.
  // Spread, O/U, and Props pay 1:1 (stake * 2).
  // Moneyline uses American odds: +odds -> stake + round(stake * odds / 100);
  // -odds -> stake + max(1, round(stake * 100 / |odds|)).
  function calculatePotentialPayout(stake, marketType, americanOdds) {
    const amt = Math.round(Number(stake || 0));
    if (!(amt > 0)) return 0;
    if (marketType === "ml") {
      const odds = Number(americanOdds);
      if (!isFinite(odds) || odds === 0) return amt * 2;
      if (odds > 0) {
        return amt + Math.max(1, Math.round(amt * (odds / 100)));
      }
      return amt + Math.max(1, Math.round(amt * (100 / Math.abs(odds))));
    }
    return amt * 2;
  }

  // Projected game total = sum of both teams' projected PPG (same teamAvgPPG used by spreads),
  // rounded to the nearest 0.5. Whole-number totals push on exact hit and refund the stake.
  function computeGameTotal(ppgA, ppgB) {
    const a = Number(ppgA);
    const b = Number(ppgB);
    const sum = (isFinite(a) ? a : 165) + (isFinite(b) ? b : 165);
    return Math.round(sum * 2) / 2;
  }

  function buildMatchupMarkets(opts) {
    const week = Number(opts.week);
    const pair = opts.pair;
    const spreadA = Number(opts.spreadA);
    const spreadB = Number(opts.spreadB);
    const ppgA = Number(opts.ppgA);
    const ppgB = Number(opts.ppgB);
    const sigma = typeof opts.sigma === "number" ? opts.sigma : CONFIG.SIGMA;
    const vig = typeof opts.vig === "number" ? opts.vig : CONFIG.VIG;
    const lockTimeMs = Number(opts.lockTimeMs || 0);

    const probA = winProbFromSpread(spreadA, sigma);
    const probB = clamp(1 - probA, CONFIG.MIN_WIN_PROB, CONFIG.MAX_WIN_PROB);
    const mlA = probToAmericanOdds(probA, vig);
    const mlB = probToAmericanOdds(probB, vig);
    const totalLine = computeGameTotal(ppgA, ppgB);

    return {
      week: week,
      rosterA: pair.a,
      rosterB: pair.b,
      lockTimeMs: lockTimeMs,
      spread: { a: spreadA, b: spreadB },
      ml: { a: mlA, b: mlB, probA: probA, probB: probB },
      ou: { total: totalLine, overOdds: 100, underOdds: 100 }
    };
  }

  // Builds the weekly League Props board from scheduled matchups + optional final scores.
  // League scoring props always evaluate over teams participating in that week's matchups.
  function buildWeeklyProps(week, pairs, teamsByRosterId, scoresByRosterId, lockTimeMs) {
    const wk = Number(week);
    const activeIds = [];
    (pairs || []).forEach(function (p) {
      if (activeIds.indexOf(p.a) === -1) activeIds.push(p.a);
      if (activeIds.indexOf(p.b) === -1) activeIds.push(p.b);
    });

    const scores = activeIds
      .map(function (id) {
        const val = scoresByRosterId ? scoresByRosterId[id] : null;
        return { rosterId: id, pts: typeof val === "number" ? val : null };
      })
      .filter(function (x) { return typeof x.pts === "number" && x.pts > 0; })
      .sort(function (a, b) { return b.pts - a.pts; });

    const hasFinals = scores.length === activeIds.length && scores.length >= 2;
    const high = scores[0] || null;
    const low = scores[scores.length - 1] || null;
    const avg = scores.length
      ? scores.reduce(function (sum, x) { return sum + x.pts; }, 0) / scores.length
      : null;

    const margins = (pairs || [])
      .filter(function (p) { return typeof p.aPoints === "number" && typeof p.bPoints === "number" && (p.aPoints > 0 || p.bPoints > 0); })
      .map(function (p) { return Math.abs(p.aPoints - p.bPoints); });
    const widest = margins.length ? Math.max.apply(null, margins) : null;

    const nameOf = function (id) {
      const t = teamsByRosterId && teamsByRosterId[id];
      return (t && (t.team || t.name)) || ("Team " + id);
    };

    const th = CONFIG.PROP_THRESHOLDS;
    const props = [
      {
        propId: "w" + wk + "_hi",
        propKind: "hi",
        group: "league",
        question: "Will the Week " + wk + " high scorer top " + th.highScore + " points?",
        detail: "Highest score among teams playing in Week " + wk,
        threshold: th.highScore,
        lockTimeMs: lockTimeMs,
        choices: [
          { side: "over", label: "Over " + th.highScore },
          { side: "under", label: "Under " + th.highScore }
        ],
        winningSide: hasFinals ? (high.pts > th.highScore ? "over" : (high.pts < th.highScore ? "under" : "push")) : null,
        resultText: hasFinals ? (nameOf(high.rosterId) + " scored " + high.pts.toFixed(2) + " pts") : ""
      },
      {
        propId: "w" + wk + "_lo",
        propKind: "lo",
        group: "league",
        question: "Will every playing team score at least " + th.lowScore + " points?",
        detail: "Lowest score among teams playing in Week " + wk,
        threshold: th.lowScore,
        lockTimeMs: lockTimeMs,
        choices: [
          { side: "yes", label: "Yes, " + th.lowScore + "+" },
          { side: "no", label: "No, under " + th.lowScore }
        ],
        winningSide: hasFinals ? (low.pts >= th.lowScore ? "yes" : "no") : null,
        resultText: hasFinals ? (nameOf(low.rosterId) + " scored " + low.pts.toFixed(2) + " pts") : ""
      },
      {
        propId: "w" + wk + "_avg",
        propKind: "avg",
        group: "league",
        question: "Will the Week " + wk + " average score go over " + th.leagueAvg + "?",
        detail: "Average score across teams playing in Week " + wk,
        threshold: th.leagueAvg,
        lockTimeMs: lockTimeMs,
        choices: [
          { side: "over", label: "Over " + th.leagueAvg },
          { side: "under", label: "Under " + th.leagueAvg }
        ],
        winningSide: hasFinals ? (avg > th.leagueAvg ? "over" : (avg < th.leagueAvg ? "under" : "push")) : null,
        resultText: hasFinals ? ("Average: " + avg.toFixed(2) + " pts") : ""
      },
      {
        propId: "w" + wk + "_blow",
        propKind: "blow",
        group: "league",
        question: "Will any Week " + wk + " game be decided by " + th.blowoutMargin + "+ points?",
        detail: "Largest margin in Week " + wk + " matchups",
        threshold: th.blowoutMargin,
        lockTimeMs: lockTimeMs,
        choices: [
          { side: "yes", label: "Yes, " + th.blowoutMargin + "+" },
          { side: "no", label: "No, under " + th.blowoutMargin }
        ],
        winningSide: hasFinals && widest !== null ? (widest >= th.blowoutMargin ? "yes" : "no") : null,
        resultText: hasFinals && widest !== null ? ("Widest margin: " + widest.toFixed(2) + " pts") : ""
      }
    ];

    (pairs || []).forEach(function (p) {
      const aName = nameOf(p.a);
      const bName = nameOf(p.b);
      const played = typeof p.aPoints === "number" && typeof p.bPoints === "number" && (p.aPoints > 0 || p.bPoints > 0);
      const winSide = played ? (p.aPoints > p.bPoints ? "a" : (p.bPoints > p.aPoints ? "b" : "push")) : null;
      props.push({
        propId: "w" + wk + "_m_" + Math.min(p.a, p.b) + "_" + Math.max(p.a, p.b),
        propKind: "winner",
        group: "winners",
        rosterA: p.a,
        rosterB: p.b,
        question: aName + " vs. " + bName,
        detail: "Straight-up winner · no spread · 1:1",
        threshold: 0,
        lockTimeMs: lockTimeMs,
        choices: [
          { side: "a", label: aName, rosterId: p.a },
          { side: "b", label: bName, rosterId: p.b }
        ],
        winningSide: winSide,
        resultText: played
          ? ((winSide === "push" ? "Tie" : nameOf(winSide === "a" ? p.a : p.b) + " won") +
             " · " + p.aPoints.toFixed(2) + "–" + p.bPoints.toFixed(2))
          : ""
      });
    });

    return props;
  }

  // Pure settlement evaluator for new market wagers (ml, ou, prop).
  // Returns null if final scores for the week are not available yet.
  // Never evaluates spread wagers (handled by legacy settlePendingWagersForWeek).
  function evaluateMarketWager(wager, pairs) {
    if (!wager || wager.status !== "pending") return null;
    if (!Array.isArray(pairs) || pairs.length === 0) return null;

    const findPair = function (rA, rB) {
      return pairs.find(function (p) {
        return (p.a === rA && p.b === rB) || (p.b === rA && p.a === rB);
      }) || null;
    };

    const type = wager.marketType;

    if (type === "ml") {
      const pair = findPair(wager.pickRosterId, wager.oppRosterId);
      if (!pair) return null;
      const myScore = pair.a === wager.pickRosterId ? pair.aPoints : pair.bPoints;
      const oppScore = pair.a === wager.pickRosterId ? pair.bPoints : pair.aPoints;
      if (typeof myScore !== "number" || typeof oppScore !== "number" || (myScore === 0 && oppScore === 0)) return null;
      const status = myScore > oppScore ? "won" : (myScore < oppScore ? "lost" : "push");
      return {
        status: status,
        finalPickScore: myScore,
        finalOppScore: oppScore,
        finalMetric: Number((myScore - oppScore).toFixed(2)),
        resultSummary: myScore.toFixed(2) + "–" + oppScore.toFixed(2)
      };
    }

    if (type === "ou") {
      const pair = findPair(wager.rosterA, wager.rosterB);
      if (!pair) return null;
      if (typeof pair.aPoints !== "number" || typeof pair.bPoints !== "number" || (pair.aPoints === 0 && pair.bPoints === 0)) return null;
      const combined = Number((pair.aPoints + pair.bPoints).toFixed(2));
      const line = Number(wager.totalLine);
      let status = "push";
      if (combined > line) status = wager.side === "over" ? "won" : "lost";
      else if (combined < line) status = wager.side === "under" ? "won" : "lost";
      return {
        status: status,
        finalPickScore: pair.aPoints,
        finalOppScore: pair.bPoints,
        finalMetric: combined,
        resultSummary: "Total " + combined.toFixed(2) + " vs " + line.toFixed(1)
      };
    }

    if (type === "prop") {
      const kind = wager.propKind;
      if (kind === "winner") {
        const pair = findPair(wager.rosterA, wager.rosterB);
        if (!pair) return null;
        const aScore = pair.a === wager.rosterA ? pair.aPoints : pair.bPoints;
        const bScore = pair.a === wager.rosterA ? pair.bPoints : pair.aPoints;
        if (typeof aScore !== "number" || typeof bScore !== "number" || (aScore === 0 && bScore === 0)) return null;
        let status = "push";
        if (aScore > bScore) status = wager.side === "a" ? "won" : "lost";
        else if (bScore > aScore) status = wager.side === "b" ? "won" : "lost";
        return {
          status: status,
          finalPickScore: wager.side === "a" ? aScore : bScore,
          finalOppScore: wager.side === "a" ? bScore : aScore,
          finalMetric: Number((aScore - bScore).toFixed(2)),
          resultSummary: aScore.toFixed(2) + "–" + bScore.toFixed(2)
        };
      }

      // League-wide scoring props require all scheduled pairs to have final scores.
      const playedPairs = pairs.filter(function (p) {
        return typeof p.aPoints === "number" && typeof p.bPoints === "number" && (p.aPoints > 0 || p.bPoints > 0);
      });
      if (playedPairs.length !== pairs.length || playedPairs.length === 0) return null;

      const allScores = [];
      const margins = [];
      playedPairs.forEach(function (p) {
        allScores.push(p.aPoints, p.bPoints);
        margins.push(Math.abs(p.aPoints - p.bPoints));
      });

      const threshold = typeof wager.threshold === "number" ? wager.threshold : CONFIG.PROP_THRESHOLDS[
        kind === "hi" ? "highScore" : kind === "lo" ? "lowScore" : kind === "avg" ? "leagueAvg" : "blowoutMargin"
      ];

      if (kind === "hi") {
        const hi = Math.max.apply(null, allScores);
        let status = "push";
        if (hi > threshold) status = wager.side === "over" ? "won" : "lost";
        else if (hi < threshold) status = wager.side === "under" ? "won" : "lost";
        return { status: status, finalPickScore: hi, finalOppScore: threshold, finalMetric: hi, resultSummary: "High " + hi.toFixed(2) + " vs " + threshold };
      }
      if (kind === "lo") {
        const lo = Math.min.apply(null, allScores);
        const passed = lo >= threshold;
        const status = (passed && wager.side === "yes") || (!passed && wager.side === "no") ? "won" : "lost";
        return { status: status, finalPickScore: lo, finalOppScore: threshold, finalMetric: lo, resultSummary: "Low " + lo.toFixed(2) + " vs " + threshold };
      }
      if (kind === "avg") {
        const avg = Number((allScores.reduce(function (s, v) { return s + v; }, 0) / allScores.length).toFixed(2));
        let status = "push";
        if (avg > threshold) status = wager.side === "over" ? "won" : "lost";
        else if (avg < threshold) status = wager.side === "under" ? "won" : "lost";
        return { status: status, finalPickScore: avg, finalOppScore: threshold, finalMetric: avg, resultSummary: "Avg " + avg.toFixed(2) + " vs " + threshold };
      }
      if (kind === "blow") {
        const maxMargin = Number(Math.max.apply(null, margins).toFixed(2));
        const hit = maxMargin >= threshold;
        const status = (hit && wager.side === "yes") || (!hit && wager.side === "no") ? "won" : "lost";
        return { status: status, finalPickScore: maxMargin, finalOppScore: threshold, finalMetric: maxMargin, resultSummary: "Max margin " + maxMargin.toFixed(2) + " vs " + threshold };
      }
    }

    return null;
  }

  // Computes signed net FAAB effect across any list of wagers (faab_wagers + faab_market_wagers).
  // Pending and lost wagers deduct stake; won wagers add net profit (potentialPayout - amount); push = 0.
  function computeNetEffect(wagers, ownerId) {
    let net = 0;
    (wagers || []).forEach(function (w) {
      if (ownerId && w.ownerId !== ownerId) return;
      const amt = Number(w.amount || 0);
      const payout = Number(w.potentialPayout || amt * 2);
      if (w.status === "pending" || w.status === "lost") net -= amt;
      else if (w.status === "won") net += (payout - amt);
    });
    return net;
  }

  return {
    CONFIG: CONFIG,
    normalCdf: normalCdf,
    winProbFromSpread: winProbFromSpread,
    probToAmericanOdds: probToAmericanOdds,
    formatAmericanOdds: formatAmericanOdds,
    formatSpread: formatSpread,
    calculatePotentialPayout: calculatePotentialPayout,
    computeGameTotal: computeGameTotal,
    buildMatchupMarkets: buildMatchupMarkets,
    buildWeeklyProps: buildWeeklyProps,
    evaluateMarketWager: evaluateMarketWager,
    computeNetEffect: computeNetEffect
  };
});
