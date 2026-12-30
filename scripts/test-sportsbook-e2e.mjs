#!/usr/bin/env node
/**
 * PR10-9 end-to-end test: Playwright places bets through the site UI with server mode on,
 * against the local Firebase Functions + Firestore emulators (demo-nut-pr10 only).
 * Run with: node scripts/run-emulator-tests.mjs --e2e
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PROJECT_ID = "demo-nut-pr10";
const MOCK_SLEEPER = process.env.SLEEPER_API_BASE || "http://127.0.0.1:18999";
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error("Run inside the Firebase emulators.");

const admin = require("../functions/node_modules/firebase-admin");
admin.initializeApp({ projectId: PROJECT_ID }, "e2e");
const db = admin.app("e2e").firestore();

let passed = 0, failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  PASS [e2e]: " + name);
  } catch (err) {
    failed++;
    console.error("  FAIL [e2e]: " + name + " -> " + (err && err.stack ? err.stack : err));
  }
}

function loadChromium() {
  const candidates = [process.env.PLAYWRIGHT_MODULE, "playwright", "playwright-core"].filter(Boolean);
  const base = "/usr/local/lib/pnpm/5/.pnpm";
  if (fs.existsSync(base)) {
    for (const d of fs.readdirSync(base)) {
      if (d.startsWith("playwright-core@")) candidates.push(path.join(base, d, "node_modules", "playwright-core"));
    }
  }
  for (const c of candidates) {
    try { return require(c).chromium; } catch (_) {}
  }
  try {
    const global = require("node:child_process").execSync("npm root -g", { encoding: "utf8" }).trim();
    return require(path.join(global, "playwright")).chromium;
  } catch (_) {}
  throw new Error("Playwright not found. Install it or set PLAYWRIGHT_MODULE.");
}

const PREFIX = "nutLeagueFaabPasscodeHash_v1_";
// The mock Sleeper league has owner_alpha on roster 1; bet as that team.
const TEAM = "owner_alpha";
const TEAM_PASS = "e2e-alpha-pass";
const TEAM_HASH = crypto.createHash("sha256").update(TEAM_PASS).digest("hex");

async function clearCollection(name) {
  const snap = await db.collection(name).get();
  for (const d of snap.docs) await d.ref.delete();
}

for (const c of ["sportsbook_rate_limits", "sportsbook_lines", "faab_line_overrides"]) await clearCollection(c);
for (const c of ["faab_wagers", "faab_market_wagers"]) {
  const snap = await db.collection(c).where("ownerId", "==", TEAM).get();
  for (const d of snap.docs) await d.ref.delete();
}
await fetch(MOCK_SLEEPER + "/_control/matchups", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ week: 17, matchups: [
    { matchup_id: 1, roster_id: 1, points: 0 }, { matchup_id: 1, roster_id: 2, points: 0 },
    { matchup_id: 2, roster_id: 3, points: 0 }, { matchup_id: 2, roster_id: 4, points: 0 }
  ] })
});
await db.collection("faab_member_secrets").doc(TEAM).set({ passcodeHash: TEAM_HASH });
await db.collection("faab_members").doc(TEAM).set({ team: "Alpha Squad" });
await db.collection("faab_accounts").doc(TEAM).set({
  ownerId: TEAM, rosterId: 1, team: "Alpha Squad", season: "2026",
  available: 200, openStake: 0, settledNet: 0, updatedAt: new Date().toISOString()
});
// Use commissioner lines so the displayed and booked spreads are deterministic, independent of
// earlier tests that changed mock scores while the functions instance caches Power Scores.
await db.collection("faab_line_overrides").doc("17:1:2").set({ value: -3.5, updatedAt: new Date().toISOString() });
await db.collection("faab_line_overrides").doc("17:3:4").set({ value: 2.5, updatedAt: new Date().toISOString() });
// Keep the server week open regardless of the day the test runs; the browser clock is fixed below.
await db.collection("sportsbook_config").doc("schedule").set({
  seasons: { "2026": { "16": Date.now() - 86400000, "17": Date.now() + 86400000 } }
});

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webp": "image/webp", ".png": "image/png", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json" };
let flagOn = true;
const web = http.createServer((req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (p === "/") p = "/index.html";
    const file = path.resolve(ROOT, "." + p);
    if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404); return res.end("not found");
    }
    let body = fs.readFileSync(file);
    if (p === "/index.html") {
      body = Buffer.from(body.toString("utf8")
        .replace('projectId: "nut-league-faab"', 'projectId: "' + PROJECT_ID + '"')
        .replace("window.SPORTSBOOK_SERVER_MODE = false;", "window.SPORTSBOOK_SERVER_MODE = " + (flagOn ? "true" : "false") + ";"));
    }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
    res.end(body);
  } catch (e) {
    res.writeHead(500); res.end(String(e));
  }
});
await new Promise((r) => web.listen(0, "127.0.0.1", r));
const WEB = "http://127.0.0.1:" + web.address().port;

const chromium = loadChromium();
const launch = { args: ["--no-sandbox"] };
const exe = process.env.CHROME_PATH || (process.env.PLAYWRIGHT_CHROMIUM ? null : fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : null);
if (exe) launch.executablePath = exe;
const browser = await chromium.launch(launch);

const blockedExternal = [];
const LINE_MOVED = "Line moved, please review and confirm";
let controlOverrides = { "17:1:2": -3.5, "17:3:4": 2.5 };

// Write a complete, explicit set of commissioner overrides to the emulator.
async function writeOverrides(next) {
  controlOverrides = Object.assign({}, next);
  const existing = await db.collection("faab_line_overrides").get();
  for (const d of existing.docs) {
    if (!(d.id in controlOverrides)) await d.ref.delete();
  }
  for (const [id, value] of Object.entries(controlOverrides)) {
    await db.collection("faab_line_overrides").doc(id).set({ value, updatedAt: new Date().toISOString() });
  }
}

function signed(v) { return (v > 0 ? "+" : "") + Number(v).toFixed(1); }

async function waitForOverrides(page, expected = controlOverrides) {
  await page.waitForFunction((ov) => {
    if (typeof FAAB_LINE_OVERRIDES === "undefined" || !FAAB_LINE_OVERRIDES) return false;
    const keys = Object.keys(ov).sort();
    if (JSON.stringify(Object.keys(FAAB_LINE_OVERRIDES).sort()) !== JSON.stringify(keys)) return false;
    if (!keys.every((k) => FAAB_LINE_OVERRIDES[k] === ov[k])) return false;
    const board = document.querySelector('#ds-page-faab button[data-sb-pick="spread:17:1:2"] .line');
    if (board && typeof ov["17:1:2"] === "number") {
      const v = ov["17:1:2"];
      const text = (v > 0 ? "+" : "") + Number(v).toFixed(1);
      if (!board.textContent.includes(text)) return false;
    }
    return true;
  }, expected, { timeout: 15000 });
}

async function setOverrides(page, a12, a34 = 2.5) {
  await writeOverrides({ "17:1:2": a12, "17:3:4": a34 });
  await waitForOverrides(page);
}

async function resetSlip(page) {
  await page.evaluate(() => {
    const d = document.getElementById("sbDialog");
    if (d && d.open) d.close();
    window.NutSportsbook.state.picks = [];
    window.NutSportsbook.setTab("lines");
  });
}

const isPlaceBets = (r) => r.url().endsWith("/placeBets") && r.request().method() === "POST";
async function submitDialog(page) {
  const resp = page.waitForResponse(isPlaceBets, { timeout: 10000 });
  resp.catch(() => {});
  await page.locator('#sbDialog [data-sb-action="submitbet"]').click();
  const response = await resp;
  return { status: response.status(), data: await response.json() };
}

async function ledger() {
  const a = (await db.collection("faab_accounts").doc(TEAM).get()).data();
  return {
    available: a.available,
    openStake: a.openStake,
    spread: (await db.collection("faab_wagers").where("ownerId", "==", TEAM).get()).size,
    market: (await db.collection("faab_market_wagers").where("ownerId", "==", TEAM).get()).size,
    requests: (await db.collection("sportsbook_requests").where("ownerId", "==", TEAM).get()).size
  };
}

async function openPage(seedCache) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: "America/Los_Angeles", serviceWorkers: "block" });
  await ctx.addInitScript(({ team, seed, prefix, hash }) => {
    if (sessionStorage.getItem("__e2e_seeded")) return;
    sessionStorage.setItem("__e2e_seeded", "1");
    localStorage.setItem("nutLeagueFaabIdentity_v1", team);
    if (seed) {
      localStorage.setItem(prefix + team, hash);
      localStorage.setItem(prefix + "owner_beta", hash);
      sessionStorage.setItem(prefix + team, hash);
    }
  }, { team: TEAM, seed: seedCache, prefix: PREFIX, hash: TEAM_HASH });

  await ctx.route("**/*", async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if (u.hostname === "127.0.0.1" || u.hostname === "localhost") return route.continue();
    if (u.hostname === "api.sleeper.app" && u.pathname.startsWith("/v1/")) {
      // Previous seasons are not part of this fixture; current-season data comes from the same mock as the server.
      const sub = u.pathname.slice(3);
      if (!sub.startsWith("/state/nfl") && !sub.startsWith("/league/1333691133745704960")) {
        return route.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: sub === "/players/nfl" ? "{}" : "[]" });
      }
      const r = await fetch(MOCK_SLEEPER + u.pathname.slice(3) + u.search);
      const body = await r.text();
      return route.fulfill({ status: r.status, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body });
    }
    if (u.hostname === "www.gstatic.com" && u.pathname.startsWith("/firebasejs/")) return route.continue();
    if (req.method() !== "GET" || /firestore|firebase|cloudfunctions/.test(u.hostname)) blockedExternal.push(req.method() + " " + req.url());
    return route.abort();
  });

  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date("2026-12-30T12:00:00-08:00"));
  const log = { requests: [], responses: [], errors: [] };
  page.on("pageerror", (e) => log.errors.push(e.message));
  page.on("request", (req) => {
    if (req.url().endsWith("/placeBets") && req.method() === "POST") log.requests.push(JSON.parse(req.postData() || "{}"));
  });
  page.on("response", (res) => {
    if (res.url().endsWith("/placeBets") && res.request().method() === "POST") log.responses.push(res.status());
  });
  await page.goto(WEB + "/?sbtest=1&emu=1&emuPort=8080&emuFnPort=5001#betting", { waitUntil: "load", timeout: 30000 });
  const pick = page.locator('#ds-page-faab button[data-sb-pick="spread:17:1:2"]');
  await pick.waitFor({ state: "visible", timeout: 15000 });
  await page.waitForFunction(() => window.__FAAB_USING_EMULATOR === true && typeof FAAB_FIREBASE_ENABLED !== "undefined" && FAAB_FIREBASE_ENABLED === true, null, { timeout: 15000 });
  await waitForOverrides(page);
  return { ctx, page, log, pick };
}

