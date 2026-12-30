"use strict";

const crypto = require("crypto");
const admin = require("firebase-admin");
const { onRequest } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { handlePlaceBets, sha256Hex, timingSafeHexEqual } = require("./lib/betting.js");
const { settleWeekCore } = require("./lib/settlement.js");
const { backfillFaabAccounts } = require("./lib/accounts.js");
const { getOrCreateWeekLines } = require("./lib/lines.js");
const sleeper = require("./lib/sleeper.js");

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();

const REGION = "us-west1";
const ALLOWED_ORIGINS = new Set([
  "https://www.thenutfriends.com",
  "https://thenutfriends.com"
]);

function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  if (process.env.FUNCTIONS_EMULATOR === "true") {
    return /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin);
  }
  return false;
}

function applyCors(req, res) {
  const origin = req.headers.origin;
  if (origin && isAllowedOrigin(origin)) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Vary", "Origin");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Admin-Secret");
  }
  if (req.method === "OPTIONS") {
    if (origin && !isAllowedOrigin(origin)) {
      res.status(403).json({ ok: false, code: "forbidden-origin", error: "Origin not allowed." });
      return true;
    }
    res.status(204).send("");
    return true;
  }
  if (origin && !isAllowedOrigin(origin)) {
    res.status(403).json({ ok: false, code: "forbidden-origin", error: "Origin not allowed." });
    return true;
  }
  return false;
}

async function verifyAdminRequest(req) {
  const authHeader = String(req.headers.authorization || "");
  const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const supplied = bearer || String(req.headers["x-admin-secret"] || "").trim();
  if (!supplied) return false;

  const envSecret = process.env.SPORTSBOOK_ADMIN_SECRET;
  if (envSecret && envSecret.length >= 16) {
    const a = Buffer.from(sha256Hex(supplied), "hex");
    const b = Buffer.from(sha256Hex(envSecret), "hex");
    if (crypto.timingSafeEqual(a, b)) return true;
  }

  const cfgSnap = await db.collection("sportsbook_config").doc("admin").get();
  if (cfgSnap.exists) {
    const storedHash = (cfgSnap.data() || {}).secretHash;
    if (timingSafeHexEqual(sha256Hex(supplied), storedHash)) return true;
  }
  return false;
}

// Client IP for per-IP throttling.
// - Emulator: the socket peer address (X-Forwarded-For is whatever the caller sent).
// - Production (Cloud Run / Google front end): the front end appends the verified client IP to
//   X-Forwarded-For, so the LAST entry is the real client; earlier entries are caller-supplied
//   and ignored. Falls back to the socket peer address.
function getClientIp(req) {
  const remote = String((req.socket && req.socket.remoteAddress) || (req.connection && req.connection.remoteAddress) || "");
  if (process.env.FUNCTIONS_EMULATOR === "true") {
    return remote || "unknown";
  }
  const xff = String((req.headers && req.headers["x-forwarded-for"]) || "");
  const parts = xff.split(",").map((x) => x.trim()).filter(Boolean);
  if (parts.length) return parts[parts.length - 1];
  return remote || "unknown";
}

const FUNCTION_OPTS = {
  region: REGION,
  cors: false,
  minInstances: 0,
  maxInstances: 10,
  memory: "256MiB",
  timeoutSeconds: 60
};

exports.placeBets = onRequest(FUNCTION_OPTS, async (req, res) => {
  if (applyCors(req, res)) return;
  if (req.method !== "POST") {
    res.status(405).json({ ok: false, code: "method-not-allowed", error: "Use POST." });
    return;
  }
  try {
    const result = await handlePlaceBets(db, req.body, { clientIp: getClientIp(req) });
    res.status(200).json(result);
  } catch (err) {
    const status = err && err.httpStatus ? err.httpStatus : 500;
    if (status === 429 && err.retryAfterMs) {
      res.set("Retry-After", String(Math.ceil(err.retryAfterMs / 1000)));
    }
    const code = (err && err.code) || "internal";
    const message = (err && err.message) || "Could not place bet slip.";
    const body = { ok: false, code, error: message };
    if (code === "line_moved" && err.details) Object.assign(body, err.details);
    if (err && err.reason === "betting_locked") body.reason = "betting_locked";
    res.status(status).json(body);
  }
});

