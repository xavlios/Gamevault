// Reads and checks every environment variable once, at startup. Fails fast on anything missing or malformed.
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

  const allowed = (env.ALLOWED_STEAM_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!allowed.length || !allowed.every((id) => /^\d{17}$/.test(id))) {
    errors.push('ALLOWED_STEAM_IDS must be a comma-separated list of 17-digit SteamID64s');
  }

  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) errors.push('PORT must be a number between 1 and 65535');

  if (errors.length) throw new Error('Invalid configuration:\n  - ' + errors.join('\n  - '));

  return {
    steamApiKey,
    baseUrl: baseUrl.origin,
    secure: baseUrl.protocol === 'https:',
    allowedSteamIds: new Set(allowed),
    port,
    host: env.HOST || '127.0.0.1',
    dbPath: env.DB_PATH || 'data/gamevault.db',
    // Caddy on the same machine: 'loopback'. Set to the proxy's IP if it lives elsewhere.
    trustProxy: env.TRUST_PROXY || 'loopback',
    // Production unless explicitly set to development; works on Windows without shell env syntax.
    production: env.NODE_ENV !== 'development'
  };
}
