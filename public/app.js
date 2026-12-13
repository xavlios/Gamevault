// Gamevault front end. All user and Steam data goes into the page as text nodes, never as HTML.
import { randomPick } from './next.js';
const view = document.getElementById('view');
const nav = document.querySelector('.nav');
let me = null;
let libraryFilter = 'All';
let librarySearch = '';

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

function svg(tag, attrs = {}, ...children) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined
  });
  if (res.status === 401) { me = null; render(); throw new Error('Signed out'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

const hours = (min) => `${(min / 60).toFixed(min >= 600 ? 0 : 1)} h`;
// Time left to beat the main story, as a short label.
function timeLeft(g) {
  const t = g.ttb || {};
  if (g.status === 'Finished') return 'Finished';
  if (t.left_min == null) return '\u2014';
  if (t.left_min > 0) return `~${hours(t.left_min)} left`;
  return t.over_min > 0 ? `${hours(t.over_min)} past it` : 'Done';
}
const pct = (g) => (g.ach_total ? Math.round((g.ach_done / g.ach_total) * 100) : null);
// Game art. Steam keeps newer games' images under hashed paths that the server looks up (header_path,
// capsule_path); the old appid-based addresses only work for older games, so they're the fallback.
const ASSET_BASE = 'https://shared.akamai.steamstatic.com/store_item_assets/';
const LEGACY = 'https://cdn.cloudflare.steamstatic.com/steam/apps/';
function artUrls(item, kind = 'header') {
  const urls = [];
  if (kind === 'capsule') {
    if (item.capsule_path) urls.push(ASSET_BASE + item.capsule_path);
    urls.push(`${LEGACY}${item.appid}/library_600x900.jpg`);
  }
  if (item.header_path) urls.push(ASSET_BASE + item.header_path);
  urls.push(`${LEGACY}${item.appid}/header.jpg`);
  return [...new Set(urls)];
}
// An <img> that tries each address in turn, then fades out to show the plain box behind it.
function artImg(item, kind, attrs = {}) {
  const urls = artUrls(item, kind);
  let i = 0;
  const img = h('img', { ...attrs, src: urls[0], alt: '', loading: 'lazy',
    onError: () => { if (++i < urls.length) img.src = urls[i]; else img.classList.add('art-missing'); } });
  return img;
}
const ago = (ms) => {
  if (!ms) return 'never';
  const m = Math.round((Date.now() - ms) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
const STATUSES = ['Backlog', 'Playing', 'Finished', 'Dropped'];

function show(...nodes) {
  view.replaceChildren(...nodes.flat().filter((n) => n != null && n !== false && n !== 0));
  view.focus({ preventScroll: true });
}

// ---------- Screens ----------
function loginScreen() {
  const err = new URLSearchParams(location.search).get('error');
  const msg = err === 'not-allowed' ? 'That Steam account is not on this server’s allow list. Ask the owner to add you.'
    : err === 'invite' ? 'That invite link is invalid, already used, or expired. Ask for a new one.'
    : err === 'login' ? 'Steam sign-in did not complete. Try again.' : null;
  show(h('div', { class: 'login' },
    h('div', { class: 'brand' }, 'Game', h('span', {}, 'vault')),
    h('h1', {}, 'Your games, all in one place'),
    h('p', { class: 'sub' }, 'Sign in with Steam to sync your library, playtime and achievements. Gamevault never sees your Steam password.'),
    msg && h('p', { class: 'notice', role: 'alert' }, msg),
    h('a', { class: 'btn', href: '/auth/steam', style: 'display:inline-flex;align-items:center' }, 'Sign in through Steam')));
}

async function libraryScreen() {
  const games = await api('/games');
  const withAch = games.filter((g) => g.ach_total);
  const achAll = withAch.reduce((a, g) => a + g.ach_total, 0);
  const achDone = withAch.reduce((a, g) => a + g.ach_done, 0);
  const total = games.reduce((a, g) => a + g.playtime_forever, 0);
  const recentMin = games.reduce((a, g) => a + g.playtime_2weeks, 0);

  const syncBtn = h('button', { class: 'btn', type: 'button', disabled: me.syncing || me.needsKey, onClick: syncNow }, me.syncing ? 'Syncing\u2026' : 'Sync now');
  const recent = games.filter((g) => g.playtime_2weeks > 0).slice(0, 3);

  show(
    h('div', { class: 'row' },
      h('div', {}, h('h1', {}, 'Dashboard'), h('div', { class: 'sub' }, `Last synced with Steam ${ago(me.lastSync)}`)),
      syncBtn),
    me.needsKey ? keyNotice() : me.syncError && h('p', { class: 'notice', role: 'alert' }, me.syncError),
    !games.length && !me.syncing && !me.syncError && !me.needsKey && h('p', { class: 'empty' }, 'Nothing here yet. Press Sync now to pull your Steam library.'),
    h('div', { class: 'grid' },
      stat('Games owned', games.length),
      stat('Total playtime', hours(total), `${hours(recentMin)} in the last 2 weeks`),
      stat('Achievements', achAll ? `${Math.round((achDone / achAll) * 100)}%` : '\u2014', `${achDone} of ${achAll} unlocked`),
      stat('Backlog', games.filter((g) => g.status === 'Backlog').length)),
    games.length > 0 && h('div', { class: 'grid dash-cards' }, statusDonut(games), reviewDonut(games), playNextPanel(games)),
    recent.length && h('section', {},
      h('h2', { style: 'font-size:20px;margin-bottom:14px' }, 'Continue playing'),
      h('div', { class: 'grid', style: '--min:260px' }, recent.map(gameCard))),
    games.length > 0 && h('a', { href: '#/games', class: 'btn ghost', style: 'display:inline-flex;align-items:center;align-self:flex-start' }, `See all ${games.length} ${games.length === 1 ? 'game' : 'games'} \u2192`));

  if (me.syncing || me.reviews?.running) pollSync();
}

// All games: its own tab, with a Grid (cover art) or List (table) view. The choice is remembered per browser.
const VIEW_KEY = 'gv_games_view';
const savedView = () => { try { return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid'; } catch { return 'grid'; } };
// Time to beat used for length: the main story, or main + extras when that's all there is (same as Time left).
const ttbTarget = (g) => g.ttb?.main_min ?? g.ttb?.extra_min ?? null;
// Minutes left, or null for games that are finished, past their time or have no time, so those sort last.
const minLeft = (g) => (g.status === 'Finished' || !g.ttb?.left_min ? null : g.ttb.left_min);
const GAME_SORTS = [
  ['recent', 'Recently played', null],
  ['name', 'Name (A to Z)', (a, b) => a.name.localeCompare(b.name)],
  ['playtime', 'Most played', (a, b) => (b.playtime_forever || 0) - (a.playtime_forever || 0)],
  ['short', 'Shortest to beat', (a, b) => by(ttbTarget)(a, b)],
  ['long', 'Longest to beat', (a, b) => by(ttbTarget, -1)(a, b)],
  ['left', 'Least time left', (a, b) => by(minLeft)(a, b)]
];
const GAME_LENGTHS = [
  ['any', 'Any length', () => true],
  ['short', 'Short (under 10 h)', (g) => ttbTarget(g) != null && ttbTarget(g) < 600],
  ['medium', 'Medium (10 to 30 h)', (g) => ttbTarget(g) >= 600 && ttbTarget(g) < 1800],
  ['long', 'Long (30 h or more)', (g) => ttbTarget(g) >= 1800],
  ['almost', 'Under 5 h left', (g) => minLeft(g) != null && minLeft(g) <= 300],
  ['unknown', 'No time to beat yet', (g) => ttbTarget(g) == null]
];
const GAME_SORT_KEY = 'gv_games_sort';
let gameLength = 'any';

async function gamesScreen() {
  const games = await api('/games');
  let view = savedView();
  let sort = 'recent';
  try { const saved = localStorage.getItem(GAME_SORT_KEY); if (GAME_SORTS.some(([v]) => v === saved)) sort = saved; } catch {}
  const out = h('div');
  const count = h('span', { class: 'sub', role: 'status' });
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Search games', 'aria-label': 'Search games', value: librarySearch,
    onInput: (e) => { librarySearch = e.target.value; fill(); } });

  function fill() {
    const q = librarySearch.trim().toLowerCase();
    const inLength = GAME_LENGTHS.find(([v]) => v === gameLength)[2];
    const compare = GAME_SORTS.find(([v]) => v === sort)[2];
    const rows = games.filter((g) => (libraryFilter === 'All' || g.status === libraryFilter) && inLength(g) && (!q || g.name.toLowerCase().includes(q)));
    if (compare) rows.sort(compare);
    count.textContent = `${rows.length} ${rows.length === 1 ? 'game' : 'games'}`;
    if (!rows.length) return out.replaceChildren(h('p', { class: 'empty' }, 'No games match.'));
    out.replaceChildren(view === 'grid'
      ? h('div', { class: 'cover-grid' }, rows.map((g) => coverTile(g, sort)))
      : h('div', { class: 'panel table-wrap', style: 'padding:0' }, h('table', {},
          h('thead', {}, h('tr', {}, ['Game', 'Status', 'Playtime', 'Main story', 'Time left', 'Achievements', 'Notes'].map((t) => h('th', { scope: 'col' }, t)))),
          h('tbody', {}, rows.map((g) => h('tr', {},
            h('td', {}, h('a', { href: `#/game/${g.appid}` }, g.name)),
            h('td', {}, h('span', { class: `status s-${g.status}` }, g.status)),
            h('td', {}, hours(g.playtime_forever)),
            h('td', {}, g.ttb?.main_min ? hours(g.ttb.main_min) : '\u2014'),
            h('td', {}, timeLeft(g)),
            h('td', {}, g.ach_total ? `${g.ach_done} / ${g.ach_total}` : '\u2014'),
            h('td', {}, g.notes ? (g.notes.length > 60 ? g.notes.slice(0, 60) + '\u2026' : g.notes) : '\u2014')))))));
  }

  const toggle = (group, attr) => (e) => group.querySelectorAll('button').forEach((b) => b.setAttribute(attr, String(b === e.currentTarget)));
  const pills = h('div', { class: 'pills', role: 'group', 'aria-label': 'Filter by status' },
    ['All', ...STATUSES].map((st) => h('button', { class: 'pill', type: 'button', 'aria-pressed': String(st === libraryFilter),
      onClick: (e) => { libraryFilter = st; toggle(pills, 'aria-pressed')(e); fill(); } }, st)));
  const views = h('div', { class: 'pills', role: 'group', 'aria-label': 'View' },
    [['grid', 'Grid'], ['list', 'List']].map(([v, label]) => h('button', { class: 'pill', type: 'button', 'aria-pressed': String(v === view),
      onClick: (e) => { view = v; try { localStorage.setItem(VIEW_KEY, v); } catch {} toggle(views, 'aria-pressed')(e); fill(); } }, label)));

  const sortSelect = h('select', { class: 'input', id: 'games-sort', onChange: (e) => { sort = e.target.value; try { localStorage.setItem(GAME_SORT_KEY, sort); } catch {} fill(); } },
    GAME_SORTS.map(([v, label]) => h('option', { value: v, selected: v === sort }, label)));
  const lengthSelect = h('select', { class: 'input', id: 'games-length', onChange: (e) => { gameLength = e.target.value; fill(); } },
    GAME_LENGTHS.map(([v, label]) => h('option', { value: v, selected: v === gameLength }, label)));

  fill();
  show(
    h('div', { class: 'row' }, h('div', {}, h('h1', {}, 'All games'), count), search),
    h('div', { class: 'row' }, pills, views),
    h('div', { class: 'row', style: 'justify-content:flex-start' },
      h('div', { class: 'row', style: 'justify-content:flex-start;gap:8px' }, h('label', { class: 'sub', for: 'games-sort' }, 'Sort by'), sortSelect),
      h('div', { class: 'row', style: 'justify-content:flex-start;gap:8px' }, h('label', { class: 'sub', for: 'games-length' }, 'Length'), lengthSelect)),
    out);
}

// Steam's tall library art, falling back to the wide header image for games that don't have it.
function coverTile(g, sort) {
  const p = pct(g);
  // When sorting by time to beat, show that time on the tile instead of playtime.
  const right = sort === 'left' ? timeLeft(g) : sort === 'short' || sort === 'long' ? (ttbTarget(g) ? `${hours(ttbTarget(g))} to beat` : '\u2014') : hours(g.playtime_forever);
  const img = artImg(g, 'capsule');
  return h('a', { class: 'tile', href: `#/game/${g.appid}` },
    h('div', { class: 'tile-art' }, img, g.status !== 'Backlog' && h('span', { class: `status s-${g.status} tile-badge` }, g.status)),
    h('div', { class: 'tile-title' }, g.name),
    h('div', { class: 'tile-meta' }, h('span', {}, p != null ? `${p}%` : '\u2014'), h('span', {}, right)));
}

// ---------- Dashboard donuts ----------
// Colors validated with the dataviz palette checker against the panel surface (#171C24).
const STATUS_COLORS = { Backlog: '#338ced', Playing: '#e76624', Finished: '#00a888', Dropped: '#d28e05' };
// Review sentiment is ordered, so it is a diverging scale: blue for positive (stronger = lighter on this dark surface),
// a neutral gray for Mixed, red for negative.
const REVIEW_BUCKETS = [
  ['Overwhelmingly Positive', '#84b9f3', ['Overwhelmingly Positive']],
  ['Very Positive', '#338ced', ['Very Positive']],
  ['Mostly Positive', '#1b64be', ['Positive', 'Mostly Positive']],
  ['Mixed', '#6b7280', ['Mixed']],
  ['Negative', '#eb6263', ['Mostly Negative', 'Negative', 'Very Negative', 'Overwhelmingly Negative']]
];
const POSITIVE = new Set(['Overwhelmingly Positive', 'Very Positive', 'Mostly Positive']);

// slices: [{ label, value, color }]. The legend doubles as the data table: every slice's count and share is written out.
function donut(title, slices, caption, footer = null) {
  const total = slices.reduce((a, s) => a + s.value, 0);
  const R = 60, W = 26, C = 2 * Math.PI * R, GAP = 2;
  let start = 0;
  const shown = slices.filter((s) => s.value > 0);
  const arcs = shown.map((s) => {
    const len = (s.value / total) * C;
    const arc = svg('circle', { class: 'donut-seg', cx: 80, cy: 80, r: R, fill: 'none', stroke: s.color, 'stroke-width': W,
      'stroke-dasharray': `${Math.max(len - (shown.length > 1 ? GAP : 0), 0.5)} ${C}`, 'stroke-dashoffset': -start,
      transform: 'rotate(-90 80 80)', tabindex: 0, 'aria-label': `${s.label}: ${s.value} (${Math.round((s.value / total) * 100)}%)` },
      svg('title', {}, `${s.label}: ${s.value} (${Math.round((s.value / total) * 100)}%)`));
    start += len;
    return arc;
  });
  const legend = h('ul', { class: 'donut-legend' }, slices.map((s) => h('li', {},
    h('span', { class: 'swatch', style: `background:${s.color}`, 'aria-hidden': 'true' }),
    h('span', { class: 'donut-label' }, s.label),
    h('span', { class: 'donut-value' }, total ? `${s.value} \u00b7 ${Math.round((s.value / total) * 100)}%` : '0'))));
  return h('section', { class: 'panel donut-panel' },
    h('h2', { class: 'donut-title' }, title),
    total
      ? h('div', { class: 'donut-body' },
          svg('svg', { viewBox: '0 0 160 160', width: 170, height: 170, role: 'img', 'aria-label': `${title}: ${slices.map((s) => `${s.label} ${s.value}`).join(', ')}` }, arcs),
          legend)
      : h('p', { class: 'empty' }, 'No data yet. It fills in as your library syncs.'),
    total > 0 && h('p', { class: 'donut-caption' }, caption),
    footer);
}

// Game page: how long to beat, with your playtime against each time, and your own times if you set them.
function ttbPanel(g) {
  const t = g.ttb || {};
  const panel = h('section', { class: 'panel ttb', style: 'display:flex;flex-direction:column;gap:14px' });
  const rows = [['Main story', 'main'], ['Main + extras', 'extra'], ['Completionist', 'complete']];
  const any = rows.some(([, k]) => t[`${k}_min`] != null);

  function view() {
    panel.replaceChildren(
      h('div', { class: 'row' }, h('h2', { style: 'font-size:16px' }, 'How long to beat'),
        h('button', { class: 'link', type: 'button', onClick: edit }, any ? 'Edit times' : 'Add your own times')),
      any
        ? h('div', { class: 'ttb-cols' }, rows.map(([label, k]) => {
            const min = t[`${k}_min`];
            const pctDone = min ? Math.min(100, Math.round(((g.playtime_forever || 0) / min) * 100)) : 0;
            return h('div', { class: 'ttb-col' },
              h('span', { class: 'ttb-label' }, label, t[`${k}_source`] === 'you' && h('span', { class: 'ttb-yours' }, 'yours')),
              h('strong', { class: 'ttb-value' }, min ? hours(min) : '\u2014'),
              min && h('div', { class: 'bar', role: 'progressbar', 'aria-label': `${label}: your playtime against the time to beat`, 'aria-valuenow': pctDone, 'aria-valuemin': 0, 'aria-valuemax': 100 },
                h('div', { style: `width:${pctDone}%` })));
          }))
        : h('p', { class: 'sub', style: 'margin:0' }, me.timeToBeat ? 'No time-to-beat data for this game yet.' : 'Time to beat isn\u2019t set up on this server yet.'),
      any && me.timeToBeat && h('p', { class: 'ttb-note' }, 'Bars show your playtime. Averages from ',
        h('a', { href: 'https://www.igdb.com', target: '_blank', rel: 'noopener noreferrer' }, 'IGDB'),
        t.submissions ? ` \u00b7 ${fmt(t.submissions)} submissions` : ''));
  }

  function edit() {
    const msg = h('p', { class: 'sub', role: 'status', style: 'margin:0' });
    const inputs = rows.map(([label, k]) => {
      const yours = t[`${k}_source`] === 'you' ? t[`${k}_min`] / 60 : null;
      const igdb = t[`${k}_source`] === 'igdb' ? t[`${k}_min`] / 60 : null;
      const input = h('input', { class: 'input', type: 'number', id: `ttb-${k}`, min: 0.1, max: 10000, step: 0.5, inputmode: 'decimal',
        value: yours != null ? Math.round(yours * 10) / 10 : '', placeholder: igdb != null ? `${Math.round(igdb * 10) / 10} (IGDB)` : 'Hours' });
      return [k, h('label', { class: 'field', for: `ttb-${k}` }, `${label} (hours)`, input), input];
    });
    const save = async (body) => {
      try { await api(`/games/${g.appid}`, { method: 'PATCH', body: { ttb: body } }); route(); }
      catch (err) { msg.textContent = err.message; }
    };
    panel.replaceChildren(
      h('h2', { style: 'font-size:16px' }, 'Your times to beat'),
      h('p', { class: 'sub', style: 'margin:0' }, 'Only you see these. Leave a box empty to use IGDB\u2019s time.'),
      h('form', { style: 'display:flex;flex-direction:column;gap:14px', onSubmit: (e) => {
        e.preventDefault();
        save(Object.fromEntries(inputs.map(([k, , input]) => [k, input.value === '' ? null : Number(input.value)])));
      } },
        h('div', { class: 'grid', style: '--min:180px;gap:12px' }, inputs.map(([, field]) => field)),
        h('div', { class: 'row', style: 'justify-content:flex-start' },
          h('button', { class: 'btn', type: 'submit' }, 'Save times'),
          h('button', { class: 'btn ghost', type: 'button', onClick: view }, 'Cancel'),
          rows.some(([, k]) => t[`${k}_source`] === 'you') && h('button', { class: 'link', type: 'button', onClick: () => save({ main: null, extra: null, complete: null }) }, 'Use IGDB\u2019s times'))),
      msg);
    panel.querySelector('input')?.focus();
  }

  view();
  return panel;
}

// Game page: Steam's recent (last 30 days) and all-time review ratings, with the positive/negative split.
const reviewColor = (label) => REVIEW_BUCKETS.find(([, , descs]) => descs.includes(label))?.[1] || '#6b7280';
const fmt = (n) => n.toLocaleString();

function reviewRow(title, hint, r) {
  const head = h('div', { class: 'review-head' }, h('strong', {}, title), h('span', { class: 'sub' }, hint));
  if (!r) return h('div', { class: 'review-row' }, head, h('div', { class: 'sub' }, 'Not available right now.'));
  const total = r.positive + r.negative;
  const pct = total ? Math.round((r.positive / total) * 100) : 0;
  return h('div', { class: 'review-row' }, head,
    h('div', { class: 'review-rating' },
      h('span', { class: 'swatch', style: `background:${reviewColor(r.label)}`, 'aria-hidden': 'true' }),
      h('span', { class: 'review-label' }, r.label),
      total >= 10 && h('span', { class: 'sub' }, `${pct}% of ${fmt(total)} reviews are positive`)),
    total > 0 && h('div', { class: 'split', role: 'img', 'aria-label': `${fmt(r.positive)} positive, ${fmt(r.negative)} negative` },
      r.positive > 0 && h('div', { class: 'split-pos', style: `flex:${r.positive}` }), r.negative > 0 && h('div', { class: 'split-neg', style: `flex:${r.negative}` })),
    total > 0 && h('div', { class: 'review-counts' },
      h('span', {}, h('span', { class: 'swatch', 'aria-hidden': 'true', style: 'background:#338ced' }), `${fmt(r.positive)} positive`),
      h('span', {}, h('span', { class: 'swatch', 'aria-hidden': 'true', style: 'background:#eb6263' }), `${fmt(r.negative)} negative`)));
}

function reviewsPanel(reviews) {
  if (!reviews) return null;
  return h('section', { class: 'panel', style: 'display:flex;flex-direction:column;gap:18px' },
    h('h2', { style: 'font-size:18px' }, 'Steam reviews'),
    h('div', { class: 'grid', style: '--min:300px;gap:24px' },
      reviewRow('Recent reviews', 'Last 30 days', reviews.recent),
      reviewRow('All reviews', 'All time', reviews.all)));
}

// Dashboard: a random game to play next from your Backlog and Playing games, then your chosen play list.
function pickDetail(g) {
  const t = g.ttb?.main_min ?? g.ttb?.extra_min;
  return [g.status, g.playtime_forever ? `${hours(g.playtime_forever)} played` : 'Not started', t ? `${hours(t)} to beat` : null, g.review_desc].filter(Boolean).join(' \u00b7 ');
}

function playNextPanel(games) {
  const random = h('div', { role: 'status' });
  let last = null;
  const roll = () => {
    const g = randomPick(games, last);
    last = g?.appid ?? null;
    random.replaceChildren(g
      ? h('div', { class: 'next-pick' }, h('a', { class: 'next-name', href: `#/game/${g.appid}` }, g.name), h('span', { class: 'sub' }, pickDetail(g)))
      : h('p', { class: 'sub', style: 'margin:0' }, 'Mark some games as Backlog or Playing to get a pick.'));
  };
  roll();
  return h('section', { class: 'panel donut-panel' },
    h('div', { class: 'row' }, h('h2', { class: 'donut-title' }, 'Play next'),
      last != null && h('button', { class: 'link', type: 'button', onClick: roll }, 'Pick again')),
    random,
    playListPart());
}

// Bottom of the Play next card: the next unfinished games on the list you ticked "Show on Dashboard" for.
function playListPart() {
  const part = h('div', { class: 'next-lists' }, h('p', { class: 'sub', style: 'margin:0' }, 'Loading your play list\u2026'));
  const note = (...text) => part.replaceChildren(h('h3', { class: 'donut-title' }, 'From your play list'), h('p', { class: 'sub', style: 'margin:0' }, ...text));
  (async () => {
    const chosen = (await api('/lists')).find((l) => l.on_dashboard);
    if (!chosen) return note('Tick \u201cShow on Dashboard\u201d on one of your ', h('a', { href: '#/lists' }, 'play lists'), ' to see its next games here.');
    const list = await api(`/lists/${chosen.id}`);
    const next = list.items.map((i, n) => ({ ...i, n: n + 1 })).filter((i) => !i.done).slice(0, 3);
    const done = list.items.filter((i) => i.done).length;
    part.replaceChildren(
      h('div', { class: 'row', style: 'gap:8px' }, h('h3', { class: 'donut-title' }, 'From your play list'), h('a', { href: `#/list/${list.id}`, style: 'font-size:12px' }, 'Open list')),
      h('div', { class: 'next-list-name' }, list.name, h('span', { class: 'sub', style: 'font-weight:400' }, ` \u00b7 ${done} of ${list.items.length} done`)),
      next.length
        ? h('ol', { class: 'next-list' }, next.map((i) => h('li', { class: 'next-row' },
            h('span', { class: 'next-kind', title: `Number ${i.n} on the list` }, `#${i.n}`),
            h('a', { class: 'next-name', href: i.appid ? `#/game/${i.appid}` : `#/list/${list.id}` }, i.title),
            h('span', { class: 'sub' }, [i.planned_date && `Planned ${i.planned_date}`, i.private_note || i.public_note].filter(Boolean).join(' \u00b7 ') || '\u00a0'))))
        : h('p', { class: 'sub', style: 'margin:0' }, list.items.length ? 'Everything on this list is done.' : 'This list is empty.'));
  })().catch((err) => note(err.message));
  return part;
}

function statusDonut(games) {
  const slices = STATUSES.map((st) => ({ label: st, color: STATUS_COLORS[st], value: games.filter((g) => g.status === st).length }));
  const backlog = slices.find((s) => s.label === 'Backlog').value;
  return donut('Status breakdown', slices, h('span', {}, h('strong', {}, backlog), ' in backlog'));
}

function reviewDonut(games) {
  const rated = games.filter((g) => g.review_desc);
  const slices = REVIEW_BUCKETS.map(([label, color, descs]) => ({ label, color, value: rated.filter((g) => descs.includes(g.review_desc)).length }));
  const counted = slices.reduce((a, s) => a + s.value, 0);
  const positive = slices.filter((s) => POSITIVE.has(s.label)).reduce((a, s) => a + s.value, 0);
  return donut('Review sentiment', slices, counted
    ? h('span', {}, h('strong', {}, `${Math.round((positive / counted) * 100)}%`), ' positive', h('span', { class: 'sub' }, ` \u00b7 Steam reviews for ${counted} of ${games.length} games`))
    : null, reviewLoader(games));
}

// Progress while ratings load in the background, or a button to load any still missing.
function reviewLoader(games) {
  const job = me.reviews || {};
  if (job.running) {
    const finished = job.done + job.failed;
    return h('div', { class: 'review-loader', role: 'status' },
      h('div', { class: 'sub' }, `Loading Steam reviews\u2026 ${finished} of ${job.total}`),
      progress(finished, job.total, 'Review ratings loaded'));
  }
  const missing = games.filter((g) => !g.review_checked).length;
  if (!missing) return null;
  const btn = h('button', { class: 'btn ghost', type: 'button', onClick: async () => {
    btn.disabled = true;
    try {
      me.reviews = await api('/reviews/load', { method: 'POST' });
      route();
      pollSync();
    } catch (err) { btn.disabled = false; btn.textContent = err.message; }
  } }, `Load reviews for ${missing} more ${missing === 1 ? 'game' : 'games'}`);
  return h('div', { class: 'review-loader' },
    btn, job.failed > 0 && h('div', { class: 'sub' }, `${job.failed} couldn\u2019t be loaded last time (Steam was busy). Try again in a few minutes.`));
}

function stat(label, value, hint) {
  return h('div', { class: 'panel stat' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), hint && h('div', { class: 'hint' }, hint));
}

function gameCard(g) {
  const p = pct(g);
  return h('a', { class: 'card', href: `#/game/${g.appid}` },
    artImg(g, 'header'),
    h('div', { class: 'body' },
      h('strong', { style: 'font-size:15px' }, g.name),
      h('div', { class: 'row', style: 'color:var(--soft)' }, h('span', {}, `${hours(g.playtime_forever)} played`), p != null && h('span', {}, `${g.ach_done}/${g.ach_total} achievements`)),
      p != null && h('div', { class: 'bar', role: 'progressbar', 'aria-valuenow': p, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': 'Achievements unlocked' }, h('div', { style: `width:${p}%` }))));
}

async function gameScreen(appid) {
  const g = await api(`/games/${encodeURIComponent(appid)}`);
  const p = pct(g);
  const statusSel = h('select', { class: 'input', id: 'status', onChange: async (e) => {
    await api(`/games/${g.appid}`, { method: 'PATCH', body: { status: e.target.value } }).catch((err) => alert(err.message));
  } }, STATUSES.map((s) => h('option', { value: s, selected: s === g.status }, s)));
  const notes = h('textarea', { class: 'input', id: 'notes', rows: 7, maxlength: 10000 });
  notes.value = g.notes;
  const saved = h('span', { class: 'sub', role: 'status' });
  const saveBtn = h('button', { class: 'btn', type: 'button', onClick: async () => {
    saveBtn.disabled = true;
    try { await api(`/games/${g.appid}`, { method: 'PATCH', body: { notes: notes.value } }); saved.textContent = 'Saved'; }
    catch (err) { saved.textContent = err.message; }
    finally { saveBtn.disabled = false; }
  } }, 'Save note');

  const hero = h('div', { class: 'hero' },
    h('div', { class: 'row', style: 'width:100%;align-items:flex-end' },
      h('div', {}, h('a', { href: '#/games', style: 'font-size:14px;color:#DDEDEA' }, '← All games'),
        h('h1', { style: 'font-size:36px;color:#fff;margin-top:8px' }, g.name),
        h('div', { style: 'color:#D2E4E1;font-size:14px' }, g.last_played ? `Last played ${new Date(g.last_played * 1000).toLocaleDateString()}` : 'Not played yet')),
      h('label', { class: 'field', for: 'status', style: 'color:#DDEDEA' }, 'Status', statusSel)));
  // Several layered backgrounds: whichever loads first from the top shows; missing ones are skipped.
  hero.style.backgroundImage = artUrls(g).map((u) => `url("${u}")`).join(', ');

  show(
    hero,
    h('div', { class: 'grid' },
      stat('Playtime', hours(g.playtime_forever)),
      stat('Last 2 weeks', hours(g.playtime_2weeks)),
      stat('Achievements', p != null ? `${p}%` : '—', g.ach_total ? `${g.ach_done} of ${g.ach_total}` : 'None for this game'),
      stat('Time left', timeLeft(g), g.ttb?.left_min != null && g.status !== 'Finished' ? 'to beat the main story' : null)),
    ttbPanel(g),
    reviewsPanel(g.reviews),
    h('div', { class: 'row', style: 'align-items:flex-start;gap:28px' },
      h('section', { class: 'panel', style: 'flex:999 1 480px;min-width:0' },
        h('h2', { style: 'font-size:18px;margin-bottom:14px' }, g.achievements.length ? 'Achievements, rarest first' : 'Achievements'),
        g.achievements.length
          ? h('div', { class: 'grid', style: '--min:260px;gap:10px' }, g.achievements.map((a) => h('div', { class: `ach${a.achieved ? '' : ' locked'}` },
              h('span', { class: 'dot', 'aria-hidden': 'true' }),
              h('div', { style: 'min-width:0' },
                h('div', { style: 'font-weight:600;color:#F4F6F8' }, a.name),
                h('div', { class: 'sub', style: 'font-size:12px' },
                  [a.achieved ? `Unlocked ${a.unlocked ? new Date(a.unlocked * 1000).toLocaleDateString() : ''}` : 'Locked',
                   a.percent != null ? `${a.percent.toFixed(1)}% of players` : null].filter(Boolean).join(' · '))))))
          : g.needsKey ? h('p', { class: 'empty' }, h('a', { href: '#/settings' }, 'Add your Steam API key'), ' to see your achievements.')
          : h('p', { class: 'empty' }, 'This game has no Steam achievements.')),
      h('aside', { style: 'flex:1 1 300px;display:flex;flex-direction:column;gap:20px' },
        h('section', { class: 'panel', style: 'display:flex;flex-direction:column;gap:12px' },
          h('h2', { style: 'font-size:18px' }, 'My notes'),
          h('label', { for: 'notes', class: 'sub' }, 'Private to you.'),
          notes, h('div', { class: 'row' }, saveBtn, saved)),
        g.friends.length > 0 && h('section', { class: 'panel' },
          h('h2', { style: 'font-size:18px;margin-bottom:12px' }, 'Friends who played'),
          g.friends.map((f) => h('div', { class: 'row', style: 'margin-top:8px' },
            h('span', {}, f.name),
            h('span', { style: 'color:var(--teal);font-size:13px' }, f.ach_total ? `${f.ach_done} / ${f.ach_total}` : hours(f.playtime_forever))))))));
}

async function watchlistScreen() {
  const items = await api('/watchlist');
  const err = h('p', { class: 'notice', role: 'alert', hidden: true });

  const form = h('form', { class: 'panel', style: 'display:flex;flex-direction:column;gap:14px', onSubmit: async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    try { await api('/watchlist', { method: 'POST', body: data }); route(); }
    catch (ex) { err.textContent = ex.message; err.hidden = false; }
  } },
    h('h2', { style: 'font-size:18px' }, 'Add a game'),
    h('div', { class: 'grid', style: '--min:200px;gap:12px' },
      field('Title', h('input', { class: 'input', name: 'title', required: true, maxlength: 200 })),
      field('Release date', h('input', { class: 'input', name: 'release_date', maxlength: 40, placeholder: 'e.g. Mar 2027 or TBA' })),
      field('Platforms', h('input', { class: 'input', name: 'platforms', maxlength: 120, placeholder: 'PC, PS5, Switch…' }))),
    field('Notes', h('textarea', { class: 'input', name: 'notes', rows: 3, maxlength: 10000 })),
    err,
    h('div', {}, h('button', { class: 'btn', type: 'submit' }, 'Add to watchlist')));

  show(
    h('div', {}, h('h1', {}, 'Watchlist'), h('div', { class: 'sub' }, 'Games you want to play, on Steam or not. Unreleased and other-platform games welcome.')),
    form,
    h('section', {},
      h('h2', { style: 'font-size:20px;margin-bottom:14px' }, `Tracking · ${items.length} ${items.length === 1 ? 'game' : 'games'}`),
      items.length ? h('div', { class: 'grid', style: '--min:280px' }, items.map(watchCard)) : h('p', { class: 'empty' }, 'Nothing on your watchlist yet.')));
}

function field(label, input) {
  const id = `f-${input.name}`;
  input.id = id;
  return h('label', { class: 'field', for: id }, label, input);
}

function watchCard(w) {
  const notes = h('textarea', { class: 'input', rows: 3, maxlength: 10000, 'aria-label': `Notes for ${w.title}` });
  notes.value = w.notes;
  const status = h('span', { class: 'sub', role: 'status' });
  return h('article', { class: 'card' },
    h('div', { class: 'body' },
      h('div', { class: 'row' }, h('h3', { style: 'font-size:17px' }, w.title), w.release_date && h('span', { class: 'status s-Playing' }, w.release_date)),
      w.platforms && h('div', { class: 'sub' }, w.platforms),
      notes,
      h('div', { class: 'row' },
        h('button', { class: 'btn ghost', type: 'button', onClick: async () => {
          try { await api(`/watchlist/${w.id}`, { method: 'PATCH', body: { notes: notes.value } }); status.textContent = 'Saved'; }
          catch (err) { status.textContent = err.message; }
        } }, 'Save note'),
        status,
        h('button', { class: 'link', type: 'button', onClick: async () => {
          if (!confirm(`Remove ${w.title} from your watchlist?`)) return;
          await api(`/watchlist/${w.id}`, { method: 'DELETE' }).then(route).catch((err) => alert(err.message));
        } }, 'Remove'))));
}

async function settingsScreen() {
  const msg = h('p', { class: 'sub', role: 'status' });
  const input = h('input', { class: 'input', id: 'apikey', type: 'password', autocomplete: 'off', spellcheck: 'false', maxlength: 64, placeholder: '32 letters and numbers' });
  const save = h('button', { class: 'btn', type: 'submit' }, me.hasOwnKey ? 'Replace key' : 'Save key');
  const form = h('form', { class: 'panel', style: 'display:flex;flex-direction:column;gap:14px;max-width:640px', onSubmit: async (e) => {
    e.preventDefault();
    save.disabled = true;
    msg.textContent = 'Checking the key with Steam\u2026';
    try {
      await api('/me/api-key', { method: 'PUT', body: { key: input.value } });
      const firstKey = me.needsKey;
      me = await api('/me');
      input.value = '';
      // First key added: pull their library straight away.
      if (firstKey) { await api('/sync', { method: 'POST' }).catch(() => {}); location.hash = '#/dashboard'; return; }
      settingsScreen();
    } catch (err) { msg.textContent = err.message; save.disabled = false; }
  } },
    h('h2', { style: 'font-size:18px' }, 'Your Steam API key'),
    h('p', { class: 'sub', style: 'margin:0' },
      me.hasOwnKey ? 'Your syncs use your own key. It is stored encrypted and never shown again.'
        : me.isOwner ? 'Your syncs use the server key from .env. Members must add their own key here before they can sync, so your key isn\u2019t shared.'
        : 'Gamevault needs your own Steam API key to sync your library and show achievements. Each member uses their own, so no one\u2019s key runs out.'),
    h('p', { class: 'sub', style: 'margin:0' }, 'Get one at ', h('a', { href: 'https://steamcommunity.com/dev/apikey', target: '_blank', rel: 'noopener noreferrer' }, 'steamcommunity.com/dev/apikey'), '. Only the server owner could ever read it, so only add it to a server you trust.'),
    h('label', { class: 'field', for: 'apikey' }, me.hasOwnKey ? 'New key' : 'API key', input),
    h('div', { class: 'row', style: 'justify-content:flex-start' }, save,
      me.hasOwnKey && h('button', { class: 'btn ghost', type: 'button', onClick: async () => {
        if (!confirm(me.isOwner ? 'Remove your key? Your syncs will use the server key from .env again.'
          : 'Remove your key? You won\u2019t be able to sync or see achievements until you add one again.')) return;
        try { await api('/me/api-key', { method: 'DELETE' }); me = await api('/me'); settingsScreen(); }
        catch (err) { msg.textContent = err.message; }
      } }, 'Remove my key')),
    msg);
  show(h('div', {}, h('h1', {}, 'Settings')), form, deleteAccountPanel());
}

// Shown to members who haven't added their own Steam API key yet.
function keyNotice() {
  return h('div', { class: 'notice', role: 'status', style: 'display:flex;flex-direction:column;gap:10px' },
    h('strong', {}, 'Add your Steam API key to get started'),
    h('span', {}, 'Each member uses their own free Steam API key, so syncs never share one key\u2019s limit. It takes about a minute: get a key at steamcommunity.com/dev/apikey, then paste it in Settings. Your library syncs as soon as you save it.'),
    h('div', {}, h('a', { class: 'btn', href: '#/settings', style: 'display:inline-flex;align-items:center' }, 'Add my API key')));
}

function deleteAccountPanel() {
  if (me.isOwner) {
    return h('section', { class: 'panel', style: 'max-width:640px' },
      h('h2', { style: 'font-size:18px;margin-bottom:8px' }, 'Delete account'),
      h('p', { class: 'sub', style: 'margin:0' }, 'You\u2019re the owner, so your account can\u2019t be deleted from here. To hand the server over, change OWNER_STEAM_ID in .env and restart.'));
  }
  const confirmInput = h('input', { class: 'input', id: 'delete-confirm', autocomplete: 'off', placeholder: 'DELETE' });
  const msg = h('p', { class: 'sub', role: 'status' });
  const btn = h('button', { class: 'btn', type: 'submit', style: 'background:#C24141;color:#fff' }, 'Delete my account');
  return h('form', { class: 'panel danger', style: 'display:flex;flex-direction:column;gap:12px;max-width:640px', onSubmit: async (e) => {
    e.preventDefault();
    if (confirmInput.value !== 'DELETE') { msg.textContent = 'Type DELETE in capitals to confirm.'; return; }
    btn.disabled = true;
    try {
      await api('/me', { method: 'DELETE', body: { confirm: 'DELETE' } });
      me = null;
      location.hash = '';
      render();
    } catch (err) { msg.textContent = err.message; btn.disabled = false; }
  } },
    h('h2', { style: 'font-size:18px' }, 'Delete my account'),
    h('p', { style: 'margin:0;color:var(--soft)' }, 'This permanently deletes your synced library, statuses, notes, Steam wishlist copy, watchlist, play lists (and their share links) and your saved API key, and signs you out everywhere. You\u2019ll need a new invite to come back. This cannot be undone.'),
    h('label', { class: 'field', for: 'delete-confirm' }, 'Type DELETE to confirm', confirmInput),
    h('div', {}, btn), msg);
}

// Public privacy page: what Gamevault stores, who sees it, and how to delete it. Works signed out.
async function privacyScreen() {
  const info = await fetch('/api/site-info').then((r) => r.json()).catch(() => ({}));
  const li = (...items) => h('ul', {}, items.map((t) => h('li', {}, t)));
  show(h('article', { class: 'prose' },
    !me && h('div', { class: 'brand', style: 'padding:0' }, 'Game', h('span', {}, 'vault')),
    h('h1', {}, 'Privacy'),
    h('p', {}, `This Gamevault server is run privately${info.owner ? ` by ${info.owner}` : ''} for invited members. It is not run by, affiliated with, or endorsed by Valve or Steam.`),
    h('h2', {}, 'What is stored'),
    li('Your SteamID, Steam display name and avatar link, from your public Steam profile.',
      'Your Steam library: games owned, playtime, last played dates and achievement counts. Gamevault only fetches it when you sign in, press Sync or open a game\u2019s page.',
      'What you add: game statuses, notes, your own times to beat, watchlist entries and play lists.',
      'Your Steam wishlist (which games, their order and when you added them), fetched when you open the Wishlist page. It needs your Steam profile\u2019s Game details to be public.',
      'Your own Steam API key, which members add in Settings to sync. It is encrypted and never shown again.',
      'Sign-in sessions, stored only as one-way hashes.',
      'Steam review ratings for games. These are about games, not people.',
      'Security logs (sign-in attempts, blocked requests, rate limits), which can include your IP address and SteamID.'),
    h('p', {}, 'Your Steam password never reaches Gamevault: you sign in on Steam\u2019s own site.'),
    h('h2', {}, 'Who can see it'),
    li('Your statuses, private notes, watchlist and play lists are visible only to you.',
      'Other members can see your display name and, on a game\u2019s page, your playtime and achievement count for that game if you\u2019ve played it.',
      'The server owner can see the member list, whether you saved your own API key (never the key itself), and the security logs. Because they run the server, they could technically access anything stored on it.',
      'If you share a play list, anyone with its link can see that list\u2019s games, order, dates, public notes and progress. Never your private notes. You can turn sharing off at any time.'),
    h('h2', {}, 'Other services'),
    li('Gamevault calls the Steam Web API to read your library, achievements and review ratings.',
      'If the server owner set it up, Gamevault asks IGDB (Twitch\u2019s game database) for time-to-beat averages. Only Steam game IDs are sent, never anything about you.',
      'Your browser loads game cover images and avatars from Steam\u2019s image servers, and fonts from Google Fonts. Those services see your IP address when they do.'),
    h('p', {}, 'Gamevault uses a single sign-in cookie and stores your All games view choice in your browser. There are no ads, analytics or tracking.'),
    h('h2', {}, 'Where it is stored'),
    h('p', {}, info.hostedIn ? `On the owner\u2019s server in ${info.hostedIn}.` : 'On the owner\u2019s own server. Ask them where it is located.'),
    h('h2', {}, 'Deleting your data'),
    h('p', {}, 'You can delete your account and everything stored about you at any time in Settings, under Delete my account. Security logs are kept by the server owner and are not part of that.'),
    h('h2', {}, 'Contact'),
    h('p', {}, info.operatorContact ? `Questions about your data: ${info.operatorContact}` : 'Questions about your data: contact the person who invited you or the server owner.'),
    !me && h('p', {}, h('a', { href: '#/' }, '\u2190 Back to sign in'))));
}

async function adminScreen() {
  const [members, invites] = await Promise.all([api('/admin/members'), api('/admin/invites')]);
  const msg = h('p', { class: 'sub', role: 'status' });
  const date = (ms) => (ms ? new Date(ms).toLocaleDateString() : '\u2014');
  const act = (fn) => async () => { try { await fn(); adminScreen(); } catch (err) { msg.textContent = err.message; } };

  const newLink = h('div');
  const note = h('input', { class: 'input', id: 'invite-note', maxlength: 100, placeholder: 'Who is it for? (optional)' });
  const inviteForm = h('form', { class: 'row', style: 'justify-content:flex-start;align-items:flex-end', onSubmit: async (e) => {
    e.preventDefault();
    try {
      const inv = await api('/admin/invites', { method: 'POST', body: { note: note.value } });
      const link = h('input', { class: 'input', readonly: true, value: inv.url, 'aria-label': 'Invite link', style: 'flex:1 1 320px' });
      newLink.replaceChildren(h('div', { class: 'notice', style: 'display:flex;flex-direction:column;gap:10px' },
        h('strong', {}, 'Copy this link now. It won\u2019t be shown again.'),
        h('div', { class: 'row' }, link, h('button', { class: 'btn', type: 'button', onClick: async (ev) => {
          await navigator.clipboard.writeText(inv.url).catch(() => link.select());
          ev.target.textContent = 'Copied';
        } }, 'Copy')),
        h('span', {}, `Works once, until ${date(inv.expiresAt)}.`)));
      note.value = '';
      fillInvites(await api('/admin/invites'));
    } catch (err) { msg.textContent = err.message; }
  } }, h('label', { class: 'field', for: 'invite-note', style: 'flex:1 1 240px' }, 'Note', note), h('button', { class: 'btn', type: 'submit' }, 'Create invite link'));

  const inviteBody = h('tbody');
  function fillInvites(list) {
    const now = Date.now();
    inviteBody.replaceChildren(...(list.length ? list.map((i) => h('tr', {},
      h('td', {}, i.note || '\u2014'),
      h('td', {}, date(i.created_at)),
      h('td', {}, i.used_by ? `Used by ${i.used_by_name || i.used_by}` : i.expires_at < now ? 'Expired' : `Open until ${date(i.expires_at)}`),
      h('td', {}, !i.used_by && h('button', { class: 'link', type: 'button', onClick: act(() => api(`/admin/invites/${i.id}`, { method: 'DELETE' })) }, i.expires_at < now ? 'Delete' : 'Revoke'))))
      : [h('tr', {}, h('td', { colspan: 4, class: 'empty' }, 'No invites yet.'))]));
  }
  fillInvites(invites);

  const addId = h('input', { class: 'input', id: 'add-id', inputmode: 'numeric', maxlength: 17, placeholder: '7656119…' });
  const addForm = h('form', { class: 'row', style: 'justify-content:flex-start;align-items:flex-end', onSubmit: async (e) => {
    e.preventDefault();
    await act(() => api('/admin/members', { method: 'POST', body: { steamId: addId.value } }))();
  } }, h('label', { class: 'field', for: 'add-id', style: 'flex:1 1 240px' }, 'Add by SteamID64', addId), h('button', { class: 'btn ghost', type: 'submit' }, 'Add member'));

  show(
    h('div', {}, h('h1', {}, 'Admin'), h('div', { class: 'sub' }, 'Only you see this page. Invite friends, or remove anyone if something goes wrong.')),
    msg,
    h('section', { class: 'panel', style: 'display:flex;flex-direction:column;gap:14px' }, h('h2', { style: 'font-size:18px' }, 'Invite a friend'), inviteForm, newLink,
      h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, ['Note', 'Created', 'Status', ''].map((t) => h('th', { scope: 'col' }, t)))), inviteBody))),
    h('section', { class: 'panel', style: 'display:flex;flex-direction:column;gap:14px' }, h('h2', { style: 'font-size:18px' }, `Members \u00b7 ${members.length}`), addForm,
      h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, ['Name', 'SteamID64', 'Joined', 'API key', ''].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, members.map((m) => h('tr', {},
          h('td', {}, m.name || 'Not signed in yet', m.is_owner && ' (you)'),
          h('td', {}, m.steam_id),
          h('td', {}, date(m.added_at)),
          h('td', {}, m.own_key ? 'Their own' : m.is_owner ? 'Server key' : 'Not added (can\u2019t sync)'),
          h('td', {}, !m.is_owner && h('div', { class: 'row', style: 'justify-content:flex-start' },
            h('button', { class: 'link', type: 'button', onClick: () => confirm(`Remove ${m.name || m.steam_id}? They are signed out now and can't sign in again. Their notes are kept in case you add them back.`)
              && act(() => api(`/admin/members/${m.steam_id}`, { method: 'DELETE' }))() }, 'Remove'),
            h('button', { class: 'link', type: 'button', style: 'color:#F09A9A', onClick: () => confirm(`Remove ${m.name || m.steam_id} AND permanently delete their library, notes and watchlist? This cannot be undone.`)
              && act(() => api(`/admin/members/${m.steam_id}?purge=1`, { method: 'DELETE' }))() }, 'Remove + delete data'))))))))));
}

