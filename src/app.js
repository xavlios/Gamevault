import express from 'express';
import helmet from 'helmet';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { randomBytes, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { STATUSES } from './db.js';
import { loginUrl, verifyAssertion } from './steam.js';
import { encrypt } from './secrets.js';
import { registerLists } from './lists.js';
import { ratingLabel } from './reviews.js';
import { refreshLibraryArt } from './art.js';
import { refreshTimeToBeat } from './ttb.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));
const SESSION_DAYS = 30;
const NEEDS_KEY = 'Add your own Steam API key in Settings to sync your library.';
const INVITE_DAYS = 7;
const STEAM_ID = /^\d{17}$/;

const log = (event, details = {}) => console.warn(JSON.stringify({ at: new Date().toISOString(), event, ...details }));
const hash = (token) => createHash('sha256').update(token).digest('hex');

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// Returns the trimmed string, or undefined when the field is absent. Throws a 400 on bad input.
function text(value, field, max, { required = false } = {}) {
  if (value === undefined && !required) return undefined;
  if (typeof value !== 'string') throw httpError(400, `${field} must be text`);
  const v = value.trim();
  if (required && !v) throw httpError(400, `${field} is required`);
  if (v.length > max) throw httpError(400, `${field} must be ${max} characters or fewer`);
  return v;
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status, expose: true });
}

