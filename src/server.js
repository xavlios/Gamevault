import { loadConfig } from './config.js';
import { openDb, seedMembers } from './db.js';
import { createSteamApi } from './steam.js';
import { createSync } from './sync.js';
import { createApp } from './app.js';
import { createSteamFor } from './steamKeys.js';
import { createReviewQueue } from './reviewQueue.js';
import { createWishlist } from './wishlist.js';
import { createIgdb } from './igdb.js';

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

if (!config.secure) console.warn('BASE_URL is plain http: cookies are not marked Secure. Put Gamevault behind Caddy with HTTPS before friends use it.');

const db = openDb(config.dbPath);
seedMembers(db, config.ownerSteamId, config.seedMembers);

const serverSteam = createSteamApi(config.steamApiKey);
// Members use their own key; only the owner uses STEAM_API_KEY. See steamKeys.js.
const steamFor = createSteamFor({ db, config, makeClient: createSteamApi, serverClient: serverSteam });

async function checkKey(key, steamId) {
  try {
    return !!(await createSteamApi(key).summary(steamId));
  } catch {
    return false;
  }
}

// Review lookups send no API key, so the server's client is fine for everyone.
const reviewQueue = createReviewQueue(db, serverSteam, { log: (event, details) => console.warn(JSON.stringify({ at: new Date().toISOString(), event, ...details })) });
// Wishlist calls are keyless too.
const wishlist = createWishlist(db, serverSteam, { country: config.storeCountry });
// Time to beat from IGDB, only if the owner added Twitch app credentials.
const igdb = config.twitch ? createIgdb(config.twitch) : null;
const logLine = (event, details) => console.warn(JSON.stringify({ at: new Date().toISOString(), event, ...details }));
const app = createApp({ config, db, steamFor, serverSteam, checkKey, reviewQueue, wishlist, igdb, syncFn: createSync(db, steamFor, { igdb, log: logLine }) });

app.listen(config.port, config.host, () => {
  console.log(`Gamevault listening on http://${config.host}:${config.port} (public URL ${config.baseUrl})`);
});
