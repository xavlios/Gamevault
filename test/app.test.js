import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { openDb, seedMembers } from '../src/db.js';
import { encrypt, decrypt } from '../src/secrets.js';
import { createReviewQueue } from '../src/reviewQueue.js';
import { createSteamFor } from '../src/steamKeys.js';
import { createWishlist } from '../src/wishlist.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { verifyAssertion, loginUrl } from '../src/steam.js';

const ME = '76561198000000001';
const FRIEND = '76561198000000002';
const BASE = 'http://localhost:3999';
const NEWBIE = '76561198000000003';
const STRANGER = '76561198000000004';
const SECRET = 'ab'.repeat(32);

const config = loadConfig({
  STEAM_API_KEY: 'A'.repeat(32), BASE_URL: BASE, OWNER_STEAM_ID: ME, ALLOWED_STEAM_IDS: FRIEND, SECRET_KEY: SECRET, PORT: '3999'
});
const db = openDb(':memory:');
seedMembers(db, config.ownerSteamId, config.seedMembers);
const fakeSteam = {
  summary: async () => ({ name: 'x', avatar: null }),
  achievements: async () => [{ apiname: 'A1', name: 'First', achieved: 1, unlocktime: 1 }, { apiname: 'A2', name: 'Rare', achieved: 0 }],
  globalPercentages: async () => new Map([['A1', 80], ['A2', 2.5]]),
  allReviews: async () => { reviewCalls.all++; return { desc: 'Very Positive', positive: 1800, negative: 200 }; },
  recentReviews: async () => { reviewCalls.recent++; return { positive: 30, negative: 20 }; }
};
const reviewCalls = { all: 0, recent: 0 };
const appQueue = createReviewQueue(db, fakeSteam, { delayMs: 0 });
const wishCalls = { wishlist: 0, store: 0 };
fakeSteam.wishlist = async (id) => { wishCalls.wishlist++; return id === ME ? [{ appid: 10, priority: 2, date_added: 1700000000 }, { appid: 20, priority: 1, date_added: 1710000000 }] : []; };
fakeSteam.storeItems = async (appids) => { wishCalls.store++; return appids.map((appid) => ({ appid, name: `Store ${appid}`, is_free: 0, coming_soon: 0, release_date: 1600000000,
  release_display: null, price_cents: 999, original_cents: 1999, discount_pct: 50, price_text: '$9.99', original_text: '$19.99', review_label: 'Very Positive', review_pct: 90, review_count: 1234 })); };
const appWishlist = createWishlist(db, fakeSteam, { country: 'US' });
fakeSteam.appArt = async (ids) => ids.map((appid) => ({ appid, header_path: `steam/apps/${appid}/${'c'.repeat(40)}/header.jpg`, capsule_path: null }));
let server;
let nextLogin = null; // the SteamID the fake Steam login returns
const usedKeys = [];
let syncCalls = 0;

const session = (steamId, token) => {
  db.prepare('INSERT INTO users (steam_id, name) VALUES (?, ?) ON CONFLICT DO NOTHING').run(steamId, steamId);
  db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(createHash('sha256').update(token).digest('hex'), steamId, Date.now() + 60_000);
  return `gv_session=${token}`;
};
const req = (path, { cookie, method = 'GET', body, origin = BASE } = {}) => fetch(`${BASE}${path}`, {
  method, redirect: 'manual',
  headers: { ...(cookie && { cookie }), ...(body && { 'content-type': 'application/json' }), ...(origin && method !== 'GET' && { origin }) },
  body: body && JSON.stringify(body)
});

let mine, friends;
before(async () => {
  const app = createApp({
    config, db, syncFn: async () => { syncCalls++; },
    reviewQueue: appQueue,
    wishlist: appWishlist,
    steamFor: createSteamFor({ db, config, makeClient: (key) => { usedKeys.push(key); return fakeSteam; }, serverClient: fakeSteam }),
    serverSteam: fakeSteam,
    checkKey: async (key) => key === 'B'.repeat(32),
    verifyLogin: async () => nextLogin
  });
  await new Promise((r) => { server = app.listen(3999, '127.0.0.1', r); });
  mine = session(ME, 'tok-me');
  friends = session(FRIEND, 'tok-friend');
  db.prepare("INSERT INTO games (steam_id, appid, name, playtime_forever) VALUES (?, 10, 'Game Ten', 120)").run(ME);
  db.prepare("INSERT INTO games (steam_id, appid, name, playtime_forever, ach_done, ach_total) VALUES (?, 10, 'Game Ten', 60, 1, 2)").run(FRIEND);
});
after(() => server.close());

test('config rejects bad or missing env vars', () => {
  assert.throws(() => loadConfig({}), /STEAM_API_KEY[\s\S]*BASE_URL[\s\S]*OWNER_STEAM_ID[\s\S]*SECRET_KEY/);
  assert.throws(() => loadConfig({ STEAM_API_KEY: 'A'.repeat(32), BASE_URL: BASE, OWNER_STEAM_ID: ME, SECRET_KEY: SECRET, ALLOWED_STEAM_IDS: '123' }), /SteamID64/);
  assert.throws(() => loadConfig({ STEAM_API_KEY: 'A'.repeat(32), BASE_URL: BASE, OWNER_STEAM_ID: ME, SECRET_KEY: 'short' }), /SECRET_KEY/);
});

test('API requires a session', async () => {
  assert.equal((await req('/api/games')).status, 401);
  assert.equal((await req('/api/games', { cookie: 'gv_session=forged' })).status, 401);
});

test('state-changing requests from another origin are blocked', async () => {
  const res = await req('/api/watchlist', { cookie: mine, method: 'POST', body: { title: 'X' }, origin: 'https://evil.example' });
  assert.equal(res.status, 403);
  const noOrigin = await req('/api/watchlist', { cookie: mine, method: 'POST', body: { title: 'X' }, origin: null });
  assert.equal(noOrigin.status, 403);
});

test('game detail sorts achievements rarest first and shows friends', async () => {
  const g = await (await req('/api/games/10', { cookie: mine })).json();
  assert.deepEqual(g.achievements.map((a) => a.name), ['Rare', 'First']);
  assert.equal(g.friends.length, 1);
  assert.equal(g.steam_id, undefined);
});

test('status and notes validation', async () => {
  assert.equal((await req('/api/games/10', { cookie: mine, method: 'PATCH', body: { status: 'Hacked' } })).status, 400);
  assert.equal((await req('/api/games/10', { cookie: mine, method: 'PATCH', body: { notes: 'x'.repeat(10_001) } })).status, 400);
  assert.equal((await req('/api/games/abc', { cookie: mine, method: 'PATCH', body: { status: 'Playing' } })).status, 400);
  assert.equal((await req('/api/games/10', { cookie: mine, method: 'PATCH', body: { status: 'Playing', notes: '<script>alert(1)</script>' } })).status, 200);
  const g = db.prepare('SELECT status, notes FROM games WHERE steam_id = ? AND appid = 10').get(ME);
  assert.deepEqual(g, { status: 'Playing', notes: '<script>alert(1)</script>' }); // stored as text; the UI renders text nodes only
});

test('watchlist CRUD is scoped to the signed-in user', async () => {
  assert.equal((await req('/api/watchlist', { cookie: mine, method: 'POST', body: { title: '   ' } })).status, 400);
  const { id } = await (await req('/api/watchlist', { cookie: mine, method: 'POST', body: { title: 'Ember Rising', release_date: 'TBA' } })).json();
  assert.equal((await (await req('/api/watchlist', { cookie: friends })).json()).length, 0);
  assert.equal((await req(`/api/watchlist/${id}`, { cookie: friends, method: 'DELETE' })).status, 404);
  assert.equal((await req(`/api/watchlist/${id}`, { cookie: friends, method: 'PATCH', body: { notes: 'pwned' } })).status, 404);
  assert.equal((await req(`/api/watchlist/${id}`, { cookie: mine, method: 'PATCH', body: { notes: 'Co-op?' } })).status, 200);
  const list = await (await req('/api/watchlist', { cookie: mine })).json();
  assert.equal(list[0].notes, 'Co-op?');
  assert.equal((await req(`/api/watchlist/${id}`, { cookie: mine, method: 'DELETE' })).status, 200);
});

test('sync endpoint is rate limited per user', async () => {
  const codes = [];
  for (let i = 0; i < 4; i++) codes.push((await req('/api/sync', { cookie: mine, method: 'POST' })).status);
  assert.deepEqual(codes, [202, 202, 202, 429]);
});

