// Builds recap.json for the latest finished Islanders game.
// Runs on a schedule in GitHub Actions (see .github/workflows/update.yml). Node 20+, no dependencies.
import { writeFile, readFile } from "node:fs/promises";

const TEAM = "NYI";
const TEAM_ID = 2;
const NHL = "https://api-web.nhle.com";
const BC_ACCOUNT = "6415718365001";

async function getJson(url, init = {}) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const r = await fetch(url, { ...init, headers: { "User-Agent": "islanders-recap (github actions)", ...(init.headers || {}) } });
    if (r.ok) return r.json();
    if (r.status !== 429 && r.status < 500) throw new Error(`HTTP ${r.status} from ${url}`);
    await new Promise((z) => setTimeout(z, attempt * 5000));
  }
  throw new Error(`Gave up on ${url}`);
}

// ---------- BEGIN buildRecap (kept self-contained so it can be tested anywhere) ----------
async function buildRecap(get) {
  const FINAL = ["OFF", "FINAL"];
  const sched = await get(`${NHL}/v1/club-schedule-season/${TEAM}/now`);
  const done = (sched.games || [])
    .filter((g) => FINAL.includes(g.gameState))
    .sort((a, b) => a.startTimeUTC.localeCompare(b.startTimeUTC));
  const g = done[done.length - 1];
  const upcoming = (sched.games || []).filter((x) => !FINAL.includes(x.gameState))
    .sort((a, b) => a.startTimeUTC.localeCompare(b.startTimeUTC))[0];
  const next = upcoming ? (() => {
    const home = upcoming.homeTeam.abbrev === TEAM;
    const o = home ? upcoming.awayTeam : upcoming.homeTeam;
    return {
      id: upcoming.id, date: upcoming.startTimeUTC, home, venue: upcoming.venue?.default || "",
      live: ["LIVE", "CRIT"].includes(upcoming.gameState),
      tbd: upcoming.gameScheduleState && upcoming.gameScheduleState !== "OK" ? upcoming.gameScheduleState : "",
      opp: { abbrev: o.abbrev, place: o.placeName?.default || "", name: o.commonName?.default || "" },
      link: `https://www.nhl.com/gamecenter/${upcoming.id}`,
    };
  })() : null;
  if (!g) return { game: null, next };

  const base = `${NHL}/v1/gamecenter/${g.id}`;
  const [land, box, pbp, rail] = await Promise.all([
    get(`${base}/landing`),
    get(`${base}/boxscore`),
    get(`${base}/play-by-play`),
    get(`${base}/right-rail`).catch(() => null),
  ]);

  const full = (p) => [p?.firstName?.default, p?.lastName?.default].filter(Boolean).join(" ") || p?.name?.default || "";
  const people = {};
  for (const r of pbp.rosterSpots || []) people[r.playerId] = { name: full(r), teamId: r.teamId };
  const teamById = { [land.awayTeam.id]: land.awayTeam.abbrev, [land.homeTeam.id]: land.homeTeam.abbrev };
  const teamName = { [land.awayTeam.id]: land.awayTeam.commonName?.default || land.awayTeam.abbrev, [land.homeTeam.id]: land.homeTeam.commonName?.default || land.homeTeam.abbrev };
  const ord = (n) => n + ({ 1: "st", 2: "nd", 3: "rd" }[n] || "th");
  const per = (pd) => !pd ? "" : pd.periodType === "SO" ? "SO" : pd.periodType === "OT" ? (pd.number > 4 ? pd.number - 3 + "OT" : "OT") : ord(pd.number);
  const words = (k) => String(k || "").replace(/-/g, " ");

  const team = (t) => ({
    id: t.id, abbrev: t.abbrev, name: t.commonName?.default || t.name?.default || t.abbrev,
    place: t.placeName?.default || "", logo: t.logo || "", score: t.score, sog: t.sog, us: t.abbrev === TEAM,
  });
  const away = team(land.awayTeam), home = team(land.homeTeam);
  const us = away.us ? away : home, them = away.us ? home : away;
  const lastType = g.gameOutcome?.lastPeriodType || land.periodDescriptor?.periodType || "REG";
  const result = us.score > them.score ? "W" : lastType === "REG" ? "L" : "OTL";

  // Goals
  const goals = [];
  for (const p of land.summary?.scoring || []) {
    for (const x of p.goals || []) {
      goals.push({
        period: per(p.periodDescriptor), time: x.timeInPeriod,
        team: x.teamAbbrev?.default ?? x.teamAbbrev,
        scorer: full(x), scorerTotal: x.goalsToDate,
        assists: (x.assists || []).map((a) => ({ name: full(a), total: a.assistsToDate })),
        strength: x.strength && x.strength !== "ev" ? x.strength.toUpperCase() : "",
        emptyNet: x.goalModifier === "empty-net",
        score: `${x.awayScore}–${x.homeScore}`,
        shootout: p.periodDescriptor?.periodType === "SO",
      });
    }
  }

  // Goaltenders
  const goalies = [];
  for (const side of ["awayTeam", "homeTeam"]) {
    const abbrev = land[side].abbrev;
    for (const k of box.playerByGameStats?.[side]?.goalies || []) {
      if (!k.toi || k.toi === "00:00") continue;
      goalies.push({
        team: abbrev, us: abbrev === TEAM, name: people[k.playerId]?.name || k.name?.default,
        shots: k.shotsAgainst, saves: k.saves, ga: k.goalsAgainst,
        svp: typeof k.savePctg === "number" ? k.savePctg.toFixed(3).replace(/^0/, "") : "",
        toi: k.toi, decision: k.decision === "O" ? "OTL" : k.decision || "",
      });
    }
  }
  goalies.sort((a, b) => b.us - a.us);

  // Noteworthy
  const notes = [];
  const who = (id, teamId) => id ? `${people[id]?.name || "Unknown"} (${teamById[people[id]?.teamId ?? teamId] || ""})` : `${teamById[teamId] || "Team"} bench`;
  const fights = {};
  for (const pl of pbp.plays || []) {
    if (pl.typeDescKey !== "penalty") continue;
    const d = pl.details || {};
    const at = `${per(pl.periodDescriptor)} ${pl.timeInPeriod}`;
    const by = who(d.committedByPlayerId, d.eventOwnerTeamId);
    if (d.descKey === "fighting") (fights[at] ||= []).push(by);
    else if (d.typeCode === "MAJ") notes.push({ kind: "Major", text: `${by}: ${words(d.descKey)} (5 min)`, at });
    else if (d.typeCode === "MAT") notes.push({ kind: "Match penalty", text: `${by}: ${words(d.descKey)}`, at });
    else if (d.typeCode === "GAM") notes.push({ kind: "Game misconduct", text: d.committedByPlayerId ? `${by}: ${words(d.descKey)}` : `${teamById[d.eventOwnerTeamId] || ""} ${words(d.descKey).replace(/^game misconduct\s*/, "")}`.trim(), at });
    else if (d.typeCode === "PS") notes.push({ kind: "Penalty shot", text: `Awarded after ${words(d.descKey)} by ${by}`, at });
  }
  for (const [at, list] of Object.entries(fights)) notes.push({ kind: "Fight", text: list.join(" vs "), at });
  const tally = {};
  for (const x of goals) tally[x.scorer + "|" + x.team] = (tally[x.scorer + "|" + x.team] || 0) + 1;
  for (const [k, n] of Object.entries(tally)) if (n >= 3) notes.push({ kind: n === 3 ? "Hat trick" : `${n}-goal game`, text: k.replace("|", " (") + ")", at: "" });
  for (const t of [away, home]) {
    const opp = t === away ? home : away;
    if (opp.score === 0) {
      const gs = goalies.filter((x) => x.team === t.abbrev);
      notes.push({ kind: "Shutout", text: gs.length === 1 ? `${gs[0].name} (${t.abbrev}), ${gs[0].saves} saves` : `Combined shutout for ${t.abbrev}`, at: "" });
    }
  }
  if (lastType === "SO") notes.push({ kind: "Shootout", text: `${(away.score > home.score ? away : home).name} won the shootout`, at: "" });
  const pulled = goalies.filter((x) => x.toi && goalies.filter((y) => y.team === x.team).length > 1);
  if (pulled.length) notes.push({ kind: "Goalie change", text: [...new Set(pulled.map((x) => x.team))].map((t) => `${t} used two goalies`).join("; "), at: "" });

  // Video: prefer an Islanders broadcast (condensed, then recap); otherwise the condensed game.
  const gv = rail?.gameVideo || land.summary?.gameVideo || {};
  const cands = [
    { type: "condensed", label: "Condensed game", id: gv.condensedGame },
    { type: "recap", label: "5-minute recap", id: gv.threeMinRecap },
  ].filter((c) => c.id);
  let pk = null;
  try { pk = (await get(`https://players.brightcove.net/${BC_ACCOUNT}/default_default/config.json`))?.video_cloud?.policy_key; } catch (e) {}
  for (const c of cands) {
    if (!pk) break;
    try {
      const v = await get(`https://edge.api.brightcove.com/playback/v1/accounts/${BC_ACCOUNT}/videos/${c.id}`, { headers: { Accept: `application/json;pk=${pk}` } });
      c.broadcastTeam = Number(v.custom_fields?.broadcast_team) || null;
      c.slug = v.custom_fields?.slug || "";
      c.minutes = v.duration ? Math.round(v.duration / 60000) : null;
    } catch (e) {}
  }
  const ours = (c) => c.broadcastTeam === TEAM_ID;
  const pick = cands.find((c) => c.type === "condensed" && ours(c)) || cands.find(ours) || cands.find((c) => c.type === "condensed") || cands[0] || null;
  let video = null;
  if (pick) {
    const bt = pick.broadcastTeam;
    video = {
      type: pick.type, label: pick.label, minutes: pick.minutes,
      broadcast: bt === TEAM_ID ? "Islanders broadcast" : bt ? `${teamName[bt] || "Opponent"} broadcast` : "Broadcast unknown",
      ours: bt === TEAM_ID,
      embed: `https://players.brightcove.net/${BC_ACCOUNT}/default_default/index.html?videoId=${pick.id}&applicationId=nhl`,
      link: pick.slug ? `https://www.nhl.com/video/${pick.slug}` : `https://www.nhl.com/video/game/gameid-${g.id}`,
    };
  }

  return {
    game: {
      id: g.id, date: g.startTimeUTC, venue: land.venue?.default || "",
      away, home, result, lastType, goals, goalies, notes, video,
      gamecenter: `https://www.nhl.com/gamecenter/${g.id}`,
    },
    next,
  };
}
// ---------- END buildRecap ----------

