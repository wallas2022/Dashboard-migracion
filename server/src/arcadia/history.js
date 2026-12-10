// Historial de Arcadia (tabla arcadia_samples, una fila por minuto) en la base propia: PostgreSQL (despliegue) o SQLite (solo desarrollo).
// Mismo patrón que history.js / history-pg.js / history-db.js; la lectura agrupa por rango tomando el MÁXIMO de cada cubeta (lo que importa en un incidente es el pico).
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { MAX_RETENTION_HOURS, bucketSeconds, rangeHours, toSeconds, toStamp } from '../history-db.js';

const PRUNE_EVERY_MS = 3600000;
const ECOSYSTEM = 'arcadia';
export const COLUMNS = ['conn_total', 'conn_active', 'conn_idle_tx', 'conn_max', 'long_q', 'max_q_s', 'manual_active', 'blocked', 'manual_max_s', 'repl_lag_s', 'http_down', 'http_slow', 'saturated'];
const POINT_KEYS = ['connTotal', 'connActive', 'connIdleTx', 'connMax', 'longQ', 'maxQS', 'manualActive', 'blocked', 'manualMaxS', 'replLagS', 'httpDown', 'httpSlow', 'saturated'];
const camel = key => POINT_KEYS[COLUMNS.indexOf(key)];
const values = point => POINT_KEYS.map(key => point[key] ?? null);
const maxList = COLUMNS.map(col => `MAX(${col}) AS ${col}`).join(', ');
const rounded = value => value == null ? null : Math.round(Number(value) * 10) / 10;

export const mapArcadiaBucket = row => ({
  t: toStamp(Number(row.bucket)), samples: Number(row.n),
  ...Object.fromEntries(COLUMNS.map(col => [camel(col), rounded(row[col])]))
});

export const PG_SCHEMA = `CREATE TABLE IF NOT EXISTS arcadia_samples (
  ts BIGINT PRIMARY KEY, conn_total INTEGER, conn_active INTEGER, conn_idle_tx INTEGER, conn_max INTEGER, long_q INTEGER, max_q_s INTEGER,
  manual_active INTEGER, blocked INTEGER, manual_max_s INTEGER, repl_lag_s DOUBLE PRECISION, http_down INTEGER, http_slow INTEGER, saturated INTEGER)`;

async function createPgArcadiaHistory(connectionString, { retainHours, ssl }) {
  const pool = new pg.Pool({ connectionString, max: 2, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000, ssl: ssl ? { rejectUnauthorized: false } : undefined });
  pool.on('error', () => {});
  try { await pool.query(PG_SCHEMA); await pool.query('ALTER TABLE arcadia_samples ADD COLUMN IF NOT EXISTS manual_max_s INTEGER'); } catch (error) { await pool.end().catch(() => {}); throw error; }
  const upsert = `INSERT INTO arcadia_samples (ts, ${COLUMNS.join(', ')}) VALUES ($1, ${COLUMNS.map((_, i) => '$' + (i + 2)).join(', ')})
    ON CONFLICT (ts) DO UPDATE SET ${COLUMNS.map(col => `${col} = EXCLUDED.${col}`).join(', ')}`;
  const select = `SELECT (ts / $1::bigint) * $1::bigint AS bucket, COUNT(*)::int AS n, ${maxList} FROM arcadia_samples WHERE ts >= $2 GROUP BY bucket ORDER BY bucket`;
  let lastPrune = 0;
  return {
    kind: 'postgres',
    async append(point, nowMs = Date.now()) {
      const ts = Math.floor(toSeconds(point.t) / 60) * 60;
      await pool.query(upsert, [ts, ...values(point)]);
      if (nowMs - lastPrune >= PRUNE_EVERY_MS) { lastPrune = nowMs; await pool.query('DELETE FROM arcadia_samples WHERE ts < $1', [ts - retainHours * 3600]); }
    },
    async read(range, localNowMs) {
      const hours = Math.min(rangeHours(range), retainHours), nowS = Math.floor(localNowMs / 1000);
      return (await pool.query(select, [bucketSeconds(hours), nowS - hours * 3600])).rows.map(mapArcadiaBucket);
    },
    async count() { return Number((await pool.query('SELECT COUNT(*)::int AS n FROM arcadia_samples')).rows[0].n); },
    close: () => pool.end()
  };
}

