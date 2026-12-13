// Time-to-beat cache, shared by every member: IGDB's averages per Steam game.
const TTL = 30 * 86_400_000; // found times refresh monthly
const NO_DATA_RETRY = 7 * 86_400_000; // games IGDB has no times for are asked again weekly

export async function refreshTimeToBeat(db, igdb, appids, now = Date.now()) {
  if (!igdb || !appids.length) return;
  const stale = db.prepare(`SELECT j.value AS appid FROM json_each(?) j LEFT JOIN time_to_beat t ON t.appid = j.value
    WHERE t.checked_at IS NULL OR t.checked_at < ? OR (t.main_s IS NULL AND t.extra_s IS NULL AND t.complete_s IS NULL AND t.checked_at < ?)`)
    .all(JSON.stringify(appids), now - TTL, now - NO_DATA_RETRY).map((r) => r.appid);
  if (!stale.length) return;
  const found = await igdb.timeToBeat(stale);
  const save = db.prepare(`INSERT INTO time_to_beat (appid, igdb_id, main_s, extra_s, complete_s, submissions, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(appid) DO UPDATE SET igdb_id = excluded.igdb_id, main_s = excluded.main_s, extra_s = excluded.extra_s,
      complete_s = excluded.complete_s, submissions = excluded.submissions, checked_at = excluded.checked_at`);
  db.transaction(() => {
    for (const appid of stale) {
      const t = found.get(appid) || {};
      save.run(appid, t.igdb_id ?? null, t.main_s ?? null, t.extra_s ?? null, t.complete_s ?? null, t.submissions ?? 0, now);
    }
  })();
}
