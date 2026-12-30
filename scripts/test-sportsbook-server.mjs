#!/usr/bin/env node
/**
 * Comprehensive Firebase Emulator (Functions + Firestore) test suite for Sportsbook Server Mode.
 * Reproduces every attack case from Maya's PR #8 QA report (PR8-1 through PR8-4 + passcode + replay)
 * plus happy paths (multi-bet slip, win/loss/push settlement, idempotency, backfill, CORS, and rules).
 */
import fs from "node:fs";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const admin = require("../functions/node_modules/firebase-admin");
const ENG = require("../functions/sportsbook-engine.js");

const PROJECT_ID = process.env.SPORTSBOOK_TEST_PROJECT || "demo-nut-pr10";
const FN_BASE = "http://127.0.0.1:5001/" + PROJECT_ID + "/us-west1";
const FS_REST = "http://127.0.0.1:8080/v1/projects/" + PROJECT_ID + "/databases/(default)/documents";
const MOCK_SLEEPER = process.env.SLEEPER_API_BASE || "http://127.0.0.1:18999";
const ADMIN_SECRET = process.env.SPORTSBOOK_ADMIN_SECRET || "test-admin-secret-1234567890";

if (!admin.apps.length) {
  admin.initializeApp({ projectId: PROJECT_ID });
}
const db = admin.firestore();

const sha256 = (s) => crypto.createHash("sha256").update(String(s).trim(), "utf8").digest("hex");

const PASS_ALPHA = "alpha-pass-2026";
const PASS_BETA = "beta-pass-2026";
const PASS_GAMMA = "gamma-pass-2026";
const PASS_NOACCT = "noacct-pass-2026";

let passed = 0;
let failed = 0;
const resultsByCategory = {};

async function test(category, name, fn) {
  if (!resultsByCategory[category]) resultsByCategory[category] = { passed: 0, failed: 0 };
  try {
    await fn();
    passed++;
    resultsByCategory[category].passed++;
    console.log("  PASS [" + category + "]: " + name);
  } catch (err) {
    failed++;
    resultsByCategory[category].failed++;
    console.error("  FAIL [" + category + "]: " + name + " -> " + (err && err.message ? err.message : err));
  }
}

const LINES = require("../functions/lib/lines.js");
async function currentExpected(body, sel) {
  const lines = await LINES.getOrCreateWeekLines(db, { season: String(body.season || "2026"), week: Number(body.week) });
  if (!sel || typeof sel !== "object") return undefined;
  if (sel.marketType === "prop") {
    const prop = (lines.props || []).find((x) => x.propId === String(sel.propId || ""));
    const c = prop && (prop.choices || []).find((x) => x.side === String(sel.side || ""));
    if (!c) return { line: 0, odds: 100 };
    const odds = Number(c.odds);
    return { line: Number(prop.threshold || 0), odds: Number.isFinite(odds) && odds !== 0 ? odds : 100 };
  }
  const a = Number(sel.marketType === "ou" ? sel.rosterA : sel.pickRosterId);
  const b = Number(sel.marketType === "ou" ? sel.rosterB : sel.oppRosterId);
  const m = (lines.matchups || []).find((x) => (x.rosterA === a && x.rosterB === b) || (x.rosterA === b && x.rosterB === a));
  if (!m) return { line: 0, odds: 100 };
  const isA = m.rosterA === a;
  if (sel.marketType === "spread") return { line: Number(isA ? m.spreadA : m.spreadB), odds: 100 };
  if (sel.marketType === "ml") return { odds: Number(isA ? m.mlA : m.mlB) };
  if (sel.marketType === "ou") return { line: Number(m.totalLine), odds: 100 };
  return undefined;
}

let autoReqSeq = 0;
async function postFn(name, body, headers = {}) {
  // requestId is mandatory on placeBets; give legacy test calls a unique one unless they opt out.
  if (name === "placeBets" && body && typeof body === "object" && !("requestId" in body)) {
    body = Object.assign({ requestId: "auto_req_" + (++autoReqSeq) + "_" + Math.random().toString(36).slice(2, 8) }, body);
  }
  // Earlier tests represent a member who confirmed the current posted lines.
  // PR10-15 tests pass their own expected values or set __omitExpected.
  if (name === "placeBets" && body && typeof body === "object") {
    if (body.__omitExpected) {
      body = Object.assign({}, body);
      delete body.__omitExpected;
      body.selections = (body.selections || []).map((sel) => {
        const copy = Object.assign({}, sel);
        delete copy.expected;
        return copy;
      });
    } else if (Array.isArray(body.selections) && Number.isInteger(Number(body.week)) && Number(body.week) >= 1 && Number(body.week) <= 18) {
      const original = body;
      const selections = await Promise.all(body.selections.map(async (sel) => {
        if (!sel || typeof sel !== "object" || "expected" in sel) return sel;
        const expected = await currentExpected(original, sel);
        return expected ? Object.assign({}, sel, { expected }) : sel;
      }));
      body = Object.assign({}, body, { selections });
    }
  }
  if (body && typeof body === "object" && body.__omitRequestId) {
    body = Object.assign({}, body);
    delete body.__omitRequestId;
    delete body.requestId;
  }
  const res = await fetch(FN_BASE + "/" + name, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, data };
}

// Unauthenticated client REST helpers (enforces firestore.rules!)
async function clientGet(docPath) {
  const res = await fetch(FS_REST + "/" + docPath);
  return { status: res.status, ok: res.ok };
}
async function clientPatch(docPath, fields) {
  const keys = Object.keys(fields);
  const mask = keys.map((k) => "updateMask.fieldPaths=" + encodeURIComponent(k)).join("&");
  const res = await fetch(FS_REST + "/" + docPath + "?" + mask, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fields })
  });
  return { status: res.status, ok: res.ok };
}
async function clientCreate(collectionPath, docId, fields) {
  const res = await fetch(FS_REST + "/" + collectionPath + "?documentId=" + encodeURIComponent(docId), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fields })
  });
  return { status: res.status, ok: res.ok };
}
async function clientDelete(docPath) {
  const res = await fetch(FS_REST + "/" + docPath, { method: "DELETE" });
  return { status: res.status, ok: res.ok };
}

// Seed initial Firestore state via Admin SDK
const FUTURE_LOCK = Date.now() + 24 * 60 * 60 * 1000;
const PAST_LOCK = Date.now() - 24 * 60 * 60 * 1000;

await db.collection("sportsbook_config").doc("schedule").set({
  seasons: {
    "2026": {
      "16": PAST_LOCK,
      "17": FUTURE_LOCK
    }
  }
});

await db.collection("faab_member_secrets").doc("owner_alpha").set({ passcodeHash: sha256(PASS_ALPHA) });
await db.collection("faab_member_secrets").doc("owner_beta").set({ passcodeHash: sha256(PASS_BETA) });
await db.collection("faab_member_secrets").doc("owner_gamma").set({ passcodeHash: sha256(PASS_GAMMA) });
await db.collection("faab_member_secrets").doc("owner_noacct").set({ passcodeHash: sha256(PASS_NOACCT) });