// ---------- Steam wishlist ----------
const WISH_SORTS = [
  ['rank', 'Your rank'],
  ['added_new', 'Date added (newest)'],
  ['added_old', 'Date added (oldest)'],
  ['discount', 'Biggest discount'],
  ['price_low', 'Price (low to high)'],
  ['price_high', 'Price (high to low)'],
  ['release_new', 'Release date (newest)'],
  ['release_old', 'Release date (oldest)'],
  ['reviews', 'Review score'],
  ['name', 'Name (A to Z)']
];
const WISH_FILTERS = ['All', 'On sale', 'Released', 'Coming soon', 'Free'];
const WISH_SORT_KEY = 'gv_wishlist_sort';
let wishFilter = 'All';
let wishSearch = '';

// Missing values (no price yet, no release date, no reviews) always sort last, whichever direction.
const by = (get, dir = 1) => (a, b) => {
  const x = get(a), y = get(b);
  if (x == null && y == null) return 0;
  if (x == null) return 1;
  if (y == null) return -1;
  return typeof x === 'string' ? x.localeCompare(y) * dir : (x - y) * dir;
};
const priceOf = (w) => (w.is_free ? 0 : w.price_cents);
const WISH_COMPARE = {
  rank: by((w) => w.priority),
  added_new: by((w) => w.date_added, -1),
  added_old: by((w) => w.date_added),
  discount: (a, b) => (b.discount_pct || 0) - (a.discount_pct || 0) || by(priceOf)(a, b),
  price_low: by(priceOf),
  price_high: by(priceOf, -1),
  release_new: by((w) => w.release_date, -1),
  release_old: by((w) => w.release_date),
  reviews: (a, b) => by((w) => w.review_pct, -1)(a, b) || by((w) => w.review_count, -1)(a, b),
  name: by((w) => w.name || '')
};
const WISH_MATCH = {
  All: () => true,
  'On sale': (w) => w.discount_pct > 0,
  Released: (w) => !w.coming_soon,
  'Coming soon': (w) => w.coming_soon,
  Free: (w) => w.is_free
};

