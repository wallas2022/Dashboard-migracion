import assert from 'node:assert/strict';
import test from 'node:test';
import { sqliteAvailable } from '../src/history-db.js';
import { openArcadiaHistory } from '../src/arcadia/history.js';

const NOW = Date.parse('2026-12-08T10:00:00Z'); // reloj de Guatemala como "UTC aparente"
const stamp = ms => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const point = (ms, over = {}) => ({ t: stamp(ms), connTotal: 100, connActive: 20, connIdleTx: 1, connMax: 197, longQ: 0, maxQS: 0, manualActive: 0, blocked: 0, manualMaxS: 0, replLagS: 0.4, httpDown: 0, httpSlow: 0, saturated: 0, ...over });

const backends = [];
if (sqliteAvailable()) backends.push(['SQLite', retainHours => openArcadiaHistory({ sqliteFile: ':memory:', retainHours })]);
if (process.env.HISTORY_TEST_DATABASE_URL) backends.push(['PostgreSQL', async retainHours => {
  const url = process.env.HISTORY_TEST_DATABASE_URL;
  await (await openArcadiaHistory({ databaseUrl: url })).close();
  const { default: pg } = await import('pg'); const client = new pg.Client({ connectionString: url });
  await client.connect(); await client.query('TRUNCATE arcadia_samples'); await client.end();
  return openArcadiaHistory({ databaseUrl: url, retainHours });
}]);

for (const [name, open] of backends) {
  test(`[${name}] guarda una muestra por minuto y la lee con el máximo de cada cubeta`, async () => {
    const db = await open(720);
    await db.append(point(NOW - 60000), NOW);
    await db.append(point(NOW - 60000 + 20000, { connTotal: 110 }), NOW);       // mismo minuto: reemplaza
    await db.append(point(NOW, { connTotal: 187, maxQS: 1740, manualMaxS: 14040, longQ: 56, manualActive: 1, httpDown: 1, saturated: 0 }), NOW);
    assert.equal(await db.count(), 2);
    const rows = await db.read('1h', NOW);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].connTotal, 110);
    assert.deepEqual([rows[1].connTotal, rows[1].maxQS, rows[1].longQ, rows[1].manualActive, rows[1].httpDown, rows[1].connMax], [187, 1740, 56, 1, 1, 197]);
    assert.equal(rows[1].manualMaxS, 14040);
    assert.equal(rows[1].t, stamp(NOW).slice(0, 17) + '00');
    const day = await db.read('24h', NOW);                                      // cubetas más grandes: el pico se conserva
    assert.equal(Math.max(...day.map(r => r.connTotal)), 187);
    assert.ok(day.reduce((n, r) => n + r.samples, 0) === 2);
    await db.close();
  });

  test(`[${name}] conserva nulos (fuente sin datos), saturación y retención`, async () => {
    const db = await open(1);
    await db.append(point(NOW - 3 * 3600000), NOW);                             // fuera de la retención de 1 h
    await db.append(point(NOW, { connTotal: null, connMax: null, longQ: null, saturated: 1 }), NOW);
    const rows = await db.read('30d', NOW);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].connTotal, null);
    assert.equal(rows[0].saturated, 1);
    await db.close();
  });
}
test('la retención nunca supera 720 h en el historial de Arcadia', async () => {
  const { MAX_RETENTION_HOURS } = await import('../src/history-db.js');
  assert.equal(MAX_RETENTION_HOURS, 720);
});
