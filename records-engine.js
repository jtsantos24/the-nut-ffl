/* ==========================================================================
   THE NUT FFL — 159-RECORD BOOK ENGINE (6 Chapters, Live Sleeper 2023-2026)
   Original implementation computing all 159 record categories from Sleeper API.
   ========================================================================== */
(function () {
  "use strict";

  const ROOT_LEAGUE_ID = "1333691133745704960";
  const CACHE_PREFIX = "nut_archive_v1_";
  const RAW_STAT_KEYS = [
    { key: "pass_yd", label: "passing yards", short: "Pass Yds", unit: "yds" },
    { key: "pass_td", label: "passing TDs", short: "Pass TDs", unit: "TD" },
    { key: "pass_int", label: "interceptions thrown", short: "INTs", unit: "INT" },
    { key: "rush_yd", label: "rushing yards", short: "Rush Yds", unit: "yds" },
    { key: "rush_td", label: "rushing TDs", short: "Rush TDs", unit: "TD" },
    { key: "rec", label: "receptions", short: "Rec", unit: "rec" },
    { key: "rec_yd", label: "receiving yards", short: "Rec Yds", unit: "yds" },
    { key: "rec_td", label: "receiving TDs", short: "Rec TDs", unit: "TD" },
    { key: "def_td", label: "defensive TDs", short: "Def TDs", unit: "TD", combo: ["def_td", "idp_def_td"] },
    { key: "fum", label: "fumbles", short: "Fumbles", unit: "fum" }
  ];

  const CHAPTERS = [
    { id: "I",   roman: "Chapter I",   title: "Careers",               desc: "Titles, wins, points and win rates.",                      filters: ["seasons", "manager", "stage"] },
    { id: "II",  roman: "Chapter II",  title: "Seasons",               desc: "Best records, top scorers and luckiest schedules.",        filters: ["seasons", "manager"] },
    { id: "III", roman: "Chapter III", title: "Matchups",              desc: "Biggest scores, blowouts and closest games.",              filters: ["seasons", "manager", "stage"] },
    { id: "IV",  roman: "Chapter IV",  title: "Players & lineups",     desc: "Big player weeks, position leaders, optimal lineups & raw stats.", filters: ["seasons", "manager", "stage", "position"] },
    { id: "V",   roman: "Chapter V",   title: "Streaks & milestones",  desc: "Win streaks, droughts and career milestones.",             filters: ["seasons", "manager"] },
    { id: "VI",  roman: "Chapter VI",  title: "Front Office",          desc: "Drafts, trades, waivers and FAAB.",                        filters: ["seasons", "manager"] }
  ];

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function fmtNum(v, dec) {
    if (v == null || !isFinite(v)) return "—";
    const d = dec == null ? 0 : dec;
    return Number(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  function fmtSigned(v, dec, suffix) {
    if (v == null || !isFinite(v)) return "—";
    const s = v > 0 ? "+" : (v < 0 ? "−" : "");
    return s + fmtNum(Math.abs(v), dec == null ? 1 : dec) + (suffix || "");
  }

  function fmtPct(v, dec) {
    if (v == null || !isFinite(v)) return "—";
    return fmtNum(v * 100, dec == null ? 1 : dec) + "%";
  }

  async function fetchCached(url, memMap) {
    if (memMap && memMap.has(url)) return memMap.get(url);
    const key = CACHE_PREFIX + url.replace(/^https?:\/\/[^/]+/, "");
    try {
      const raw = sessionStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (memMap) memMap.set(url, parsed);
        return parsed;
      }
    } catch (_) {}
    const res = await fetch(url);
    if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
    const data = await res.json();
    if (memMap) memMap.set(url, data);
    try {
      const str = JSON.stringify(data);
      if (str.length < 400000) sessionStorage.setItem(key, str);
    } catch (_) {}
    return data;
  }

  async function batchAll(items, limit, fn) {
    const out = new Array(items.length);
    let idx = 0;
    async function worker() {
      while (idx < items.length) {
        const cur = idx++;
        out[cur] = await fn(items[cur], cur);
      }
    }
    const workers = [];
    for (let i = 0; i < Math.min(limit, items.length); i++) workers.push(worker());
    await Promise.all(workers);
    return out;
  }

  // Exact maximum-weight bipartite matching (Hungarian / shortest augmenting path)
  // slots: array of slot strings (e.g. ["QB","RB","RB","WR","WR","TE","FLEX","SUPER_FLEX","DL","LB","DB","IDP_FLEX"])
  // players: array of { id, posList: string[], pts: number }
  function slotAllows(slot, posList) {
    if (!posList || !posList.length) return false;
    if (slot === "FLEX" || slot === "WRRB_FLEX") return posList.some(p => p === "RB" || p === "WR" || p === "TE");
    if (slot === "REC_FLEX") return posList.some(p => p === "WR" || p === "TE");
    if (slot === "SUPER_FLEX") return posList.some(p => p === "QB" || p === "RB" || p === "WR" || p === "TE");
    if (slot === "IDP_FLEX") return posList.some(p => p === "DL" || p === "LB" || p === "DB" || p === "DE" || p === "DT" || p === "CB" || p === "S");
    if (slot === "DL") return posList.some(p => p === "DL" || p === "DE" || p === "DT");
    if (slot === "DB") return posList.some(p => p === "DB" || p === "CB" || p === "S");
    if (slot === "LB") return posList.some(p => p === "LB" || p === "ILB" || p === "OLB");
    return posList.includes(slot);
  }

  function computeOptimalLineup(starterSlots, rosterPlayers) {
    const n = starterSlots.length;
    const eligible = rosterPlayers.filter(p => p.pts > -999 && p.posList.length > 0);
    // Keep top (n + 6) players by points per position + overall to keep matching instant & exact
    const m = eligible.length;
    if (n === 0 || m === 0) return { optimalPts: 0, chosen: [] };
    const size = Math.max(n, m);
    const INF = 1e9;
    const NEG = -1e6;
    // Minimize cost = -pts for valid edges, +1e6 for invalid edges; dummy slots cost 0
    const u = new Float64Array(size + 1);
    const v = new Float64Array(size + 1);
    const p = new Int32Array(size + 1);
    const way = new Int32Array(size + 1);
    const minv = new Float64Array(size + 1);
    const used = new Uint8Array(size + 1);

    function edgeCost(i, j) {
      if (i > n || j > m) return 0; // dummy
      const pl = eligible[j - 1];
      return slotAllows(starterSlots[i - 1], pl.posList) ? -Math.max(0, pl.pts) : -NEG;
    }

    for (let i = 1; i <= n; i++) {
      p[0] = i;
      let j0 = 0;
      minv.fill(INF);
      used.fill(0);
      do {
        used[j0] = 1;
        const i0 = p[j0];
        let delta = INF;
        let j1 = 0;
        for (let j = 1; j <= size; j++) {
          if (!used[j]) {
            const cur = edgeCost(i0, j) - u[i0] - v[j];
            if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
            if (minv[j] < delta) { delta = minv[j]; j1 = j; }
          }
        }
        for (let j = 0; j <= size; j++) {
          if (used[j]) { u[p[j]] += delta; v[j] -= delta; }
          else { minv[j] -= delta; }
        }
        j0 = j1;
      } while (p[j0] !== 0);
      do {
        const j1 = way[j0];
        p[j0] = p[j1];
        j0 = j1;
      } while (j0 !== 0);
    }

    const chosen = [];
    let total = 0;
    for (let j = 1; j <= m; j++) {
      if (p[j] >= 1 && p[j] <= n) {
        const slot = starterSlots[p[j] - 1];
        const pl = eligible[j - 1];
        if (slotAllows(slot, pl.posList)) {
          total += Math.max(0, pl.pts);
          chosen.push({ slot, player: pl });
        }
      }
    }
    return { optimalPts: total, chosen };
  }

  // =========================================================================
  // SLEEPER 4-SEASON ARCHIVE LOADER (Lazy + Cached)
  // =========================================================================
  const NutArchive = {
    mem: new Map(),
    corePromise: null,
    txPromise: null,
    rawStatsPromise: null,
    core: null,
    txData: null,
    rawStats: null, // Map<season_week, { [playerId]: { pass_yd, ... } }>

    async getPlayersMap() {
      if (typeof ALL_PLAYERS !== "undefined" && ALL_PLAYERS) return ALL_PLAYERS;
      if (typeof loadAllPlayers === "function") {
        try { return await loadAllPlayers(); } catch (_) {}
      }
      return fetchCached("https://api.sleeper.app/v1/players/nfl", this.mem);
    },

    async loadCore() {
      if (this.core) return this.core;
      if (this.corePromise) return this.corePromise;
      this.corePromise = (async () => {
        const leagues = [];
        let lid = ROOT_LEAGUE_ID;
        while (lid) {
          const lg = await fetchCached("https://api.sleeper.app/v1/league/" + lid, this.mem);
          leagues.push(lg);
          lid = lg.previous_league_id || null;
        }
        // Sort ascending by season (2023 -> 2026)
        leagues.sort((a, b) => Number(a.season) - Number(b.season));

        const playersPromise = this.getPlayersMap().catch(() => ({}));

        // Fetch users, rosters, brackets, drafts for each season in parallel
        const seasons = await batchAll(leagues, 4, async (lg) => {
          const id = lg.league_id;
          const [users, rosters, winners, losers, drafts] = await Promise.all([
            fetchCached("https://api.sleeper.app/v1/league/" + id + "/users", this.mem),
            fetchCached("https://api.sleeper.app/v1/league/" + id + "/rosters", this.mem),
            fetchCached("https://api.sleeper.app/v1/league/" + id + "/winners_bracket", this.mem).catch(() => []),
            fetchCached("https://api.sleeper.app/v1/league/" + id + "/losers_bracket", this.mem).catch(() => []),
            fetchCached("https://api.sleeper.app/v1/league/" + id + "/drafts", this.mem).catch(() => [])
          ]);

          // Draft picks
          const draftPicks = [];
          for (const d of (drafts || [])) {
            if (d.status === "complete" || d.draft_id) {
              const picks = await fetchCached("https://api.sleeper.app/v1/draft/" + d.draft_id + "/picks", this.mem).catch(() => []);
              draftPicks.push({ draft: d, picks: picks || [] });
            }
          }

          // Matchups weeks 1..17
          const maxWeek = 17;
          const weekNums = [];
          for (let w = 1; w <= maxWeek; w++) weekNums.push(w);
          const matchupsRaw = await batchAll(weekNums, 8, (w) =>
            fetchCached("https://api.sleeper.app/v1/league/" + id + "/matchups/" + w, this.mem).catch(() => [])
          );

          const userById = {};
          (users || []).forEach(u => {
            userById[u.user_id] = {
              userId: u.user_id,
              username: u.display_name || u.username || u.user_id,
              teamName: (u.metadata && u.metadata.team_name) || u.display_name || "Team",
              avatar: u.avatar || null
            };
          });

          const rosterById = {};
          (rosters || []).forEach(r => {
            const u = userById[r.owner_id] || { userId: r.owner_id || ("r" + r.roster_id), username: "Team " + r.roster_id, teamName: "Team " + r.roster_id };
            rosterById[r.roster_id] = {
              rosterId: r.roster_id,
              ownerId: r.owner_id || ("r" + r.roster_id),
              username: u.username,
              teamName: u.teamName,
              division: (r.settings && r.settings.division) || 0,
              settings: r.settings || {},
              players: r.players || [],
              starters: r.starters || [],
              taxi: r.taxi || [],
              reserve: r.reserve || []
            };
          });

          const playoffStart = (lg.settings && lg.settings.playoff_week_start) || 15;
          const starterSlots = (lg.roster_positions || []).filter(p => p !== "BN" && p !== "IR" && p !== "TAXI");

          // Build bracket lookup: week -> rosterId -> stage ("playoffs" | "championship" | "consolation")
          const stageByWeekRoster = {};
          const winnersRosters = new Set();
          (winners || []).forEach(m => {
            const wk = playoffStart + (m.r || 1) - 1;
            const isChamp = m.p === 1;
            // Placement games (3rd/4th: p=3, 5th/6th: p=5) sit in the winners bracket
            // but are not championship-path games; FantasyHoff counts them as consolation.
            const isPlacement = m.p != null && m.p !== 1;
            [m.t1, m.t2].forEach(rid => {
              if (typeof rid === "number") {
                winnersRosters.add(rid);
                stageByWeekRoster[wk + "_" + rid] = isPlacement ? "consolation" : (isChamp ? "championship" : "playoffs");
              }
            });
          });
          (losers || []).forEach(m => {
            const wk = playoffStart + (m.r || 1) - 1;
            [m.t1, m.t2].forEach(rid => {
              if (typeof rid === "number" && !stageByWeekRoster[wk + "_" + rid]) {
                stageByWeekRoster[wk + "_" + rid] = "consolation";
              }
            });
          });

          // Determine champion & runner-up from winners_bracket (p === 1)
          let champRosterId = null, runnerUpRosterId = null;
          const finalsMatch = (winners || []).find(m => m.p === 1);
          if (finalsMatch && finalsMatch.w && finalsMatch.l) {
            champRosterId = finalsMatch.w;
            runnerUpRosterId = finalsMatch.l;
          }

          // Parse weekly games
          const weeks = [];
          for (let w = 1; w <= maxWeek; w++) {
            const entries = matchupsRaw[w - 1] || [];
            if (!entries.length) continue;
            // Skip weeks where every entry has 0 points and null matchup_id
            const hasScores = entries.some(e => Number(e.points || 0) > 0);
            const hasMatchups = entries.some(e => e.matchup_id != null);
            if (!hasScores && !hasMatchups) continue;
            if (!hasScores && w >= playoffStart) continue;

            const isReg = w < playoffStart;
            const byMid = {};
            entries.forEach(e => {
              if (e.matchup_id != null) {
                (byMid[e.matchup_id] = byMid[e.matchup_id] || []).push(e);
              }
            });

            const games = [];
            Object.values(byMid).forEach(pair => {
              if (pair.length !== 2) return;
              const a = pair[0], b = pair[1];
              const aPts = Number(a.points || 0);
              const bPts = Number(b.points || 0);
              if (aPts === 0 && bPts === 0) return;
              let stage = "regular";
              if (!isReg) {
                const sa = stageByWeekRoster[w + "_" + a.roster_id];
                const sb = stageByWeekRoster[w + "_" + b.roster_id];
                if (sa === "championship" || sb === "championship") stage = "championship";
                else if (sa === "playoffs" || sb === "playoffs") stage = "playoffs";
                else stage = "consolation";
              }
              games.push({
                season: Number(lg.season),
                week: w,
                stage,
                aRosterId: a.roster_id,
                bRosterId: b.roster_id,
                aOwnerId: (rosterById[a.roster_id] || {}).ownerId,
                bOwnerId: (rosterById[b.roster_id] || {}).ownerId,
                aPts,
                bPts,
                aEntry: a,
                bEntry: b
              });
            });

            weeks.push({ season: Number(lg.season), week: w, isReg, entries, games });
          }

          return {
            season: Number(lg.season),
            leagueId: id,
            league: lg,
            playoffStart,
            starterSlots,
            divisions: (lg.settings && lg.settings.divisions) || 0,
            users: userById,
            rosters: rosterById,
            winnersBracket: winners || [],
            losersBracket: losers || [],
            winnersRosters,
            champRosterId,
            runnerUpRosterId,
            finalsMatch,
            drafts: draftPicks,
            weeks
          };
        });

        // Do not block the core archive on Sleeper's ~15 MB player database.
        // Records contents and the team-level chapters only need names once a
        // player-level chapter or page asks for them (see ensurePlayers).
        this.playersPromise = playersPromise;
        const players = {};

        // Unified manager directory across all seasons (keyed by ownerId)
        const managers = {};
        seasons.forEach(s => {
          Object.values(s.rosters).forEach(r => {
            if (!managers[r.ownerId]) {
              managers[r.ownerId] = {
                ownerId: r.ownerId,
                username: r.username,
                latestTeam: r.teamName,
                seasons: []
              };
            }
            managers[r.ownerId].username = r.username;
            managers[r.ownerId].latestTeam = r.teamName;
            managers[r.ownerId].seasons.push(s.season);
          });
        });

        this.core = { seasons, managers, players };
        playersPromise.then(p => {
          this.core.players = p || {};
          this.playersReady = true;
        });
        return this.core;
      })();
      return this.corePromise;
    },

    playersPromise: null,
    playersReady: false,
    async ensurePlayers() {
      const core = await this.loadCore();
      if (this.playersReady) return core.players;
      if (this.playersPromise) await this.playersPromise;
      return core.players;
    },

    async loadTransactions() {
      if (this.txData) return this.txData;
      if (this.txPromise) return this.txPromise;
      this.txPromise = (async () => {
        const core = await this.loadCore();
        const tasks = [];
        core.seasons.forEach(s => {
          for (let w = 1; w <= 17; w++) tasks.push({ season: s.season, leagueId: s.leagueId, week: w });
        });
        const results = await batchAll(tasks, 8, async (t) => {
          const list = await fetchCached("https://api.sleeper.app/v1/league/" + t.leagueId + "/transactions/" + t.week, this.mem).catch(() => []);
          return { season: t.season, week: t.week, list: Array.isArray(list) ? list : [] };
        });
        const bySeason = {};
        const all = [];
        results.forEach(r => {
          bySeason[r.season] = bySeason[r.season] || [];
          r.list.forEach(tx => {
            if (tx.status !== "complete") return;
            const enriched = Object.assign({}, tx, { _season: r.season, _week: r.week });
            bySeason[r.season].push(enriched);
            all.push(enriched);
          });
        });
        this.txData = { bySeason, all };
        return this.txData;
      })();
      return this.txPromise;
    },

    async loadRawStats(onProgress) {
      if (this.rawStats) return this.rawStats;
      if (this.rawStatsPromise) return this.rawStatsPromise;
      this.rawStatsPromise = (async () => {
        const core = await this.loadCore();
        // Collect only player IDs that appeared in each season-week to keep memory tiny
        const tasks = [];
        core.seasons.forEach(s => {
          s.weeks.forEach(wk => {
            const pids = new Set();
            wk.entries.forEach(e => {
              (e.players || []).forEach(pid => pids.add(pid));
              (e.starters || []).forEach(pid => pids.add(pid));
            });
            tasks.push({ season: s.season, week: wk.week, pids });
          });
        });
        const map = new Map();
        let done = 0;
        await batchAll(tasks, 8, async (t) => {
          const url = "https://api.sleeper.app/v1/stats/nfl/regular/" + t.season + "/" + t.week;
          try {
            const res = await fetch(url);
            if (res.ok) {
              const json = await res.json();
              const compact = {};
              t.pids.forEach(pid => {
                const st = json && json[pid];
                if (!st) return;
                const c = {};
                let any = false;
                RAW_STAT_KEYS.forEach(rk => {
                  const val = rk.combo
                    ? rk.combo.reduce((sum, k) => sum + Number(st[k] || 0), 0)
                    : Number(st[rk.key] || 0);
                  if (val) { c[rk.key] = val; any = true; }
                });
                if (any) compact[pid] = c;
              });
              map.set(t.season + "_" + t.week, compact);
            }
          } catch (_) {}
          done++;
          if (typeof onProgress === "function") onProgress(done, tasks.length);
        });
        this.rawStats = map;
        return this.rawStats;
      })();
      return this.rawStatsPromise;
    }
  };

  // =========================================================================
  // HELPER: PLAYER NAME & POSITIONS
  // =========================================================================
  function getPlayerInfo(players, pid) {
    const p = players && players[pid];
    if (!p) return { name: "Player #" + pid, pos: "—", posList: [], posKey: "—", team: "" };
    const name = p.full_name || ((p.first_name || "") + " " + (p.last_name || "")).trim() || pid;
    const posList = Array.isArray(p.fantasy_positions) && p.fantasy_positions.length
      ? p.fantasy_positions
      : (p.position ? [p.position] : []);
    const pos = p.position || posList[0] || "—";
    const posKey = posList.length > 1 ? posList.slice().sort().join(",") : pos;
    return { name, pos, posList, posKey, team: p.team || "" };
  }

  function matchesStage(gameStage, filterStage) {
    if (!filterStage || filterStage === "all") return true;
    if (filterStage === "regular") return gameStage === "regular";
    if (filterStage === "playoffs") return gameStage === "playoffs" || gameStage === "championship";
    if (filterStage === "championship") return gameStage === "championship";
    if (filterStage === "consolation") return gameStage === "consolation";
    return true;
  }

  function matchesPosition(posList, posKey, filterPos) {
    if (!filterPos || filterPos === "all") return true;
    if (filterPos === "IDP") return posList.some(p => p === "DL" || p === "LB" || p === "DB" || p === "DE" || p === "DT" || p === "CB" || p === "S");
    if (filterPos.includes(",")) return posKey === filterPos;
    return posList.includes(filterPos);
  }

  function filterSeasons(core, f) {
    return core.seasons.filter(s => {
      if (f.seasonMode === "single") return s.season === Number(f.seasonYear);
      if (f.seasonMode === "custom") return s.season >= Number(f.fromYear) && s.season <= Number(f.toYear);
      return true;
    });
  }

  // Assign tie-aware ranks (1, 2, 3, 3, 5...)
  function rankRows(rows, asc) {
    const sorted = rows.slice().sort((a, b) => asc ? (a.val - b.val) : (b.val - a.val));
    let lastVal = null, lastRank = 0;
    sorted.forEach((r, i) => {
      const key = typeof r.val === "number" ? Math.round(r.val * 10000) : r.val;
      if (i === 0 || key !== lastVal) {
        lastRank = i + 1;
        lastVal = key;
      }
      r.rank = lastRank;
    });
    return sorted;
  }

  // =========================================================================
  // ALL 159 RECORD DEFINITIONS (Exact FantasyHoff chapters, sub-groups & IDs)
  // =========================================================================
  function buildCatalog() {
    const list = [];
    const add = (ch, sg, id, name, measures, opts) => {
      list.push(Object.assign({
        num: list.length + 1,
        chapter: ch,
        subgroup: sg,
        id,
        name,
        measures,
        asc: false,
        toggles: null, // e.g. ["total", "perSeason", "perGame"]
        fmt: "int",
        needsTx: false,
        needsRaw: false
      }, opts || {}));
    };

    // --- CHAPTER I: CAREERS (26 records) ---
    add("I", "Winning", "career-wins", "Career wins", "The league's winningest managers across the selected era.", { toggles: ["total", "perSeason", "perGame"] });
    add("I", "Winning", "career-losses", "Career losses", "The most regular-season losses across the selected era.", { toggles: ["total", "perSeason", "perGame"] });
    add("I", "Winning", "career-win-pct", "Best win percentage", "Regular-season record (min 3 seasons in All-Time). Equivalent wins divided by games.", { fmt: "pct" });
    add("I", "Winning", "career-allplay-wins", "Career all-play wins", "Every weekly score compared with every other team in the league.", { toggles: ["total", "perSeason", "perGame"] });
    add("I", "Winning", "career-allplay-losses", "Career all-play losses", "The most weekly head-to-head comparisons lost to the field.", { toggles: ["total", "perSeason", "perGame"] });
    add("I", "Winning", "career-median", "Best record vs the median", "Every regular-season week is a game against the league median.", { fmt: "pct" });
    add("I", "Winning", "career-all-play", "Best all-play record", "Career all-play winning percentage against the entire league.", { fmt: "pct" });
    add("I", "Winning", "career-blowouts", "Blowout wins", "Regular-season victories by 30 points or more.", { toggles: ["total", "perSeason", "perGame"] });
    add("I", "Winning", "career-narrow-wins", "Narrow wins", "Regular-season victories by 5 points or fewer.", { toggles: ["total", "perSeason", "perGame"] });

    add("I", "Scoring", "career-points", "Career points", "Total fantasy points scored across the selected era.", { fmt: "int", toggles: ["total", "perSeason", "perGame"] });
    add("I", "Scoring", "career-high-weeks", "High-score weeks", "Most weeks leading the league in scoring.", { toggles: ["total", "perSeason", "perGame"] });
    add("I", "Scoring", "career-top-half-rate", "Top-half consistency", "Highest share of regular-season weeks finishing in the top half.", { fmt: "pct" });

    add("I", "Playoffs", "career-playoff-wins", "Playoff wins", "Total winners-bracket postseason victories.", { toggles: ["total", "perSeason"] });
    add("I", "Playoffs", "career-playoff-losses", "Playoff losses", "Total winners-bracket postseason losses.", { toggles: ["total", "perSeason"] });
    add("I", "Playoffs", "career-playoff-points", "Playoff points", "Total points scored in winners-bracket playoff games.", { fmt: "int", toggles: ["total", "perGame"] });

    add("I", "Hardware", "career-championships", "Championships", "League titles won in completed seasons.", { toggles: ["total", "perSeason"] });
    add("I", "Hardware", "career-finals", "Championship appearances", "Trips to the league championship game.", { toggles: ["total", "perSeason"] });
    add("I", "Hardware", "career-playoff-trips", "Playoff appearances", "Seasons reaching the winners bracket.", { toggles: ["total", "perSeason"] });
    add("I", "Hardware", "career-reg-titles", "Regular-season titles", "Seasons finishing with the best regular-season record.", { toggles: ["total", "perSeason"] });
    add("I", "Hardware", "career-division-titles", "Division titles", "Seasons finishing first in a league division.", { toggles: ["total", "perSeason"] });
    add("I", "Hardware", "career-points-titles", "Points titles", "Seasons leading the league in regular-season points.", { toggles: ["total", "perSeason"] });
    add("I", "Hardware", "career-allplay-titles", "All-play titles", "Seasons leading the league in all-play record.", { toggles: ["total", "perSeason"] });

    add("I", "Luck & schedule", "career-luckiest", "Luckiest career", "Actual wins minus expected wins based on weekly all-play scores.", { fmt: "signedWins", toggles: ["total", "perSeason"] });
    add("I", "Luck & schedule", "career-unluckiest", "Unluckiest career", "Most wins short of expected all-play wins across a career.", { fmt: "signedWins", asc: true, toggles: ["total", "perSeason"] });
    add("I", "Luck & schedule", "career-hardest-schedule", "Hardest career schedule", "Opponent points indexed to season league average (100 = average).", { fmt: "dec1" });
    add("I", "Luck & schedule", "career-easiest-schedule", "Easiest career schedule", "Lowest opponent points indexed to season league average (100 = average).", { fmt: "dec1", asc: true });

    // --- CHAPTER II: SEASONS (17 records) ---
    add("II", "Best seasons", "season-wins", "Most wins in a season", "The strongest regular-season win totals in league history.");
    add("II", "Best seasons", "season-win-pct", "Best season win percentage", "Equivalent wins divided by regular-season games.", { fmt: "pct" });
    add("II", "Best seasons", "season-points", "Most points in a season", "Regular-season points in the league's scoring system.", { fmt: "dec1" });
    add("II", "Best seasons", "season-median", "Best season vs the median", "Median equivalent wins divided by sampled regular-season weeks.", { fmt: "pct" });
    add("II", "Best seasons", "season-allplay", "Best all-play season", "All-play winning percentage across one regular season.", { fmt: "pct" });
    add("II", "Best seasons", "season-allplay-wins", "Most all-play wins in a season", "Total weekly head-to-head comparisons won in one regular season.");
    add("II", "Best seasons", "season-point-diff", "Best point differential", "Average scoring margin per game across the regular season.", { fmt: "signed1" });
    add("II", "Best seasons", "season-high-weeks", "Most high-score weeks", "League-leading scoring weeks in one season.");
    add("II", "Best seasons", "season-top-half", "Most consistent season", "Highest share of regular-season weeks in the league's top half.", { fmt: "pct" });

    add("II", "Lowlights", "season-allplay-losses", "Most all-play losses in a season", "Total weekly head-to-head comparisons lost in one regular season.");
    add("II", "Lowlights", "season-most-losses", "Most losses in a season", "The roughest regular-season loss totals.");
    add("II", "Lowlights", "season-fewest-points", "Fewest points in a season", "Lowest full-season regular-season scoring totals.", { fmt: "dec1", asc: true });
    add("II", "Lowlights", "season-blowout-losses", "Most blowout losses", "Losses by 30 points or more in one regular season.");

    add("II", "Luck & schedule", "season-luckiest", "Luckiest season", "Most wins beyond expected all-play wins in one season.", { fmt: "signedWins" });
    add("II", "Luck & schedule", "season-unluckiest", "Unluckiest season", "Most wins short of expected all-play wins in one season.", { fmt: "signedWins", asc: true });
    add("II", "Luck & schedule", "season-toughest-schedule", "Toughest schedule", "Opponent PPG divided by league average PPG that season (100 = average).", { fmt: "dec1" });
    add("II", "Luck & schedule", "season-easiest-schedule", "Easiest schedule", "Lowest opponent PPG indexed to league average that season (100 = average).", { fmt: "dec1", asc: true });

    // --- CHAPTER III: MATCHUPS (9 records) ---
    add("III", "Scoring", "matchup-high-score", "Highest team score", "The biggest single-week team scoring eruption in league history.", { fmt: "dec1" });
    add("III", "Scoring", "matchup-low-score", "Lowest team score", "The lowest single-week team scores on record.", { fmt: "dec1", asc: true });
    add("III", "Scoring", "matchup-high-combined", "Highest combined score", "Two teams turning one matchup into a track meet.", { fmt: "dec1" });
    add("III", "Scoring", "matchup-low-combined", "Lowest combined score", "The lowest combined scoring games on record.", { fmt: "dec1", asc: true });

    add("III", "Margins & drama", "matchup-biggest-blowout", "Biggest blowout", "The widest winning margins in league history.", { fmt: "signed1" });
    add("III", "Margins & drama", "matchup-narrowest-win", "Narrowest win", "The finishes decided by almost nothing.", { fmt: "signed2", asc: true });
    add("III", "Margins & drama", "matchup-bad-beat", "Highest score in a loss", "The most points scored in a losing matchup.", { fmt: "dec1" });
    add("III", "Margins & drama", "matchup-escape", "Lowest score in a win", "The lowest winning scores that got away with it.", { fmt: "dec1", asc: true });
    add("III", "Margins & drama", "matchup-points-share", "Largest share of the game", "The most one-sided share of a matchup's combined scoring.", { fmt: "pct" });

    // --- CHAPTER IV: PLAYERS & LINEUPS (72 records) ---
    add("IV", "Player performances", "player-best-game", "Best player game", "Highest fantasy score by one player in one week under league scoring.", { fmt: "dec1" });
    add("IV", "Player performances", "player-best-season", "Best player season", "Highest single-season fantasy production while rostered in the league.", { fmt: "dec1" });
    add("IV", "Player performances", "player-career-points", "Most career player points", "Total fantasy production captured in the league roster archive.", { fmt: "dec1" });
    add("IV", "Player performances", "player-career-starts", "League workhorses", "The players with the most starts in league history.");
    add("IV", "Player performances", "player-franchise", "Franchise players", "Most started points delivered by one player to one manager.", { fmt: "dec1" });

    add("IV", "Position crowns", "position-career-index", "Career position crown", "Started points divided by average starter points at the exact same position & weeks (100 = avg; min 20 starts).", { fmt: "dec1" });
    add("IV", "Position crowns", "position-best-season", "Best position season", "Strongest manager-position seasons relative to weekly peers (100 = avg; min 10 starts).", { fmt: "dec1" });

    add("IV", "Lineup management", "lineup-efficiency", "Lineup efficiency", "Total started points divided by total legal optimal lineup points.", { fmt: "pct" });
    add("IV", "Lineup management", "lineup-perfect-rate", "Perfect-lineup rate", "Share of weeks a manager started the exact optimal legal lineup.", { fmt: "pct" });
    add("IV", "Lineup management", "lineup-bench-discipline", "Best bench discipline", "Fewest optimal points left unused per lineup week.", { fmt: "dec1", asc: true });
    add("IV", "Lineup management", "lineup-worst-week", "Most points left on the bench", "Single costliest lineup week (optimal minus started points).", { fmt: "dec1" });
    add("IV", "Lineup management", "lineup-optimal-high", "Highest optimal lineup", "Greatest legal starting lineup a roster could have produced in one week.", { fmt: "dec1" });

    // 60 Raw Stats records (10 stats × 6 groups)
    RAW_STAT_KEYS.forEach(rk => {
      add("IV", "Team raw stats · Careers", "raw-team-career-" + rk.key.replace("_", "-"), "Career " + rk.label,
        "Raw " + rk.label + " from submitted starting lineups via Sleeper NFL player-week stats.", { needsRaw: true, toggles: ["total", "perSeason", "perGame"] });
    });
    RAW_STAT_KEYS.forEach(rk => {
      add("IV", "Team raw stats · Seasons", "raw-team-season-" + rk.key.replace("_", "-"), "Most " + rk.label + " in a season",
        "Single-season " + rk.label + " from submitted starting lineups.", { needsRaw: true });
    });
    RAW_STAT_KEYS.forEach(rk => {
      add("IV", "Team raw stats · Weeks", "raw-team-week-" + rk.key.replace("_", "-"), "Most " + rk.label + " in a week",
        "Single-week " + rk.label + " from a submitted starting lineup.", { needsRaw: true });
    });
    RAW_STAT_KEYS.forEach(rk => {
      add("IV", "Player raw stats · Careers", "raw-player-career-" + rk.key.replace("_", "-"), "Player career " + rk.label,
        "Career " + rk.label + " while the player appeared in this league's roster archive.", { needsRaw: true });
    });
    RAW_STAT_KEYS.forEach(rk => {
      add("IV", "Player raw stats · Seasons", "raw-player-season-" + rk.key.replace("_", "-"), "Player season " + rk.label,
        "Single-season " + rk.label + " while rostered in this league.", { needsRaw: true });
    });
    RAW_STAT_KEYS.forEach(rk => {
      add("IV", "Player raw stats · Weeks", "raw-player-week-" + rk.key.replace("_", "-"), "Player game " + rk.label,
        "Single-week " + rk.label + " while rostered in this league.", { needsRaw: true });
    });

    // --- CHAPTER V: STREAKS & MILESTONES (16 records) ---
    add("V", "Weekly streaks", "streak-wins", "Longest win streak", "Consecutive regular-season victories.");
    add("V", "Weekly streaks", "streak-losses", "Longest losing skid", "Consecutive regular-season losses.");
    add("V", "Weekly streaks", "streak-high-score", "High-score streak", "Consecutive weeks as the league's top scorer.");
    add("V", "Weekly streaks", "streak-top-score", "Top-three streak", "Consecutive weeks finishing among the top three scores.");
    add("V", "Weekly streaks", "streak-top-half", "Top-half streak", "Consecutive weeks finishing in the league's top half.");

    add("V", "Droughts", "drought-high-score", "High-score drought", "Longest run without leading the league in weekly scoring.");
    add("V", "Droughts", "drought-top-half", "Top-half drought", "Longest run without a top-half weekly finish.");
    add("V", "Droughts", "season-drought-playoffs", "Playoff drought", "Consecutive managed seasons missing the winners bracket.");
    add("V", "Droughts", "season-drought-titles", "Championship drought", "Consecutive managed seasons without a title.");

    add("V", "Season streaks", "season-streak-winning", "Winning-season streak", "Consecutive managed seasons above .500.");
    add("V", "Season streaks", "season-streak-playoffs", "Playoff appearance streak", "Consecutive managed seasons reaching the winners bracket.");
    add("V", "Season streaks", "season-streak-finals", "Championship appearance streak", "Consecutive trips to the title game.");
    add("V", "Season streaks", "season-streak-titles", "Championship streak", "Consecutive league titles.");

    add("V", "Milestone wall", "milestone-wins", "Win milestones", "Career-win ladder (50 · 100 · 150 · 200 · 250).");
    add("V", "Milestone wall", "milestone-points", "Points milestones", "Career scoring plateaus (5,000 · 10,000 · 15,000 · 20,000).");
    add("V", "Milestone wall", "milestone-high-weeks", "High-score milestones", "Career weeks atop the scoreboard (5 · 10 · 25 · 50).");

    // --- CHAPTER VI: FRONT OFFICE (19 records) ---
    add("VI", "Activity", "front-trades", "Most trades", "Career completed trades in the selected era.", { needsTx: true, toggles: ["total", "perSeason"] });
    add("VI", "Activity", "front-moves", "Most roster moves", "Adds, drops, waivers, and completed trades.", { needsTx: true, toggles: ["total", "perSeason"] });

    add("VI", "Trades", "front-partners", "Most frequent trade partners", "The manager pairs who kept finding reasons to make a deal.", { needsTx: true });
    add("VI", "Trades", "front-trade-value", "Career trade value", "Net useful points/week above positional starter median across scored trades (min 3 trades).", { needsTx: true, fmt: "signedWk" });
    add("VI", "Trades", "front-trade-heist", "Biggest trade heist", "Strongest single trade side in useful points/week after the deal.", { needsTx: true, fmt: "signedWk" });
    add("VI", "Trades", "front-trade-loss", "Costliest trade side", "Weakest single trade side in useful points/week after the deal.", { needsTx: true, fmt: "signedWk", asc: true });

    add("VI", "Waivers & FAAB", "front-waiver-value", "Career waiver value", "Realized started points gained from wire pickups minus surrendered production.", { needsTx: true, fmt: "signed1", toggles: ["total", "perSeason"] });
    add("VI", "Waivers & FAAB", "front-best-pickup", "Greatest pickup", "Single waiver/FA pickup returning the most realized starter points.", { needsTx: true, fmt: "signed1" });
    add("VI", "Waivers & FAAB", "front-worst-drop", "The ones that got away", "Drops whose surrendered started points hurt the most elsewhere.", { needsTx: true, fmt: "signed1", asc: true });
    add("VI", "Waivers & FAAB", "front-faab-bid", "Highest FAAB bid", "Largest successful paid FAAB claims in the transaction archive.", { needsTx: true, fmt: "dollar" });
    add("VI", "Waivers & FAAB", "front-faab-acquisition-best", "Best FAAB acquisition", "Paid FAAB claim returning the most realized lineup value.", { needsTx: true, fmt: "signed1" });
    add("VI", "Waivers & FAAB", "front-faab-acquisition-worst", "Worst FAAB acquisition", "Paid FAAB claim with the weakest realized lineup return.", { needsTx: true, fmt: "signed1", asc: true });
    add("VI", "Waivers & FAAB", "front-faab-roi", "FAAB return on investment", "Net realized value per FAAB dollar spent (min $25 spent).", { needsTx: true, fmt: "signed1" });

    add("VI", "Draft", "front-draft-steal", "Greatest draft pick", "Started points returned minus league-average expectation for that draft slot.", { fmt: "signed1" });
    add("VI", "Draft", "front-draft-bust", "Biggest draft bust", "Draft pick falling furthest below its slot expectation.", { fmt: "signed1", asc: true });
    add("VI", "Draft", "front-best-drafter", "Best career drafter", "Average slot-relative realized value per draft pick.", { fmt: "signed1" });
    add("VI", "Draft", "front-best-draft-season", "Best draft season", "Highest average slot-relative pick value in a single draft class.", { fmt: "signed1" });
    add("VI", "Draft", "front-worst-draft-season", "Worst draft season", "Lowest average slot-relative pick value in a single draft class.", { fmt: "signed1", asc: true });
    add("VI", "Draft", "front-draft-position", "Best drafter by position", "Career average slot-relative pick value by position (min 3 picks).", { fmt: "signed1" });

    return list;
  }

  const RECORD_CATALOG = buildCatalog();
  const RECORD_BY_ID = {};
  RECORD_CATALOG.forEach(r => { RECORD_BY_ID[r.id] = r; });

  // =========================================================================
  // CORE ANALYTICS ENGINE (Computes Chapters I–VI from Sleeper Archive)
  // =========================================================================
  function computeChapterData(core, txData, rawStats, chapterId, filters) {
    const seasons = filterSeasons(core, filters);
    const mgrName = (oid) => (core.managers[oid] && core.managers[oid].username) || oid;
    const results = {};

    // Build shared regular-season + playoff team-week analytics
    const career = {};
    const ensureCareer = (oid) => {
      if (!career[oid]) {
        career[oid] = {
          ownerId: oid, name: mgrName(oid), seasons: new Set(), games: 0,
          w: 0, l: 0, t: 0, pts: 0, oppPts: 0, expOppPts: 0,
          apW: 0, apL: 0, apT: 0, medW: 0, medL: 0, medT: 0,
          blowouts: 0, narrowWins: 0, highWeeks: 0, topHalfWeeks: 0,
          poW: 0, poL: 0, poPts: 0, poGames: 0,
          titles: 0, finals: 0, playoffTrips: 0, regTitles: 0, divTitles: 0, ptsTitles: 0, apTitles: 0,
          divSeasons: 0, expWins: 0, weekLogs: []
        };
      }
      return career[oid];
    };

    const seasonRows = [];
    const matchupGames = [];
    const seasonTeamMap = {}; // season_ownerId -> stats

    seasons.forEach(s => {
      const stByOwner = {};
      Object.values(s.rosters).forEach(r => {
        const c = ensureCareer(r.ownerId);
        c.seasons.add(s.season);
        if (s.divisions > 0) c.divSeasons++;
        if (s.winnersRosters.has(r.rosterId)) c.playoffTrips++;
        if (s.champRosterId === r.rosterId) c.titles++;
        if (s.champRosterId === r.rosterId || s.runnerUpRosterId === r.rosterId) c.finals++;

        stByOwner[r.ownerId] = {
          season: s.season, ownerId: r.ownerId, name: r.username, teamName: r.teamName,
          rosterId: r.rosterId, division: r.division,
          w: 0, l: 0, t: 0, games: 0, pts: 0, oppPts: 0,
          apW: 0, apL: 0, apT: 0, medW: 0, medL: 0, medT: 0,
          highWeeks: 0, topHalfWeeks: 0, blowoutLosses: 0, expWins: 0,
          madePlayoffs: s.winnersRosters.has(r.rosterId),
          wonTitle: s.champRosterId === r.rosterId,
          madeFinals: s.champRosterId === r.rosterId || s.runnerUpRosterId === r.rosterId
        };
        seasonTeamMap[s.season + "_" + r.ownerId] = stByOwner[r.ownerId];
      });

      // Compute regular-season weekly rankings & games
      let regTotalPts = 0, regTeamWeeks = 0;

      s.weeks.forEach(wk => {
        // Record every game for Matchups chapter
        wk.games.forEach(g => {
          if (matchesStage(g.stage, filters.stage)) {
            matchupGames.push(g);
          }
          // Playoff career stats (winners bracket)
          if (g.stage === "playoffs" || g.stage === "championship") {
            const ca = ensureCareer(g.aOwnerId), cb = ensureCareer(g.bOwnerId);
            ca.poPts += g.aPts; ca.poGames++;
            cb.poPts += g.bPts; cb.poGames++;
            if (g.aPts > g.bPts) { ca.poW++; cb.poL++; }
            else if (g.bPts > g.aPts) { cb.poW++; ca.poL++; }
          }
        });

        // Apply stage filter for career scoring/wins when chapter I has non-default stage
        const useForCareer = (filters.stage === "all" || filters.stage === "regular")
          ? wk.isReg
          : wk.games.some(g => matchesStage(g.stage, filters.stage));

        if (!wk.isReg && !useForCareer) return;

        // Weekly scores for regular season (or filtered stage)
        const scores = wk.entries
          .map(e => ({ rosterId: e.roster_id, ownerId: (s.rosters[e.roster_id] || {}).ownerId, pts: Number(e.points || 0) }))
          .filter(x => x.ownerId && x.pts > 0);
        if (!scores.length) return;
        scores.sort((a, b) => b.pts - a.pts);
        const maxPts = scores[0].pts;
        const halfIdx = Math.floor(scores.length / 2);
        const median = scores.length % 2 === 0
          ? (scores[halfIdx - 1].pts + scores[halfIdx].pts) / 2
          : scores[halfIdx].pts;

        if (wk.isReg) {
          scores.forEach(sc => { regTotalPts += sc.pts; regTeamWeeks++; });
        }

        // All-play & weekly rank
        scores.forEach((a, rankIdx) => {
          let apw = 0, apl = 0, apt = 0;
          scores.forEach(b => {
            if (b.ownerId === a.ownerId) return;
            if (a.pts > b.pts) apw++;
            else if (a.pts < b.pts) apl++;
            else apt++;
          });
          const isHigh = Math.abs(a.pts - maxPts) < 0.001;
          const isTop3 = rankIdx < 3;
          const isTopHalf = a.pts > median || (Math.abs(a.pts - median) < 0.001 && rankIdx < halfIdx);
          const medRes = a.pts > median ? 1 : (a.pts < median ? -1 : 0);
          const expW = scores.length > 1 ? (apw + 0.5 * apt) / (scores.length - 1) : 0.5;

          const st = stByOwner[a.ownerId];
          if (wk.isReg && st) {
            st.apW += apw; st.apL += apl; st.apT += apt;
            if (medRes > 0) st.medW++; else if (medRes < 0) st.medL++; else st.medT++;
            if (isHigh) st.highWeeks++;
            if (isTopHalf) st.topHalfWeeks++;
            st.expWins += expW;
          }

          if (useForCareer) {
            const c = ensureCareer(a.ownerId);
            c.apW += apw; c.apL += apl; c.apT += apt;
            if (medRes > 0) c.medW++; else if (medRes < 0) c.medL++; else c.medT++;
            if (isHigh) c.highWeeks++;
            if (isTopHalf) c.topHalfWeeks++;
            c.expWins += expW;
            c.weekLogs.push({ season: s.season, week: wk.week, pts: a.pts, isHigh, isTop3, isTopHalf, win: null });
          }
        });

        // Matchup W/L for this week
        wk.games.forEach(g => {
          if (wk.isReg) {
            const sa = stByOwner[g.aOwnerId], sb = stByOwner[g.bOwnerId];
            if (sa && sb) {
              sa.games++; sb.games++;
              sa.pts += g.aPts; sa.oppPts += g.bPts;
              sb.pts += g.bPts; sb.oppPts += g.aPts;
              if (g.aPts > g.bPts) {
                sa.w++; sb.l++;
                if (g.aPts - g.bPts >= 30) sb.blowoutLosses++;
              } else if (g.bPts > g.aPts) {
                sb.w++; sa.l++;
                if (g.bPts - g.aPts >= 30) sa.blowoutLosses++;
              } else { sa.t++; sb.t++; }
            }
          }
          if (useForCareer && matchesStage(g.stage, filters.stage === "all" ? "regular" : filters.stage)) {
            const ca = ensureCareer(g.aOwnerId), cb = ensureCareer(g.bOwnerId);
            ca.games++; cb.games++;
            ca.pts += g.aPts; ca.oppPts += g.bPts;
            cb.pts += g.bPts; cb.oppPts += g.aPts;
            const logA = ca.weekLogs[ca.weekLogs.length - 1];
            const logB = cb.weekLogs[cb.weekLogs.length - 1];
            if (g.aPts > g.bPts) {
              ca.w++; cb.l++;
              if (g.aPts - g.bPts >= 30) ca.blowouts++;
              if (g.aPts - g.bPts <= 5) ca.narrowWins++;
              if (logA && logA.week === wk.week && logA.season === s.season) logA.win = 1;
              if (logB && logB.week === wk.week && logB.season === s.season) logB.win = 0;
            } else if (g.bPts > g.aPts) {
              cb.w++; ca.l++;
              if (g.bPts - g.aPts >= 30) cb.blowouts++;
              if (g.bPts - g.aPts <= 5) cb.narrowWins++;
              if (logB && logB.week === wk.week && logB.season === s.season) logB.win = 1;
              if (logA && logA.week === wk.week && logA.season === s.season) logA.win = 0;
            } else {
              ca.t++; cb.t++;
              if (logA) logA.win = 0.5;
              if (logB) logB.win = 0.5;
            }
          }
        });
      });

      const lgAvgPpg = regTeamWeeks > 0 ? regTotalPts / regTeamWeeks : 1;
      const stList = Object.values(stByOwner).filter(x => x.games > 0);
      stList.forEach(st => {
        st.lgAvgPpg = lgAvgPpg;
        st.schedIdx = st.games > 0 ? ((st.oppPts / st.games) / lgAvgPpg) * 100 : 100;
        const c = ensureCareer(st.ownerId);
        c.expOppPts += st.games * lgAvgPpg;
        seasonRows.push(st);
      });

      // Season hardware titles (regular-season, points, all-play, division)
      if (stList.length) {
        const regSorted = stList.slice().sort((a, b) => (b.w + 0.5 * b.t) - (a.w + 0.5 * a.t) || b.pts - a.pts);
        ensureCareer(regSorted[0].ownerId).regTitles++;

        const ptsSorted = stList.slice().sort((a, b) => b.pts - a.pts);
        ensureCareer(ptsSorted[0].ownerId).ptsTitles++;

        const apSorted = stList.slice().sort((a, b) => (b.apW + 0.5 * b.apT) - (a.apW + 0.5 * a.apT) || b.pts - a.pts);
        ensureCareer(apSorted[0].ownerId).apTitles++;

        if (s.divisions > 0) {
          const byDiv = {};
          stList.forEach(st => { (byDiv[st.division] = byDiv[st.division] || []).push(st); });
          Object.values(byDiv).forEach(arr => {
            arr.sort((a, b) => (b.w + 0.5 * b.t) - (a.w + 0.5 * a.t) || b.pts - a.pts);
            if (arr[0]) ensureCareer(arr[0].ownerId).divTitles++;
          });
        }
      }
    });

    const careerList = Object.values(career);
    const minSeasons = seasons.length >= 3 ? 3 : 1;
    const minWeeks = seasons.length >= 2 ? 28 : 1;

    // --- CHAPTER I: CAREERS ---
    if (!chapterId || chapterId === "I") {
      const mkC = (id, fn, opts) => {
        const rec = RECORD_BY_ID[id];
        const rows = [];
        careerList.forEach(c => {
          const r = fn(c);
          if (r == null) return;
          rows.push(Object.assign({ ownerId: c.ownerId, holder: c.name, seasons: c.seasons.size, games: c.games }, r));
        });
        results[id] = rankRows(rows, rec.asc);
      };

      mkC("career-wins", c => ({ val: c.w, detail: c.seasons.size + " seasons · " + c.w + "–" + c.l }));
      mkC("career-losses", c => ({ val: c.l, detail: c.seasons.size + " seasons · " + c.w + "–" + c.l }));
      mkC("career-win-pct", c => c.seasons.size >= minSeasons && c.games > 0 ? ({ val: (c.w + 0.5 * c.t) / c.games, detail: c.seasons.size + " seasons · " + c.w + "–" + c.l }) : null);
      mkC("career-allplay-wins", c => ({ val: c.apW, detail: c.seasons.size + " seasons · " + c.apW + "–" + c.apL + " all-play" }));
      mkC("career-allplay-losses", c => ({ val: c.apL, detail: c.seasons.size + " seasons · " + c.apW + "–" + c.apL + " all-play" }));
      mkC("career-median", c => {
        const g = c.medW + c.medL + c.medT;
        return g >= minWeeks ? ({ val: (c.medW + 0.5 * c.medT) / g, detail: c.medW + "–" + c.medL + " vs median · " + g + " wks" }) : null;
      });
      mkC("career-all-play", c => {
        const g = c.apW + c.apL + c.apT;
        return g > 0 && c.seasons.size >= minSeasons ? ({ val: (c.apW + 0.5 * c.apT) / g, detail: c.apW + " all-play wins" }) : null;
      });
      mkC("career-blowouts", c => ({ val: c.blowouts, detail: c.seasons.size + " seasons · 30+ pt wins" }));
      mkC("career-narrow-wins", c => ({ val: c.narrowWins, detail: c.seasons.size + " seasons · ≤5 pt wins" }));
      mkC("career-points", c => ({ val: Math.round(c.pts), detail: c.seasons.size + " seasons · " + fmtNum(c.pts / Math.max(1, c.games), 1) + " ppg" }));
      mkC("career-high-weeks", c => ({ val: c.highWeeks, detail: c.seasons.size + " seasons" }));
      mkC("career-top-half-rate", c => {
        const g = c.weekLogs.length;
        return g >= minWeeks ? ({ val: c.topHalfWeeks / g, detail: c.topHalfWeeks + " of " + g + " weeks" }) : null;
      });
      mkC("career-playoff-wins", c => ({ val: c.poW, detail: c.seasons.size + " seasons · " + c.poW + "–" + c.poL + " playoffs" }));
      mkC("career-playoff-losses", c => ({ val: c.poL, detail: c.seasons.size + " seasons · " + c.poW + "–" + c.poL + " playoffs" }));
      mkC("career-playoff-points", c => ({ val: Math.round(c.poPts), games: c.poGames || 1, detail: c.poGames + " playoff games" }));
      mkC("career-championships", c => ({ val: c.titles, detail: c.seasons.size + " seasons" }));
      mkC("career-finals", c => ({ val: c.finals, detail: c.seasons.size + " seasons" }));
      mkC("career-playoff-trips", c => ({ val: c.playoffTrips, detail: c.seasons.size + " seasons" }));
      mkC("career-reg-titles", c => ({ val: c.regTitles, detail: c.seasons.size + " seasons" }));
      mkC("career-division-titles", c => c.divSeasons > 0 ? ({ val: c.divTitles, seasons: c.divSeasons, detail: c.divSeasons + " division seasons" }) : null);
      mkC("career-points-titles", c => ({ val: c.ptsTitles, detail: c.seasons.size + " seasons" }));
      mkC("career-allplay-titles", c => ({ val: c.apTitles, detail: c.seasons.size + " seasons" }));
      mkC("career-luckiest", c => ({ val: (c.w + 0.5 * c.t) - c.expWins, detail: c.w + " wins vs " + fmtNum(c.expWins, 1) + " expected" }));
      mkC("career-unluckiest", c => ({ val: (c.w + 0.5 * c.t) - c.expWins, detail: c.w + " wins vs " + fmtNum(c.expWins, 1) + " expected" }));
      mkC("career-hardest-schedule", c => c.games >= minWeeks && c.expOppPts > 0 ? ({ val: (c.oppPts / c.expOppPts) * 100, detail: c.seasons.size + " seasons · " + fmtNum(c.oppPts / c.games, 1) + " opp ppg" }) : null);
      mkC("career-easiest-schedule", c => c.games >= minWeeks && c.expOppPts > 0 ? ({ val: (c.oppPts / c.expOppPts) * 100, detail: c.seasons.size + " seasons · " + fmtNum(c.oppPts / c.games, 1) + " opp ppg" }) : null);
    }

    // --- CHAPTER II: SEASONS ---
    if (!chapterId || chapterId === "II") {
      const mkS = (id, fn) => {
        const rec = RECORD_BY_ID[id];
        const rows = [];
        seasonRows.forEach(st => {
          const r = fn(st);
          if (r == null) return;
          rows.push(Object.assign({ ownerId: st.ownerId, holder: st.name + " · " + st.season, season: st.season }, r));
        });
        results[id] = rankRows(rows, rec.asc);
      };

      mkS("season-wins", s => ({ val: s.w, detail: s.w + "–" + s.l + " · " + fmtNum(s.pts, 1) + " pts" }));
      mkS("season-win-pct", s => ({ val: (s.w + 0.5 * s.t) / s.games, detail: s.w + "–" + s.l }));
      mkS("season-points", s => ({ val: s.pts, detail: s.w + "–" + s.l + " · " + fmtNum(s.pts / s.games, 1) + " ppg" }));
      mkS("season-median", s => {
        const g = s.medW + s.medL + s.medT;
        return g > 0 ? ({ val: (s.medW + 0.5 * s.medT) / g, detail: s.medW + "–" + s.medL + " vs median" }) : null;
      });
      mkS("season-allplay", s => {
        const g = s.apW + s.apL + s.apT;
        return g > 0 ? ({ val: (s.apW + 0.5 * s.apT) / g, detail: s.apW + "–" + s.apL + " all-play" }) : null;
      });
      mkS("season-allplay-wins", s => ({ val: s.apW, detail: s.apW + "–" + s.apL + " all-play" }));
      mkS("season-point-diff", s => ({ val: (s.pts - s.oppPts) / s.games, detail: fmtNum(s.pts, 1) + " PF · " + fmtNum(s.oppPts, 1) + " PA" }));
      mkS("season-high-weeks", s => ({ val: s.highWeeks, detail: s.games + " regular-season weeks" }));
      mkS("season-top-half", s => ({ val: s.topHalfWeeks / s.games, detail: s.topHalfWeeks + " of " + s.games + " weeks" }));
      mkS("season-allplay-losses", s => ({ val: s.apL, detail: s.apW + "–" + s.apL + " all-play" }));
      mkS("season-most-losses", s => ({ val: s.l, detail: s.w + "–" + s.l }));
      mkS("season-fewest-points", s => s.games >= 14 ? ({ val: s.pts, detail: s.w + "–" + s.l + " · " + fmtNum(s.pts / s.games, 1) + " ppg" }) : null);
      mkS("season-blowout-losses", s => ({ val: s.blowoutLosses, detail: s.w + "–" + s.l + " · 30+ pt losses" }));
      mkS("season-luckiest", s => ({ val: (s.w + 0.5 * s.t) - s.expWins, detail: s.w + " wins vs " + fmtNum(s.expWins, 1) + " expected" }));
      mkS("season-unluckiest", s => ({ val: (s.w + 0.5 * s.t) - s.expWins, detail: s.w + " wins vs " + fmtNum(s.expWins, 1) + " expected" }));
      mkS("season-toughest-schedule", s => ({ val: s.schedIdx, detail: fmtNum(s.oppPts / s.games, 1) + " opp ppg (lg avg " + fmtNum(s.lgAvgPpg, 1) + ")" }));
      mkS("season-easiest-schedule", s => ({ val: s.schedIdx, detail: fmtNum(s.oppPts / s.games, 1) + " opp ppg (lg avg " + fmtNum(s.lgAvgPpg, 1) + ")" }));
    }

    // --- CHAPTER III: MATCHUPS ---
    if (!chapterId || chapterId === "III") {
      const highScores = [], lowScores = [], highComb = [], lowComb = [];
      const blowouts = [], narrow = [], badBeats = [], escapes = [], shares = [];

      matchupGames.forEach(g => {
        const na = mgrName(g.aOwnerId), nb = mgrName(g.bOwnerId);
        const tag = g.season + " W" + g.week + (g.stage !== "regular" ? " · " + g.stage : "");
        const winA = g.aPts >= g.bPts;
        const wName = winA ? na : nb, lName = winA ? nb : na;
        const wOwner = winA ? g.aOwnerId : g.bOwnerId, lOwner = winA ? g.bOwnerId : g.aOwnerId;
        const wPts = winA ? g.aPts : g.bPts, lPts = winA ? g.bPts : g.aPts;
        const margin = wPts - lPts;
        const comb = g.aPts + g.bPts;
        const expand = wName + " " + fmtNum(wPts, 2) + " def. " + lName + " " + fmtNum(lPts, 2) + " (" + tag + ", margin +" + fmtNum(margin, 2) + ")";

        highScores.push({ ownerId: g.aOwnerId, holder: na, val: g.aPts, detail: tag + " vs " + nb, expand });
        highScores.push({ ownerId: g.bOwnerId, holder: nb, val: g.bPts, detail: tag + " vs " + na, expand });
        lowScores.push({ ownerId: g.aOwnerId, holder: na, val: g.aPts, detail: tag + " vs " + nb, expand });
        lowScores.push({ ownerId: g.bOwnerId, holder: nb, val: g.bPts, detail: tag + " vs " + na, expand });

        highComb.push({ ownerId: wOwner, ownerId2: lOwner, holder: wName + " & " + lName, val: comb, detail: tag + " · " + fmtNum(wPts, 1) + "–" + fmtNum(lPts, 1), expand });
        lowComb.push({ ownerId: wOwner, ownerId2: lOwner, holder: wName + " & " + lName, val: comb, detail: tag + " · " + fmtNum(wPts, 1) + "–" + fmtNum(lPts, 1), expand });

        if (margin > 0) {
          blowouts.push({ ownerId: wOwner, holder: wName, val: margin, detail: tag + " vs " + lName + " (" + fmtNum(wPts, 1) + "–" + fmtNum(lPts, 1) + ")", expand });
          narrow.push({ ownerId: wOwner, holder: wName, val: margin, detail: tag + " vs " + lName + " (" + fmtNum(wPts, 2) + "–" + fmtNum(lPts, 2) + ")", expand });
          badBeats.push({ ownerId: lOwner, holder: lName, val: lPts, detail: tag + " lost to " + wName + " (" + fmtNum(wPts, 1) + ")", expand });
          escapes.push({ ownerId: wOwner, holder: wName, val: wPts, detail: tag + " def. " + lName + " (" + fmtNum(lPts, 1) + ")", expand });
          if (comb > 0) {
            shares.push({ ownerId: wOwner, holder: wName, val: wPts / comb, detail: tag + " vs " + lName + " (" + fmtNum(wPts, 1) + " of " + fmtNum(comb, 1) + ")", expand });
          }
        }
      });

      results["matchup-high-score"] = rankRows(highScores, false);
      results["matchup-low-score"] = rankRows(lowScores, true);
      results["matchup-high-combined"] = rankRows(highComb, false);
      results["matchup-low-combined"] = rankRows(lowComb, true);
      results["matchup-biggest-blowout"] = rankRows(blowouts, false);
      results["matchup-narrowest-win"] = rankRows(narrow, true);
      results["matchup-bad-beat"] = rankRows(badBeats, false);
      results["matchup-escape"] = rankRows(escapes, true);
      results["matchup-points-share"] = rankRows(shares, false);
    }

    // --- CHAPTER IV: PLAYERS & LINEUPS (72 records) ---
    if (!chapterId || chapterId === "IV") {
      const bestGames = [];
      const playerSeason = {}; // season_pid -> { pid, season, pts, starts, owners: Set }
      const playerCareer = {}; // pid -> { pid, pts, starts, seasons: Set }
      const franchisePlayer = {}; // ownerId_pid -> { ownerId, pid, pts, starts }

      // Position crown accumulators
      const weekPosAvg = {}; // season_week_pos -> { sum, cnt }
      const starterLogs = []; // { season, week, ownerId, pos, pts }

      // Lineup management accumulators
      const lineupByOwner = {}; // ownerId -> { started, optimal, weeks, perfect, seasons: Set }
      const worstBenchWeeks = [];
      const optimalHighs = [];

      // Raw stat accumulators (if rawStats loaded)
      const rawTeamCareer = {}, rawTeamSeason = {}, rawTeamWeek = [];
      const rawPlayerCareer = {}, rawPlayerSeason = {}, rawPlayerWeek = [];

      seasons.forEach(s => {
        s.weeks.forEach(wk => {
          // Determine stage for each rosterId in this week
          const stageByRoster = {};
          wk.games.forEach(g => {
            stageByRoster[g.aRosterId] = g.stage;
            stageByRoster[g.bRosterId] = g.stage;
          });

          const rawWk = rawStats ? rawStats.get(s.season + "_" + wk.week) : null;

          wk.entries.forEach(e => {
            const roster = s.rosters[e.roster_id];
            if (!roster) return;
            const stage = stageByRoster[e.roster_id] || (wk.isReg ? "regular" : "consolation");
            if (!matchesStage(stage, filters.stage)) return;

            const ownerId = roster.ownerId;
            const pPtsMap = e.players_points || {};
            const starters = Array.isArray(e.starters) ? e.starters : [];
            const starterSet = new Set(starters);
            const allPids = Array.isArray(e.players) && e.players.length ? e.players : Object.keys(pPtsMap);

            // Team raw stats for this week
            const teamWkRaw = rawWk ? {} : null;

            allPids.forEach(pid => {
              if (!pid || pid === "0") return;
              const info = getPlayerInfo(core.players, pid);
              const pts = Number(pPtsMap[pid] || 0);
              const isStarter = starterSet.has(pid);

              if (matchesPosition(info.posList, info.posKey, filters.position)) {
                if (pts > 0) {
                  bestGames.push({
                    ownerId, holder: info.name, val: pts,
                    detail: info.pos + " · " + roster.username + " · " + s.season + " W" + wk.week + (isStarter ? " (Started)" : " (Bench)")
                  });
                }
                const psKey = s.season + "_" + pid;
                if (!playerSeason[psKey]) playerSeason[psKey] = { pid, info, season: s.season, pts: 0, starts: 0, ownerId };
                playerSeason[psKey].pts += pts;
                if (isStarter) playerSeason[psKey].starts++;
                playerSeason[psKey].ownerId = ownerId;

                if (!playerCareer[pid]) playerCareer[pid] = { pid, info, pts: 0, starts: 0, seasons: new Set(), ownerId };
                playerCareer[pid].pts += pts;
                if (isStarter) playerCareer[pid].starts++;
                playerCareer[pid].seasons.add(s.season);
                playerCareer[pid].ownerId = ownerId;

                if (isStarter) {
                  const fpKey = ownerId + "_" + pid;
                  if (!franchisePlayer[fpKey]) franchisePlayer[fpKey] = { ownerId, name: roster.username, pid, info, pts: 0, starts: 0 };
                  franchisePlayer[fpKey].pts += pts;
                  franchisePlayer[fpKey].starts++;
                }

                // Raw stats for player
                if (rawWk && rawWk[pid]) {
                  const st = rawWk[pid];
                  if (!rawPlayerCareer[pid]) rawPlayerCareer[pid] = { pid, info, ownerId, stats: {} };
                  if (!rawPlayerSeason[psKey]) rawPlayerSeason[psKey] = { pid, info, season: s.season, ownerId, stats: {} };
                  RAW_STAT_KEYS.forEach(rk => {
                    const v = st[rk.key] || 0;
                    if (!v) return;
                    rawPlayerCareer[pid].stats[rk.key] = (rawPlayerCareer[pid].stats[rk.key] || 0) + v;
                    rawPlayerSeason[psKey].stats[rk.key] = (rawPlayerSeason[psKey].stats[rk.key] || 0) + v;
                    rawPlayerWeek.push({ key: rk.key, ownerId, holder: info.name, val: v, detail: info.pos + " · " + roster.username + " · " + s.season + " W" + wk.week });
                  });
                }
              }

              if (isStarter) {
                const posGroup = ["QB", "RB", "WR", "TE", "DL", "LB", "DB"].includes(info.pos) ? info.pos : info.pos;
                const wpKey = s.season + "_" + wk.week + "_" + posGroup;
                if (!weekPosAvg[wpKey]) weekPosAvg[wpKey] = { sum: 0, cnt: 0 };
                weekPosAvg[wpKey].sum += pts;
                weekPosAvg[wpKey].cnt++;
                starterLogs.push({ season: s.season, week: wk.week, ownerId, pos: posGroup, posList: info.posList, posKey: info.posKey, pts });

                if (rawWk && rawWk[pid] && matchesPosition(info.posList, info.posKey, filters.position)) {
                  const st = rawWk[pid];
                  RAW_STAT_KEYS.forEach(rk => {
                    const v = st[rk.key] || 0;
                    if (v) teamWkRaw[rk.key] = (teamWkRaw[rk.key] || 0) + v;
                  });
                }
              }
            });

            if (teamWkRaw) {
              const tcKey = ownerId;
              const tsKey = s.season + "_" + ownerId;
              if (!rawTeamCareer[tcKey]) rawTeamCareer[tcKey] = { ownerId, name: roster.username, seasons: new Set(), games: 0, stats: {} };
              rawTeamCareer[tcKey].seasons.add(s.season);
              rawTeamCareer[tcKey].games++;
              if (!rawTeamSeason[tsKey]) rawTeamSeason[tsKey] = { ownerId, name: roster.username, season: s.season, stats: {} };
              RAW_STAT_KEYS.forEach(rk => {
                const v = teamWkRaw[rk.key] || 0;
                if (!v) return;
                rawTeamCareer[tcKey].stats[rk.key] = (rawTeamCareer[tcKey].stats[rk.key] || 0) + v;
                rawTeamSeason[tsKey].stats[rk.key] = (rawTeamSeason[tsKey].stats[rk.key] || 0) + v;
                rawTeamWeek.push({ key: rk.key, ownerId, holder: roster.username, val: v, detail: s.season + " W" + wk.week });
              });
            }

            // Optimal lineup computation (when players_points is present and started > 0)
            const startedPts = Number(e.points || 0);
            if (startedPts > 0 && allPids.length >= s.starterSlots.length) {
              const rosterPlayers = allPids.map(pid => {
                const info = getPlayerInfo(core.players, pid);
                return { id: pid, name: info.name, posList: info.posList, pts: Number(pPtsMap[pid] || 0) };
              });
              const opt = computeOptimalLineup(s.starterSlots, rosterPlayers);
              const optimalPts = Math.max(startedPts, opt.optimalPts);
              const unused = Math.max(0, optimalPts - startedPts);

              if (!lineupByOwner[ownerId]) lineupByOwner[ownerId] = { ownerId, name: roster.username, started: 0, optimal: 0, weeks: 0, perfect: 0, seasons: new Set() };
              const lo = lineupByOwner[ownerId];
              lo.started += startedPts;
              lo.optimal += optimalPts;
              lo.weeks++;
              lo.seasons.add(s.season);
              if (unused < 0.05) lo.perfect++;

              worstBenchWeeks.push({
                ownerId, holder: roster.username, val: unused,
                detail: s.season + " W" + wk.week + " · Started " + fmtNum(startedPts, 1) + " / Opt " + fmtNum(optimalPts, 1)
              });
              optimalHighs.push({
                ownerId, holder: roster.username, val: optimalPts,
                detail: s.season + " W" + wk.week + " · Actual " + fmtNum(startedPts, 1)
              });
            }
          });
        });
      });

      results["player-best-game"] = rankRows(bestGames, false);
      results["player-best-season"] = rankRows(Object.values(playerSeason).map(x => ({
        ownerId: x.ownerId, holder: x.info.name + " · " + x.season, val: x.pts,
        detail: x.info.pos + " · " + x.starts + " starts"
      })), false);
      results["player-career-points"] = rankRows(Object.values(playerCareer).map(x => ({
        ownerId: x.ownerId, holder: x.info.name, val: x.pts,
        detail: x.info.pos + " · " + x.seasons.size + " seasons · " + x.starts + " starts"
      })), false);
      results["player-career-starts"] = rankRows(Object.values(playerCareer).map(x => ({
        ownerId: x.ownerId, holder: x.info.name, val: x.starts,
        detail: x.info.pos + " · " + x.seasons.size + " seasons · " + fmtNum(x.pts, 1) + " pts"
      })), false);
      results["player-franchise"] = rankRows(Object.values(franchisePlayer).map(x => ({
        ownerId: x.ownerId, holder: x.info.name, val: x.pts,
        detail: x.name + " · " + x.info.pos + " · " + x.starts + " starts"
      })), false);

      // Position crowns
      const posCareerAcc = {}, posSeasonAcc = {};
      starterLogs.forEach(sl => {
        if (!matchesPosition(sl.posList, sl.posKey, filters.position)) return;
        const avg = weekPosAvg[sl.season + "_" + sl.week + "_" + sl.pos];
        if (!avg || !avg.cnt) return;
        const exp = avg.sum / avg.cnt;
        const ck = sl.ownerId + "_" + sl.pos;
        if (!posCareerAcc[ck]) posCareerAcc[ck] = { ownerId: sl.ownerId, pos: sl.pos, pts: 0, exp: 0, starts: 0, seasons: new Set() };
        posCareerAcc[ck].pts += sl.pts; posCareerAcc[ck].exp += exp; posCareerAcc[ck].starts++; posCareerAcc[ck].seasons.add(sl.season);

        const sk = sl.season + "_" + sl.ownerId + "_" + sl.pos;
        if (!posSeasonAcc[sk]) posSeasonAcc[sk] = { season: sl.season, ownerId: sl.ownerId, pos: sl.pos, pts: 0, exp: 0, starts: 0 };
        posSeasonAcc[sk].pts += sl.pts; posSeasonAcc[sk].exp += exp; posSeasonAcc[sk].starts++;
      });

      const minPosCareer = seasons.length >= 2 ? 20 : 8;
      results["position-career-index"] = rankRows(
        Object.values(posCareerAcc).filter(x => x.starts >= minPosCareer && x.exp > 0).map(x => ({
          ownerId: x.ownerId, holder: mgrName(x.ownerId), val: (x.pts / x.exp) * 100,
          detail: x.pos + " · " + x.seasons.size + " seasons · " + x.starts + " starts"
        })), false
      );
      results["position-best-season"] = rankRows(
        Object.values(posSeasonAcc).filter(x => x.starts >= 10 && x.exp > 0).map(x => ({
          ownerId: x.ownerId, holder: mgrName(x.ownerId) + " · " + x.season, val: (x.pts / x.exp) * 100,
          detail: x.pos + " · " + x.starts + " starts"
        })), false
      );

      // Lineup management
      const minLineupWks = seasons.length >= 2 ? 20 : 5;
      const loList = Object.values(lineupByOwner).filter(x => x.weeks >= minLineupWks && x.optimal > 0);
      results["lineup-efficiency"] = rankRows(loList.map(x => ({
        ownerId: x.ownerId, holder: x.name, val: x.started / x.optimal,
        detail: x.seasons.size + " seasons · " + x.weeks + " lineup weeks"
      })), false);
      results["lineup-perfect-rate"] = rankRows(loList.map(x => ({
        ownerId: x.ownerId, holder: x.name, val: x.perfect / x.weeks,
        detail: x.perfect + " of " + x.weeks + " weeks"
      })), false);
      results["lineup-bench-discipline"] = rankRows(loList.map(x => ({
        ownerId: x.ownerId, holder: x.name, val: (x.optimal - x.started) / x.weeks,
        detail: x.seasons.size + " seasons · " + x.weeks + " lineup weeks"
      })), true);
      results["lineup-worst-week"] = rankRows(worstBenchWeeks, false);
      results["lineup-optimal-high"] = rankRows(optimalHighs, false);

      // 60 Raw Stats records (populated once rawStats is loaded)
      if (rawStats) {
        RAW_STAT_KEYS.forEach(rk => {
          const slug = rk.key.replace("_", "-");
          results["raw-team-career-" + slug] = rankRows(Object.values(rawTeamCareer).map(x => ({
            ownerId: x.ownerId, holder: x.name, val: x.stats[rk.key] || 0, seasons: x.seasons.size, games: x.games,
            detail: x.seasons.size + " seasons · " + x.games + " weeks"
          })).filter(x => x.val > 0), false);

          results["raw-team-season-" + slug] = rankRows(Object.values(rawTeamSeason).map(x => ({
            ownerId: x.ownerId, holder: x.name + " · " + x.season, val: x.stats[rk.key] || 0,
            detail: x.season + " starting lineups"
          })).filter(x => x.val > 0), false);

          results["raw-team-week-" + slug] = rankRows(rawTeamWeek.filter(x => x.key === rk.key), false);

          results["raw-player-career-" + slug] = rankRows(Object.values(rawPlayerCareer).map(x => ({
            ownerId: x.ownerId, holder: x.info.name, val: x.stats[rk.key] || 0,
            detail: x.info.pos
          })).filter(x => x.val > 0), false);

          results["raw-player-season-" + slug] = rankRows(Object.values(rawPlayerSeason).map(x => ({
            ownerId: x.ownerId, holder: x.info.name + " · " + x.season, val: x.stats[rk.key] || 0,
            detail: x.info.pos
          })).filter(x => x.val > 0), false);

          results["raw-player-week-" + slug] = rankRows(rawPlayerWeek.filter(x => x.key === rk.key), false);
        });
      }
    }

    // --- CHAPTER V: STREAKS & MILESTONES (16 records) ---
    if (!chapterId || chapterId === "V") {
      function longestRun(arr, pred) {
        let best = 0, cur = 0, bestRange = "", startLbl = "";
        arr.forEach((item, i) => {
          if (pred(item)) {
            if (cur === 0) startLbl = item.lbl;
            cur++;
            if (cur > best) { best = cur; bestRange = startLbl + " – " + item.lbl; }
          } else { cur = 0; }
        });
        return { best, range: bestRange };
      }

      const wStreaks = { wins: [], losses: [], high: [], top3: [], topHalf: [], dHigh: [], dTopHalf: [] };
      const sStreaks = { dPlayoffs: [], dTitles: [], winning: [], playoffs: [], finals: [], titles: [] };

      careerList.forEach(c => {
        const wLogs = c.weekLogs.slice().sort((a, b) => (a.season - b.season) || (a.week - b.week))
          .map(x => Object.assign({}, x, { lbl: x.season + " W" + x.week }));

        const pushW = (arr, res) => { if (res.best > 0) arr.push({ ownerId: c.ownerId, holder: c.name, val: res.best, detail: res.range }); };
        pushW(wStreaks.wins, longestRun(wLogs, x => x.win === 1));
        pushW(wStreaks.losses, longestRun(wLogs, x => x.win === 0));
        pushW(wStreaks.high, longestRun(wLogs, x => x.isHigh));
        pushW(wStreaks.top3, longestRun(wLogs, x => x.isTop3));
        pushW(wStreaks.topHalf, longestRun(wLogs, x => x.isTopHalf));
        pushW(wStreaks.dHigh, longestRun(wLogs, x => !x.isHigh));
        pushW(wStreaks.dTopHalf, longestRun(wLogs, x => !x.isTopHalf));

        const sLogs = seasons.map(s => seasonTeamMap[s.season + "_" + c.ownerId]).filter(Boolean)
          .map(x => Object.assign({}, x, { lbl: String(x.season) }));
        const pushS = (arr, res) => { if (res.best > 0) arr.push({ ownerId: c.ownerId, holder: c.name, val: res.best, detail: res.range }); };
        pushS(sStreaks.dPlayoffs, longestRun(sLogs, x => !x.madePlayoffs));
        pushS(sStreaks.dTitles, longestRun(sLogs, x => !x.wonTitle));
        pushS(sStreaks.winning, longestRun(sLogs, x => x.w > x.l));
        pushS(sStreaks.playoffs, longestRun(sLogs, x => x.madePlayoffs));
        pushS(sStreaks.finals, longestRun(sLogs, x => x.madeFinals));
        pushS(sStreaks.titles, longestRun(sLogs, x => x.wonTitle));
      });

      results["streak-wins"] = rankRows(wStreaks.wins, false);
      results["streak-losses"] = rankRows(wStreaks.losses, false);
      results["streak-high-score"] = rankRows(wStreaks.high, false);
      results["streak-top-score"] = rankRows(wStreaks.top3, false);
      results["streak-top-half"] = rankRows(wStreaks.topHalf, false);
      results["drought-high-score"] = rankRows(wStreaks.dHigh, false);
      results["drought-top-half"] = rankRows(wStreaks.dTopHalf, false);
      results["season-drought-playoffs"] = rankRows(sStreaks.dPlayoffs, false);
      results["season-drought-titles"] = rankRows(sStreaks.dTitles, false);
      results["season-streak-winning"] = rankRows(sStreaks.winning, false);
      results["season-streak-playoffs"] = rankRows(sStreaks.playoffs, false);
      results["season-streak-finals"] = rankRows(sStreaks.finals, false);
      results["season-streak-titles"] = rankRows(sStreaks.titles, false);

      results["milestone-wins"] = rankRows(careerList.map(c => ({ ownerId: c.ownerId, holder: c.name, val: c.w, detail: "Next tier: " + ([50,100,150,200,250].find(m => m > c.w) || 250) })), false);
      results["milestone-points"] = rankRows(careerList.map(c => ({ ownerId: c.ownerId, holder: c.name, val: Math.round(c.pts), detail: "Next tier: " + fmtNum([5000,10000,15000,20000,25000].find(m => m > c.pts) || 25000) })), false);
      results["milestone-high-weeks"] = rankRows(careerList.map(c => ({ ownerId: c.ownerId, holder: c.name, val: c.highWeeks, detail: "Next tier: " + ([5,10,25,50].find(m => m > c.highWeeks) || 50) })), false);
    }

    // --- CHAPTER VI: FRONT OFFICE (19 records) ---
    if (!chapterId || chapterId === "VI") {
      // Build started-points lookup: season_ownerId_pid -> array of { week, pts }
      const startedByOwner = {};
      const startedByAny = {}; // season_pid -> array of { week, ownerId, pts }
      const weekPosMedians = {}; // season_week_pos -> median starter pts

      seasons.forEach(s => {
        s.weeks.forEach(wk => {
          const posBuckets = {};
          wk.entries.forEach(e => {
            const roster = s.rosters[e.roster_id];
            if (!roster) return;
            const pPts = e.players_points || {};
            (e.starters || []).forEach(pid => {
              if (!pid || pid === "0") return;
              const pts = Number(pPts[pid] || 0);
              const k1 = s.season + "_" + roster.ownerId + "_" + pid;
              (startedByOwner[k1] = startedByOwner[k1] || []).push({ week: wk.week, pts });
              const k2 = s.season + "_" + pid;
              (startedByAny[k2] = startedByAny[k2] || []).push({ week: wk.week, ownerId: roster.ownerId, pts });
              const pos = getPlayerInfo(core.players, pid).pos;
              (posBuckets[pos] = posBuckets[pos] || []).push(pts);
            });
          });
          Object.keys(posBuckets).forEach(pos => {
            const arr = posBuckets[pos].sort((a, b) => a - b);
            weekPosMedians[s.season + "_" + wk.week + "_" + pos] = arr[Math.floor(arr.length / 2)] || 0;
          });
        });
      });

      // 1. Draft records (6 records — only needs core!)
      const allPicks = [];
      const slotTotals = {}; // pickNo -> { sum, cnt }
      seasons.forEach(s => {
        s.drafts.forEach(dObj => {
          (dObj.picks || []).forEach(pk => {
            const roster = s.rosters[pk.roster_id];
            const ownerId = pk.picked_by || (roster && roster.ownerId);
            if (!ownerId || !pk.player_id) return;
            // Started points returned to the drafting manager in the draft season (and subsequent seasons in archive)
            let pts = 0;
            seasons.forEach(s2 => {
              if (s2.season < s.season) return;
              const arr = startedByOwner[s2.season + "_" + ownerId + "_" + pk.player_id] || [];
              arr.forEach(x => { pts += x.pts; });
            });
            const slotBucket = Math.ceil((pk.pick_no || 1) / 4);
            if (!slotTotals[slotBucket]) slotTotals[slotBucket] = { sum: 0, cnt: 0 };
            slotTotals[slotBucket].sum += pts;
            slotTotals[slotBucket].cnt++;
            allPicks.push({
              season: s.season, ownerId, name: mgrName(ownerId),
              pid: pk.player_id, info: getPlayerInfo(core.players, pk.player_id),
              pickNo: pk.pick_no || 1, round: pk.round || 1, slotBucket, pts
            });
          });
        });
      });

      const drafterCareer = {}, drafterSeason = {}, drafterPos = {};
      allPicks.forEach(pk => {
        const exp = slotTotals[pk.slotBucket] ? (slotTotals[pk.slotBucket].sum / slotTotals[pk.slotBucket].cnt) : 0;
        pk.val = pk.pts - exp;
        if (!drafterCareer[pk.ownerId]) drafterCareer[pk.ownerId] = { ownerId: pk.ownerId, name: pk.name, sum: 0, cnt: 0 };
        drafterCareer[pk.ownerId].sum += pk.val; drafterCareer[pk.ownerId].cnt++;

        const dsKey = pk.season + "_" + pk.ownerId;
        if (!drafterSeason[dsKey]) drafterSeason[dsKey] = { season: pk.season, ownerId: pk.ownerId, name: pk.name, sum: 0, cnt: 0 };
        drafterSeason[dsKey].sum += pk.val; drafterSeason[dsKey].cnt++;

        const dpKey = pk.ownerId + "_" + pk.info.pos;
        if (!drafterPos[dpKey]) drafterPos[dpKey] = { ownerId: pk.ownerId, name: pk.name, pos: pk.info.pos, sum: 0, cnt: 0 };
        drafterPos[dpKey].sum += pk.val; drafterPos[dpKey].cnt++;
      });

      results["front-draft-steal"] = rankRows(allPicks.map(pk => ({
        ownerId: pk.ownerId, holder: pk.info.name, val: pk.val,
        detail: pk.name + " · " + pk.season + " Rd " + pk.round + " (#" + pk.pickNo + ") · " + fmtNum(pk.pts, 1) + " started pts"
      })), false);
      results["front-draft-bust"] = rankRows(allPicks.map(pk => ({
        ownerId: pk.ownerId, holder: pk.info.name, val: pk.val,
        detail: pk.name + " · " + pk.season + " Rd " + pk.round + " (#" + pk.pickNo + ") · " + fmtNum(pk.pts, 1) + " started pts"
      })), true);
      results["front-best-drafter"] = rankRows(Object.values(drafterCareer).filter(x => x.cnt >= 3).map(x => ({
        ownerId: x.ownerId, holder: x.name, val: x.sum / x.cnt, detail: x.cnt + " picks"
      })), false);
      results["front-best-draft-season"] = rankRows(Object.values(drafterSeason).filter(x => x.cnt >= 2).map(x => ({
        ownerId: x.ownerId, holder: x.name + " · " + x.season, val: x.sum / x.cnt, detail: x.cnt + " picks"
      })), false);
      results["front-worst-draft-season"] = rankRows(Object.values(drafterSeason).filter(x => x.cnt >= 2).map(x => ({
        ownerId: x.ownerId, holder: x.name + " · " + x.season, val: x.sum / x.cnt, detail: x.cnt + " picks"
      })), true);
      results["front-draft-position"] = rankRows(Object.values(drafterPos).filter(x => x.cnt >= 3).map(x => ({
        ownerId: x.ownerId, holder: x.name, val: x.sum / x.cnt, detail: x.pos + " · " + x.cnt + " picks"
      })), false);

      // 2. Transactions, Trades, Waivers & FAAB (13 records — requires txData)
      if (txData) {
        const seasonSet = new Set(seasons.map(s => s.season));
        const seasonMap = {};
        seasons.forEach(s => { seasonMap[s.season] = s; });

        const tradeCount = {}, moveCount = {}, partnerPairs = {};
        const tradeValueByOwner = {}; // ownerId -> { netUseful, weeks, trades }
        const tradeSides = [];
        const waiverByOwner = {}; // ownerId -> { net, seasons: Set, faabNet, faabSpent }
        const pickups = [], drops = [], faabBids = [], faabAcq = [];

        txData.all.forEach(tx => {
          if (!seasonSet.has(tx._season)) return;
          const s = seasonMap[tx._season];
          const rosterIds = Array.isArray(tx.roster_ids) ? tx.roster_ids : [];
          const owners = rosterIds.map(rid => (s.rosters[rid] || {}).ownerId).filter(Boolean);

          owners.forEach(oid => {
            if (!moveCount[oid]) moveCount[oid] = { ownerId: oid, name: mgrName(oid), cnt: 0, seasons: new Set() };
            moveCount[oid].cnt++;
            moveCount[oid].seasons.add(tx._season);
          });

          if (tx.type === "trade") {
            owners.forEach(oid => {
              if (!tradeCount[oid]) tradeCount[oid] = { ownerId: oid, name: mgrName(oid), cnt: 0, seasons: new Set() };
              tradeCount[oid].cnt++;
              tradeCount[oid].seasons.add(tx._season);
            });
            if (owners.length === 2) {
              const pair = [owners[0], owners[1]].sort();
              const pk = pair[0] + "_" + pair[1];
              if (!partnerPairs[pk]) partnerPairs[pk] = { ownerId: pair[0], ownerId2: pair[1], holder: mgrName(pair[0]) + " & " + mgrName(pair[1]), cnt: 0 };
              partnerPairs[pk].cnt++;
            }

            // Evaluate trade useful points/week above positional starter median
            const adds = tx.adds || {};
            const dropsMap = tx.drops || {};
            const wksLeft = Math.max(1, 16 - tx._week + 1);

            owners.forEach((oid, idx) => {
              const rid = rosterIds[idx];
              let gain = 0, loss = 0, measuredPids = 0;
              Object.keys(adds).forEach(pid => {
                if (adds[pid] === rid) {
                  measuredPids++;
                  const pos = getPlayerInfo(core.players, pid).pos;
                  const arr = (startedByOwner[tx._season + "_" + oid + "_" + pid] || []).filter(x => x.week >= tx._week);
                  arr.forEach(x => { gain += Math.max(0, x.pts - (weekPosMedians[tx._season + "_" + x.week + "_" + pos] || 0)); });
                }
              });
              Object.keys(dropsMap).forEach(pid => {
                if (dropsMap[pid] === rid) {
                  measuredPids++;
                  const pos = getPlayerInfo(core.players, pid).pos;
                  const arr = (startedByAny[tx._season + "_" + pid] || []).filter(x => x.week >= tx._week && x.ownerId !== oid);
                  arr.forEach(x => { loss += Math.max(0, x.pts - (weekPosMedians[tx._season + "_" + x.week + "_" + pos] || 0)); });
                }
              });
              if (measuredPids > 0) {
                const netPerWk = (gain - loss) / wksLeft;
                if (!tradeValueByOwner[oid]) tradeValueByOwner[oid] = { ownerId: oid, name: mgrName(oid), netSum: 0, wks: 0, cnt: 0 };
                tradeValueByOwner[oid].netSum += (gain - loss);
                tradeValueByOwner[oid].wks += wksLeft;
                tradeValueByOwner[oid].cnt++;
                const otherNames = owners.filter(o => o !== oid).map(mgrName).join(", ");
                tradeSides.push({
                  ownerId: oid, holder: mgrName(oid), val: netPerWk,
                  detail: tx._season + " W" + tx._week + " w/ " + (otherNames || "league") + " (" + wksLeft + " wks)"
                });
              }
            });
          } else if (tx.type === "waiver" || tx.type === "free_agent") {
            const adds = tx.adds || {};
            const dropsMap = tx.drops || {};
            const bid = Number((tx.settings && tx.settings.waiver_bid) || 0);
            const isPaid = tx.type === "waiver" && bid > 0;

            owners.forEach((oid, idx) => {
              const rid = rosterIds[idx];
              if (!waiverByOwner[oid]) waiverByOwner[oid] = { ownerId: oid, name: mgrName(oid), net: 0, seasons: new Set(), faabNet: 0, faabSpent: 0 };
              waiverByOwner[oid].seasons.add(tx._season);

              let moveGained = 0, moveLost = 0;
              const addedPids = Object.keys(adds).filter(pid => adds[pid] === rid);
              const droppedPids = Object.keys(dropsMap).filter(pid => dropsMap[pid] === rid);

              addedPids.forEach(pid => {
                const arr = (startedByOwner[tx._season + "_" + oid + "_" + pid] || []).filter(x => x.week >= tx._week);
                const pts = arr.reduce((sum, x) => sum + x.pts, 0);
                moveGained += pts;
                const info = getPlayerInfo(core.players, pid);
                if (pts > 0) {
                  pickups.push({ ownerId: oid, holder: info.name, val: pts, detail: mgrName(oid) + " · " + tx._season + " W" + tx._week + (isPaid ? " ($" + bid + ")" : "") });
                }
                if (isPaid) {
                  faabBids.push({ ownerId: oid, holder: info.name, val: bid, detail: mgrName(oid) + " · " + tx._season + " W" + tx._week });
                }
              });

              droppedPids.forEach(pid => {
                const arr = (startedByAny[tx._season + "_" + pid] || []).filter(x => x.week >= tx._week && x.ownerId !== oid);
                const pts = arr.reduce((sum, x) => sum + x.pts, 0);
                moveLost += pts;
                if (pts > 0) {
                  const info = getPlayerInfo(core.players, pid);
                  drops.push({ ownerId: oid, holder: info.name, val: -pts, detail: mgrName(oid) + " · " + tx._season + " W" + tx._week });
                }
              });

              const net = moveGained - moveLost;
              waiverByOwner[oid].net += net;
              if (isPaid) {
                waiverByOwner[oid].faabSpent += bid;
                waiverByOwner[oid].faabNet += net;
                const pName = addedPids.length ? getPlayerInfo(core.players, addedPids[0]).name : "Claim";
                faabAcq.push({ ownerId: oid, holder: pName, val: net, detail: mgrName(oid) + " · " + tx._season + " W" + tx._week + " ($" + bid + ")" });
              }
            });
          }
        });

        results["front-trades"] = rankRows(Object.values(tradeCount).map(x => ({ ownerId: x.ownerId, holder: x.name, val: x.cnt, seasons: x.seasons.size, detail: x.seasons.size + " seasons" })), false);
        results["front-moves"] = rankRows(Object.values(moveCount).map(x => ({ ownerId: x.ownerId, holder: x.name, val: x.cnt, seasons: x.seasons.size, detail: x.seasons.size + " seasons" })), false);
        results["front-partners"] = rankRows(Object.values(partnerPairs).map(x => ({ ownerId: x.ownerId, ownerId2: x.ownerId2, holder: x.holder, val: x.cnt, detail: "Completed trades" })), false);
        results["front-trade-value"] = rankRows(Object.values(tradeValueByOwner).filter(x => x.cnt >= 3 && x.wks > 0).map(x => ({
          ownerId: x.ownerId, holder: x.name, val: x.netSum / x.wks, detail: x.cnt + " valued trades · " + x.wks + " wks"
        })), false);
        results["front-trade-heist"] = rankRows(tradeSides, false);
        results["front-trade-loss"] = rankRows(tradeSides, true);

        results["front-waiver-value"] = rankRows(Object.values(waiverByOwner).map(x => ({
          ownerId: x.ownerId, holder: x.name, val: x.net, seasons: x.seasons.size, detail: x.seasons.size + " covered seasons"
        })), false);
        results["front-best-pickup"] = rankRows(pickups, false);
        results["front-worst-drop"] = rankRows(drops, true);
        results["front-faab-bid"] = rankRows(faabBids, false);
        results["front-faab-acquisition-best"] = rankRows(faabAcq, false);
        results["front-faab-acquisition-worst"] = rankRows(faabAcq, true);
        results["front-faab-roi"] = rankRows(Object.values(waiverByOwner).filter(x => x.faabSpent >= 25).map(x => ({
          ownerId: x.ownerId, holder: x.name, val: x.faabNet / x.faabSpent, detail: "$" + x.faabSpent + " spent"
        })), false);
      }
    }

    return results;
  }

  function formatRecordValue(rec, val, measure) {
    if (val == null || !isFinite(val)) return "—";
    if (measure === "perSeason" || measure === "perGame") {
      if (rec.fmt === "signedWins") return fmtSigned(val, 1, " wins");
      if (rec.fmt === "signed1") return fmtSigned(val, 1);
      return fmtNum(val, 1);
    }
    switch (rec.fmt) {
      case "pct": return fmtPct(val, 1);
      case "dec1": return fmtNum(val, 1);
      case "signed1": return fmtSigned(val, 1);
      case "signed2": return fmtSigned(val, 2);
      case "signedWins": return fmtSigned(val, 1, " wins");
      case "signedWk": return fmtSigned(val, 1, "/wk");
      case "dollar": return "$" + fmtNum(val, 0);
      default: return fmtNum(val, 0);
    }
  }

  function applyMeasure(rec, rows, measure) {
    if (!measure || measure === "total" || !rec.toggles) return rows;
    const mapped = rows.map(r => {
      const denom = measure === "perSeason" ? Math.max(1, r.seasons || 1) : Math.max(1, r.games || 1);
      return Object.assign({}, r, { val: r.val / denom });
    });
    return rankRows(mapped, rec.asc);
  }

  // =========================================================================
  // RECORD BOOK INTERACTIVE UI (Contents, 6 Chapters, Filters, Detail View)
  // =========================================================================
  const state = {
    view: "contents", // "contents" | "chapter" | "detail"
    chapterId: "I",
    recordId: null,
    search: "",
    measure: "total",
    showFull: false,
    showAbout: false,
    rawLoading: false,
    rawProgress: "",
    filters: {
      seasonMode: "all", // "all" | "single" | "custom"
      seasonYear: "2026",
      fromYear: "2023",
      toYear: "2026",
      manager: "all",
      stage: "all",
      position: "all"
    },
    chapterCache: new Map()
  };

  function rbHistorySnapshot() {
    return { view: state.view, chapterId: state.chapterId, recordId: state.recordId };
  }
  function rbPushHistory() {
    if (typeof window.dsPushRecordHistory === "function") window.dsPushRecordHistory(rbHistorySnapshot());
  }

  function filterKey(chId) {
    const f = state.filters;
    return [chId, f.seasonMode, f.seasonYear, f.fromYear, f.toYear, f.stage, f.position, NutArchive.txData ? 1 : 0, NutArchive.rawStats ? 1 : 0].join("|");
  }

  async function ensureChapterComputed(chId) {
    const core = await NutArchive.loadCore();
    if (chId === "IV" || chId === "VI") await NutArchive.ensurePlayers();
    if (chId === "VI" && !NutArchive.txData) {
      await NutArchive.loadTransactions();
    }
    const key = filterKey(chId);
    if (!state.chapterCache.has(key)) {
      const data = computeChapterData(core, NutArchive.txData, NutArchive.rawStats, chId, state.filters);
      state.chapterCache.set(key, data);
    }
    return { core, data: state.chapterCache.get(key) };
  }

  function topHeadline(rec, rows) {
    if (!rows || !rows.length) return { value: "—", holder: "No qualifying entries", ties: 0 };
    const topRank = rows[0].rank;
    const tied = rows.filter(r => r.rank === topRank);
    const valStr = formatRecordValue(rec, rows[0].val, state.measure);
    // Dedupe identical holder labels, and join pair labels ("A & B") with "and"
    const holders = [];
    tied.forEach(r => { if (r.holder && !holders.includes(r.holder)) holders.push(r.holder); });
    if (!holders.length) holders.push(tied[0].holder);
    const pairLabels = holders.some(h => String(h).includes(" & "));
    let holder = holders[0];
    if (holders.length === 2) holder = holders[0] + (pairLabels ? " and " : " & ") + holders[1];
    else if (holders.length > 2) holder = holders[0] + ", " + holders[1] + " +" + (holders.length - 2) + " more";
    return { value: valStr, holder, ties: tied.length > 1 ? tied.length : 0, detail: tied[0].detail || "" };
  }

  function managerRankInRows(rows, ownerId) {
    if (!ownerId || ownerId === "all" || !rows) return null;
    const found = rows.find(r => r.ownerId === ownerId || r.ownerId2 === ownerId);
    return found ? found.rank : null;
  }

  function renderFilterBar(core, chMeta) {
    const f = state.filters;
    const mgrOpts = Object.values(core.managers)
      .sort((a, b) => a.username.localeCompare(b.username))
      .map(m => '<option value="' + esc(m.ownerId) + '"' + (f.manager === m.ownerId ? ' selected' : '') + '>' + esc(m.username) + '</option>')
      .join("");
    const years = core.seasons.map(s => s.season).slice().reverse();
    const seasonSelVal = f.seasonMode === "all" ? "all" : (f.seasonMode === "custom" ? "custom" : String(f.seasonYear));

    const hasActive = f.seasonMode !== "all" || f.manager !== "all" || f.stage !== "all" || f.position !== "all";

    let html = '<div class="ds-rb-filters">';
    html += '<label class="ds-rb-f"><span>Seasons</span><select id="rbFilterSeason">' +
      '<option value="all"' + (seasonSelVal === "all" ? ' selected' : '') + '>All history (2023–2026)</option>' +
      years.map(y => '<option value="' + y + '"' + (seasonSelVal === String(y) ? ' selected' : '') + '>' + y + '</option>').join("") +
      '<option value="custom"' + (seasonSelVal === "custom" ? ' selected' : '') + '>Custom era…</option>' +
      '</select></label>';

    if (f.seasonMode === "custom") {
      html += '<label class="ds-rb-f"><span>From</span><select id="rbFilterFrom">' +
        years.slice().reverse().map(y => '<option value="' + y + '"' + (String(f.fromYear) === String(y) ? ' selected' : '') + '>' + y + '</option>').join("") +
        '</select></label>';
      html += '<label class="ds-rb-f"><span>Through</span><select id="rbFilterTo">' +
        years.slice().reverse().map(y => '<option value="' + y + '"' + (String(f.toYear) === String(y) ? ' selected' : '') + '>' + y + '</option>').join("") +
        '</select></label>';
      html += '<button type="button" class="ds-btn emerald ds-rb-apply" id="rbApplyEra">Apply</button>';
    }

    html += '<label class="ds-rb-f"><span>Manager</span><select id="rbFilterManager">' +
      '<option value="all">Everyone</option>' + mgrOpts + '</select></label>';

    if (chMeta.filters.includes("stage")) {
      html += '<label class="ds-rb-f"><span>Stage</span><select id="rbFilterStage">' +
        [['all','All stages'],['regular','Regular season'],['playoffs','Playoffs'],['championship','Championship'],['consolation','Consolation']]
          .map(([v, l]) => '<option value="' + v + '"' + (f.stage === v ? ' selected' : '') + '>' + l + '</option>').join("") +
        '</select></label>';
    }

    if (chMeta.filters.includes("position")) {
      const posOpts = [['all','All positions'],['QB','QB'],['RB','RB'],['WR','WR'],['TE','TE'],['IDP','All IDP'],['DL','DL'],['LB','LB'],['DB','DB']];
      html += '<label class="ds-rb-f"><span>Position</span><select id="rbFilterPos">' +
        posOpts.map(([v, l]) => '<option value="' + v + '"' + (f.position === v ? ' selected' : '') + '>' + l + '</option>').join("") +
        '</select></label>';
    }

    if (hasActive) {
      html += '<button type="button" class="ds-btn ghost ds-rb-clear" id="rbClearFilters">Clear</button>';
    }
    html += '</div>';
    return html;
  }

  async function renderRecordBook() {
    const mount = document.getElementById("dsRecordsOverview");
    if (!mount) return;

    // Show clean loading state on first visit
    if (!NutArchive.core) {
      mount.innerHTML =
        '<article class="ds-card" style="text-align:center;padding:36px 20px">' +
          '<div class="ds-eyebrow">Loading 2023–2026 Sleeper Archive</div>' +
          '<h3 class="ds-serif" style="margin:6px 0 8px;color:#fff">Building the 159-Record Book…</h3>' +
          '<p style="color:var(--ds-slate);margin:0">Fetching 4 seasons of matchups, rosters, brackets, and drafts from Sleeper.</p>' +
        '</article>';
    }

    let core;
    try {
      core = await NutArchive.loadCore();
    } catch (err) {
      mount.innerHTML = '<article class="ds-card"><p style="color:#f87171">Could not load Sleeper archive: ' + esc(err.message) + '</p></article>';
      return;
    }

    if (state.view === "contents") {
      renderContents(mount, core);
    } else if (state.view === "chapter") {
      await renderChapter(mount, core);
    } else if (state.view === "detail") {
      await renderDetail(mount, core);
    }
  }

  function renderContents(mount, core) {
    const q = (state.search || "").trim().toLowerCase();
    const matches = q
      ? RECORD_CATALOG.filter(r => r.name.toLowerCase().includes(q) || r.subgroup.toLowerCase().includes(q) || r.measures.toLowerCase().includes(q))
      : [];

    const chCards = CHAPTERS.map(ch => {
      const cnt = RECORD_CATALOG.filter(r => r.chapter === ch.id).length;
      const groups = [];
      RECORD_CATALOG.filter(r => r.chapter === ch.id).forEach(r => {
        if (!groups.includes(r.subgroup)) groups.push(r.subgroup);
      });
      return '<button type="button" class="ds-rb-ch-card" data-rb-ch="' + ch.id + '">' +
        '<div class="ds-rb-ch-top"><span class="ds-eyebrow" style="margin:0">' + ch.roman + '</span><span class="ds-badge gold">' + cnt + ' records</span></div>' +
        '<h3 class="ds-serif">' + esc(ch.title) + '</h3>' +
        '<p>' + esc(ch.desc) + '</p>' +
        '<div class="ds-rb-ch-tags">' + groups.slice(0, 5).map(g => '<span>' + esc(g) + '</span>').join("") + (groups.length > 5 ? '<span>+' + (groups.length - 5) + ' more</span>' : '') + '</div>' +
      '</button>';
    }).join("");

    let searchHtml = "";
    if (q) {
      searchHtml = '<div class="ds-card" style="margin-bottom:16px">' +
        '<div class="ds-chead"><h3>Matching Records</h3><span class="ds-badge emerald">' + matches.length + ' found</span></div>' +
        (matches.length
          ? '<div class="ds-rb-search-list">' + matches.slice(0, 30).map(r =>
              '<button type="button" class="ds-rb-search-item" data-rb-rec="' + r.id + '">' +
                '<div><b>' + esc(r.name) + '</b><small>Ch. ' + r.chapter + ' · ' + esc(r.subgroup) + '</small></div>' +
                '<span class="ds-badge">#' + r.num + '</span>' +
              '</button>'
            ).join("") + '</div>'
          : '<p style="color:var(--ds-slate);margin:0">No records matched "' + esc(state.search) + '".</p>') +
      '</div>';
    }

    mount.innerHTML =
      '<article class="ds-card ds-rb-cover">' +
        '<div class="ds-rb-cover-grid">' +
          '<div class="ds-rb-cover-art"><img src="throne-trophy.webp" alt="The NUT Record Book Iron Throne"></div>' +
          '<div class="ds-rb-cover-copy">' +
            '<div class="ds-eyebrow">THE NUT FANTASY FOOTBALL LEAGUE · 2023 TO 2026</div>' +
            '<h3 class="ds-serif" style="font-size:28px;margin:4px 0 8px;color:#fff">The NUT Record Book</h3>' +
            '<p style="color:var(--ds-slate);margin:0 0 14px"><b>6 chapters · 159 records</b> — every career, season, matchup, player, lineup, raw NFL stat, streak, and front-office record computed live from Sleeper.</p>' +
            '<div class="ds-rb-cover-actions">' +
              '<input type="search" id="rbSearchInput" class="ds-rb-search" placeholder="Find a record (e.g. blowout, FAAB, rushing yards)…" value="' + esc(state.search) + '">' +
              '<button type="button" class="ds-btn emerald" id="rbBeginBtn">Begin at Page 1 →</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</article>' +
      searchHtml +
      '<div class="ds-rb-ch-grid">' + chCards + '</div>';

    const sInput = document.getElementById("rbSearchInput");
    if (sInput) {
      sInput.addEventListener("input", e => {
        state.search = e.target.value;
        renderContents(mount, core);
        const again = document.getElementById("rbSearchInput");
        if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
      });
    }
    document.getElementById("rbBeginBtn")?.addEventListener("click", () => {
      state.view = "detail"; state.chapterId = "I"; state.recordId = RECORD_CATALOG[0].id; state.measure = "total"; state.showFull = false;
      rbPushHistory();
      renderRecordBook();
    });
    mount.querySelectorAll("[data-rb-ch]").forEach(btn => {
      btn.addEventListener("click", () => {
        state.view = "chapter"; state.chapterId = btn.dataset.rbCh;
        rbPushHistory();
        renderRecordBook();
      });
    });
    mount.querySelectorAll("[data-rb-rec]").forEach(btn => {
      btn.addEventListener("click", () => {
        const rec = RECORD_BY_ID[btn.dataset.rbRec];
        if (!rec) return;
        state.view = "detail"; state.chapterId = rec.chapter; state.recordId = rec.id; state.measure = "total"; state.showFull = false;
        rbPushHistory();
        renderRecordBook();
      });
    });
  }

  async function renderChapter(mount, core) {
    const chMeta = CHAPTERS.find(c => c.id === state.chapterId) || CHAPTERS[0];
    if (state.chapterId === "VI" && !NutArchive.txData) {
      mount.innerHTML = '<article class="ds-card" style="text-align:center;padding:28px"><div class="ds-eyebrow">Chapter VI · Front Office</div><h3 class="ds-serif" style="color:#fff">Loading 2023–2026 Transactions &amp; Trades…</h3></article>';
    }
    const { data } = await ensureChapterComputed(state.chapterId);
    const chRecs = RECORD_CATALOG.filter(r => r.chapter === state.chapterId);

    // Group by subgroup preserving exact order
    const groups = [];
    const byGrp = {};
    chRecs.forEach(r => {
      if (!byGrp[r.subgroup]) { byGrp[r.subgroup] = []; groups.push(r.subgroup); }
      byGrp[r.subgroup].push(r);
    });

    const chTabs = CHAPTERS.map(c =>
      '<button type="button" class="ds-rb-chtab' + (c.id === state.chapterId ? ' active' : '') + '" data-rb-ch="' + c.id + '">' + c.id + '. ' + esc(c.title) + '</button>'
    ).join("");

    let bodyHtml = "";
    groups.forEach(sg => {
      const recs = byGrp[sg];
      const needsRaw = recs[0] && recs[0].needsRaw;

      if (needsRaw && !NutArchive.rawStats) {
        bodyHtml +=
          '<div class="ds-rb-sg">' +
            '<div class="ds-rb-sg-head"><h4>' + esc(sg) + '</h4><span class="ds-badge">' + recs.length + ' records</span></div>' +
            '<div class="ds-rb-raw-banner">' +
              '<div><b>NFL Raw Stats (' + recs.length + ' records)</b><p>' +
                (state.rawLoading ? ('Loading Sleeper NFL weekly stats… ' + esc(state.rawProgress)) : 'Computed live from Sleeper NFL player-week stat lines (2023–2026). Click to load all 60 raw stat records.') +
              '</p></div>' +
              '<button type="button" class="ds-btn emerald rb-load-raw-btn"' + (state.rawLoading ? ' disabled' : '') + '>' +
                (state.rawLoading ? 'Loading…' : 'Load NFL Raw Stats') +
              '</button>' +
            '</div>' +
          '</div>';
        return;
      }

      const cards = recs.map(r => {
        const rows = data[r.id] || [];
        const hl = topHeadline(r, rows);
        const mRank = managerRankInRows(rows, state.filters.manager);
        return '<button type="button" class="ds-rb-card" data-rb-rec="' + r.id + '">' +
          '<div class="ds-rb-card-top">' +
            '<span class="ds-rb-card-name">' + esc(r.name) + '</span>' +
            (mRank ? '<span class="ds-badge emerald">#' + mRank + '</span>' : (hl.ties ? '<span class="ds-badge gold">Shared · ' + hl.ties + '</span>' : '')) +
          '</div>' +
          '<div class="ds-rb-card-val">' + esc(hl.value) + '</div>' +
          '<div class="ds-rb-card-holder">' + esc(hl.holder) + '</div>' +
        '</button>';
      }).join("");

      bodyHtml +=
        '<div class="ds-rb-sg">' +
          '<div class="ds-rb-sg-head"><h4>' + esc(sg) + '</h4><span class="ds-badge">' + recs.length + ' records</span></div>' +
          '<div class="ds-rb-grid">' + cards + '</div>' +
        '</div>';
    });

    mount.innerHTML =
      '<div class="ds-rb-navstrip">' +
        '<button type="button" class="ds-btn ghost" id="rbBackContents">← Contents</button>' +
        '<div class="ds-rb-chtabs">' + chTabs + '</div>' +
      '</div>' +
      '<article class="ds-card" style="margin-bottom:16px">' +
        '<div class="ds-chead">' +
          '<div><div class="ds-eyebrow" style="margin:0">' + chMeta.roman + '</div><h3 class="ds-serif" style="font-size:22px;margin:2px 0 0;color:#fff">' + esc(chMeta.title) + '</h3></div>' +
          '<span class="ds-badge gold">' + chRecs.length + ' records</span>' +
        '</div>' +
        renderFilterBar(core, chMeta) +
      '</article>' +
      bodyHtml;

    wireFilterBar(mount);
    document.getElementById("rbBackContents")?.addEventListener("click", () => { state.view = "contents"; rbPushHistory(); renderRecordBook(); });
    mount.querySelectorAll("[data-rb-ch]").forEach(btn => {
      btn.addEventListener("click", () => { if (state.chapterId !== btn.dataset.rbCh || state.view !== "chapter") { state.view = "chapter"; state.chapterId = btn.dataset.rbCh; rbPushHistory(); } renderRecordBook(); });
    });
    mount.querySelectorAll("[data-rb-rec]").forEach(btn => {
      btn.addEventListener("click", () => {
        state.view = "detail"; state.recordId = btn.dataset.rbRec; state.measure = "total"; state.showFull = false; state.showAbout = false;
        rbPushHistory();
        renderRecordBook();
      });
    });
    mount.querySelectorAll(".rb-load-raw-btn").forEach(btn => {
      btn.addEventListener("click", async () => {
        state.rawLoading = true;
        renderRecordBook();
        await NutArchive.loadRawStats((done, tot) => {
          state.rawProgress = done + " / " + tot + " weeks";
        });
        state.rawLoading = false;
        state.chapterCache.clear();
        renderRecordBook();
      });
    });
  }

  async function renderDetail(mount, core) {
    const rec = RECORD_BY_ID[state.recordId] || RECORD_CATALOG[0];
    state.chapterId = rec.chapter;
    const chMeta = CHAPTERS.find(c => c.id === rec.chapter) || CHAPTERS[0];

    if (rec.needsRaw && !NutArchive.rawStats) {
      mount.innerHTML = '<article class="ds-card" style="text-align:center;padding:30px"><div class="ds-eyebrow">Sleeper NFL Stats</div><h3 class="ds-serif" style="color:#fff">Loading NFL Player-Week Raw Stats…</h3></article>';
      await NutArchive.loadRawStats();
      state.chapterCache.clear();
    } else if (rec.needsTx && !NutArchive.txData) {
      mount.innerHTML = '<article class="ds-card" style="text-align:center;padding:30px"><div class="ds-eyebrow">Front Office Archive</div><h3 class="ds-serif" style="color:#fff">Loading 2023–2026 Transactions…</h3></article>';
    }

    const { data } = await ensureChapterComputed(rec.chapter);
    const rawRows = data[rec.id] || [];
    const rows = applyMeasure(rec, rawRows, state.measure);
    const hl = topHeadline(rec, rows);

    const limit = state.showFull ? rows.length : 10;
    const visible = rows.slice(0, limit);

    const toggleHtml = rec.toggles
      ? '<div class="ds-rb-measures"><span>Leaderboard measure:</span>' +
          rec.toggles.map(m => {
            const lbl = m === "total" ? "Total" : (m === "perSeason" ? "Per season" : "Per game");
            return '<button type="button" class="ds-rb-mbtn' + (state.measure === m ? ' active' : '') + '" data-rb-m="' + m + '">' + lbl + '</button>';
          }).join("") +
        '</div>'
      : '';

    const lbRows = visible.map((r, i) => {
      const isSelectedMgr = state.filters.manager !== "all" && (r.ownerId === state.filters.manager || r.ownerId2 === state.filters.manager);
      return '<div class="ds-rb-row' + (isSelectedMgr ? ' highlight' : '') + '" data-rb-exp="' + i + '">' +
        '<div class="ds-rb-row-main">' +
          '<span class="ds-rb-rank">' + String(r.rank).padStart(2, "0") + '</span>' +
          '<div class="ds-rb-holder"><b>' + esc(r.holder) + '</b><small>' + esc(r.detail || "") + '</small></div>' +
          '<span class="ds-rb-val">' + esc(formatRecordValue(rec, r.val, state.measure)) + '</span>' +
        '</div>' +
        (r.expand ? '<div class="ds-rb-row-exp" style="display:none">' + esc(r.expand) + '</div>' : '') +
      '</div>';
    }).join("");

    const idx = RECORD_CATALOG.findIndex(x => x.id === rec.id);
    const prevRec = idx > 0 ? RECORD_CATALOG[idx - 1] : null;
    const nextRec = idx < RECORD_CATALOG.length - 1 ? RECORD_CATALOG[idx + 1] : null;

    mount.innerHTML =
      '<div class="ds-rb-crumbbar">' +
        '<button type="button" class="ds-btn ghost" id="rbToContents">Contents</button>' +
        '<span>›</span>' +
        '<button type="button" class="ds-btn ghost" id="rbToChapter">' + chMeta.roman + ': ' + esc(chMeta.title) + '</button>' +
        '<span>›</span>' +
        '<span class="ds-badge">' + esc(rec.subgroup) + '</span>' +
      '</div>' +
      '<article class="ds-card ds-rb-detail-hero">' +
        '<div class="ds-rb-detail-top">' +
          '<div>' +
            '<div class="ds-eyebrow" style="margin:0">' + chMeta.roman + ' · ' + esc(rec.subgroup) + ' · Record #' + rec.num + ' of ' + RECORD_CATALOG.length + '</div>' +
            '<h3 class="ds-serif" style="font-size:26px;margin:4px 0 0;color:#fff">' + esc(rec.name) + '</h3>' +
          '</div>' +
          '<button type="button" class="ds-btn ghost" id="rbAboutBtn">ⓘ About this record</button>' +
        '</div>' +
        '<div class="ds-rb-about" id="rbAboutBox" style="display:' + (state.showAbout ? 'block' : 'none') + '">' + esc(rec.measures) + '</div>' +
        '<div class="ds-rb-headline">' +
          '<div class="ds-rb-hl-val">' + esc(hl.value) + '</div>' +
          '<div>' +
            '<div class="ds-rb-hl-holder">' + esc(hl.holder) + (hl.ties ? ' <span class="ds-badge gold">Shared by ' + hl.ties + '</span>' : '') + '</div>' +
            '<div class="ds-rb-hl-sub">' + esc(hl.detail) + '</div>' +
          '</div>' +
        '</div>' +
        renderFilterBar(core, chMeta) +
        toggleHtml +
      '</article>' +
      '<article class="ds-card" style="margin-top:14px">' +
        '<div class="ds-chead"><h3>Leaderboard</h3><span class="ds-badge">' + rows.length + ' entries</span></div>' +
        '<div class="ds-rb-lb">' + (lbRows || '<p style="color:var(--ds-slate);margin:0">No qualifying entries for this filter.</p>') + '</div>' +
        (rows.length > 10 ? '<div style="margin-top:12px;text-align:center"><button type="button" class="ds-btn ghost" id="rbToggleFull">' + (state.showFull ? 'Show Top 10' : ('Show full leaderboard (' + rows.length + ')')) + '</button></div>' : '') +
      '</article>' +
      '<div class="ds-rb-pager">' +
        (prevRec ? '<button type="button" class="ds-btn ghost" id="rbPrevPage">← ' + esc(prevRec.name) + '</button>' : '<span></span>') +
        '<span class="ds-badge">Page ' + rec.num + ' of ' + RECORD_CATALOG.length + '</span>' +
        (nextRec ? '<button type="button" class="ds-btn emerald" id="rbNextPage">' + esc(nextRec.name) + ' →</button>' : '<span></span>') +
      '</div>';

    wireFilterBar(mount);
    document.getElementById("rbToContents")?.addEventListener("click", () => { state.view = "contents"; rbPushHistory(); renderRecordBook(); });
    document.getElementById("rbToChapter")?.addEventListener("click", () => { state.view = "chapter"; rbPushHistory(); renderRecordBook(); });
    document.getElementById("rbAboutBtn")?.addEventListener("click", () => { state.showAbout = !state.showAbout; const b = document.getElementById("rbAboutBox"); if (b) b.style.display = state.showAbout ? "block" : "none"; });
    document.getElementById("rbToggleFull")?.addEventListener("click", () => { state.showFull = !state.showFull; renderRecordBook(); });
    document.getElementById("rbPrevPage")?.addEventListener("click", () => { state.recordId = prevRec.id; state.chapterId = prevRec.chapter; state.measure = "total"; state.showFull = false; rbPushHistory(); renderRecordBook(); });
    document.getElementById("rbNextPage")?.addEventListener("click", () => { state.recordId = nextRec.id; state.chapterId = nextRec.chapter; state.measure = "total"; state.showFull = false; rbPushHistory(); renderRecordBook(); });
    mount.querySelectorAll("[data-rb-m]").forEach(btn => {
      btn.addEventListener("click", () => { state.measure = btn.dataset.rbM; renderRecordBook(); });
    });
    mount.querySelectorAll(".ds-rb-row").forEach(row => {
      row.addEventListener("click", () => {
        const exp = row.querySelector(".ds-rb-row-exp");
        if (exp) exp.style.display = exp.style.display === "none" ? "block" : "none";
      });
    });
  }

  function wireFilterBar(mount) {
    const f = state.filters;
    mount.querySelector("#rbFilterSeason")?.addEventListener("change", e => {
      const v = e.target.value;
      if (v === "all") f.seasonMode = "all";
      else if (v === "custom") f.seasonMode = "custom";
      else { f.seasonMode = "single"; f.seasonYear = v; }
      renderRecordBook();
    });
    mount.querySelector("#rbApplyEra")?.addEventListener("click", () => {
      f.fromYear = mount.querySelector("#rbFilterFrom")?.value || "2023";
      f.toYear = mount.querySelector("#rbFilterTo")?.value || "2026";
      if (Number(f.fromYear) > Number(f.toYear)) { const t = f.fromYear; f.fromYear = f.toYear; f.toYear = t; }
      renderRecordBook();
    });
    mount.querySelector("#rbFilterManager")?.addEventListener("change", e => {
      f.manager = e.target.value;
      renderRecordBook();
    });
    mount.querySelector("#rbFilterStage")?.addEventListener("change", e => {
      f.stage = e.target.value;
      renderRecordBook();
    });
    mount.querySelector("#rbFilterPos")?.addEventListener("change", e => {
      f.position = e.target.value;
      renderRecordBook();
    });
    mount.querySelector("#rbClearFilters")?.addEventListener("click", () => {
      f.seasonMode = "all"; f.manager = "all"; f.stage = "all"; f.position = "all";
      renderRecordBook();
    });
  }

  window.NutRecords = {
    NutArchive,
    CHAPTERS,
    RECORD_CATALOG,
    RECORD_BY_ID,
    computeChapterData,
    computeOptimalLineup,
    getPlayerInfo,
    formatRecordValue,
    renderRecordBook,
    openChapter(chId) {
      state.view = "chapter"; state.chapterId = chId;
      rbPushHistory();
      renderRecordBook();
    },
    openRecord(recId) {
      const r = RECORD_BY_ID[recId];
      if (!r) return;
      state.view = "detail"; state.chapterId = r.chapter; state.recordId = r.id; state.measure = "total"; state.showFull = false;
      rbPushHistory();
      renderRecordBook();
    },
    getHistory() {
      return rbHistorySnapshot();
    },
    applyHistory(rb) {
      rb = rb || { view: "contents" };
      if (rb.view === "detail" && rb.recordId && RECORD_BY_ID[rb.recordId]) {
        const r = RECORD_BY_ID[rb.recordId];
        state.view = "detail"; state.recordId = r.id; state.chapterId = r.chapter;
      } else if (rb.view === "chapter") {
        state.view = "chapter"; state.chapterId = rb.chapterId || "I";
      } else {
        state.view = "contents";
      }
      renderRecordBook();
    }
  };
})();