function releaseText(w) {
  if (w.coming_soon) return w.release_display || 'Coming soon';
  return w.release_date ? `Released ${new Date(w.release_date * 1000).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })}` : null;
}

function priceBlock(w) {
  if (w.is_free) return h('div', { class: 'wish-price' }, h('span', { class: 'wish-final' }, 'Free'));
  if (w.price_text == null) return h('div', { class: 'wish-price' }, h('span', { class: 'sub' }, w.coming_soon ? 'Not priced yet' : 'Price unavailable'));
  return h('div', { class: 'wish-price' },
    w.discount_pct > 0 && h('span', { class: 'wish-discount' }, `-${w.discount_pct}%`),
    h('div', { class: 'wish-amounts' },
      w.discount_pct > 0 && w.original_text && h('s', { class: 'sub' }, w.original_text),
      h('span', { class: 'wish-final' }, w.price_text)));
}

function wishRow(w, rank) {
  const name = w.name || `App ${w.appid}`;
  const reviews = w.review_label && [w.review_label, w.review_pct != null ? `${w.review_pct}%` : null, w.review_count ? `${fmt(w.review_count)} reviews` : null].filter(Boolean).join(' \u00b7 ');
  return h('li', { class: 'panel wish-row' },
    artImg(w, 'header', { class: 'wish-art' }),
    h('div', { class: 'wish-info' },
      h('a', { class: 'wish-name', href: `https://store.steampowered.com/app/${w.appid}/`, target: '_blank', rel: 'noopener noreferrer' }, name),
      h('div', { class: 'sub' }, [rank ? `#${rank} on your list` : null,
        w.date_added ? `Added ${new Date(w.date_added * 1000).toLocaleDateString()}` : null, releaseText(w)].filter(Boolean).join(' \u00b7 ')),
      reviews && h('div', { class: 'wish-reviews' }, h('span', { class: 'swatch', style: `background:${reviewColor(w.review_label)}`, 'aria-hidden': 'true' }), reviews)),
    priceBlock(w));
}

