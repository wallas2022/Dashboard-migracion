// Historial en PostgreSQL (despliegue). Mismo contrato que history-db.js (SQLite), pero asíncrono.
import pg from 'pg';
import { MAX_RETENTION_HOURS, bucketSeconds, mapBucket, rangeHours, toSeconds } from './history-db.js';

const PRUNE_EVERY_MS = 3600000;
export const SCHEMA = `CREATE TABLE IF NOT EXISTS samples (
  ecosystem TEXT NOT NULL, ts BIGINT NOT NULL,
  tx DOUBLE PRECISION, tx_main DOUBLE PRECISION, tx_sync DOUBLE PRECISION, tx_all DOUBLE PRECISION,
  ha_state TEXT, ha_health TEXT, ha_send_kb BIGINT, ha_redo_kb BIGINT,
  PRIMARY KEY (ecosystem, ts)
)`;
export const MIGRATIONS = ['ALTER TABLE samples ADD COLUMN IF NOT EXISTS tx_all DOUBLE PRECISION'];
const UPSERT = `INSERT INTO samples (ecosystem, ts, tx, tx_main, tx_sync, tx_all, ha_state, ha_health, ha_send_kb, ha_redo_kb)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
  ON CONFLICT (ecosystem, ts) DO UPDATE SET tx = EXCLUDED.tx, tx_main = EXCLUDED.tx_main, tx_sync = EXCLUDED.tx_sync, tx_all = EXCLUDED.tx_all,
    ha_state = EXCLUDED.ha_state, ha_health = EXCLUDED.ha_health, ha_send_kb = EXCLUDED.ha_send_kb, ha_redo_kb = EXCLUDED.ha_redo_kb`;
const SELECT = `SELECT (ts / $1::bigint) * $1::bigint AS bucket, COUNT(*)::int AS n,
    AVG(tx)::float8 AS tx, MAX(tx)::float8 AS tx_max, AVG(tx_main)::float8 AS tx_main, AVG(tx_sync)::float8 AS tx_sync, AVG(tx_all)::float8 AS tx_all,
    MAX(ha_send_kb) AS send_kb, MAX(ha_redo_kb) AS redo_kb,
    MAX(CASE ha_health WHEN 'NOT_HEALTHY' THEN 2 WHEN 'PARTIALLY_HEALTHY' THEN 1 WHEN 'HEALTHY' THEN 0 END) AS health_rank,
    MAX(CASE WHEN ha_state <> 'SYNCHRONIZED' THEN ha_state END) AS bad_state
  FROM samples WHERE ecosystem = $2 AND ts >= $3 GROUP BY bucket ORDER BY bucket`;

export async function createPgHistory(connectionString, { retainHours = MAX_RETENTION_HOURS, ssl = false } = {}) {
  const pool = new pg.Pool({ connectionString, max: 4, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000, ssl: ssl ? { rejectUnauthorized: false } : undefined });
  pool.on('error', () => { /* conexión inactiva perdida: el pool se recompone solo */ });
  try { await pool.query(SCHEMA); for (const sql of MIGRATIONS) await pool.query(sql); } catch (error) { await pool.end().catch(() => {}); throw error; }
  let lastPrune = 0;
  return {
    kind: 'postgres',
    async append(ecosystem, point, nowMs = Date.now()) {
      const ts = Math.floor(toSeconds(point.t) / 60) * 60, ha = point.ha;
      await pool.query(UPSERT, [ecosystem, ts, point.tx ?? null, point.txMain ?? null, point.txSync ?? null, point.txAll ?? null, ha?.state ?? null, ha?.health ?? null, ha?.logSendQueueKb ?? null, ha?.redoQueueKb ?? null]);
      if (nowMs - lastPrune >= PRUNE_EVERY_MS) { lastPrune = nowMs; await pool.query('DELETE FROM samples WHERE ts < $1', [ts - retainHours * 3600]); }
    },
    async read(ecosystem, range, localNowMs) {
      const hours = Math.min(rangeHours(range), retainHours), nowS = Math.floor(localNowMs / 1000);
      const { rows } = await pool.query(SELECT, [bucketSeconds(hours), ecosystem, nowS - hours * 3600]);
      return rows.map(mapBucket);
    },
    async count() { return Number((await pool.query('SELECT COUNT(*)::int AS n FROM samples')).rows[0].n); },
    close: () => pool.end()
  };
}
