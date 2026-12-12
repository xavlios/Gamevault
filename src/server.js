import { loadConfig } from './config.js';
import { openDb, seedMembers } from './db.js';
import { createSteamApi } from './steam.js';
import { createSync } from './sync.js';
import { createApp } from './app.js';
import { decrypt } from './secrets.js';
import { createReviewQueue } from './reviewQueue.js';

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
const getKey = db.prepare('SELECT api_key_enc FROM users WHERE steam_id = ?');

// Each user's own key when they saved one, otherwise the server owner's.
function steamFor(steamId) {
  const enc = steamId && getKey.get(steamId)?.api_key_enc;
  const key = enc && decrypt(config.secretKey, enc, steamId);
  return key ? createSteamApi(key) : serverSteam;
}

async function checkKey(key, steamId) {
  try {
    return !!(await createSteamApi(key).summary(steamId));
  } catch {
    return false;
  }
}

// Review lookups send no API key, so the server's client is fine for everyone.
const reviewQueue = createReviewQueue(db, serverSteam, { log: (event, details) => console.warn(JSON.stringify({ at: new Date().toISOString(), event, ...details })) });
const app = createApp({ config, db, steamFor, checkKey, reviewQueue, syncFn: createSync(db, steamFor) });

app.listen(config.port, config.host, () => {
  console.log(`Gamevault listening on http://${config.host}:${config.port} (public URL ${config.baseUrl})`);
});
