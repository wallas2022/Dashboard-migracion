// Almacén de usuarios: PostgreSQL (despliegue) y memoria (pruebas). Contrato: get, create, update, list, close.
import pg from 'pg';

export const USERS_SCHEMA = `CREATE TABLE IF NOT EXISTS users (
  username TEXT PRIMARY KEY, password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'viewer',
  totp_secret TEXT NOT NULL, last_step BIGINT NOT NULL DEFAULT 0, active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_login TIMESTAMPTZ
)`;
export const AUDIT_SCHEMA = `CREATE TABLE IF NOT EXISTS access_log (
  id BIGSERIAL PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT now(), username TEXT, ip TEXT, event TEXT NOT NULL
)`;
const FIELDS = { passwordHash: 'password_hash', role: 'role', totpSecret: 'totp_secret', lastStep: 'last_step', active: 'active', lastLogin: 'last_login' };
const fromRow = row => row && { username: row.username, passwordHash: row.password_hash, role: row.role, totpSecret: row.totp_secret, lastStep: Number(row.last_step), active: row.active, createdAt: row.created_at, lastLogin: row.last_login };

export async function createPgUsers(connectionString, { ssl = false } = {}) {
  const pool = new pg.Pool({ connectionString, max: 3, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000, ssl: ssl ? { rejectUnauthorized: false } : undefined });
  pool.on('error', () => {});
  try { await pool.query(USERS_SCHEMA); await pool.query(AUDIT_SCHEMA); } catch (error) { await pool.end().catch(() => {}); throw error; }
  return {
    kind: 'postgres',
    async get(username) { return fromRow((await pool.query('SELECT * FROM users WHERE username = $1', [username])).rows[0]); },
    async create({ username, passwordHash, role, totpSecret }) { await pool.query('INSERT INTO users (username, password_hash, role, totp_secret) VALUES ($1, $2, $3, $4)', [username, passwordHash, role, totpSecret]); },
    async update(username, patch) {
      const keys = Object.keys(patch).filter(key => FIELDS[key]); if (!keys.length) return;
      await pool.query(`UPDATE users SET ${keys.map((key, i) => `${FIELDS[key]} = $${i + 2}`).join(', ')} WHERE username = $1`, [username, ...keys.map(key => patch[key])]);
    },
    async list() { return (await pool.query('SELECT * FROM users ORDER BY username')).rows.map(fromRow); },
    async audit(event, username, ip) { await pool.query('INSERT INTO access_log (username, ip, event) VALUES ($1, $2, $3)', [username ?? null, ip ?? null, event]); await pool.query("DELETE FROM access_log WHERE at < now() - interval '90 days'").catch(() => {}); },
    async recentAudit(limit = 50) { return (await pool.query('SELECT at, username, ip, event FROM access_log ORDER BY id DESC LIMIT $1', [limit])).rows; },
    close: () => pool.end()
  };
}

export function createMemoryUsers() {
  const users = new Map(), log = [];
  return {
    kind: 'memory',
    async get(username) { const user = users.get(username); return user && { ...user }; },
    async create({ username, passwordHash, role, totpSecret }) {
      if (users.has(username)) throw Object.assign(new Error('duplicado'), { code: '23505' });
      users.set(username, { username, passwordHash, role, totpSecret, lastStep: 0, active: true, createdAt: new Date(), lastLogin: null });
    },
    async update(username, patch) { Object.assign(users.get(username), patch); },
    async list() { return [...users.values()].map(user => ({ ...user })).sort((a, b) => a.username.localeCompare(b.username)); },
    async audit(event, username, ip) { log.push({ at: new Date(), username: username ?? null, ip: ip ?? null, event }); },
    async recentAudit(limit = 50) { return log.slice(-limit).reverse(); },
    close: async () => {}
  };
}

// Abre el almacén de usuarios con la misma configuración de PostgreSQL que el historial (DATABASE_URL o PGHOST/PGUSER/...).
export const openUsers = env => {
  if (!env.DATABASE_URL && !env.PGHOST) throw new Error('La autenticación requiere PostgreSQL (DATABASE_URL o PGHOST).');
  return createPgUsers(env.DATABASE_URL || undefined, { ssl: env.DATABASE_SSL === 'true' });
};
