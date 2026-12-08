// Autenticación con doble factor (TOTP, RFC 6238) sin dependencias externas: scrypt para contraseñas, HMAC para la cookie de sesión.
import crypto from 'node:crypto';

export const ROLES = ['viewer', 'admin'];
export const COOKIE = 'tc_session';
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

// ---------- Base32 / TOTP ----------
export const base32Encode = buffer => {
  let bits = 0, value = 0, out = '';
  for (const byte of buffer) { value = (value << 8) | byte; bits += 8; while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
};
export const base32Decode = text => {
  let bits = 0, value = 0; const out = [];
  for (const char of String(text).toUpperCase().replace(/[\s=-]/g, '')) {
    const index = B32.indexOf(char); if (index < 0) throw new Error('Base32 no válido');
    value = (value << 5) | index; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
};
export const generateSecret = () => base32Encode(crypto.randomBytes(20));
export const totpStep = (nowMs = Date.now(), period = 30) => Math.floor(nowMs / 1000 / period);
export function totp(secret, step, digits = 6) {
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(step));
  const hmac = crypto.createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 15;
  const code = ((hmac[offset] & 127) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(code % 10 ** digits).padStart(digits, '0');
}
// Acepta el paso actual ±1 (desfase de reloj) y nunca un paso ya usado (evita reutilizar el mismo código). Devuelve el paso aceptado o null.
export function verifyTotp(secret, code, { nowMs = Date.now(), lastStep = 0 } = {}) {
  if (!/^\d{6}$/.test(String(code ?? '').trim())) return null;
  const current = totpStep(nowMs);
  for (const step of [current, current - 1, current + 1]) {
    if (step <= lastStep) continue;
    const expected = Buffer.from(totp(secret, step)), given = Buffer.from(String(code).trim());
    if (crypto.timingSafeEqual(expected, given)) return step;
  }
  return null;
}
export const otpauthUri = (issuer, username, secret) =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(username)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;

// ---------- Contraseñas ----------
const scrypt = (password, salt) => new Promise((resolve, reject) => crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (error, key) => error ? reject(error) : resolve(key)));
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString('base64')}$${(await scrypt(password, salt)).toString('base64')}`;
}
export async function verifyPassword(password, stored) {
  const [kind, salt, hash] = String(stored || '').split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64'), actual = await scrypt(password, Buffer.from(salt, 'base64'));
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}
export const passwordProblem = password =>
  typeof password !== 'string' || password.length < 12 ? 'La contraseña debe tener al menos 12 caracteres.'
    : password.length > 200 ? 'La contraseña es demasiado larga.' : null;
export const generatePassword = () => crypto.randomBytes(18).toString('base64url');

// ---------- Sesión (cookie firmada, sin estado en el servidor) ----------
const sign = (payload, secret) => crypto.createHmac('sha256', secret).update(payload).digest('base64url');
export function createSessionToken({ username, role }, secret, { nowMs = Date.now(), hours = 8 } = {}) {
  const payload = Buffer.from(JSON.stringify({ u: username, r: role, exp: nowMs + hours * 3600000 })).toString('base64url');
  return payload + '.' + sign(payload, secret);
}
export function readSessionToken(token, secret, nowMs = Date.now()) {
  const [payload, signature] = String(token || '').split('.');
  if (!payload || !signature) return null;
  const expected = Buffer.from(sign(payload, secret)), given = Buffer.from(signature);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
  try { const data = JSON.parse(Buffer.from(payload, 'base64url').toString()); return data.exp > nowMs && data.u ? { username: data.u, role: data.r, exp: data.exp } : null; } catch { return null; }
}
export const parseCookies = header => Object.fromEntries(String(header || '').split(';').map(part => part.trim()).filter(Boolean).map(part => { const i = part.indexOf('='); return [part.slice(0, i), decodeURIComponent(part.slice(i + 1))]; }));

// ---------- Límite de intentos fallidos (por usuario+IP) ----------
export function createRateLimiter({ max = 5, windowMs = 15 * 60000 } = {}) {
  const failures = new Map();
  const recent = (key, nowMs) => { const list = (failures.get(key) || []).filter(t => nowMs - t < windowMs); list.length ? failures.set(key, list) : failures.delete(key); return list; };
  return {
    blocked: (key, nowMs = Date.now()) => recent(key, nowMs).length >= max,
    fail: (key, nowMs = Date.now()) => { const list = recent(key, nowMs); list.push(nowMs); failures.set(key, list); },
    clear: key => failures.delete(key)
  };
}

export function authConfig(env) {
  const enabled = env.AUTH_ENABLED === 'true';
  const secret = env.AUTH_SESSION_SECRET || '';
  if (enabled && secret.length < 32) throw new Error('AUTH_ENABLED=true requiere AUTH_SESSION_SECRET de al menos 32 caracteres (por ejemplo: openssl rand -hex 32).');
  const hours = Number(env.AUTH_SESSION_HOURS || 8);
  return { enabled, secret, hours: Number.isFinite(hours) && hours > 0 ? Math.min(hours, 72) : 8, secureCookie: env.AUTH_COOKIE_SECURE === 'true', issuer: env.AUTH_ISSUER || 'Centro de Monitoreo' };
}
