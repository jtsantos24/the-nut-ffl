"use strict";

const DEFAULT_LEAGUE_ID = "1333691133745704960";
const DEFAULT_SEASON = "2026";
const NFL_SEASON_2026_WEEK1_THU_MS = Date.parse("2026-09-10T20:20:00-04:00");
const FAAB_SPREAD_REGRESSION_GAMES = 3;
const FAAB_SPREAD_MAX_MARGIN = 29.5;

function getSleeperBase() {
  const isLocal = process.env.FUNCTIONS_EMULATOR === "true" || Boolean(process.env.FIRESTORE_EMULATOR_HOST);
  if (isLocal && process.env.SLEEPER_API_BASE) {
    return process.env.SLEEPER_API_BASE.replace(/\/+$/, "");
  }
  return "https://api.sleeper.app/v1";
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) {
    throw new Error("Sleeper API " + res.status + " for " + url);
  }
  return res.json();
}

async function fetchLeague(leagueId) {
  return fetchJson(getSleeperBase() + "/league/" + encodeURIComponent(leagueId || DEFAULT_LEAGUE_ID));
}

async function fetchUsers(leagueId) {
  return fetchJson(getSleeperBase() + "/league/" + encodeURIComponent(leagueId || DEFAULT_LEAGUE_ID) + "/users");
}

async function fetchRosters(leagueId) {
  return fetchJson(getSleeperBase() + "/league/" + encodeURIComponent(leagueId || DEFAULT_LEAGUE_ID) + "/rosters");
}

async function fetchMatchups(leagueId, week) {
  return fetchJson(
    getSleeperBase() + "/league/" + encodeURIComponent(leagueId || DEFAULT_LEAGUE_ID) + "/matchups/" + Number(week)
  );
}

async function fetchAllPlayers() {
  return fetchJson(getSleeperBase() + "/players/nfl");
}

async function fetchTradedPicks(leagueId) {
  return fetchJson(getSleeperBase() + "/league/" + encodeURIComponent(leagueId || DEFAULT_LEAGUE_ID) + "/traded_picks");
}

async function fetchNflState() {
  return fetchJson(getSleeperBase() + "/state/nfl");
}

function buildTeamMap(users, rosters) {
  const userById = {};
  (users || []).forEach((u) => {
    userById[String(u.user_id)] = u;
  });
  const teamsByRosterId = {};
  const teamsByOwnerId = {};
  (rosters || []).forEach((r) => {
    const ownerId = r.owner_id ? String(r.owner_id) : "";
    const u = userById[ownerId] || {};
    const teamName = (u.metadata && u.metadata.team_name) || u.display_name || ("Team " + r.roster_id);
    const settings = r.settings || {};
    const fpts = Number(settings.fpts || 0) + Number(settings.fpts_decimal || 0) / 100;
    const team = {
      rosterId: Number(r.roster_id),
      ownerId: ownerId,
      team: teamName,
      manager: u.display_name || "",
      wins: Number(settings.wins || 0),
      losses: Number(settings.losses || 0),
      ties: Number(settings.ties || 0),
      fpts: fpts,
      waiverBudgetUsed: Number(settings.waiver_budget_used || 0)
    };
    teamsByRosterId[team.rosterId] = team;
    if (ownerId) teamsByOwnerId[ownerId] = team;
  });
  return { teamsByRosterId, teamsByOwnerId };
}

function buildMatchupPairs(matchups) {
  const byId = {};
  (matchups || []).forEach((m) => {
    if (m.matchup_id == null) return;
    const key = String(m.matchup_id);
    if (!byId[key]) byId[key] = [];
    byId[key].push(m);
  });
  const pairs = [];
  Object.keys(byId)
    .sort((a, b) => Number(a) - Number(b))
    .forEach((k) => {
      const list = byId[k].slice().sort((x, y) => Number(x.roster_id) - Number(y.roster_id));
      if (list.length < 2) return;
      pairs.push({
        matchupId: Number(k),
        a: Number(list[0].roster_id),
        b: Number(list[1].roster_id),
        aPoints: typeof list[0].points === "number" ? list[0].points : 0,
        bPoints: typeof list[1].points === "number" ? list[1].points : 0
      });
    });
  return pairs;
}

