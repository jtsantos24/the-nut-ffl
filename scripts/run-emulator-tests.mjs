#!/usr/bin/env node
/**
 * Starts a local deterministic mock Sleeper API server, then runs
 * scripts/test-sportsbook-server.mjs inside the Firebase Functions + Firestore emulators.
 */
import http from "node:http";
import { spawn } from "node:child_process";

const MOCK_PORT = 18999;
const LEAGUE_ID = "1333691133745704960";

const USERS = [
  { user_id: "owner_alpha", display_name: "AlphaMgr", metadata: { team_name: "Alpha Squad" } },
  { user_id: "owner_beta", display_name: "BetaMgr", metadata: { team_name: "Beta Squad" } },
  { user_id: "owner_gamma", display_name: "GammaMgr", metadata: { team_name: "Gamma Squad" } },
  { user_id: "owner_delta", display_name: "DeltaMgr", metadata: { team_name: "Delta Squad" } },
  { user_id: "owner_noacct", display_name: "NoAcctMgr", metadata: { team_name: "No Account Team" } }
];

const ROSTERS = [
  { roster_id: 1, owner_id: "owner_alpha", settings: { wins: 10, losses: 5, ties: 0, fpts: 2700, fpts_decimal: 0, waiver_budget_used: 0 } },
  { roster_id: 2, owner_id: "owner_beta", settings: { wins: 8, losses: 7, ties: 0, fpts: 2400, fpts_decimal: 0, waiver_budget_used: 50 } },
  { roster_id: 3, owner_id: "owner_gamma", settings: { wins: 6, losses: 9, ties: 0, fpts: 2250, fpts_decimal: 0, waiver_budget_used: 20 } },
  { roster_id: 4, owner_id: "owner_delta", settings: { wins: 11, losses: 4, ties: 0, fpts: 2850, fpts_decimal: 0, waiver_budget_used: 10 } }
];

const LEAGUE = {
  league_id: LEAGUE_ID,
  season: "2026",
  settings: { waiver_budget: 200 }
};

let weekMatchups = {
  16: [
    { matchup_id: 1, roster_id: 1, points: 195.5 },
    { matchup_id: 1, roster_id: 2, points: 162.0 },
    { matchup_id: 2, roster_id: 3, points: 140.0 },
    { matchup_id: 2, roster_id: 4, points: 210.0 }
  ],
  17: [
    { matchup_id: 1, roster_id: 1, points: 0 },
    { matchup_id: 1, roster_id: 2, points: 0 },
    { matchup_id: 2, roster_id: 3, points: 0 },
    { matchup_id: 2, roster_id: 4, points: 0 }
  ]
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1:" + MOCK_PORT);
  if (req.method === "POST" && url.pathname === "/_control/matchups") {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const parsed = JSON.parse(body);
      weekMatchups[Number(parsed.week)] = parsed.matchups;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    return;
  }
  res.writeHead(200, { "Content-Type": "application/json" });
  if (url.pathname === "/league/" + LEAGUE_ID) return res.end(JSON.stringify(LEAGUE));
  if (url.pathname === "/league/" + LEAGUE_ID + "/users") return res.end(JSON.stringify(USERS));
  if (url.pathname === "/league/" + LEAGUE_ID + "/rosters") return res.end(JSON.stringify(ROSTERS));
  if (process.argv.includes("--e2e-only") || process.argv.includes("--e2e")) {
    if (url.pathname === "/league/" + LEAGUE_ID + "/traded_picks") return res.end("[]");
  }
  if (url.pathname === "/state/nfl") return res.end(JSON.stringify({ season: "2026", week: 17 }));
  const m = url.pathname.match(/^\/league\/[^/]+\/matchups\/(\d+)$/);
  if (m) {
    return res.end(JSON.stringify(weekMatchups[Number(m[1])] || []));
  }
  res.statusCode = 404;
  res.end(JSON.stringify({ error: "not found" }));
});

await new Promise((resolve) => server.listen(MOCK_PORT, "127.0.0.1", resolve));

const child = spawn(
  "npx",
  [
    "--yes",
    "firebase-tools@13.35.1",
    "emulators:exec",
    "--only",
    "functions,firestore",
    "--project",
    "demo-nut-pr10",
    process.argv.includes("--e2e-only") ? "node scripts/test-sportsbook-e2e.mjs" : process.argv.includes("--e2e") ? "node scripts/test-sportsbook-server.mjs && node scripts/test-sportsbook-e2e.mjs" : "node scripts/test-sportsbook-server.mjs"
  ],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      SLEEPER_API_BASE: "http://127.0.0.1:" + MOCK_PORT,
      SPORTSBOOK_ADMIN_SECRET: "test-admin-secret-1234567890"
    }
  }
);

child.on("exit", (code) => {
  server.close();
  process.exit(code == null ? 1 : code);
});
