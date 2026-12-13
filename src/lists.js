// Play order lists: ordered games with private and public notes, plus an optional read-only share link.
import { randomBytes } from 'node:crypto';

const MAX_LISTS = 100;
const MAX_ITEMS = 500;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function registerLists({ app, api, db, config, text, httpError, log, shareLimiter }) {
  const idOf = (value, what) => {
    if (!/^\d{1,12}$/.test(String(value))) throw httpError(400, `Bad ${what} id`);
    return Number(value);
  };
  const shareUrl = (token) => (token ? `${config.baseUrl}/#/share/${token}` : null);

  // Every list route goes through this, so nobody can read or change another member's list.
  function ownList(req) {
    const list = db.prepare('SELECT * FROM lists WHERE id = ? AND steam_id = ?').get(idOf(req.params.id, 'list'), req.user.steam_id);
    if (!list) throw httpError(404, 'List not found');
    return list;
  }
  const items = (listId) => db.prepare(`SELECT id, position, title, appid, watch_id, private_note, public_note, planned_date, done
    FROM list_items WHERE list_id = ? ORDER BY position`).all(listId).map((i) => ({ ...i, done: !!i.done }));
  const plannedDate = (v) => {
    const d = text(v, 'Planned date', 10);
    if (d && !(DATE.test(d) && !Number.isNaN(Date.parse(d)))) throw httpError(400, 'Planned date must be YYYY-MM-DD');
    return d;
  };

  api.get('/lists', (req, res) => {
    res.json(db.prepare(`SELECT l.id, l.name, l.description, l.share_token IS NOT NULL AS shared, l.on_dashboard, l.created_at,
        COUNT(i.id) AS total, COALESCE(SUM(i.done), 0) AS done
      FROM lists l LEFT JOIN list_items i ON i.list_id = l.id
      WHERE l.steam_id = ? GROUP BY l.id ORDER BY l.created_at DESC`).all(req.user.steam_id)
      .map((l) => ({ ...l, shared: !!l.shared, on_dashboard: !!l.on_dashboard })));
  });

  api.post('/lists', (req, res) => {
    const name = text(req.body.name, 'Name', 100, { required: true });
    const description = text(req.body.description, 'Description', 500) ?? '';
    if (db.prepare('SELECT COUNT(*) AS n FROM lists WHERE steam_id = ?').get(req.user.steam_id).n >= MAX_LISTS) {
      throw httpError(400, `You can have up to ${MAX_LISTS} lists`);
    }
    const { lastInsertRowid } = db.prepare('INSERT INTO lists (steam_id, name, description, created_at) VALUES (?, ?, ?, ?)')
      .run(req.user.steam_id, name, description, Date.now());
    res.status(201).json({ id: Number(lastInsertRowid) });
  });

  api.get('/lists/:id', (req, res) => {
    const list = ownList(req);
    res.json({ id: list.id, name: list.name, description: list.description, shareUrl: shareUrl(list.share_token), items: items(list.id) });
  });

  api.patch('/lists/:id', (req, res) => {
    const list = ownList(req);
    const name = text(req.body.name, 'Name', 100);
    if (name === '') throw httpError(400, 'Name is required');
    const description = text(req.body.description, 'Description', 500);
    const onDashboard = req.body.on_dashboard;
    if (onDashboard !== undefined && typeof onDashboard !== 'boolean') throw httpError(400, 'on_dashboard must be true or false');
    db.transaction(() => {
      db.prepare('UPDATE lists SET name = COALESCE(?, name), description = COALESCE(?, description) WHERE id = ?')
        .run(name ?? null, description ?? null, list.id);
      // Only one list is shown on the Dashboard, so ticking one unticks the others.
      if (onDashboard === true) db.prepare('UPDATE lists SET on_dashboard = (id = ?) WHERE steam_id = ?').run(list.id, req.user.steam_id);
      if (onDashboard === false) db.prepare('UPDATE lists SET on_dashboard = 0 WHERE id = ?').run(list.id);
    })();
    res.json({ ok: true });
  });

  api.delete('/lists/:id', (req, res) => {
    db.prepare('DELETE FROM lists WHERE id = ?').run(ownList(req).id);
    res.json({ ok: true });
  });

  // Add a game from your own library ({appid}) or your own watchlist ({watchId}). The title is copied
  // onto the entry so the list still reads right if the watchlist game is later removed.
  api.post('/lists/:id/items', (req, res) => {
    const list = ownList(req);
    let title, appid = null, watchId = null;
    if (req.body.appid !== undefined) {
      appid = idOf(req.body.appid, 'game');
      const g = db.prepare('SELECT name FROM games WHERE steam_id = ? AND appid = ?').get(req.user.steam_id, appid);
      if (!g) throw httpError(404, 'That game is not in your library');
      title = g.name;
    } else if (req.body.watchId !== undefined) {
      watchId = idOf(req.body.watchId, 'watchlist');
      const w = db.prepare('SELECT title FROM watchlist WHERE steam_id = ? AND id = ?').get(req.user.steam_id, watchId);
      if (!w) throw httpError(404, 'That game is not on your watchlist');
      title = w.title;
    } else {
      throw httpError(400, 'Pick a game from your library or watchlist');
    }
    const { n, top } = db.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(position), 0) AS top FROM list_items WHERE list_id = ?').get(list.id);
    if (n >= MAX_ITEMS) throw httpError(400, `A list can hold up to ${MAX_ITEMS} games`);
    const { lastInsertRowid } = db.prepare('INSERT INTO list_items (list_id, position, title, appid, watch_id) VALUES (?, ?, ?, ?, ?)')
      .run(list.id, top + 1, title, appid, watchId);
    res.status(201).json({ id: Number(lastInsertRowid) });
  });

  api.patch('/lists/:id/items/:itemId', (req, res) => {
    const list = ownList(req);
    const privateNote = text(req.body.private_note, 'Private note', 5000);
    const publicNote = text(req.body.public_note, 'Public note', 500);
    const date = plannedDate(req.body.planned_date);
    const { done } = req.body;
    if (done !== undefined && typeof done !== 'boolean') throw httpError(400, 'done must be true or false');
    const { changes } = db.prepare(`UPDATE list_items SET
        private_note = COALESCE(?, private_note), public_note = COALESCE(?, public_note),
        planned_date = COALESCE(?, planned_date), done = COALESCE(?, done)
      WHERE id = ? AND list_id = ?`)
      .run(privateNote ?? null, publicNote ?? null, date ?? null, done === undefined ? null : Number(done), idOf(req.params.itemId, 'entry'), list.id);
    if (!changes) throw httpError(404, 'Entry not found');
    res.json({ ok: true });
  });

  api.delete('/lists/:id/items/:itemId', (req, res) => {
    const list = ownList(req);
    const { changes } = db.prepare('DELETE FROM list_items WHERE id = ? AND list_id = ?').run(idOf(req.params.itemId, 'entry'), list.id);
    if (!changes) throw httpError(404, 'Entry not found');
    res.json({ ok: true });
  });

  // The new order must name every entry in the list exactly once.
  api.put('/lists/:id/order', (req, res) => {
    const list = ownList(req);
    const order = req.body.itemIds;
    if (!Array.isArray(order) || order.length > MAX_ITEMS) throw httpError(400, 'itemIds must be a list of entry ids');
    const ids = order.map((v) => idOf(v, 'entry'));
    const current = db.prepare('SELECT id FROM list_items WHERE list_id = ?').all(list.id).map((r) => r.id);
    if (ids.length !== current.length || new Set(ids).size !== ids.length || !ids.every((id) => current.includes(id))) {
      throw httpError(400, 'The new order must include every entry in this list exactly once');
    }
    const set = db.prepare('UPDATE list_items SET position = ? WHERE id = ? AND list_id = ?');
    db.transaction(() => ids.forEach((id, i) => set.run(i + 1, id, list.id)))();
    res.json({ ok: true });
  });

  // Turning sharing on, or making a new link, invalidates any previous link.
  api.post('/lists/:id/share', (req, res) => {
    const list = ownList(req);
    const token = randomBytes(32).toString('base64url');
    db.prepare('UPDATE lists SET share_token = ? WHERE id = ?').run(token, list.id);
    log('list_shared', { steamId: req.user.steam_id, listId: list.id });
    res.json({ shareUrl: shareUrl(token) });
  });

  api.delete('/lists/:id/share', (req, res) => {
    db.prepare('UPDATE lists SET share_token = NULL WHERE id = ?').run(ownList(req).id);
    res.json({ ok: true });
  });

  // Public, read-only, no sign-in. Returns only what the list owner chose to show: no private notes,
  // no SteamIDs, no library. Stops working if sharing is turned off or the owner is removed as a member.
  app.get('/api/share/:token', shareLimiter, (req, res) => {
    const token = req.params.token;
    const list = TOKEN.test(token) && db.prepare(`SELECT l.id, l.name, l.description, u.name AS owner
      FROM lists l JOIN users u ON u.steam_id = l.steam_id JOIN members m ON m.steam_id = l.steam_id
      WHERE l.share_token = ?`).get(token);
    if (!list) {
      log('share_not_found', { ip: req.ip });
      return res.status(404).json({ error: 'This list is not shared, or the link has changed' });
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      name: list.name, description: list.description, owner: list.owner,
      items: db.prepare(`SELECT i.title, i.appid, i.public_note, i.planned_date, i.done, a.header_path
        FROM list_items i LEFT JOIN app_art a ON a.appid = i.appid WHERE i.list_id = ? ORDER BY i.position`)
        .all(list.id).map((i) => ({ ...i, done: !!i.done }))
    });
  });
}
