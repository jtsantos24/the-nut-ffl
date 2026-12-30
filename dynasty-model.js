/* ==========================================================================
   THE NUT FFL — DYNASTY TRADE VALUE MODEL (preview)
   Implements section 3 of the dynasty trade-value research:
     A. Market values (Stats Guy Fantasy -> cached copy -> DynastyProcess ->
        committed snapshot -> production only), normalized to 0–10,000.
     B. League production: weighted PPG 2024–26 (trade-values.js), turned into a
        position-relative z-score against replacement and elite levels.
     C. Age curve applied to production only.
     D. Production mapped onto the market scale (IDP by defender rank).
     E. Blend: Value = (1 - wp) * M + wp * Prod, wp = 0.35 * g / (g + 6).
     F/G. Draft picks owned by each team, valued by the original team's slot.
   Registers the "dynasty" model with window.NutTradeValues.
   ========================================================================== */
(function () {
  "use strict";

  const NTV = window.NutTradeValues;
  if (!NTV) return;

  const MARKET_TTL_MS = 8 * 60 * 60 * 1000;       // fresh cache: 6–12 h
  const MARKET_STALE_MAX_MS = 7 * 24 * 60 * 60 * 1000; // stale Stats Guy copy allowed up to 7 days
  const SG_RANKINGS = "https://api.statsguyfantasy.com/api/v1/rankings?format=sf_dynasty&tep=std&passTd=4pt&idp=std&limit=1000";
  const SG_PICKS = "https://api.statsguyfantasy.com/api/v1/picks?format=sf_dynasty&teams=12&tep=std&passTd=4pt&idp=std";
  const DP_BASE = "https://cdn.jsdelivr.net/gh/dynastyprocess/data@master/files/";
  const SNAPSHOT_URL = "trade-values-snapshot.json";
  const CACHE_KEY = "nut_market_v1";

  const OFFENSE = ["QB", "RB", "WR", "TE"];
  const IDP = ["DL", "LB", "DB"];
  const REPLACEMENT_RANK = { QB: 28, RB: 36, WR: 42, TE: 16, DL: 32, LB: 34, DB: 33 };
  const MIN_POOL_GAMES = 6;
  const IDP_ANCHOR_RANK = 55;   // best defender maps to this offensive market rank (tunable)
  const IDP_RANK_STEP = 2;
  const PROD_ONLY_CEILING = { QB: 8500, RB: 8500, WR: 9500, TE: 5000 };
  const AGE_CURVES = {
    QB: [[23, 1.08], [26, 1.05], [30, 1.00], [32, .90], [34, .78], [36, .62], [38, .45]],
    RB: [[22, 1.10], [24, 1.02], [25, .95], [26, .85], [27, .72], [28, .58], [29, .45], [31, .30]],
    WR: [[22, 1.10], [24, 1.06], [26, 1.00], [27, .94], [28, .85], [29, .73], [30, .60], [32, .40], [34, .25]],
    TE: [[22, 1.06], [24, 1.05], [26, 1.00], [28, .94], [29, .86], [30, .76], [31, .64], [33, .45], [35, .30]],
    DL: [[22, 1.08], [24, 1.05], [26, 1.00], [28, .95], [29, .88], [30, .78], [31, .67], [33, .48], [35, .32]],
    LB: [[22, 1.08], [24, 1.05], [26, 1.00], [28, .92], [29, .82], [30, .70], [31, .58], [33, .40]],
    DB: [[22, 1.08], [24, 1.04], [26, 1.00], [27, .93], [28, .82], [29, .70], [30, .58], [32, .40]]
  };
  // Static Stats Guy pick table (0–10,000), used only if no market pick data loads.
  const STATIC_PICKS = {
    1: { early: 3724, mid: 1940, late: 1125 },
    2: { early: 756, mid: 550, late: 413 },
    3: { early: 250, mid: 210, late: 183 },
    4: { early: 141, mid: 129, late: 116 }
  };

  function posGroup(p) {
    const x = p && p.position;
    if (OFFENSE.indexOf(x) >= 0) return x;
    if (["DL", "DE", "DT", "NT", "EDGE"].indexOf(x) >= 0) return "DL";
    if (["LB", "ILB", "OLB", "MLB"].indexOf(x) >= 0) return "LB";
    if (["DB", "CB", "S", "SS", "FS"].indexOf(x) >= 0) return "DB";
    return null;
  }

  function ageOf(p, asOf) {
    if (!p) return null;
    if (p.birth_date) {
      const b = new Date(p.birth_date + "T00:00:00Z");
      if (!isNaN(b)) return (asOf - b.getTime()) / (365.25 * 86400000);
    }
    return typeof p.age === "number" ? p.age : null;
  }

  function ageFactor(group, age) {
    const c = AGE_CURVES[group];
    if (!c || age == null || !isFinite(age)) return 1;
    if (age <= c[0][0]) return c[0][1];
    for (let i = 0; i < c.length - 1; i++) {
      const [x1, y1] = c[i], [x2, y2] = c[i + 1];
      if (age <= x2) return y1 + (y2 - y1) * (age - x1) / (x2 - x1);
    }
    return c[c.length - 1][1];
  }

  async function getJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
    return res.json();
  }
  async function getText(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
    return res.text();
  }

  // Minimal CSV parser (handles quoted fields and commas inside quotes).
  function parseCsv(text) {
    const rows = [];
    let row = [], field = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
        else field += ch;
      } else if (ch === '"') q = true;
      else if (ch === ",") { row.push(field); field = ""; }
      else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        row.push(field); rows.push(row); row = []; field = "";
      } else field += ch;
    }
    if (field || row.length) { row.push(field); rows.push(row); }
    const head = rows.shift() || [];
    return rows.filter(r => r.length > 1).map(r => { const o = {}; head.forEach((h, i) => { o[h] = r[i]; }); return o; });
  }

  function normName(s) {
    return String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, "").replace(/[^a-z]/g, "");
  }

  // ------------------------------------------------------------------
  // Market sources. Each returns a raw (un-normalized) market object:
  // { source, label, asOf, players: {pid: raw}, picks: [{year, round, variant, value}], kind }
  // ------------------------------------------------------------------
  async function fetchStatsGuy() {
    const [rk, pk] = await Promise.all([getJson(SG_RANKINGS), getJson(SG_PICKS)]);
    const list = rk && rk.rankings;
    const plist = pk && pk.picks;
    if (!Array.isArray(list) || !list.length || !Array.isArray(plist) || !plist.length) throw new Error("Stats Guy returned empty data");
    const players = {};
    list.forEach(x => { if (x && x.id != null && isFinite(Number(x.value))) players[String(x.id)] = Number(x.value); });
    const picks = plist.filter(x => x && x.value && isFinite(Number(x.value.sf_dynasty)))
      .map(x => ({ year: Number(x.year), round: Number(x.round), variant: x.variant, value: Number(x.value.sf_dynasty) }));
    if (!Object.keys(players).length || !picks.length) throw new Error("Stats Guy data invalid");
    return { source: "statsguy", label: "Stats Guy Fantasy", asOf: rk.asOf || null, players, picks, kind: "sg" };
  }

  async function fetchDynastyProcess(playersDb) {
    const [valsTxt, idsTxt, picksTxt] = await Promise.all([
      getText(DP_BASE + "values.csv"), getText(DP_BASE + "db_playerids.csv"), getText(DP_BASE + "values-picks.csv")
    ]);
    const ids = parseCsv(idsTxt);
    const fpToSleeper = {};
    ids.forEach(r => { if (r.fantasypros_id && r.fantasypros_id !== "NA" && r.sleeper_id && r.sleeper_id !== "NA") fpToSleeper[r.fantasypros_id] = String(r.sleeper_id); });
    const byName = {};
    Object.keys(playersDb || {}).forEach(pid => {
      const p = playersDb[pid];
      if (!p) return;
      const nm = normName(p.full_name || ((p.first_name || "") + " " + (p.last_name || "")));
      const g = posGroup(p);
      if (nm && g) byName[nm + "|" + g] = byName[nm + "|" + g] || pid;
    });
    const vals = parseCsv(valsTxt);
    const players = {};
    let asOf = null, matched = 0;
    vals.forEach(r => {
      if (r.pos === "PICK") return;
      const v = Number(r.value_2qb);
      if (!isFinite(v)) return;
      asOf = asOf || r.scrape_date;
      let pid = fpToSleeper[r.fp_id];
      if (!pid) pid = byName[normName(r.player) + "|" + posGroup({ position: r.pos })];
      if (pid) { players[pid] = v; matched++; }
    });
    if (!matched) throw new Error("DynastyProcess data invalid");
    // Picks: individual-slot rows ("2026 Pick R.SS" labels) give the shape for the upcoming draft.
    const slotRows = parseCsv(picksTxt).filter(r => r.pick && r.pick !== "NA" && /Pick \d\.\d\d/.test(r.player))
      .sort((a, b) => Number(a.pick) - Number(b.pick));
    return { source: "dynastyprocess", label: "DynastyProcess (GPL-3.0)", asOf, players, picks: [], dpSlotEcr: slotRows.map(r => Number(r.ecr_2qb)), kind: "dp" };
  }

  async function fetchSnapshot() {
    const s = await getJson(SNAPSHOT_URL);
    if (!s || !s.players || !Object.keys(s.players).length) throw new Error("snapshot invalid");
    return { source: "snapshot", label: "Saved " + (s.source || "Stats Guy Fantasy") + " snapshot", asOf: s.asOf || null, players: s.players, picks: s.picks || [], kind: "sg" };
  }

  function readMarketCache() {
    try { const raw = localStorage.getItem(CACHE_KEY); return raw ? JSON.parse(raw) : null; } catch (_) { return null; }
  }
  function writeMarketCache(m) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), m })); } catch (_) {}
  }

  let marketPromise = null;
  function loadMarket(playersDb) {
    if (marketPromise) return marketPromise;
    marketPromise = (async () => {
      const notes = [];
      const cached = readMarketCache();
      const cacheAge = cached && cached.t ? Date.now() - cached.t : Infinity;
      if (cached && cached.m && cached.m.source === "statsguy" && cacheAge < MARKET_TTL_MS) {
        return Object.assign({}, cached.m, { fromCache: true, notes });
      }
      try {
        const m = await fetchStatsGuy();
        writeMarketCache(m);
        return Object.assign(m, { notes });
      } catch (e) { notes.push("Stats Guy unavailable: " + e.message); }
      if (cached && cached.m && cached.m.source === "statsguy" && cacheAge < MARKET_STALE_MAX_MS) {
        notes.push("Using a saved Stats Guy copy from " + new Date(cached.t).toLocaleDateString());
        return Object.assign({}, cached.m, { fromCache: true, notes });
      }
      try {
        const m = await fetchDynastyProcess(playersDb);
        return Object.assign(m, { notes });
      } catch (e) { notes.push("DynastyProcess unavailable: " + e.message); }
      try {
        const m = await fetchSnapshot();
        return Object.assign(m, { notes });
      } catch (e) { notes.push("Snapshot unavailable: " + e.message); }
      return { source: "none", label: "No market data (production only)", asOf: null, players: {}, picks: [], kind: "none", notes };
    })();
    return marketPromise;
  }

  // ------------------------------------------------------------------
  // Build the full model context once data is loaded.
  // ------------------------------------------------------------------
  function normalizeMarket(market) {
    const out = { M: {}, T: null, picks: {}, pickYears: [], slotCurve: null };
    const raw = market.players || {};
    if (market.kind === "dp") {
      // T = max over offensive players; flatten DP curve: (raw/T)^(0.018/0.0235)
      return out; // filled by caller with position info
    }
    return out;
  }

  let ctxPromise = null;
  /**
   * ctx: {
   *   market, M: {pid: 0-10000}, players: {pid: {...}}, model info,
   *   prod: {pid: {ppg, games, group, z, age, ageFactor, score, prod, idpRank}},
   *   values: {pid: result}, pickTiers(year, round) ...
   * }
   */
  function buildContext(core, seasonsData, market) {
    const playersDb = (core && core.players) || {};
    const seasons = (core && core.seasons) || [];
    const latest = seasons[seasons.length - 1] || {};
    const rostered = new Set();
    Object.values(latest.rosters || {}).forEach(r => {
      (r.players || []).forEach(pid => rostered.add(String(pid)));
    });
    // IR players are on the roster too
    const asOf = Date.now();

    // ---- A. Market normalization ----
    const rawM = market.players || {};
    const groupOf = pid => posGroup(playersDb[pid]);
    let T = 0;
    Object.keys(rawM).forEach(pid => {
      const g = groupOf(pid);
      if (g && OFFENSE.indexOf(g) >= 0) T = Math.max(T, Number(rawM[pid]) || 0);
    });
    const M = {};
    const isDp = market.kind === "dp";
    const dpScale = v => (v > 0 && T > 0) ? 10000 * Math.pow(v / T, 0.018 / 0.0235) : 0;
    const sgScale = v => T > 0 ? 10000 * v / T : 0;
    Object.keys(rawM).forEach(pid => {
      const v = Number(rawM[pid]) || 0;
      M[pid] = isDp ? dpScale(v) : sgScale(v);
    });
    const hasMarket = market.kind !== "none" && T > 0;

    // ---- B/C. Production ----
    const prod = {};
    const universe = new Set(Object.keys(playersDb).filter(pid => groupOf(pid)));
    const cand = new Set([...universe].filter(pid => rostered.has(pid) || rawM[pid] != null));
    // include everyone with stats in any season
    Object.values((seasonsData && seasonsData.seasons) || {}).forEach(sd => Object.keys(sd.players).forEach(pid => { if (groupOf(pid)) cand.add(pid); }));
    cand.forEach(pid => {
      const p = playersDb[pid] || {};
      const g = groupOf(pid);
      const w = seasonsData ? NTV.computePlayerValue(pid, seasonsData, { model: "weightedPpg" }) : { value: null, games: 0 };
      const age = ageOf(p, asOf);
      prod[pid] = {
        pid, group: g, ppg: w.value, games: w.games || 0, seasons: w.seasons,
        age, ageFactor: ageFactor(g, age),
        eligible: !!(p.team || rostered.has(pid)),
        z: null, score: null, prod: null, idpRank: null
      };
    });

    const byGroup = {};
    Object.values(prod).forEach(d => { (byGroup[d.group] = byGroup[d.group] || []).push(d); });
    const refs = {};
    Object.keys(byGroup).forEach(g => {
      const pool = byGroup[g].filter(d => d.eligible && d.ppg != null && d.games >= MIN_POOL_GAMES)
        .map(d => d.ppg).sort((a, b) => b - a);
      const R = REPLACEMENT_RANK[g];
      const B = pool.length ? pool[Math.min(R, pool.length) - 1] : 0;
      const U = pool.length ? pool.slice(0, 3).reduce((a, b) => a + b, 0) / Math.min(3, pool.length) : 0;
      refs[g] = { B, U, poolSize: pool.length };
      byGroup[g].forEach(d => {
        if (d.ppg == null) return;
        const c = d.games / (d.games + 6);
        const adjusted = c * d.ppg + (1 - c) * B;
        const z = U > B ? (adjusted - B) / (U - B) : 0;
        d.z = Math.max(0, Math.min(1.15, z));
        d.score = d.z * d.ageFactor;
      });
    });

    // ---- D. Production on the market scale ----
    const ceiling = {};
    OFFENSE.forEach(g => {
      if (!hasMarket) { ceiling[g] = PROD_ONLY_CEILING[g]; return; }
      const vals = (byGroup[g] || []).map(d => M[d.pid]).filter(v => v != null).sort((a, b) => b - a);
      ceiling[g] = vals.length >= 3 ? (vals[0] + vals[1] + vals[2]) / 3 : (vals[0] || PROD_ONLY_CEILING[g]);
    });
    OFFENSE.forEach(g => (byGroup[g] || []).forEach(d => {
      if (d.ppg == null) return;
      d.prod = Math.min(10000, ceiling[g] * Math.pow(d.z, 1.5) * d.ageFactor);
    }));
    // IDP: rank all defenders together by score = z × Age
    const defenders = IDP.reduce((acc, g) => acc.concat(byGroup[g] || []), [])
      .filter(d => d.ppg != null && d.score > 0 && d.eligible)
      .sort((a, b) => b.score - a.score);
    const offM = hasMarket ? Object.keys(M).filter(pid => OFFENSE.indexOf(groupOf(pid)) >= 0).map(pid => M[pid]).sort((a, b) => b - a) : [];
    defenders.forEach((d, i) => {
      const k = i + 1;
      d.idpRank = k;
      if (hasMarket && offM.length) {
        const rank = IDP_ANCHOR_RANK + IDP_RANK_STEP * (k - 1); // 1-based offensive market rank
        d.prod = offM[Math.min(rank, offM.length) - 1];
      } else {
        d.prod = 2500 * Math.exp(-(k - 1) / 20);
      }
    });
    IDP.forEach(g => (byGroup[g] || []).forEach(d => { if (d.ppg != null && d.prod == null) d.prod = 0; }));

    // ---- E. Blend ----
    const values = {};
    const allPids = new Set([...Object.keys(prod), ...Object.keys(M)]);
    allPids.forEach(pid => {
      const d = prod[pid];
      const m = hasMarket && M[pid] != null ? M[pid] : null;
      const pr = d && d.prod != null ? d.prod : null;
      const games = d ? d.games : 0;
      let value = null, basis = "none", wp = 0;
      if (m != null && pr != null) {
        wp = 0.35 * games / (games + 6);
        value = (1 - wp) * m + wp * pr;
        basis = "blend";
      } else if (m != null) { value = m; basis = "market"; }
      else if (pr != null) { value = pr; basis = "production"; }
      if (value != null) value = Math.round(Math.min(10000, Math.max(0, value)));
      values[pid] = {
        value, basis, wp, market: m, prod: pr,
        ppg: d ? d.ppg : null, games,
        group: d ? d.group : groupOf(pid),
        z: d ? d.z : null, age: d ? d.age : null, ageFactor: d ? d.ageFactor : null,
        idpRank: d ? d.idpRank : null,
        model: "dynasty"
      };
    });

    // ---- F. Pick tiers on the same 0–10,000 scale ----
    const tiers = {}; // year -> round -> {early, mid, late}
    const pickYears = new Set();
    if (market.kind === "dp" && market.dpSlotEcr && market.dpSlotEcr.length >= 48) {
      // Upcoming draft from the individual-slot curve; later years × 0.80 per year.
      const curve = market.dpSlotEcr.map(e => dpScale(10500 * Math.exp(-0.0235 * e)));
      const base = {};
      for (let rd = 1; rd <= 4; rd++) {
        const off = (rd - 1) * 12;
        const avg = (a, b) => curve.slice(off + a, off + b).reduce((x, y) => x + y, 0) / (b - a);
        base[rd] = { early: avg(0, 4), mid: avg(4, 8), late: avg(8, 12) };
      }
      tiers.base = base;
    } else if ((market.picks || []).length) {
      (market.picks || []).forEach(p => {
        if (p.round > 4 || ["early", "mid", "late"].indexOf(p.variant) < 0) return;
        tiers[p.year] = tiers[p.year] || {};
        tiers[p.year][p.round] = tiers[p.year][p.round] || {};
        tiers[p.year][p.round][p.variant] = sgScale(Number(p.value));
        pickYears.add(p.year);
      });
    }

    return {
      market, hasMarket, M, T, values, prod, refs, ceiling, tiers, rostered, playersDb,
      pickYears: [...pickYears].sort(), isDp
    };
  }

  // Tier values for a given draft year and round: {early, mid, late, estimated}
  function pickTierValues(ctx, year, nextDraftYear) {
    return function (round) {
      const t = ctx.tiers;
      if (t.base) {
        const yrs = Math.max(0, year - nextDraftYear);
        const b = t.base[round];
        if (!b) return null;
        const f = Math.pow(0.8, yrs);
        return { early: b.early * f, mid: b.mid * f, late: b.late * f };
      }
      if (t[year] && t[year][round] && t[year][round].mid != null) return t[year][round];
      // Missing year: nearest earlier available year's values × 0.80 per missing year
      const earlier = Object.keys(t).map(Number).filter(y => isFinite(y) && y < year && t[y][round]).sort((a, b) => b - a);
      if (earlier.length) {
        const y0 = earlier[0], src = t[y0][round], f = Math.pow(0.8, year - y0);
        return { early: src.early * f, mid: src.mid * f, late: src.late * f, discounted: true };
      }
      if (!Object.keys(t).length || ctx.market.kind === "none") {
        const s = STATIC_PICKS[round];
        if (!s) return null;
        const f = Math.pow(0.8, Math.max(0, year - nextDraftYear));
        return { early: s.early * f, mid: s.mid * f, late: s.late * f, static: true };
      }
      return null;
    };
  }

  function slotValue(tv, s) {
    const E = tv.early, Md = tv.mid, Lt = tv.late;
    if (s < 2.5) return E + (2.5 - s) * (E - Md) / 4;
    if (s <= 6.5) return E + (s - 2.5) / 4 * (Md - E);
    if (s <= 10.5) return Md + (s - 6.5) / 4 * (Lt - Md);
    return Math.max(0, Lt - (s - 10.5) * (Md - Lt) / 4);
  }

  function tierName(slot) {
    if (slot == null) return "Mid";
    return slot <= 4 ? "Early" : slot <= 8 ? "Mid" : "Late";
  }

  // ------------------------------------------------------------------
  // G. Owned picks
  // ------------------------------------------------------------------
  async function loadOwnedPicks(leagueId) {
    const API = "https://api.sleeper.app/v1";
    const [league, rosters, traded, drafts] = await Promise.all([
      getJson(API + "/league/" + leagueId),
      getJson(API + "/league/" + leagueId + "/rosters"),
      getJson(API + "/league/" + leagueId + "/traded_picks"), // if this fails, picks are disabled
      getJson(API + "/league/" + leagueId + "/drafts").catch(() => [])
    ]);
    const draftsByYear = new Map((drafts || []).map(d => [Number(d.season), d]));
    let firstYear = Number(league.season);
    const fd = draftsByYear.get(firstYear);
    if (fd && fd.status === "complete") firstYear++;
    const defaultRounds = Number(league.settings && league.settings.draft_rounds) || 4;
    const later = (traded || []).map(t => Number(t.season)).filter(Number.isFinite);
    const lastYear = Math.max(firstYear + 2, ...later);
    const picks = new Map();
    for (let year = firstYear; year <= lastYear; year++) {
      const draft = draftsByYear.get(year);
      if (draft && draft.status === "complete") continue;
      const rounds = Math.min(4, Number(draft && draft.settings && draft.settings.rounds) || defaultRounds);
      for (let round = 1; round <= rounds; round++) {
        for (const r of rosters) {
          const id = Number(r.roster_id);
          picks.set([year, round, id].join(":"), { type: "pick", year, round, originalRosterId: id, ownerRosterId: id });
        }
      }
    }
    const apply = list => {
      (list || []).forEach(t => {
        const p = picks.get([Number(t.season), Number(t.round), Number(t.roster_id)].join(":"));
        if (p) p.ownerRosterId = Number(t.owner_id);
      });
    };
    apply(traded);
    for (const [year, draft] of draftsByYear) {
      if (year < firstYear || draft.status === "complete") continue;
      const active = draft.status === "drafting" || draft.status === "paused";
      if (active) {
        const dt = await getJson(API + "/draft/" + draft.draft_id + "/traded_picks").catch(() => []);
        apply((dt || []).filter(t => Number(t.season) === year));
      }
      const map = draft.slot_to_roster_id || {};
      const slots = Object.entries(map);
      const teams = Number(draft.settings && draft.settings.teams) || rosters.length;
      if (slots.length === teams) {
        const slotByRoster = new Map(slots.map(([slot, id]) => [Number(id), Number(slot)]));
        picks.forEach(p => { if (p.year === year) { p.slot = slotByRoster.get(p.originalRosterId); p.slotSource = "draft order set"; } });
        if (active) {
          const made = await getJson(API + "/draft/" + draft.draft_id + "/picks").catch(() => []);
          (made || []).forEach(m => {
            const slot = ((Number(m.pick_no) - 1) % teams) + 1;
            const original = Number(map[String(slot)]);
            picks.delete([year, Number(m.round), original].join(":"));
          });
        }
      }
    }
    return { picks: [...picks.values()], firstYear, lastYear, leagueId };
  }

  // Estimate draft slots for the season that sets next year's order (Article VI).
  // Returns { slotByRoster: {rid: slot}, basisByRoster: {rid: text}, q, completedWeeks, nextDraftYear }
  async function estimateSlots(core) {
    const seasons = core.seasons || [];
    const s = seasons[seasons.length - 1];
    const seasonYear = Number(s.season);
    const nextDraftYear = seasonYear + 1;
    const rosters = Object.values(s.rosters || {});
    const teams = rosters.length || 12;
    const API = "https://api.sleeper.app/v1";
    const [wb, lb] = await Promise.all([
      getJson(API + "/league/" + s.leagueId + "/winners_bracket").catch(() => []),
      getJson(API + "/league/" + s.leagueId + "/losers_bracket").catch(() => [])
    ]);

    // Standings: wins + ½ ties, then points for
    const rec = rosters.map(r => {
      const st = r.settings || {};
      return {
        rid: Number(r.rosterId),
        w: Number(st.wins || 0) + 0.5 * Number(st.ties || 0),
        pf: Number(st.fpts || 0) + Number(st.fpts_decimal || 0) / 100
      };
    }).sort((a, b) => b.w - a.w || b.pf - a.pf);
    const seedOf = {};
    rec.forEach((r, i) => { seedOf[r.rid] = i + 1; });

    const bracketTeams = br => {
      const set = new Set();
      (br || []).forEach(m => { [m.t1, m.t2].forEach(t => { if (typeof t === "number") set.add(t); }); });
      return set;
    };
    const wbTeams = bracketTeams(wb), lbTeams = bracketTeams(lb);
    const playoffsStarted = wbTeams.size >= 4 && lbTeams.size >= 4;
    let champ, loser;
    if (playoffsStarted) {
      champ = [...wbTeams]; loser = [...lbTeams];
    } else {
      champ = rec.slice(0, 6).map(r => r.rid); loser = rec.slice(6).map(r => r.rid);
    }
    // Completed weeks: regular-season weeks with scored games
    const completedWeeks = (s.weeks || []).filter(w => w.isReg && (w.games || []).some(g => g.aPts > 0 || g.bPts > 0)).length;
    const inPlayoffs = playoffsStarted || (s.weeks || []).some(w => !w.isReg && (w.games || []).some(g => g.aPts > 0 || g.bPts > 0));
    let q;
    if (inPlayoffs) q = 0.90;
    else if (completedWeeks < 3) q = 0;
    else q = Math.min(0.90, 0.25 + 0.65 * (completedWeeks - 3) / 11);

    const slotByRoster = {}, basisByRoster = {};
    // Known finishes from completed placement games: p = 1, 3, 5 -> winner finishes p, loser p+1
    function placements(br, offset) {
      const known = {};
      (br || []).forEach(m => {
        if (m.p == null || m.w == null || m.l == null) return;
        known[m.w] = m.p + offset;
        known[m.l] = m.p + 1 + offset;
      });
      return known;
    }
    function assign(teamIds, known, bestFirstSlots) {
      // bestFirstSlots: slot numbers ordered from best projected finish to worst
      const taken = new Set();
      teamIds.forEach(rid => { if (known[rid] != null) { slotByRoster[rid] = known[rid]; basisByRoster[rid] = "final"; taken.add(known[rid]); } });
      const remainingSlots = bestFirstSlots.filter(sl => !taken.has(sl));
      const remainingTeams = teamIds.filter(rid => known[rid] == null).sort((a, b) => seedOf[a] - seedOf[b]);
      remainingTeams.forEach((rid, i) => { slotByRoster[rid] = remainingSlots[i]; basisByRoster[rid] = "estimated"; });
    }
    // Championship: best seed -> 12 ... worst -> 7
    assign(champ, placements(wb, 6), [12, 11, 10, 9, 8, 7]);
    // Loser bracket: best non-playoff seed most likely to win it -> 1 ... worst -> 6
    assign(loser, placements(lb, 0), [1, 2, 3, 4, 5, 6]);
    // Any team not placed (odd bracket data) falls back to seed order
    rec.forEach(r => { if (slotByRoster[r.rid] == null) { slotByRoster[r.rid] = seedOf[r.rid]; basisByRoster[r.rid] = "estimated"; } });
    return { slotByRoster, basisByRoster, q, completedWeeks, nextDraftYear, inPlayoffs, seasonYear, teams };
  }

  // ------------------------------------------------------------------
  // Public: load everything and compute
  // ------------------------------------------------------------------
  let dynastyPromise = null;
  function loadDynasty(core) {
    if (dynastyPromise) return dynastyPromise;
    dynastyPromise = (async () => {
      const seasonsData = await NTV.loadSeasonsData(core).catch(() => null);
      const market = await loadMarket(core.players);
      const ctx = buildContext(core, seasonsData, market);
      ctx.seasonsData = seasonsData;
      const latest = core.seasons[core.seasons.length - 1];
      try {
        ctx.owned = await loadOwnedPicks(latest.leagueId);
        ctx.picksError = null;
      } catch (e) {
        ctx.owned = null;
        ctx.picksError = e.message;
      }
      try {
        ctx.slots = await estimateSlots(core);
      } catch (e) {
        ctx.slots = null;
      }
      // value each owned pick
      if (ctx.owned) {
        const nextYear = ctx.slots ? ctx.slots.nextDraftYear : Number(latest.season) + 1;
        ctx.owned.picks.forEach(p => {
          const tvf = pickTierValues(ctx, p.year, nextYear);
          const tv = tvf(p.round);
          p.key = [p.year, p.round, p.originalRosterId].join(":");
          if (!tv) { p.value = 0; p.tier = "—"; p.basis = "no data"; return; }
          if (p.year === nextYear && ctx.slots) {
            const slot = p.slot != null ? p.slot : ctx.slots.slotByRoster[p.originalRosterId];
            const final = p.slot != null || ctx.slots.basisByRoster[p.originalRosterId] === "final";
            const q = final ? 1 : ctx.slots.q;
            const sv = slot != null ? slotValue(tv, slot) : tv.mid;
            p.slot = slot;
            p.value = Math.round(q * sv + (1 - q) * tv.mid);
            p.tier = tierName(slot);
            p.basis = final ? "set" : "estimated";
          } else if (p.slot != null) {
            p.value = Math.round(slotValue(tv, p.slot));
            p.tier = tierName(p.slot);
            p.basis = "set";
          } else {
            p.value = Math.round(tv.mid);
            p.tier = "Mid";
            p.basis = p.year === nextYear ? "Mid" : "Mid, future year";
          }
        });
      }
      return ctx;
    })().catch(err => { dynastyPromise = null; throw err; });
    return dynastyPromise;
  }

  // Pluggable model entry: computePlayerValue(pid, ctx, { model: "dynasty" })
  function dynastyModel(player, ctx) {
    const pid = player && typeof player === "object" ? String(player.id || player.player_id || player.pid || "") : String(player);
    return ctx.values[pid] || { value: null, basis: "none", model: "dynasty" };
  }
  NTV.registerValueModel("dynasty", dynastyModel);

  window.NutDynasty = {
    loadDynasty,
    posGroup,
    ageFactor,
    slotValue,
    tierName,
    IDP_ANCHOR_RANK
  };
})();