// Pre-existing wagers for backfill verification:
// owner_alpha: Sleeper remaining = 200 - 0 = 200; won +25 profit, lost -10, pending 15 => settledNet=+15, openStake=15, available=200
await db.collection("faab_wagers").doc("pre_alpha_won").set({
  ownerId: "owner_alpha", season: "2026", week: 15, pickRosterId: 1, oppRosterId: 2,
  pickTeamName: "Alpha Squad", oppTeamName: "Beta Squad", spread: -3.5,
  amount: 25, potentialPayout: 50, status: "won", placedAt: new Date().toISOString()
});
await db.collection("faab_market_wagers").doc("pre_alpha_lost").set({
  ownerId: "owner_alpha", season: "2026", week: 15, marketType: "ou",
  amount: 10, potentialPayout: 20, status: "lost", placedAt: new Date().toISOString()
});
await db.collection("faab_wagers").doc("pre_alpha_pending").set({
  ownerId: "owner_alpha", season: "2026", week: 17, pickRosterId: 1, oppRosterId: 2,
  pickTeamName: "Alpha Squad", oppTeamName: "Beta Squad", spread: -3.5,
  amount: 15, potentialPayout: 30, status: "pending", placedAt: new Date().toISOString()
});

// owner_beta: Sleeper remaining = 200 - 50 = 150; lost -50 => available = 100
await db.collection("faab_wagers").doc("pre_beta_lost").set({
  ownerId: "owner_beta", season: "2026", week: 15, pickRosterId: 2, oppRosterId: 1,
  pickTeamName: "Beta Squad", oppTeamName: "Alpha Squad", spread: 3.5,
  amount: 50, potentialPayout: 100, status: "lost", placedAt: new Date().toISOString()
});

console.log("=== Sportsbook Server Mode Emulator Test Suite ===");

// 0. Sync & CORS
await test("sync", "functions/sportsbook-engine.js matches root sportsbook-engine.js", async () => {
  const a = fs.readFileSync(new URL("../sportsbook-engine.js", import.meta.url), "utf8");
  const b = fs.readFileSync(new URL("../functions/sportsbook-engine.js", import.meta.url), "utf8");
  assert.equal(a, b);
});

await test("cors", "DENY disallowed Origin (https://evil.example) on OPTIONS and POST", async () => {
  const resOpt = await fetch(FN_BASE + "/placeBets", {
    method: "OPTIONS",
    headers: { Origin: "https://evil.example" }
  });
  assert.equal(resOpt.headers.get("access-control-allow-origin"), null);
  const resPost = await fetch(FN_BASE + "/placeBets", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
    body: JSON.stringify({ ownerId: "owner_alpha" })
  });
  assert.equal(resPost.status, 403);
  assert.equal(resPost.headers.get("access-control-allow-origin"), null);
});

await test("cors", "ALLOW https://www.thenutfriends.com and https://thenutfriends.com", async () => {
  for (const origin of ["https://www.thenutfriends.com", "https://thenutfriends.com"]) {
    const res = await fetch(FN_BASE + "/placeBets", {
      method: "OPTIONS",
      headers: { Origin: origin }
    });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get("access-control-allow-origin"), origin);
  }
});

// 1. Attack: No balance doc (PR8-1)
await test("attack-no-balance", "DENY placeBets when faab_accounts/{ownerId} does not exist", async () => {
  const r = await postFn("placeBets", {
    ownerId: "owner_noacct",
    passcode: PASS_NOACCT,
    season: "2026",
    week: 17,
    selections: [{ marketType: "spread", pickRosterId: 1, oppRosterId: 2, stake: 10 }]
  });
  assert.equal(r.status, 409);
  assert.equal(r.data.code, "failed-precondition");
});

// 2. Backfill auth + happy path
await test("backfill", "DENY backfillAccounts without admin secret", async () => {
  const r = await postFn("backfillAccounts", { season: "2026" });
  assert.equal(r.status, 403);
});

await test("backfill", "ALLOW backfillAccounts with admin secret and verify balances", async () => {
  const r = await postFn(
    "backfillAccounts",
    { season: "2026" },
    { Authorization: "Bearer " + ADMIN_SECRET }
  );
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  assert.equal(r.data.accountCount, 4);

  const alphaAcct = (await db.collection("faab_accounts").doc("owner_alpha").get()).data();
  assert.equal(alphaAcct.sleeperRemaining, 200);
  assert.equal(alphaAcct.settledNet, 15);
  assert.equal(alphaAcct.openStake, 15);
  assert.equal(alphaAcct.available, 200);

  const betaAcct = (await db.collection("faab_accounts").doc("owner_beta").get()).data();
  assert.equal(betaAcct.sleeperRemaining, 150);
  assert.equal(betaAcct.settledNet, -50);
  assert.equal(betaAcct.openStake, 0);
  assert.equal(betaAcct.available, 100);
});

// 3. Attack: Over-limit single & cumulative (PR8-1)
await test("attack-over-limit", "DENY single wager exceeding available balance (150 > 100)", async () => {
  const r = await postFn("placeBets", {
    ownerId: "owner_beta",
    passcode: PASS_BETA,
    season: "2026",
    week: 17,
    selections: [{ marketType: "ml", pickRosterId: 2, oppRosterId: 1, stake: 150 }]
  });
  assert.equal(r.status, 400);
  assert.equal(r.data.code, "failed-precondition");
});

await test("attack-over-limit", "DENY huge spread wager (999999)", async () => {
  const r = await postFn("placeBets", {
    ownerId: "owner_beta",
    passcode: PASS_BETA,
    season: "2026",
    week: 17,
    selections: [{ marketType: "spread", pickRosterId: 2, oppRosterId: 1, stake: 999999 }]
  });
  assert.equal(r.status, 400);
  assert.equal(r.data.code, "invalid-argument");
});

await test("attack-over-limit", "DENY second cumulative bet (80 + 80 > 100)", async () => {
  const r1 = await postFn("placeBets", {
    ownerId: "owner_beta",
    passcode: PASS_BETA,
    season: "2026",
    week: 17,
    selections: [{ marketType: "ml", pickRosterId: 2, oppRosterId: 1, stake: 80 }]
  });
  assert.equal(r1.status, 200);
  assert.equal(r1.data.remainingAvailable, 20);

  const r2 = await postFn("placeBets", {
    ownerId: "owner_beta",
    passcode: PASS_BETA,
    season: "2026",
    week: 17,
    selections: [{ marketType: "ml", pickRosterId: 2, oppRosterId: 1, stake: 80 }]
  });
  assert.equal(r2.status, 400);
  assert.equal(r2.data.code, "failed-precondition");
});

// 4. Attack: Split stakes across collections (PR8-1)
await test("attack-split-stakes", "DENY split slip (spread 60 + market 60 > 100) and sequential split", async () => {
  await db.collection("faab_accounts").doc("owner_gamma").update({ available: 100, openStake: 0 });
  const rSplit = await postFn("placeBets", {
    ownerId: "owner_gamma",
    passcode: PASS_GAMMA,
    season: "2026",
    week: 17,
    selections: [
      { marketType: "spread", pickRosterId: 3, oppRosterId: 4, stake: 60 },
      { marketType: "ml", pickRosterId: 3, oppRosterId: 4, stake: 60 }
    ]
  });
  assert.equal(rSplit.status, 400);
  assert.equal(rSplit.data.code, "failed-precondition");

  const r1 = await postFn("placeBets", {
    ownerId: "owner_gamma",
    passcode: PASS_GAMMA,
    season: "2026",
    week: 17,
    selections: [{ marketType: "spread", pickRosterId: 3, oppRosterId: 4, stake: 60 }]
  });
  assert.equal(r1.status, 200);
  assert.equal(r1.data.remainingAvailable, 40);

  const r2 = await postFn("placeBets", {
    ownerId: "owner_gamma",
    passcode: PASS_GAMMA,
    season: "2026",
    week: 17,
    selections: [{ marketType: "ou", rosterA: 3, rosterB: 4, side: "over", stake: 60 }]
  });
  assert.equal(r2.status, 400);
  assert.equal(r2.data.code, "failed-precondition");
});