test('security headers are set and the server is not advertised', async () => {
  const res = await req('/');
  assert.ok(res.headers.get('content-security-policy').includes("script-src 'self'"));
  assert.equal(res.headers.get('x-powered-by'), null);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

test('login redirect carries state, and a bad state is refused', async () => {
  const res = await req('/auth/steam');
  assert.equal(res.status, 302);
  assert.match(res.headers.get('location'), /^https:\/\/steamcommunity\.com\/openid\/login\?/);
  assert.match(res.headers.get('set-cookie'), /gv_state=.*HttpOnly/);
  const bad = await req('/auth/steam/return?state=nope', { cookie: 'gv_state=other' });
  assert.equal(bad.headers.get('location'), '/?error=login');
});

// ---- OpenID assertion checks ----
const now = Date.parse('2026-12-11T03:00:00Z');
const assertion = (over = {}) => ({
  'openid.mode': 'id_res',
  'openid.op_endpoint': 'https://steamcommunity.com/openid/login',
  'openid.return_to': `${BASE}/auth/steam/return?state=s1`,
  'openid.claimed_id': `https://steamcommunity.com/openid/id/${ME}`,
  'openid.identity': `https://steamcommunity.com/openid/id/${ME}`,
  'openid.response_nonce': '2026-12-11T02:59:00Zabc',
  'openid.sig': 'sig', 'openid.signed': 'signed', 'openid.assoc_handle': 'h',
  ...over
});
const steamSays = (valid) => async () => new Response(`ns:http://specs.openid.net/auth/2.0\nis_valid:${valid}\n`);

test('valid assertion confirmed by Steam returns the SteamID', async () => {
  assert.equal(await verifyAssertion(assertion(), BASE, 's1', { fetchFn: steamSays(true), now }), ME);
});

test('assertions Steam rejects, or that fail local checks, return null', async () => {
  const opts = { fetchFn: steamSays(true), now };
  assert.equal(await verifyAssertion(assertion(), BASE, 's1', { fetchFn: steamSays(false), now }), null);
  assert.equal(await verifyAssertion(assertion({ 'openid.op_endpoint': 'https://evil.example/openid' }), BASE, 's1', opts), null);
  assert.equal(await verifyAssertion(assertion({ 'openid.return_to': 'https://evil.example/auth/steam/return?state=s1' }), BASE, 's1', opts), null);
  assert.equal(await verifyAssertion(assertion(), BASE, 'other-state', opts), null);
  assert.equal(await verifyAssertion(assertion({ 'openid.claimed_id': 'https://evil.example/openid/id/1' }), BASE, 's1', opts), null);
  assert.equal(await verifyAssertion(assertion({ 'openid.response_nonce': '2026-12-10T00:00:00Zold' }), BASE, 's1', opts), null);
});

test('login URL points back at our own return address', () => {
  const url = new URL(loginUrl(BASE, 's1'));
  assert.equal(url.searchParams.get('openid.return_to'), `${BASE}/auth/steam/return?state=s1`);
  assert.equal(url.searchParams.get('openid.realm'), BASE);
});

// ---- Invites, members and per-user keys ----
// Runs the real login route with a fake Steam answer, carrying any invite cookie.
async function login(steamId, extraCookie = '') {
  const start = await req('/auth/steam');
  const state = /gv_state=([^;]+)/.exec(start.headers.get('set-cookie'))[1];
  nextLogin = steamId;
  const res = await req(`/auth/steam/return?state=${state}`, { cookie: `gv_state=${state}${extraCookie ? '; ' + extraCookie : ''}` });
  const session = /gv_session=([^;]+)/.exec(res.headers.getSetCookie().join(';'))?.[1];
  return { location: res.headers.get('location'), cookie: session ? `gv_session=${session}` : null };
}
async function inviteCookieFor(url) {
  const res = await req(new URL(url).pathname);
  return { location: res.headers.get('location'), cookie: /gv_invite=([^;]+)/.exec(res.headers.get('set-cookie') || '')?.[0] };
}

test('admin routes are owner-only', async () => {
  assert.equal((await req('/api/admin/members', { cookie: friends })).status, 403);
  assert.equal((await req('/api/admin/invites', { cookie: friends, method: 'POST', body: {} })).status, 403);
  assert.equal((await req('/api/admin/members', { cookie: mine })).status, 200);
});

test('a stranger without an invite is refused', async () => {
  assert.equal((await login(STRANGER)).location, '/?error=not-allowed');
});

test('an invite link works exactly once', async () => {
  const inv = await (await req('/api/admin/invites', { cookie: mine, method: 'POST', body: { note: 'for newbie' } })).json();
  assert.match(inv.url, /^http:\/\/localhost:3999\/invite\/[A-Za-z0-9_-]{43}$/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM invites WHERE token_hash LIKE ?').get(`%${inv.url.split('/').pop()}%`).n, 0, 'token stored only as a hash');

  const landing = await inviteCookieFor(inv.url);
  assert.equal(landing.location, '/auth/steam');
  const first = await login(NEWBIE, landing.cookie);
  assert.equal(first.location, '/');
  assert.equal((await req('/api/me', { cookie: first.cookie })).status, 200);

  // Same link again, by someone else: refused at the link and at sign-in.
  assert.equal((await inviteCookieFor(inv.url)).location, '/?error=invite');
  assert.equal((await login(STRANGER, landing.cookie)).location, '/?error=not-allowed');
});

test('expired and revoked invites do not work', async () => {
  const inv = await (await req('/api/admin/invites', { cookie: mine, method: 'POST', body: {} })).json();
  db.prepare('UPDATE invites SET expires_at = 1 WHERE id = ?').run(inv.id);
  assert.equal((await inviteCookieFor(inv.url)).location, '/?error=invite');

  const inv2 = await (await req('/api/admin/invites', { cookie: mine, method: 'POST', body: {} })).json();
  const landing = await inviteCookieFor(inv2.url);
  assert.equal((await req(`/api/admin/invites/${inv2.id}`, { cookie: mine, method: 'DELETE' })).status, 200);
  assert.equal((await login(STRANGER, landing.cookie)).location, '/?error=not-allowed');
});

test('removing a member signs them out at once; purge deletes their data; owner cannot be removed', async () => {
  const s = session(NEWBIE, 'tok-newbie');
  db.prepare("INSERT INTO watchlist (steam_id, title, created_at) VALUES (?, 'Keep me', 1)").run(NEWBIE);
  assert.equal((await req(`/api/admin/members/${NEWBIE}`, { cookie: mine, method: 'DELETE' })).status, 200);
  assert.equal((await req('/api/me', { cookie: s })).status, 401);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM watchlist WHERE steam_id = ?').get(NEWBIE).n, 1, 'data kept without purge');

  assert.equal((await req('/api/admin/members', { cookie: mine, method: 'POST', body: { steamId: NEWBIE } })).status, 201);
  assert.equal((await req(`/api/admin/members/${NEWBIE}?purge=1`, { cookie: mine, method: 'DELETE' })).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM watchlist WHERE steam_id = ?').get(NEWBIE).n, 0);

  assert.equal((await req(`/api/admin/members/${ME}`, { cookie: mine, method: 'DELETE' })).status, 400);
  assert.equal((await req('/api/admin/members', { cookie: mine, method: 'POST', body: { steamId: '12345' } })).status, 400);
});

test('a user can save their own Steam key: checked, encrypted, never returned', async () => {
  assert.equal((await req('/api/me/api-key', { cookie: friends, method: 'PUT', body: { key: 'nope' } })).status, 400);
  assert.equal((await req('/api/me/api-key', { cookie: friends, method: 'PUT', body: { key: 'C'.repeat(32) } })).status, 400, 'Steam rejected it');
  assert.equal((await req('/api/me/api-key', { cookie: friends, method: 'PUT', body: { key: 'B'.repeat(32) } })).status, 200);

  const stored = db.prepare('SELECT api_key_enc FROM users WHERE steam_id = ?').get(FRIEND).api_key_enc;
  assert.ok(!stored.includes('B'.repeat(32)), 'not stored in plain text');
  assert.equal(decrypt(config.secretKey, stored, FRIEND), 'B'.repeat(32));

  const me2 = await (await req('/api/me', { cookie: friends })).json();
  assert.equal(me2.hasOwnKey, true);
  assert.ok(!JSON.stringify(me2).includes('B'.repeat(32)));

  usedKeys.length = 0;
  await req('/api/games/10', { cookie: friends });
  assert.ok(usedKeys.includes('B'.repeat(32)), 'Steam calls for this member use their own key');

  assert.equal((await req('/api/me/api-key', { cookie: friends, method: 'DELETE' })).status, 200);
  assert.equal((await (await req('/api/me', { cookie: friends })).json()).hasOwnKey, false);
});

test('an encrypted key cannot be read for another account or after tampering', () => {
  const enc = encrypt(config.secretKey, 'secret-key', FRIEND);
  assert.equal(decrypt(config.secretKey, enc, FRIEND), 'secret-key');
  assert.equal(decrypt(config.secretKey, enc, ME), null);
  assert.equal(decrypt(config.secretKey, enc.slice(0, -2) + 'AA', FRIEND), null);
  assert.equal(decrypt(Buffer.alloc(32), enc, FRIEND), null);
});

// ---- Play order lists ----
test('play order lists: create, add from library and watchlist, notes, order, ownership', async () => {
  assert.equal((await req('/api/lists', { cookie: mine, method: 'POST', body: { name: '  ' } })).status, 400);
  const { id } = await (await req('/api/lists', { cookie: mine, method: 'POST', body: { name: 'Stream schedule', description: 'December' } })).json();

  const w = await (await req('/api/watchlist', { cookie: mine, method: 'POST', body: { title: 'Ember Rising' } })).json();
  const a = await (await req(`/api/lists/${id}/items`, { cookie: mine, method: 'POST', body: { appid: 10 } })).json();
  const b = await (await req(`/api/lists/${id}/items`, { cookie: mine, method: 'POST', body: { watchId: w.id } })).json();

  // Can't add games you don't own, or someone else's watchlist entry.
  assert.equal((await req(`/api/lists/${id}/items`, { cookie: mine, method: 'POST', body: { appid: 999 } })).status, 404);
  const fw = await (await req('/api/watchlist', { cookie: friends, method: 'POST', body: { title: 'Friend only' } })).json();
  assert.equal((await req(`/api/lists/${id}/items`, { cookie: mine, method: 'POST', body: { watchId: fw.id } })).status, 404);

  // Notes, date and done, with validation.
  assert.equal((await req(`/api/lists/${id}/items/${a.id}`, { cookie: mine, method: 'PATCH', body: { private_note: 'sponsor deal', public_note: 'No-hit run!', planned_date: '2026-12-20', done: true } })).status, 200);
  assert.equal((await req(`/api/lists/${id}/items/${a.id}`, { cookie: mine, method: 'PATCH', body: { planned_date: 'tomorrow' } })).status, 400);
  assert.equal((await req(`/api/lists/${id}/items/${a.id}`, { cookie: mine, method: 'PATCH', body: { planned_date: '2026-13-45' } })).status, 400);
  assert.equal((await req(`/api/lists/${id}/items/${a.id}`, { cookie: mine, method: 'PATCH', body: { done: 'yes' } })).status, 400);
  assert.equal((await req(`/api/lists/${id}/items/${a.id}`, { cookie: mine, method: 'PATCH', body: { public_note: 'x'.repeat(501) } })).status, 400);

  // Reorder must include every entry exactly once.
  assert.equal((await req(`/api/lists/${id}/order`, { cookie: mine, method: 'PUT', body: { itemIds: [b.id] } })).status, 400);
  assert.equal((await req(`/api/lists/${id}/order`, { cookie: mine, method: 'PUT', body: { itemIds: [b.id, b.id] } })).status, 400);
  assert.equal((await req(`/api/lists/${id}/order`, { cookie: mine, method: 'PUT', body: { itemIds: [b.id, a.id] } })).status, 200);
  const list = await (await req(`/api/lists/${id}`, { cookie: mine })).json();
  assert.deepEqual(list.items.map((i) => i.title), ['Ember Rising', 'Game Ten']);

  // Another member can't see or touch it.
  for (const [path, method, body] of [[`/api/lists/${id}`, 'GET'], [`/api/lists/${id}`, 'PATCH', { name: 'x' }], [`/api/lists/${id}`, 'DELETE'],
    [`/api/lists/${id}/items/${a.id}`, 'PATCH', { public_note: 'x' }], [`/api/lists/${id}/order`, 'PUT', { itemIds: [a.id, b.id] }], [`/api/lists/${id}/share`, 'POST']]) {
    assert.equal((await req(path, { cookie: friends, method, body })).status, 404, `${method} ${path}`);
  }
  assert.equal((await (await req('/api/lists', { cookie: friends })).json()).length, 0);
});

test('play lists: only one list is shown on the Dashboard, and only your own', async () => {
  const one = (await (await req('/api/lists', { cookie: mine, method: 'POST', body: { name: 'Dash one' } })).json()).id;
  const two = (await (await req('/api/lists', { cookie: mine, method: 'POST', body: { name: 'Dash two' } })).json()).id;
  const shown = async () => (await (await req('/api/lists', { cookie: mine })).json()).filter((l) => l.on_dashboard).map((l) => l.id);
  assert.equal((await req(`/api/lists/${one}`, { cookie: mine, method: 'PATCH', body: { on_dashboard: true } })).status, 200);
  assert.deepEqual(await shown(), [one]);
  await req(`/api/lists/${two}`, { cookie: mine, method: 'PATCH', body: { on_dashboard: true } });
  assert.deepEqual(await shown(), [two]); // ticking one unticks the other
  assert.equal((await req(`/api/lists/${two}`, { cookie: mine, method: 'PATCH', body: { on_dashboard: 'yes' } })).status, 400);
  assert.equal((await req(`/api/lists/${two}`, { cookie: friends, method: 'PATCH', body: { on_dashboard: true } })).status, 404);
  await req(`/api/lists/${two}`, { cookie: mine, method: 'PATCH', body: { on_dashboard: false } });
  assert.deepEqual(await shown(), []);
});

test('shared list link: public, read-only, never shows private notes or SteamIDs', async () => {
  db.prepare("UPDATE users SET name = 'Parker' WHERE steam_id = ?").run(ME); // test users are otherwise named after their SteamID
  const { id } = await (await req('/api/lists', { cookie: mine, method: 'POST', body: { name: 'Public one' } })).json();
  const item = await (await req(`/api/lists/${id}/items`, { cookie: mine, method: 'POST', body: { appid: 10 } })).json();
  await req(`/api/lists/${id}/items/${item.id}`, { cookie: mine, method: 'PATCH', body: { private_note: 'SECRET sponsor terms', public_note: 'Viewers pick the build' } });

  const { shareUrl } = await (await req(`/api/lists/${id}/share`, { cookie: mine, method: 'POST' })).json();
  const token = shareUrl.split('/share/')[1];
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);

  const res = await req(`/api/share/${token}`); // no cookie
  assert.equal(res.status, 200);
  const body = await res.text();
  assert.ok(body.includes('Viewers pick the build'));
  assert.ok(!body.includes('SECRET'), 'private note never public');
  assert.ok(!body.includes(ME) && !body.includes('steam_id'), 'no SteamIDs');
  assert.equal(JSON.parse(body).owner, 'Parker');
  assert.equal(res.headers.get('cache-control'), 'no-store');

  // Public endpoint is read-only.
  assert.ok([401, 403, 404].includes((await req(`/api/share/${token}`, { method: 'POST', body: {} })).status), 'no writes through the share URL');

  // A new link kills the old one; turning sharing off kills it too.
  const { shareUrl: next } = await (await req(`/api/lists/${id}/share`, { cookie: mine, method: 'POST' })).json();
  assert.equal((await req(`/api/share/${token}`)).status, 404);
  const token2 = next.split('/share/')[1];
  assert.equal((await req(`/api/share/${token2}`)).status, 200);
  await req(`/api/lists/${id}/share`, { cookie: mine, method: 'DELETE' });
  assert.equal((await req(`/api/share/${token2}`)).status, 404);
  assert.equal((await req('/api/share/not-a-token')).status, 404);
});

test("a removed member's shared lists stop working", async () => {
  const s = session(NEWBIE, 'tok-newbie2');
  db.prepare('INSERT OR IGNORE INTO members (steam_id, added_at) VALUES (?, ?)').run(NEWBIE, Date.now());
  const { id } = await (await req('/api/lists', { cookie: s, method: 'POST', body: { name: 'Mine' } })).json();
  const { shareUrl } = await (await req(`/api/lists/${id}/share`, { cookie: s, method: 'POST' })).json();
  const token = shareUrl.split('/share/')[1];
  assert.equal((await req(`/api/share/${token}`)).status, 200);
  await req(`/api/admin/members/${NEWBIE}`, { cookie: mine, method: 'DELETE' });
  assert.equal((await req(`/api/share/${token}`)).status, 404);
});

test('sync skips a game whose achievements Steam fails on, keeping its old counts', async () => {
  const { createSync } = await import('../src/sync.js');
  const sdb = openDb(':memory:');
  sdb.prepare("INSERT INTO users (steam_id, name) VALUES (?, 'x')").run(ME);
  sdb.prepare("INSERT INTO games (steam_id, appid, name, ach_done, ach_total) VALUES (?, 2, 'Broken', 3, 9)").run(ME);
  const steam = {
    summary: async () => null,
    ownedGames: async () => [1, 2, 3].map((appid) => ({ appid, name: `G${appid}`, playtime_forever: 10, playtime_2weeks: 0, last_played: null })),
    achievements: async (id, appid) => {
      if (appid === 2) throw Object.assign(new Error('Steam API returned 500'), { status: 500 });
      return [{ achieved: 1 }, { achieved: 0 }];
    }
  };
  assert.deepEqual(await createSync(sdb, () => steam)(ME), { games: 3 });
  const rows = sdb.prepare('SELECT appid, ach_done, ach_total FROM games ORDER BY appid').all();
  assert.deepEqual(rows.map((r) => ({ ...r })), [
    { appid: 1, ach_done: 1, ach_total: 2 },
    { appid: 2, ach_done: 3, ach_total: 9 },
    { appid: 3, ach_done: 1, ach_total: 2 }
  ]);
  assert.ok(sdb.prepare('SELECT last_sync FROM users WHERE steam_id = ?').get(ME).last_sync, 'sync still finishes');
});

test('games API includes the review summary', async () => {
  db.prepare("INSERT INTO app_reviews (appid, review_desc, checked_at) VALUES (10, 'Mostly Positive', ?) ON CONFLICT(appid) DO UPDATE SET review_desc = excluded.review_desc").run(Date.now());
  const games = await (await req('/api/games', { cookie: mine })).json();
  assert.equal(games.find((g) => g.appid === 10).review_desc, 'Mostly Positive');
});

test("rating labels follow Steam's thresholds", async () => {
  const { ratingLabel } = await import('../src/reviews.js');
  assert.equal(ratingLabel(0, 0), 'No user reviews');
  assert.equal(ratingLabel(1, 0), '1 user review');
  assert.equal(ratingLabel(9, 0), '9 user reviews');
  assert.equal(ratingLabel(10, 0), 'Positive');
  assert.equal(ratingLabel(45, 5), 'Very Positive');
  assert.equal(ratingLabel(950, 50), 'Overwhelmingly Positive');
  assert.equal(ratingLabel(940, 60), 'Very Positive');
  assert.equal(ratingLabel(75, 25), 'Mostly Positive');
  assert.equal(ratingLabel(50, 50), 'Mixed');
  assert.equal(ratingLabel(30, 70), 'Mostly Negative');
  assert.equal(ratingLabel(1, 19), 'Negative');
  assert.equal(ratingLabel(10, 90), 'Very Negative');
  assert.equal(ratingLabel(10, 990), 'Overwhelmingly Negative');
});

test("review lookups use Steam's current reviews API, send no API key, and count the last 30 days", async () => {
  const { createSteamApi } = await import('../src/steam.js');
  const urls = [];
  const fetchFn = async (url) => {
    urls.push(url);
    const input = JSON.parse(new URL(url).searchParams.get('input_json'));
    const body = input.review_type === 1 ? { total_matching: 40 } : input.review_type === 2 ? { total_matching: 10 }
      : { query_summary: { review_score_desc: 'Very Positive', total_positive: 900, total_negative: 100 } };
    return new Response(JSON.stringify({ response: body }));
  };
  const steam = createSteamApi('K'.repeat(32), fetchFn);
  assert.deepEqual(await steam.allReviews(620), { desc: 'Very Positive', positive: 900, negative: 100 });
  const now = Date.parse('2026-12-12T12:00:00Z');
  assert.deepEqual(await steam.recentReviews(620, now), { positive: 40, negative: 10 });
  for (const u of urls) {
    assert.match(u, /^https:\/\/api\.steampowered\.com\/IUserReviewsService\/GetAppReviews\/v1\/\?input_json=/);
    assert.ok(!u.includes('KKKK') && !/[?&]key=/.test(u), 'no API key sent');
  }
  const recent = JSON.parse(new URL(urls[1]).searchParams.get('input_json'));
  assert.equal(recent.date_range_end - recent.date_range_start, 30 * 86400);
  assert.equal(recent.date_range_end, now / 1000);
});

test('game page shows recent and all-time reviews, cached per game', async () => {
  db.prepare('DELETE FROM app_reviews WHERE appid = 10').run();
  reviewCalls.all = reviewCalls.recent = 0;
  const g = await (await req('/api/games/10', { cookie: mine })).json();
  assert.deepEqual(g.reviews.all, { positive: 1800, negative: 200, label: 'Very Positive' });
  assert.deepEqual(g.reviews.recent, { positive: 30, negative: 20, label: 'Mixed' }, 'recent label computed from counts');
  await req('/api/games/10', { cookie: friends }); // a friend opening the same game uses the cache
  assert.deepEqual(reviewCalls, { all: 1, recent: 1 });

  // Recent counts go stale after 6 hours; the all-time rating is kept for 14 days.
  db.prepare('UPDATE app_reviews SET recent_checked_at = ? WHERE appid = 10').run(Date.now() - 7 * 3_600_000);
  await req('/api/games/10', { cookie: mine });
  assert.deepEqual(reviewCalls, { all: 1, recent: 2 });
});

// ---- Background review loading ----
function queueDb() {
  const qdb = openDb(':memory:');
  for (const id of [ME, FRIEND]) qdb.prepare("INSERT INTO users (steam_id, name) VALUES (?, 'x')").run(id);
  const add = qdb.prepare("INSERT INTO games (steam_id, appid, name) VALUES (?, ?, 'G')");
  for (const appid of [1, 2, 3, 4]) add.run(ME, appid);
  for (const appid of [3, 4, 5]) add.run(FRIEND, appid);
  return qdb;
}

test('review queue loads every missing rating, shares work between members, and reports progress', async () => {
  const qdb = queueDb();
  qdb.prepare("INSERT INTO app_reviews (appid, review_desc, total_positive, total_negative, checked_at) VALUES (1, 'Mixed', 5, 5, ?)").run(Date.now());
  const calls = [];
  const steam = { allReviews: async (appid) => { calls.push(appid); return { desc: 'Very Positive', positive: 90, negative: 10 }; } };
  const q = createReviewQueue(qdb, steam, { delayMs: 0 });

  assert.equal(q.enqueue(ME), 3, 'game 1 is fresh, so 2, 3 and 4 are queued');
  assert.equal(q.enqueue(FRIEND), 3);
  assert.equal(q.status(ME).total, 3);
  await q.idle();
  assert.deepEqual(calls.sort(), [2, 3, 4, 5], 'games owned by both members fetched once');
  assert.deepEqual(q.status(ME), { running: false, total: 3, done: 3, failed: 0 });
  assert.deepEqual(q.status(FRIEND), { running: false, total: 3, done: 3, failed: 0 });
  assert.equal(qdb.prepare('SELECT COUNT(*) AS n FROM app_reviews WHERE total_positive IS NOT NULL').get().n, 5);
  assert.equal(q.enqueue(ME), 0, 'nothing left to load');
});

test('review queue waits and retries when Steam rate limits, and skips games that keep failing', async () => {
  const qdb = queueDb();
  const tries = {};
  const steam = { allReviews: async (appid) => {
    tries[appid] = (tries[appid] || 0) + 1;
    if (appid === 1 && tries[1] === 1) throw Object.assign(new Error('429'), { status: 429 });
    if (appid === 2) throw Object.assign(new Error('500'), { status: 500 });
    return { desc: 'Positive', positive: 10, negative: 0 };
  } };
  const logged = [];
  const q = createReviewQueue(qdb, steam, { delayMs: 0, backoffMs: 1, log: (e) => logged.push(e) });
  q.enqueue(ME);
  await q.idle();
  assert.equal(tries[1], 2, 'retried after the rate limit');
  assert.equal(tries[2], 1, 'a server error is not hammered');
  assert.deepEqual(q.status(ME), { running: false, total: 4, done: 3, failed: 1 });
  assert.ok(logged.includes('reviews_rate_limited'));
  assert.equal(q.enqueue(ME), 1, 'the failed game can be retried later');
});

test('load-reviews endpoint queues missing ratings and shows progress on /api/me', async () => {
  db.prepare('DELETE FROM app_reviews').run();
  const res = await req('/api/reviews/load', { cookie: mine, method: 'POST' });
  assert.equal(res.status, 202);
  assert.ok((await res.json()).queued >= 1);
  await appQueue.idle();
  const me2 = await (await req('/api/me', { cookie: mine })).json();
  assert.equal(me2.reviews.running, false);
  assert.ok(me2.reviews.done >= 1);
  const games = await (await req('/api/games', { cookie: mine })).json();
  assert.ok(games.every((g) => g.review_checked === 1));
  assert.equal((await req('/api/reviews/load', { method: 'POST' })).status, 401, 'members only');
});

// ---- Privacy page and Delete my account ----
test('privacy settings are optional and length-checked; site info is public', async () => {
  const base = { STEAM_API_KEY: 'A'.repeat(32), BASE_URL: BASE, OWNER_STEAM_ID: ME, SECRET_KEY: SECRET };
  assert.equal(loadConfig(base).operatorContact, '');
  assert.equal(loadConfig({ ...base, HOSTED_IN: ' Canada ' }).hostedIn, 'Canada');
  assert.throws(() => loadConfig({ ...base, OPERATOR_CONTACT: 'x'.repeat(201) }), /OPERATOR_CONTACT/);
  const res = await req('/api/site-info'); // signed out
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(await res.json()).sort(), ['hostedIn', 'operatorContact', 'owner']);
});

test('a member can delete their own account and everything stored about them', async () => {
  const GONE = '76561198000000009';
  const s = session(GONE, 'tok-gone');
  db.prepare('INSERT OR IGNORE INTO members (steam_id, added_at) VALUES (?, ?)').run(GONE, Date.now());
  db.prepare("INSERT INTO games (steam_id, appid, name, notes) VALUES (?, 10, 'Game Ten', 'secret')").run(GONE);
  db.prepare("INSERT INTO watchlist (steam_id, title, created_at) VALUES (?, 'W', 1)").run(GONE);
  db.prepare("UPDATE users SET api_key_enc = 'v1:x' WHERE steam_id = ?").run(GONE);
  const { id } = await (await req('/api/lists', { cookie: s, method: 'POST', body: { name: 'L' } })).json();
  await req(`/api/lists/${id}/items`, { cookie: s, method: 'POST', body: { appid: 10 } });
  const { shareUrl } = await (await req(`/api/lists/${id}/share`, { cookie: s, method: 'POST' })).json();
  db.prepare("INSERT INTO invites (token_hash, created_by, created_at, expires_at, used_by, used_at) VALUES ('h-gone', ?, 1, 2, ?, 1)").run(ME, GONE);

  assert.equal((await req('/api/me', { cookie: s, method: 'DELETE', body: {} })).status, 400, 'needs confirmation');
  assert.equal((await req('/api/me', { cookie: s, method: 'DELETE', body: { confirm: 'DELETE' }, origin: 'https://evil.example' })).status, 403, 'CSRF-protected');
  const res = await req('/api/me', { cookie: s, method: 'DELETE', body: { confirm: 'DELETE' } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('set-cookie'), /gv_session=; Max-Age=0/);

  for (const table of ['users', 'members', 'sessions', 'games', 'watchlist', 'lists']) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE steam_id = ?`).get(GONE).n, 0, table);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM list_items WHERE list_id = ?').get(id).n, 0, 'list entries');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM invites WHERE used_by = ?').get(GONE).n, 0, 'used invite removed, not reopened');
  assert.equal((await req(`/api/share/${shareUrl.split('/share/')[1]}`)).status, 404, 'share link dead');
  assert.equal((await req('/api/me', { cookie: s })).status, 401, 'signed out');
  assert.equal((await req('/api/games', { cookie: mine })).status, 200, 'other members unaffected');
});

test('the owner cannot delete their own account', async () => {
  assert.equal((await req('/api/me', { cookie: mine, method: 'DELETE', body: { confirm: 'DELETE' } })).status, 400);
  assert.equal((await req('/api/me', { cookie: mine })).status, 200);
});

// ---- Members must bring their own Steam API key ----
test('a member without their own key cannot sync, and is told to add one; the owner uses the server key', async () => {
  db.prepare('UPDATE users SET api_key_enc = NULL WHERE steam_id = ?').run(FRIEND);
  const me2 = await (await req('/api/me', { cookie: friends })).json();
  assert.equal(me2.needsKey, true);
  const res = await req('/api/sync', { cookie: friends, method: 'POST' });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /Add your own Steam API key/);

  usedKeys.length = 0;
  const g = await (await req('/api/games/10', { cookie: friends })).json();
  assert.equal(g.needsKey, true);
  assert.deepEqual(g.achievements, [], 'no achievements fetched on anyone else\'s key');
  assert.deepEqual(usedKeys, []);

  assert.equal((await (await req('/api/me', { cookie: mine })).json()).needsKey, false, 'owner uses STEAM_API_KEY');
});

test('key policy: own key first, server key only for the owner, nothing for other members', () => {
  const kdb = openDb(':memory:');
  for (const id of [ME, FRIEND, NEWBIE]) kdb.prepare("INSERT INTO users (steam_id, name) VALUES (?, 'x')").run(id);
  kdb.prepare('UPDATE users SET api_key_enc = ? WHERE steam_id = ?').run(encrypt(config.secretKey, 'C'.repeat(32), FRIEND), FRIEND);
  kdb.prepare('UPDATE users SET api_key_enc = ? WHERE steam_id = ?').run(encrypt(config.secretKey, 'D'.repeat(32), ME), NEWBIE); // encrypted for someone else
  const steamFor = createSteamFor({ db: kdb, config, makeClient: (key) => ({ key }), serverClient: { key: 'server' } });
  assert.deepEqual(steamFor(ME), { key: 'server' });
  assert.deepEqual(steamFor(FRIEND), { key: 'C'.repeat(32) });
  assert.equal(steamFor(NEWBIE), null, 'a key that does not decrypt for this member is not used');
  assert.equal(steamFor(STRANGER), null);
});

test('sync refuses to run for a member without a key', async () => {
  const { createSync } = await import('../src/sync.js');
  const sdb = openDb(':memory:');
  await assert.rejects(createSync(sdb, () => null)(FRIEND), (err) => err.code === 'NO_KEY');
});

// ---- Steam wishlist ----
test('wishlist and store details use keyless Steam calls and parse prices, sales, release and reviews', async () => {
  const { createSteamApi } = await import('../src/steam.js');
  const urls = [];
  const fetchFn = async (url) => {
    urls.push(url);
    if (url.includes('GetWishlist')) return new Response(JSON.stringify({ response: { items: [{ appid: 620, priority: 0, date_added: 1700000000 }] } }));
    return new Response(JSON.stringify({ response: { store_items: [
      { appid: 620, name: 'Portal 2', is_free: false, release: { steam_release_date: 1303171200 },
        best_purchase_option: { final_price_in_cents: '199', original_price_in_cents: '999', discount_pct: 80, formatted_final_price: '$1.99', formatted_original_price: '$9.99' },
        reviews: { summary_filtered: { review_count: 300000, percent_positive: 98, review_score_label: 'Overwhelmingly Positive' } },
        assets: { asset_url_format: 'steam/apps/620/${FILENAME}?t=1790187113', header: 'header.jpg', library_capsule: 'library_600x900.jpg' } },
      { appid: 999, name: 'Soon', release: { is_coming_soon: true, coming_soon_display: 'Q1 2027' } },
      { appid: 5, name: 'Full price', best_purchase_option: { final_price_in_cents: '2999', formatted_final_price: '$29.99' } }
    ] } }));
  };
  const steam = createSteamApi('K'.repeat(32), fetchFn);
  assert.deepEqual(await steam.wishlist(ME), [{ appid: 620, priority: 0, date_added: 1700000000 }]);
  const items = await steam.storeItems([620, 999, 5], 'GB');
  assert.deepEqual(items[0], { appid: 620, name: 'Portal 2', is_free: 0, coming_soon: 0, release_date: 1303171200, release_display: null,
    price_cents: 199, original_cents: 999, discount_pct: 80, price_text: '$1.99', original_text: '$9.99',
    review_label: 'Overwhelmingly Positive', review_pct: 98, review_count: 300000,
    header_path: 'steam/apps/620/header.jpg?t=1790187113', capsule_path: 'steam/apps/620/library_600x900.jpg?t=1790187113' });
  assert.equal(items[1].coming_soon, 1);
  assert.equal(items[1].release_display, 'Q1 2027');
  assert.equal(items[1].price_cents, null, 'no price before release');
  assert.equal(items[2].original_cents, 2999, 'not on sale: original = final');
  for (const u of urls) assert.ok(!u.includes('KKKK') && !/[?&]key=/.test(u), 'no API key sent');
  const input = JSON.parse(new URL(urls[1]).searchParams.get('input_json'));
  assert.equal(input.context.country_code, 'GB');
  assert.equal(input.data_request.include_assets, true);
  assert.deepEqual(input.ids, [{ appid: 620 }, { appid: 999 }, { appid: 5 }]);
});

test('wishlist refresh: saves the list, batches store lookups by 100, caches, and keeps the old copy if Steam fails', async () => {
  const wdb = openDb(':memory:');
  wdb.prepare("INSERT INTO users (steam_id, name) VALUES (?, 'x')").run(ME);
  let fail = false;
  const batches = [];
  const steam = {
    wishlist: async () => { if (fail) throw new Error('down'); return Array.from({ length: 150 }, (_, i) => ({ appid: i + 1, priority: i, date_added: 1700000000 + i })); },
    storeItems: async (ids) => { batches.push(ids.length); return ids.map((appid) => ({ appid, name: `G${appid}`, is_free: 0, coming_soon: 0, release_date: null, release_display: null,
      price_cents: 100, original_cents: 100, discount_pct: 0, price_text: '$1.00', original_text: null, review_label: null, review_pct: null, review_count: null })); }
  };
  const w = createWishlist(wdb, steam);
  const t0 = Date.parse('2026-12-13T12:00:00Z');
  const first = await w.get(ME, { now: t0 });
  assert.equal(first.items.length, 150);
  assert.deepEqual(batches, [100, 50]);
  assert.equal(first.items.find((i) => i.appid === 7).name, 'G7');

  batches.length = 0;
  await w.get(ME, { now: t0 + 30 * 60_000 }); // within the hour: no Steam calls
  await w.get(ME, { now: t0 + 2 * 3_600_000 }); // wishlist re-read, store details still fresh (6 h)
  assert.deepEqual(batches, []);

  fail = true;
  const stale = await w.get(ME, { force: true, now: t0 + 3 * 3_600_000 });
  assert.equal(stale.items.length, 150, 'last saved copy kept');
  assert.match(stale.error, /last saved wishlist/);
});

test('wishlist API is per member, works without an API key, and refresh is rate limited', async () => {
  const mineList = await (await req('/api/wishlist', { cookie: mine })).json();
  assert.deepEqual(mineList.items.map((i) => i.appid).sort(), [10, 20]);
  assert.equal(mineList.items[0].price_text, '$9.99');
  assert.equal(mineList.country, 'US');

  db.prepare('UPDATE users SET api_key_enc = NULL WHERE steam_id = ?').run(FRIEND);
  const theirs = await req('/api/wishlist', { cookie: friends });
  assert.equal(theirs.status, 200, 'no API key needed');
  assert.deepEqual((await theirs.json()).items, [], 'never sees another member\'s wishlist');

  assert.equal((await req('/api/wishlist')).status, 401);
  const codes = [];
  for (let i = 0; i < 7; i++) codes.push((await req('/api/wishlist?refresh=1', { cookie: mine })).status);
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 200, 429]);
});

test('store country setting is validated', () => {
  const base = { STEAM_API_KEY: 'A'.repeat(32), BASE_URL: BASE, OWNER_STEAM_ID: ME, SECRET_KEY: SECRET };
  assert.equal(loadConfig(base).storeCountry, 'US');
  assert.equal(loadConfig({ ...base, STORE_COUNTRY: 'gb' }).storeCountry, 'GB');
  assert.throws(() => loadConfig({ ...base, STORE_COUNTRY: 'USA' }), /STORE_COUNTRY/);
});

// ---- Game art from Steam's hashed asset paths ----
test('asset paths: hashed and plain forms accepted, anything else rejected', async () => {
  const { assetPaths } = await import('../src/steam.js');
  const hash = 'a'.repeat(40);
  assert.deepEqual(assetPaths({ asset_url_format: `steam/apps/4115450/${hash}/\${FILENAME}?t=1`, header: 'header.jpg', library_capsule: 'library_capsule.jpg', library_capsule_2x: 'library_capsule_2x.jpg' }),
    { header_path: `steam/apps/4115450/${hash}/header.jpg?t=1`, capsule_path: `steam/apps/4115450/${hash}/library_capsule_2x.jpg?t=1` });
  assert.deepEqual(assetPaths({ asset_url_format: 'steam/apps/620/${FILENAME}', header: 'header.jpg' }), { header_path: 'steam/apps/620/header.jpg', capsule_path: null });
  for (const bad of [
    { asset_url_format: 'https://evil.example/${FILENAME}', header: 'header.jpg' },
    { asset_url_format: '//evil.example/steam/apps/1/${FILENAME}', header: 'header.jpg' },
    { asset_url_format: 'steam/apps/1/../../x/${FILENAME}', header: 'header.jpg' },
    { asset_url_format: 'steam/apps/1/${FILENAME}', header: '../header.jpg' },
    { asset_url_format: 'steam/apps/1/${FILENAME}', header: 'header.svg' },
    { asset_url_format: 'steam/apps/1/${FILENAME}', header: 'x.jpg?y=<script>' },
    null, {}
  ]) assert.equal(assetPaths(bad).header_path, null, JSON.stringify(bad));
});

test('library art: looked up 100 at a time, cached 30 days, games with no art retried', async () => {
  const { refreshLibraryArt } = await import('../src/art.js');
  const adb = openDb(':memory:');
  adb.prepare("INSERT INTO users (steam_id, name) VALUES (?, 'x')").run(ME);
  for (let appid = 1; appid <= 120; appid++) adb.prepare("INSERT INTO games (steam_id, appid, name) VALUES (?, ?, 'G')").run(ME, appid);
  const calls = [];
  const steam = { appArt: async (ids) => { calls.push(ids.length); return ids.filter((id) => id !== 7).map((appid) => ({ appid, header_path: `steam/apps/${appid}/header.jpg`, capsule_path: null })); } };
  const t0 = Date.parse('2026-12-13T12:00:00Z');
  await refreshLibraryArt(adb, steam, ME, t0);
  assert.deepEqual(calls, [100, 20]);
  assert.equal(adb.prepare('SELECT COUNT(*) AS n FROM app_art').get().n, 120);
  assert.equal(adb.prepare('SELECT header_path FROM app_art WHERE appid = 7').get().header_path, null, 'delisted: cached with no art');
  calls.length = 0;
  await refreshLibraryArt(adb, steam, ME, t0 + 10 * 86_400_000);
  assert.deepEqual(calls, [1], 'found art cached; only the game with no art is asked again');
  calls.length = 0;
  await refreshLibraryArt(adb, steam, ME, t0 + 31 * 86_400_000);
  assert.deepEqual(calls, [100, 20], 'refreshed after 30 days');
});

test('sync fetches library art, and an art failure never fails the sync', async () => {
  const { createSync } = await import('../src/sync.js');
  const sdb = openDb(':memory:');
  sdb.prepare("INSERT INTO users (steam_id, name) VALUES (?, 'x')").run(ME);
  const base = { summary: async () => null, achievements: async () => [],
    ownedGames: async () => [{ appid: 1, name: 'G1', playtime_forever: 0, playtime_2weeks: 0, last_played: null }] };
  await createSync(sdb, () => ({ ...base, appArt: async () => [{ appid: 1, header_path: 'steam/apps/1/header.jpg', capsule_path: null }] }))(ME);
  assert.equal(sdb.prepare('SELECT header_path FROM app_art WHERE appid = 1').get().header_path, 'steam/apps/1/header.jpg');
  sdb.prepare('DELETE FROM app_art').run();
  assert.deepEqual(await createSync(sdb, () => ({ ...base, appArt: async () => { throw new Error('down'); } }))(ME), { games: 1 });
});

test('games, game page and shared lists return art paths', async () => {
  db.prepare("INSERT INTO app_art (appid, header_path, capsule_path, checked_at) VALUES (10, 'steam/apps/10/header.jpg', 'steam/apps/10/library_600x900.jpg', 1) ON CONFLICT(appid) DO UPDATE SET header_path = excluded.header_path, capsule_path = excluded.capsule_path").run();
  const games = await (await req('/api/games', { cookie: mine })).json();
  assert.equal(games.find((g) => g.appid === 10).capsule_path, 'steam/apps/10/library_600x900.jpg');
  assert.equal((await (await req('/api/games/10', { cookie: mine })).json()).header_path, 'steam/apps/10/header.jpg');
  const { id } = await (await req('/api/lists', { cookie: mine, method: 'POST', body: { name: 'Art' } })).json();
  await req(`/api/lists/${id}/items`, { cookie: mine, method: 'POST', body: { appid: 10 } });
  const { shareUrl } = await (await req(`/api/lists/${id}/share`, { cookie: mine, method: 'POST' })).json();
  const shared = await (await req(`/api/share/${shareUrl.split('/share/')[1]}`)).json();
  assert.equal(shared.items[0].header_path, 'steam/apps/10/header.jpg');
});

// ---- 0.10.2: hash in the filename, retries, one-time cleanup, self-healing lookups ----
test('asset paths: the hash folder can be in the filename; two hash folders are rejected', async () => {
  const { assetPaths } = await import('../src/steam.js');
  const hash = 'f812eaeb20b761fe4ca614c29891d79bde98f2c2';
  assert.deepEqual(assetPaths({ asset_url_format: 'steam/apps/2384860/${FILENAME}?t=1760365403', header: `${hash}/header.jpg`, library_capsule: `${hash}/library_capsule.jpg` }),
    { header_path: `steam/apps/2384860/${hash}/header.jpg?t=1760365403`, capsule_path: `steam/apps/2384860/${hash}/library_capsule.jpg?t=1760365403` });
  assert.equal(assetPaths({ asset_url_format: `steam/apps/1/${hash}/\${FILENAME}`, header: `${hash}/header.jpg` }).header_path, null);
  assert.equal(assetPaths({ asset_url_format: 'steam/apps/1/${FILENAME}', header: 'nothex/header.jpg' }).header_path, null);
  assert.equal(assetPaths({ asset_url_format: 'steam/apps/825450/${FILENAME}', library_capsule: 'portrait.png' }).capsule_path, 'steam/apps/825450/portrait.png');
});

test('games with no art found are asked again after a day, not 30', async () => {
  const { refreshLibraryArt } = await import('../src/art.js');
  const adb = openDb(':memory:');
  adb.prepare("INSERT INTO users (steam_id, name) VALUES (?, 'x')").run(ME);
  adb.prepare("INSERT INTO games (steam_id, appid, name) VALUES (?, 1, 'G')").run(ME);
  let calls = 0;
  const steam = { appArt: async () => { calls++; return []; } };
  const t0 = Date.parse('2026-12-13T12:00:00Z');
  await refreshLibraryArt(adb, steam, ME, t0);
  await refreshLibraryArt(adb, steam, ME, t0 + 3_600_000);
  assert.equal(calls, 1);
  await refreshLibraryArt(adb, steam, ME, t0 + 25 * 3_600_000);
  assert.equal(calls, 2);
});

test('upgrading clears the "no art" entries 0.10.1 cached by mistake, once', async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const file = join(mkdtempSync(join(tmpdir(), 'gv-')), 'gv.db');
  const old = openDb(file);
  old.pragma('user_version = 0'); // as a 0.10.1 database
  old.prepare("INSERT INTO app_art (appid, checked_at) VALUES (1, 1)").run();
  old.prepare("INSERT INTO app_art (appid, header_path, checked_at) VALUES (2, 'steam/apps/2/header.jpg', 1)").run();
  old.close();
  const upgraded = openDb(file);
  assert.deepEqual(upgraded.prepare('SELECT appid FROM app_art').all().map((r) => r.appid), [2]);
  upgraded.prepare("INSERT INTO app_art (appid, checked_at) VALUES (3, 1)").run();
  upgraded.close();
  assert.equal(openDb(file).prepare('SELECT COUNT(*) AS n FROM app_art WHERE appid = 3').get().n, 1, 'runs only once');
});

test('opening the library looks up missing art (keyless), at most every 10 minutes', async () => {
  const ART = '76561198000000011';
  const s = session(ART, 'tok-art');
  db.prepare('INSERT OR IGNORE INTO members (steam_id, added_at) VALUES (?, ?)').run(ART, Date.now());
  db.prepare("INSERT INTO games (steam_id, appid, name) VALUES (?, 777, 'New Game')").run(ART);
  const games = await (await req('/api/games', { cookie: s })).json();
  assert.equal(games.find((g) => g.appid === 777).header_path, `steam/apps/777/${'c'.repeat(40)}/header.jpg`, 'shown on the same visit');
  db.prepare('DELETE FROM app_art WHERE appid = 777').run();
  const again = await (await req('/api/games', { cookie: s })).json();
  assert.equal(again.find((g) => g.appid === 777).header_path, null, 'throttled: no second lookup within 10 minutes');
});

test('wishlist refresh fills in missing art even when prices are still fresh, and Refresh retries "no art" games', async () => {
  const wdb = openDb(':memory:');
  wdb.prepare("INSERT INTO users (steam_id, name) VALUES (?, 'x')").run(ME);
  let artFor = () => null;
  const artCalls = [];
  const steam = {
    wishlist: async () => [{ appid: 1, priority: 0, date_added: 1 }, { appid: 2, priority: 1, date_added: 2 }],
    storeItems: async (ids) => ids.map((appid) => ({ appid, name: `G${appid}`, is_free: 0, coming_soon: 0, release_date: null, release_display: null,
      price_cents: 100, original_cents: 100, discount_pct: 0, price_text: '$1.00', original_text: null, review_label: null, review_pct: null, review_count: null,
      header_path: null, capsule_path: null })),
    appArt: async (ids) => { artCalls.push([...ids]); return ids.map((appid) => ({ appid, header_path: artFor(appid), capsule_path: null })); }
  };
  const w = createWishlist(wdb, steam);
  const t0 = Date.parse('2026-12-13T12:00:00Z');
  await w.get(ME, { now: t0 }); // store details had no art; lookup finds none yet either
  artCalls.length = 0;

  // Steam now has art. Prices are still fresh (under 6 h), so only the art lookup can fill it in.
  artFor = (appid) => `steam/apps/${appid}/header.jpg`;
  const plain = await w.get(ME, { force: false, now: t0 + 2 * 3_600_000 });
  assert.deepEqual(artCalls, [], 'automatic re-read waits a day before asking about no-art games again');
  assert.equal(plain.items[0].header_path, null);

  const refreshed = await w.get(ME, { force: true, now: t0 + 2 * 3_600_000 + 1 });
  assert.deepEqual(artCalls, [[1, 2]], 'Refresh asks again');
  assert.deepEqual(refreshed.items.map((i) => i.header_path).sort(), ['steam/apps/1/header.jpg', 'steam/apps/2/header.jpg']);
});

test('wishlist games whose art was cleared get it back on the next refresh', async () => {
  const wdb = openDb(':memory:');
  wdb.prepare("INSERT INTO users (steam_id, name) VALUES (?, 'x')").run(ME);
  const steam = {
    wishlist: async () => [{ appid: 5, priority: 0, date_added: 1 }],
    storeItems: async (ids) => ids.map((appid) => ({ appid, name: 'G', is_free: 0, coming_soon: 0, release_date: null, release_display: null, price_cents: 1,
      original_cents: 1, discount_pct: 0, price_text: '$0.01', original_text: null, review_label: null, review_pct: null, review_count: null, header_path: 'steam/apps/5/header.jpg', capsule_path: null })),
    appArt: async (ids) => ids.map((appid) => ({ appid, header_path: `steam/apps/${appid}/${'d'.repeat(40)}/header.jpg`, capsule_path: null }))
  };
  const w = createWishlist(wdb, steam);
  const t0 = Date.parse('2026-12-13T12:00:00Z');
  await w.get(ME, { now: t0 });
  wdb.prepare('DELETE FROM app_art').run(); // like the 0.10.2 cleanup
  const r = await w.get(ME, { force: true, now: t0 + 60_000 });
  assert.equal(r.items[0].header_path, `steam/apps/5/${'d'.repeat(40)}/header.jpg`);
});

// ---- Time to beat (IGDB) ----
function fakeIgdbFetch({ tokenStatus = 200, failFirst } = {}) {
  const calls = [];
  let tokens = 0;
  let failed = false;
  const fn = async (url, opts) => {
    calls.push({ url, body: String(opts.body), headers: opts.headers || {} });
    if (url.startsWith('https://id.twitch.tv')) {
      tokens++;
      return tokenStatus === 200 ? new Response(JSON.stringify({ access_token: `tok${tokens}`, expires_in: 5000000 })) : new Response('{}', { status: tokenStatus });
    }
    if (failFirst && !failed) { failed = true; return new Response('{}', { status: failFirst }); }
    if (url.endsWith('/external_games')) {
      return new Response(JSON.stringify([{ game: 100, uid: '620' }, { game: 200, uid: '730' }, { game: 999, uid: '12345' }]));
    }
    if (url.endsWith('/game_time_to_beats')) {
      return new Response(JSON.stringify([{ game_id: 100, hastily: 30600, normally: 47880, completely: 79200, count: 412 }]));
    }
    return new Response('[]');
  };
  return { fn, calls, tokens: () => tokens };
}

test('IGDB client: token, Steam id mapping, times in seconds, and only Steam app IDs sent', async () => {
  const { createIgdb } = await import('../src/igdb.js');
  const f = fakeIgdbFetch();
  const igdb = createIgdb({ clientId: 'c'.repeat(30), clientSecret: 's'.repeat(30), fetchFn: f.fn, gapMs: 0 });
  const out = await igdb.timeToBeat([620, 730, 1]);
  assert.deepEqual(out.get(620), { igdb_id: 100, main_s: 30600, extra_s: 47880, complete_s: 79200, submissions: 412 });
  assert.deepEqual(out.get(730), { igdb_id: 200, main_s: null, extra_s: null, complete_s: null, submissions: 0 }, 'on IGDB, no times yet');
  assert.equal(out.has(1), false);
  assert.equal(out.has(12345), false, 'ignores ids that were not asked for');

  const [tokenCall, linkCall, ttbCall] = f.calls;
  assert.match(tokenCall.url, /^https:\/\/id\.twitch\.tv\/oauth2\/token$/);
  assert.match(tokenCall.body, /grant_type=client_credentials/);
  assert.equal(linkCall.body, 'fields game,uid; where external_game_source = 1 & uid = ("620","730","1"); limit 500;');
  assert.equal(linkCall.headers['Client-ID'], 'c'.repeat(30));
  assert.equal(linkCall.headers.Authorization, 'Bearer tok1');
  assert.equal(ttbCall.body, 'fields game_id,hastily,normally,completely,count; where game_id = (100,200); limit 500;');

  await igdb.timeToBeat([620]);
  assert.equal(f.tokens(), 1, 'token reused until it expires');
});

test('IGDB client: refreshes the token on 401 and retries once on 429; bad credentials fail clearly', async () => {
  const { createIgdb } = await import('../src/igdb.js');
  for (const status of [401, 429]) {
    const f = fakeIgdbFetch({ failFirst: status });
    const igdb = createIgdb({ clientId: 'c'.repeat(30), clientSecret: 's'.repeat(30), fetchFn: f.fn, gapMs: 0 });
    assert.equal((await igdb.timeToBeat([620])).get(620).main_s, 30600, `recovers from ${status}`);
  }
  const bad = createIgdb({ clientId: 'c'.repeat(30), clientSecret: 's'.repeat(30), fetchFn: fakeIgdbFetch({ tokenStatus: 400 }).fn, gapMs: 0 });
  await assert.rejects(bad.timeToBeat([620]), (err) => err.code === 'IGDB_AUTH');
});

test('time-to-beat cache: found times kept 30 days, games without times retried weekly, skipped when not set up', async () => {
  const { refreshTimeToBeat } = await import('../src/ttb.js');
  const tdb = openDb(':memory:');
  const asked = [];
  const igdb = { timeToBeat: async (ids) => { asked.push([...ids]); return new Map([[1, { igdb_id: 9, main_s: 3600, extra_s: 7200, complete_s: 10800, submissions: 5 }]]); } };
  const t0 = Date.parse('2026-12-13T12:00:00Z');
  await refreshTimeToBeat(tdb, igdb, [1, 2], t0);
  assert.deepEqual(tdb.prepare('SELECT appid, main_s FROM time_to_beat ORDER BY appid').all().map((r) => ({ ...r })), [{ appid: 1, main_s: 3600 }, { appid: 2, main_s: null }]);
  await refreshTimeToBeat(tdb, igdb, [1, 2], t0 + 86_400_000);
  await refreshTimeToBeat(tdb, igdb, [1, 2], t0 + 8 * 86_400_000);
  await refreshTimeToBeat(tdb, igdb, [1, 2], t0 + 31 * 86_400_000);
  assert.deepEqual(asked, [[1, 2], [2], [1, 2]]);
  await refreshTimeToBeat(tdb, null, [3], t0); // no Twitch credentials: nothing happens
  assert.equal(tdb.prepare('SELECT COUNT(*) AS n FROM time_to_beat WHERE appid = 3').get().n, 0);
});

test('games API: IGDB times, your own times per field, time left, and validation', async () => {
  db.prepare(`INSERT INTO time_to_beat (appid, igdb_id, main_s, extra_s, complete_s, submissions, checked_at) VALUES (10, 1, 18000, 36000, 54000, 50, ?)
    ON CONFLICT(appid) DO UPDATE SET main_s = excluded.main_s, extra_s = excluded.extra_s, complete_s = excluded.complete_s, submissions = 50, checked_at = excluded.checked_at`).run(Date.now());
  db.prepare("UPDATE games SET playtime_forever = 120, status = 'Playing', ttb_main_min = NULL, ttb_extra_min = NULL, ttb_complete_min = NULL WHERE steam_id = ? AND appid = 10").run(ME);
  let g = await (await req('/api/games/10', { cookie: mine })).json();
  assert.deepEqual(g.ttb, { main_min: 300, extra_min: 600, complete_min: 900, main_source: 'igdb', extra_source: 'igdb', complete_source: 'igdb', submissions: 50, left_min: 180, over_min: 0 });

  assert.equal((await req('/api/games/10', { cookie: mine, method: 'PATCH', body: { ttb: { main: 1.5 } } })).status, 200);
  g = await (await req('/api/games/10', { cookie: mine })).json();
  assert.equal(g.ttb.main_min, 90);
  assert.equal(g.ttb.main_source, 'you');
  assert.equal(g.ttb.extra_source, 'igdb', 'other fields keep IGDB');
  assert.equal(g.ttb.left_min, 0);
  assert.equal(g.ttb.over_min, 30);

  const friendView = await (await req('/api/games/10', { cookie: friends })).json();
  assert.equal(friendView.ttb.main_source, 'igdb', 'your times are only yours');

  for (const bad of [{ main: 0 }, { main: -2 }, { main: 10001 }, { main: '5' }, { speedrun: 1 }, [1], 'x']) {
    assert.equal((await req('/api/games/10', { cookie: mine, method: 'PATCH', body: { ttb: bad } })).status, 400, JSON.stringify(bad));
  }
  assert.equal((await req('/api/games/10', { cookie: mine, method: 'PATCH', body: { ttb: { main: null } } })).status, 200);
  g = await (await req('/api/games/10', { cookie: mine })).json();
  assert.equal(g.ttb.main_source, 'igdb', 'null goes back to IGDB');

  const list = await (await req('/api/games', { cookie: mine })).json();
  const row = list.find((x) => x.appid === 10);
  assert.equal(row.ttb.main_min, 300);
  assert.equal('main_s' in row || 'ttb_main_min' in row, false, 'raw columns not exposed');
  assert.equal((await (await req('/api/me', { cookie: mine })).json()).timeToBeat, false, 'reports when IGDB is not set up');
});

test('Twitch settings: both or neither, and the right shape', () => {
  const base = { STEAM_API_KEY: 'A'.repeat(32), BASE_URL: BASE, OWNER_STEAM_ID: ME, SECRET_KEY: SECRET };
  assert.equal(loadConfig(base).twitch, null);
  assert.deepEqual(loadConfig({ ...base, TWITCH_CLIENT_ID: 'a'.repeat(30), TWITCH_CLIENT_SECRET: 'b'.repeat(30) }).twitch, { clientId: 'a'.repeat(30), clientSecret: 'b'.repeat(30) });
  assert.throws(() => loadConfig({ ...base, TWITCH_CLIENT_ID: 'a'.repeat(30) }), /both/);
  assert.throws(() => loadConfig({ ...base, TWITCH_CLIENT_ID: 'a b', TWITCH_CLIENT_SECRET: 'b'.repeat(30) }), /Twitch developer app/);
});

test('sync looks up time to beat when IGDB is set up, and its failure never fails the sync', async () => {
  const { createSync } = await import('../src/sync.js');
  const sdb = openDb(':memory:');
  sdb.prepare("INSERT INTO users (steam_id, name) VALUES (?, 'x')").run(ME);
  const steam = { summary: async () => null, achievements: async () => [], appArt: async () => [],
    ownedGames: async () => [{ appid: 1, name: 'G', playtime_forever: 0, playtime_2weeks: 0, last_played: null }] };
  await createSync(sdb, () => steam, { igdb: { timeToBeat: async () => new Map([[1, { igdb_id: 2, main_s: 60, extra_s: null, complete_s: null, submissions: 1 }]]) } })(ME);
  assert.equal(sdb.prepare('SELECT main_s FROM time_to_beat WHERE appid = 1').get().main_s, 60);
  const logged = [];
  sdb.prepare('DELETE FROM time_to_beat').run();
  assert.deepEqual(await createSync(sdb, () => steam, { igdb: { timeToBeat: async () => { throw new Error('igdb down'); } }, log: (e) => logged.push(e) })(ME), { games: 1 });
  assert.deepEqual(logged, ['ttb_lookup_failed']);
});
