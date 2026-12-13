// A member's Steam wishlist, with store details (price, sale, release date, reviews) cached per game.
// Both Steam calls are keyless, so the wishlist works for members who haven't added an API key.
import { saveArt, refreshArt } from './art.js';

const WISHLIST_TTL = 60 * 60_000; // re-read a member's wishlist at most hourly unless they press Refresh
const STORE_TTL = 6 * 3_600_000; // prices and sales change, so store details are refreshed every 6 hours
const BATCH = 100;

export function createWishlist(db, steam, { country = 'US' } = {}) {
  const inFlight = new Map(); // steamId -> Promise, so double clicks share one refresh

  const saveItem = db.prepare(`INSERT INTO store_items (appid, name, is_free, coming_soon, release_date, release_display, price_cents,
      original_cents, discount_pct, price_text, original_text, review_label, review_pct, review_count, checked_at)
    VALUES (@appid, @name, @is_free, @coming_soon, @release_date, @release_display, @price_cents, @original_cents, @discount_pct,
      @price_text, @original_text, @review_label, @review_pct, @review_count, @checked_at)
    ON CONFLICT(appid) DO UPDATE SET name = excluded.name, is_free = excluded.is_free, coming_soon = excluded.coming_soon,
      release_date = excluded.release_date, release_display = excluded.release_display, price_cents = excluded.price_cents,
      original_cents = excluded.original_cents, discount_pct = excluded.discount_pct, price_text = excluded.price_text,
      original_text = excluded.original_text, review_label = excluded.review_label, review_pct = excluded.review_pct,
      review_count = excluded.review_count, checked_at = excluded.checked_at`);

  async function refresh(steamId, now = Date.now(), force = false) {
    const items = await steam.wishlist(steamId);
    db.transaction(() => {
      db.prepare('DELETE FROM wishlist_items WHERE steam_id = ?').run(steamId);
      const add = db.prepare('INSERT OR IGNORE INTO wishlist_items (steam_id, appid, priority, date_added) VALUES (?, ?, ?, ?)');
      for (const i of items) if (Number.isInteger(i.appid)) add.run(steamId, i.appid, i.priority, i.date_added);
      db.prepare('UPDATE users SET wishlist_checked_at = ? WHERE steam_id = ?').run(now, steamId);
    })();

    const stale = db.prepare(`SELECT w.appid FROM wishlist_items w LEFT JOIN store_items s ON s.appid = w.appid
      WHERE w.steam_id = ? AND (s.checked_at IS NULL OR s.checked_at < ?)`).all(steamId, now - STORE_TTL).map((r) => r.appid);
    for (let i = 0; i < stale.length; i += BATCH) {
      const details = await steam.storeItems(stale.slice(i, i + BATCH), country);
      db.transaction(() => { for (const d of details) saveItem.run({ ...d, checked_at: now }); })();
      saveArt(db, details, now);
    }
    // Art for wishlist games whose prices were still fresh, so weren't re-fetched above. A failure here
    // never loses the wishlist itself.
    try { await refreshArt(db, steam, items.map((i) => i.appid), { now, retryNoArt: force }); } catch {}
  }

  return {
    // Returns the member's wishlist, re-reading it from Steam when it's over an hour old or force is set.
    // If Steam can't be reached, the last saved copy is returned with an error message.
    async get(steamId, { force = false, now = Date.now() } = {}) {
      const checked = db.prepare('SELECT wishlist_checked_at FROM users WHERE steam_id = ?').get(steamId)?.wishlist_checked_at;
      let error = null;
      if (force || !checked || checked < now - WISHLIST_TTL) {
        if (!inFlight.has(steamId)) inFlight.set(steamId, refresh(steamId, now, force).finally(() => inFlight.delete(steamId)));
        try { await inFlight.get(steamId); } catch { error = 'Couldn’t reach Steam just now, so this is your last saved wishlist.'; }
      }
      const items = db.prepare(`SELECT w.appid, w.priority, w.date_added, s.name, s.is_free, s.coming_soon, s.release_date, s.release_display,
          s.price_cents, s.original_cents, s.discount_pct, s.price_text, s.original_text, s.review_label, s.review_pct, s.review_count,
          a.header_path, a.capsule_path
        FROM wishlist_items w LEFT JOIN store_items s ON s.appid = w.appid LEFT JOIN app_art a ON a.appid = w.appid WHERE w.steam_id = ?`).all(steamId)
        .map((r) => ({ ...r, is_free: !!r.is_free, coming_soon: !!r.coming_soon }));
      const checkedAt = db.prepare('SELECT wishlist_checked_at FROM users WHERE steam_id = ?').get(steamId)?.wishlist_checked_at || null;
      return { items, checkedAt, country, error };
    }
  };
}
