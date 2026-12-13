// Which Steam API key a member's requests use. Members must bring their own key, so the owner's key
// (STEAM_API_KEY) is never worn down by other people's syncs. The owner uses the server key.
import { decrypt } from './secrets.js';

export function createSteamFor({ db, config, makeClient, serverClient }) {
  const getKey = db.prepare('SELECT api_key_enc FROM users WHERE steam_id = ?');
  // Returns a Steam client for this member, or null if they haven't added their own key yet.
  return function steamFor(steamId) {
    const enc = steamId && getKey.get(steamId)?.api_key_enc;
    const key = enc && decrypt(config.secretKey, enc, steamId);
    if (key) return makeClient(key);
    return steamId === config.ownerSteamId ? serverClient : null;
  };
}
