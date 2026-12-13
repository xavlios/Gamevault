// Reads and checks every environment variable once, at startup. Fails fast on anything missing or malformed.
const STEAM_ID = /^\d{17}$/;

export function loadConfig(env = process.env) {
  const errors = [];

  const steamApiKey = env.STEAM_API_KEY?.trim();
  if (!steamApiKey || !/^[A-F0-9]{32}$/i.test(steamApiKey)) errors.push('STEAM_API_KEY must be your 32-character Steam Web API key');

  let baseUrl;
  try {
    baseUrl = new URL(env.BASE_URL);
    if (!['http:', 'https:'].includes(baseUrl.protocol)) throw new Error();
  } catch {
    errors.push('BASE_URL must be the full URL people open, e.g. https://gamevault.example.com');
  }

  const owner = env.OWNER_STEAM_ID?.trim();
  if (!owner || !STEAM_ID.test(owner)) errors.push('OWNER_STEAM_ID must be your 17-digit SteamID64');

  const secret = env.SECRET_KEY?.trim();
  if (!secret || !/^[a-f0-9]{64}$/i.test(secret)) {
    errors.push('SECRET_KEY must be 64 hex characters. Generate one with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"');
  }

  // Optional: extra members added at startup. Most people are added with invite links instead.
  const allowed = (env.ALLOWED_STEAM_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!allowed.every((id) => STEAM_ID.test(id))) errors.push('ALLOWED_STEAM_IDS must be a comma-separated list of 17-digit SteamID64s');

  // Optional, shown on the privacy page: who runs this server and how to reach them, and where it is hosted.
  const operatorContact = (env.OPERATOR_CONTACT || '').trim();
  const hostedIn = (env.HOSTED_IN || '').trim();
  if (operatorContact.length > 200) errors.push('OPERATOR_CONTACT must be 200 characters or fewer');
  if (hostedIn.length > 100) errors.push('HOSTED_IN must be 100 characters or fewer');

  // Which country's Steam store prices the Wishlist shows (two-letter code).
  const storeCountry = (env.STORE_COUNTRY || 'US').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(storeCountry)) errors.push('STORE_COUNTRY must be a two-letter country code, e.g. US, GB, CA');

  // Optional: a Twitch developer app's credentials, for time-to-beat from IGDB. Both or neither.
  const twitchId = (env.TWITCH_CLIENT_ID || '').trim();
  const twitchSecret = (env.TWITCH_CLIENT_SECRET || '').trim();
  if (!!twitchId !== !!twitchSecret) errors.push('Set both TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET for time-to-beat, or neither');
  else if (twitchId && !(/^[a-z0-9]{20,40}$/i.test(twitchId) && /^[a-z0-9]{20,40}$/i.test(twitchSecret))) {
    errors.push('TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET must be the letters-and-numbers values from your Twitch developer app');
  }

  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) errors.push('PORT must be a number between 1 and 65535');

  if (errors.length) throw new Error('Invalid configuration:\n  - ' + errors.join('\n  - '));

  return {
    steamApiKey,
    baseUrl: baseUrl.origin,
    secure: baseUrl.protocol === 'https:',
    ownerSteamId: owner,
    secretKey: Buffer.from(secret, 'hex'),
    seedMembers: allowed,
    port,
    host: env.HOST || '127.0.0.1',
    dbPath: env.DB_PATH || 'data/gamevault.db',
    // Caddy on the same machine: 'loopback'. Set to the proxy's IP if it lives elsewhere.
    trustProxy: env.TRUST_PROXY || 'loopback',
    // Production unless explicitly set to development; works on Windows without shell env syntax.
    production: env.NODE_ENV !== 'development',
    operatorContact,
    storeCountry,
    twitch: twitchId ? { clientId: twitchId, clientSecret: twitchSecret } : null,
    hostedIn
  };
}
