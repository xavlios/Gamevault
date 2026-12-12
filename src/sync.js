// Pulls a user's Steam library into SQLite. Status and notes are never overwritten.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createSync(db, steamFor, { reviewDelayMs = 1000 } = {}) {
  const upsert = db.prepare(`
    INSERT INTO games (steam_id, appid, name, playtime_forever, playtime_2weeks, last_played)
    VALUES (@steam_id, @appid, @name, @playtime_forever, @playtime_2weeks, @last_played)
    ON CONFLICT(steam_id, appid) DO UPDATE SET
      name = excluded.name, playtime_forever = excluded.playtime_forever,
      playtime_2weeks = excluded.playtime_2weeks, last_played = excluded.last_played`);
  const setAch = db.prepare('UPDATE games SET ach_total = ?, ach_done = ? WHERE steam_id = ? AND appid = ?');

  return async function syncUser(steamId) {
    const steam = steamFor(steamId);
    const profile = await steam.summary(steamId);
    if (profile) db.prepare('UPDATE users SET name = ?, avatar = ? WHERE steam_id = ?').run(profile.name, profile.avatar, steamId);

    const games = await steam.ownedGames(steamId);
    if (!games.length) return { private: true };

    db.transaction(() => {
      for (const g of games) upsert.run({ steam_id: steamId, ...g });
    })();

    // shortcut: achievements only refresh for played games, one request at a time; fine for a few hundred games.
    for (const g of games.filter((x) => x.playtime_forever > 0)) {
      let list;
      try {
        list = await steam.achievements(steamId, g.appid);
      } catch {
        // Steam answers 500 for some games (delisted, broken stats). Skip that one game and keep its old counts.
        continue;
      }
      setAch.run(list.length || null, list.length ? list.filter((a) => a.achieved === 1).length : null, steamId, g.appid);
    }

    // Review summaries are shared by every member, so each game is fetched once and refreshed every two weeks.
    // shortcut: at most 150 games per sync, 1 s apart, to stay under Steam's store rate limit; big libraries fill in over a few syncs.
    const stale = db.prepare(`SELECT g.appid FROM games g LEFT JOIN app_reviews r ON r.appid = g.appid
      WHERE g.steam_id = ? AND (r.checked_at IS NULL OR r.checked_at < ?) ORDER BY g.playtime_forever DESC LIMIT 150`)
      .all(steamId, Date.now() - 14 * 86_400_000);
    const saveReview = db.prepare(`INSERT INTO app_reviews (appid, review_desc, total_positive, total_negative, checked_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(appid) DO UPDATE SET review_desc = excluded.review_desc, total_positive = excluded.total_positive,
        total_negative = excluded.total_negative, checked_at = excluded.checked_at`);
    for (const [i, { appid }] of stale.entries()) {
      if (i) await sleep(reviewDelayMs);
      try {
        const r = await steam.allReviews(appid);
        saveReview.run(appid, r.desc, r.positive, r.negative, Date.now());
      } catch {
        // Store hiccup or rate limit: leave this game for the next sync.
      }
    }

    db.prepare('UPDATE users SET last_sync = ? WHERE steam_id = ?').run(Date.now(), steamId);
    return { games: games.length };
  };
}
