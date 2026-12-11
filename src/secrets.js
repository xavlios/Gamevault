// AES-256-GCM for values the server must read back later (users' Steam API keys).
// The SteamID is bound in as associated data, so a stored key can't be moved to another account.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export function encrypt(secretKey, plaintext, steamId) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', secretKey, iv);
  cipher.setAAD(Buffer.from(steamId));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), ct].map((p) => (typeof p === 'string' ? p : p.toString('base64url'))).join(':');
}

// Returns null if the value was tampered with, encrypted for someone else, or SECRET_KEY changed.
export function decrypt(secretKey, stored, steamId) {
  try {
    const [v, iv, tag, ct] = stored.split(':');
    if (v !== 'v1') return null;
    const decipher = createDecipheriv('aes-256-gcm', secretKey, Buffer.from(iv, 'base64url'));
    decipher.setAAD(Buffer.from(steamId));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}
