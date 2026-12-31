/* Roster Age calculations shared by the league board and franchise tiles. */
(function () {
  "use strict";
  const OFFENSE = ["QB", "RB", "WR", "TE", "FB", "HB"];
  const IDP = ["DL", "DE", "DT", "NT", "EDGE", "LB", "ILB", "OLB", "MLB", "DB", "CB", "S", "SS", "FS"];
  const DAY = 86400000;

  function ageOf(p, today) {
    if (!p) return null;
    const m = typeof p.birth_date === "string" && /^(\d{4})-(\d{2})-(\d{2})$/.exec(p.birth_date);
    if (m) {
      const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
      const b = new Date(Date.UTC(y, mo - 1, d));
      if (b.getUTCFullYear() === y && b.getUTCMonth() === mo - 1 && b.getUTCDate() === d) {
        const age = (today - b.getTime()) / (365.25 * DAY);
        if (age > 0 && age < 120) return age;
      }
    }
    const raw = p.age;
    if ((typeof raw === "number" || (typeof raw === "string" && raw.trim() !== "")) && Number.isFinite(Number(raw)) && Number(raw) > 0) return Number(raw);
    return null;
  }

  function groupOf(p) {
    const list = [p.position].concat(Array.isArray(p.fantasy_positions) ? p.fantasy_positions : []);
    for (const pos of list) {
      if (OFFENSE.includes(pos)) return "offense";
      if (IDP.includes(pos)) return "idp";
    }
    return "other";
  }

  function summary(list) {
    const known = list.filter(p => p.age != null).sort((a, b) => a.age - b.age || a.name.localeCompare(b.name));
    const sum = known.reduce((n, p) => n + p.age, 0);
    return {
      avg: known.length ? sum / known.length : null,
      sum, count: known.length, total: list.length, missing: list.length - known.length,
      youngest: known[0] || null, oldest: known[known.length - 1] || null
    };
  }

  function compute(M, players, lineups, now) {
    now = now || new Date();
    const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    const db = players || {};
    const ready = Object.keys(db).length > 0;
    const info = id => {
      const p = db[id] || {};
      return {
        id, name: p.full_name || [p.first_name, p.last_name].filter(Boolean).join(" ") || id,
        position: p.position || "", group: groupOf(p), age: ageOf(p, today)
      };
    };
    const unique = ids => Array.from(new Set(ids.filter(p => p != null && String(p) !== "0" && String(p) !== "").map(String))).map(info);
    const teams = {};
    M.ids.forEach(rid => {
      const t = M.teams[rid], r = t.roster || {};
      const full = unique([].concat(r.players || [], r.taxi || [], r.reserve || []));
      const l = (lineups && lineups[rid]) || null;
      const starters = unique(l ? (l.starters || []) : []);
      teams[rid] = {
        rid, name: t.name, manager: t.manager, avatar: t.avatar,
        full: summary(full), starters: summary(starters),
        offense: summary(full.filter(p => p.group === "offense")),
        idp: summary(full.filter(p => p.group === "idp")),
        week: l ? l.week : null, fallback: !!(l && l.fallback),
        ranks: {}, ties: {}
      };
    });
    const rows = M.ids.map(id => teams[id]);
    const league = {};
    ["full", "starters", "offense", "idp"].forEach(key => {
      const count = rows.reduce((n, t) => n + t[key].count, 0);
      const sum = rows.reduce((n, t) => n + t[key].sum, 0);
      const ranked = rows.filter(t => t[key].avg != null).sort((a, b) => a[key].avg - b[key].avg);
      rows.forEach(t => {
        const v = t[key].avg;
        t.ranks[key] = v == null ? null : 1 + ranked.filter(o => o[key].avg < v).length;
        t.ties[key] = v != null && ranked.filter(o => o[key].avg === v).length > 1;
      });
      league[key] = {
        avg: count ? sum / count : null, count,
        total: rows.reduce((n, t) => n + t[key].total, 0),
        missing: rows.reduce((n, t) => n + t[key].missing, 0),
        rankedTeams: ranked.length,
        min: ranked.length ? ranked[0][key].avg : null,
        max: ranked.length ? ranked[ranked.length - 1][key].avg : null
      };
    });
    return { ready, teams, rows, league, date: now };
  }
  window.NutRosterAge = { compute, ageOf };
})();
