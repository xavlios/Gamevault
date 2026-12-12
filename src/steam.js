// Steam OpenID login and Steam Web API calls. The API key stays on the server and is never logged.
const OPENID_ENDPOINT = 'https://steamcommunity.com/openid/login';
const API = 'https://api.steampowered.com';
const CLAIMED_ID = /^https:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/;
const MAX_NONCE_AGE_MS = 5 * 60 * 1000;

export function loginUrl(baseUrl, state) {
  const returnTo = `${baseUrl}/auth/steam/return?state=${encodeURIComponent(state)}`;
  const params = new URLSearchParams({
    'openid.ns': 'http://specs.openid.net/auth/2.0',
    'openid.mode': 'checkid_setup',
    'openid.return_to': returnTo,
    'openid.realm': baseUrl,
    'openid.identity': 'http://specs.openid.net/auth/2.0/identifier_select',
    'openid.claimed_id': 'http://specs.openid.net/auth/2.0/identifier_select'
  });
  return `${OPENID_ENDPOINT}?${params}`;
}

// Checks the assertion locally, then asks Steam to confirm its signature. Returns the SteamID64 or null.
export async function verifyAssertion(query, baseUrl, state, { fetchFn = fetch, now = Date.now() } = {}) {
  const get = (k) => (typeof query[k] === 'string' ? query[k] : '');
  if (get('openid.mode') !== 'id_res') return null;
  if (get('openid.op_endpoint') !== OPENID_ENDPOINT) return null;
  if (get('openid.return_to') !== `${baseUrl}/auth/steam/return?state=${encodeURIComponent(state)}`) return null;

  const match = CLAIMED_ID.exec(get('openid.claimed_id'));
  if (!match || get('openid.identity') !== get('openid.claimed_id')) return null;

  const nonceTime = Date.parse(get('openid.response_nonce').slice(0, 20));
  if (!Number.isFinite(nonceTime) || Math.abs(now - nonceTime) > MAX_NONCE_AGE_MS) return null;

  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (k.startsWith('openid.') && typeof v === 'string') body.set(k, v);
  }
  body.set('openid.mode', 'check_authentication');

  const res = await fetchFn(OPENID_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(10_000)
  });
  if (!res.ok) return null;
  const text = await res.text();
  return /^is_valid\s*:\s*true\s*$/m.test(text) ? match[1] : null;
}

export function createSteamApi(apiKey, fetchFn = fetch) {
  async function call(path, params) {
    const url = `${API}${path}?${new URLSearchParams({ key: apiKey, format: 'json', ...params })}`;
    const res = await fetchFn(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) {
      const err = new Error(`Steam API ${path} returned ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  }

  // IUserReviewsService replaced the deprecated store.steampowered.com/appreviews endpoint. It needs no API key,
  // so none is sent: review lookups never use up anyone's key.
  async function reviewsCall(input) {
    const body = { languages: ['all'], num_per_page: 0, ...input };
    const res = await fetchFn(`${API}/IUserReviewsService/GetAppReviews/v1/?input_json=${encodeURIComponent(JSON.stringify(body))}`,
      { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw Object.assign(new Error(`Steam reviews returned ${res.status}`), { status: res.status });
    return (await res.json()).response || {};
  }

  return {
    async summary(steamId) {
      const data = await call('/ISteamUser/GetPlayerSummaries/v2/', { steamids: steamId });
      const p = data.response?.players?.[0];
      return p ? { name: p.personaname, avatar: p.avatarfull } : null;
    },

    // Empty when the profile's game details are private.
    async ownedGames(steamId) {
      const data = await call('/IPlayerService/GetOwnedGames/v1/', {
        steamid: steamId, include_appinfo: '1', include_played_free_games: '1'
      });
      return (data.response?.games || []).map((g) => ({
        appid: g.appid,
        name: g.name,
        playtime_forever: g.playtime_forever || 0,
        playtime_2weeks: g.playtime_2weeks || 0,
        last_played: g.rtime_last_played || null
      }));
    },

    // Steam answers 400 for games without achievements; that is "none", not an error.
    async achievements(steamId, appid) {
      try {
        const data = await call('/ISteamUserStats/GetPlayerAchievements/v1/', { steamid: steamId, appid, l: 'english' });
        return data.playerstats?.achievements || [];
      } catch (err) {
        if (err.status === 400 || err.status === 403) return [];
        throw err;
      }
    },

    // All-time review rating and counts, as on the store page (Steam purchases, every language).
    async allReviews(appid) {
      const q = (await reviewsCall({ appid })).query_summary || {};
      const positive = q.total_positive || 0, negative = q.total_negative || 0;
      return { desc: positive + negative && typeof q.review_score_desc === 'string' ? q.review_score_desc : null, positive, negative };
    },

    // Positive and negative review counts from the last 30 days. Steam doesn't return a recent rating, so the caller labels it.
    async recentReviews(appid, now = Date.now()) {
      const range = { filter: 1, date_range_start: Math.floor((now - 30 * 86_400_000) / 1000), date_range_end: Math.floor(now / 1000) };
      const [pos, neg] = await Promise.all([reviewsCall({ appid, review_type: 1, ...range }), reviewsCall({ appid, review_type: 2, ...range })]);
      return { positive: pos.total_matching || 0, negative: neg.total_matching || 0 };
    },

    async globalPercentages(appid) {
      try {
        const data = await call('/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/', { gameid: appid });
        const map = new Map();
        for (const a of data.achievementpercentages?.achievements || []) map.set(a.name, Number(a.percent));
        return map;
      } catch {
        return new Map();
      }
    }
  };
}