// Eastern Conference standings in wild-card format.
async function buildStandings(get) {
  const s = await get(`${NHL}/v1/standings/now`);
  const row = (t) => ({
    abbrev: t.teamAbbrev?.default, name: t.teamCommonName?.default || t.teamName?.default,
    gp: t.gamesPlayed, w: t.wins, l: t.losses, otl: t.otLosses, pts: t.points,
    pct: typeof t.pointPctg === "number" ? t.pointPctg.toFixed(3).replace(/^0/, "") : "",
    rw: t.regulationWins, streak: t.streakCode ? `${t.streakCode}${t.streakCount}` : "",
    clinch: t.clinchIndicator || "", us: t.teamAbbrev?.default === TEAM,
  });
  const east = (s.standings || []).filter((t) => t.conferenceAbbrev === "E");
  const div = (abbrev) => east.filter((t) => t.divisionAbbrev === abbrev && !t.wildcardSequence)
    .sort((a, b) => a.divisionSequence - b.divisionSequence).map(row);
  const metro = div("M"), atl = div("A");
  const wild = east.filter((t) => t.wildcardSequence > 0).sort((a, b) => a.wildcardSequence - b.wildcardSequence).map(row);
  return {
    asOf: s.standingsDateTimeUtc || null,
    updated: new Date().toISOString(),
    groups: [
      { title: "Metropolitan", teams: metro },
      { title: "Atlantic", teams: atl },
      { title: "Wild card", teams: wild, cutAfter: 2 },
    ],
  };
}

const out = new URL("../recap.json", import.meta.url);
const data = await buildRecap(getJson);
data.standings = await buildStandings(getJson).catch((e) => { console.log("Standings failed:", e.message); return null; });
const prev = await readFile(out, "utf8").then(JSON.parse).catch(() => null);
if (prev && JSON.stringify({ ...prev, updated: 0 }) === JSON.stringify({ ...data, updated: 0 })) {
  console.log("No change.");
} else {
  await writeFile(out, JSON.stringify({ updated: new Date().toISOString(), ...data }, null, 1) + "\n");
  console.log("Wrote recap.json for game", data.game?.id, "video:", data.game?.video?.broadcast || "not posted yet");
}