exports.settleWeek = onRequest(FUNCTION_OPTS, async (req, res) => {
  if (applyCors(req, res)) return;
  if (req.method !== "POST") {
    res.status(405).json({ ok: false, code: "method-not-allowed", error: "Use POST." });
    return;
  }
  if (!(await verifyAdminRequest(req))) {
    res.status(403).json({ ok: false, code: "permission-denied", error: "Admin authorization required." });
    return;
  }
  try {
    const body = req.body || {};
    const result = await settleWeekCore(db, {
      season: body.season || sleeper.DEFAULT_SEASON,
      week: Number(body.week),
      leagueId: body.leagueId || sleeper.DEFAULT_LEAGUE_ID,
      force: Boolean(body.force)
    });
    res.status(200).json(result);
  } catch (err) {
    const status = err && err.httpStatus ? err.httpStatus : 500;
    res.status(status).json({ ok: false, code: (err && err.code) || "internal", error: err.message });
  }
});

exports.backfillAccounts = onRequest(FUNCTION_OPTS, async (req, res) => {
  if (applyCors(req, res)) return;
  if (req.method !== "POST") {
    res.status(405).json({ ok: false, code: "method-not-allowed", error: "Use POST." });
    return;
  }
  if (!(await verifyAdminRequest(req))) {
    res.status(403).json({ ok: false, code: "permission-denied", error: "Admin authorization required." });
    return;
  }
  try {
    const body = req.body || {};
    const result = await backfillFaabAccounts(db, {
      season: body.season || sleeper.DEFAULT_SEASON,
      leagueId: body.leagueId || sleeper.DEFAULT_LEAGUE_ID,
      dryRun: Boolean(body.dryRun)
    });
    res.status(200).json(result);
  } catch (err) {
    const status = err && err.httpStatus ? err.httpStatus : 500;
    res.status(status).json({ ok: false, code: (err && err.code) || "internal", error: err.message });
  }
});

exports.refreshLines = onRequest(FUNCTION_OPTS, async (req, res) => {
  if (applyCors(req, res)) return;
  if (req.method !== "POST") {
    res.status(405).json({ ok: false, code: "method-not-allowed", error: "Use POST." });
    return;
  }
  if (!(await verifyAdminRequest(req))) {
    res.status(403).json({ ok: false, code: "permission-denied", error: "Admin authorization required." });
    return;
  }
  try {
    const body = req.body || {};
    const lines = await getOrCreateWeekLines(db, {
      season: body.season || sleeper.DEFAULT_SEASON,
      week: Number(body.week),
      leagueId: body.leagueId || sleeper.DEFAULT_LEAGUE_ID,
      forceRefresh: true
    });
    res.status(200).json({ ok: true, lines });
  } catch (err) {
    const status = err && err.httpStatus ? err.httpStatus : 500;
    res.status(status).json({ ok: false, code: (err && err.code) || "internal", error: err.message });
  }
});

exports.settleWeekScheduled = onSchedule(
  {
    region: REGION,
    schedule: "0 3 * * 2",
    timeZone: "America/Los_Angeles",
    minInstances: 0,
    maxInstances: 1,
    memory: "256MiB",
    timeoutSeconds: 120
  },
  async () => {
    const state = await sleeper.fetchNflState();
    const season = String((state && state.season) || sleeper.DEFAULT_SEASON);
    const currentWeek = Number((state && state.week) || 1);
    const targetWeek = Math.max(1, currentWeek - 1);
    const res = await settleWeekCore(db, { season, week: targetWeek });
    console.log("Scheduled settlement complete:", JSON.stringify(res));
  }
);
