import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { authConfig, base32Decode, base32Encode, createRateLimiter, createSessionToken, generateSecret, hashPassword, otpauthUri, passwordProblem, readSessionToken, totp, totpStep, verifyPassword, verifyTotp } from '../src/auth.js';
import { createAuth } from '../src/auth-http.js';
import { createMemoryUsers } from '../src/users-store.js';
import { parseEcosystems } from '../src/ecosystems.js';
import { setupGuide } from '../src/twofa-setup.js';

// Vector de prueba del RFC 6238 (SHA-1, secreto "12345678901234567890"), a 6 dígitos.
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));
test('TOTP coincide con los vectores del RFC 6238', () => {
  assert.equal(totp(RFC_SECRET, 59 / 30 | 0), '287082');
  assert.equal(totp(RFC_SECRET, Math.floor(1111111109 / 30)), '081804');
  assert.equal(totp(RFC_SECRET, Math.floor(20000000000 / 30)), '353130');
});
test('base32 ida y vuelta y secretos aleatorios distintos', () => {
  const secret = generateSecret();
  assert.equal(base32Encode(base32Decode(secret)), secret);
  assert.notEqual(secret, generateSecret());
  assert.throws(() => base32Decode('no*valido'));
});
test('verifyTotp acepta ±1 paso, rechaza códigos viejos y reutilizados', () => {
  const now = 1700000000000, step = totpStep(now);
  assert.equal(verifyTotp(RFC_SECRET, totp(RFC_SECRET, step), { nowMs: now }), step);
  assert.equal(verifyTotp(RFC_SECRET, totp(RFC_SECRET, step - 1), { nowMs: now }), step - 1);
  assert.equal(verifyTotp(RFC_SECRET, totp(RFC_SECRET, step - 2), { nowMs: now }), null);
  assert.equal(verifyTotp(RFC_SECRET, totp(RFC_SECRET, step), { nowMs: now, lastStep: step }), null, 'un código ya usado no sirve de nuevo');
  assert.equal(verifyTotp(RFC_SECRET, 'abcdef', { nowMs: now }), null);
  assert.equal(verifyTotp(RFC_SECRET, '', { nowMs: now }), null);
});
test('otpauth URI incluye emisor y secreto', () => {
  const uri = otpauthUri('Centro de Monitoreo', 'ana', 'ABC234');
  assert.match(uri, /^otpauth:\/\/totp\/Centro%20de%20Monitoreo:ana\?secret=ABC234&issuer=Centro%20de%20Monitoreo/);
});
test('contraseñas: hash con sal, verificación y política mínima', async () => {
  const a = await hashPassword('una-clave-larga-1'), b = await hashPassword('una-clave-larga-1');
  assert.notEqual(a, b);
  assert.equal(await verifyPassword('una-clave-larga-1', a), true);
  assert.equal(await verifyPassword('otra-clave-larga', a), false);
  assert.equal(await verifyPassword('x', 'basura'), false);
  assert.match(passwordProblem('corta'), /12 caracteres/);
  assert.equal(passwordProblem('una-clave-larga-1'), null);
});
test('sesión firmada: válida, manipulada y vencida', () => {
  const secret = 's'.repeat(32), now = 1700000000000;
  const token = createSessionToken({ username: 'ana', role: 'admin' }, secret, { nowMs: now, hours: 1 });
  assert.deepEqual({ ...readSessionToken(token, secret, now + 1000) }, { username: 'ana', role: 'admin', exp: now + 3600000 });
  assert.equal(readSessionToken(token, 'x'.repeat(32), now), null);
  assert.equal(readSessionToken(token + 'a', secret, now), null);
  assert.equal(readSessionToken(token, secret, now + 3600001), null);
  const [payload, sig] = token.split('.'), forged = Buffer.from(JSON.stringify({ u: 'ana', r: 'admin', exp: now + 9e9 })).toString('base64url');
  assert.equal(readSessionToken(forged + '.' + sig, secret, now), null);
  assert.equal(readSessionToken(undefined, secret, now), null);
  assert.ok(payload);
});
test('limitador de intentos bloquea y libera con el tiempo', () => {
  const limiter = createRateLimiter({ max: 3, windowMs: 1000 });
  for (let i = 0; i < 3; i++) limiter.fail('k', 0);
  assert.equal(limiter.blocked('k', 500), true);
  assert.equal(limiter.blocked('k', 1500), false);
  assert.equal(limiter.blocked('otro', 0), false);
});
test('configuración exige un secreto largo cuando la autenticación está activa', () => {
  assert.equal(authConfig({}).enabled, false);
  assert.throws(() => authConfig({ AUTH_ENABLED: 'true', AUTH_SESSION_SECRET: 'corto' }), /AUTH_SESSION_SECRET/);
  assert.equal(authConfig({ AUTH_ENABLED: 'true', AUTH_SESSION_SECRET: 'x'.repeat(32), AUTH_SESSION_HOURS: '500' }).hours, 72);
});
test('ecosistemas: valida y rechaza duplicados', () => {
  assert.equal(parseEcosystems('{"ecosystems":[{"id":"a1","name":"A","status":"active"}]}')[0].id, 'a1');
  assert.throws(() => parseEcosystems('{"ecosystems":[{"id":"a1","name":"A","status":"active"},{"id":"a1","name":"B","status":"planned"}]}'), /repetido/);
  assert.throws(() => parseEcosystems('{"ecosystems":[{"id":"a1","name":"A","status":"x"}]}'), /status/);
  assert.throws(() => parseEcosystems('{}'), /ecosystems/);
});

