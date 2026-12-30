"use strict";

const crypto = require("crypto");
const ENG = require("../sportsbook-engine.js");
const sleeper = require("./sleeper.js");
const { getOrCreateWeekLines } = require("./lines.js");
const rateLimit = require("./ratelimit.js");

function makeError(httpStatus, code, message) {
  const err = new Error(message);
  err.httpStatus = httpStatus;
  err.code = code;
  return err;
}

function sha256Hex(raw) {
  return crypto.createHash("sha256").update(String(raw || "").trim(), "utf8").digest("hex");
}

function timingSafeHexEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== 64 || b.length !== 64) return false;
  if (!/^[0-9a-f]{64}$/i.test(a) || !/^[0-9a-f]{64}$/i.test(b)) return false;
  const bufA = Buffer.from(a.toLowerCase(), "hex");
  const bufB = Buffer.from(b.toLowerCase(), "hex");
  return crypto.timingSafeEqual(bufA, bufB);
}

function findMatchup(lines, r1, r2) {
  const a = Number(r1);
  const b = Number(r2);
  return (lines.matchups || []).find(
    (m) => (m.rosterA === a && m.rosterB === b) || (m.rosterA === b && m.rosterB === a)
  ) || null;
}

function priceSelection(sel, lines, ownerId, season, week, nowIso) {
  if (!sel || typeof sel !== "object") {
    throw makeError(400, "invalid-argument", "Invalid selection object.");
  }
  const marketType = String(sel.marketType || "");
  const stake = Number(sel.stake != null ? sel.stake : sel.amount);
  if (!Number.isInteger(stake) || stake < ENG.CONFIG.MIN_STAKE || stake > ENG.CONFIG.MAX_STAKE) {
    throw makeError(
      400,
      "invalid-argument",
      "Stake must be an integer between " + ENG.CONFIG.MIN_STAKE + " and " + ENG.CONFIG.MAX_STAKE + "."
    );
  }

  if (marketType === "spread") {
    const pickRosterId = Number(sel.pickRosterId);
    const oppRosterId = Number(sel.oppRosterId);
    if (!Number.isInteger(pickRosterId) || !Number.isInteger(oppRosterId) || pickRosterId === oppRosterId) {
      throw makeError(400, "invalid-argument", "Invalid spread matchup rosters.");
    }
    const m = findMatchup(lines, pickRosterId, oppRosterId);
    if (!m) {
      throw makeError(400, "invalid-argument", "Spread matchup not found in posted week lines.");
    }
    const isA = m.rosterA === pickRosterId;
    const spread = isA ? m.spreadA : m.spreadB;
    const pickTeamName = isA ? m.teamAName : m.teamBName;
    const oppTeamName = isA ? m.teamBName : m.teamAName;
    return {
      collection: "faab_wagers",
      stake,
      docData: {
        ownerId,
        season,
        week,
        pickRosterId,
        pickTeamName,
        oppRosterId,
        oppTeamName,
        spread,
        amount: stake,
        potentialPayout: stake * 2,
        status: "pending",
        placedAt: nowIso,
        settledAt: null,
        finalPickScore: null,
        finalOppScore: null,
        source: "server"
      }
    };
  }

  if (marketType === "ml") {
    const pickRosterId = Number(sel.pickRosterId);
    const oppRosterId = Number(sel.oppRosterId);
    if (!Number.isInteger(pickRosterId) || !Number.isInteger(oppRosterId) || pickRosterId === oppRosterId) {
      throw makeError(400, "invalid-argument", "Invalid moneyline matchup rosters.");
    }
    const m = findMatchup(lines, pickRosterId, oppRosterId);
    if (!m) {
      throw makeError(400, "invalid-argument", "Moneyline matchup not found in posted week lines.");
    }
    const isA = m.rosterA === pickRosterId;
    const americanOdds = isA ? m.mlA : m.mlB;
    const pickTeamName = isA ? m.teamAName : m.teamBName;
    const oppTeamName = isA ? m.teamBName : m.teamAName;
    const potentialPayout = ENG.calculatePotentialPayout(stake, "ml", americanOdds);
    return {
      collection: "faab_market_wagers",
      stake,
      docData: {
        ownerId,
        season,
        week,
        marketType: "ml",
        pickRosterId,
        oppRosterId,
        pickTeamName,
        oppTeamName,
        americanOdds,
        pickLabel: pickTeamName + " ML " + ENG.formatAmericanOdds(americanOdds),
        side: isA ? "a" : "b",
        amount: stake,
        potentialPayout,
        lockTimeMs: lines.lockTimeMs,
        status: "pending",
        placedAt: nowIso,
        settledAt: null,
        finalPickScore: null,
        finalOppScore: null,
        finalMetric: null,
        resultSummary: null,
        source: "server"
      }
    };
  }

  if (marketType === "ou") {
    const rosterA = Number(sel.rosterA);
    const rosterB = Number(sel.rosterB);
    const side = String(sel.side || "");
    if (side !== "over" && side !== "under") {
      throw makeError(400, "invalid-argument", "O/U side must be over or under.");
    }
    const m = findMatchup(lines, rosterA, rosterB);
    if (!m) {
      throw makeError(400, "invalid-argument", "O/U matchup not found in posted week lines.");
    }
    const potentialPayout = stake * 2;
    return {
      collection: "faab_market_wagers",
      stake,
      docData: {
        ownerId,
        season,
        week,
        marketType: "ou",
        rosterA: m.rosterA,
        rosterB: m.rosterB,
        teamAName: m.teamAName,
        teamBName: m.teamBName,
        totalLine: m.totalLine,
        pickLabel: (side === "over" ? "Over " : "Under ") + m.totalLine.toFixed(1) + " (" + m.teamAName + " vs " + m.teamBName + ")",
        side,
        amount: stake,
        potentialPayout,
        lockTimeMs: lines.lockTimeMs,
        status: "pending",
        placedAt: nowIso,
        settledAt: null,
        finalPickScore: null,
        finalOppScore: null,
        finalMetric: null,
        resultSummary: null,
        source: "server"
      }
    };
  }

  if (marketType === "prop") {
    const propId = String(sel.propId || "");
    const side = String(sel.side || "");
    const prop = (lines.props || []).find((p) => p.propId === propId);
    if (!prop) {
      throw makeError(400, "invalid-argument", "Prop not found in posted week lines: " + propId);
    }
    const choice = (prop.choices || []).find((c) => c.side === side);
    if (!choice) {
      throw makeError(400, "invalid-argument", "Invalid choice side for prop " + propId);
    }
    // Prop payout follows the posted choice odds (American), same formula the client uses
    // for moneylines; +100 keeps the historical stake * 2.
    const propOdds = Number(choice.odds);
    const propPayout = ENG.calculatePotentialPayout(
      stake,
      "ml",
      Number.isFinite(propOdds) && propOdds !== 0 ? propOdds : 100
    );
    const docData = {
      ownerId,
      season,
      week,
      marketType: "prop",
      propId: prop.propId,
      propKind: prop.propKind,
      propQuestion: prop.question,
      threshold: Number(prop.threshold || 0),
      pickLabel: choice.label,
      side,
      odds: Number.isFinite(propOdds) && propOdds !== 0 ? propOdds : 100,
      amount: stake,
      potentialPayout: propPayout,
      lockTimeMs: lines.lockTimeMs,
      status: "pending",
      placedAt: nowIso,
      settledAt: null,
      finalPickScore: null,
      finalOppScore: null,
      finalMetric: null,
      resultSummary: null,
      source: "server"
    };
    if (prop.rosterA != null) docData.rosterA = Number(prop.rosterA);
    if (prop.rosterB != null) docData.rosterB = Number(prop.rosterB);
    return {
      collection: "faab_market_wagers",
      stake,
      docData
    };
  }

  throw makeError(400, "invalid-argument", "Unsupported marketType: " + marketType);
}

