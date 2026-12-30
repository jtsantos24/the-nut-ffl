#!/usr/bin/env node
/**
 * PR10-2: server lines must equal the lines the site shows.
 * 1) Extracts the client's own Power Score + spread code from index.html and runs it.
 * 2) Runs the server code (functions/lib/power.js + sleeper.js + sportsbook-engine.js).
 * Both read the same public Sleeper data (read-only GETs), served to the server modules
 * through SLEEPER_API_BASE so both sides see identical inputs.
 * Fails if any Week 17 spread, moneyline, or O/U differs.
 */
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = new URL("..", import.meta.url).pathname;
const LEAGUE_ID = "1333691133745704960";
const WEEK = Number(process.env.PARITY_WEEK || 17);

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error("GET " + url + " -> " + res.status);
  return res.json();
}
const base = "https://api.sleeper.app/v1";
const data = {};
data["/league/" + LEAGUE_ID + "/users"] = await getJson(base + "/league/" + LEAGUE_ID + "/users");
data["/league/" + LEAGUE_ID + "/rosters"] = await getJson(base + "/league/" + LEAGUE_ID + "/rosters");
data["/league/" + LEAGUE_ID + "/traded_picks"] = await getJson(base + "/league/" + LEAGUE_ID + "/traded_picks");
data["/players/nfl"] = await getJson(base + "/players/nfl");
for (let w = 1; w <= 17; w++) data["/league/" + LEAGUE_ID + "/matchups/" + w] = await getJson(base + "/league/" + LEAGUE_ID + "/matchups/" + w);

const server = http.createServer((req, res) => {
  const p = new URL(req.url, "http://x").pathname;
  if (data[p] === undefined) { res.statusCode = 404; return res.end("{}"); }
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data[p]));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
process.env.SLEEPER_API_BASE = "http://127.0.0.1:" + server.address().port;
process.env.FUNCTIONS_EMULATOR = "true";

const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
function extract(name) {
  const i = html.indexOf("function " + name + "(");
  if (i < 0) throw new Error("missing " + name);
  let depth = 0;
  for (let k = html.indexOf("{", i); k < html.length; k++) {
    if (html[k] === "{") depth++;
    else if (html[k] === "}") { depth--; if (depth === 0) return html.slice(i, k + 1); }
  }
}
const consts = ["POWER_WEIGHTS", "FAAB_SPREAD_REGRESSION_GAMES", "FAAB_SPREAD_MAX_MARGIN"].map((n) => html.match(new RegExp("const " + n + " = [^;]+;"))[0]);
const fns = ["minMaxNormalize", "computeProductionAndRecent", "computeRosterAndDynasty", "computeDraftCapital", "teamAvgPPG", "getMatchupSpread"].map(extract);
const users = data["/league/" + LEAGUE_ID + "/users"];
const rosters = data["/league/" + LEAGUE_ID + "/rosters"];
const userMap = {};
users.forEach((u) => { const meta = u.metadata || {}; userMap[u.user_id] = { team: meta.team_name ? meta.team_name.trim() : u.display_name }; });
const TEAMS = rosters.map((r) => { const u = userMap[r.owner_id] || {}; const s = r.settings || {}; return { rosterId: r.roster_id, ownerId: r.owner_id, team: u.team || ("Team " + r.roster_id), wins: s.wins || 0, losses: s.losses || 0, ties: s.ties || 0, fpts: (s.fpts || 0) + ((s.fpts_decimal || 0) / 100), starters: r.starters || [], players: r.players || [] }; });
const RIVALRY_HISTORY = [];
for (let w = 1; w <= 17; w++) RIVALRY_HISTORY.push({ season: "2026", week: w, data: data["/league/" + LEAGUE_ID + "/matchups/" + w] });
const clientSrc = consts.join("\n") + "\n" + fns.join("\n") + "\n" + [
"const recordRaw = {};",
"TEAMS.forEach(function(t){ const gp = t.wins + t.losses + t.ties; recordRaw[t.rosterId] = gp > 0 ? ((t.wins + t.ties*0.5) / gp) : null; });",
"const pr = computeProductionAndRecent();",
"const rd = computeRosterAndDynasty();",
"const dc = computeDraftCapital();",
"const prodNorm = minMaxNormalize(pr.production, false);",
"const recentNorm = minMaxNormalize(pr.recent, false);",
"const rosterNorm = minMaxNormalize(rd.rosterRaw, true);",
"let dynastyNorm = minMaxNormalize(rd.dynastyRaw, true);",
"const draftNorm = minMaxNormalize(dc, false);",
"const recordNorm = minMaxNormalize(recordRaw, false);",
"TEAMS.forEach(function(t){ dynastyNorm[t.rosterId] = Math.min(100, dynastyNorm[t.rosterId] + Math.min(10, (rd.eliteYoungCount[t.rosterId] || 0) * 2)); });",
"const POWER_SCORES = {};",
"TEAMS.forEach(function(t){",
"  POWER_SCORES[t.rosterId] = prodNorm[t.rosterId]*POWER_WEIGHTS.production + rosterNorm[t.rosterId]*POWER_WEIGHTS.roster +",
"    dynastyNorm[t.rosterId]*POWER_WEIGHTS.dynasty + draftNorm[t.rosterId]*POWER_WEIGHTS.draft +",
"    recentNorm[t.rosterId]*POWER_WEIGHTS.recent + recordNorm[t.rosterId]*POWER_WEIGHTS.record;",
"});",
"function ensureFaabBook(){ return { lineOverrides: OVERRIDES }; }",
"return { POWER_SCORES, spreadLow: (week, pair) => getMatchupSpread(week, pair).spreadLow, ppg: (t) => teamAvgPPG(t) };"
].join("\n");
const OVERRIDES = {};
const client = new Function("TEAMS", "RIVALRY_HISTORY", "ALL_PLAYERS", "TRADED_PICKS", "OVERRIDES", clientSrc)(
  TEAMS, RIVALRY_HISTORY, data["/players/nfl"], data["/league/" + LEAGUE_ID + "/traded_picks"], OVERRIDES
);

