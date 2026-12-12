// Loads Steam review ratings for whole libraries in the background, one game at a time.
// One queue for the whole server: ratings are shared between members, so a game is only fetched once,
// and requests stay paced however many members sync at the same moment.
const STALE_MS = 14 * 86_400_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createReviewQueue(db, steam, { delayMs = 1000, backoffMs = 60_000, maxRetries = 3, log = () => {} } = {}) {
  const queue = new Set(); // appids waiting
  const jobs = new Map(); // steamId -> { total, done, failed }
  const waiting = new Map(); // appid -> Set of steamIds whose progress it counts toward
  let running = false;

  const save = db.prepare(`INSERT INTO app_reviews (appid, review_desc, total_positive, total_negative, checked_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(appid) DO UPDATE SET review_desc = excluded.review_desc, total_positive = excluded.total_positive,
      total_negative = excluded.total_negative, checked_at = excluded.checked_at`);

  function settle(appid, ok) {
    for (const id of waiting.get(appid) || []) {
      const job = jobs.get(id);
      if (job) ok ? job.done++ : job.failed++;
    }
    waiting.delete(appid);
    queue.delete(appid);
  }

  async function work() {
    running = true;
    try {
      while (queue.size) {
        const appid = queue.values().next().value;
        let ok = false;
        for (let attempt = 0; attempt <= maxRetries && !ok; attempt++) {
          try {
            const r = await steam.allReviews(appid);
            save.run(appid, r.desc, r.positive, r.negative, Date.now());
            ok = true;
          } catch (err) {
            // Steam's anonymous limit answers 429: wait, then retry the same game. Other errors: skip it this round.
            if (err.status !== 429 || attempt === maxRetries) break;
            log('reviews_rate_limited', { appid, waitMs: backoffMs });
            await sleep(backoffMs);
          }
        }
        settle(appid, ok);
        if (queue.size) await sleep(delayMs);
      }
    } finally {
      running = false;
    }
  }

  return {
    // Queues every game in this member's library with no rating, or one older than 14 days. Returns how many were queued.
    enqueue(steamId) {
      const appids = db.prepare(`SELECT g.appid FROM games g LEFT JOIN app_reviews r ON r.appid = g.appid
        WHERE g.steam_id = ? AND (r.checked_at IS NULL OR r.checked_at < ? OR r.total_positive IS NULL)
        ORDER BY g.playtime_forever DESC`).all(steamId, Date.now() - STALE_MS).map((r) => r.appid);
      const job = jobs.get(steamId);
      const fresh = !job || job.done + job.failed >= job.total;
      const next = fresh ? { total: 0, done: 0, failed: 0 } : job;
      for (const appid of appids) {
        if (!waiting.has(appid)) waiting.set(appid, new Set());
        if (!waiting.get(appid).has(steamId)) { waiting.get(appid).add(steamId); next.total++; }
        queue.add(appid);
      }
      jobs.set(steamId, next);
      if (queue.size && !running) work().catch((err) => log('reviews_queue_failed', { error: err.message }));
      return appids.length;
    },

    status(steamId) {
      const job = jobs.get(steamId);
      if (!job || !job.total) return { running: false, done: 0, total: 0, failed: 0 };
      return { running: job.done + job.failed < job.total, ...job };
    },

    // For tests: resolves once the queue is empty.
    async idle() { while (running || queue.size) await sleep(5); }
  };
}