async function createSqliteArcadiaHistory(file, { retainHours }) {
  let sqlite; try { sqlite = await import('node:sqlite'); } catch { return null; }
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new sqlite.DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout = 8000; PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS arcadia_samples (ts INTEGER PRIMARY KEY, ${COLUMNS.map(col => col + ' REAL').join(', ')}) WITHOUT ROWID;`);
  if (!db.prepare('PRAGMA table_info(arcadia_samples)').all().some(col => col.name === 'manual_max_s')) db.exec('ALTER TABLE arcadia_samples ADD COLUMN manual_max_s REAL');
  const insert = db.prepare(`INSERT OR REPLACE INTO arcadia_samples (ts, ${COLUMNS.join(', ')}) VALUES (?, ${COLUMNS.map(() => '?').join(', ')})`);
  const prune = db.prepare('DELETE FROM arcadia_samples WHERE ts < ?');
  const select = db.prepare(`SELECT (ts / CAST(?1 AS INTEGER)) * CAST(?1 AS INTEGER) AS bucket, COUNT(*) AS n, ${maxList} FROM arcadia_samples WHERE ts >= ?2 GROUP BY bucket ORDER BY bucket`);
  let lastPrune = 0;
  return {
    kind: 'sqlite',
    append: async (point, nowMs = Date.now()) => {
      const ts = Math.floor(toSeconds(point.t) / 60) * 60;
      insert.run(ts, ...values(point));
      if (nowMs - lastPrune >= PRUNE_EVERY_MS) { prune.run(ts - retainHours * 3600); lastPrune = nowMs; }
    },
    read: async (range, localNowMs) => {
      const hours = Math.min(rangeHours(range), retainHours), nowS = Math.floor(localNowMs / 1000);
      return select.all(bucketSeconds(hours), nowS - hours * 3600).map(mapArcadiaBucket);
    },
    count: async () => Number(db.prepare('SELECT COUNT(*) AS n FROM arcadia_samples').get().n),
    close: async () => db.close()
  };
}

// config: la misma de historyConfig() (databaseUrl, postgres, ssl, sqliteFile) + retainHours.
export async function openArcadiaHistory({ databaseUrl, postgres = Boolean(databaseUrl), sqliteFile, ssl, retainHours = MAX_RETENTION_HOURS }) {
  if (postgres) return createPgArcadiaHistory(databaseUrl || undefined, { retainHours, ssl });
  return createSqliteArcadiaHistory(sqliteFile, { retainHours });
}

// Almacén tolerante a fallos (reintenta cada 30 s si la base no está disponible), como el de Controller.
export function createArcadiaStore(config) {
  let db = null, opening = null, retryAt = 0;
  const open = () => {
    if (db) return Promise.resolve(db);
    if (!config || Date.now() < retryAt) return Promise.resolve(null);
    opening ||= openArcadiaHistory(config).then(handle => { db = handle; return db; })
      .catch(error => { retryAt = Date.now() + 30000; console.error('Historial de Arcadia no disponible, se reintentará: ' + error.message); return null; })
      .finally(() => { opening = null; });
    return opening;
  };
  const guard = async fn => { try { return await fn(await open()); } catch (error) { if (db) console.error('Error del historial de Arcadia: ' + error.message); return null; } };
  return {
    async enabled() { return (await open()) != null; },
    kind: () => db?.kind ?? null,
    appendHistory: (point, nowMs) => guard(h => h?.append(point, nowMs)),
    async readHistory(range, localNowMs) { return (await guard(h => h?.read(range, localNowMs))) ?? []; },
    close: () => db?.close()
  };
}
export const nullArcadiaStore = { enabled: async () => false, kind: () => null, appendHistory: async () => null, readHistory: async () => [], close() {} };
export { ECOSYSTEM };
