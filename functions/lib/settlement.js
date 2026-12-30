"use strict";

const ENG = require("../sportsbook-engine.js");
const sleeper = require("./sleeper.js");
const { getWeekLockTimeMs } = require("./lines.js");

const SETTLED_STATUSES = ["won", "lost", "push"];

function evaluateSpreadWager(wager, pairs) {
  const pair = pairs.find(
    (p) =>
      (p.a === wager.pickRosterId && p.b === wager.oppRosterId) ||
      (p.b === wager.pickRosterId && p.a === wager.oppRosterId)
  );
  if (!pair) return null;
  const myScore = pair.a === wager.pickRosterId ? pair.aPoints : pair.bPoints;
  const oppScore = pair.a === wager.pickRosterId ? pair.bPoints : pair.aPoints;
  if (typeof myScore !== "number" || typeof oppScore !== "number") return null;
  const margin = myScore + Number(wager.spread) - oppScore;
  const status = margin > 0 ? "won" : margin < 0 ? "lost" : "push";
  return { status, finalPickScore: myScore, finalOppScore: oppScore };
}

// Effect of a wager on its account, relative to the moment it was placed
// (stake already deducted from available and added to openStake at placement).
// Returns null for statuses that have no settlement effect (pending / unknown).
function settlementEffect(status, amt, payout) {
  if (status === "won") return { available: payout, settledNet: payout - amt, open: -amt };
  if (status === "push") return { available: amt, settledNet: 0, open: -amt };
  if (status === "lost") return { available: 0, settledNet: -amt, open: -amt };
  return null;
}

// Settles a pending wager, or (when allowResettle) re-settles an already settled wager after a
// stat correction by applying only the balance delta between the old and new outcomes.
// Idempotent: if the stored outcome already equals the computed outcome, nothing changes.
async function settleSingleWagerTx(db, collectionName, wagerId, patch, allowResettle) {
  return db.runTransaction(async (tx) => {
    const wagerRef = db.collection(collectionName).doc(wagerId);
    const wSnap = await tx.get(wagerRef);
    if (!wSnap.exists) return { settled: false, reason: "missing" };
    const w = wSnap.data() || {};
    const prevStatus = String(w.status || "");
    const isPending = prevStatus === "pending";
    const isSettled = SETTLED_STATUSES.indexOf(prevStatus) !== -1;
    if (!isPending && !(allowResettle && isSettled)) {
      return { settled: false, reason: "already-settled" };
    }

    const ownerId = String(w.ownerId || "");
    const amt = Math.round(Number(w.amount || 0));
    const payout = Math.round(Number(w.potentialPayout || amt * 2));

    if (!isPending && prevStatus === patch.status) {
      // Outcome unchanged: refresh final scores only if they changed, never touch balances.
      const scoreChanged =
        (patch.finalPickScore !== undefined && w.finalPickScore !== patch.finalPickScore) ||
        (patch.finalOppScore !== undefined && w.finalOppScore !== patch.finalOppScore) ||
        (patch.finalMetric !== undefined && w.finalMetric !== patch.finalMetric);
      if (scoreChanged) {
        const scorePatch = {};
        ["finalPickScore", "finalOppScore", "finalMetric", "resultSummary"].forEach((k) => {
          if (patch[k] !== undefined) scorePatch[k] = patch[k];
        });
        tx.update(wagerRef, scorePatch);
      }
      return { settled: false, reason: "unchanged", status: prevStatus, ownerId };
    }

    const acctRef = ownerId ? db.collection("faab_accounts").doc(ownerId) : null;
    const acctSnap = acctRef ? await tx.get(acctRef) : null;

    const next = settlementEffect(patch.status, amt, payout);
    const prev = isPending ? { available: 0, settledNet: 0, open: 0 } : settlementEffect(prevStatus, amt, payout);
    const dAvailable = next.available - prev.available;
    const dNet = next.settledNet - prev.settledNet;
    const dOpen = next.open - prev.open;

    const wagerPatch = Object.assign({}, patch);
    if (!isPending) {
      wagerPatch.resettledAt = patch.settledAt;
      wagerPatch.previousStatus = prevStatus;
      wagerPatch.resettleCount = Number(w.resettleCount || 0) + 1;
      delete wagerPatch.settledAt;
    }
    tx.update(wagerRef, wagerPatch);

    if (acctRef && acctSnap && acctSnap.exists) {
      const acct = acctSnap.data() || {};
      tx.update(acctRef, {
        openStake: Math.max(0, Number(acct.openStake || 0) + dOpen),
        settledNet: Number(acct.settledNet || 0) + dNet,
        available: Number(acct.available || 0) + dAvailable,
        updatedAt: patch.settledAt
      });
    }

    return {
      settled: true,
      resettled: !isPending,
      previousStatus: prevStatus,
      status: patch.status,
      ownerId,
      amount: amt,
      potentialPayout: payout,
      availableDelta: acctSnap && acctSnap.exists ? dAvailable : 0,
      settledNetDelta: acctSnap && acctSnap.exists ? dNet : 0
    };
  });
}

