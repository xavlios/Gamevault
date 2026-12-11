import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { verifyAssertion, loginUrl } from '../src/steam.js';

const ME = '76561198000000001';
const FRIEND = '76561198000000002';
const BASE = 'http://localhost:3999';

const config = loadConfig({
  STEAM_API_KEY: 'A'.repeat(32), BASE_URL: BASE, ALLOWED_STEAM_IDS: `${ME},${FRIEND}`, PORT: '3999'
});
const db = openDb(':memory:');
const fakeSteam = {
  summary: async () => ({ name: 'x', avatar: null }),
  achievements: async () => [{ apiname: 'A1', name: 'First', achieved: 1, unlocktime: 1 }, { apiname: 'A2', name: 'Rare', achieved: 0 }],
  globalPercentages: async () => new Map([['A1', 80], ['A2', 2.5]])
};
let server;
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
  const app = createApp({ config, db, steam: fakeSteam, syncFn: async () => { syncCalls++; } });
  await new Promise((r) => { server = app.listen(3999, '127.0.0.1', r); });
  mine = session(ME, 'tok-me');
  friends = session(FRIEND, 'tok-friend');
  db.prepare("INSERT INTO games (steam_id, appid, name, playtime_forever) VALUES (?, 10, 'Game Ten', 120)").run(ME);
  db.prepare("INSERT INTO games (steam_id, appid, name, playtime_forever, ach_done, ach_total) VALUES (?, 10, 'Game Ten', 60, 1, 2)").run(FRIEND);
});
after(() => server.close());

test('config rejects bad or missing env vars', () => {
  assert.throws(() => loadConfig({}), /STEAM_API_KEY[\s\S]*BASE_URL[\s\S]*ALLOWED_STEAM_IDS/);
  assert.throws(() => loadConfig({ STEAM_API_KEY: 'A'.repeat(32), BASE_URL: BASE, ALLOWED_STEAM_IDS: '123' }), /SteamID64/);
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