async function handlePlaceBets(db, payload, opts) {
  if (!payload || typeof payload !== "object") {
    throw makeError(400, "invalid-argument", "Request body must be a JSON object.");
  }

  const ownerId = typeof payload.ownerId === "string" ? payload.ownerId.trim() : "";
  if (!ownerId) {
    throw makeError(400, "invalid-argument", "ownerId is required.");
  }

  const season = String(payload.season || sleeper.DEFAULT_SEASON);
  const week = Number(payload.week);
  if (!Number.isInteger(week) || week < 1 || week > 18) {
    throw makeError(400, "invalid-argument", "week must be an integer between 1 and 18.");
  }

  const selections = Array.isArray(payload.selections) ? payload.selections : [];
  if (selections.length === 0 || selections.length > 20) {
    throw makeError(400, "invalid-argument", "selections must contain between 1 and 20 bets.");
  }

  // requestId is mandatory so every slip is replay-protected.
  const requestIdRaw = payload.requestId;
  if (typeof requestIdRaw !== "string" || requestIdRaw.length === 0 || requestIdRaw.length > 64 || requestIdRaw.indexOf("/") !== -1) {
    throw makeError(400, "invalid-argument", "requestId is required and must be a string of length 1..64.");
  }
  const requestId = requestIdRaw;

  const nowMs = (opts && typeof opts.nowMs === "number") ? opts.nowMs : Date.now();
  const clientIp = String((opts && opts.clientIp) || "unknown");

  // Brute-force lockout (per owner and per IP).
  const lock = await rateLimit.checkLockout(db, ownerId, clientIp, nowMs);
  if (lock.locked) {
    const err = makeError(429, "resource-exhausted", "Too many incorrect passcode attempts. Try again in " + Math.ceil(lock.retryAfterMs / 60000) + " min.");
    err.retryAfterMs = lock.retryAfterMs;
    throw err;
  }

  // Plaintext passcode only. A passcodeHash is never accepted as a credential (PR10-1):
  // hashes leaked from old public docs or browser storage must not place bets.
  const rejectPasscode = async () => {
    await rateLimit.recordFailure(db, ownerId, clientIp, nowMs);
    const after = await rateLimit.checkLockout(db, ownerId, clientIp, nowMs);
    if (after.locked) {
      const err = makeError(429, "resource-exhausted", "Too many incorrect passcode attempts. Try again in " + Math.ceil(after.retryAfterMs / 60000) + " min.");
      err.retryAfterMs = after.retryAfterMs;
      throw err;
    }
    throw makeError(403, "permission-denied", "Incorrect passcode — bet not placed.");
  };

  if (Object.prototype.hasOwnProperty.call(payload, "passcodeHash")) {
    await rejectPasscode();
  }
  if (typeof payload.passcode !== "string" || payload.passcode.trim().length === 0 || payload.passcode.length > 256) {
    await rejectPasscode();
  }
  const candidateHash = sha256Hex(payload.passcode);

  const secretSnap = await db.collection("faab_member_secrets").doc(ownerId).get();
  if (!secretSnap.exists) {
    await rejectPasscode();
  }
  const storedHash = (secretSnap.data() || {}).passcodeHash;
  if (!timingSafeHexEqual(candidateHash, storedHash)) {
    await rejectPasscode();
  }
  await rateLimit.clearOwnerFailures(db, ownerId, clientIp);

  const leagueId = String((opts && opts.leagueId) || sleeper.DEFAULT_LEAGUE_ID);
  const lines = await getOrCreateWeekLines(db, { season, week, leagueId });

  if (nowMs >= Number(lines.lockTimeMs)) {
    throw makeError(400, "failed-precondition", "Betting is locked for Week " + week + ".");
  }

  const nowIso = new Date(nowMs).toISOString();
  const priced = selections.map((sel) => priceSelection(sel, lines, ownerId, season, week, nowIso));
  const totalStake = priced.reduce((sum, item) => sum + item.stake, 0);

  const txResult = await db.runTransaction(async (tx) => {
    const acctRef = db.collection("faab_accounts").doc(ownerId);
    // Request ids are unique per team: another team using the same id is a different request.
    const reqKey = "v2_" + crypto.createHash("sha256").update(JSON.stringify([ownerId, requestId]), "utf8").digest("hex");
    const reqRef = db.collection("sportsbook_requests").doc(reqKey);
    // Requests recorded before this change used the bare requestId as the key.
    const legacyOk = requestId !== "." && requestId !== ".." && !/^__.*__$/.test(requestId) && !requestId.startsWith("v2_");
    const legacyRef = legacyOk ? db.collection("sportsbook_requests").doc(requestId) : null;

    const reads = [tx.get(acctRef), tx.get(reqRef)];
    if (legacyRef) reads.push(tx.get(legacyRef));
    const snaps = await Promise.all(reads);

    const acctSnap = snaps[0];
    const reqSnap = snaps[1];
    const legacySnap = legacyRef ? snaps[2] : null;

    if ((reqSnap && reqSnap.exists) || (legacySnap && legacySnap.exists && (legacySnap.data() || {}).ownerId === ownerId)) {
      throw makeError(409, "already-exists", "Duplicate requestId / proof replay rejected.");
    }
    if (!acctSnap.exists) {
      throw makeError(409, "failed-precondition", "FAAB account not initialized for this team.");
    }

    const acct = acctSnap.data() || {};
    const available = Number(acct.available);
    if (!Number.isFinite(available) || totalStake > available) {
      throw makeError(
        400,
        "failed-precondition",
        "Insufficient FAAB balance (available: " + (Number.isFinite(available) ? available : 0) + ", requested: " + totalStake + ")."
      );
    }

    const nextAvailable = available - totalStake;
    const nextOpenStake = Number(acct.openStake || 0) + totalStake;

    if (reqRef) {
      tx.set(reqRef, { ownerId, requestId, createdAt: nowIso, totalStake, count: priced.length });
    }

    tx.update(acctRef, {
      available: nextAvailable,
      openStake: nextOpenStake,
      updatedAt: nowIso
    });

    const wagerIds = [];
    priced.forEach((item) => {
      const ref = db.collection(item.collection).doc();
      tx.set(ref, item.docData);
      wagerIds.push({ collection: item.collection, id: ref.id, marketType: item.docData.marketType || "spread", amount: item.stake, potentialPayout: item.docData.potentialPayout });
    });

    return {
      placedCount: priced.length,
      totalStake,
      remainingAvailable: nextAvailable,
      wagerIds
    };
  });

  return {
    ok: true,
    season,
    week,
    ...txResult
  };
}

module.exports = {
  sha256Hex,
  timingSafeHexEqual,
  handlePlaceBets
};
