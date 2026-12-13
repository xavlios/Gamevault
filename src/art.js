// Caches where each game's art lives (see steam.js assetPaths). Shared by every member.
const ART_TTL = 30 * 86_400_000;
const NO_ART_RETRY = 86_400_000; // games with no art found are asked again daily, in case Steam adds it
const BATCH = 100;

export function saveArt(db, items, now = Date.now()) {
  const save = db.prepare(`INSERT INTO app_art (appid, header_path, capsule_path, checked_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(appid) DO UPDATE SET header_path = excluded.header_path, capsule_path = excluded.capsule_path, checked_at = excluded.checked_at`);
  db.transaction(() => { for (const a of items) save.run(a.appid, a.header_path ?? null, a.capsule_path ?? null, now); })();
}

// Looks up art for a member's library games that have none cached, or whose cache is over 30 days old.
export async function refreshLibraryArt(db, steam, steamId, now = Date.now()) {
  const missing = db.prepare(`SELECT g.appid FROM games g LEFT JOIN app_art a ON a.appid = g.appid
    WHERE g.steam_id = ? AND (a.checked_at IS NULL OR a.checked_at < ?
      OR (a.header_path IS NULL AND a.capsule_path IS NULL AND a.checked_at < ?))`)
    .all(steamId, now - ART_TTL, now - NO_ART_RETRY).map((r) => r.appid);
  for (let i = 0; i < missing.length; i += BATCH) {
    const batch = missing.slice(i, i + BATCH);
    const found = await steam.appArt(batch);
    // Games the store doesn't return (delisted) are cached as "no art" so they aren't asked for every sync.
    const byId = new Map(found.map((a) => [a.appid, a]));
    saveArt(db, batch.map((appid) => byId.get(appid) || { appid }), now);
  }
}
