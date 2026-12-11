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
  view.replaceChildren(...nodes.filter((n) => n != null && n !== false && n !== 0));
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
      me.hasOwnKey = true;
      input.value = '';
      settingsScreen();
    } catch (err) { msg.textContent = err.message; save.disabled = false; }
  } },
    h('h2', { style: 'font-size:18px' }, 'Your Steam API key'),
    h('p', { class: 'sub', style: 'margin:0' },
      me.hasOwnKey ? 'Your syncs use your own key. It is stored encrypted and never shown again.'
        : me.isOwner ? 'Your syncs use the server key from .env. Friends can add their own here so their syncs use their key.'
        : 'Your syncs currently use the server owner\u2019s key. Add your own so they use yours instead.'),
    h('p', { class: 'sub', style: 'margin:0' }, 'Get one at ', h('a', { href: 'https://steamcommunity.com/dev/apikey', target: '_blank', rel: 'noopener noreferrer' }, 'steamcommunity.com/dev/apikey'), '. Only the server owner could ever read it, so only add it to a server you trust.'),
    h('label', { class: 'field', for: 'apikey' }, me.hasOwnKey ? 'New key' : 'API key', input),
    h('div', { class: 'row', style: 'justify-content:flex-start' }, save,
      me.hasOwnKey && h('button', { class: 'btn ghost', type: 'button', onClick: async () => {
        if (!confirm('Remove your key? Syncs will use the server owner\u2019s key again.')) return;
        try { await api('/me/api-key', { method: 'DELETE' }); me.hasOwnKey = false; settingsScreen(); }
        catch (err) { msg.textContent = err.message; }
      } }, 'Remove my key')),
    msg);
  show(h('div', {}, h('h1', {}, 'Settings')), form);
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
          h('td', {}, m.own_key ? 'Their own' : 'Server key'),
          h('td', {}, !m.is_owner && h('div', { class: 'row', style: 'justify-content:flex-start' },
            h('button', { class: 'link', type: 'button', onClick: () => confirm(`Remove ${m.name || m.steam_id}? They are signed out now and can't sign in again. Their notes are kept in case you add them back.`)
              && act(() => api(`/admin/members/${m.steam_id}`, { method: 'DELETE' }))() }, 'Remove'),
            h('button', { class: 'link', type: 'button', style: 'color:#F09A9A', onClick: () => confirm(`Remove ${m.name || m.steam_id} AND permanently delete their library, notes and watchlist? This cannot be undone.`)
              && act(() => api(`/admin/members/${m.steam_id}?purge=1`, { method: 'DELETE' }))() }, 'Remove + delete data'))))))))));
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
    else if (name === 'settings') await settingsScreen();
    else if (name === 'admin' && me.isOwner) await adminScreen();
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

me = await fetch('/api/me').then((r) => (r.ok ? r.json() : null)).catch(() => null);
render();
