/* ==========================================================================
   THE NUT FFL — TRADE VALUE ENGINE (preview)
   League-scored NFL stats for 2024–2026, cached, plus a pluggable value model.

   Data source: Sleeper season totals  /v1/stats/nfl/regular/<season>
   (3 requests, ~280 KB gzip each) instead of 54 weekly files (~4.5 MB gzip).
   Verified offline: for every player, the season totals of every scoring key
   equal the sum of that player's weekly stats (weeks 1–18), and the season
   "gp" equals the number of weeks with gp > 0. League scoring is linear, so
   season points / gp == average of the weekly league-scored points.

   "Played" rule: a game counts if gp > 0. Weeks where a player was only
   active (gms_active) with no gp are excluded. The few snap-but-no-gp weeks
   in the data are special-teams-only appearances with no fantasy stats.
   ========================================================================== */
(function () {
  "use strict";

  const VALUE_SEASONS = [
    { season: 2026, leagueId: "1333691133745704960", weight: 0.5 },
    { season: 2025, leagueId: "1180316624798797824", weight: 0.3 },
    { season: 2024, leagueId: "1053587508728012800", weight: 0.2 }
  ];
  const CACHE_VERSION = "v1";
  const CACHE_MAX_AGE_MS = 6 * 60 * 60 * 1000; // current season keeps changing
  const CONCURRENCY = 3;

  // ------------------------------------------------------------------
  // Scoring
  // ------------------------------------------------------------------
  function scoreStats(stats, scoring) {
    let pts = 0;
    for (const k in scoring) {
      const w = Number(scoring[k]);
      if (!w) continue;
      const v = Number(stats[k]);
      if (v) pts += v * w;
    }
    return Math.round(pts * 100) / 100;
  }

  // Played rule: gp > 0.
  function gamesPlayed(stats) {
    const gp = Number(stats && stats.gp);
    return gp > 0 ? gp : 0;
  }

  function scoringSignature(scoring) {
    const keys = Object.keys(scoring || {}).filter(k => Number(scoring[k])).sort();
    let h = 5381;
    const str = keys.map(k => k + "=" + scoring[k]).join(",");
    for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }

  // ------------------------------------------------------------------
  // Cache (memory + localStorage of the compact scored result)
  // ------------------------------------------------------------------
  const mem = new Map();

  function readCache(key) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      if (!obj || !obj.t || Date.now() - obj.t > CACHE_MAX_AGE_MS) return null;
      return obj.d;
    } catch (_) { return null; }
  }
  function writeCache(key, data) {
    try { localStorage.setItem(key, JSON.stringify({ t: Date.now(), d: data })); } catch (_) {}
  }

  async function getJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
    return res.json();
  }

  async function pool(items, limit, fn) {
    const out = new Array(items.length);
    let i = 0;
    async function worker() {
      while (i < items.length) { const cur = i++; out[cur] = await fn(items[cur], cur); }
    }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return out;
  }

  // Returns { season, weight, scoring, players: { pid: [leaguePts, gp] }, source }
  async function loadSeason(def, coreSeason) {
    let scoring = coreSeason && coreSeason.league && coreSeason.league.scoring_settings;
    if (!scoring) {
      const lg = await getJson("https://api.sleeper.app/v1/league/" + def.leagueId);
      scoring = lg.scoring_settings || {};
    }
    const key = "nut_tradeval_" + CACHE_VERSION + "_" + def.season + "_" + scoringSignature(scoring);
    if (mem.has(key)) return mem.get(key);
    const cached = readCache(key);
    if (cached && cached.players) {
      const r = { season: def.season, weight: def.weight, scoring, players: cached.players, source: "cache" };
      mem.set(key, r);
      return r;
    }
    const raw = await getJson("https://api.sleeper.app/v1/stats/nfl/regular/" + def.season);
    const players = {};
    Object.keys(raw || {}).forEach(pid => {
      const st = raw[pid];
      if (!st || pid.indexOf("TEAM") === 0) return;
      const gp = gamesPlayed(st);
      if (!gp) return; // never played this season
      players[pid] = [scoreStats(st, scoring), gp];
    });
    writeCache(key, { players });
    const r = { season: def.season, weight: def.weight, scoring, players, source: "network" };
    mem.set(key, r);
    return r;
  }

  let dataPromise = null;
  // seasonsData: { seasons: { 2026: {...}, 2025: {...}, 2024: {...} }, weights, loadedAt, errors }
  function loadSeasonsData(core) {
    if (dataPromise) return dataPromise;
    dataPromise = (async () => {
      const coreBySeason = {};
      ((core && core.seasons) || []).forEach(s => { coreBySeason[s.season] = s; });
      const errors = [];
      const results = await pool(VALUE_SEASONS, CONCURRENCY, def =>
        loadSeason(def, coreBySeason[def.season]).catch(err => { errors.push(def.season + ": " + err.message); return null; })
      );
      const seasons = {};
      const weights = {};
      results.forEach((r, i) => {
        weights[VALUE_SEASONS[i].season] = VALUE_SEASONS[i].weight;
        if (r) seasons[r.season] = r;
      });
      if (!Object.keys(seasons).length) { dataPromise = null; throw new Error(errors.join("; ") || "No stats"); }
      return { seasons, weights, loadedAt: Date.now(), errors };
    })();
    return dataPromise;
  }

  // ------------------------------------------------------------------
  // VALUE MODELS (pluggable)
  // Each model: (player, seasonsData, options) => result
  //   player: Sleeper player id (string) or { id|player_id|pid, ...info }
  //   result: { value, model, seasons: [{season, weight, pts, gp, ppg, usedWeight}], games, seasonsUsed }
  // To swap or blend in age curves, positional / superflex / IDP scaling or an
  // external market value later, register another model and call
  // setValueModel(name), or pass options.model.
  // ------------------------------------------------------------------
  function pidOf(player) {
    if (player == null) return "";
    if (typeof player === "object") return String(player.id || player.player_id || player.pid || "");
    return String(player);
  }

  function weightedPpg(player, seasonsData, options) {
    const pid = pidOf(player);
    const weights = (options && options.weights) || seasonsData.weights || {};
    const rows = [];
    let wSum = 0, acc = 0, games = 0;
    Object.keys(seasonsData.seasons).map(Number).sort((a, b) => b - a).forEach(season => {
      const sd = seasonsData.seasons[season];
      const rec = sd.players[pid];
      const weight = Number(weights[season] != null ? weights[season] : sd.weight) || 0;
      if (!rec || !(rec[1] > 0)) {
        rows.push({ season, weight, pts: rec ? rec[0] : null, gp: 0, ppg: null, usedWeight: 0 });
        return;
      }
      const ppg = rec[0] / rec[1];
      rows.push({ season, weight, pts: rec[0], gp: rec[1], ppg, usedWeight: 0 });
      wSum += weight; acc += weight * ppg; games += rec[1];
    });
    // Reweight across the seasons the player actually played (normalize).
    if (wSum > 0) rows.forEach(r => { if (r.ppg != null) r.usedWeight = r.weight / wSum; });
    return {
      value: wSum > 0 ? acc / wSum : null,
      model: "weightedPpg",
      seasons: rows,
      games,
      seasonsUsed: rows.filter(r => r.ppg != null).length
    };
  }

  const MODELS = { weightedPpg };
  let activeModel = "weightedPpg";

  function computePlayerValue(player, seasonsData, options) {
    const name = (options && options.model) || activeModel;
    const fn = MODELS[name] || MODELS.weightedPpg;
    return fn(player, seasonsData, options || {});
  }

  function registerValueModel(name, fn) { if (typeof fn === "function") MODELS[name] = fn; }
  function setValueModel(name) { if (MODELS[name]) activeModel = name; return activeModel; }

  window.NutTradeValues = {
    VALUE_SEASONS,
    loadSeasonsData,
    computePlayerValue,
    registerValueModel,
    setValueModel,
    scoreStats,
    gamesPlayed,
    models: () => Object.keys(MODELS)
  };
})();
