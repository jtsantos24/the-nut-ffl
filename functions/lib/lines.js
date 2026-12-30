"use strict";

const ENG = require("../sportsbook-engine.js");
const sleeper = require("./sleeper.js");
const power = require("./power.js");

async function getWeekLockTimeMs(db, season, week) {
  const schedSnap = await db.collection("sportsbook_config").doc("schedule").get();
  if (schedSnap.exists) {
    const data = schedSnap.data() || {};
    const bySeason = data.seasons && data.seasons[String(season)];
    if (bySeason && typeof bySeason[String(week)] === "number") {
      return bySeason[String(week)];
    }
    if (data.weeks && typeof data.weeks[String(week)] === "number") {
      return data.weeks[String(week)];
    }
  }
  return sleeper.getDefaultLockTimeMs(week);
}

async function loadLineOverrides(db) {
  const snap = await db.collection("faab_line_overrides").get();
  const out = {};
  snap.forEach((doc) => {
    const d = doc.data();
    if (d && typeof d.value === "number") {
      out[doc.id] = d.value;
    }
  });
  return out;
}

function overrideFor(week, rosterA, rosterB, lineOverrides) {
  const lo = Math.min(rosterA, rosterB);
  const hi = Math.max(rosterA, rosterB);
  const key = week + ":" + lo + ":" + hi;
  if (lineOverrides && typeof lineOverrides[key] === "number") return { key, value: lineOverrides[key] };
  return { key, value: null };
}

// Re-applies the CURRENT faab_line_overrides (and lock time) on top of a cached lines doc,
// so a commissioner override takes effect on the next bet without calling refreshLines.
// Uses the stored auto spread (autoSpreadLow, keyed by the lower rosterId) as the base.
function applyCurrentOverrides(docData, lineOverrides, lockTimeMs) {
  const week = Number(docData.week);
  const matchups = (docData.matchups || []).map((m) => {
    const lo = Math.min(m.rosterA, m.rosterB);
    const storedSpreadLow = m.rosterA === lo ? m.spreadA : m.spreadB;
    const autoSpreadLow = typeof m.autoSpreadLow === "number" ? m.autoSpreadLow : storedSpreadLow;
    const ov = overrideFor(week, m.rosterA, m.rosterB, lineOverrides);
    const spreadLow = ov.value !== null ? ov.value : autoSpreadLow;
    const spreadA = m.rosterA === lo ? spreadLow : -spreadLow;
    const spreadB = -spreadA;
    const mk = ENG.buildMatchupMarkets({
      week,
      pair: { a: m.rosterA, b: m.rosterB },
      spreadA,
      spreadB,
      ppgA: m.ppgA,
      ppgB: m.ppgB,
      lockTimeMs
    });
    return Object.assign({}, m, {
      autoSpreadLow,
      spreadA: mk.spread.a,
      spreadB: mk.spread.b,
      mlA: mk.ml.a,
      mlB: mk.ml.b,
      isOverride: ov.value !== null
    });
  });
  return Object.assign({}, docData, { lockTimeMs, matchups });
}

async function buildWeekLines(db, season, week, leagueId) {
  const [users, rosters, matchupsRaw, lineOverrides, lockTimeMs] = await Promise.all([
    sleeper.fetchUsers(leagueId),
    sleeper.fetchRosters(leagueId),
    sleeper.fetchMatchups(leagueId, week),
    loadLineOverrides(db),
    getWeekLockTimeMs(db, season, week)
  ]);
  const powerScores = await power.getPowerScores(leagueId, rosters);

  const { teamsByRosterId } = sleeper.buildTeamMap(users, rosters);
  const pairs = sleeper.buildMatchupPairs(matchupsRaw);

  const matchups = pairs.map((pair) => {
    const lo = Math.min(pair.a, pair.b);
    const autoInfo = sleeper.computeSpreadLow(week, pair, teamsByRosterId, null, powerScores);
    const info = sleeper.computeSpreadLow(week, pair, teamsByRosterId, lineOverrides, powerScores);
    const spreadA = pair.a === lo ? info.spreadLow : -info.spreadLow;
    const spreadB = -spreadA;
    const teamA = teamsByRosterId[pair.a] || { team: "Team " + pair.a };
    const teamB = teamsByRosterId[pair.b] || { team: "Team " + pair.b };
    const ppgA = sleeper.teamAvgPPG(teamsByRosterId[pair.a], powerScores);
    const ppgB = sleeper.teamAvgPPG(teamsByRosterId[pair.b], powerScores);

    const mk = ENG.buildMatchupMarkets({
      week,
      pair,
      spreadA,
      spreadB,
      ppgA,
      ppgB,
      lockTimeMs
    });

    return {
      matchupId: pair.matchupId,
      rosterA: pair.a,
      rosterB: pair.b,
      teamAName: teamA.team,
      teamBName: teamB.team,
      autoSpreadLow: autoInfo.spreadLow,
      spreadA: mk.spread.a,
      spreadB: mk.spread.b,
      mlA: mk.ml.a,
      mlB: mk.ml.b,
      totalLine: mk.ou.total,
      ppgA,
      ppgB,
      isOverride: info.isOverride
    };
  });

  const propsRaw = ENG.buildWeeklyProps(week, pairs, teamsByRosterId, null, lockTimeMs);
  const props = propsRaw.map((p) => {
    const out = {
      propId: p.propId,
      propKind: p.propKind,
      group: p.group,
      question: p.question,
      threshold: Number(p.threshold || 0),
      choices: p.choices.map((c) => ({ side: c.side, label: c.label, odds: Number(c.odds || 100) }))
    };
    if (p.rosterA != null) out.rosterA = Number(p.rosterA);
    if (p.rosterB != null) out.rosterB = Number(p.rosterB);
    return out;
  });

  return {
    season,
    week,
    leagueId,
    lockTimeMs,
    generatedAt: new Date().toISOString(),
    powerScoresUsed: powerScores ? true : false,
    matchups,
    props
  };
}

async function getOrCreateWeekLines(db, opts) {
  const season = String((opts && opts.season) || sleeper.DEFAULT_SEASON);
  const week = Number(opts && opts.week);
  const leagueId = String((opts && opts.leagueId) || sleeper.DEFAULT_LEAGUE_ID);
  const forceRefresh = Boolean(opts && opts.forceRefresh);

  if (!Number.isInteger(week) || week < 1 || week > 18) {
    const err = new Error("Invalid week");
    err.httpStatus = 400;
    err.code = "invalid-argument";
    throw err;
  }

  const docId = season + "_" + week;
  const ref = db.collection("sportsbook_lines").doc(docId);

  if (!forceRefresh) {
    const existing = await ref.get();
    if (existing.exists) {
      const [lineOverrides, lockTimeMs] = await Promise.all([
        loadLineOverrides(db),
        getWeekLockTimeMs(db, season, week)
      ]);
      return applyCurrentOverrides(existing.data() || {}, lineOverrides, lockTimeMs);
    }
  }

  const docData = await buildWeekLines(db, season, week, leagueId);
  await ref.set(docData);
  return docData;
}

module.exports = {
  getWeekLockTimeMs,
  getOrCreateWeekLines,
  applyCurrentOverrides
};
