import fs from "node:fs";
import crypto from "node:crypto";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { doc, setDoc, updateDoc, deleteDoc, writeBatch } from "firebase/firestore";
// Tests the archived draft market rules only (NOT DEPLOYED – failed QA PR8-1..4).
const rules = fs.readFileSync(new URL("../firestore.rules.draft-markets", import.meta.url), "utf8");
const hash = (s) => crypto.createHash("sha256").update(s).digest("hex");
const OWNER_A = "owner_bills", OWNER_B = "owner_nando";
const PASS_A = hash("secretA"), PASS_B = hash("secretB");
const FUTURE_LOCK = Date.now() + 3600 * 1000 * 24;
const PAST_LOCK = Date.now() - 60 * 1000;
let passed = 0, failed = 0;
async function runTest(name, fn) {
  try { await fn(); passed++; console.log("  PASS:", name); }
  catch (err) { failed++; console.error("  FAIL:", name, err.message); }
}
const testEnv = await initializeTestEnvironment({ projectId: "nut-league-faab-test", firestore: { host: "127.0.0.1", port: 8080, rules } });
try {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "faab_members", OWNER_A), { team: "Contenders in Theory" });
    await setDoc(doc(db, "faab_member_secrets", OWNER_A), { passcodeHash: PASS_A });
    await setDoc(doc(db, "faab_balances", OWNER_A), { available: 940 });
    await setDoc(doc(db, "faab_members", OWNER_B), { team: "THE NANDOLORIAN" });
    await setDoc(doc(db, "faab_member_secrets", OWNER_B), { passcodeHash: PASS_B });
    await setDoc(doc(db, "faab_balances", OWNER_B), { available: 100 });
    await setDoc(doc(db, "faab_wagers", "existing_w17_spread"), { ownerId: OWNER_A, season: "2026", week: 17, pickRosterId: 5, pickTeamName: "Lickety Splitz Squad", oppRosterId: 9, oppTeamName: "The Many-Faced Squad", spread: -0.5, amount: 10, potentialPayout: 20, status: "pending", placedAt: new Date().toISOString(), proofId: "old_proof_1" });
    await setDoc(doc(db, "faab_write_proofs", "old_proof_1"), { ownerId: OWNER_A, passcodeHash: PASS_A });
    await setDoc(doc(db, "faab_market_wagers", "settled_ml_1"), { ownerId: OWNER_A, season: "2026", week: 16, marketType: "ml", pickRosterId: 5, oppRosterId: 4, americanOdds: 150, pickLabel: "Lickety Splitz Squad ML (+150)", side: "b", amount: 10, potentialPayout: 25, lockTimeMs: PAST_LOCK, status: "won", placedAt: new Date().toISOString(), settledAt: new Date().toISOString(), proofId: "old_proof_2" });
  });
  const db = testEnv.unauthenticatedContext().firestore();
  console.log("=== Firestore Emulator Rules Tests ===");
  await runTest("ALLOW: valid ML wager with fresh proof before lock & within balance", async () => {
    const b = writeBatch(db);
    b.set(doc(db, "faab_write_proofs", "p_ml_1"), { ownerId: OWNER_A, passcodeHash: PASS_A });
    b.set(doc(db, "faab_market_wagers", "ml_1"), { ownerId: OWNER_A, season: "2026", week: 17, marketType: "ml", pickRosterId: 5, oppRosterId: 9, americanOdds: -102, pickLabel: "Lickety Splitz Squad ML (-102)", side: "a", amount: 20, potentialPayout: 40, lockTimeMs: FUTURE_LOCK, status: "pending", placedAt: new Date().toISOString(), proofId: "p_ml_1" });
    await assertSucceeds(b.commit());
  });
  await runTest("ALLOW: atomic multi-bet slip (faab_wagers spread + O/U + prop)", async () => {
    const b = writeBatch(db);
    b.set(doc(db, "faab_write_proofs", "p_multi_1"), { ownerId: OWNER_A, passcodeHash: PASS_A });
    b.set(doc(db, "faab_wagers", "spread_multi_1"), { ownerId: OWNER_A, season: "2026", week: 17, pickRosterId: 5, pickTeamName: "Lickety Splitz Squad", oppRosterId: 9, oppTeamName: "The Many-Faced Squad", spread: -0.5, amount: 15, potentialPayout: 30, status: "pending", placedAt: new Date().toISOString(), proofId: "p_multi_1" });
    b.set(doc(db, "faab_write_proofs", "p_multi_2"), { ownerId: OWNER_A, passcodeHash: PASS_A });
    b.set(doc(db, "faab_market_wagers", "ou_multi_1"), { ownerId: OWNER_A, season: "2026", week: 17, marketType: "ou", rosterA: 5, rosterB: 9, totalLine: 380.0, pickLabel: "Over 380.0", side: "over", amount: 25, potentialPayout: 50, lockTimeMs: FUTURE_LOCK, status: "pending", placedAt: new Date().toISOString(), proofId: "p_multi_2" });
    b.set(doc(db, "faab_write_proofs", "p_multi_3"), { ownerId: OWNER_A, passcodeHash: PASS_A });
    b.set(doc(db, "faab_market_wagers", "prop_multi_1"), { ownerId: OWNER_A, season: "2026", week: 17, marketType: "prop", propId: "w17_hi", propKind: "hi", propQuestion: "Will Week 17 high scorer top 230?", pickLabel: "Over 230", side: "over", amount: 10, potentialPayout: 20, lockTimeMs: FUTURE_LOCK, status: "pending", placedAt: new Date().toISOString(), proofId: "p_multi_3" });
    await assertSucceeds(b.commit());
  });
  await runTest("ALLOW: settle pending faab_market_wagers doc", async () => {
    await assertSucceeds(updateDoc(doc(db, "faab_market_wagers", "ml_1"), { status: "won", settledAt: new Date().toISOString(), finalPickScore: 197.56, finalOppScore: 187.42, finalMetric: 10.14, resultSummary: "197.56-187.42" }));
  });
  await runTest("DENY: edit amount on existing faab_wagers doc", async () => {
    await assertFails(updateDoc(doc(db, "faab_wagers", "existing_w17_spread"), { amount: 999 }));
  });
  await runTest("DENY: delete existing faab_wagers doc", async () => {
    await assertFails(deleteDoc(doc(db, "faab_wagers", "existing_w17_spread")));
  });
  await runTest("DENY: bet after lockTimeMs (request.time >= lockTimeMs)", async () => {
    const b = writeBatch(db);
    b.set(doc(db, "faab_write_proofs", "p_late_1"), { ownerId: OWNER_A, passcodeHash: PASS_A });
    b.set(doc(db, "faab_market_wagers", "late_1"), { ownerId: OWNER_A, season: "2026", week: 16, marketType: "ou", rosterA: 5, rosterB: 9, totalLine: 380.0, pickLabel: "Over 380.0", side: "over", amount: 10, potentialPayout: 20, lockTimeMs: PAST_LOCK, status: "pending", placedAt: new Date().toISOString(), proofId: "p_late_1" });
    await assertFails(b.commit());
  });
  await runTest("DENY: bet over team faab_balances available (150 > 100)", async () => {
    const b = writeBatch(db);
    b.set(doc(db, "faab_write_proofs", "p_over_1"), { ownerId: OWNER_B, passcodeHash: PASS_B });
    b.set(doc(db, "faab_market_wagers", "over_1"), { ownerId: OWNER_B, season: "2026", week: 17, marketType: "ou", rosterA: 5, rosterB: 9, totalLine: 380.0, pickLabel: "Over 380.0", side: "over", amount: 150, potentialPayout: 300, lockTimeMs: FUTURE_LOCK, status: "pending", placedAt: new Date().toISOString(), proofId: "p_over_1" });
    await assertFails(b.commit());
  });
  await runTest("DENY: non-integer stake (10.5)", async () => {
    const b = writeBatch(db);
    b.set(doc(db, "faab_write_proofs", "p_float_1"), { ownerId: OWNER_A, passcodeHash: PASS_A });
    b.set(doc(db, "faab_market_wagers", "float_1"), { ownerId: OWNER_A, season: "2026", week: 17, marketType: "ou", rosterA: 5, rosterB: 9, totalLine: 380.0, pickLabel: "Over 380.0", side: "over", amount: 10.5, potentialPayout: 21, lockTimeMs: FUTURE_LOCK, status: "pending", placedAt: new Date().toISOString(), proofId: "p_float_1" });
    await assertFails(b.commit());
  });
  await runTest("DENY: forge another team with wrong passcode", async () => {
    const b = writeBatch(db);
    b.set(doc(db, "faab_write_proofs", "p_forge_1"), { ownerId: OWNER_B, passcodeHash: PASS_A });
    b.set(doc(db, "faab_market_wagers", "forge_1"), { ownerId: OWNER_B, season: "2026", week: 17, marketType: "prop", propId: "w17_hi", propKind: "hi", propQuestion: "High scorer?", pickLabel: "Over 230", side: "over", amount: 10, potentialPayout: 20, lockTimeMs: FUTURE_LOCK, status: "pending", placedAt: new Date().toISOString(), proofId: "p_forge_1" });
    await assertFails(b.commit());
  });
  await runTest("DENY: replay an already-used proofId", async () => {
    await assertFails(setDoc(doc(db, "faab_market_wagers", "replay_1"), { ownerId: OWNER_A, season: "2026", week: 17, marketType: "prop", propId: "w17_hi", propKind: "hi", propQuestion: "High scorer?", pickLabel: "Over 230", side: "over", amount: 10, potentialPayout: 20, lockTimeMs: FUTURE_LOCK, status: "pending", placedAt: new Date().toISOString(), proofId: "old_proof_1" }));
  });
  await runTest("DENY: modify an already-settled faab_market_wagers doc", async () => {
    await assertFails(updateDoc(doc(db, "faab_market_wagers", "settled_ml_1"), { status: "lost" }));
  });
  await runTest("DENY: modify amount on pending faab_market_wagers doc", async () => {
    await assertFails(updateDoc(doc(db, "faab_market_wagers", "ou_multi_1"), { amount: 500 }));
  });
  await runTest("DENY: delete faab_market_wagers doc", async () => {
    await assertFails(deleteDoc(doc(db, "faab_market_wagers", "ou_multi_1")));
  });
  await runTest("DENY: invalid marketType (parlay)", async () => {
    const b = writeBatch(db);
    b.set(doc(db, "faab_write_proofs", "p_badtype"), { ownerId: OWNER_A, passcodeHash: PASS_A });
    b.set(doc(db, "faab_market_wagers", "badtype_1"), { ownerId: OWNER_A, season: "2026", week: 17, marketType: "parlay", pickLabel: "Parlay", side: "a", amount: 10, potentialPayout: 40, lockTimeMs: FUTURE_LOCK, status: "pending", placedAt: new Date().toISOString(), proofId: "p_badtype" });
    await assertFails(b.commit());
  });
  await runTest("DENY: invalid ML American odds (+50)", async () => {
    const b = writeBatch(db);
    b.set(doc(db, "faab_write_proofs", "p_badodds"), { ownerId: OWNER_A, passcodeHash: PASS_A });
    b.set(doc(db, "faab_market_wagers", "badodds_1"), { ownerId: OWNER_A, season: "2026", week: 17, marketType: "ml", pickRosterId: 5, oppRosterId: 9, americanOdds: 50, pickLabel: "Bad odds", side: "a", amount: 10, potentialPayout: 15, lockTimeMs: FUTURE_LOCK, status: "pending", placedAt: new Date().toISOString(), proofId: "p_badodds" });
    await assertFails(b.commit());
  });
  console.log("\nRULES TEST SUMMARY: " + passed + " passed, " + failed + " failed");
  if (failed > 0) process.exitCode = 1;
} finally { await testEnv.cleanup(); }