// 5. Attack: Racing concurrent writes (PR8-1)
await test("attack-race", "DENY concurrent racing writes exceeding balance (3x 60 on 100 -> only 1 wins)", async () => {
  await db.collection("faab_accounts").doc("owner_gamma").update({ available: 100, openStake: 0 });
  const responses = await Promise.all([
    postFn("placeBets", { ownerId: "owner_gamma", passcode: PASS_GAMMA, season: "2026", week: 17, selections: [{ marketType: "ml", pickRosterId: 3, oppRosterId: 4, stake: 60 }] }),
    postFn("placeBets", { ownerId: "owner_gamma", passcode: PASS_GAMMA, season: "2026", week: 17, selections: [{ marketType: "ml", pickRosterId: 3, oppRosterId: 4, stake: 60 }] }),
    postFn("placeBets", { ownerId: "owner_gamma", passcode: PASS_GAMMA, season: "2026", week: 17, selections: [{ marketType: "spread", pickRosterId: 3, oppRosterId: 4, stake: 60 }] })
  ]);
  const okCount = responses.filter((r) => r.status === 200).length;
  const deniedCount = responses.filter((r) => r.status === 400).length;
  assert.equal(okCount, 1);
  assert.equal(deniedCount, 2);
  const acct = (await db.collection("faab_accounts").doc("owner_gamma").get()).data();
  assert.equal(acct.available, 40);
  assert.equal(acct.openStake, 60);
});

// 6. Attack: Forged lock time / locked week (PR8-2)
await test("attack-forged-lock", "DENY Week 16 spread and market bets even with forged future lockTimeMs", async () => {
  const rSpread = await postFn("placeBets", {
    ownerId: "owner_alpha",
    passcode: PASS_ALPHA,
    season: "2026",
    week: 16,
    lockTimeMs: FUTURE_LOCK,
    selections: [{ marketType: "spread", pickRosterId: 1, oppRosterId: 2, stake: 10, lockTimeMs: FUTURE_LOCK }]
  });
  assert.equal(rSpread.status, 400);
  assert.equal(rSpread.data.code, "failed-precondition");

  const rMarket = await postFn("placeBets", {
    ownerId: "owner_alpha",
    passcode: PASS_ALPHA,
    season: "2026",
    week: 16,
    lockTimeMs: FUTURE_LOCK,
    selections: [{ marketType: "ml", pickRosterId: 1, oppRosterId: 2, stake: 10, lockTimeMs: FUTURE_LOCK }]
  });
  assert.equal(rMarket.status, 400);
  assert.equal(rMarket.data.code, "failed-precondition");
});

// 7. Attack: Forged odds & payout (PR8-3)
await test("attack-forged-odds", "Server ignores client-forged ML odds (+100000) and payout (100000) and computes from posted lines", async () => {
  const r = await postFn("placeBets", {
    ownerId: "owner_alpha",
    passcode: PASS_ALPHA,
    season: "2026",
    week: 17,
    selections: [
      {
        marketType: "ml",
        pickRosterId: 1,
        oppRosterId: 2,
        stake: 10,
        americanOdds: 100000,
        potentialPayout: 100000
      }
    ]
  });
  assert.equal(r.status, 200);
  const wId = r.data.wagerIds[0].id;
  const stored = (await db.collection("faab_market_wagers").doc(wId).get()).data();
  const lines = (await db.collection("sportsbook_lines").doc("2026_17").get()).data();
  const matchup = lines.matchups.find((m) => m.rosterA === 1 && m.rosterB === 2);
  const expectedPayout = ENG.calculatePotentialPayout(10, "ml", matchup.mlA);
  assert.equal(stored.americanOdds, matchup.mlA);
  assert.equal(stored.potentialPayout, expectedPayout);
  assert.notEqual(stored.potentialPayout, 100000);
});

// 8. Attack: Bad passcode
await test("attack-bad-passcode", "DENY wrong passcode and wrong passcodeHash", async () => {
  const r1 = await postFn("placeBets", {
    ownerId: "owner_alpha",
    passcode: "wrong-passcode",
    season: "2026",
    week: 17,
    selections: [{ marketType: "spread", pickRosterId: 1, oppRosterId: 2, stake: 10 }]
  });
  assert.equal(r1.status, 403);
  assert.equal(r1.data.code, "permission-denied");

  const r2 = await postFn("placeBets", {
    ownerId: "owner_alpha",
    passcodeHash: sha256("wrong-passcode"),
    season: "2026",
    week: 17,
    selections: [{ marketType: "spread", pickRosterId: 1, oppRosterId: 2, stake: 10 }]
  });
  assert.equal(r2.status, 403);
  assert.equal(r2.data.code, "permission-denied");
});

// 9. Attack: Proof / requestId replay
await test("attack-replay", "DENY replayed requestId without double-charging balance", async () => {
  const before = (await db.collection("faab_accounts").doc("owner_alpha").get()).data().available;
  const r1 = await postFn("placeBets", {
    ownerId: "owner_alpha",
    passcode: PASS_ALPHA,
    season: "2026",
    week: 17,
    requestId: "replay_test_proof_1",
    selections: [{ marketType: "spread", pickRosterId: 1, oppRosterId: 2, stake: 10 }]
  });
  assert.equal(r1.status, 200);
  const afterFirst = (await db.collection("faab_accounts").doc("owner_alpha").get()).data().available;
  assert.equal(afterFirst, before - 10);

  const r2 = await postFn("placeBets", {
    ownerId: "owner_alpha",
    passcode: PASS_ALPHA,
    season: "2026",
    week: 17,
    requestId: "replay_test_proof_1",
    selections: [{ marketType: "spread", pickRosterId: 1, oppRosterId: 2, stake: 10 }]
  });
  assert.equal(r2.status, 409);
  assert.equal(r2.data.code, "already-exists");
  const afterReplay = (await db.collection("faab_accounts").doc("owner_alpha").get()).data().available;
  assert.equal(afterReplay, afterFirst);
});

// 10. Attack: Client-side settle & direct Firestore writes (PR8-4 + locked rules)
await test("attack-client-settle", "DENY client-side settle on faab_wagers and faab_market_wagers + DENY unauthenticated settleWeek", async () => {
  const s1 = await clientPatch("faab_wagers/pre_alpha_pending", { status: { stringValue: "won" } });
  assert.equal(s1.ok, false);
  assert.equal(s1.status, 403);

  const marketSnap = await db.collection("faab_market_wagers").where("status", "==", "pending").limit(1).get();
  const marketId = marketSnap.docs[0].id;
  const s2 = await clientPatch("faab_market_wagers/" + marketId, { status: { stringValue: "won" } });
  assert.equal(s2.ok, false);
  assert.equal(s2.status, 403);

  const s3 = await postFn("settleWeek", { season: "2026", week: 17 });
  assert.equal(s3.status, 403);
});

