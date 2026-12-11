# Gamevault to-do

What's planned, roughly in priority order. Tick items off as they ship.

## Wishlist deals
- [ ] Import each member's Steam wishlist on sync
- [ ] Current price and discount for wishlist and watchlist games (IsThereAnyDeal API)
- [ ] Filters: on sale, historical low, minimum discount, maximum price, hide games already owned
- [ ] Optional sale alerts for games on your wishlist

## Time to beat
- [ ] How Long to Beat times (Main, Main + Extras, Completionist) on the library and game pages
- [ ] Manual override when HLTB is wrong or missing
- [ ] "Time left" estimate from your playtime vs. the Main time

## What should I play next
- [ ] Suggestions panel: Next Up, Quick Wins (short HLTB), Return To (started, not played recently), Almost Done (high achievement %)
- [ ] Optional priority score to rank the backlog
- [ ] "Pick for me" random button that respects your filters

## More statuses and organization
- [ ] More statuses: Next, Unfinished, Live service, Skip (alongside Backlog, Playing, Finished, Dropped)
- [ ] Priority and custom tags on each game
- [ ] Auto-hide non-games (soundtracks, tools, SDKs, demos) with a restorable hidden list
- [ ] Filter by tags and multiple statuses at once

## Automatic refresh
- [ ] Background sync for every member on a schedule (e.g. every 24 h), staggered to stay within Steam's limits
- [ ] Re-sync on sign-in when the last sync is older than a set age
- [ ] Owner setting for the sync interval

## Play order lists (for streamers)
- [ ] Create custom lists of games in a chosen play order (e.g. "Stream schedule", "Horror month")
- [ ] Drag to reorder; games can come from the library or the watchlist
- [ ] Per-game notes on the list (stream date, goal, "100% run")
- [ ] Mark list entries done and show progress through the list
- [ ] Optional public, read-only share link so viewers can see what's coming up next

## Already planned
- [ ] Game database search for the watchlist (IGDB)
- [ ] Release-date alerts for watchlist games

## Security (applies to every item above)
Each feature ships with the project's security checklist applied (see the Security section of the README): server-side validation, owner and member scoping, rate limits on third-party API calls, API keys kept on the server, and tests for each new route.
