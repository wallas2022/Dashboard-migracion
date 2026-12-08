import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_POINTS, MAX_RETENTION_HOURS, normalizeRange, rangeHours, retentionHours, sqliteAvailable } from '../src/history-db.js';
import { openHistory } from '../src/history.js';
import { createPgHistory } from '../src/history-pg.js';

const NOW = Date.parse('2026-12-08T10:00:00Z'); // reloj de Guatemala como "UTC aparente"
const stamp = ms => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const ha = (health, redo = 0, send = 0, state = 'SYNCHRONIZED') => ({ state, health, redoQueueKb: redo, logSendQueueKb: send });

test('la retención nunca supera un mes y los rangos desconocidos usan 24 h', () => {
  assert.equal(MAX_RETENTION_HOURS, 720);
  assert.equal(retentionHours(48), 48);
  assert.equal(retentionHours(5000), 720);
  assert.equal(retentionHours('x'), 720);
  assert.equal(normalizeRange('30d'), '30d');
  assert.equal(normalizeRange('1y'), '24h');
  assert.equal(rangeHours('7d'), 168);
});

// El mismo conjunto de pruebas corre contra cada almacén. PostgreSQL solo si hay HISTORY_TEST_DATABASE_URL (p. ej. el contenedor de docker-compose).
const backends = [];
if (sqliteAvailable()) backends.push(['SQLite', retainHours => openHistory({ sqliteFile: ':memory:', retainHours })]);
if (process.env.HISTORY_TEST_DATABASE_URL) backends.push(['PostgreSQL', async retainHours => {
  const url = process.env.HISTORY_TEST_DATABASE_URL;
  await (await createPgHistory(url)).close(); // crea el esquema
  const { default: pg } = await import('pg'); const client = new pg.Client({ connectionString: url });
  await client.connect(); await client.query('TRUNCATE samples'); await client.end();
  return createPgHistory(url, { retainHours });
}]);

for (const [name, open] of backends) {
  test(`[${name}] guarda una muestra por minuto con transacciones y alta disponibilidad`, async () => {
    const db = await open(720);
    await db.append('controller', { t: stamp(NOW - 60000), tx: 100, txMain: 90, txSync: 10, ha: ha('HEALTHY', 5, 1) }, NOW);
    await db.append('controller', { t: stamp(NOW - 60000 + 20000), tx: 120, ha: ha('HEALTHY') }, NOW); // mismo minuto: reemplaza
    await db.append('controller', { t: stamp(NOW), tx: 140, txAll: 1400, ha: ha('NOT_HEALTHY', 900, 30, 'NOT SYNCHRONIZING') }, NOW);
    assert.equal(await db.count(), 2);
    const rows = await db.read('controller', '1h', NOW);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].huawei, 120);
    assert.equal(rows[1].huaweiAll, 1400, 'transacciones totales');
    assert.equal(rows[0].huaweiAll, null);
    assert.equal(rows[1].haHealth, 'NOT_HEALTHY');
    assert.equal(rows[1].haRedoKb, 900);
    assert.equal(rows[1].haBadState, 'NOT SYNCHRONIZING');
    assert.deepEqual(await db.read('otro-ecosistema', '1h', NOW), []);
    await db.close();
  });

  test(`[${name}] un mes de datos se agrupa en no más de MAX_POINTS cubetas conservando promedio, máximo y el peor estado`, async () => {
    const db = await open(720);
    for (let m = 30 * 24 * 60; m >= 0; m -= 30) await db.append('controller', { t: stamp(NOW - m * 60000), tx: m % 100, ha: ha(m === 990 ? 'NOT_HEALTHY' : 'HEALTHY', m === 990 ? 5000 : 0) }, NOW);
    assert.ok(await db.count() >= 1400);
    const rows = await db.read('controller', '30d', NOW);
    assert.ok(rows.length <= MAX_POINTS + 1 && rows.length > 100, `cubetas: ${rows.length}`);
    assert.ok(Math.max(...rows.map(r => r.huaweiMax)) >= 90);
    assert.equal(rows.filter(r => r.haHealth === 'NOT_HEALTHY').length, 1, 'el episodio no saludable no se pierde al agrupar');
    assert.equal(Math.max(...rows.map(r => r.haRedoKb)), 5000);
    await db.close();
  });

  test(`[${name}] lo anterior a la retención se elimina`, async () => {
    const db = await open(48);
    await db.append('controller', { t: stamp(NOW - 100 * 3600000), tx: 1 }, NOW - 100 * 3600000);
    await db.append('controller', { t: stamp(NOW), tx: 2 }, NOW);
    assert.equal(await db.count(), 1);
    await db.close();
  });
}

test('sin DATABASE_URL se usa SQLite y con DATABASE_URL inalcanzable el error es claro y no cuelga', async () => {
  if (sqliteAvailable()) assert.equal((await openHistory({ sqliteFile: ':memory:' })).kind, 'sqlite');
  await assert.rejects(openHistory({ databaseUrl: 'postgres://u:p@127.0.0.1:1/x' }), /ECONNREFUSED|connect/i);
});

test('una base SQLite creada antes de las transacciones totales se actualiza sola', { skip: !sqliteAvailable() && 'node:sqlite no disponible' }, async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'hist-'));
  try {
    const file = join(dir, 'viejo.db');
    const old = new DatabaseSync(file);
    old.exec('CREATE TABLE samples (ecosystem TEXT NOT NULL, ts INTEGER NOT NULL, tx REAL, tx_main REAL, tx_sync REAL, ha_state TEXT, ha_health TEXT, ha_send_kb INTEGER, ha_redo_kb INTEGER, PRIMARY KEY (ecosystem, ts)) WITHOUT ROWID');
    old.prepare('INSERT INTO samples (ecosystem, ts, tx) VALUES (?, ?, ?)').run('controller', Math.floor(NOW / 1000) - 120, 7);
    old.close();
    const db = await openHistory({ sqliteFile: file });
    await db.append('controller', { t: stamp(NOW), tx: 9, txAll: 90 }, NOW);
    const rows = await db.read('controller', '1h', NOW);
    assert.deepEqual(rows.map(r => [r.huawei, r.huaweiAll]), [[7, null], [9, 90]], 'conserva lo anterior y guarda lo nuevo');
    await db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