const storageDump = (page) => page.evaluate(() => ({
  local: Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)])),
  session: Object.fromEntries(Object.keys(sessionStorage).map((k) => [k, sessionStorage.getItem(k)]))
}));
function assertNoHash(dump) {
  for (const store of [dump.local, dump.session]) {
    for (const [k, v] of Object.entries(store)) {
      assert.ok(!k.startsWith(PREFIX), "cached passcode key remains: " + k);
      assert.ok(!String(v).includes(TEAM_HASH), "passcode hash found in browser storage key " + k);
    }
  }
}

async function waitForPasscode(page) {
  await page.locator("#sbDialog[open] #sbPasscodeInput").waitFor({ state: "visible", timeout: 15000 });
  await page.waitForFunction(() => {
    const input = document.querySelector("#sbDialog[open] #sbPasscodeInput");
    return !!input && !input.disabled && !input.readOnly;
  }, null, { timeout: 15000 });
  return page.locator("#sbDialog[open] #sbPasscodeInput");
}

async function openConfirm(page, pick) {
  if (!(await page.evaluate(() => window.NutSportsbook.state.picks.length > 0))) {
    await pick.waitFor({ state: "visible", timeout: 15000 });
    await pick.click();
  }
  await page.waitForFunction(() => window.NutSportsbook.state.picks.length > 0, null, { timeout: 15000 });
  if (await page.evaluate(() => window.NutSportsbook.state.picks.length) === 1) {
    await page.waitForFunction(() => !!document.querySelector('#ds-page-faab [data-sb-quick="10"]'), null, { timeout: 15000 });
    await page.locator('#ds-page-faab [data-sb-quick="10"]').first().evaluate((el) => el.click());
  }

  // The button may be attached but disabled while the reloaded page is still syncing.
  const confirmReady = await page.waitForFunction(() => {
    const confirm = document.querySelector('#ds-page-faab [data-sb-action="confirm"]');
    return !!confirm && !confirm.disabled;
  }, null, { timeout: 15000 });
  await confirmReady.dispose();

  const opened = await page.evaluate(() => {
    const confirm = document.querySelector('#ds-page-faab [data-sb-action="confirm"]');
    if (confirm && !confirm.disabled) confirm.click();
    return !!document.querySelector("#sbDialog[open] #sbPasscodeInput");
  });
  if (!opened) {
    // Open the dialog only; bet submissions are never retried by this helper.
    const retry = await page.waitForFunction(() => {
      if (document.querySelector("#sbDialog[open] #sbPasscodeInput")) return true;
      const d = document.getElementById("sbDialog");
      if (d && d.open) return false;
      const confirm = document.querySelector('#ds-page-faab [data-sb-action="confirm"]');
      if (confirm && !confirm.disabled) confirm.click();
      return !!document.querySelector("#sbDialog[open] #sbPasscodeInput");
    }, null, { timeout: 15000, polling: 250 });
    await retry.dispose();
  }
  await waitForPasscode(page);
}