async function wishlistScreen({ force = false } = {}) {
  const data = await api(`/wishlist${force ? '?refresh=1' : ''}`);
  let sort = 'rank';
  try { const saved = localStorage.getItem(WISH_SORT_KEY); if (WISH_COMPARE[saved]) sort = saved; } catch {}
  const list = h('ol', { class: 'wish-list' });
  // Rank = position when sorted by Steam's priority, so it matches the order on your Steam wishlist page.
  const rankOf = new Map([...data.items].sort(WISH_COMPARE.rank).map((w, i) => [w.appid, i + 1]));
  const count = h('span', { class: 'sub', role: 'status' });

  function fill() {
    const q = wishSearch.trim().toLowerCase();
    const rows = data.items.filter((w) => WISH_MATCH[wishFilter](w) && (!q || (w.name || '').toLowerCase().includes(q))).sort(WISH_COMPARE[sort]);
    count.textContent = `${rows.length} of ${data.items.length} ${data.items.length === 1 ? 'game' : 'games'}`;
    list.replaceChildren(...(rows.length ? rows.map((w) => wishRow(w, rankOf.get(w.appid))) : [h('li', { class: 'empty' }, 'No games match.')]));
  }

  const sortSelect = h('select', { class: 'input', id: 'wish-sort', onChange: (e) => { sort = e.target.value; try { localStorage.setItem(WISH_SORT_KEY, sort); } catch {} fill(); } },
    WISH_SORTS.map(([v, label]) => h('option', { value: v, selected: v === sort }, label)));
  const pills = h('div', { class: 'pills', role: 'group', 'aria-label': 'Filter wishlist' },
    WISH_FILTERS.map((f) => h('button', { class: 'pill', type: 'button', 'aria-pressed': String(f === wishFilter),
      onClick: (e) => { wishFilter = f; pills.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === e.currentTarget))); fill(); } }, f)));
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Search wishlist', 'aria-label': 'Search wishlist', value: wishSearch,
    onInput: (e) => { wishSearch = e.target.value; fill(); } });
  const refreshBtn = h('button', { class: 'btn ghost', type: 'button', onClick: async () => {
    refreshBtn.disabled = true; refreshBtn.textContent = 'Refreshing\u2026';
    await wishlistScreen({ force: true }).catch((err) => { refreshBtn.disabled = false; refreshBtn.textContent = err.message; });
  } }, 'Refresh');

  const onSale = data.items.filter((w) => w.discount_pct > 0);
  const best = onSale.reduce((a, w) => (!a || w.discount_pct > a.discount_pct ? w : a), null);
  fill();
  show(
    h('div', { class: 'row' },
      h('div', {}, h('h1', {}, 'Wishlist'),
        h('div', { class: 'sub' }, `From your Steam wishlist \u00b7 updated ${ago(data.checkedAt)} \u00b7 ${data.country} store prices`)),
      refreshBtn),
    data.error && h('p', { class: 'notice', role: 'alert' }, data.error),
    data.items.length
      ? [h('div', { class: 'grid' },
          stat('Games', data.items.length),
          stat('On sale now', onSale.length),
          stat('Biggest discount', best ? `-${best.discount_pct}%` : '\u2014', best?.name),
          stat('Coming soon', data.items.filter((w) => w.coming_soon).length)),
        h('div', { class: 'row' }, h('div', { class: 'row', style: 'justify-content:flex-start' }, h('label', { class: 'sub', for: 'wish-sort' }, 'Sort by'), sortSelect), search),
        h('div', { class: 'row' }, pills, count),
        list]
      : !data.error && h('div', { class: 'notice', style: 'display:flex;flex-direction:column;gap:8px' },
          h('strong', {}, 'No wishlist games found'),
          h('span', {}, 'Either your Steam wishlist is empty, or your Steam profile\u2019s Game details are private (Steam treats both the same). To show it here, set Game details to Public in Steam\u2019s privacy settings, then press Refresh.')));
}