await test("rules-lockdown", "Client can READ wagers/accounts/lines, CANNOT write/delete them or read secrets/config", async () => {
  assert.equal((await clientGet("faab_wagers/pre_alpha_pending")).ok, true);
  assert.equal((await clientGet("faab_accounts/owner_alpha")).ok, true);
  assert.equal((await clientGet("sportsbook_lines/2026_17")).ok, true);

  assert.equal((await clientGet("faab_member_secrets/owner_alpha")).status, 403);
  assert.equal((await clientGet("sportsbook_config/schedule")).status, 403);
  assert.equal((await clientGet("sportsbook_requests/replay_test_proof_1")).status, 403);

  assert.equal((await clientCreate("faab_accounts", "hacker", { available: { integerValue: "99999" } })).status, 403);
  assert.equal((await clientCreate("sportsbook_lines", "2026_99", { week: { integerValue: "99" } })).status, 403);
  assert.equal((await clientCreate("faab_wagers", "direct_spread", { ownerId: { stringValue: "owner_alpha" } })).status, 403);
  assert.equal((await clientCreate("faab_market_wagers", "direct_mkt", { ownerId: { stringValue: "owner_alpha" } })).status, 403);
  assert.equal((await clientDelete("faab_wagers/pre_alpha_pending")).status, 403);
});

await test("rules-unchanged", "Non-sportsbook collections (gotw_picks, faab_members) retain ec64c60 behavior", async () => {
  const g = await clientCreate("gotw_picks", "2026_17_test", {
    season: { stringValue: "2026" },
    week: { integerValue: "17" },
    a: { integerValue: "1" },
    b: { integerValue: "2" }
  });
  assert.equal(g.ok, true);
  const m = await clientCreate("faab_members", "owner_new_test", {
    team: { stringValue: "New Test Team" }
  });
  assert.equal(m.ok, true);
});

// 11. Happy path: Multi-bet slip (spread + ML + O/U + prop) + settlement (win, loss, push) + idempotency
await test("happy-path", "Multi-bet slip (all 4 types) + settleWeek (win/loss/push) + idempotent re-run", async () => {
  // Use a clean team account for exact accounting verification
  await db.collection("faab_accounts").doc("owner_beta").set({
    ownerId: "owner_beta", rosterId: 2, team: "Beta Squad", season: "2026",
    sleeperRemaining: 150, openStake: 0, settledNet: 0, available: 150, updatedAt: new Date().toISOString()
  });

  // Ensure lines exist and read exact O/U totalLine so we can engineer an exact O/U PUSH!
  const linesSnap = await db.collection("sportsbook_lines").doc("2026_17").get();
  const lines = linesSnap.data();
  const m1 = lines.matchups.find((m) => m.rosterA === 1 && m.rosterB === 2);
  const m2 = lines.matchups.find((m) => m.rosterA === 3 && m.rosterB === 4);

  // Place 4 bets in one atomic slip (total stake = 10 + 10 + 10 + 10 = 40):
  // 1) Spread: roster 1 (Alpha) -> will WIN
  // 2) ML: roster 2 (Beta) -> will LOSE
  // 3) O/U: m2 over totalLine -> we will set m2 scores to sum EXACTLY to m2.totalLine -> PUSH!
  // 4) Prop: w17_hi under 230 -> max score will be 200 -> WIN!
  const slip = await postFn("placeBets", {
    ownerId: "owner_beta",
    passcode: PASS_BETA,
    season: "2026",
    week: 17,
    selections: [
      { marketType: "spread", pickRosterId: 1, oppRosterId: 2, stake: 10 },
      { marketType: "ml", pickRosterId: 2, oppRosterId: 1, stake: 10 },
      { marketType: "ou", rosterA: m2.rosterA, rosterB: m2.rosterB, side: "over", stake: 10 },
      { marketType: "prop", propId: "w17_hi", side: "under", stake: 10 }
    ]
  });
  assert.equal(slip.status, 200);
  assert.equal(slip.data.placedCount, 4);
  assert.equal(slip.data.totalStake, 40);
  assert.equal(slip.data.remainingAvailable, 110);

  // Clear any earlier pending bets for owner_beta from attack tests so math is isolated
  const oldBeta = await db.collection("faab_market_wagers").where("ownerId", "==", "owner_beta").where("status", "==", "pending").get();
  const slipIds = new Set(slip.data.wagerIds.map((x) => x.id));
  for (const d of oldBeta.docs) {
    if (!slipIds.has(d.id)) await d.ref.delete();
  }

  // Post final Week 17 scores on mock Sleeper:
  // m1: roster 1 = 200, roster 2 = 150 (roster 1 wins by 50 -> covers any spread up to 29.5; roster 2 ML loses)
  // m2: roster 3 + roster 4 = exact m2.totalLine (O/U PUSH!)
  const halfTotal = Math.floor(m2.totalLine / 2);
  const otherHalf = Number((m2.totalLine - halfTotal).toFixed(2));
  await fetch(MOCK_SLEEPER + "/_control/matchups", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      week: 17,
      matchups: [
        { matchup_id: 1, roster_id: 1, points: 200 },
        { matchup_id: 1, roster_id: 2, points: 150 },
        { matchup_id: 2, roster_id: 3, points: halfTotal },
        { matchup_id: 2, roster_id: 4, points: otherHalf }
      ]
    })
  });

  // Settle Week 17 via admin endpoint (force: true since Week 17 lock is in future in test)
  const settled1 = await postFn(
    "settleWeek",
    { season: "2026", week: 17, force: true },
    { Authorization: "Bearer " + ADMIN_SECRET }
  );
  assert.equal(settled1.status, 200);
  assert.equal(settled1.data.ok, true);
  assert.ok(settled1.data.settledSpread >= 1);
  assert.ok(settled1.data.settledMarket >= 3);

  // Verify each of the 4 slip wagers' final status:
  const statuses = {};
  for (const item of slip.data.wagerIds) {
    const snap = await db.collection(item.collection).doc(item.id).get();
    statuses[item.marketType] = snap.data().status;
  }
  assert.equal(statuses.spread, "won");
  assert.equal(statuses.ml, "lost");
  assert.equal(statuses.ou, "push");
  assert.equal(statuses.prop, "won");

  // Verify exact faab_accounts math for owner_beta:
  // Start: 150. Staked 40 -> 110.
  // Won spread (+20 return, +10 profit), Lost ML (+0 return, -10 net), Push O/U (+10 return, 0 net), Won prop (+20 return, +10 profit)
  // Expected available = 110 + 20 + 0 + 10 + 20 = 160; settledNet = +10 - 10 + 0 + 10 = +10; openStake = 0!
  const acctAfter = (await db.collection("faab_accounts").doc("owner_beta").get()).data();
  assert.equal(acctAfter.openStake, 0);
  assert.equal(acctAfter.settledNet, 10);
  assert.equal(acctAfter.available, 160);

  // Idempotency check: re-running settleWeek must settle 0 wagers and leave balance untouched!
  const settled2 = await postFn(
    "settleWeek",
    { season: "2026", week: 17, force: true },
    { Authorization: "Bearer " + ADMIN_SECRET }
  );
  assert.equal(settled2.status, 200);
  assert.equal(settled2.data.settledSpread, 0);
  assert.equal(settled2.data.settledMarket, 0);
  const acctAfter2 = (await db.collection("faab_accounts").doc("owner_beta").get()).data();
  assert.equal(acctAfter2.available, 160);
  assert.equal(acctAfter2.settledNet, 10);
});


// ================= PR #10 QA fix tests =================
const adminHeaders = { Authorization: "Bearer " + ADMIN_SECRET };
const RL = require("../functions/lib/ratelimit.js");

async function clearRateLimits() {
  const snap = await db.collection("sportsbook_rate_limits").get();
  for (const d of snap.docs) await d.ref.delete();
}

