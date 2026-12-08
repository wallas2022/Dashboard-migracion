// Rutas y middleware HTTP de autenticación. Si la autenticación está desactivada, no exige sesión (compatibilidad con la etapa A).
import express from 'express';
import { COOKIE, ROLES, createRateLimiter, createSessionToken, parseCookies, readSessionToken, verifyPassword, verifyTotp } from './auth.js';

const PUBLIC = new Set(['/health', '/session', '/login', '/logout']);
const GENERIC = 'Usuario, contraseña o código incorrectos.';

export function createAuth({ config, store, now = Date.now, limiter = createRateLimiter() }) {
  const router = express.Router();
  const cookie = (token, maxAgeMs) => `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict${config.secureCookie ? '; Secure' : ''}; Max-Age=${Math.floor(maxAgeMs / 1000)}`;
  const ipOf = req => req.ip || req.socket?.remoteAddress || '';

  // Devuelve el usuario activo de la cookie (se revalida contra el almacén: desactivar un usuario cierra su sesión).
  async function current(req) {
    if (!config.enabled) return null;
    const session = readSessionToken(parseCookies(req.headers.cookie)[COOKIE], config.secret, now());
    if (!session) return null;
    const user = await store.get(session.username).catch(() => null);
    return user?.active ? { username: user.username, role: user.role } : null;
  }

  router.get('/session', async (req, res) => {
    if (!config.enabled) return res.json({ authRequired: false, user: null, role: null });
    const user = await current(req);
    res.json({ authRequired: true, user: user?.username ?? null, role: user?.role ?? null });
  });

  router.post('/login', express.json({ limit: '2kb' }), async (req, res) => {
    if (!config.enabled) return res.status(404).json({ error: 'La autenticación está desactivada.' });
    const { username, password, code } = req.body || {};
    const name = typeof username === 'string' ? username.trim().toLowerCase().slice(0, 64) : '';
    const key = name + '|' + ipOf(req), at = now();
    if (limiter.blocked(key, at)) { await store.audit?.('bloqueado', name, ipOf(req)).catch(() => {}); return res.status(429).json({ error: 'Demasiados intentos. Espere 15 minutos e intente de nuevo.' }); }
    const user = name ? await store.get(name).catch(() => null) : null;
    // Siempre se evalúa la contraseña (aunque el usuario no exista) para no revelar por tiempo de respuesta qué usuarios existen.
    const passwordOk = await verifyPassword(typeof password === 'string' ? password : '', user?.passwordHash ?? 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$AAAA');
    const step = user?.active && passwordOk ? verifyTotp(user.totpSecret, code, { nowMs: at, lastStep: user.lastStep }) : null;
    if (!user?.active || !passwordOk || step === null) {
      limiter.fail(key, at); await store.audit?.('fallo', name, ipOf(req)).catch(() => {});
      return res.status(401).json({ error: GENERIC });
    }
    limiter.clear(key);
    await store.update(user.username, { lastStep: step, lastLogin: new Date(at) });
    await store.audit?.('acceso', user.username, ipOf(req)).catch(() => {});
    res.setHeader('Set-Cookie', cookie(createSessionToken({ username: user.username, role: user.role }, config.secret, { nowMs: at, hours: config.hours }), config.hours * 3600000));
    res.json({ authRequired: true, user: user.username, role: user.role });
  });

  router.post('/logout', async (req, res) => {
    const user = await current(req);
    if (user) await store.audit?.('salida', user.username, ipOf(req)).catch(() => {});
    res.setHeader('Set-Cookie', cookie('', 0));
    res.json({ ok: true });
  });

  // Exige sesión en toda la API salvo health/sesión/login/logout.
  const protect = async (req, res, next) => {
    if (!config.enabled || PUBLIC.has(req.path)) return next();
    const user = await current(req);
    if (!user) return res.status(401).json({ error: 'Sesión requerida.' });
    req.user = user; next();
  };
  const requireRole = role => (req, res, next) => (!config.enabled || req.user?.role === role) ? next() : res.status(403).json({ error: 'Se requiere el rol ' + role + '.' });

  // Gestión de usuarios (solo lectura) para administradores; las altas y cambios se hacen por la línea de comandos del servidor.
  router.get('/admin/users', requireRole('admin'), async (_req, res) => {
    const users = await store.list();
    res.json({ users: users.map(({ username, role, active, createdAt, lastLogin }) => ({ username, role, active, createdAt, lastLogin })), audit: await store.recentAudit?.(50) ?? [] });
  });

  return { router, protect, requireRole, current, ROLES };
}
