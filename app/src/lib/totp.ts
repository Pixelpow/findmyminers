/**
 * Codes à usage unique (TOTP, RFC 6238) : le second facteur des comptes du
 * serveur central. Compatible avec Aegis, Google Authenticator, 2FAS,
 * Bitwarden et les autres : SHA-1, 6 chiffres, pas de 30 secondes.
 *
 * Module sans dépendance, côté serveur seulement (il s'appuie sur `crypto`).
 */
import crypto from 'crypto';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const TOTP_STEP_SECONDS = 30;
export const TOTP_DIGITS = 6;

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    value = (value << 5) | BASE32.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Nouveau secret de 160 bits, en base 32 : ce que l'on recopie dans l'appli d'authentification. */
export function generateTotpSecret(): string {
  return base32Encode(crypto.randomBytes(20));
}

/** Numéro du pas de 30 secondes qui contient l'instant donné. */
export const totpStep = (nowMs: number) => Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);

/** Code du pas donné (RFC 4226, troncature dynamique). */
export function totpCode(secret: string | Buffer, step: number): string {
  const key = typeof secret === 'string' ? base32Decode(secret) : secret;
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = crypto.createHmac('sha1', key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 15;
  const binary = ((hmac[offset] & 127) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0');
}

/**
 * Vérifie un code saisi. Accepte le pas en cours et ses deux voisins (horloge
 * du téléphone décalée de 30 s au plus). Rend le pas reconnu, ou null.
 * `lastStep` : dernier pas déjà accepté pour ce compte ; un code ne sert
 * qu'une fois, même s'il est encore dans sa fenêtre.
 */
export function verifyTotp(secret: string, code: string, nowMs: number, lastStep = -1): number | null {
  const clean = code.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean)) return null;
  const current = totpStep(nowMs);
  for (const step of [current, current - 1, current + 1]) {
    if (step <= lastStep) continue;
    const expected = Buffer.from(totpCode(secret, step));
    if (crypto.timingSafeEqual(expected, Buffer.from(clean))) return step;
  }
  return null;
}

/** Adresse `otpauth://` que lisent les applis d'authentification. */
export function totpUri(secret: string, account: string, issuer = 'FindMyMiners'): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_STEP_SECONDS}`;
}