function teamAvgPPG(t, powerScores) {
  if (!t) return 105;
  const powerEstimate = (powerScores && typeof powerScores[t.rosterId] === "number")
    ? 95 + (powerScores[t.rosterId] - 50) * 0.6
    : 105;
  const gp = (t.wins || 0) + (t.losses || 0) + (t.ties || 0);
  if (gp === 0) return powerEstimate;
  const actualAvg = t.fpts / gp;
  const weight = gp / (gp + FAAB_SPREAD_REGRESSION_GAMES);
  return powerEstimate + (actualAvg - powerEstimate) * weight;
}

function computeSpreadLow(week, pair, teamsByRosterId, lineOverrides, powerScores) {
  const lo = Math.min(pair.a, pair.b);
  const hi = Math.max(pair.a, pair.b);
  const key = week + ":" + lo + ":" + hi;
  if (lineOverrides && typeof lineOverrides[key] === "number") {
    return { key, spreadLow: lineOverrides[key], isOverride: true };
  }
  const teamLo = teamsByRosterId[lo];
  const teamHi = teamsByRosterId[hi];
  const diff = teamAvgPPG(teamLo, powerScores) - teamAvgPPG(teamHi, powerScores);
  let margin = Math.round(diff * 2) / 2;
  if (Math.abs(margin % 1) < 0.001) margin += margin >= 0 ? 0.5 : -0.5;
  if (margin > FAAB_SPREAD_MAX_MARGIN) margin = FAAB_SPREAD_MAX_MARGIN;
  if (margin < -FAAB_SPREAD_MAX_MARGIN) margin = -FAAB_SPREAD_MAX_MARGIN;
  return { key, spreadLow: -margin, isOverride: false };
}

// Default lock = Thursday-night kickoff, 8:20 PM America/New_York = 5:20 PM America/Los_Angeles,
// for every week. Computed on the Pacific calendar so the November DST change does not shift
// the lock an hour early (fixed 7-day UTC steps did: Week 17 came out 4:20 PM PST).
const LOCK_TIME_ZONE = "America/Los_Angeles";
const WEEK1_THU_2026 = { year: 2026, month: 9, day: 10 };
const LOCK_LOCAL_HOUR = 17;
const LOCK_LOCAL_MINUTE = 20;

function zonedParts(ms, timeZone) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit"
  });
  const out = {};
  fmt.formatToParts(new Date(ms)).forEach((p) => { out[p.type] = p.value; });
  return {
    year: Number(out.year), month: Number(out.month), day: Number(out.day),
    hour: Number(out.hour), minute: Number(out.minute), second: Number(out.second)
  };
}

function zonedTimeToUtcMs(year, month, day, hour, minute, timeZone) {
  const wanted = Date.UTC(year, month - 1, day, hour, minute, 0);
  let guess = wanted;
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(guess, timeZone);
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const diff = wanted - asUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

function getDefaultLockTimeMs(week) {
  const w = Number(week);
  const dayMs = Date.UTC(WEEK1_THU_2026.year, WEEK1_THU_2026.month - 1, WEEK1_THU_2026.day) + (w - 1) * 7 * 24 * 60 * 60 * 1000;
  const d = new Date(dayMs);
  return zonedTimeToUtcMs(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), LOCK_LOCAL_HOUR, LOCK_LOCAL_MINUTE, LOCK_TIME_ZONE);
}

module.exports = {
  DEFAULT_LEAGUE_ID,
  DEFAULT_SEASON,
  NFL_SEASON_2026_WEEK1_THU_MS,
  fetchLeague,
  fetchUsers,
  fetchRosters,
  fetchMatchups,
  fetchNflState,
  fetchAllPlayers,
  fetchTradedPicks,
  buildTeamMap,
  buildMatchupPairs,
  teamAvgPPG,
  computeSpreadLow,
  getDefaultLockTimeMs,
  zonedTimeToUtcMs
};
