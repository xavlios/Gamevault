// Gamevault front end. All user and Steam data goes into the page as text nodes, never as HTML.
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
const pct = (g) => (g.ach_total ? Math.round((g.ach_done / g.ach_total) * 100) : null);
const cover = (appid) => `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/header.jpg`;
const ago = (ms) => {
  if (!ms) return 'never';
  const m = Math.round((Date.now() - ms) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
const STATUSES = ['Backlog', 'Playing', 'Finished', 'Dropped'];

function show(...nodes) {
  view.replaceChildren(...nodes);
  view.focus({ preventScroll: true });
}

// ---------- Screens ----------
function loginScreen() {
  const err = new URLSearchParams(location.search).get('error');
  const msg = err === 'not-allowed' ? 'That Steam account is not on this server’s allow list. Ask the owner to add you.'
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

  const syncBtn = h('button', { class: 'btn', type: 'button', disabled: me.syncing, onClick: syncNow }, me.syncing ? 'Syncing…' : 'Sync now');
  const tableBody = h('tbody');
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Search games', 'aria-label': 'Search games', value: librarySearch,
    onInput: (e) => { librarySearch = e.target.value; fillTable(); } });

  function fillTable() {
    const q = librarySearch.trim().toLowerCase();
    const rows = games.filter((g) => (libraryFilter === 'All' || g.status === libraryFilter) && (!q || g.name.toLowerCase().includes(q)));
    tableBody.replaceChildren(...(rows.length ? rows.map((g) => h('tr', {},
      h('td', {}, h('a', { href: `#/game/${g.appid}` }, g.name)),
      h('td', {}, h('span', { class: `status s-${g.status}` }, g.status)),
      h('td', {}, hours(g.playtime_forever)),
      h('td', {}, g.ach_total ? `${g.ach_done} / ${g.ach_total}` : '—'),
      h('td', {}, g.notes ? (g.notes.length > 60 ? g.notes.slice(0, 60) + '…' : g.notes) : '—')))
      : [h('tr', {}, h('td', { colspan: 5, class: 'empty' }, 'No games match.'))]));
  }

  const pills = h('div', { class: 'pills', role: 'group', 'aria-label': 'Filter by status' },
    ['All', ...STATUSES].map((s) => h('button', { class: 'pill', type: 'button', 'aria-pressed': String(s === libraryFilter),
      onClick: (e) => { libraryFilter = s; pills.querySelectorAll('.pill').forEach((p) => p.setAttribute('aria-pressed', String(p === e.currentTarget))); fillTable(); } }, s)));

  const recent = games.filter((g) => g.playtime_2weeks > 0).slice(0, 3);
  fillTable();

  show(
    h('div', { class: 'row' },
      h('div', {}, h('h1', {}, 'Your library'), h('div', { class: 'sub' }, `Last synced with Steam ${ago(me.lastSync)}`)),
      h('div', { class: 'row' }, search, syncBtn)),
    me.syncError && h('p', { class: 'notice', role: 'alert' }, me.syncError),
    !games.length && !me.syncing && !me.syncError && h('p', { class: 'empty' }, 'Nothing here yet. Press Sync now to pull your Steam library.'),
    h('div', { class: 'grid' },
      stat('Games owned', games.length),
      stat('Total playtime', hours(total), `${hours(recentMin)} in the last 2 weeks`),
      stat('Achievements', achAll ? `${Math.round((achDone / achAll) * 100)}%` : '—', `${achDone} of ${achAll} unlocked`),
      stat('Backlog', games.filter((g) => g.status === 'Backlog').length)),
    recent.length && h('section', {},
      h('h2', { style: 'font-size:20px;margin-bottom:14px' }, 'Continue playing'),
      h('div', { class: 'grid', style: '--min:260px' }, recent.map(gameCard))),
    h('section', {},
      h('div', { class: 'row', style: 'margin-bottom:14px' }, h('h2', { style: 'font-size:20px' }, 'All games'), pills),
      h('div', { class: 'panel table-wrap', style: 'padding:0' },
        h('table', {},
          h('thead', {}, h('tr', {}, ['Game', 'Status', 'Playtime', 'Achievements', 'Notes'].map((t) => h('th', { scope: 'col' }, t)))),
          tableBody))));

  if (me.syncing) pollSync();
}

function stat(label, value, hint) {
  return h('div', { class: 'panel stat' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), hint && h('div', { class: 'hint' }, hint));
}

function gameCard(g) {
  const p = pct(g);
  return h('a', { class: 'card', href: `#/game/${g.appid}` },
    h('img', { src: cover(g.appid), alt: '', loading: 'lazy' }),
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
      h('div', {}, h('a', { href: '#/library', style: 'font-size:14px;color:#DDEDEA' }, '← Back to library'),
        h('h1', { style: 'font-size:36px;color:#fff;margin-top:8px' }, g.name),
        h('div', { style: 'color:#D2E4E1;font-size:14px' }, g.last_played ? `Last played ${new Date(g.last_played * 1000).toLocaleDateString()}` : 'Not played yet')),
      h('label', { class: 'field', for: 'status', style: 'color:#DDEDEA' }, 'Status', statusSel)));
  hero.style.backgroundImage = `url("${cover(g.appid)}")`;

  show(
    hero,
    h('div', { class: 'grid' },
      stat('Playtime', hours(g.playtime_forever)),
      stat('Last 2 weeks', hours(g.playtime_2weeks)),
      stat('Achievements', p != null ? `${p}%` : '—', g.ach_total ? `${g.ach_done} of ${g.ach_total}` : 'None for this game')),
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

// ---------- Sync ----------
async function syncNow() {
  try { await api('/sync', { method: 'POST' }); me.syncing = true; route(); }
  catch (err) { alert(err.message); }
}

let polling = false;
async function pollSync() {
  if (polling) return;
  polling = true;
  while (me?.syncing) {
    await new Promise((r) => setTimeout(r, 4000));
    me = await api('/me').catch(() => null);
  }
  polling = false;
  if (me && location.hash.startsWith('#/library')) route();
}

// ---------- Routing ----------
async function route() {
  if (!me) return loginScreen();
  const [, name, arg] = (location.hash || '#/library').split('/');
  nav.querySelectorAll('[data-route]').forEach((a) => a.toggleAttribute('aria-current', false));
  nav.querySelector(`[data-route="${name === 'game' ? 'library' : name}"]`)?.setAttribute('aria-current', 'page');
  try {
    if (name === 'watchlist') await watchlistScreen();
    else if (name === 'game' && /^\d+$/.test(arg || '')) await gameScreen(arg);
    else await libraryScreen();
  } catch (err) {
    if (me) show(h('p', { class: 'notice', role: 'alert' }, err.message), h('a', { href: '#/library' }, 'Back to library'));
  }
}

async function render() {
  nav.hidden = !me;
  if (me) {
    nav.querySelector('.me-name').textContent = me.name;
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

me = await fetch('/api/me').then((r) => (r.ok ? r.json() : null)).catch(() => null);
render();
