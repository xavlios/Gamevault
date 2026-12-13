// IGDB (Twitch's game database): time-to-beat for Steam games. Server-to-server only, using the owner's
// Twitch app credentials (TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET). Only Steam app IDs are ever sent.
const TOKEN_URL = 'https://id.twitch.tv/oauth2/token';
const API = 'https://api.igdb.com/v4';
const STEAM_SOURCE = 1; // external_game_source for Steam
const CHUNK = 500; // IGDB's maximum results per query
const GAP_MS = 300; // IGDB allows 4 requests a second; stay under it

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createIgdb({ clientId, clientSecret, fetchFn = fetch, gapMs = GAP_MS }) {
  let token = null; // { value, expiresAt }

  async function getToken(force = false) {
    if (!force && token && token.expiresAt > Date.now() + 60_000) return token.value;
    const body = new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: 'client_credentials' });
    const res = await fetchFn(TOKEN_URL, { method: 'POST', body, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw Object.assign(new Error(`Twitch token request returned ${res.status}`), { status: res.status, code: 'IGDB_AUTH' });
    const data = await res.json();
    if (typeof data.access_token !== 'string') throw Object.assign(new Error('Twitch returned no token'), { code: 'IGDB_AUTH' });
    token = { value: data.access_token, expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000 };
    return token.value;
  }

  let last = 0;
  async function query(endpoint, apicalypse, retried = false) {
    const wait = last + gapMs - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
    const res = await fetchFn(`${API}/${endpoint}`, {
      method: 'POST',
      headers: { 'Client-ID': clientId, Authorization: `Bearer ${await getToken(retried)}`, Accept: 'application/json' },
      body: apicalypse,
      signal: AbortSignal.timeout(15_000)
    });
    // An expired or revoked token: get a new one and try once more. Rate limited: wait a second, once.
    if ((res.status === 401 || res.status === 429) && !retried) {
      if (res.status === 429) await sleep(1000);
      return query(endpoint, apicalypse, true);
    }
    if (!res.ok) throw Object.assign(new Error(`IGDB ${endpoint} returned ${res.status}`), { status: res.status });
    return res.json();
  }

  return {
    // Map of Steam appid -> { igdb_id, main_s, extra_s, complete_s, submissions } for the games IGDB knows.
    // Times are IGDB's averages in seconds: hastily (main story), normally (main + extras), completely (100%).
    async timeToBeat(appids) {
      const out = new Map();
      const ids = [...new Set(appids.filter((a) => Number.isInteger(a) && a > 0))];
      for (let i = 0; i < ids.length; i += CHUNK) {
        const uids = ids.slice(i, i + CHUNK).map((a) => `"${a}"`).join(',');
        const links = await query('external_games', `fields game,uid; where external_game_source = ${STEAM_SOURCE} & uid = (${uids}); limit ${CHUNK};`);
        const gameToApp = new Map();
        for (const l of Array.isArray(links) ? links : []) {
          const appid = Number(l.uid);
          if (Number.isInteger(l.game) && ids.includes(appid) && !gameToApp.has(l.game)) gameToApp.set(l.game, appid);
        }
        for (const [game, appid] of gameToApp) out.set(appid, { igdb_id: game, main_s: null, extra_s: null, complete_s: null, submissions: 0 });
        const games = [...gameToApp.keys()];
        for (let j = 0; j < games.length; j += CHUNK) {
          const rows = await query('game_time_to_beats', `fields game_id,hastily,normally,completely,count; where game_id = (${games.slice(j, j + CHUNK).join(',')}); limit ${CHUNK};`);
          const secs = (v) => (Number.isFinite(v) && v > 0 ? Math.round(v) : null);
          for (const r of Array.isArray(rows) ? rows : []) {
            const appid = gameToApp.get(r.game_id);
            if (appid) out.set(appid, { igdb_id: r.game_id, main_s: secs(r.hastily), extra_s: secs(r.normally), complete_s: secs(r.completely), submissions: r.count || 0 });
          }
        }
      }
      return out;
    }
  };
}
