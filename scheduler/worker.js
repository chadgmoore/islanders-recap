// Islanders Recap scheduler — a Cloudflare Worker with a cron trigger (every 15 minutes).
// It never calls the NHL. It reads the site's own recap.json and decides whether
// GitHub should run the real update (.github/workflows/update.yml):
//   - every day around 6 AM Eastern, to refresh the standings
//   - on game day, from 1 hour after puck drop, every 15 minutes until the game is final
//   - after the game, until the recap video is posted
//   - never more than 8 hours after puck drop (postponed games and missing videos give up)
// Setup: add a secret named GITHUB_TOKEN (a fine-grained token with Actions: read and write
// on chadgmoore/islanders-recap only) and a cron trigger of */15 * * * *.
// Opening the Worker's address in a browser shows what it would do right now, without doing it.

const SITE = "https://chadgmoore.github.io/islanders-recap/recap.json";
const REPO = "chadgmoore/islanders-recap";
const WORKFLOW = "update.yml";
const HOUR = 3600e3;
const START_AFTER = 1 * HOUR;
const GIVE_UP_AFTER = 8 * HOUR;
const MORNING_HOUR_ET = 6;

function decide(data, now) {
  const reasons = [];
  // 1. Daily standings refresh, in the first 15-minute window after 6 AM Eastern.
  const et = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(new Date(now));
  const h = Number(et.find((p) => p.type === "hour").value), m = Number(et.find((p) => p.type === "minute").value);
  if (h === MORNING_HOUR_ET && m < 15) reasons.push("daily standings refresh");

  // 2. A game in progress or just finished: the site still lists it as the next game.
  const next = data?.next;
  if (next?.date && !next.tbd) {
    const start = Date.parse(next.date);
    if (now >= start + START_AFTER && now <= start + GIVE_UP_AFTER) reasons.push(`game ${next.id} should be underway or finished`);
  }

  // 3. The latest finished game has no video yet.
  const game = data?.game;
  if (game?.date && !game.video) {
    const start = Date.parse(game.date);
    if (now <= start + GIVE_UP_AFTER) reasons.push(`waiting for the video of game ${game.id}`);
  }
  return { run: reasons.length > 0, reasons };
}

async function readSite() {
  const r = await fetch(`${SITE}?t=${Date.now()}`, { cf: { cacheTtl: 0 } });
  if (!r.ok) throw new Error(`recap.json: HTTP ${r.status}`);
  return r.json();
}

async function startUpdate(env) {
  const r = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "islanders-recap-scheduler",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: JSON.stringify({ ref: "main" }),
  });
  if (r.status !== 204) throw new Error(`GitHub: HTTP ${r.status} ${await r.text()}`);
}

export default {
  async scheduled(event, env, ctx) {
    const data = await readSite();
    const d = decide(data, event.scheduledTime);
    console.log(JSON.stringify(d));
    if (d.run) await startUpdate(env);
  },
  async fetch(req, env) {
    try {
      const data = await readSite();
      const d = decide(data, Date.now());
      return Response.json({
        wouldRunNow: d.run, reasons: d.reasons,
        nextGame: data.next?.date || null, lastGame: data.game?.id || null, videoPosted: !!data.game?.video,
        tokenSet: !!env.GITHUB_TOKEN,
      });
    } catch (e) {
      return Response.json({ error: String(e.message || e) }, { status: 502 });
    }
  },
};
