"use strict";

// Firestore-backed brute-force protection for placeBets (PR10-3, PR10-11).
// Counters live in sportsbook_rate_limits (server-only; clients are denied by rules).
//  - per owner:  OWNER_MAX_FAILURES wrong passcodes within WINDOW_MS -> locked for LOCK_MS
//  - per IP:     IP_MAX_FAILURES wrong passcodes within WINDOW_MS across at least
//                IP_MIN_DISTINCT_OWNERS teams -> IP suspicious for LOCK_MS.
// While an IP is suspicious, only teams that had at least IP_TARGET_OWNER_FAILURES wrong
// passcodes from that IP are blocked. Teams that shared the IP (e.g. family Wi-Fi) and made
// no mistakes, or a single typo, can still bet. Per-owner lockouts always apply.
// A correct passcode clears the owner's failure counter (but never an active lockout).

const crypto = require("crypto");

const WINDOW_MS = 15 * 60 * 1000;
const LOCK_MS = 15 * 60 * 1000;
const OWNER_MAX_FAILURES = 5;
const IP_MAX_FAILURES = 40;
const IP_MIN_DISTINCT_OWNERS = 3;
const IP_TARGET_OWNER_FAILURES = 2;
const IP_MAX_TRACKED_OWNERS = 200;
const COLLECTION = "sportsbook_rate_limits";

function ipKey(ip) {
  const h = crypto.createHash("sha256").update(String(ip || "unknown"), "utf8").digest("hex").slice(0, 32);
  return "ip_" + h;
}

function ownerKey(ownerId) {
  const h = crypto.createHash("sha256").update(String(ownerId || ""), "utf8").digest("hex").slice(0, 32);
  return "owner_" + h;
}

function lockedUntil(data, nowMs) {
  const until = data && typeof data.lockedUntilMs === "number" ? data.lockedUntilMs : 0;
  return until > nowMs ? until : 0;
}

// Returns { locked: true, retryAfterMs } if the owner is locked, or the IP is suspicious and
// this owner has itself failed repeatedly from that IP.
async function checkLockout(db, ownerId, ip, nowMs) {
  const ok = ownerKey(ownerId);
  const refs = [
    db.collection(COLLECTION).doc(ok),
    db.collection(COLLECTION).doc(ipKey(ip))
  ];
  const snaps = await db.getAll.apply(db, refs);
  const ownerData = snaps[0].exists ? snaps[0].data() : null;
  const ipData = snaps[1].exists ? snaps[1].data() : null;
  let until = lockedUntil(ownerData, nowMs);
  const ipUntil = lockedUntil(ipData, nowMs);
  if (ipUntil) {
    const map = (ipData && ipData.ownerFailures) || {};
    const ownerIpFailures = Number(map[ok] || 0);
    // Once tracking is saturated, a team not in the map is treated as suspicious only if
    // its own owner counter shows failures.
    const saturated = Object.keys(map).length >= IP_MAX_TRACKED_OWNERS && !(ok in map);
    const effective = saturated ? Number((ownerData && ownerData.failures) || 0) : ownerIpFailures;
    if (effective >= IP_TARGET_OWNER_FAILURES && ipUntil > until) until = ipUntil;
  }
  if (until > nowMs) return { locked: true, retryAfterMs: until - nowMs };
  return { locked: false, retryAfterMs: 0 };
}

async function bumpOwnerFailure(db, ownerId, nowMs) {
  const ref = db.collection(COLLECTION).doc(ownerKey(ownerId));
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const d = snap.exists ? (snap.data() || {}) : {};
    let failures = Number(d.failures || 0);
    let windowStartMs = Number(d.windowStartMs || 0);
    const activeLock = lockedUntil(d, nowMs);
    if (!windowStartMs || nowMs - windowStartMs > WINDOW_MS) {
      failures = 0;
      windowStartMs = nowMs;
    }
    failures += 1;
    let lockUntil = activeLock;
    if (failures >= OWNER_MAX_FAILURES) {
      lockUntil = nowMs + LOCK_MS;
      failures = 0;
      windowStartMs = nowMs;
    }
    tx.set(ref, {
      kind: "owner",
      failures,
      windowStartMs,
      lockedUntilMs: lockUntil || 0,
      updatedAtMs: nowMs,
      expireAtMs: nowMs + 24 * 60 * 60 * 1000
    });
  });
}

async function bumpIpFailure(db, ownerId, ip, nowMs) {
  const ref = db.collection(COLLECTION).doc(ipKey(ip));
  const ok = ownerKey(ownerId);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const d = snap.exists ? (snap.data() || {}) : {};
    let failures = Number(d.failures || 0);
    let windowStartMs = Number(d.windowStartMs || 0);
    let ownerFailures = Object.assign({}, d.ownerFailures || {});
    const activeLock = lockedUntil(d, nowMs);
    if (!activeLock && (!windowStartMs || nowMs - windowStartMs > WINDOW_MS)) {
      failures = 0;
      windowStartMs = nowMs;
      ownerFailures = {};
    }
    failures += 1;
    if (ok in ownerFailures || Object.keys(ownerFailures).length < IP_MAX_TRACKED_OWNERS) {
      ownerFailures[ok] = Number(ownerFailures[ok] || 0) + 1;
    }
    let lockUntil = activeLock;
    if (!activeLock && failures >= IP_MAX_FAILURES && Object.keys(ownerFailures).length >= IP_MIN_DISTINCT_OWNERS) {
      lockUntil = nowMs + LOCK_MS;
      failures = 0;
    }
    tx.set(ref, {
      kind: "ip",
      failures,
      windowStartMs,
      ownerFailures,
      lockedUntilMs: lockUntil || 0,
      updatedAtMs: nowMs,
      expireAtMs: nowMs + 24 * 60 * 60 * 1000
    });
  });
}

async function recordFailure(db, ownerId, ip, nowMs) {
  await Promise.all([
    bumpOwnerFailure(db, ownerId, nowMs),
    bumpIpFailure(db, ownerId, ip, nowMs)
  ]);
}

async function clearOwnerFailures(db, ownerId, ip) {
  const ok = ownerKey(ownerId);
  const ref = db.collection(COLLECTION).doc(ok);
  try {
    const snap = await ref.get();
    if (snap.exists && Number((snap.data() || {}).failures || 0) > 0) {
      await ref.set({ failures: 0 }, { merge: true });
      if (ip != null) {
        const ipRef = db.collection(COLLECTION).doc(ipKey(ip));
        await db.runTransaction(async (tx) => {
          const s = await tx.get(ipRef);
          if (!s.exists) return;
          const map = Object.assign({}, (s.data() || {}).ownerFailures || {});
          if (ok in map) {
            delete map[ok];
            tx.update(ipRef, { ownerFailures: map });
          }
        });
      }
    }
  } catch (_) {}
}

module.exports = {
  WINDOW_MS,
  LOCK_MS,
  OWNER_MAX_FAILURES,
  IP_MAX_FAILURES,
  IP_MIN_DISTINCT_OWNERS,
  IP_TARGET_OWNER_FAILURES,
  COLLECTION,
  ipKey,
  ownerKey,
  checkLockout,
  recordFailure,
  clearOwnerFailures
};
