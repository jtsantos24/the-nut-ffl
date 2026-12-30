import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
await import("../sportsbook-engine.js"); const eng = globalThis.NutSportsbookEngine;
let passed = 0;
function test(name, fn) { fn(); passed++; console.log("  PASS:", name); }
console.log("=== Sportsbook Engine Unit Tests ===");
test("normalCdf accuracy at key z-scores", () => {
  assert.ok(Math.abs(eng.normalCdf(0) - 0.5) < 1e-6);
  assert.ok(Math.abs(eng.normalCdf(1) - 0.8413447) < 1e-5);
  assert.ok(Math.abs(eng.normalCdf(-1) - 0.1586553) < 1e-5);
  assert.ok(Math.abs(eng.normalCdf(1.96) - 0.9750021) < 1e-5);
});
test("winProbFromSpread symmetry & monotonic favorite probability", () => {
  const pFav = eng.winProbFromSpread(-10.5);
  const pDog = eng.winProbFromSpread(10.5);
  assert.ok(pFav > 0.5 && pDog < 0.5);
  assert.ok(Math.abs(pFav + pDog - 1.0) < 1e-9);
  assert.ok(eng.winProbFromSpread(-29.5) > eng.winProbFromSpread(-10.5));
});
test("probToAmericanOdds zero-vig fair odds", () => {
  assert.equal(eng.probToAmericanOdds(0.5, 0), 100);
  assert.equal(eng.probToAmericanOdds(0.6, 0), -150);
  assert.equal(eng.probToAmericanOdds(0.4, 0), 150);
  assert.equal(eng.probToAmericanOdds(0.75, 0), -300);
  assert.equal(eng.probToAmericanOdds(0.25, 0), 300);
});
test("calculatePotentialPayout for spread, O/U, prop, ML fav & ML dog", () => {
  assert.equal(eng.calculatePotentialPayout(25, "spread"), 50);
  assert.equal(eng.calculatePotentialPayout(25, "ou"), 50);
  assert.equal(eng.calculatePotentialPayout(25, "prop"), 50);
  assert.equal(eng.calculatePotentialPayout(20, "ml", 250), 70);
  assert.equal(eng.calculatePotentialPayout(20, "ml", -200), 30);
  assert.equal(eng.calculatePotentialPayout(1, "ml", -1000), 2);
});
test("computeGameTotal rounds to nearest 0.5", () => {
  assert.equal(eng.computeGameTotal(190.31, 189.77), 380.0);
  assert.equal(eng.computeGameTotal(166.04, 199.03), 365.0);
  assert.equal(eng.computeGameTotal(138.49, 158.42), 297.0);
  assert.equal(eng.computeGameTotal(142.87, 165.37), 308.0);
  assert.equal(eng.computeGameTotal(150.2, 150.2), 300.5);
});
const week16Pairs = [
  { a: 2, b: 9, aPoints: 149.92, bPoints: 204.54 },
  { a: 4, b: 5, aPoints: 187.42, bPoints: 197.56 },
  { a: 1, b: 8, aPoints: 172.83, bPoints: 182.12 },
  { a: 6, b: 12, aPoints: 148.97, bPoints: 205.88 },
  { a: 3, b: 7, aPoints: 157.25, bPoints: 145.58 },
  { a: 10, b: 11, aPoints: 203.58, bPoints: 118.02 }
];
test("Week 16 ML settlement: favorite loss, underdog win, and tie push", () => {
  assert.equal(eng.evaluateMarketWager({ status: "pending", marketType: "ml", pickRosterId: 5, oppRosterId: 4 }, week16Pairs).status, "won");
  assert.equal(eng.evaluateMarketWager({ status: "pending", marketType: "ml", pickRosterId: 4, oppRosterId: 5 }, week16Pairs).status, "lost");
  assert.equal(eng.evaluateMarketWager({ status: "pending", marketType: "ml", pickRosterId: 4, oppRosterId: 5 }, [{ a: 4, b: 5, aPoints: 180.0, bPoints: 180.0 }]).status, "push");
});
test("Week 16 O/U settlement: over win, under loss, and exact push", () => {
  assert.equal(eng.evaluateMarketWager({ status: "pending", marketType: "ou", rosterA: 4, rosterB: 5, totalLine: 380.0, side: "over" }, week16Pairs).status, "won");
  assert.equal(eng.evaluateMarketWager({ status: "pending", marketType: "ou", rosterA: 4, rosterB: 5, totalLine: 380.0, side: "under" }, week16Pairs).status, "lost");
  assert.equal(eng.evaluateMarketWager({ status: "pending", marketType: "ou", rosterA: 4, rosterB: 5, totalLine: 380.0, side: "over" }, [{ a: 4, b: 5, aPoints: 190.0, bPoints: 190.0 }]).status, "push");
});
test("Week 16 League Props settlement (hi, lo, avg, blow, winner + exact push)", () => {
  assert.equal(eng.evaluateMarketWager({ status: "pending", marketType: "prop", propKind: "hi", threshold: 230, side: "under" }, week16Pairs).status, "won");
  assert.equal(eng.evaluateMarketWager({ status: "pending", marketType: "prop", propKind: "hi", threshold: 230, side: "over" }, week16Pairs).status, "lost");
  assert.equal(eng.evaluateMarketWager({ status: "pending", marketType: "prop", propKind: "lo", threshold: 135, side: "no" }, week16Pairs).status, "won");
  assert.equal(eng.evaluateMarketWager({ status: "pending", marketType: "prop", propKind: "lo", threshold: 135, side: "yes" }, week16Pairs).status, "lost");
  assert.equal(eng.evaluateMarketWager({ status: "pending", marketType: "prop", propKind: "avg", threshold: 185, side: "under" }, week16Pairs).status, "won");
  assert.equal(eng.evaluateMarketWager({ status: "pending", marketType: "prop", propKind: "blow", threshold: 50, side: "yes" }, week16Pairs).status, "won");
  assert.equal(eng.evaluateMarketWager({ status: "pending", marketType: "prop", propKind: "winner", rosterA: 10, rosterB: 11, side: "a" }, week16Pairs).status, "won");
  assert.equal(eng.evaluateMarketWager({ status: "pending", marketType: "prop", propKind: "hi", threshold: 230, side: "over" }, [{ a: 1, b: 2, aPoints: 230.0, bPoints: 180.0 }]).status, "push");
});
test("computeNetEffect combines spread, ML, O/U, prop, pending, and push", () => {
  const wagers = [
    { ownerId: "u1", amount: 10, potentialPayout: 20, status: "won" },
    { ownerId: "u1", amount: 20, potentialPayout: 70, status: "won" },
    { ownerId: "u1", amount: 15, potentialPayout: 30, status: "lost" },
    { ownerId: "u1", amount: 25, potentialPayout: 50, status: "push" },
    { ownerId: "u1", amount: 30, potentialPayout: 60, status: "pending" }
  ];
  assert.equal(eng.computeNetEffect(wagers, "u1"), 15);
});
if (fs.existsSync("/workspace/nut-faab-mockups/data/extra.json")) {
  const extra = JSON.parse(fs.readFileSync("/workspace/nut-faab-mockups/data/extra.json", "utf8"));
  const ppg = Object.fromEntries(extra.teams.map(t => [t.id, t.avg]));
  console.log("\n=== Example Week 17 Lines (SIGMA=" + eng.CONFIG.SIGMA + ", VIG=" + eng.CONFIG.VIG + ") ===");
  for (const p of extra.weeks["17"].pairs) {
    const m = eng.buildMatchupMarkets({ week: 17, pair: p, spreadA: p.aSpread, spreadB: p.bSpread, ppgA: ppg[p.a], ppgB: ppg[p.b], lockTimeMs: new Date(extra.weeks["17"].lock).getTime() });
    console.log("  Roster " + p.a + " vs " + p.b + ": Spread " + eng.formatSpread(m.spread.a) + " / " + eng.formatSpread(m.spread.b) + " | ML " + eng.formatAmericanOdds(m.ml.a) + " (" + (m.ml.probA*100).toFixed(1) + "%) / " + eng.formatAmericanOdds(m.ml.b) + " (" + (m.ml.probB*100).toFixed(1) + "%) | O/U " + m.ou.total.toFixed(1));
  }
}
console.log("\nALL " + passed + " UNIT TESTS PASSED");