// ---- Flujo HTTP con almacén en memoria ----
async function platform({ enabled = true } = {}) {
  const store = createMemoryUsers(), clock = { now: 1700000000000 };
  const secret = generateSecret();
  await store.create({ username: 'ana', passwordHash: await hashPassword('clave-de-ana-123'), role: 'viewer', totpSecret: secret });
  await store.create({ username: 'root', passwordHash: await hashPassword('clave-de-root-123'), role: 'admin', totpSecret: generateSecret() });
  const auth = createAuth({ config: { enabled, secret: 's'.repeat(32), hours: 8, secureCookie: false, issuer: 'x' }, store, now: () => clock.now });
  const app = express();
  app.use('/api', auth.protect); app.use('/api', auth.router);
  app.get('/api/dato', (_req, res) => res.json({ ok: true }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  const post = (path, body, cookie) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body ?? {}) });
  return { store, clock, secret, base, post, close: () => server.close(), code: () => totp(secret, totpStep(clock.now)) };
}
const cookieOf = res => res.headers.get('set-cookie').split(';')[0];

test('sin sesión la API devuelve 401; health y session siguen abiertos', async () => {
  const p = await platform();
  try {
    assert.equal((await fetch(p.base + '/dato')).status, 401);
    assert.equal((await fetch(p.base + '/session').then(r => r.json())).authRequired, true);
    assert.equal((await fetch(p.base + '/session').then(r => r.json())).user, null);
  } finally { p.close(); }
});
test('login con contraseña y código abre sesión; el cierre la revoca', async () => {
  const p = await platform();
  try {
    const res = await p.post('/login', { username: 'Ana', password: 'clave-de-ana-123', code: p.code() });
    assert.equal(res.status, 200);
    const set = res.headers.get('set-cookie');
    assert.match(set, /HttpOnly/); assert.match(set, /SameSite=Strict/);
    const cookie = cookieOf(res);
    assert.equal((await fetch(p.base + '/dato', { headers: { cookie } })).status, 200);
    assert.deepEqual(await fetch(p.base + '/session', { headers: { cookie } }).then(r => r.json()), { authRequired: true, user: 'ana', role: 'viewer' });
    const out = await p.post('/logout', {}, cookie);
    assert.match(out.headers.get('set-cookie'), /Max-Age=0/);
  } finally { p.close(); }
});
test('rechaza contraseña mala, código malo y usuario inexistente con el mismo mensaje', async () => {
  const p = await platform();
  try {
    const bad = [{ username: 'ana', password: 'mala-mala-mala', code: p.code() }, { username: 'ana', password: 'clave-de-ana-123', code: '000000' }, { username: 'nadie', password: 'clave-de-ana-123', code: p.code() }, {}];
    const bodies = [];
    for (const body of bad) { const res = await p.post('/login', body); assert.equal(res.status, 401); bodies.push((await res.json()).error); }
    assert.equal(new Set(bodies).size, 1);
  } finally { p.close(); }
});
test('un código TOTP no puede reutilizarse', async () => {
  const p = await platform();
  try {
    const body = { username: 'ana', password: 'clave-de-ana-123', code: p.code() };
    assert.equal((await p.post('/login', body)).status, 200);
    assert.equal((await p.post('/login', body)).status, 401);
  } finally { p.close(); }
});
test('cinco fallos bloquean al usuario aunque luego envíe datos correctos', async () => {
  const p = await platform();
  try {
    for (let i = 0; i < 5; i++) assert.equal((await p.post('/login', { username: 'ana', password: 'x', code: '000000' })).status, 401);
    assert.equal((await p.post('/login', { username: 'ana', password: 'clave-de-ana-123', code: p.code() })).status, 429);
    assert.ok((await p.store.recentAudit()).some(e => e.event === 'bloqueado'));
  } finally { p.close(); }
});
test('usuario desactivado pierde la sesión activa; cookie vencida no sirve', async () => {
  const p = await platform();
  try {
    const cookie = cookieOf(await p.post('/login', { username: 'ana', password: 'clave-de-ana-123', code: p.code() }));
    await p.store.update('ana', { active: false });
    assert.equal((await fetch(p.base + '/dato', { headers: { cookie } })).status, 401);
    await p.store.update('ana', { active: true });
    assert.equal((await fetch(p.base + '/dato', { headers: { cookie } })).status, 200);
    p.clock.now += 9 * 3600000;
    assert.equal((await fetch(p.base + '/dato', { headers: { cookie } })).status, 401);
  } finally { p.close(); }
});
test('solo el administrador ve la lista de usuarios y la auditoría, sin secretos', async () => {
  const p = await platform();
  try {
    const viewer = cookieOf(await p.post('/login', { username: 'ana', password: 'clave-de-ana-123', code: p.code() }));
    assert.equal((await fetch(p.base + '/admin/users', { headers: { cookie: viewer } })).status, 403);
    const user = await p.store.get('root');
    const admin = cookieOf(await p.post('/login', { username: 'root', password: 'clave-de-root-123', code: totp(user.totpSecret, totpStep(p.clock.now)) }));
    const body = await fetch(p.base + '/admin/users', { headers: { cookie: admin } }).then(r => r.json());
    assert.deepEqual(body.users.map(u => u.username), ['ana', 'root']);
    assert.doesNotMatch(JSON.stringify(body), /passwordHash|totpSecret|scrypt/);
    assert.ok(body.audit.length >= 2);
  } finally { p.close(); }
});
test('con la autenticación desactivada no exige sesión', async () => {
  const p = await platform({ enabled: false });
  try {
    assert.equal((await fetch(p.base + '/dato')).status, 200);
    assert.deepEqual(await fetch(p.base + '/session').then(r => r.json()), { authRequired: false, user: null, role: null });
    assert.equal((await p.post('/login', {})).status, 404);
  } finally { p.close(); }
});

test('la guía de alta incluye el QR, las tres aplicaciones y la clave de respaldo', async () => {
  const secret = generateSecret(), text = await setupGuide('ana', secret, 'Centro de Monitoreo');
  assert.match(text, /Microsoft Authenticator/); assert.match(text, /Google Authenticator/); assert.match(text, /Oracle Mobile Authenticator/);
  assert.ok(text.includes(secret));
  assert.match(text, /[▀-▟]/, 'contiene bloques del QR');
});
