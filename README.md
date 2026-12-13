# Gamevault

[![Tests](https://github.com/xavlios/Gamevault/actions/workflows/test.yml/badge.svg)](https://github.com/xavlios/Gamevault/actions/workflows/test.yml)

A self-hosted home for your games: your Steam library with playtime, achievements, a status for each game and private notes, plus a watchlist for games that aren't on Steam or aren't out yet. Friends sign in with their own Steam accounts.

![Gamevault dashboard](docs/screenshots/dashboard.png)

## Screenshots

These use made-up demo games and players.

| All games: grid view | All games: list view |
|---|---|
| ![All games grid](docs/screenshots/all-games-grid.png) | ![All games list](docs/screenshots/all-games-list.png) |
| **Steam wishlist: prices, sales and sorting** | |
| ![Wishlist](docs/screenshots/wishlist.png) | |
| **Game page: achievements, notes, friends** | **Watchlist for games not on Steam** |
| ![Game page](docs/screenshots/game-detail.png) | ![Watchlist](docs/screenshots/watchlist.png) |
| **Play order list: private and public notes** | **The read-only page viewers see** |
| ![Play order list](docs/screenshots/play-list.png) | ![Shared play order list](docs/screenshots/play-list-shared.png) |
| **Admin: invite links and members** | **Settings: your own Steam API key** |
| ![Admin page](docs/screenshots/admin.png) | ![Settings](docs/screenshots/settings.png) |
| **Sign in through Steam** | **On a phone** |
| ![Sign-in page](docs/screenshots/sign-in.png) | <img src="docs/screenshots/mobile-dashboard.png" alt="Dashboard on a phone" width="260"> |

Also see the [Privacy page](docs/screenshots/privacy.png) every server gets.

## Features

- **Sign in through Steam** (OpenID). Gamevault never sees anyone's Steam password.
- **Library sync:** owned games, total and last-2-weeks playtime and achievement counts. After each sync, Steam review ratings for your whole library load in the background, with live progress on the Review sentiment chart. A **Load reviews** button on the chart picks up any that are still missing.
- **Dashboard:** stat tiles, a **Status breakdown** donut (how many games are Backlog, Playing, Finished or Dropped) and a **Review sentiment** donut (how your games are rated on Steam, from Overwhelmingly Positive to Negative, with the share that are positive), a **Play next** card (a random Backlog or Playing game, with **Pick again** to reroll, and below it the next unfinished games on the play list you tick **Show on Dashboard** for), and your recently played games.
- **All games tab:** browse your whole library as a **grid of cover art** (title, achievement % and hours under each cover) or as a **list** table, filtered by status and length (short, medium, long, under 5 h left), sorted by recently played, name, playtime, shortest or longest to beat, or least time left, and searchable. Your view and sort are remembered in that browser.
- **Statuses and notes:** mark each game Backlog, Playing, Finished or Dropped, and keep private notes on it.
- **Time to beat:** Main story, Main + extras and Completionist times from IGDB on every game page, with bars showing your playtime against each, a **Time left** estimate, and **Main story** and **Time left** columns in All games. Set your own times for any game (only you see them). Needs a free Twitch developer app; see step 4b.
- **Game page:** Steam's **Recent reviews** (last 30 days) and **All reviews** ratings, each with the positive/negative split and counts; achievements sorted rarest first; and friends on the same server who also played it.
- **Steam wishlist:** your Steam wishlist with current prices, sale discounts, release dates and review scores. Sort by your rank, date added, biggest discount, price, release date, review score or name; filter to On sale, Released, Coming soon or Free; and search. Works without an API key.
- **Watchlist:** track games that aren't in your Steam library (unreleased, other platforms, jam games) with release date, platforms and notes.
- **Play order lists:** plan the order you'll play games in, like a stream schedule. Pull games from your library or watchlist, drag them into order, and add a planned date, a **private note** only you see and a **public note** for viewers. Tick games off as you play them, and share a read-only link so viewers can see what's up next. Tick **Show on Dashboard** on one list to see its next games on your Dashboard.
- **Privacy page and Delete my account:** a public Privacy page explains what's stored, who can see it and how to delete it. Any member can permanently delete their own account and data from Settings. A footer on every page notes that Gamevault isn't affiliated with Valve.
- **Invite links:** the owner sends friends one-time links that expire after 7 days. No config edits or restarts.
- **Admin page:** the owner can add or remove people at any time. Removing someone signs them out immediately.
- **Everyone brings their own API key:** each member adds their own free Steam API key in Settings before syncing, so nobody's syncs run down the owner's key.

Planned: more for the Wishlist (historical low prices, sale alerts, prices in each member's own country), "what should I play next" suggestions, more statuses and tags, and automatic refresh. See [TODO.md](TODO.md) for the full list.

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

### 3. Find your SteamID

You need your own 17-digit SteamID64 (starts with `7656`). Paste your Steam profile link into https://steamid.io to get it. That makes you the **owner**. Friends don't need to be listed anywhere: you invite them from the Admin page after setup.

### 4. Configure

```bash
cp .env.example .env
```

Edit `.env`:

| Variable | Required | What it is |
|---|---|---|
| `STEAM_API_KEY` | Yes | Your 32-character Steam Web API key |
| `BASE_URL` | Yes | The exact URL people open, no trailing slash, e.g. `https://gamevault.example.com` |
| `OWNER_STEAM_ID` | Yes | Your SteamID64. The owner gets the Admin page and can't be removed |
| `SECRET_KEY` | Yes | 64 hex characters that encrypt members' saved API keys. Generate with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `OPERATOR_CONTACT` | No | Shown on the Privacy page: how members reach you about their data (an email or Discord handle). Recommended if people outside your household use it |
| `HOSTED_IN` | No | Shown on the Privacy page: the country your server is in |
| `STORE_COUNTRY` | No | Which country's Steam store prices the Wishlist shows, as a two-letter code (default `US`) |
| `TWITCH_CLIENT_ID` | No | Your Twitch developer app's Client ID, for time to beat from IGDB (step 4b). Set both Twitch values or neither |
| `TWITCH_CLIENT_SECRET` | No | Your Twitch developer app's Client Secret. Keep it as private as your Steam key |
| `ALLOWED_STEAM_IDS` | No | Extra SteamID64s to add as members at startup, comma-separated. Usually you use invite links instead |
| `PORT` | No | Port to listen on (default `3000`) |
| `HOST` | No | Address to listen on (default `127.0.0.1`, only reachable through your reverse proxy) |
| `DB_PATH` | No | SQLite database file (default `data/gamevault.db`) |
| `TRUST_PROXY` | No | `loopback` when Caddy runs on the same machine (default); otherwise your proxy's IP |

On Linux, lock the file down so only you can read it: `chmod 600 .env`.

Back up `SECRET_KEY` somewhere safe, such as a password manager. If it's lost or changed, members' saved API keys can't be decrypted: Gamevault falls back to your key for them until they re-enter theirs.

The app checks every variable at startup and refuses to start, with a clear message, if one is missing or malformed.

### 4b. Optional: time to beat from IGDB

Main story, Main + extras and Completionist times come from [IGDB](https://www.igdb.com), Twitch's game database. It's free but needs a Twitch developer app, which takes about two minutes:

1. Sign in at https://dev.twitch.tv/console with a Twitch account. Twitch requires two-factor authentication to be turned on for the account before you can register an app.
2. Click **Register Your Application**. Name it anything (for example `Gamevault-yourname`), set **OAuth Redirect URLs** to `http://localhost`, choose a category such as **Website Integration**, and set **Client Type** to **Confidential**.
3. Open the app, copy the **Client ID**, then click **New Secret** and copy the secret.
4. Add both to `.env`:

   ```
   TWITCH_CLIENT_ID=your-client-id
   TWITCH_CLIENT_SECRET=your-client-secret
   ```

5. Restart Gamevault and press **Sync now**. Times are also looked up automatically when anyone opens their library.

Without these, everything else works, and members can still type in their own times to beat.

### 5. Start it

```bash
npm start
```

Open `BASE_URL` and click **Sign in through Steam**. Your library syncs automatically on first sign-in, and you'll see an **Admin** link in the menu.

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

Dependabot opens pull requests on GitHub when a dependency or a GitHub Action has an update or a security fix. Every pull request runs the **Tests** workflow (`.github/workflows/test.yml`) automatically, on Node 22 and 24: it installs the exact locked dependencies, runs the full test suite and checks `npm audit`. Merge when it shows a green check; a red X means the update broke something, and the run's log says what. To get security fixes as well as weekly updates, turn on **Dependabot alerts** and **Dependabot security updates** in the repository's **Settings > Advanced Security** (called **Code security** on some accounts).


```bash
git pull
npm ci
npm audit --omit=dev
sudo systemctl restart gamevault
```

**Upgrading to 0.12:** nothing to change. The Dashboard has a new Play next card. Tick **Show on Dashboard** on one of your play lists to see its next games there. The database adds its new column on start.

**Upgrading to 0.11.1:** nothing to change. All games can now be sorted and filtered by time to beat and time left.

**Upgrading to 0.11:** nothing required. To show IGDB's times to beat, add `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET` (step 4b), restart and press **Sync now**. The database adds its new columns on start.

**Upgrading to 0.10.3:** nothing to change. Press **Refresh** on the Wishlist once to fill in any missing covers.

**Upgrading to 0.10.2:** nothing to change. Fixes covers that 0.10.1 still missed. Just open All games: missing covers are looked up automatically.

**Upgrading to 0.10.1:** nothing to change. Press **Sync now** once so Gamevault looks up the image paths for your library; covers for newer games then load.

**Upgrading to 0.10:** nothing required. There's a new **Wishlist** tab. Optionally set `STORE_COUNTRY` (default `US`) so prices show in your currency.

**Upgrading to 0.9:** members now need their own Steam API key to sync. Anyone who hasn't added one yet will see a prompt on their Dashboard; their existing library stays as it is until they add a key and sync. The Admin page shows who still needs one. Your own syncs keep using `STEAM_API_KEY`.

**Upgrading to 0.8:** nothing required. Optionally set `OPERATOR_CONTACT` and `HOSTED_IN` in `.env` so the Privacy page shows them.

**Upgrading to 0.7:** nothing to change. Press **Sync now** (or **Load reviews** on the Review sentiment chart) once, and every missing review rating loads in the background.

**Upgrading to 0.6:** nothing to change. Game pages show Steam's recent and all-time review ratings. Review lookups now use Steam's current reviews API (the old one is deprecated), and the database adds its new columns on start.

**Upgrading to 0.5:** nothing to change. The Library page is now called Dashboard and has two donut charts. Review ratings fill in over your next syncs (up to 150 games per sync), and old `#/library` links still work.

**Upgrading to 0.4:** nothing to change. All games moved from the bottom of the Library page to its own tab, with a Grid/List switch.

**Upgrading to 0.3.1:** nothing to change. Fixes syncs failing when Steam errors on one game's achievements.

**Upgrading to 0.3:** nothing to change. The new play list tables are created on start.

**Upgrading from 0.1 to 0.2:** add `OWNER_STEAM_ID` and `SECRET_KEY` to your `.env` (see `.env.example`) before restarting, or Gamevault will refuse to start and tell you what's missing. Everyone already in `ALLOWED_STEAM_IDS` stays a member, and the database updates itself.

### Backups

Everything (users, statuses, notes, watchlist) lives in the `data/` folder. Back it up regularly. Steam data can always be re-synced; your notes and statuses cannot.

### Inviting and removing friends

Everything happens on the **Admin** page, which only the owner sees.

- **Invite:** click **Create invite link**, add an optional note such as who it's for, and send the link. It works for one person, once, and expires after 7 days. They click it, sign in through Steam, and they're in. The link is shown only once, so copy it straight away.
- **Revoke:** an unused invite can be revoked from the invite list.
- **Add directly:** type someone's SteamID64 under **Add by SteamID64** if you'd rather not send a link.
- **Remove:** **Remove** signs the person out everywhere immediately and stops them signing in again. Their library, notes and watchlist are kept, so adding them back restores everything. **Remove + delete data** also deletes all of their data permanently.

The owner can't be removed. To hand a server to someone else, change `OWNER_STEAM_ID` and restart.

### Hosting it on the public internet

Gamevault is invite-only, so a public address is fine: anyone can reach the sign-in page, but only members get in. Before you open it up:

- Serve it over HTTPS (Caddy above, or a Cloudflare Tunnel in front of Caddy) and set `BASE_URL` to the `https://` address.
- Update your Steam Web API key's registered domain at https://steamcommunity.com/dev/apikey.
- Set `OPERATOR_CONTACT` and `HOSTED_IN` so the **Privacy** page (linked in every page's footer) tells members who runs the server and where their data lives. Steam's API terms ask sites that use the API to publish a privacy policy covering user data.
- If you put Cloudflare (or another proxy) in front of Caddy, configure Caddy's `trusted_proxies` so it passes on visitors' real IP addresses. Otherwise every visitor looks like the same address to Gamevault's rate limits and logs.

### Members' own Steam API keys

Every member except the owner must add their own Steam API key before Gamevault can sync their library or show their achievements. This keeps the owner's `STEAM_API_KEY` from being used up by everyone else's syncs. Until they add one, members see an **Add your Steam API key** prompt on the Dashboard, and their library syncs as soon as they save it in **Settings**. Getting a key is free and takes a minute at https://steamcommunity.com/dev/apikey.

The owner's key is still used for two small things: one profile lookup when someone signs in, for their name and avatar, and the owner's own syncs. Steam review ratings don't use any API key.

- Gamevault checks the key with Steam before saving it.
- The key is encrypted with AES-256-GCM using `SECRET_KEY`, locked to that member's account, and never sent back to any browser, including theirs.
- The Admin page shows which members have added a key ("Their own") and who still needs to ("Not added"), but never the key itself.
- Whoever runs the server could still decrypt saved keys, because they hold `SECRET_KEY`. Members should only add a key to a server whose owner they trust. A member can remove their key at any time (they then can't sync until they add one again), and can revoke it on Steam's site.

## Security

Every item on this checklist was reviewed for Gamevault. Items marked **tested** are covered by the automated tests in `test/`, run with `npm test`.

| Check | How Gamevault handles it |
|---|---|
| Authentication | Steam OpenID. A random one-time state value blocks forged logins, Steam itself confirms each login's signature, logins older than 5 minutes are rejected, and only members can get in. **Tested** |
| Invite links | 256-bit random tokens, stored only as hashes, shown once, single-use and expiring after 7 days. Redeeming is one database transaction, so two people can't use the same link. At most 20 unused invites at a time. **Tested** |
| API keys hidden | The server key lives only in `.env` and is used only for the owner and sign-in profile lookups; members must use their own key. Members' keys are checked with Steam, encrypted with AES-256-GCM and locked to their account, and never sent to any browser or logged. A key that doesn't decrypt for that member is never used. The optional Twitch app secret lives only in `.env`; the IGDB access token it buys is kept in memory only and renewed automatically. **Tested** |
| Passwords hashed | Not applicable: Gamevault stores no passwords, because Steam handles sign-in |
| Password reset links | Not applicable, for the same reason |
| Secure session cookies | Random 256-bit tokens, stored only as SHA-256 hashes. Cookies are `HttpOnly` and `SameSite=Lax`, plus `Secure` with the `__Host-` prefix over HTTPS. They expire after 30 days, and every request re-checks membership, so removing someone ends their access immediately. **Tested** |
| CSRF protection | Any request that changes data must come from `BASE_URL`'s origin, with SameSite cookies as a second layer. **Tested** |
| XSS blocked | The front end inserts data only as text, never as HTML. A strict Content-Security-Policy blocks inline scripts. **Tested** (a `<script>` note is stored and shown as plain text) |
| Shared list links | Off until you turn them on. The link is a 256-bit random token, and making a new one or turning sharing off kills the old one at once. The public page is read-only and returns only the list name, description, your display name, and each game's title, order, planned date, public note and played state: never private notes, SteamIDs or anything from your library. Links stop working if their owner is removed as a member. The endpoint is rate limited, failed lookups are logged, and responses are not cached. **Tested** |
| Database locked down | The data folder is created owner-only (700, file 600). Every query is scoped to the signed-in user, so one person can't read or change another's data. **Tested** |
| Parameterized queries | Every SQL statement uses bound parameters, with no string-built SQL |
| Server-side validation | Every input is checked on the server for type, length and allowed values (statuses, IDs, note and title limits). **Tested** |
| Rate limiting | A global limit, tighter limits on sign-in, per-user limits on Steam sync, Load reviews and Wishlist refresh, and a limit on public share links. Calls out to Steam go through one paced server-wide queue that backs off when Steam rate-limits it. **Tested** |
| CORS restricted | No CORS headers are sent, so browsers won't let other sites call the API |
| Security headers | Helmet sets CSP, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy` and more. `X-Powered-By` is removed. **Tested** |
| HTTPS enforced | HSTS and Secure cookies switch on automatically when `BASE_URL` is `https`. Caddy handles certificates |
| Environment variables checked | All are validated at startup, and the app won't start if any are missing or malformed. **Tested** |
| Suspicious activity logged | Failed or forged logins, sign-ins by non-members, invalid invite links, blocked admin access, blocked cross-site requests, rate-limit hits and server errors are logged as JSON lines to stderr. Invites created and used, members added and removed, and saved API keys are logged too |
| Account deletion | Members can permanently delete their own account from Settings: library, notes, watchlist, play lists and their share links, saved API key and sessions, in one transaction. It requires typing DELETE and is CSRF-protected. Invites they used are deleted rather than reopened. The owner can't delete themselves. **Tested** |
| Privacy | A public Privacy page lists what's stored, who can see it, the outside services involved and how to delete it. Optional `OPERATOR_CONTACT` and `HOSTED_IN` fill in the contact and location. Every page notes that Gamevault isn't affiliated with Valve |
| Admin locked down | The Admin page and every `/api/admin` route check on the server that the request comes from `OWNER_STEAM_ID`. Anyone else gets 403 and is logged. The owner can't be removed. **Tested** |
| File uploads | Not applicable: Gamevault accepts no uploads. JSON request bodies are capped at 32 KB |
| Prices verified on server | Not applicable: nothing is bought or sold |
| Debug mode off in production | Gamevault runs in production mode unless `NODE_ENV=development`. Browsers only ever get generic error messages, and details stay in the server log |
| Vulnerable dependencies | Four direct dependencies (express, helmet, express-rate-limit, better-sqlite3), all up to date, `npm audit` clean at each release. Dependabot (`.github/dependabot.yml`) checks every Monday and opens pull requests: routine minor and patch updates bundled in one, major updates one at a time, and security fixes as soon as GitHub publishes an advisory. Every pull request and every push to main runs the full test suite and `npm audit` on GitHub Actions, with a read-only token |
| Unused packages | None. Every dependency is used |
| Exposed files | Only `public/` is served. `.env`, `data/`, database files and `node_modules/` are in `.gitignore` |
| Git history scanned for secrets | Checked before the first commit: no keys, tokens or `.env` files in the repository |
| Leaked keys revoked | No keys have leaked. If your Steam key ever does, revoke it at https://steamcommunity.com/dev/apikey, put the new one in `.env` and restart. If `SECRET_KEY` leaks, generate a new one and ask members to re-enter their keys (and revoke the old ones on Steam) |

### Known limits

- Achievement sync makes one Steam request per played game, so the first sync of a large library can take a minute or two.
- Your Steam data is only as fresh as your last sync.
- Time to beat comes from IGDB's player-submitted averages, matched to each game by its Steam ID. Not every game has times on IGDB, especially new or small ones, and IGDB's numbers can differ from HowLongToBeat's. Times are cached for 30 days (games without times are retried weekly) and shared between members, and only Steam app IDs are sent to IGDB, never anything about members. Time left is your main-story time minus your playtime; Gamevault shows **Finished** for games you've marked Finished.
- Game art: Steam stores newer games' images under hashed paths that can't be worked out from the game's ID, so Gamevault asks Steam's store for each game's real image paths (keyless, 100 games per request) during Sync, on every Wishlist refresh and automatically when you open your library (at most every 10 minutes), caches them for 30 days (games with no art are retried daily), and checks every path strictly before use. Older games still load from the classic addresses. A game with no art at all (some delisted games) shows a plain box.
- The Wishlist comes from Steam's public `IWishlistService` and store details from `IStoreBrowseService`, neither of which needs an API key. Steam returns an empty wishlist both when it's empty and when the profile's Game details are private, so Gamevault can't tell those apart and says so on the page. A member's wishlist is re-read at most once an hour (or when they press Refresh, which is rate limited), and prices are cached for 6 hours, shared between members. Prices are for one store country (`STORE_COUNTRY`), so members in other countries see that country's prices.
- Review ratings come from Steam's public reviews API (`IUserReviewsService`), which needs no API key, so lookups never use up anyone's key. Steam doesn't publish a "Recent reviews" rating through its API, so Gamevault counts the last 30 days of positive and negative reviews itself and labels them with Steam's thresholds; it can occasionally differ slightly from the store page. On a game page, the all-time rating is cached for 14 days and the recent numbers for 6 hours, shared by all members.
- For the Dashboard chart, ratings load one game per second through a single server-wide queue, so a 600-game library takes about 10 minutes the first time; you can keep using Gamevault meanwhile. If Steam rate-limits the server, the queue waits a minute and retries. Ratings are cached per game for two weeks and shared between members, so a game is only looked up once however many of you own it.
- Steam's achievement API errors out for some games (delisted titles, broken stats). Sync skips those games and keeps their last known achievement counts, so one bad game never stops a whole sync. If Steam is down for an entire sync, achievement counts simply stay as they were.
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
  secrets.js  encryption for members' saved API keys
  lists.js    play order lists and their public share links
  sync.js     pulls a library into SQLite
  db.js       SQLite schema
public/       the web front end (plain HTML, CSS and JS)
test/         automated tests
```
