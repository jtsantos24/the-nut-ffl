"use strict";

// Server-side replica of the client's Power Score computation (index.html computePowerRankings)
// and Power-Score-blended teamAvgPPG (index.html ~8072), so server lines equal the lines the
// site displays. Keep in sync with index.html if the Power Rankings formula changes.

const sleeper = require("./sleeper.js");

const POWER_WEIGHTS = { production: 0.30, roster: 0.25, dynasty: 0.20, draft: 0.10, recent: 0.10, record: 0.05 };
const FAAB_SPREAD_REGRESSION_GAMES = 3;
const POWER_INPUT_SEASON = "2026";
const POWER_CACHE_TTL_MS = 10 * 60 * 1000;

let powerCache = { key: "", at: 0, scores: null };

function minMaxNormalize(teams, valuesObj, invert) {
  const vals = [];
  teams.forEach((t) => {
    const v = valuesObj[t.rosterId];
    if (v !== null && v !== undefined) vals.push(v);
  });
  const result = {};
  if (vals.length === 0) {
    teams.forEach((t) => { result[t.rosterId] = 50; });
    return result;
  }
  const min = Math.min.apply(null, vals), max = Math.max.apply(null, vals);
  const range = (max - min) || 1;
  teams.forEach((t) => {
    const v = valuesObj[t.rosterId];
    if (v === null || v === undefined) { result[t.rosterId] = 50; return; }
    let norm = ((v - min) / range) * 100;
    if (invert) norm = 100 - norm;
    result[t.rosterId] = norm;
  });
  return result;
}

function computeProductionAndRecent(teams, history) {
  const weeklyByRoster = {};
  history.forEach((entry) => {
    if (String(entry.season) !== POWER_INPUT_SEASON || !Array.isArray(entry.data)) return;
    entry.data.forEach((m) => {
      if (typeof m.points !== "number" || m.points === 0) return;
      if (!weeklyByRoster[m.roster_id]) weeklyByRoster[m.roster_id] = [];
      weeklyByRoster[m.roster_id].push({ week: entry.week, points: m.points });
    });
  });
  const production = {}, recent = {};
  Object.keys(weeklyByRoster).forEach((rid) => {
    const list = weeklyByRoster[rid].sort((a, b) => a.week - b.week);
    production[rid] = list.reduce((s, x) => s + x.points, 0) / list.length;
    const last = list.slice(-3);
    recent[rid] = last.reduce((s, x) => s + x.points, 0) / last.length;
  });
  return { production, recent };
}

function computeRosterAndDynasty(teams, allPlayers) {
  const rosterRaw = {}, dynastyRaw = {}, eliteYoungCount = {};
  teams.forEach((t) => {
    const starterIds = (t.starters || []).filter((id) => id && id !== "0");
    const allIds = (t.players || []).filter((id) => id && id !== "0");
    let totalRank = 0, rankCnt = 0;
    starterIds.forEach((pid) => {
      const p = allPlayers ? allPlayers[pid] : null;
      if (p && typeof p.search_rank === "number" && p.search_rank < 9999) { totalRank += p.search_rank; rankCnt++; }
    });
    rosterRaw[t.rosterId] = rankCnt > 0 ? (totalRank / rankCnt) : null;

    let totalAge = 0, ageCnt = 0, elite = 0;
    allIds.forEach((pid) => {
      const p = allPlayers ? allPlayers[pid] : null;
      if (p && typeof p.age === "number") {
        totalAge += p.age; ageCnt++;
        if (p.age < 24 && typeof p.search_rank === "number" && p.search_rank < 200) elite++;
      }
    });
    dynastyRaw[t.rosterId] = ageCnt > 0 ? (totalAge / ageCnt) : null;
    eliteYoungCount[t.rosterId] = elite;
  });
  return { rosterRaw, dynastyRaw, eliteYoungCount };
}

function computeDraftCapital(teams, tradedPicks) {
  const pickValue = { 1: 1.0, 2: 0.5, 3: 0.25, 4: 0.125 };
  const capital = {};
  teams.forEach((t) => { capital[t.rosterId] = 0; });
  const seasons = {};
  (tradedPicks || []).forEach((p) => { seasons[p.season] = true; });
  const seasonList = Object.keys(seasons);
  if (seasonList.length === 0) {
    const baseline = pickValue[1] + pickValue[2] + pickValue[3] + pickValue[4];
    teams.forEach((t) => { capital[t.rosterId] = baseline; });
    return capital;
  }
  seasonList.forEach((season) => {
    for (let round = 1; round <= 4; round++) {
      teams.forEach((t) => {
        let owner = t.rosterId;
        const trade = (tradedPicks || []).find((p) =>
          String(p.season) === String(season) && p.round === round && p.roster_id === t.rosterId
        );
        if (trade) owner = trade.owner_id;
        capital[owner] = (capital[owner] || 0) + (pickValue[round] || 0);
      });
    }
  });
  return capital;
}

