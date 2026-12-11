import express from 'express';
import helmet from 'helmet';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { randomBytes, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { STATUSES } from './db.js';
import { loginUrl, verifyAssertion } from './steam.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));
const SESSION_DAYS = 30;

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

export function createApp({ config, db, steam, syncFn }) {
  const app = express();
  app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');

  const cookieName = config.secure ? '__Host-gv_session' : 'gv_session';
  const stateCookie = config.secure ? '__Host-gv_state' : 'gv_state';
  const cookieAttrs = `Path=/; HttpOnly; SameSite=Lax${config.secure ? '; Secure' : ''}`;

  const syncing = new Set();
  const syncErrors = new Map();

  function startSync(steamId) {
    if (syncing.has(steamId)) return;
    syncing.add(steamId);
    syncErrors.delete(steamId);
    syncFn(steamId)
      .then((result) => { if (result?.private) syncErrors.set(steamId, 'Your Steam game details are private. Set them to public in Steam privacy settings, then sync again.'); })
      .catch((err) => { log('sync_failed', { steamId, error: err.message }); syncErrors.set(steamId, 'Sync failed. Steam may be down; try again in a few minutes.'); })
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
        SELECT u.* FROM sessions s JOIN users u ON u.steam_id = s.steam_id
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

  app.get('/auth/steam/return', authLimiter, async (req, res) => {
    const state = parseCookies(req.headers.cookie)[stateCookie];
    const clear = `${stateCookie}=; Max-Age=0; ${cookieAttrs}`;
    if (!state || req.query.state !== state) {
      log('login_bad_state', { ip: req.ip });
      res.setHeader('Set-Cookie', clear);
      return res.redirect('/?error=login');
    }

    const steamId = await verifyAssertion(req.query, config.baseUrl, state);
    if (!steamId) {
      log('login_verify_failed', { ip: req.ip });
      res.setHeader('Set-Cookie', clear);
      return res.redirect('/?error=login');
    }
    if (!config.allowedSteamIds.has(steamId)) {
      log('login_not_allowed', { ip: req.ip, steamId });
      res.setHeader('Set-Cookie', clear);
      return res.redirect('/?error=not-allowed');
    }

    const profile = (await steam.summary(steamId).catch(() => null)) || { name: 'Steam user', avatar: null };
    db.prepare(`INSERT INTO users (steam_id, name, avatar) VALUES (?, ?, ?)
      ON CONFLICT(steam_id) DO UPDATE SET name = excluded.name, avatar = excluded.avatar`).run(steamId, profile.name, profile.avatar);

    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
    const token = randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO sessions (token_hash, steam_id, expires_at) VALUES (?, ?, ?)')
      .run(hash(token), steamId, Date.now() + SESSION_DAYS * 86_400_000);

    res.setHeader('Set-Cookie', [clear, `${cookieName}=${token}; Max-Age=${SESSION_DAYS * 86_400}; ${cookieAttrs}`]);
    const user = db.prepare('SELECT last_sync FROM users WHERE steam_id = ?').get(steamId);
    if (!user.last_sync) startSync(steamId);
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
      syncing: syncing.has(u.steam_id), syncError: syncErrors.get(u.steam_id) || null
    });
  });

  api.post('/sync', syncLimiter, (req, res) => {
    startSync(req.user.steam_id);
    res.status(202).json({ syncing: true });
  });

  api.get('/games', (req, res) => {
    res.json(db.prepare(`SELECT appid, name, playtime_forever, playtime_2weeks, last_played, ach_total, ach_done, status, notes
      FROM games WHERE steam_id = ? ORDER BY COALESCE(last_played, 0) DESC, name`).all(req.user.steam_id));
  });

  const appidParam = (req) => {
    if (!/^\d{1,10}$/.test(req.params.appid)) throw httpError(400, 'Bad game id');
    return Number(req.params.appid);
  };

  api.get('/games/:appid', async (req, res) => {
    const appid = appidParam(req);
    const game = db.prepare('SELECT * FROM games WHERE steam_id = ? AND appid = ?').get(req.user.steam_id, appid);
    if (!game) throw httpError(404, 'Game not found in your library');

    const [mine, global] = await Promise.all([
      steam.achievements(req.user.steam_id, appid).catch(() => []),
      steam.globalPercentages(appid)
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

    res.json({ ...game, steam_id: undefined, achievements, friends });
  });

  api.patch('/games/:appid', (req, res) => {
    const appid = appidParam(req);
    const { status } = req.body;
    if (status !== undefined && !STATUSES.includes(status)) throw httpError(400, 'Unknown status');
    const notes = text(req.body.notes, 'Notes', 10_000);
    const result = db.prepare(`UPDATE games SET status = COALESCE(?, status), notes = COALESCE(?, notes)
      WHERE steam_id = ? AND appid = ?`).run(status ?? null, notes ?? null, req.user.steam_id, appid);
    if (!result.changes) throw httpError(404, 'Game not found in your library');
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
