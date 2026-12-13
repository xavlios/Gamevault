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

// Steam serves game art from hashed paths that can't be guessed from the appid, so the store reports them:
// assets.asset_url_format ("steam/apps/620/${FILENAME}?t=123") plus a filename per image. The 40-hex hash folder
// can be in either: the format ("steam/apps/1/<hash>/${FILENAME}") or the filename ("<hash>/header.jpg").
// Paths are checked strictly before use (at most one hash folder) and stored relative to Steam's asset host.
const ASSET_PATH = /^steam\/apps\/\d+\/(?:[0-9a-f]{40}\/)?[A-Za-z0-9_.-]+\.(?:jpe?g|png|webp)(?:\?t=\d+)?$/;
export function assetPaths(assets) {
  const format = typeof assets?.asset_url_format === 'string' ? assets.asset_url_format : null;
  const path = (file) => {
    if (!format || typeof file !== 'string' || !/^(?:[0-9a-f]{40}\/)?[A-Za-z0-9_.-]+$/.test(file)) return null;
    const p = format.replace('${FILENAME}', file);
    return ASSET_PATH.test(p) ? p : null;
  };
  return { header_path: path(assets?.header), capsule_path: path(assets?.library_capsule_2x) || path(assets?.library_capsule) };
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

  // Public Steam services that need no API key. None is sent, so these never use up anyone's key.
  async function keylessCall(path, input) {
    const res = await fetchFn(`${API}${path}?input_json=${encodeURIComponent(JSON.stringify(input))}`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw Object.assign(new Error(`Steam ${path} returned ${res.status}`), { status: res.status });
    return (await res.json()).response || {};
  }
  // IUserReviewsService replaced the deprecated store.steampowered.com/appreviews endpoint.
  const reviewsCall = (input) => keylessCall('/IUserReviewsService/GetAppReviews/v1/', { languages: ['all'], num_per_page: 0, ...input });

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

    // A member's Steam wishlist: [{ appid, priority, date_added }]. Empty when it's empty or the profile is private.
    async wishlist(steamId) {
      const r = await keylessCall('/IWishlistService/GetWishlist/v1/', { steamid: steamId });
      return (r.items || []).map((i) => ({ appid: i.appid, priority: i.priority ?? null, date_added: i.date_added ?? null }));
    },

    // Store details for up to 100 games: name, price and discount, release date and review score.
    async storeItems(appids, countryCode) {
      const r = await keylessCall('/IStoreBrowseService/GetItems/v1/', {
        ids: appids.map((appid) => ({ appid })),
        context: { language: 'english', country_code: countryCode, steam_realm: 1 },
        data_request: { include_basic_info: true, include_release: true, include_reviews: true, include_assets: true }
      });
      const cents = (v) => (v == null || v === '' ? null : Number(v));
      return (r.store_items || []).filter((s) => s.appid).map((s) => {
        const p = s.best_purchase_option || {};
        const rev = s.reviews?.summary_filtered || {};
        return {
          appid: s.appid,
          name: typeof s.name === 'string' ? s.name : null,
          is_free: s.is_free ? 1 : 0,
          coming_soon: s.release?.is_coming_soon ? 1 : 0,
          release_date: s.release?.steam_release_date || null,
          release_display: typeof s.release?.coming_soon_display === 'string' ? s.release.coming_soon_display : null,
          price_cents: cents(p.final_price_in_cents),
          original_cents: cents(p.original_price_in_cents) ?? cents(p.final_price_in_cents),
          discount_pct: p.discount_pct || 0,
          price_text: typeof p.formatted_final_price === 'string' ? p.formatted_final_price : null,
          original_text: typeof p.formatted_original_price === 'string' ? p.formatted_original_price : null,
          review_label: typeof rev.review_score_label === 'string' ? rev.review_score_label : null,
          review_pct: rev.percent_positive ?? null,
          review_count: rev.review_count ?? null,
          ...assetPaths(s.assets)
        };
      });
    },

    // Just the image paths for up to 100 games (for library art).
    async appArt(appids) {
      const r = await keylessCall('/IStoreBrowseService/GetItems/v1/', {
        ids: appids.map((appid) => ({ appid })),
        context: { language: 'english', country_code: 'US', steam_realm: 1 },
        data_request: { include_assets: true }
      });
      return (r.store_items || []).filter((s) => s.appid).map((s) => ({ appid: s.appid, ...assetPaths(s.assets) }));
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