// teams: [{ rosterId, wins, losses, ties, starters, players }]
// history: [{ season, week, data }] for the 2026 season
function computePowerScores(teams, history, allPlayers, tradedPicks) {
  const prAndRecent = computeProductionAndRecent(teams, history || []);
  const rosterAndDynasty = computeRosterAndDynasty(teams, allPlayers);
  const draftCapitalRaw = computeDraftCapital(teams, tradedPicks);

  const recordRaw = {};
  teams.forEach((t) => {
    const gp = t.wins + t.losses + t.ties;
    recordRaw[t.rosterId] = gp > 0 ? ((t.wins + t.ties * 0.5) / gp) : null;
  });

  const prodNorm = minMaxNormalize(teams, prAndRecent.production, false);
  const recentNorm = minMaxNormalize(teams, prAndRecent.recent, false);
  const rosterNorm = minMaxNormalize(teams, rosterAndDynasty.rosterRaw, true);
  const dynastyNorm = minMaxNormalize(teams, rosterAndDynasty.dynastyRaw, true);
  const draftNorm = minMaxNormalize(teams, draftCapitalRaw, false);
  const recordNorm = minMaxNormalize(teams, recordRaw, false);

  teams.forEach((t) => {
    const bonus = Math.min(10, (rosterAndDynasty.eliteYoungCount[t.rosterId] || 0) * 2);
    dynastyNorm[t.rosterId] = Math.min(100, dynastyNorm[t.rosterId] + bonus);
  });

  const scores = {};
  teams.forEach((t) => {
    scores[t.rosterId] =
      prodNorm[t.rosterId] * POWER_WEIGHTS.production +
      rosterNorm[t.rosterId] * POWER_WEIGHTS.roster +
      dynastyNorm[t.rosterId] * POWER_WEIGHTS.dynasty +
      draftNorm[t.rosterId] * POWER_WEIGHTS.draft +
      recentNorm[t.rosterId] * POWER_WEIGHTS.recent +
      recordNorm[t.rosterId] * POWER_WEIGHTS.record;
  });
  return scores;
}

// Same formula as index.html teamAvgPPG.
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

function powerTeamsFromRosters(rosters) {
  return (rosters || []).map((r) => {
    const s = r.settings || {};
    return {
      rosterId: r.roster_id,
      wins: s.wins || 0,
      losses: s.losses || 0,
      ties: s.ties || 0,
      starters: r.starters || [],
      players: r.players || []
    };
  });
}

async function fetchSeasonHistory(leagueId) {
  const reqs = [];
  for (let w = 1; w <= 17; w++) {
    reqs.push(
      sleeper.fetchMatchups(leagueId, w)
        .then((data) => ({ season: POWER_INPUT_SEASON, week: w, data }))
        .catch(() => ({ season: POWER_INPUT_SEASON, week: w, data: null }))
    );
  }
  return Promise.all(reqs);
}

// Returns { rosterId: powerScore } or null when inputs can't be loaded and nothing is cached.
async function getPowerScores(leagueId, rosters) {
  const key = String(leagueId || sleeper.DEFAULT_LEAGUE_ID);
  const now = Date.now();
  if (powerCache.scores && powerCache.key === key && now - powerCache.at < POWER_CACHE_TTL_MS) {
    return powerCache.scores;
  }
  try {
    const [history, allPlayers, tradedPicks] = await Promise.all([
      fetchSeasonHistory(key),
      sleeper.fetchAllPlayers().catch(() => null),
      sleeper.fetchTradedPicks(key).catch(() => [])
    ]);
    const scores = computePowerScores(powerTeamsFromRosters(rosters), history, allPlayers, tradedPicks || []);
    powerCache = { key, at: now, scores };
    return scores;
  } catch (err) {
    if (powerCache.scores && powerCache.key === key) return powerCache.scores;
    return null;
  }
}

function clearPowerCache() {
  powerCache = { key: "", at: 0, scores: null };
}

module.exports = {
  POWER_WEIGHTS,
  computePowerScores,
  teamAvgPPG,
  getPowerScores,
  clearPowerCache
};