// ---------- Play order lists ----------
const progress = (done, total, label = 'Games played') => h('div', { class: 'bar', role: 'progressbar', 'aria-valuenow': done, 'aria-valuemin': 0, 'aria-valuemax': total, 'aria-label': label },
  h('div', { style: `width:${total ? Math.round((done / total) * 100) : 0}%` }));

async function listsScreen() {
  const lists = await api('/lists');
  const err = h('p', { class: 'notice', role: 'alert', hidden: true });
  const form = h('form', { class: 'panel', style: 'display:flex;flex-direction:column;gap:14px', onSubmit: async (e) => {
    e.preventDefault();
    try {
      const { id } = await api('/lists', { method: 'POST', body: Object.fromEntries(new FormData(form)) });
      location.hash = `#/list/${id}`;
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  } },
    h('h2', { style: 'font-size:18px' }, 'New list'),
    h('div', { class: 'grid', style: '--min:240px;gap:12px' },
      field('Name', h('input', { class: 'input', name: 'name', required: true, maxlength: 100, placeholder: 'e.g. December stream schedule' })),
      field('Description', h('input', { class: 'input', name: 'description', maxlength: 500, placeholder: 'Optional, shown on the share page' }))),
    err, h('div', {}, h('button', { class: 'btn', type: 'submit' }, 'Create list')));

  show(
    h('div', {}, h('h1', {}, 'Play lists'), h('div', { class: 'sub' }, 'Plan the order you\u2019ll play games in, like a stream schedule. Share a read-only link with viewers if you want.')),
    form,
    h('section', {},
      h('h2', { style: 'font-size:20px;margin-bottom:14px' }, `Your lists \u00b7 ${lists.length}`),
      lists.length ? h('div', { class: 'grid', style: '--min:280px' }, lists.map((l) => h('div', { class: 'card' },
        h('a', { class: 'body list-link', href: `#/list/${l.id}` },
          h('div', { class: 'row' }, h('h3', { style: 'font-size:17px' }, l.name), l.shared && h('span', { class: 'status s-Finished' }, 'Shared')),
          l.description && h('div', { class: 'sub' }, l.description),
          h('div', { style: 'color:var(--soft)' }, `${l.done} of ${l.total} played`),
          progress(l.done, l.total)),
        h('label', { class: 'dash-check' },
          h('input', { type: 'checkbox', checked: l.on_dashboard, onChange: async (e) => {
            // Only one list shows on the Dashboard: ticking this one unticks the others.
            try { await api(`/lists/${l.id}`, { method: 'PATCH', body: { on_dashboard: e.target.checked } }); route(); }
            catch (ex) { e.target.checked = !e.target.checked; err.textContent = ex.message; err.hidden = false; }
          } }),
          'Show on Dashboard'))))
        : h('p', { class: 'empty' }, 'No lists yet.')));
}

async function listScreen(id) {
  const [list, games, watch] = await Promise.all([api(`/lists/${id}`), api('/games'), api('/watchlist')]);
  const artById = new Map(games.map((g) => [g.appid, g]));
  const msg = h('p', { class: 'sub', role: 'status' });
  const fail = (err) => { msg.textContent = err.message; };
  const reload = () => listScreen(id).catch(fail);
  const save = (itemId, body) => api(`/lists/${id}/items/${itemId}`, { method: 'PATCH', body }).catch(fail);
  const saveOrder = (ids) => api(`/lists/${id}/order`, { method: 'PUT', body: { itemIds: ids } }).then(reload, fail);
  const done = list.items.filter((i) => i.done).length;

  // Name and description, saved when you leave the field.
  const name = h('input', { class: 'input', id: 'list-name', maxlength: 100, value: list.name, style: 'font:700 24px var(--head)',
    onChange: (e) => api(`/lists/${id}`, { method: 'PATCH', body: { name: e.target.value } }).catch(fail) });
  const desc = h('input', { class: 'input', id: 'list-desc', maxlength: 500, value: list.description, placeholder: 'Description (shown on the share page)', 'aria-label': 'Description',
    onChange: (e) => api(`/lists/${id}`, { method: 'PATCH', body: { description: e.target.value } }).catch(fail) });

  // Share panel
  const share = h('section', { class: 'panel', style: 'display:flex;flex-direction:column;gap:12px' },
    h('h2', { style: 'font-size:18px' }, 'Share with viewers'),
    list.shareUrl
      ? [h('p', { class: 'sub', style: 'margin:0' }, 'Anyone with this link can see the games, order, planned dates, public notes and progress. Never your private notes.'),
        h('div', { class: 'row' },
          h('input', { class: 'input', readonly: true, value: list.shareUrl, 'aria-label': 'Share link', style: 'flex:1 1 320px' }),
          h('button', { class: 'btn', type: 'button', onClick: (e) => navigator.clipboard.writeText(list.shareUrl).then(() => { e.target.textContent = 'Copied'; }) }, 'Copy'),
          h('a', { class: 'btn ghost', href: list.shareUrl, target: '_blank', rel: 'noopener', style: 'display:inline-flex;align-items:center' }, 'Open')),
        h('div', { class: 'row', style: 'justify-content:flex-start' },
          h('button', { class: 'link', type: 'button', onClick: () => confirm('Make a new link? The old one stops working.') && api(`/lists/${id}/share`, { method: 'POST' }).then(reload, fail) }, 'Make a new link'),
          h('button', { class: 'link', type: 'button', style: 'color:#F09A9A', onClick: () => api(`/lists/${id}/share`, { method: 'DELETE' }).then(reload, fail) }, 'Stop sharing'))]
      : [h('p', { class: 'sub', style: 'margin:0' }, 'Sharing is off. Turn it on to get a read-only link for viewers.'),
        h('div', {}, h('button', { class: 'btn ghost', type: 'button', onClick: () => api(`/lists/${id}/share`, { method: 'POST' }).then(reload, fail) }, 'Create share link'))]);

  // Add a game: search your library and watchlist.
  const pool = [...games.map((g) => ({ label: g.name, from: 'Library', body: { appid: g.appid } })),
    ...watch.map((w) => ({ label: w.title, from: 'Watchlist', body: { watchId: w.id } }))];
  const results = h('div', { style: 'display:flex;flex-direction:column;gap:6px' });
  const search = h('input', { class: 'input', id: 'add-search', type: 'search', placeholder: 'Search your library and watchlist', autocomplete: 'off',
    onInput: (e) => {
      const q = e.target.value.trim().toLowerCase();
      results.replaceChildren(...(q ? pool.filter((p) => p.label.toLowerCase().includes(q)).slice(0, 8).map((p) => h('div', { class: 'ach' },
        h('div', { style: 'flex:1;min-width:0' }, h('div', { style: 'font-weight:600' }, p.label), h('div', { class: 'sub', style: 'font-size:12px' }, p.from)),
        h('button', { class: 'btn', type: 'button', style: 'min-height:36px', onClick: () => api(`/lists/${id}/items`, { method: 'POST', body: p.body }).then(reload, fail) }, 'Add'))) : []));
    } });

  // Entries
  let dragId = null;
  const ids = list.items.map((i) => i.id);
  const move = (from, to) => { const next = [...ids]; next.splice(to, 0, next.splice(from, 1)[0]); saveOrder(next); };
  const rows = list.items.map((it, idx) => {
    const art = it.appid ? artImg(artById.get(it.appid) || { appid: it.appid }, 'header', { style: 'width:120px;aspect-ratio:460/215;object-fit:cover;border-radius:6px;background:#222935' })
      : h('div', { 'aria-hidden': 'true', style: 'width:120px;aspect-ratio:460/215;border-radius:6px;background:#222935;display:flex;align-items:center;justify-content:center;color:var(--muted);font-size:12px' }, 'Watchlist');
    return h('li', { class: 'panel', style: `display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start;padding:16px;${it.done ? 'opacity:.7' : ''}`,
      onDragover: (e) => e.preventDefault(),
      onDrop: (e) => { e.preventDefault(); if (dragId !== null && dragId !== it.id) move(ids.indexOf(dragId), idx); } },
      h('div', { draggable: 'true', title: 'Drag to reorder', style: 'display:flex;flex-direction:column;align-items:center;gap:4px;width:44px;cursor:grab',
        onDragstart: (e) => { dragId = it.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(it.id)); } },
        h('span', { style: 'font:700 22px var(--head)' }, idx + 1),
        h('button', { class: 'pill', type: 'button', 'aria-label': `Move ${it.title} up`, disabled: idx === 0, onClick: () => move(idx, idx - 1) }, '\u2191'),
        h('button', { class: 'pill', type: 'button', 'aria-label': `Move ${it.title} down`, disabled: idx === ids.length - 1, onClick: () => move(idx, idx + 1) }, '\u2193')),
      art,
      h('div', { style: 'flex:1 1 320px;min-width:0;display:flex;flex-direction:column;gap:10px' },
        h('div', { class: 'row' },
          h('strong', { style: 'font-size:16px' }, it.title),
          h('label', { style: 'display:flex;gap:8px;align-items:center;font-size:14px;color:var(--soft);min-height:44px' },
            h('input', { type: 'checkbox', checked: it.done, style: 'width:20px;height:20px', onChange: (e) => save(it.id, { done: e.target.checked }).then(reload) }), 'Played')),
        h('div', { class: 'grid', style: '--min:220px;gap:10px' },
          noteField(`Public note (viewers see this)`, it.public_note, 500, (v) => save(it.id, { public_note: v })),
          noteField('Private note (only you)', it.private_note, 5000, (v) => save(it.id, { private_note: v }))),
        h('div', { class: 'row', style: 'justify-content:flex-start;align-items:flex-end' },
          h('label', { class: 'field' }, 'Planned date', h('input', { class: 'input', type: 'date', value: it.planned_date, onChange: (e) => save(it.id, { planned_date: e.target.value }) })),
          h('button', { class: 'link', type: 'button', style: 'margin-left:auto', onClick: () => confirm(`Remove ${it.title} from this list?`) && api(`/lists/${id}/items/${it.id}`, { method: 'DELETE' }).then(reload, fail) }, 'Remove'))));
  });

  show(
    h('a', { href: '#/lists', style: 'font-size:14px' }, '\u2190 All lists'),
    h('div', { style: 'display:flex;flex-direction:column;gap:10px' },
      h('label', { class: 'sub', for: 'list-name' }, 'List name'), name, desc,
      h('div', { style: 'color:var(--soft)' }, `${done} of ${list.items.length} played`), progress(done, list.items.length)),
    msg,
    h('div', { class: 'row', style: 'align-items:flex-start;gap:28px' },
      h('section', { style: 'flex:999 1 520px;min-width:0;display:flex;flex-direction:column;gap:12px' },
        h('h2', { style: 'font-size:20px' }, 'Play order'),
        list.items.length ? h('ol', { style: 'list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:12px' }, rows)
          : h('p', { class: 'empty' }, 'No games yet. Add some from your library or watchlist.'),
        list.items.length > 1 && h('p', { class: 'sub' }, 'Drag entries to reorder, or use the arrow buttons.')),
      h('aside', { style: 'flex:1 1 300px;display:flex;flex-direction:column;gap:20px' },
        h('section', { class: 'panel', style: 'display:flex;flex-direction:column;gap:12px' },
          h('h2', { style: 'font-size:18px' }, 'Add a game'), h('label', { class: 'sub', for: 'add-search' }, 'Search'), search, results),
        share,
        h('button', { class: 'link', type: 'button', style: 'color:#F09A9A;align-self:flex-start', onClick: () => confirm(`Delete the list "${list.name}"? This cannot be undone.`)
          && api(`/lists/${id}`, { method: 'DELETE' }).then(() => { location.hash = '#/lists'; }, fail) }, 'Delete this list'))));
}

