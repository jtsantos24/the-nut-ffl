"use strict";

const sleeper = require("./sleeper.js");

async function backfillFaabAccounts(db, opts) {
  const season = String((opts && opts.season) || sleeper.DEFAULT_SEASON);
  const leagueId = String((opts && opts.leagueId) || sleeper.DEFAULT_LEAGUE_ID);
  const dryRun = Boolean(opts && opts.dryRun);

  const [league, users, rosters, spreadSnap, marketSnap] = await Promise.all([
    sleeper.fetchLeague(leagueId),
    sleeper.fetchUsers(leagueId),
    sleeper.fetchRosters(leagueId),
    db.collection("faab_wagers").get(),
    db.collection("faab_market_wagers").get()
  ]);

  const startingBudget =
    league && league.settings && typeof league.settings.waiver_budget === "number" && league.settings.waiver_budget > 0
      ? league.settings.waiver_budget
      : 100;

  const { teamsByOwnerId } = sleeper.buildTeamMap(users, rosters);

  const statsByOwner = {};
  function ensureOwner(ownerId) {
    if (!statsByOwner[ownerId]) {
      statsByOwner[ownerId] = { openStake: 0, settledNet: 0, wagerCount: 0 };
    }
    return statsByOwner[ownerId];
  }

  function accumulateDoc(doc) {
    const w = doc.data() || {};
    const ownerId = w.ownerId ? String(w.ownerId) : "";
    if (!ownerId) return;
    const amt = Math.round(Number(w.amount || 0));
    const payout = Math.round(Number(w.potentialPayout || amt * 2));
    const st = ensureOwner(ownerId);
    st.wagerCount += 1;
    if (w.status === "pending") {
      st.openStake += amt;
    } else if (w.status === "lost") {
      st.settledNet -= amt;
    } else if (w.status === "won") {
      st.settledNet += payout - amt;
    }
  }

  spreadSnap.forEach(accumulateDoc);
  marketSnap.forEach(accumulateDoc);

  const nowIso = new Date().toISOString();
  const accounts = [];
  const batch = db.batch();

  Object.keys(teamsByOwnerId).forEach((ownerId) => {
    const team = teamsByOwnerId[ownerId];
    const sleeperRemaining = Math.max(0, startingBudget - (team.waiverBudgetUsed || 0));
    const st = statsByOwner[ownerId] || { openStake: 0, settledNet: 0, wagerCount: 0 };
    const available = sleeperRemaining + st.settledNet - st.openStake;
    const record = {
      ownerId,
      rosterId: team.rosterId,
      team: team.team,
      season,
      sleeperStartingBudget: startingBudget,
      sleeperRemaining,
      openStake: st.openStake,
      settledNet: st.settledNet,
      available,
      updatedAt: nowIso
    };
    accounts.push(record);
    if (!dryRun) {
      batch.set(db.collection("faab_accounts").doc(ownerId), record);
    }
  });

  if (!dryRun && accounts.length > 0) {
    await batch.commit();
  }

  return {
    ok: true,
    dryRun,
    season,
    startingBudget,
    accountCount: accounts.length,
    accounts
  };
}

module.exports = {
  backfillFaabAccounts
};