let session = null;
try {
  await test("flag on: site loads in server mode and clears previously cached passcode hashes", async () => {
    session = await openPage(true);
    const { page } = session;
    assert.equal(await page.evaluate(() => window.SPORTSBOOK_SERVER_MODE), true);
    assert.equal(await page.evaluate(() => window.NutSportsbook.isServerMode()), true);
    assertNoHash(await storageDump(page));
    const lock = await page.evaluate(() => getWeekLockTime(17).toLocaleString("en-US", { timeZone: "America/Los_Angeles", weekday: "short", hour: "numeric", minute: "2-digit" }));
    assert.match(lock, /Thu.*4:20\sPM/);
    await page.waitForFunction(() => window.NutSportsbook.getCombinedAvailableFaab("owner_alpha") === 200, null, { timeout: 10000 });
  });

  await test("flag on: wrong passcode through the UI is rejected and books nothing", async () => {
    const { page, pick, log } = session;
    await resetSlip(page);
    await setOverrides(page, -3.5);
    await openConfirm(page, pick);
    assert.equal((await page.locator('label[for="sbPasscodeInput"]').textContent()).trim(), "Team passcode");
    await page.locator("#sbPasscodeInput").fill("wrong-passcode");
    const resp = page.waitForResponse((r) => r.url().endsWith("/placeBets") && r.request().method() === "POST", { timeout: 10000 });
    resp.catch(() => {});
    await page.locator('[data-sb-action="submitbet"]').click();
    assert.equal((await resp).status(), 403);
    assert.equal((await db.collection("faab_accounts").doc(TEAM).get()).data().available, 200);
    assert.equal((await db.collection("faab_wagers").where("ownerId", "==", TEAM).get()).size, 0);
    assert.deepEqual(log.errors, []);
    await page.getByRole('button', { name: 'Cancel' }).click();
  });

  await test("flag on: placing a spread bet through the UI updates balance and writes the wager", async () => {
    const { page, pick, log } = session;
    await resetSlip(page);
    await setOverrides(page, -3.5);
    // Simulate another feature having left a hash behind; a server bet must clear it too.
    await page.evaluate(({ prefix, team, hash }) => localStorage.setItem(prefix + team, hash), { prefix: PREFIX, team: "owner_gamma", hash: TEAM_HASH });
    await openConfirm(page, pick);
    const selected = await page.evaluate(() => Object.assign({}, window.NutSportsbook.state.picks[0]));
    assert.equal(Number(selected.stake), 10);
    await page.locator("#sbPasscodeInput").fill(TEAM_PASS);
    const resp = page.waitForResponse((r) => r.url().endsWith("/placeBets") && r.request().method() === "POST", { timeout: 10000 });
    resp.catch(() => {});
    await page.locator('[data-sb-action="submitbet"]').click();
    const response = await resp;
    const data = await response.json();
    assert.equal(response.status(), 200, JSON.stringify(data));
    assert.equal(data.ok, true);

    const sent = log.requests[log.requests.length - 1];
    assert.equal(sent.ownerId, TEAM);
    assert.equal(sent.week, 17);
    assert.ok(typeof sent.requestId === "string" && sent.requestId.length > 0);
    assert.equal("passcodeHash" in sent, false);

    const acct = (await db.collection("faab_accounts").doc(TEAM).get()).data();
    assert.equal(acct.available, 190);
    assert.equal(acct.openStake, 10);
    const wagers = await db.collection("faab_wagers").where("ownerId", "==", TEAM).get();
    assert.equal(wagers.size, 1);
    const w = wagers.docs[0].data();
    assert.equal(w.status, "pending");
    assert.equal(w.source, "server");
    assert.equal(w.season, "2026");
    assert.equal(w.week, 17);
    assert.equal(w.amount, 10);
    assert.equal(w.potentialPayout, 20);
    assert.equal(w.pickRosterId, Number(selected.pickRosterId));
    assert.equal(w.oppRosterId, Number(selected.oppRosterId));
    assert.equal(w.spread, Number(selected.spread));
    assert.deepEqual(sent.selections[0].expected, { line: selected.spread, odds: 100 });
    const lo = Math.min(w.pickRosterId, w.oppRosterId);
    const lowSpread = lo === 1 ? -3.5 : 2.5;
    assert.equal(w.spread, w.pickRosterId === lo ? lowSpread : -lowSpread);
    assert.equal("passcodeHash" in w, false);
    assert.equal("passcode" in w, false);

    await page.waitForFunction(() => window.NutSportsbook.state.picks.length === 0 && window.NutSportsbook.getCombinedAvailableFaab("owner_alpha") === 190, null, { timeout: 10000 });
    await page.waitForFunction(() => [...document.querySelectorAll(".sb-balance b")].some((e) => e.textContent.trim() === "190"), null, { timeout: 10000 });
    assertNoHash(await storageDump(page));
    assert.deepEqual(log.errors, []);
  });

  await test("flag on: a second bet asks for the passcode again and a moneyline bet is stored", async () => {
    const { page, log } = session;
    await resetSlip(page);
    await writeOverrides({ "17:1:2": -3.5, "17:3:4": 2.5 });
    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(() => window.__FAAB_USING_EMULATOR === true && typeof FAAB_FIREBASE_ENABLED !== "undefined" && FAAB_FIREBASE_ENABLED === true, null, { timeout: 15000 });
    const ml = page.locator('#ds-page-faab button[data-sb-pick="ml:17:1:2"]');
    await ml.waitFor({ state: "visible", timeout: 15000 });
    await waitForOverrides(page);
    await ml.waitFor({ state: "visible", timeout: 15000 });
    await page.waitForFunction(() => typeof FAAB_FIREBASE_ENABLED !== "undefined" && FAAB_FIREBASE_ENABLED === true &&
      window.NutSportsbook.getCombinedAvailableFaab("owner_alpha") === 190 &&
      [...document.querySelectorAll(".sb-balance b")].some((e) => e.textContent.trim() === "190"), null, { timeout: 15000 });
    await openConfirm(page, ml);
    const mlPasscode = await waitForPasscode(page);
    assert.equal(await mlPasscode.inputValue(), "", "a new confirmation must ask for the passcode again");
    await mlPasscode.fill(TEAM_PASS);
    const resp = page.waitForResponse((r) => r.url().endsWith("/placeBets") && r.request().method() === "POST", { timeout: 10000 });
    resp.catch(() => {});
    {
      const submit = page.locator('[data-sb-action="submitbet"]');
      await submit.waitFor({ state: "visible" });
      assert.equal(await submit.isEnabled(), true);
      assert.equal(await page.locator("#sbPasscodeInput").inputValue(), TEAM_PASS);
      await submit.click();
    }
    let response;
    try { response = await resp; }
    catch (e) {
      console.error("DEBUG", JSON.stringify({ errors: log.errors, requests: log.requests.length, ui: await page.evaluate(() => ({ picks: window.NutSportsbook.state.picks, dialog: document.getElementById("sbDialog")?.innerText, toasts: [...document.querySelectorAll(".betting-toast")].map(x => x.textContent) })) }));
      throw e;
    }
    assert.equal(response.status(), 200, await response.text());
    const m = await db.collection("faab_market_wagers").where("ownerId", "==", TEAM).get();
    assert.equal(m.size, 1);
    assert.equal(m.docs[0].data().marketType, "ml");
    const acct = (await db.collection("faab_accounts").doc(TEAM).get()).data();
    assert.equal(acct.available, 180);
    assert.equal(acct.openStake, 20);
    await page.waitForFunction(() => window.NutSportsbook.state.picks.length === 0, null, { timeout: 10000 });
    assertNoHash(await storageDump(page));
    assert.deepEqual(log.errors, []);
  });

  await test("flag on: live override updates the slip and an open confirm dialog", async () => {
    const { page, pick, log } = session;
    await resetSlip(page);
    await setOverrides(page, -3.5);
    await pick.click();
    assert.equal(await page.evaluate(() => window.NutSportsbook.state.picks[0].spread), -3.5);

    await setOverrides(page, -4.5);
    await page.waitForFunction(() => document.getElementById("sbSlip")?.innerText.includes("Alpha Squad -4.5"));
    assert.match(await page.locator("#sbSlip").innerText(), /Line moved, please review and confirm/);

    await openConfirm(page, pick);
    await page.locator("#sbPasscodeInput").fill(TEAM_PASS);
    await setOverrides(page, -5.5);
    await page.waitForFunction(() => document.querySelector("#sbDialog[open] .sb-summarybox")?.textContent.includes("Alpha Squad -5.5"));
    assert.equal((await page.locator("#sbDialogErr").textContent()).trim(), LINE_MOVED);
    assert.equal(await page.locator("#sbPasscodeInput").inputValue(), TEAM_PASS);
    assert.equal(await page.locator("#sbDialog").evaluate((d) => d.open && d.matches(":modal")), true);

    await setOverrides(page, -3.5);
    await resetSlip(page);
    assert.deepEqual(log.errors, []);
  });

  await test("flag on: override after adding a pick returns line_moved, books nothing, and can be confirmed at the new line", async () => {
    const { page, pick, log } = session;
    await resetSlip(page);
    await setOverrides(page, -3.5);
    const before = await ledger();

    await pick.click();
    await page.locator('#ds-page-faab button[data-sb-pick="ml:17:3:4"]').click();
    await page.locator('#ds-page-faab button[data-sb-pick="ou:17:1:2:over"]').click();
    assert.equal(await page.evaluate(() => window.NutSportsbook.state.picks.length), 3);
    // Give every pick the same stake without relying on the single-pick quick buttons.
    await page.evaluate(() => { window.NutSportsbook.state.picks.forEach((p) => { p.stake = 5; }); window.NutSportsbook.render(); });
    await openConfirm(page, pick);
    assert.match(await page.locator("#sbDialog .sb-summarybox").innerText(), /Alpha Squad -3\.5/);
    await page.locator("#sbPasscodeInput").fill(TEAM_PASS);

    // Change the server lines exactly after the browser sends the values it displayed.
    let intercepted = 0;
    const handler = async (route) => {
      const req = route.request();
      if (req.method() !== "POST" || intercepted > 0) return route.fallback();
      intercepted++;
      await writeOverrides({ "17:1:2": -7.5, "17:3:4": 6.5 });
      await route.continue();
    };
    await page.route("**/placeBets", handler);
    let first;
    try {
      first = await submitDialog(page);
    } finally {
      await page.unroute("**/placeBets", handler);
    }
    assert.equal(intercepted, 1);
    assert.equal(first.status, 409, JSON.stringify(first.data));
    assert.equal(first.data.code, "line_moved");
    assert.equal(first.data.currentSelections[0].line, -7.5);
    assert.ok(Array.isArray(first.data.lines.matchups));
    assert.deepEqual(log.requests[log.requests.length - 1].selections[0].expected, { line: -3.5, odds: 100 });
    assert.deepEqual(await ledger(), before, "line_moved must not book any pick");

    await waitForOverrides(page);
    await page.waitForFunction(() => document.querySelector("#sbDialog[open] .sb-summarybox")?.textContent.includes("Alpha Squad -7.5"));
    assert.equal((await page.locator("#sbDialogErr").textContent()).trim(), LINE_MOVED);
    const ENG = require("../functions/sportsbook-engine.js");
    const newMl = ENG.buildMatchupMarkets({ week: 17, pair: { a: 3, b: 4 }, spreadA: 6.5, spreadB: -6.5, ppgA: 170, ppgB: 170 }).ml.a;
    assert.ok((await page.locator("#sbDialog .sb-summarybox").innerText()).includes(ENG.formatAmericanOdds(newMl)));
    assert.match(await page.locator("#sbSlip").innerText(), /Alpha Squad -7\.5/);

    const requestsAfterReject = log.requests.length;
    await page.waitForFunction(() => {
      const b = document.querySelector('#sbDialog [data-sb-action="submitbet"]');
      return !!b && !b.disabled;
    });
    assert.equal(log.requests.length, requestsAfterReject, "the client must not resubmit automatically");

    await page.locator("#sbPasscodeInput").fill(TEAM_PASS);
    const second = await submitDialog(page);
    assert.equal(second.status, 200, JSON.stringify(second.data));
    const sent = log.requests[log.requests.length - 1];
    assert.deepEqual(sent.selections[0].expected, { line: -7.5, odds: 100 });
    assert.deepEqual(sent.selections[1].expected, { odds: newMl });
    const spreadWager = second.data.wagerIds.find((w) => w.collection === "faab_wagers");
    assert.equal((await db.collection("faab_wagers").doc(spreadWager.id).get()).data().spread, -7.5);
    const mlWager = second.data.wagerIds.find((w) => w.marketType === "ml");
    assert.equal((await db.collection("faab_market_wagers").doc(mlWager.id).get()).data().americanOdds, newMl);
    const after = await ledger();
    assert.equal(after.available, before.available - 15);
    assert.equal(after.openStake, before.openStake + 15);
    assert.equal(after.spread, before.spread + 1);
    assert.equal(after.market, before.market + 2);
    assert.notEqual(sent.requestId, log.requests[log.requests.length - 2].requestId);
    await page.waitForFunction(() => window.NutSportsbook.state.picks.length === 0 && !document.getElementById("sbDialog")?.open);
    assert.deepEqual(log.errors, []);
  });

  await test("flag on: a prop line changed on the server is shown and booked only after reconfirmation", async () => {
    const { page, log } = session;
    await resetSlip(page);
    await setOverrides(page, -3.5);
    const LINES = require("../functions/lib/lines.js");
    const initial = await LINES.getOrCreateWeekLines(db, { season: "2026", week: 17 });
    const prop = initial.props.find((x) => x.propId === "w17_hi");
    const choice = prop.choices[0];
    const ref = db.collection("sportsbook_lines").doc("2026_17");
    const saved = (await ref.get()).data();
    const before = await ledger();
    try {
      await page.locator('#ds-page-faab button[data-sb-tab="props"]').click();
      await page.locator('#ds-page-faab button[data-sb-pick="prop:17:' + prop.propId + ':' + choice.side + '"]').click({ timeout: 10000 });
      await openConfirm(page, page.locator('#ds-page-faab button[data-sb-pick="spread:17:1:2"]'));
      await page.locator("#sbPasscodeInput").fill(TEAM_PASS);

      let intercepted = false;
      const handler = async (route) => {
        if (route.request().method() !== "POST" || intercepted) return route.fallback();
        intercepted = true;
        const props = saved.props.map((x) => x.propId === prop.propId
          ? Object.assign({}, x, { threshold: 245, choices: x.choices.map((c) => c.side === choice.side ? Object.assign({}, c, { label: "Over 245", odds: 150 }) : c) })
          : x);
        await ref.update({ props });
        await route.continue();
      };
      await page.route("**/placeBets", handler);
      let first;
      try { first = await submitDialog(page); }
      finally { await page.unroute("**/placeBets", handler); }
      assert.equal(first.status, 409, JSON.stringify(first.data));
      assert.equal(first.data.code, "line_moved");
      assert.deepEqual(await ledger(), before);
      await page.waitForFunction(() => document.querySelector("#sbDialog[open] .sb-summarybox")?.textContent.includes("Over 245"));
      assert.equal((await page.locator("#sbDialogErr").textContent()).trim(), LINE_MOVED);

      await page.locator("#sbPasscodeInput").fill(TEAM_PASS);
      const second = await submitDialog(page);
      assert.equal(second.status, 200, JSON.stringify(second.data));
      assert.deepEqual(log.requests[log.requests.length - 1].selections[0].expected, { line: 245, odds: 150 });
      const w = (await db.collection("faab_market_wagers").doc(second.data.wagerIds[0].id).get()).data();
      assert.equal(w.threshold, 245);
      assert.equal(w.odds, 150);
      await page.waitForFunction(() => window.NutSportsbook.state.picks.length === 0 && !document.getElementById("sbDialog")?.open);
      assert.deepEqual(log.errors, []);
    } finally {
      await ref.set(saved);
    }
  });

  await test("flag on: locking the week while the dialog is open shows that betting is locked", async () => {
    const { page, pick, log } = session;
    await resetSlip(page);
    await setOverrides(page, -3.5);
    const scheduleRef = db.collection("sportsbook_config").doc("schedule");
    const saved = (await scheduleRef.get()).data();
    const before = await ledger();
    try {
      await openConfirm(page, pick);
      await page.locator("#sbPasscodeInput").fill(TEAM_PASS);
      await page.evaluate(() => {
        const toast = document.getElementById("bettingToast");
        if (toast) { toast.textContent = ""; toast.classList.remove("show"); }
      });
      await scheduleRef.set({ seasons: { "2026": { "16": Date.now() - 86400000, "17": Date.now() - 1000 } } });
      const r = await submitDialog(page);
      assert.equal(r.status, 400, JSON.stringify(r.data));
      assert.equal(r.data.reason, "betting_locked");
      await page.waitForFunction(() => document.getElementById("sbDialogErr")?.textContent === "Betting is locked for this week");
      await page.waitForFunction(() => {
        const toast = document.getElementById("bettingToast");
        return !!toast && toast.classList.contains("show") && toast.textContent === "Betting is locked for this week";
      }, null, { timeout: 10000 });
      assert.equal(await page.locator("#bettingToast").textContent(), await page.locator("#sbDialogErr").textContent());
      assert.equal(await page.locator("#sbDialog").evaluate((d) => d.open), true);
      assert.deepEqual(await ledger(), before);

      // The browser's own lock time produces the same message.
      await page.clock.setFixedTime(new Date("2026-12-31T16:20:01-08:00"));
      await page.evaluate(() => window.NutSportsbook.render());
      await page.waitForFunction(() => document.getElementById("sbDialogErr")?.textContent === "Betting is locked for this week");
      assert.deepEqual(log.errors, []);
    } finally {
      await scheduleRef.set(saved);
      await page.clock.setFixedTime(new Date("2026-12-30T12:00:00-08:00"));
      await resetSlip(page);
    }
  });

  await test("flag off: previously remembered passcode hash is left unchanged", async () => {
    flagOn = false;
    const off = await openPage(true);
    try {
      assert.equal(await off.page.evaluate(() => window.NutSportsbook.isServerMode()), false);
      const dump = await storageDump(off.page);
      assert.equal(dump.local[PREFIX + TEAM], TEAM_HASH);
      assert.equal(off.log.requests.length, 0);
      assert.deepEqual(off.log.errors, []);
    } finally {
      await off.ctx.close();
      flagOn = true;
    }
  });

  await test("browser made no production Firebase writes or requests", async () => {
    assert.deepEqual(blockedExternal, []);
  });
} finally {
  if (session) await session.ctx.close().catch(() => {});
  await browser.close();
  web.close();
  await admin.app("e2e").delete().catch(() => {});
}

console.log("E2E TOTAL: " + passed + " passed, " + failed + " failed");
process.exit(failed > 0 ? 1 : 0);
