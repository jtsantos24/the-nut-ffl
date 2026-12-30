"use strict";

// Firestore-backed brute-force protection for placeBets (PR10-3).
// Counters live in sportsbook_rate_limits (server-only; clients are denied by rules).
//  - per owner:  OWNER_MAX_FAILURES wrong passcodes within WINDOW_MS -> locked for LOCK_MS
//  - per IP:     IP_MAX_FAILURES wrong passcodes within WINDOW_MS    -> locked for LOCK_MS
// A correct passcode clears the owner's failure counter (but never an active lockout).

const crypto = require("crypto");

const WINDOW_MS = 15 * 60 * 1000;
const LOCK_MS = 15 * 60 * 1000;
const OWNER_MAX_FAILURES = 5;
const IP_MAX_FAILURES = 30;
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

// Returns { locked: true, retryAfterMs } if either the owner or the IP is locked out.
async function checkLockout(db, ownerId, ip, nowMs) {
  const refs = [
    db.collection(COLLECTION).doc(ownerKey(ownerId)),
    db.collection(COLLECTION).doc(ipKey(ip))
  ];
  const snaps = await db.getAll.apply(db, refs);
  let until = 0;
  snaps.forEach((s) => {
    const u = lockedUntil(s.exists ? s.data() : null, nowMs);
    if (u > until) until = u;
  });
  if (until > nowMs) return { locked: true, retryAfterMs: until - nowMs };
  return { locked: false, retryAfterMs: 0 };
}

async function bumpFailure(db, docId, kind, maxFailures, nowMs) {
  const ref = db.collection(COLLECTION).doc(docId);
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
    if (failures >= maxFailures) {
      lockUntil = nowMs + LOCK_MS;
      failures = 0;
      windowStartMs = nowMs;
    }
    tx.set(ref, {
      kind,
      failures,
      windowStartMs,
      lockedUntilMs: lockUntil || 0,
      updatedAtMs: nowMs,
      // TTL hint (Firestore TTL policy optional; not required).
      expireAtMs: nowMs + 24 * 60 * 60 * 1000
    });
  });
}

async function recordFailure(db, ownerId, ip, nowMs) {
  await Promise.all([
    bumpFailure(db, ownerKey(ownerId), "owner", OWNER_MAX_FAILURES, nowMs),
    bumpFailure(db, ipKey(ip), "ip", IP_MAX_FAILURES, nowMs)
  ]);
}

async function clearOwnerFailures(db, ownerId) {
  const ref = db.collection(COLLECTION).doc(ownerKey(ownerId));
  try {
    const snap = await ref.get();
    if (snap.exists && Number((snap.data() || {}).failures || 0) > 0) {
      await ref.set({ failures: 0 }, { merge: true });
    }
  } catch (_) {}
}

module.exports = {
  WINDOW_MS,
  LOCK_MS,
  OWNER_MAX_FAILURES,
  IP_MAX_FAILURES,
  COLLECTION,
  checkLockout,
  recordFailure,
  clearOwnerFailures
};