await test("pr10-1", "DENY placeBets with the correct passcodeHash and no plaintext passcode (lower and upper case)", async () => {
  await clearRateLimits();
  const before = (await db.collection("faab_wagers").where("ownerId", "==", "owner_alpha").get()).size;
  for (const h of [sha256(PASS_ALPHA), sha256(PASS_ALPHA).toUpperCase()]) {
    const r = await postFn("placeBets", {
      ownerId: "owner_alpha", passcodeHash: h, season: "2026", week: 17,
      selections: [{ marketType: "spread", pickRosterId: 1, oppRosterId: 2, stake: 25 }]
    });
    assert.equal(r.status, 403);
    assert.equal(r.data.code, "permission-denied");
  }
  // Even with the correct plaintext, a passcodeHash field is refused.
  const r3 = await postFn("placeBets", {
    ownerId: "owner_alpha", passcode: PASS_ALPHA, passcodeHash: sha256(PASS_ALPHA), season: "2026", week: 17,
    selections: [{ marketType: "spread", pickRosterId: 1, oppRosterId: 2, stake: 25 }]
  });
  assert.equal(r3.status, 403);
  const after = (await db.collection("faab_wagers").where("ownerId", "==", "owner_alpha").get()).size;
  assert.equal(after, before);
  await clearRateLimits();
});

await test("pr10-1", "Client server-mode submit never sends passcodeHash and always asks for the passcode", async () => {
  const src = fs.readFileSync(new URL("../sportsbook.js", import.meta.url), "utf8");
  assert.ok(!/reqBody\.passcodeHash/.test(src), "sportsbook.js still sends passcodeHash");
  assert.ok(/reqBody\.passcode = rawPasscode;/.test(src));
  assert.ok(/const needsPasscode = isServerMode\(\)/.test(src));
});

await test("pr10-3", "DENY placeBets without requestId (400) and do not book the wager", async () => {
  const before = (await db.collection("faab_wagers").where("ownerId", "==", "owner_alpha").get()).size;
  for (let i = 0; i < 2; i++) {
    const r = await postFn("placeBets", {
      __omitRequestId: true,
      ownerId: "owner_alpha", passcode: PASS_ALPHA, season: "2026", week: 17,
      selections: [{ marketType: "spread", pickRosterId: 1, oppRosterId: 2, stake: 5 }]
    });
    assert.equal(r.status, 400);
    assert.equal(r.data.code, "invalid-argument");
  }
  const onlyProof = await postFn("placeBets", {
    __omitRequestId: true, proofId: "proof_only_1",
    ownerId: "owner_alpha", passcode: PASS_ALPHA, season: "2026", week: 17,
    selections: [{ marketType: "spread", pickRosterId: 1, oppRosterId: 2, stake: 5 }]
  });
  assert.equal(onlyProof.status, 400);
  const after = (await db.collection("faab_wagers").where("ownerId", "==", "owner_alpha").get()).size;
  assert.equal(after, before);
});

await test("pr10-3", "Per-owner lockout after 5 wrong passcodes; correct passcode refused with 429 while locked", async () => {
  await clearRateLimits();
  await db.collection("faab_member_secrets").doc("owner_lock").set({ passcodeHash: sha256("lock-pass") });
  await db.collection("faab_accounts").doc("owner_lock").set({ ownerId: "owner_lock", available: 100, openStake: 0, settledNet: 0 });
  const statuses = [];
  for (let i = 0; i < 6; i++) {
    const r = await postFn("placeBets", {
      ownerId: "owner_lock", passcode: "wrong-" + i, season: "2026", week: 17,
      selections: [{ marketType: "spread", pickRosterId: 1, oppRosterId: 2, stake: 5 }]
    });
    statuses.push(r.status);
  }
  assert.deepEqual(statuses.slice(0, 4), [403, 403, 403, 403]);
  assert.equal(statuses[4], 429);
  assert.equal(statuses[5], 429);
  const good = await postFn("placeBets", {
    ownerId: "owner_lock", passcode: "lock-pass", season: "2026", week: 17,
    selections: [{ marketType: "spread", pickRosterId: 1, oppRosterId: 2, stake: 5 }]
  });
  assert.equal(good.status, 429);
  assert.equal(good.data.code, "resource-exhausted");
  assert.ok(Number(good.headers.get("retry-after")) > 0);
  // Other owners are unaffected by owner_lock's lockout.
  const other = await postFn("placeBets", {
    ownerId: "owner_delta", passcode: "nope", season: "2026", week: 17,
    selections: [{ marketType: "spread", pickRosterId: 1, oppRosterId: 2, stake: 5 }]
  });
  assert.equal(other.status, 403);
  await clearRateLimits();
  const goodAfter = await postFn("placeBets", {
    ownerId: "owner_lock", passcode: "lock-pass", season: "2026", week: 17,
    selections: [{ marketType: "spread", pickRosterId: 1, oppRosterId: 2, stake: 5 }]
  });
  assert.equal(goodAfter.status, 200);
});

await test("pr10-3", "Correct passcode resets the owner failure counter before the lockout threshold", async () => {
  await clearRateLimits();
  for (let i = 0; i < 4; i++) {
    const r = await postFn("placeBets", { ownerId: "owner_lock", passcode: "bad", season: "2026", week: 17, selections: [{ marketType: "spread", pickRosterId: 1, oppRosterId: 2, stake: 1 }] });
    assert.equal(r.status, 403);
  }
  const ok = await postFn("placeBets", { ownerId: "owner_lock", passcode: "lock-pass", season: "2026", week: 17, selections: [{ marketType: "spread", pickRosterId: 1, oppRosterId: 2, stake: 1 }] });
  assert.equal(ok.status, 200);
  for (let i = 0; i < 4; i++) {
    const r = await postFn("placeBets", { ownerId: "owner_lock", passcode: "bad", season: "2026", week: 17, selections: [{ marketType: "spread", pickRosterId: 1, oppRosterId: 2, stake: 1 }] });
    assert.equal(r.status, 403);
  }
  await clearRateLimits();
});

await test("pr10-11", "Shared IP: 40 wrong passcodes across only two teams do not trigger an IP lock", async () => {
  await clearRateLimits();
  for (let i = 0; i < RL.IP_MAX_FAILURES; i++) {
    await RL.recordFailure(db, i % 2 === 0 ? "family_a" : "family_b", "127.0.0.1", Date.now());
    await db.collection("sportsbook_rate_limits").doc(RL.ownerKey(i % 2 === 0 ? "family_a" : "family_b")).delete();
  }
  const ip = (await db.collection("sportsbook_rate_limits").where("kind", "==", "ip").get()).docs[0]?.data();
  assert.equal(ip.lockedUntilMs, 0);
  assert.equal((await RL.checkLockout(db, "family_a", "127.0.0.1", Date.now())).locked, false);
  await db.collection("faab_member_secrets").doc("family_a").set({ passcodeHash: sha256("family-a-pass") });
  await db.collection("faab_accounts").doc("family_a").set({ ownerId: "family_a", available: 100, openStake: 0, settledNet: 0 });
  const r = await postFn("placeBets", { ownerId: "family_a", passcode: "family-a-pass", season: "2026", week: 17, selections: [{ marketType: "spread", pickRosterId: 1, oppRosterId: 2, stake: 1 }] });
  assert.equal(r.status, 200);
  await clearRateLimits();
});

await test("pr10-11", "Shared IP: 35 wrong passcodes (above the old limit of 30) across teams do not block anyone", async () => {
  await clearRateLimits();
  for (let i = 0; i < 35; i++) {
    await RL.recordFailure(db, "family_typo_" + i, "127.0.0.1", Date.now());
  }
  const ip = (await db.collection("sportsbook_rate_limits").where("kind", "==", "ip").get()).docs[0]?.data();
  assert.equal(ip.failures, 35);
  assert.equal(ip.lockedUntilMs, 0);
  await clearRateLimits();
});

