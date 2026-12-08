// Selección del almacén del historial: PostgreSQL si hay DATABASE_URL (despliegue), SQLite local si no (desarrollo).
import path from 'node:path';
import { createHistoryDb } from './history-db.js';
import { createPgHistory } from './history-pg.js';

// PostgreSQL se usa con DATABASE_URL o con las variables estándar PGHOST/PGUSER/PGPASSWORD/PGDATABASE (así la contraseña no necesita codificarse en una URL).
export const historyConfig = (env, runtimeDir) => ({
  databaseUrl: env.DATABASE_URL || '',
  postgres: Boolean(env.DATABASE_URL || env.PGHOST),
  ssl: env.DATABASE_SSL === 'true',
  sqliteFile: env.MONITOR_DB_PATH || path.join(runtimeDir, 'monitor.db')
});

// Devuelve { kind, append, read, count, close } con métodos asíncronos, o null si no hay almacén disponible.
export async function openHistory({ databaseUrl, postgres = Boolean(databaseUrl), sqliteFile, ssl, retainHours }) {
  if (postgres) return createPgHistory(databaseUrl || undefined, { retainHours, ssl });
  const db = createHistoryDb(sqliteFile, { retainHours });
  if (!db) return null;
  return { kind: 'sqlite', append: async (...args) => db.append(...args), read: async (...args) => db.read(...args), count: async () => db.count(), close: async () => db.close() };
}