function noteField(label, value, max, onSave) {
  const t = h('textarea', { class: 'input', rows: 2, maxlength: max, onChange: (e) => onSave(e.target.value) });
  t.value = value;
  return h('label', { class: 'field' }, label, t);
}

// Public, read-only view of a shared list. Works without signing in.
async function shareScreen(token) {
  nav.hidden = true;
  const res = await fetch(`/api/share/${encodeURIComponent(token)}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return show(h('div', { class: 'login' }, h('h1', {}, 'List not available'), h('p', { class: 'sub' }, data.error || 'This link is not valid.')));
  const done = data.items.filter((i) => i.done).length;
  const next = data.items.findIndex((i) => !i.done);
  show(h('div', { style: 'max-width:860px;width:100%;margin:0 auto;display:flex;flex-direction:column;gap:20px' },
    h('div', { class: 'brand', style: 'padding:0' }, 'Game', h('span', {}, 'vault')),
    h('div', {}, h('h1', { style: 'font-size:34px' }, data.name), h('div', { class: 'sub' }, `${data.owner}\u2019s play order`)),
    data.description && h('p', { style: 'margin:0;color:var(--soft)' }, data.description),
    h('div', { style: 'color:var(--soft)' }, `${done} of ${data.items.length} played`), progress(done, data.items.length),
    h('ol', { style: 'list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:12px' }, data.items.map((it, idx) => h('li', { class: 'panel',
      style: `display:flex;gap:16px;align-items:center;padding:14px;${it.done ? 'opacity:.6' : ''}${idx === next ? ';border-color:var(--accent)' : ''}` },
      h('span', { style: 'font:700 22px var(--head);width:32px;text-align:center' }, idx + 1),
      it.appid ? artImg(it, 'header', { style: 'width:140px;aspect-ratio:460/215;object-fit:cover;border-radius:6px;background:#222935;flex:none' })
        : h('div', { 'aria-hidden': 'true', style: 'width:140px;aspect-ratio:460/215;border-radius:6px;background:#222935;flex:none' }),
      h('div', { style: 'flex:1;min-width:0;display:flex;flex-direction:column;gap:4px' },
        h('div', { class: 'row' }, h('strong', { style: 'font-size:16px' }, it.title),
          it.done ? h('span', { class: 'status s-Finished' }, 'Played') : idx === next ? h('span', { class: 'status s-Playing' }, 'Up next') : null),
        it.planned_date && h('div', { class: 'sub' }, new Date(`${it.planned_date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })),
        it.public_note && h('div', { style: 'color:var(--soft);font-size:14px' }, it.public_note)))))));
}

