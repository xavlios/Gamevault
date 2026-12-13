// Caches where each game's art lives (see steam.js assetPaths). Shared by every member.
const ART_TTL = 30 * 86_400_000;
const NO_ART_RETRY = 86_400_000; // games with no art found are asked again daily, in case Steam adds it
const BATCH = 100;

export function saveArt(db, items, now = Date.now()) {
  const save = db.prepare(`INSERT INTO app_art (appid, header_path, capsule_path, checked_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(appid) DO UPDATE SET header_path = excluded.header_path, capsule_path = excluded.capsule_path, checked_at = excluded.checked_at`);
  db.transaction(() => { for (const a of items) save.run(a.appid, a.header_path ?? null, a.capsule_path ?? null, now); })();
}

// Looks up art for these games if they have none cached, their cache is over 30 days old, or no art was found
// over a day ago (or at all, when retryNoArt is set, as on a manual Refresh).
export async function refreshArt(db, steam, appids, { now = Date.now(), retryNoArt = false } = {}) {
  const missing = db.prepare(`SELECT j.value AS appid FROM json_each(?) j LEFT JOIN app_art a ON a.appid = j.value
    WHERE a.checked_at IS NULL OR a.checked_at < ?
      OR (a.header_path IS NULL AND a.capsule_path IS NULL AND (? OR a.checked_at < ?))`)
    .all(JSON.stringify(appids), now - ART_TTL, retryNoArt ? 1 : 0, now - NO_ART_RETRY).map((r) => r.appid);
  for (let i = 0; i < missing.length; i += BATCH) {
    const batch = missing.slice(i, i + BATCH);
    const found = await steam.appArt(batch);
    // Games the store doesn't return (delisted) are cached as "no art" so they aren't asked about every time.
    const byId = new Map(found.map((a) => [a.appid, a]));
    saveArt(db, batch.map((appid) => byId.get(appid) || { appid }), now);
  }
}

export async function refreshLibraryArt(db, steam, steamId, now = Date.now()) {
  const appids = db.prepare('SELECT appid FROM games WHERE steam_id = ?').all(steamId).map((r) => r.appid);
  await refreshArt(db, steam, appids, { now });
}
