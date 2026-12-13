# Gamevault to-do

What's planned, roughly in priority order. Tick items off as they ship.

## Dashboard
- [x] 0.5: Library renamed to Dashboard, with Status breakdown and Review sentiment donut charts
- [x] 0.6: Game page shows Steam's Recent (30 days) and All reviews ratings with positive/negative counts
- [x] 0.7: Sync loads review ratings for the whole library in the background (no per-sync cap), with progress and a Load reviews button on the chart

## Wishlist deals
- [x] 0.10: Wishlist tab with each member's Steam wishlist, current price and discount, release date and reviews
- [x] 0.10: Sort by rank, date added, discount, price, release date, review score, name; filter On sale / Released / Coming soon / Free; search
- [ ] Historical low prices and prices from other stores (IsThereAnyDeal API)
- [ ] Prices for watchlist games
- [ ] Per-member store country, so friends abroad see their own prices
- [ ] Optional sale alerts for games on your wishlist

## Time to beat
- [x] 0.11: Main story, Main + extras and Completionist times (from IGDB) on game pages and in the All games list
- [x] 0.11: Your own times for any game, per field, overriding IGDB's (only you see them)
- [x] 0.11: "Time left" estimate from your playtime against the main story
- [x] Sort and filter All games by time to beat or time left (e.g. "short games") (0.11.1)

## What should I play next
- [ ] Suggestions panel: Next Up, Quick Wins (short HLTB), Return To (started, not played recently), Almost Done (high achievement %)
- [x] Play next card on the Dashboard: one random pick plus the next games from the play list ticked "Show on Dashboard" (0.12)
- [ ] Optional priority score to rank the backlog
- [x] "Pick for me" random pick (0.12, from Backlog and Playing)
- [ ] Let "Pick for me" use your All games filters (length, status)

## More statuses and organization
- [x] 0.4: All games on its own tab, with a Grid (cover art) / List (table) view switch
- [ ] More statuses: Next, Unfinished, Live service, Skip (alongside Backlog, Playing, Finished, Dropped)
- [ ] Priority and custom tags on each game
- [ ] Auto-hide non-games (soundtracks, tools, SDKs, demos) with a restorable hidden list
- [ ] Filter by tags and multiple statuses at once

## Automatic refresh
- [ ] Background sync for every member on a schedule (e.g. every 24 h), staggered to stay within Steam's limits
- [ ] Re-sync on sign-in when the last sync is older than a set age
- [ ] Owner setting for the sync interval

## Play order lists (for streamers)
Shipped in 0.3:
- [x] Create custom lists of games in a chosen play order (e.g. "Stream schedule", "Horror month")
- [x] Drag to reorder (plus up/down buttons for keyboard and phones); games come from the library or the watchlist
- [x] Per-game notes: a private note only you see, and a public note shown to viewers (e.g. "Goal: no-hit run")
- [x] Planned date per game
- [x] Mark entries played and show progress through the list
- [x] Optional public, read-only share link, which you can turn off or replace at any time

Later:
- [ ] Copy a list (duplicate it as a starting point for a new one)
- [ ] Stream overlay / embed: a compact widget of the share page for OBS browser sources or a website
- [ ] Live updates on the share page, so viewers see changes without refreshing
- [ ] Shared lists that other members can edit together (e.g. co-streamers)

## Public hosting
- [x] 0.8: Privacy page, "not affiliated with Valve" footer, and Delete my account
- [x] 0.9: Members must use their own Steam API key; the owner's key only covers the owner and sign-in profile lookups
- [x] 0.9: Footer pinned to the bottom of the window; menu and profile card stay in view while scrolling (compact two-row header on phones)
- [ ] Real visitor IPs behind Cloudflare: a trusted-proxy setting plus Caddy config, so rate limits and logs see each visitor's real IP
- [ ] Self-host the fonts instead of loading them from Google Fonts
- [x] Dependabot: weekly update PRs (`.github/dependabot.yml`); security update PRs once alerts are on in repo settings
- [x] Run the tests automatically on every pull request and push to main (GitHub Actions, Node 22 and 24), so Dependabot PRs show pass/fail
- [ ] Daily Steam API call counter on the Admin page (Steam allows 100,000 calls a day per key)

## Already planned
- [ ] Game database search for the watchlist (IGDB)
- [ ] Release-date alerts for watchlist games

## Fixed
- [x] 0.10.3: Wishlist covers could stay blank after Refresh, because art was only saved while prices were re-fetched; the Wishlist now looks up missing art on every refresh
- [x] 0.10.2: some newer games' covers were still blank (the hash can be in the image's filename too); missing art is now looked up automatically and retried daily
- [x] 0.10.1: covers for newer games didn't load, because Steam moved their art to hashed paths; Gamevault now looks up each game's real image paths
- [x] 0.3.1: a Steam error on one game's achievements no longer fails the whole sync (that game is skipped and keeps its old counts)

## Security (applies to every item above)
Each feature ships with the project's security checklist applied (see the Security section of the README): server-side validation, owner and member scoping, rate limits on third-party API calls, API keys kept on the server, and tests for each new route.