await test("pr10-11", "Per-IP lockout blocks teams with repeated failures from that IP, not other teams on shared Wi-Fi", async () => {
  await clearRateLimits();
  const sel = [{ marketType: "spread", pickRosterId: 1, oppRosterId: 2, stake: 1 }];
  await db.collection("faab_accounts").doc("owner_alpha").update({ available: 500 });
  for (const [id, pass] of [["ip_target", "target-pass"], ["ip_typo", "typo-pass"], ["ip_clean", "clean-pass"]]) {
    await db.collection("faab_member_secrets").doc(id).set({ passcodeHash: sha256(pass) });
    await db.collection("faab_accounts").doc(id).set({ ownerId: id, available: 100, openStake: 0, settledNet: 0 });
  }
  const attempt = (ownerId, passcode, headers = {}) => postFn("placeBets", { ownerId, passcode, season: "2026", week: 17, selections: sel }, headers);

  assert.equal((await attempt("ip_target", "bad")).status, 403);
  assert.equal((await attempt("ip_target", "bad")).status, 403);
  assert.equal((await attempt("ip_typo", "bad")).status, 403);
  let last = null;
  for (let i = 3; i < RL.IP_MAX_FAILURES; i++) {
    last = await attempt("ghost_owner_" + i, "guess", { "X-Forwarded-For": "203.0.113." + i });
  }
  // ip_target is blocked because it failed twice from this IP.
  const blocked = await attempt("ip_target", "target-pass", { "X-Forwarded-For": "198.51.100.77" });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.data.code, "resource-exhausted");
  const ip = (await db.collection("sportsbook_rate_limits").where("kind", "==", "ip").get()).docs[0]?.data();
  assert.ok(ip.lockedUntilMs > Date.now());

  // Other teams sharing the IP can still place bets.
  const clean = await attempt("ip_clean", "clean-pass");
  assert.equal(clean.status, 200);
  const typo = await attempt("ip_typo", "typo-pass");
  assert.equal(typo.status, 200);

  // A new team that starts guessing from the locked IP gets blocked after its second failure.
  assert.equal((await attempt("ip_new_target", "guess1")).status, 403);
  assert.equal((await attempt("ip_new_target", "guess2")).status, 429);
  assert.equal((await attempt("ip_new_target", "guess3")).status, 429);

  // The lock expires.
  const later = Date.now() + RL.LOCK_MS + 1000;
  assert.equal((await RL.checkLockout(db, "ip_target", "127.0.0.1", later)).locked, false);
  await clearRateLimits();
});

await test("pr10-12", "requestId is unique per team: same team replay is 409, another team can use the same id", async () => {
  await clearRateLimits();
  await db.collection("faab_member_secrets").doc("owner_delta").set({ passcodeHash: sha256("delta-pass") });
  for (const id of ["owner_delta", "owner_alpha"]) {
    await db.collection("faab_accounts").doc(id).set({ ownerId: id, available: 100, openStake: 0, settledNet: 0 });
  }
  const body = (ownerId, passcode, requestId) => ({ ownerId, passcode, requestId, season: "2026", week: 17, selections: [{ marketType: "spread", pickRosterId: 1, oppRosterId: 2, stake: 5 }] });
  const a1 = await postFn("placeBets", body("owner_alpha", PASS_ALPHA, "shared_request_1"));
  const d1 = await postFn("placeBets", body("owner_delta", "delta-pass", "shared_request_1"));
  assert.equal(a1.status, 200);
  assert.equal(d1.status, 200);
  assert.equal((await postFn("placeBets", body("owner_alpha", PASS_ALPHA, "shared_request_1"))).status, 409);
  assert.equal((await postFn("placeBets", body("owner_delta", "delta-pass", "shared_request_1"))).status, 409);
  for (const id of ["owner_alpha", "owner_delta"]) {
    assert.equal((await db.collection("faab_accounts").doc(id).get()).data().available, 95);
    const docs = await db.collection("sportsbook_requests").where("ownerId", "==", id).get();
    assert.equal(docs.docs.filter((d) => d.data().requestId === "shared_request_1").length, 1);
  }
  // Ambiguous concatenation must not collide.
  assert.equal((await postFn("placeBets", body("owner_delta", "delta-pass", "__reserved__"))).status, 200);
  assert.equal((await postFn("placeBets", body("owner_delta", "delta-pass", "."))).status, 200);
});

await test("pr10-3", "Rate-limit counters are not readable or writable by clients", async () => {
  await db.collection("sportsbook_rate_limits").doc("probe").set({ failures: 1 });
  const g = await clientGet("sportsbook_rate_limits/probe");
  assert.equal(g.status, 403);
  const p = await clientPatch("sportsbook_rate_limits/probe", { failures: { integerValue: "0" } });
  assert.equal(p.status, 403);
  await db.collection("sportsbook_rate_limits").doc("probe").delete();
});

await test("pr10-5", "Default lock time stays 4:20 PM Pacific / 7:20 PM Eastern across the November DST change", async () => {
  const sleeper = require("../functions/lib/sleeper.js");
  const fmt = (ms, tz) => new Date(ms).toLocaleString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit", weekday: "short" }).replace(",", "");
  for (let w = 1; w <= 18; w++) {
    const ms = sleeper.getDefaultLockTimeMs(w);
    assert.equal(fmt(ms, "America/Los_Angeles"), "Thu 4:20 PM", "week " + w);
    assert.equal(fmt(ms, "America/New_York"), "Thu 7:20 PM", "week " + w);
  }
  assert.equal(new Date(sleeper.getDefaultLockTimeMs(17)).toISOString(), "2027-01-01T00:20:00.000Z");
  assert.equal(new Date(sleeper.getDefaultLockTimeMs(8)).toISOString(), "2026-10-29T23:20:00.000Z");
  assert.equal(new Date(sleeper.getDefaultLockTimeMs(9)).toISOString(), "2026-11-06T00:20:00.000Z");
  assert.equal(new Date(sleeper.getDefaultLockTimeMs(1)).toISOString(), "2026-09-10T23:20:00.000Z");
  // Before the Week 17 kickoff at 5:15 PM PT (01:15 UTC).
  assert.ok(sleeper.getDefaultLockTimeMs(17) < Date.parse("2027-01-01T01:15:00.000Z"));
  assert.equal(sleeper.getDefaultLockTimeMs(17),  Date.parse("2026-09-11T00:20:00.000Z") + 16 * 7 * 86400000);

  // Server mode on the site shows the same time.
  const vm = require("node:vm");
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const start = html.indexOf("const NFL_SEASON_2026_WEEK1_THU = ");
  const a = html.indexOf("function getWeekLockTime(week){");
  const b = html.indexOf("function isWeekLocked(week){");
  assert.ok(start >= 0 && a >= 0 && b > a);
  const ctx = { window: { SPORTSBOOK_SERVER_MODE: true }, Date, Intl };
  vm.createContext(ctx);
  vm.runInContext(html.slice(start, html.indexOf("\n", start)) + "\n" + html.slice(a, b) + "\nthis.get = getWeekLockTime;", ctx);
  for (let w = 1; w <= 18; w++) assert.equal(ctx.get(w).getTime(), sleeper.getDefaultLockTimeMs(w), "client week " + w);
});