const sleeper = require(path.join(ROOT, "functions/lib/sleeper.js"));
const power = require(path.join(ROOT, "functions/lib/power.js"));
const ENG = require(path.join(ROOT, "functions/sportsbook-engine.js"));
await import(path.join(ROOT, "sportsbook-engine.js"));
const clientENG = globalThis.NutSportsbookEngine;

const serverScores = await power.getPowerScores(LEAGUE_ID, rosters);
const { teamsByRosterId } = sleeper.buildTeamMap(users, rosters);
const pairs = sleeper.buildMatchupPairs(data["/league/" + LEAGUE_ID + "/matchups/" + WEEK]);

let failures = 0;
let checks = 0;
function check(name, a, b) {
  checks++;
  try { assert.deepEqual(a, b); console.log("  PASS:", name); }
  catch (e) { failures++; console.error("  FAIL:", name, "server=", JSON.stringify(a), "client=", JSON.stringify(b)); }
}

console.log("=== PR10-2 line parity, Week " + WEEK + " ===");
for (const t of TEAMS) check("Power Score roster " + t.rosterId + " (" + t.team + ")", serverScores[t.rosterId], client.POWER_SCORES[t.rosterId]);

const rows = [];
for (const pair of pairs) {
  const lo = Math.min(pair.a, pair.b);
  const sInfo = sleeper.computeSpreadLow(WEEK, pair, teamsByRosterId, null, serverScores);
  const cLow = client.spreadLow(WEEK, pair);
  const sA = pair.a === lo ? sInfo.spreadLow : -sInfo.spreadLow;
  const cA = pair.a === lo ? cLow : -cLow;
  const sPPG = [sleeper.teamAvgPPG(teamsByRosterId[pair.a], serverScores), sleeper.teamAvgPPG(teamsByRosterId[pair.b], serverScores)];
  const cPPG = [client.ppg(TEAMS.find((t) => t.rosterId === pair.a)), client.ppg(TEAMS.find((t) => t.rosterId === pair.b))];
  const lock = sleeper.getDefaultLockTimeMs(WEEK);
  const sMk = ENG.buildMatchupMarkets({ week: WEEK, pair, spreadA: sA, spreadB: -sA, ppgA: sPPG[0], ppgB: sPPG[1], lockTimeMs: lock });
  const cMk = clientENG.buildMatchupMarkets({ week: WEEK, pair, spreadA: cA, spreadB: -cA, ppgA: cPPG[0], ppgB: cPPG[1], lockTimeMs: lock });
  const nm = (id) => (teamsByRosterId[id] || {}).team;
  const label = nm(pair.a) + " vs " + nm(pair.b);
  check(label + " spread", [sMk.spread.a, sMk.spread.b], [cMk.spread.a, cMk.spread.b]);
  check(label + " ML", [sMk.ml.a, sMk.ml.b], [cMk.ml.a, cMk.ml.b]);
  check(label + " O/U", sMk.ou.total, cMk.ou.total);
  const f = (n) => (n > 0 ? "+" : "") + n.toFixed(1);
  const fo = (n) => (n > 0 ? "+" : "") + n;
  rows.push("  " + label + ": spread " + f(sMk.spread.a) + "/" + f(sMk.spread.b) + " | ML " + fo(sMk.ml.a) + "/" + fo(sMk.ml.b) + " | O/U " + sMk.ou.total.toFixed(1));
}
console.log("Server Week " + WEEK + " lines:");
rows.forEach((r) => console.log(r));
server.close();
console.log("PARITY: " + (checks - failures) + " passed, " + failures + " failed");
if (failures) process.exitCode = 1;
