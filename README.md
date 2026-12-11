# Gamevault

A self-hosted home for your games: your Steam library with playtime, achievements, a status for each game and private notes, plus a watchlist for games that aren't on Steam or aren't out yet. Friends sign in with their own Steam accounts.

## Features

- **Sign in through Steam** (OpenID). Gamevault never sees anyone's Steam password.
- **Library sync:** owned games, total and last-2-weeks playtime, achievement counts.
- **Statuses and notes:** mark each game Backlog, Playing, Finished or Dropped, and keep private notes on it.
- **Game page:** achievements sorted rarest first, and friends on the same server who also played it.
- **Watchlist:** track games that aren't in your Steam library (unreleased, other platforms, jam games) with release date, platforms and notes.

Planned: game database search for the watchlist (IGDB), How Long to Beat times, release-date alerts.

## Self-hosting your own Gamevault

Anyone can run their own copy. Each copy is private to the people its owner allows in.

### What you need

- A machine that stays on (a home server, a Proxmox VM or LXC, a small VPS) running Linux, Windows or macOS
- [Node.js](https://nodejs.org) 22.9 or newer (`node -v` to check)
- A Steam account, for the API key
- Optional but strongly recommended: a domain name and [Caddy](https://caddyserver.com) for HTTPS

### 1. Download and install

```bash
git clone https://github.com/xavlios/Gamevault.git gamevault
cd gamevault
npm ci
```

`npm ci` installs the exact dependency versions in `package-lock.json`. `better-sqlite3` ships prebuilt binaries for common systems. If it has to compile on yours, install your OS's build tools (on Debian/Ubuntu: `sudo apt install build-essential python3`).

### 2. Get a Steam Web API key

1. Go to https://steamcommunity.com/dev/apikey while signed in to Steam.
2. For the domain, enter the domain you will host Gamevault on (or `localhost` for testing).
3. Copy the 32-character key. Treat it like a password: never commit it, post it or put it in front-end code. If it ever leaks, revoke it on the same page and generate a new one.

### 3. Find the SteamIDs to allow

Gamevault only lets in the Steam accounts you list. Each one is a 17-digit SteamID64 (starts with `7656`). Look yours and your friends' up at https://steamid.io by pasting a profile link.

### 4. Configure

```bash
cp .env.example .env
```

Edit `.env`:

| Variable | Required | What it is |
|---|---|---|
| `STEAM_API_KEY` | Yes | Your 32-character Steam Web API key |
| `BASE_URL` | Yes | The exact URL people open, no trailing slash, e.g. `https://gamevault.example.com` |
| `ALLOWED_STEAM_IDS` | Yes | Comma-separated SteamID64s allowed to sign in |
| `PORT` | No | Port to listen on (default `3000`) |
| `HOST` | No | Address to listen on (default `127.0.0.1`, only reachable through your reverse proxy) |
| `DB_PATH` | No | SQLite database file (default `data/gamevault.db`) |
| `TRUST_PROXY` | No | `loopback` when Caddy runs on the same machine (default); otherwise your proxy's IP |

On Linux, lock the file down so only you can read it: `chmod 600 .env`.

The app checks every variable at startup and refuses to start, with a clear message, if one is missing or malformed.

### 5. Start it

```bash
npm start
```

Open `BASE_URL` and click **Sign in through Steam**. Your library syncs automatically on first sign-in.

Each person's Steam profile must have **Game details** set to **Public** (Steam → Profile → Edit Profile → Privacy Settings), or their library syncs empty. Gamevault shows a message when that happens.

### 6. Put it behind HTTPS with Caddy

Gamevault listens on `127.0.0.1` only, so nothing reaches it except through your reverse proxy. A minimal Caddyfile:

```caddyfile
gamevault.example.com {
	reverse_proxy 127.0.0.1:3000
}
```

Caddy gets and renews the HTTPS certificate on its own. Set `BASE_URL=https://gamevault.example.com` to match. With an `https` `BASE_URL`, Gamevault marks its cookies Secure and turns on HSTS.

LAN-only over plain `http` works for testing, but cookies can't be Secure that way. Don't expose a plain-http copy to the internet.

### 7. Keep it running (Linux, systemd)

`/etc/systemd/system/gamevault.service`:

```ini
[Unit]
Description=Gamevault
After=network.target

[Service]
User=gamevault
WorkingDirectory=/opt/gamevault
ExecStart=/usr/bin/npm start
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/opt/gamevault/data

[Install]
WantedBy=multi-user.target
```

```bash
sudo useradd --system --home /opt/gamevault gamevault
sudo chown -R gamevault: /opt/gamevault
sudo systemctl enable --now gamevault
journalctl -u gamevault -f   # logs
```

On Windows, run it with a service wrapper such as NSSM, or a scheduled task that starts at boot.

### Updating

```bash
git pull
npm ci
npm audit --omit=dev
sudo systemctl restart gamevault
```

### Backups

Everything (users, statuses, notes, watchlist) lives in the `data/` folder. Back it up regularly. Steam data can always be re-synced; your notes and statuses cannot.

### Adding or removing a friend

Edit `ALLOWED_STEAM_IDS` in `.env` and restart. Someone removed from the list can't sign in again. Their existing session ends when it expires (30 days), or sooner if you delete their row from the `sessions` table.

## Security

Every item on this checklist was reviewed for Gamevault. Items marked **tested** are covered by the automated tests in `test/`, run with `npm test`.

| Check | How Gamevault handles it |
|---|---|
| Authentication | Steam OpenID. A random one-time state value blocks forged logins, Steam itself confirms each login's signature, logins older than 5 minutes are rejected, and only `ALLOWED_STEAM_IDS` can get in. **Tested** |
| API keys hidden | The Steam key lives only in `.env` on the server, is never sent to the browser and is never logged |
| Passwords hashed | Not applicable: Gamevault stores no passwords, because Steam handles sign-in |
| Password reset links | Not applicable, for the same reason |
| Secure session cookies | Random 256-bit tokens, stored only as SHA-256 hashes. Cookies are `HttpOnly` and `SameSite=Lax`, plus `Secure` with the `__Host-` prefix over HTTPS. They expire after 30 days |
| CSRF protection | Any request that changes data must come from `BASE_URL`'s origin, with SameSite cookies as a second layer. **Tested** |
| XSS blocked | The front end inserts data only as text, never as HTML. A strict Content-Security-Policy blocks inline scripts. **Tested** (a `<script>` note is stored and shown as plain text) |
| Database locked down | The data folder is created owner-only (700, file 600). Every query is scoped to the signed-in user, so one person can't read or change another's data. **Tested** |
| Parameterized queries | Every SQL statement uses bound parameters, with no string-built SQL |
| Server-side validation | Every input is checked on the server for type, length and allowed values (statuses, IDs, note and title limits). **Tested** |
| Rate limiting | A global limit, tighter limits on sign-in, and a per-user limit on Steam sync. **Tested** |
| CORS restricted | No CORS headers are sent, so browsers won't let other sites call the API |
| Security headers | Helmet sets CSP, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy` and more. `X-Powered-By` is removed. **Tested** |
| HTTPS enforced | HSTS and Secure cookies switch on automatically when `BASE_URL` is `https`. Caddy handles certificates |
| Environment variables checked | All are validated at startup, and the app won't start if any are missing or malformed. **Tested** |
| Suspicious activity logged | Failed or forged logins, accounts outside the allow list, blocked cross-site requests, rate-limit hits and server errors are logged as JSON lines to stderr |
| Admin locked down | No admin panel or admin routes. Access is controlled only through `.env` on the server |
| File uploads | Not applicable: Gamevault accepts no uploads. JSON request bodies are capped at 32 KB |
| Prices verified on server | Not applicable: nothing is bought or sold |
| Debug mode off in production | Gamevault runs in production mode unless `NODE_ENV=development`. Browsers only ever get generic error messages, and details stay in the server log |
| Vulnerable dependencies | Four direct dependencies (express, helmet, express-rate-limit, better-sqlite3), all at their latest versions. `npm audit` reported 0 vulnerabilities at release |
| Unused packages | None. Every dependency is used |
| Exposed files | Only `public/` is served. `.env`, `data/`, database files and `node_modules/` are in `.gitignore` |
| Git history scanned for secrets | Checked before the first commit: no keys, tokens or `.env` files in the repository |
| Leaked keys revoked | No keys have leaked. If yours ever does, revoke it at https://steamcommunity.com/dev/apikey, put the new one in `.env` and restart |

### Known limits

- Achievement sync makes one Steam request per played game, so the first sync of a large library can take a minute or two.
- Your Steam data is only as fresh as your last sync.
- Fonts load from Google Fonts, which means visitors' browsers contact Google. Self-host the fonts in `public/` if you'd rather not.

### Reporting a security problem

Please open a private security advisory on this repository (Security → Report a vulnerability) rather than a public issue.

## Development

```bash
npm run dev    # restarts on file changes, reads .env
npm test       # runs the test suite
```

Project layout:

```
src/
  server.js   starts the app
  config.js   reads and validates .env
  app.js      routes, sessions, security middleware
  steam.js    Steam OpenID login and Web API calls
  sync.js     pulls a library into SQLite
  db.js       SQLite schema
public/       the web front end (plain HTML, CSS and JS)
test/         automated tests
```
