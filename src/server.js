import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createSteamApi } from './steam.js';
import { createSync } from './sync.js';
import { createApp } from './app.js';

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

if (!config.secure) console.warn('BASE_URL is plain http: cookies are not marked Secure. Put Gamevault behind Caddy with HTTPS before friends use it.');

const db = openDb(config.dbPath);
const steam = createSteamApi(config.steamApiKey);
const app = createApp({ config, db, steam, syncFn: createSync(db, steam) });

app.listen(config.port, config.host, () => {
  console.log(`Gamevault listening on http://${config.host}:${config.port} (public URL ${config.baseUrl})`);
});