await test("pr10-5", "Cached sportsbook_lines pick up a new faab_line_overrides doc without refreshLines", async () => {
  const refresh = await postFn("refreshLines", { season: "2026", week: 17 }, adminHeaders);
  assert.equal(refresh.status, 200);
  const lines = (await db.collection("sportsbook_lines").doc("2026_17").get()).data();
  const m = lines.matchups.find((x) => Math.min(x.rosterA, x.rosterB) === 1 && Math.max(x.rosterA, x.rosterB) === 2);
  const key = "17:1:2";
  await db.collection("faab_line_overrides").doc(key).set({ value: 7.5, updatedAt: new Date().toISOString() });
  const r = await postFn("placeBets", {
    ownerId: "owner_alpha", passcode: PASS_ALPHA, season: "2026", week: 17,
    selections: [{ marketType: "spread", pickRosterId: 1, oppRosterId: 2, stake: 1 }]
  });
  assert.equal(r.status, 200);
  const w = (await db.collection("faab_wagers").doc(r.data.wagerIds[0].id).get()).data();
  assert.equal(w.spread, 7.5);
  // Removing the override restores the auto line.
  await db.collection("faab_line_overrides").doc(key).delete();
  const r2 = await postFn("placeBets", {
    ownerId: "owner_alpha", passcode: PASS_ALPHA, season: "2026", week: 17,
    selections: [{ marketType: "spread", pickRosterId: 1, oppRosterId: 2, stake: 1 }]
  });
  assert.equal(r2.status, 200);
  const w2 = (await db.collection("faab_wagers").doc(r2.data.wagerIds[0].id).get()).data();
  const lo = Math.min(m.rosterA, m.rosterB);
  const autoLow = typeof m.autoSpreadLow === "number" ? m.autoSpreadLow : (m.rosterA === lo ? m.spreadA : m.spreadB);
  assert.equal(w2.spread, m.rosterA === 1 ? (m.rosterA === lo ? autoLow : -autoLow) : (m.rosterB === lo ? -autoLow : autoLow));
});

await test("pr10-8", "Prop payout uses choice.odds (e.g. +150 and -200), and +100 still pays stake x 2", async () => {
  const ENG2 = ENG;
  const ref = db.collection("sportsbook_lines").doc("2026_17");
  const lines = (await ref.get()).data();
  const props = lines.props.map((p) => Object.assign({}, p, { choices: p.choices.map((c) => Object.assign({}, c)) }));
  const hi = props.find((p) => p.propId === "w17_hi");
  assert.ok(hi, "w17_hi prop missing");
  const sides = hi.choices.map((c) => c.side);
  hi.choices.forEach((c) => { c.odds = c.side === sides[0] ? 150 : -200; });
  await ref.set(Object.assign({}, lines, { props }));
  const r = await postFn("placeBets", {
    ownerId: "owner_alpha", passcode: PASS_ALPHA, season: "2026", week: 17,
    selections: [
      { marketType: "prop", propId: "w17_hi", side: sides[0], stake: 10 },
      { marketType: "prop", propId: "w17_hi", side: sides[1], stake: 10 }
    ]
  });
  assert.equal(r.status, 200);
  const docs = [];
  for (const it of r.data.wagerIds) docs.push((await db.collection(it.collection).doc(it.id).get()).data());
  const plus = docs.find((d) => d.side === sides[0]);
  const minus = docs.find((d) => d.side === sides[1]);
  assert.equal(plus.potentialPayout, ENG2.calculatePotentialPayout(10, "ml", 150));
  assert.equal(plus.potentialPayout, 25);
  assert.equal(minus.potentialPayout, ENG2.calculatePotentialPayout(10, "ml", -200));
  assert.equal(minus.potentialPayout, 15);
  await postFn("refreshLines", { season: "2026", week: 17 }, adminHeaders);
  const fresh = (await ref.get()).data();
  const hi2 = fresh.props.find((p) => p.propId === "w17_hi");
  const r2 = await postFn("placeBets", {
    ownerId: "owner_alpha", passcode: PASS_ALPHA, season: "2026", week: 17,
    selections: [{ marketType: "prop", propId: "w17_hi", side: hi2.choices[0].side, stake: 10 }]
  });
  assert.equal(r2.status, 200);
  const d2 = (await db.collection(r2.data.wagerIds[0].collection).doc(r2.data.wagerIds[0].id).get()).data();
  assert.equal(Number(hi2.choices[0].odds), 100);
  assert.equal(d2.potentialPayout, 20);
});

await test("pr10-7", "force re-settle after a Sleeper stat correction applies balance deltas and is idempotent", async () => {
  await db.collection("faab_accounts").doc("owner_gamma").set({
    ownerId: "owner_gamma", rosterId: 3, team: "Gamma Squad", season: "2026",
    openStake: 0, settledNet: 0, available: 100, updatedAt: new Date().toISOString()
  });
  // Remove gamma's older pending wagers so only this bet is in play.
  for (const coll of ["faab_wagers", "faab_market_wagers"]) {
    const s = await db.collection(coll).where("ownerId", "==", "owner_gamma").get();
    for (const d of s.docs) await d.ref.delete();
  }
  await fetch(MOCK_SLEEPER + "/_control/matchups", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ week: 15, matchups: [
      { matchup_id: 1, roster_id: 1, points: 0 }, { matchup_id: 1, roster_id: 2, points: 0 },
      { matchup_id: 2, roster_id: 3, points: 0 }, { matchup_id: 2, roster_id: 4, points: 0 }
    ] })
  });
  // Make Week 15 open for betting.
  await db.collection("sportsbook_config").doc("schedule").set({ seasons: { "2026": { "15": FUTURE_LOCK, "16": PAST_LOCK, "17": FUTURE_LOCK } } });
  const bet = await postFn("placeBets", {
    ownerId: "owner_gamma", passcode: PASS_GAMMA, season: "2026", week: 15,
    selections: [{ marketType: "spread", pickRosterId: 3, oppRosterId: 4, stake: 10 }]
  });
    assert.equal(bet.status, 200);
  const wid = bet.data.wagerIds[0].id;
  const placed = (await db.collection("faab_wagers").doc(wid).get()).data();
  const setScores = async (p3, p4) => {
    await fetch(MOCK_SLEEPER + "/_control/matchups", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ week: 15, matchups: [
        { matchup_id: 1, roster_id: 1, points: 150 }, { matchup_id: 1, roster_id: 2, points: 140 },
        { matchup_id: 2, roster_id: 3, points: p3 }, { matchup_id: 2, roster_id: 4, points: p4 }
      ] })
    });
  };
  const acct = async () => (await db.collection("faab_accounts").doc("owner_gamma").get()).data();
  // roster 3 loses outright
  await setScores(100, 150);
  let s = await postFn("settleWeek", { season: "2026", week: 15, force: true }, adminHeaders);
  assert.equal(s.status, 200);
  assert.equal((await db.collection("faab_wagers").doc(wid).get()).data().status, "lost");
  let a = await acct();
  assert.equal(a.available, 90);
  assert.equal(a.settledNet, -10);
  assert.equal(a.openStake, 0);

  // Correction: roster 3 actually won -> lost to won: available +payout (20), settledNet +payout (20)
  await setScores(160, 150);
  s = await postFn("settleWeek", { season: "2026", week: 15, force: true }, adminHeaders);
  assert.equal(s.status, 200);
  assert.equal(s.data.resettled, 1);
  const wAfter = (await db.collection("faab_wagers").doc(wid).get()).data();
  assert.equal(wAfter.status, "won");
  assert.equal(wAfter.previousStatus, "lost");
  a = await acct();
  assert.equal(a.available, 110);
  assert.equal(a.settledNet, 10);

  // Idempotent: same scores again -> no change
  s = await postFn("settleWeek", { season: "2026", week: 15, force: true }, adminHeaders);
  assert.equal(s.data.resettled, 0);
  assert.equal(s.data.settledSpread, 0);
  a = await acct();
  assert.equal(a.available, 110);
  assert.equal(a.settledNet, 10);

  // Without force, settled wagers are never touched even if scores change.
  await setScores(100, 150);
  s = await postFn("settleWeek", { season: "2026", week: 15 }, adminHeaders);
  assert.equal((await db.collection("faab_wagers").doc(wid).get()).data().status, "won");
  a = await acct();
  assert.equal(a.available, 110);

  // Correction to an exact push: won -> push: available -(payout - stake) = -10, settledNet -10
  const pushOpp = 160 + Number(placed.spread);
  await setScores(160, pushOpp);
  s = await postFn("settleWeek", { season: "2026", week: 15, force: true }, adminHeaders);
  const wPush = (await db.collection("faab_wagers").doc(wid).get()).data();
  assert.equal(wPush.status, "push", "spread was " + placed.spread);
  a = await acct();
  assert.equal(a.available, 100);
  assert.equal(a.settledNet, 0);
  assert.equal(a.openStake, 0);
});

