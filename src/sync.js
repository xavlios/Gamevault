// Pulls a user's Steam library into SQLite. Status and notes are never overwritten.
import { refreshLibraryArt } from './art.js';
import { refreshTimeToBeat } from './ttb.js';

// Review ratings are loaded separately, in the background, by reviewQueue.js.
export function createSync(db, steamFor, { igdb = null, log = () => {} } = {}) {
  const upsert = db.prepare(`
    INSERT INTO games (steam_id, appid, name, playtime_forever, playtime_2weeks, last_played)
    VALUES (@steam_id, @appid, @name, @playtime_forever, @playtime_2weeks, @last_played)
    ON CONFLICT(steam_id, appid) DO UPDATE SET
      name = excluded.name, playtime_forever = excluded.playtime_forever,
      playtime_2weeks = excluded.playtime_2weeks, last_played = excluded.last_played`);
  const setAch = db.prepare('UPDATE games SET ach_total = ?, ach_done = ? WHERE steam_id = ? AND appid = ?');

  return async function syncUser(steamId) {
    const steam = steamFor(steamId);
    if (!steam) throw Object.assign(new Error('No Steam API key'), { code: 'NO_KEY' });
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

    // Game art paths: keyless, and a failure here never fails the sync.
    try { await refreshLibraryArt(db, steam, steamId); } catch {}
    // Time to beat from IGDB, when the owner set it up. Never fails the sync either.
    try { await refreshTimeToBeat(db, igdb, games.map((g) => g.appid)); } catch (err) { log('ttb_lookup_failed', { steamId, error: err.message }); }

    db.prepare('UPDATE users SET last_sync = ? WHERE steam_id = ?').run(Date.now(), steamId);
    return { games: games.length };
  };
}