// steamFor(steamId) returns a Steam API client using that member's own key, the server key for the owner, or null
// if a member hasn't added a key yet. serverSteam is used only for the one profile lookup at sign-in and for review
// ratings, which send no API key at all.
// checkKey(key, steamId) resolves true if Steam accepts the key.
export function createApp({ config, db, steamFor, serverSteam, syncFn, checkKey, reviewQueue, wishlist, igdb = null, verifyLogin = verifyAssertion }) {
  const app = express();
  app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');

  const cookieName = config.secure ? '__Host-gv_session' : 'gv_session';
  const stateCookie = config.secure ? '__Host-gv_state' : 'gv_state';
  const inviteCookie = config.secure ? '__Host-gv_invite' : 'gv_invite';
  const cookieAttrs = `Path=/; HttpOnly; SameSite=Lax${config.secure ? '; Secure' : ''}`;

  const syncing = new Set();
  const syncErrors = new Map();

  function startSync(steamId) {
    if (syncing.has(steamId)) return;
    syncing.add(steamId);
    syncErrors.delete(steamId);
    syncFn(steamId)
      .then((result) => {
        if (result?.private) syncErrors.set(steamId, 'Your Steam game details are private. Set them to public in Steam privacy settings, then sync again.');
        else reviewQueue.enqueue(steamId); // fill in Steam review ratings in the background
      })
      .catch((err) => {
        log('sync_failed', { steamId, error: err.message });
        syncErrors.set(steamId, err.code === 'NO_KEY' ? NEEDS_KEY
          : err.status === 401 || err.status === 403
          ? 'Steam rejected the API key used for your sync. Check or remove your key in Settings.'
          : 'Sync failed. Steam may be down; try again in a few minutes.');
      })
      .finally(() => syncing.delete(steamId));
  }

  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        imgSrc: ["'self'", 'data:', 'https://*.steamstatic.com', 'https://steamcdn-a.akamaihd.net'],
        styleSrc: ["'self'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        formAction: ["'self'", 'https://steamcommunity.com'],
        upgradeInsecureRequests: config.secure ? [] : null
      }
    },
    strictTransportSecurity: config.secure
  }));

  const limitHandler = (req, res, next, options) => {
    log('rate_limited', { ip: req.ip, path: req.path });
    res.status(options.statusCode).json({ error: 'Too many requests, slow down.' });
  };
  app.use(rateLimit({ windowMs: 15 * 60_000, limit: 600, standardHeaders: 'draft-8', legacyHeaders: false, handler: limitHandler }));
  const authLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 20, standardHeaders: 'draft-8', legacyHeaders: false, handler: limitHandler });
  const reviewsLimiter = rateLimit({ windowMs: 10 * 60_000, limit: 5, standardHeaders: 'draft-8', legacyHeaders: false, handler: limitHandler,
    keyGenerator: (req) => req.user?.steam_id || ipKeyGenerator(req.ip, 56) });
  const wishlistLimiter = rateLimit({ windowMs: 10 * 60_000, limit: 6, standardHeaders: 'draft-8', legacyHeaders: false, handler: limitHandler,
    keyGenerator: (req) => req.user?.steam_id || ipKeyGenerator(req.ip, 56) });
  const shareLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false, handler: limitHandler });
  const syncLimiter = rateLimit({
    windowMs: 10 * 60_000, limit: 3, standardHeaders: 'draft-8', legacyHeaders: false, handler: limitHandler,
    keyGenerator: (req) => req.user?.steam_id || ipKeyGenerator(req.ip, 56)
  });

  app.use(express.json({ limit: '32kb' }));

  // Session lookup
  app.use((req, res, next) => {
    const token = parseCookies(req.headers.cookie)[cookieName];
    if (token) {
      req.user = db.prepare(`
        SELECT u.* FROM sessions s JOIN users u ON u.steam_id = s.steam_id JOIN members m ON m.steam_id = s.steam_id
        WHERE s.token_hash = ? AND s.expires_at > ?`).get(hash(token), Date.now());
    }
    next();
  });

  // CSRF: state-changing requests must come from our own origin (SameSite=Lax cookies are the second layer).
  app.use((req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const origin = req.headers.origin;
    const ok = origin ? origin === config.baseUrl : req.headers['sec-fetch-site'] === 'same-origin';
    if (!ok) {
      log('csrf_blocked', { ip: req.ip, path: req.path, origin: origin || null });
      return res.status(403).json({ error: 'Cross-site request blocked' });
    }
    next();
  });

  // ---- Auth ----
  app.get('/auth/steam', authLimiter, (req, res) => {
    const state = randomBytes(16).toString('base64url');
    res.setHeader('Set-Cookie', `${stateCookie}=${state}; Max-Age=600; ${cookieAttrs}`);
    res.redirect(loginUrl(config.baseUrl, state));
  });

  // An invite link stores its token in a short-lived cookie, then sends the person through Steam sign-in.
  app.get('/invite/:token', authLimiter, (req, res) => {
    const token = req.params.token;
    const ok = /^[A-Za-z0-9_-]{43}$/.test(token) && db.prepare(
      'SELECT 1 FROM invites WHERE token_hash = ? AND used_by IS NULL AND expires_at > ?').get(hash(token), Date.now());
    if (!ok) {
      log('invite_invalid', { ip: req.ip });
      return res.redirect('/?error=invite');
    }
    res.setHeader('Set-Cookie', `${inviteCookie}=${token}; Max-Age=900; ${cookieAttrs}`);
    res.redirect('/auth/steam');
  });

  // Marks the invite used and adds the member in one transaction, so a link can only ever be used once.
  const redeemInvite = db.transaction((token, steamId) => {
    const now = Date.now();
    const invite = db.prepare('SELECT id, created_by FROM invites WHERE token_hash = ? AND used_by IS NULL AND expires_at > ?').get(hash(token), now);
    if (!invite) return false;
    db.prepare('UPDATE invites SET used_by = ?, used_at = ? WHERE id = ?').run(steamId, now, invite.id);
    db.prepare('INSERT OR IGNORE INTO members (steam_id, added_at, added_by) VALUES (?, ?, ?)').run(steamId, now, invite.created_by);
    return true;
  });

  app.get('/auth/steam/return', authLimiter, async (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const state = cookies[stateCookie];
    const clear = [`${stateCookie}=; Max-Age=0; ${cookieAttrs}`, `${inviteCookie}=; Max-Age=0; ${cookieAttrs}`];
    if (!state || req.query.state !== state) {
      log('login_bad_state', { ip: req.ip });
      res.setHeader('Set-Cookie', clear);
      return res.redirect('/?error=login');
    }

    const steamId = await verifyLogin(req.query, config.baseUrl, state);
    if (!steamId) {
      log('login_verify_failed', { ip: req.ip });
      res.setHeader('Set-Cookie', clear);
      return res.redirect('/?error=login');
    }
    const isMember = (id) => !!db.prepare('SELECT 1 FROM members WHERE steam_id = ?').get(id);
    if (!isMember(steamId) && cookies[inviteCookie]) {
      if (redeemInvite(cookies[inviteCookie], steamId)) log('invite_redeemed', { steamId });
    }
    if (!isMember(steamId)) {
      log('login_not_allowed', { ip: req.ip, steamId });
      res.setHeader('Set-Cookie', clear);
      return res.redirect('/?error=not-allowed');
    }

    const profile = (await serverSteam.summary(steamId).catch(() => null)) || { name: 'Steam user', avatar: null };
    db.prepare(`INSERT INTO users (steam_id, name, avatar) VALUES (?, ?, ?)
      ON CONFLICT(steam_id) DO UPDATE SET name = excluded.name, avatar = excluded.avatar`).run(steamId, profile.name, profile.avatar);

    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
    const token = randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO sessions (token_hash, steam_id, expires_at) VALUES (?, ?, ?)')
      .run(hash(token), steamId, Date.now() + SESSION_DAYS * 86_400_000);

    res.setHeader('Set-Cookie', [...clear, `${cookieName}=${token}; Max-Age=${SESSION_DAYS * 86_400}; ${cookieAttrs}`]);
    const user = db.prepare('SELECT last_sync FROM users WHERE steam_id = ?').get(steamId);
    if (!user.last_sync && steamFor(steamId)) startSync(steamId);
    res.redirect('/');
  });

  app.post('/auth/logout', (req, res) => {
    const token = parseCookies(req.headers.cookie)[cookieName];
    if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash(token));
    res.setHeader('Set-Cookie', `${cookieName}=; Max-Age=0; ${cookieAttrs}`);
    res.json({ ok: true });
  });

  // ---- API (signed-in only) ----
  const api = express.Router();
  api.use((req, res, next) => (req.user ? next() : res.status(401).json({ error: 'Sign in with Steam first' })));

  api.get('/me', (req, res) => {
    const u = req.user;
    res.json({
      steamId: u.steam_id, name: u.name, avatar: u.avatar, lastSync: u.last_sync,
      syncing: syncing.has(u.steam_id), syncError: syncErrors.get(u.steam_id) || null,
      isOwner: u.steam_id === config.ownerSteamId, hasOwnKey: !!u.api_key_enc,
      needsKey: !steamFor(u.steam_id),
      reviews: reviewQueue.status(u.steam_id),
      timeToBeat: !!igdb
    });
  });

  // The member's Steam wishlist with prices, sales, release dates and reviews. ?refresh=1 re-reads it now (rate limited).
  api.get('/wishlist', async (req, res, next) => {
    if (req.query.refresh === '1') return wishlistLimiter(req, res, next);
    res.json(await wishlist.get(req.user.steam_id));
  }, async (req, res) => {
    res.json(await wishlist.get(req.user.steam_id, { force: true }));
  });

  // Load Steam review ratings for every game still missing one (or out of date). Runs in the background.
  api.post('/reviews/load', reviewsLimiter, (req, res) => {
    res.status(202).json({ queued: reviewQueue.enqueue(req.user.steam_id), ...reviewQueue.status(req.user.steam_id) });
  });

  // A user's own Steam API key. Checked with Steam before saving, stored encrypted, never sent back.
  api.put('/me/api-key', async (req, res) => {
    const key = text(req.body.key, 'API key', 64, { required: true });
    if (!/^[A-F0-9]{32}$/i.test(key)) throw httpError(400, 'A Steam API key is 32 letters and numbers');
    if (!(await checkKey(key, req.user.steam_id))) throw httpError(400, 'Steam did not accept that key');
    db.prepare('UPDATE users SET api_key_enc = ? WHERE steam_id = ?').run(encrypt(config.secretKey, key, req.user.steam_id), req.user.steam_id);
    log('api_key_saved', { steamId: req.user.steam_id });
    res.json({ ok: true });
  });

  api.delete('/me/api-key', (req, res) => {
    db.prepare('UPDATE users SET api_key_enc = NULL WHERE steam_id = ?').run(req.user.steam_id);
    res.json({ ok: true });
  });

  // Delete my account: everything stored about this member, and their membership. The owner can't delete
  // themselves (the server would have no admin). Body must be {"confirm":"DELETE"} so it can't happen by accident.
  api.delete('/me', (req, res) => {
    const steamId = req.user.steam_id;
    if (steamId === config.ownerSteamId) throw httpError(400, 'The owner can\'t delete their account. Change OWNER_STEAM_ID first.');
    if (req.body?.confirm !== 'DELETE') throw httpError(400, 'Type DELETE to confirm');
    db.transaction(() => {
      // Users cascade to sessions, games, watchlist and play lists. Used invites are deleted, not cleared,
      // because clearing used_by would make the link usable again.
      db.prepare('DELETE FROM invites WHERE used_by = ?').run(steamId);
      db.prepare('DELETE FROM members WHERE steam_id = ?').run(steamId);
      db.prepare('DELETE FROM users WHERE steam_id = ?').run(steamId);
    })();
    syncErrors.delete(steamId);
    log('account_deleted', { steamId });
    res.setHeader('Set-Cookie', `${cookieName}=; Max-Age=0; ${cookieAttrs}`);
    res.json({ ok: true });
  });

  api.post('/sync', syncLimiter, (req, res) => {
    if (!steamFor(req.user.steam_id)) throw httpError(400, NEEDS_KEY);
    startSync(req.user.steam_id);
    res.status(202).json({ syncing: true });
  });

  // Missing art (keyless) and time-to-beat (IGDB, if set up) are looked up when the library is opened, at most every
  // 10 minutes per member, waiting up to 8 s so covers usually show on the same visit.
  const artCheckedAt = new Map();
  async function healArt(steamId) {
    if (Date.now() - (artCheckedAt.get(steamId) || 0) < 10 * 60_000) return;
    artCheckedAt.set(steamId, Date.now());
    const appids = db.prepare('SELECT appid FROM games WHERE steam_id = ?').all(steamId).map((r) => r.appid);
    const job = Promise.all([
      refreshLibraryArt(db, serverSteam, steamId).catch((err) => log('art_lookup_failed', { steamId, error: err.message })),
      refreshTimeToBeat(db, igdb, appids).catch((err) => log('ttb_lookup_failed', { steamId, error: err.message }))
    ]);
    await Promise.race([job, new Promise((r) => setTimeout(r, 8000))]);
  }

  // Time to beat in minutes: the member's own time where they set one, otherwise IGDB's. Time left is measured
  // against the main story (or main + extras if that's all there is). Raw columns are folded into one ttb object.
  const TTB_SQL = 't.main_s, t.extra_s, t.complete_s, t.submissions AS ttb_submissions, g.ttb_main_min, g.ttb_extra_min, g.ttb_complete_min';
  const toMin = (secs) => (secs ? Math.round(secs / 60) : null);
  function withTtb(row) {
    const { main_s, extra_s, complete_s, ttb_submissions, ttb_main_min, ttb_extra_min, ttb_complete_min, ...rest } = row;
    const pick = (mine, igdbSecs) => (mine != null ? { min: mine, source: 'you' } : igdbSecs ? { min: toMin(igdbSecs), source: 'igdb' } : { min: null, source: null });
    const main = pick(ttb_main_min, main_s), extra = pick(ttb_extra_min, extra_s), complete = pick(ttb_complete_min, complete_s);
    const target = main.min ?? extra.min;
    return {
      ...rest,
      ttb: {
        main_min: main.min, extra_min: extra.min, complete_min: complete.min,
        main_source: main.source, extra_source: extra.source, complete_source: complete.source,
        submissions: ttb_submissions || 0,
        left_min: target == null ? null : Math.max(0, target - (rest.playtime_forever || 0)),
        over_min: target == null ? null : Math.max(0, (rest.playtime_forever || 0) - target)
      }
    };
  }

  api.get('/games', async (req, res) => {
    await healArt(req.user.steam_id);
    res.json(db.prepare(`SELECT g.appid, g.name, g.playtime_forever, g.playtime_2weeks, g.last_played, g.ach_total, g.ach_done, g.status, g.notes,
        r.review_desc, (r.total_positive IS NOT NULL) AS review_checked, a.header_path, a.capsule_path, ${TTB_SQL}
      FROM games g LEFT JOIN app_reviews r ON r.appid = g.appid LEFT JOIN app_art a ON a.appid = g.appid LEFT JOIN time_to_beat t ON t.appid = g.appid
      WHERE g.steam_id = ? ORDER BY COALESCE(g.last_played, 0) DESC, g.name`).all(req.user.steam_id).map(withTtb));
  });

  const appidParam = (req) => {
    if (!/^\d{1,10}$/.test(req.params.appid)) throw httpError(400, 'Bad game id');
    return Number(req.params.appid);
  };

  api.get('/games/:appid', async (req, res) => {
    const appid = appidParam(req);
    const row = db.prepare(`SELECT g.*, a.header_path, a.capsule_path, ${TTB_SQL} FROM games g LEFT JOIN app_art a ON a.appid = g.appid
      LEFT JOIN time_to_beat t ON t.appid = g.appid WHERE g.steam_id = ? AND g.appid = ?`).get(req.user.steam_id, appid);
    if (!row) throw httpError(404, 'Game not found in your library');
    const game = withTtb(row);

    const steam = steamFor(req.user.steam_id);
    const [mine, global, reviews] = await Promise.all([
      steam ? steam.achievements(req.user.steam_id, appid).catch(() => []) : [],
      steam ? steam.globalPercentages(appid) : new Map(),
      gameReviews(appid, serverSteam)
    ]);
    const achievements = mine
      .map((a) => ({
        name: a.name || a.apiname, description: a.description || '',
        achieved: a.achieved === 1, unlocked: a.unlocktime || null,
        percent: global.get(a.apiname) ?? null
      }))
      .sort((a, b) => (a.percent ?? 101) - (b.percent ?? 101));

    const friends = db.prepare(`SELECT u.name, u.avatar, g.ach_done, g.ach_total, g.playtime_forever
      FROM games g JOIN users u ON u.steam_id = g.steam_id
      WHERE g.appid = ? AND g.steam_id != ? AND g.playtime_forever > 0`).all(appid, req.user.steam_id);

    res.json({ ...game, steam_id: undefined, achievements, friends, reviews, needsKey: !steam });
  });

  // All-time and last-30-days review ratings for the game page. Cached per game (shared by members):
  // all-time for 14 days, recent for 6 hours. If Steam is unreachable, the last cached numbers are shown.
  async function gameReviews(appid, steam) {
    const now = Date.now();
    let row = db.prepare('SELECT * FROM app_reviews WHERE appid = ?').get(appid) || {};
    const fresh = {};
    if (!(row.checked_at > now - 14 * 86_400_000) || row.total_positive == null) {
      try { const r = await steam.allReviews(appid); Object.assign(fresh, { review_desc: r.desc, total_positive: r.positive, total_negative: r.negative, checked_at: now }); } catch {}
    }
    if (!(row.recent_checked_at > now - 6 * 3_600_000)) {
      try { const r = await steam.recentReviews(appid, now); Object.assign(fresh, { recent_positive: r.positive, recent_negative: r.negative, recent_checked_at: now }); } catch {}
    }
    if (Object.keys(fresh).length) {
      row = { ...row, ...fresh };
      db.prepare(`INSERT INTO app_reviews (appid, review_desc, total_positive, total_negative, checked_at, recent_positive, recent_negative, recent_checked_at)
        VALUES (@appid, @review_desc, @total_positive, @total_negative, @checked_at, @recent_positive, @recent_negative, @recent_checked_at)
        ON CONFLICT(appid) DO UPDATE SET review_desc = excluded.review_desc, total_positive = excluded.total_positive,
          total_negative = excluded.total_negative, checked_at = excluded.checked_at, recent_positive = excluded.recent_positive,
          recent_negative = excluded.recent_negative, recent_checked_at = excluded.recent_checked_at`)
        .run({ review_desc: null, total_positive: null, total_negative: null, recent_positive: null, recent_negative: null, recent_checked_at: null, ...row, appid, checked_at: row.checked_at ?? now });
    }
    const block = (pos, neg, label) => (pos == null ? null : { positive: pos, negative: neg, label: label || ratingLabel(pos, neg) });
    return {
      all: block(row.total_positive, row.total_negative, row.review_desc),
      recent: block(row.recent_positive, row.recent_negative)
    };
  }

  api.patch('/games/:appid', (req, res) => {
    const appid = appidParam(req);
    const { status } = req.body;
    if (status !== undefined && !STATUSES.includes(status)) throw httpError(400, 'Unknown status');
    const notes = text(req.body.notes, 'Notes', 10_000);
    const result = db.prepare(`UPDATE games SET status = COALESCE(?, status), notes = COALESCE(?, notes)
      WHERE steam_id = ? AND appid = ?`).run(status ?? null, notes ?? null, req.user.steam_id, appid);
    if (!result.changes) throw httpError(404, 'Game not found in your library');

    // Your own time to beat, in hours: {main, extra, complete}. A number sets it, null goes back to IGDB's,
    // a missing key leaves it as it is.
    if (req.body.ttb !== undefined) {
      const t = req.body.ttb;
      if (!t || typeof t !== 'object' || Array.isArray(t)) throw httpError(400, 'ttb must be an object');
      const cols = { main: 'ttb_main_min', extra: 'ttb_extra_min', complete: 'ttb_complete_min' };
      for (const key of Object.keys(t)) if (!cols[key]) throw httpError(400, `Unknown time-to-beat field: ${key}`);
      for (const [key, col] of Object.entries(cols)) {
        if (!(key in t)) continue;
        const v = t[key];
        if (v !== null && !(typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 10_000)) {
          throw httpError(400, 'Times must be between 0 and 10,000 hours');
        }
        db.prepare(`UPDATE games SET ${col} = ? WHERE steam_id = ? AND appid = ?`).run(v === null ? null : Math.max(1, Math.round(v * 60)), req.user.steam_id, appid);
      }
    }
    res.json({ ok: true });
  });

  // ---- Watchlist ----
  const watchFields = (body, { required }) => ({
    title: text(body.title, 'Title', 200, { required }),
    release_date: text(body.release_date, 'Release date', 40),
    platforms: text(body.platforms, 'Platforms', 120),
    notes: text(body.notes, 'Notes', 10_000)
  });
  const idParam = (req) => {
    if (!/^\d{1,12}$/.test(req.params.id)) throw httpError(400, 'Bad id');
    return Number(req.params.id);
  };

  api.get('/watchlist', (req, res) => {
    res.json(db.prepare(`SELECT id, title, release_date, platforms, notes, source, created_at
      FROM watchlist WHERE steam_id = ? ORDER BY created_at DESC`).all(req.user.steam_id));
  });

  api.post('/watchlist', (req, res) => {
    const f = watchFields(req.body, { required: true });
    const count = db.prepare('SELECT COUNT(*) AS n FROM watchlist WHERE steam_id = ?').get(req.user.steam_id).n;
    if (count >= 1000) throw httpError(400, 'Watchlist is full (1000 games)');
    const { lastInsertRowid } = db.prepare(`INSERT INTO watchlist (steam_id, title, release_date, platforms, notes, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(req.user.steam_id, f.title, f.release_date ?? '', f.platforms ?? '', f.notes ?? '', Date.now());
    res.status(201).json({ id: Number(lastInsertRowid) });
  });

  api.patch('/watchlist/:id', (req, res) => {
    const f = watchFields(req.body, { required: false });
    if (f.title === '') throw httpError(400, 'Title is required');
    const result = db.prepare(`UPDATE watchlist SET
        title = COALESCE(?, title), release_date = COALESCE(?, release_date),
        platforms = COALESCE(?, platforms), notes = COALESCE(?, notes)
      WHERE id = ? AND steam_id = ?`)
      .run(f.title ?? null, f.release_date ?? null, f.platforms ?? null, f.notes ?? null, idParam(req), req.user.steam_id);
    if (!result.changes) throw httpError(404, 'Not on your watchlist');
    res.json({ ok: true });
  });

  api.delete('/watchlist/:id', (req, res) => {
    const result = db.prepare('DELETE FROM watchlist WHERE id = ? AND steam_id = ?').run(idParam(req), req.user.steam_id);
    if (!result.changes) throw httpError(404, 'Not on your watchlist');
    res.json({ ok: true });
  });

  // ---- Admin (owner only) ----
  const admin = express.Router();
  admin.use((req, res, next) => {
    if (req.user.steam_id === config.ownerSteamId) return next();
    log('admin_denied', { ip: req.ip, steamId: req.user.steam_id, path: req.path });
    res.status(403).json({ error: 'Only the owner can do that' });
  });
  const steamIdParam = (value) => {
    if (typeof value !== 'string' || !STEAM_ID.test(value.trim())) throw httpError(400, 'A SteamID64 is 17 digits');
    return value.trim();
  };

  admin.get('/members', (req, res) => {
    const rows = db.prepare(`SELECT m.steam_id, m.added_at, m.added_by, u.name, u.avatar, u.last_sync, (u.api_key_enc IS NOT NULL) AS own_key
      FROM members m LEFT JOIN users u ON u.steam_id = m.steam_id ORDER BY m.added_at`).all();
    res.json(rows.map((r) => ({ ...r, own_key: !!r.own_key, is_owner: r.steam_id === config.ownerSteamId })));
  });

  admin.post('/members', (req, res) => {
    const steamId = steamIdParam(req.body.steamId);
    db.prepare('INSERT OR IGNORE INTO members (steam_id, added_at, added_by) VALUES (?, ?, ?)').run(steamId, Date.now(), req.user.steam_id);
    log('member_added', { steamId, by: req.user.steam_id });
    res.status(201).json({ ok: true });
  });

  // Removing access signs the person out everywhere. With ?purge=1 their games, notes and watchlist are deleted too.
  admin.delete('/members/:steamId', (req, res) => {
    const steamId = steamIdParam(req.params.steamId);
    if (steamId === config.ownerSteamId) throw httpError(400, 'The owner cannot be removed');
    const purge = req.query.purge === '1';
    const removed = db.transaction(() => {
      const { changes } = db.prepare('DELETE FROM members WHERE steam_id = ?').run(steamId);
      db.prepare('DELETE FROM sessions WHERE steam_id = ?').run(steamId);
      if (purge) db.prepare('DELETE FROM users WHERE steam_id = ?').run(steamId);
      return changes;
    })();
    if (!removed) throw httpError(404, 'Not a member');
    log('member_removed', { steamId, by: req.user.steam_id, purge });
    res.json({ ok: true });
  });

  admin.get('/invites', (req, res) => {
    res.json(db.prepare(`SELECT i.id, i.note, i.created_at, i.expires_at, i.used_by, i.used_at, u.name AS used_by_name
      FROM invites i LEFT JOIN users u ON u.steam_id = i.used_by ORDER BY i.created_at DESC LIMIT 50`).all());
  });

  // The link is shown once; only its hash is stored.
  admin.post('/invites', (req, res) => {
    const note = text(req.body.note, 'Note', 100) ?? '';
    const pending = db.prepare('SELECT COUNT(*) AS n FROM invites WHERE used_by IS NULL AND expires_at > ?').get(Date.now()).n;
    if (pending >= 20) throw httpError(400, 'You have 20 unused invites. Revoke some first.');
    const token = randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + INVITE_DAYS * 86_400_000;
    const { lastInsertRowid } = db.prepare('INSERT INTO invites (token_hash, note, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(hash(token), note, req.user.steam_id, Date.now(), expiresAt);
    log('invite_created', { id: Number(lastInsertRowid) });
    res.status(201).json({ id: Number(lastInsertRowid), url: `${config.baseUrl}/invite/${token}`, expiresAt });
  });

  admin.delete('/invites/:id', (req, res) => {
    if (!/^\d{1,12}$/.test(req.params.id)) throw httpError(400, 'Bad id');
    const { changes } = db.prepare('DELETE FROM invites WHERE id = ? AND used_by IS NULL').run(Number(req.params.id));
    if (!changes) throw httpError(404, 'No unused invite with that id');
    res.json({ ok: true });
  });

  // Public: the operator details the privacy page shows.
  app.get('/api/site-info', (req, res) => {
    res.json({ operatorContact: config.operatorContact || null, hostedIn: config.hostedIn || null, owner: db.prepare('SELECT name FROM users WHERE steam_id = ?').get(config.ownerSteamId)?.name || null });
  });

  api.use('/admin', admin);
  registerLists({ app, api, db, config, text, httpError, log, shareLimiter });
  app.use('/api', api);
  app.use(express.static(PUBLIC_DIR, { index: 'index.html' }));

  app.use((err, req, res, next) => {
    const status = err.status || err.statusCode || 500;
    if (status >= 500) log('server_error', { path: req.path, error: config.production ? err.message : err.stack });
    if (res.headersSent) return next(err);
    // JSON parse errors and our own 4xx carry safe messages; everything else stays generic.
    const message = err.expose || err.type === 'entity.parse.failed' ? err.message : 'Something went wrong';
    res.status(status).json({ error: message });
  });

  return app;
}
