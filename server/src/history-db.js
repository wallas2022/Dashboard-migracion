// Base de datos propia de la plataforma (SQLite local, archivo único): historial de métricas del monitoreo.
// No toca los servidores monitoreados: ellos siguen siendo de solo lectura.
// Requiere Node con `node:sqlite` (22.13 o superior). Si no está disponible, el monitoreo sigue sin historial.
import fs from 'node:fs';
import path from 'node:path';

export const MAX_RETENTION_HOURS = 720; // un mes
export const RANGES = { '1h': 1, '6h': 6, '24h': 24, '7d': 168, '30d': 720 };
export const DEFAULT_RANGE = '24h';
export const MAX_POINTS = 360; // puntos por gráfica: se agrupa en el servidor
const HEALTH_NAME = ['HEALTHY', 'PARTIALLY_HEALTHY', 'NOT_HEALTHY'];
const PRUNE_EVERY_MS = 3600000;

let sqlite = null;
try { sqlite = await import('node:sqlite'); } catch { /* sin soporte: createHistoryDb devuelve null */ }
export const sqliteAvailable = () => sqlite != null;

export const retentionHours = value => {
  const hours = Number(value);
  return Number.isFinite(hours) && hours > 0 ? Math.min(hours, MAX_RETENTION_HOURS) : MAX_RETENTION_HOURS;
};
export const rangeHours = range => RANGES[range] ?? RANGES[DEFAULT_RANGE];
export const normalizeRange = range => (range in RANGES ? range : DEFAULT_RANGE);
// Los relojes de Guatemala se guardan como "UTC aparente" (segundos), igual que el resto de la plataforma.
export const toStamp = seconds => new Date(seconds * 1000).toISOString().slice(0, 19).replace('T', ' ');
const rounded = value => value == null ? null : Math.round(Number(value) * 10) / 10;
// Fila agrupada (SQLite o PostgreSQL) -> punto del historial que publica la API.
export const mapBucket = row => ({
  t: toStamp(Number(row.bucket)), samples: Number(row.n),
  huawei: rounded(row.tx), huaweiMax: rounded(row.tx_max), huaweiMain: rounded(row.tx_main), huaweiSync: rounded(row.tx_sync), huaweiAll: rounded(row.tx_all),
  haSendKb: row.send_kb == null ? null : Number(row.send_kb), haRedoKb: row.redo_kb == null ? null : Number(row.redo_kb),
  haHealth: row.health_rank == null ? null : HEALTH_NAME[Number(row.health_rank)], haBadState: row.bad_state ?? null
});
// Tamaño de cubeta (s) para que el rango entre en MAX_POINTS puntos.
export const bucketSeconds = (hours) => Math.max(60, Math.ceil(hours * 3600 / MAX_POINTS / 60) * 60);
export const toSeconds = stamp => Math.floor(Date.parse(String(stamp).slice(0, 19).replace(' ', 'T') + 'Z') / 1000);

export function createHistoryDb(file, { retainHours = MAX_RETENTION_HOURS } = {}) {
  if (!sqlite) return null;
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new sqlite.DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout = 8000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS samples (
      ecosystem TEXT NOT NULL, ts INTEGER NOT NULL,
      tx REAL, tx_main REAL, tx_sync REAL, tx_all REAL,
      ha_state TEXT, ha_health TEXT, ha_send_kb INTEGER, ha_redo_kb INTEGER,
      PRIMARY KEY (ecosystem, ts)
    ) WITHOUT ROWID;`);
  // Bases creadas antes de la serie de transacciones totales: agrega la columna.
  if (!db.prepare('PRAGMA table_info(samples)').all().some(col => col.name === 'tx_all')) db.exec('ALTER TABLE samples ADD COLUMN tx_all REAL');
  const insert = db.prepare(`INSERT OR REPLACE INTO samples (ecosystem, ts, tx, tx_main, tx_sync, tx_all, ha_state, ha_health, ha_send_kb, ha_redo_kb)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const prune = db.prepare('DELETE FROM samples WHERE ts < ?');
  const select = db.prepare(`SELECT (ts / CAST(?1 AS INTEGER)) * CAST(?1 AS INTEGER) AS bucket, COUNT(*) AS n,
      AVG(tx) AS tx, MAX(tx) AS tx_max, AVG(tx_main) AS tx_main, AVG(tx_sync) AS tx_sync, AVG(tx_all) AS tx_all,
      MAX(ha_send_kb) AS send_kb, MAX(ha_redo_kb) AS redo_kb,
      MAX(CASE ha_health WHEN 'NOT_HEALTHY' THEN 2 WHEN 'PARTIALLY_HEALTHY' THEN 1 WHEN 'HEALTHY' THEN 0 END) AS health_rank,
      MAX(CASE WHEN ha_state <> 'SYNCHRONIZED' THEN ha_state END) AS bad_state
    FROM samples WHERE ecosystem = ?2 AND ts >= ?3 GROUP BY bucket ORDER BY bucket`);
  let lastPrune = 0;
  return {
    // point: { t: 'yyyy-MM-dd HH:mm:ss', tx, txMain, txSync, ha: { state, health, logSendQueueKb, redoQueueKb } }. Una muestra por minuto.
    append(ecosystem, point, nowMs = Date.now()) {
      const ts = Math.floor(toSeconds(point.t) / 60) * 60, ha = point.ha;
      insert.run(ecosystem, ts, point.tx ?? null, point.txMain ?? null, point.txSync ?? null, point.txAll ?? null, ha?.state ?? null, ha?.health ?? null, ha?.logSendQueueKb ?? null, ha?.redoQueueKb ?? null);
      if (nowMs - lastPrune >= PRUNE_EVERY_MS) { prune.run(ts - retainHours * 3600); lastPrune = nowMs; }
    },
    // Devuelve hasta MAX_POINTS cubetas del rango, con promedio y máximo por cubeta.
    read(ecosystem, range, localNowMs) {
      const hours = Math.min(rangeHours(range), retainHours), nowS = Math.floor(localNowMs / 1000);
      const bucketS = bucketSeconds(hours);
      return select.all(bucketS, ecosystem, nowS - hours * 3600).map(mapBucket);
    },
    count: () => Number(db.prepare('SELECT COUNT(*) AS n FROM samples').get().n),
    close: () => db.close()
  };
}