async function settleWeekCore(db, opts) {
  const season = String((opts && opts.season) || sleeper.DEFAULT_SEASON);
  const week = Number(opts && opts.week);
  const leagueId = String((opts && opts.leagueId) || sleeper.DEFAULT_LEAGUE_ID);
  const force = Boolean(opts && opts.force);
  const nowMs = (opts && typeof opts.nowMs === "number") ? opts.nowMs : Date.now();

  if (!Number.isInteger(week) || week < 1 || week > 18) {
    const err = new Error("Invalid week");
    err.httpStatus = 400;
    err.code = "invalid-argument";
    throw err;
  }

  const lockTimeMs = await getWeekLockTimeMs(db, season, week);
  if (!force && nowMs < lockTimeMs) {
    return { ok: true, season, week, settledSpread: 0, settledMarket: 0, skipped: 0, note: "Week not yet locked." };
  }

  const matchupsRaw = await sleeper.fetchMatchups(leagueId, week);
  const pairs = sleeper.buildMatchupPairs(matchupsRaw);
  const hasFinalScores =
    pairs.length > 0 && pairs.every((p) => (p.aPoints || 0) > 0 || (p.bPoints || 0) > 0);
  if (!hasFinalScores) {
    return { ok: true, season, week, settledSpread: 0, settledMarket: 0, skipped: 0, note: "Final scores not available yet." };
  }

  // force: true also re-evaluates already settled wagers (Sleeper stat corrections).
  const spreadQuery = force
    ? db.collection("faab_wagers").where("week", "==", week)
    : db.collection("faab_wagers").where("week", "==", week).where("status", "==", "pending");
  const marketQuery = force
    ? db.collection("faab_market_wagers").where("season", "==", season).where("week", "==", week)
    : db.collection("faab_market_wagers").where("season", "==", season).where("week", "==", week).where("status", "==", "pending");
  const [spreadSnap, marketSnap] = await Promise.all([spreadQuery.get(), marketQuery.get()]);

  const nowIso = new Date(nowMs).toISOString();
  let settledSpread = 0;
  let settledMarket = 0;
  let resettled = 0;
  let unchanged = 0;
  let skipped = 0;
  const results = [];

  for (const doc of spreadSnap.docs) {
    const w = doc.data() || {};
    if (w.season && String(w.season) !== season) continue;
    if (force && w.status !== "pending" && SETTLED_STATUSES.indexOf(w.status) === -1) continue;
    const ev = evaluateSpreadWager(w, pairs);
    if (!ev) {
      skipped += 1;
      continue;
    }
    const patch = {
      status: ev.status,
      settledAt: nowIso,
      finalPickScore: ev.finalPickScore,
      finalOppScore: ev.finalOppScore
    };
    const r = await settleSingleWagerTx(db, "faab_wagers", doc.id, patch, force);
    if (r.settled) {
      settledSpread += 1;
      if (r.resettled) resettled += 1;
      results.push({ collection: "faab_wagers", id: doc.id, ...r });
    } else if (r.reason === "unchanged") {
      unchanged += 1;
    } else {
      skipped += 1;
    }
  }

  for (const doc of marketSnap.docs) {
    const w = doc.data() || {};
    if (force && w.status !== "pending" && SETTLED_STATUSES.indexOf(w.status) === -1) continue;
    const ev = ENG.evaluateMarketWager(w, pairs);
    if (!ev) {
      skipped += 1;
      continue;
    }
    const patch = {
      status: ev.status,
      settledAt: nowIso,
      finalPickScore: ev.finalPickScore,
      finalOppScore: ev.finalOppScore,
      finalMetric: ev.finalMetric,
      resultSummary: ev.resultSummary
    };
    const r = await settleSingleWagerTx(db, "faab_market_wagers", doc.id, patch, force);
    if (r.settled) {
      settledMarket += 1;
      if (r.resettled) resettled += 1;
      results.push({ collection: "faab_market_wagers", id: doc.id, ...r });
    } else if (r.reason === "unchanged") {
      unchanged += 1;
    } else {
      skipped += 1;
    }
  }

  return {
    ok: true,
    season,
    week,
    force,
    settledSpread,
    settledMarket,
    resettled,
    unchanged,
    skipped,
    results
  };
}

module.exports = {
  evaluateSpreadWager,
  settlementEffect,
  settleWeekCore
};