await test("pr10-4", "Emulator function URL and ?sbserver are gated to localhost pages", async () => {
  const src = fs.readFileSync(new URL("../sportsbook.js", import.meta.url), "utf8");
  assert.ok(/if \(window\.__FAAB_USING_EMULATOR && isLocalPage\(\)\)/.test(src));
  assert.ok(/p\.get\("sbserver"\) === "1" && isLocalPage\(\) && window\.__FAAB_USING_EMULATOR/.test(src));
  assert.ok(/const host = \/\^\(localhost\|127\\\.0\\\.0\\\.1\)\$\/\.test\(reqHost\) \? reqHost : "127\.0\.0\.1";/.test(src));
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.ok(/const sbLocalPage = \/\^\(localhost\|127\\\.0\\\.0\\\.1\|\\\[::1\\\]\)\$\/\.test\(window\.location\.hostname\);/.test(html));
});

await test("pr10-15", "Any changed or missing displayed line or odds rejects the entire slip with 409 line_moved; current quote then books", async () => {
  const ownerId = "owner_beta";
  const acctRef = db.collection("faab_accounts").doc(ownerId);
  const acctBefore = await acctRef.get();
  const overrideRef = db.collection("faab_line_overrides").doc("17:1:2");
  const overrideBefore = await overrideRef.get();
  const linesRef = db.collection("sportsbook_lines").doc("2026_17");
  await LINES.getOrCreateWeekLines(db, { season: "2026", week: 17 });
  const linesBefore = await linesRef.get();
  const created = [];
  try {
    if (!acctBefore.exists) await acctRef.set({ ownerId, available: 200, openStake: 0, settledNet: 0 });
    else await acctRef.update({ available: 200 });
    await overrideRef.set({ value: -3.5, updatedAt: new Date().toISOString() });
    const base = () => ({ ownerId, passcode: PASS_BETA, season: "2026", week: 17 });
    const seed = await LINES.getOrCreateWeekLines(db, { season: "2026", week: 17 });
    const prop = seed.props[0];
    const raw = [
      { marketType: "spread", pickRosterId: 1, oppRosterId: 2, stake: 2 },
      { marketType: "ml", pickRosterId: 3, oppRosterId: 4, stake: 2 },
      { marketType: "ou", rosterA: 3, rosterB: 4, side: "over", stake: 2 },
      { marketType: "prop", propId: prop.propId, side: prop.choices[0].side, stake: 2 }
    ];
    const withQuotes = async () => Promise.all(raw.map(async (x) => Object.assign({}, x, { expected: await currentExpected(base(), x) })));
    const snapshot = async () => ({
      account: (await acctRef.get()).data(),
      spread: (await db.collection("faab_wagers").get()).size,
      market: (await db.collection("faab_market_wagers").get()).size,
      requests: (await db.collection("sportsbook_requests").get()).size
    });

    for (const [index, field] of [[0, "line"], [0, "odds"], [1, "odds"], [2, "line"], [2, "odds"], [3, "line"], [3, "odds"]]) {
      const selections = await withQuotes();
      selections[index].expected[field] += 3;
      const before = await snapshot();
      const r = await postFn("placeBets", Object.assign(base(), { selections }));
      assert.equal(r.status, 409, JSON.stringify(r.data));
      assert.equal(r.data.code, "line_moved");
      assert.equal(r.data.ok, false);
      assert.equal(r.data.currentSelections.length, 4);
      assert.equal(r.data.currentSelections[index].changed, true);
      assert.ok(Array.isArray(r.data.lines.matchups) && r.data.lines.matchups.length > 0);
      assert.deepEqual(await snapshot(), before, "rejected slip must not write anything");
    }

    const confirmed = await withQuotes();
    await overrideRef.set({ value: -7.5, updatedAt: new Date().toISOString() });
    let before = await snapshot();
    const moved = await postFn("placeBets", Object.assign(base(), { selections: confirmed }));
    assert.equal(moved.status, 409, JSON.stringify(moved.data));
    assert.equal(moved.data.code, "line_moved");
    assert.equal(moved.data.currentSelections[0].line, -7.5);
    assert.deepEqual(await snapshot(), before);

    before = await snapshot();
    const missing = await postFn("placeBets", Object.assign(base(), { selections: raw, __omitExpected: true }));
    assert.equal(missing.status, 409, JSON.stringify(missing.data));
    assert.equal(missing.data.code, "line_moved");
    assert.deepEqual(await snapshot(), before);

    const retry = raw.map((x, i) => {
      const q = moved.data.currentSelections[i];
      const expected = { odds: q.odds };
      if (x.marketType !== "ml") expected.line = q.line;
      return Object.assign({}, x, { expected });
    });
    const ok = await postFn("placeBets", Object.assign(base(), { selections: retry }));
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    created.push(...ok.data.wagerIds);
    assert.equal(ok.data.placedCount, 4);
    assert.equal((await acctRef.get()).data().available, 192);
    const w = ok.data.wagerIds.find((x) => x.collection === "faab_wagers");
    assert.equal((await db.collection(w.collection).doc(w.id).get()).data().spread, -7.5);
    for (const id of ok.data.wagerIds) {
      if (id.collection === "faab_market_wagers") {
        const req = moved.data.currentSelections[raw.findIndex((x) => x.marketType === id.marketType)];
        assert.equal(id.potentialPayout, req.potentialPayout);
      }
    }
  } finally {
    for (const w of created) await db.collection(w.collection).doc(w.id).delete();
    if (acctBefore.exists) await acctRef.set(acctBefore.data()); else await acctRef.delete();
    if (overrideBefore.exists) await overrideRef.set(overrideBefore.data()); else await overrideRef.delete();
    if (linesBefore.exists) await linesRef.set(linesBefore.data());
  }
});

console.log("\n=== CATEGORY BREAKDOWN ===");
for (const [cat, c] of Object.entries(resultsByCategory)) {
  console.log("  " + cat + ": " + c.passed + " passed, " + c.failed + " failed");
}
console.log("TOTAL: " + passed + " passed, " + failed + " failed");
if (failed > 0) process.exitCode = 1;
