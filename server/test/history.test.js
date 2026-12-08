import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_POINTS, MAX_RETENTION_HOURS, createHistoryDb, normalizeRange, rangeHours, retentionHours, sqliteAvailable } from '../src/history-db.js';

const skip = !sqliteAvailable() && 'node:sqlite no disponible';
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

test('guarda una muestra por minuto con transacciones y alta disponibilidad', { skip }, () => {
  const db = createHistoryDb(':memory:');
  db.append('controller', { t: stamp(NOW - 60000), tx: 100, txMain: 90, txSync: 10, ha: ha('HEALTHY', 5, 1) }, NOW);
  db.append('controller', { t: stamp(NOW - 60000 + 20000), tx: 120, ha: ha('HEALTHY') }, NOW); // mismo minuto: reemplaza
  db.append('controller', { t: stamp(NOW), tx: 140, ha: ha('NOT_HEALTHY', 900, 30, 'NOT SYNCHRONIZING') }, NOW);
  assert.equal(db.count(), 2);
  const rows = db.read('controller', '1h', NOW);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].huawei, 120);
  assert.equal(rows[1].haHealth, 'NOT_HEALTHY');
  assert.equal(rows[1].haRedoKb, 900);
  assert.equal(rows[1].haBadState, 'NOT SYNCHRONIZING');
  assert.deepEqual(db.read('otro-ecosistema', '1h', NOW), []);
});

test('un mes de datos se agrupa en no más de MAX_POINTS cubetas conservando promedio, máximo y el peor estado', { skip }, () => {
  const db = createHistoryDb(':memory:');
  for (let m = 30 * 24 * 60; m >= 0; m -= 1) db.append('controller', { t: stamp(NOW - m * 60000), tx: m % 100, ha: ha(m === 1000 ? 'NOT_HEALTHY' : 'HEALTHY', m === 1000 ? 5000 : 0) }, NOW);
  assert.ok(db.count() >= 43000);
  const rows = db.read('controller', '30d', NOW);
  assert.ok(rows.length <= MAX_POINTS + 1 && rows.length > 100, `cubetas: ${rows.length}`);
  assert.ok(Math.max(...rows.map(r => r.huaweiMax)) >= 99);
  assert.equal(rows.filter(r => r.haHealth === 'NOT_HEALTHY').length, 1, 'el episodio no saludable no se pierde al agrupar');
  assert.equal(Math.max(...rows.map(r => r.haRedoKb)), 5000);
  assert.ok(db.read('controller', '1h', NOW).length <= 61);
});

test('lo anterior a la retención se elimina', { skip }, () => {
  const db = createHistoryDb(':memory:', { retainHours: 48 });
  db.append('controller', { t: stamp(NOW - 100 * 3600000), tx: 1 }, NOW - 100 * 3600000);
  db.append('controller', { t: stamp(NOW), tx: 2 }, NOW);
  assert.equal(db.count(), 1);
});