// ---------- Sync ----------
async function syncNow() {
  try { await api('/sync', { method: 'POST' }); me.syncing = true; route(); }
  catch (err) { alert(err.message); }
}

let polling = false;
async function pollSync() {
  if (polling) return;
  polling = true;
  while (me?.syncing || me?.reviews?.running) {
    await new Promise((r) => setTimeout(r, 4000));
    const wasSyncing = me.syncing;
    me = await api('/me').catch(() => null);
    // Keep the Dashboard charts filling in while review ratings load.
    if (me && !wasSyncing && /^(#\/(dashboard|library))?$/.test(location.hash)) route();
  }
  polling = false;
  if (me && /^(#\/(dashboard|library|games))?$/.test(location.hash)) route();
}

// ---------- Routing ----------
async function route() {
  const [, name, arg] = (location.hash || '#/dashboard').split('/');
  if (name === 'share' && arg) return shareScreen(arg).catch(() => show(h('p', { class: 'notice' }, 'Could not load this list.')));
  if (name === 'privacy') { nav.hidden = !me; return privacyScreen(); }
  nav.hidden = !me;
  if (!me) return loginScreen();
  nav.querySelectorAll('[data-route]').forEach((a) => a.toggleAttribute('aria-current', false));
  nav.querySelector(`[data-route="${name === 'list' ? 'lists' : name === 'game' ? 'games' : ['library', 'dashboard', undefined].includes(name) ? 'dashboard' : name}"]`)?.setAttribute('aria-current', 'page');
  try {
    if (name === 'watchlist') await watchlistScreen();
    else if (name === 'settings') await settingsScreen();
    else if (name === 'games') await gamesScreen();
    else if (name === 'wishlist') await wishlistScreen();
    else if (name === 'lists') await listsScreen();
    else if (name === 'list' && /^\d+$/.test(arg || '')) await listScreen(arg);
    else if (name === 'admin' && me.isOwner) await adminScreen();
    else if (name === 'game' && /^\d+$/.test(arg || '')) await gameScreen(arg);
    else await libraryScreen();
  } catch (err) {
    if (me) show(h('p', { class: 'notice', role: 'alert' }, err.message), h('a', { href: '#/dashboard' }, 'Back to dashboard'));
  }
}

async function render() {
  nav.hidden = !me;
  if (me) {
    nav.querySelector('.me-name').textContent = me.name;
    nav.querySelector('[data-route="admin"]').hidden = !me.isOwner;
    const img = nav.querySelector('.avatar');
    if (me.avatar) { img.src = me.avatar; img.hidden = false; }
  }
  await route();
}

document.getElementById('logout').addEventListener('click', async () => {
  await fetch('/auth/logout', { method: 'POST' });
  me = null;
  render();
});
window.addEventListener('hashchange', route);

// The menu's height leaves room for the pinned footer, whose height changes when its text wraps.
const footer = document.querySelector('.site-footer');
new ResizeObserver(() => document.documentElement.style.setProperty('--footer-h', `${footer.offsetHeight}px`)).observe(footer);

me = await fetch('/api/me').then((r) => (r.ok ? r.json() : null)).catch(() => null);
render();
