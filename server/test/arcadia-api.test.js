import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { parseArcadiaConfig } from '../src/arcadia/config.js';
import { arcadiaHandler, createEcosystemRouter } from '../src/arcadia/routes.js';
import { createArcadiaService } from '../src/arcadia/service.js';
import { demoArcadia } from '../src/demo-arcadia.js';
import { demoCorte } from '../src/demo-corte.js';
import { loadEcosystems } from '../src/ecosystems.js';

const config = parseArcadiaConfig(readFileSync(new URL('../../config/arcadia.json', import.meta.url), 'utf8'));
const ecosystems = loadEcosystems(fileURLToPath(new URL('../../config/ecosystems.json', import.meta.url)));

async function serve(handlers) {
  const app = express(); app.use('/api', createEcosystemRouter({ ecosystems, handlers }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const get = async path => { const r = await fetch(`http://127.0.0.1:${server.address().port}${path}`); return { status: r.status, body: await r.json() }; };
  return { get, close: () => server.close() };
}

test('contrato de /api/ecosystems/arcadia en demo (escenarios y rango)', async () => {
  const api = await serve({ controller: (req, res) => res.json(demoCorte(req.query.range)), arcadia: arcadiaHandler({ mode: 'demo', service: null, demo: o => demoArcadia(config, o) }) });
  try {
    const { status, body } = await api.get('/api/ecosystems/arcadia?scenario=incidente-0712&range=6h');
    assert.equal(status, 200);
    for (const key of ['generatedAt', 'mode', 'status', 'warnings', 'kpis', 'db', 'nodes', 'history', 'range']) assert.ok(key in body, key);
    assert.match(body.generatedAt, /Z$/);
    assert.equal(body.mode, 'demo'); assert.equal(body.range, '6h'); assert.equal(body.scenario, 'incidente-0712');
    assert.deepEqual(Object.keys(body.kpis).sort(), ['activeQueries', 'connections', 'longestManual', 'longestQuery', 'manualSessions', 'nodesDown']);
    for (const key of ['a1', 'a2', 'a3', 'a4', 'a6', 'a7', 'a8']) assert.ok(body.db[key], key);
    assert.deepEqual(body.nodes.map(n => n.key), ['PRODUCCION_A', 'PRODUCCION_B', 'PRODUCCION_C']);
    assert.deepEqual(Object.keys(body.history[0]).sort(), ['blocked', 'connActive', 'connIdleTx', 'connMax', 'connTotal', 'httpDown', 'httpSlow', 'longQ', 'manualActive', 'manualMaxS', 'maxQS', 'replLagS', 'samples', 'saturated', 't']);
    assert.doesNotMatch(body.history[0].t, /Z$/);                     // hora local de Guatemala sin Z
    const normal = await api.get('/api/ecosystems/arcadia');
    assert.equal(normal.body.scenario, 'normal');
  } finally { api.close(); }
});

test('Controller responde lo mismo por la API genérica; ecosistemas inexistentes o planificados dan 404', async () => {
  const api = await serve({ controller: (req, res) => res.json(demoCorte(req.query.range)), arcadia: arcadiaHandler({ mode: 'demo', demo: o => demoArcadia(config, o) }) });
  try {
    const { status, body } = await api.get('/api/ecosystems/controller?range=1h');
    assert.equal(status, 200);
    assert.ok(body.kpis && body.nodes);
    assert.equal((await api.get('/api/ecosystems/oracle')).status, 404);     // planificado
    assert.equal((await api.get('/api/ecosystems/nada')).status, 404);
  } finally { api.close(); }
});

test('en live y sin ARCADIA_ENABLED responde 503; con el servicio responde su cuerpo y su código', async () => {
  const off = await serve({ arcadia: arcadiaHandler({ mode: 'live', service: null }) });
  try { assert.equal((await off.get('/api/ecosystems/arcadia')).status, 503); } finally { off.close(); }
  const monitor = { collect: async () => { throw Object.assign(new Error('x'), { category: 'unreachable' }); }, close() {} };
  const service = createArcadiaService({ env: {}, config, monitor, nodes: async () => { throw new Error('sin red'); } });
  const on = await serve({ arcadia: arcadiaHandler({ mode: 'live', service }) });
  try { const r = await on.get('/api/ecosystems/arcadia'); assert.equal(r.status, 503); assert.equal(r.body.status, 'error'); assert.equal(r.body.warnings.length, 2); } finally { on.close(); await service.close(); }
});

test('el servicio comparte la consulta 15 s, guarda una muestra y devuelve el historial', async () => {
  let calls = 0, appended = [], t = Date.parse('2026-12-10T18:00:00Z');
  const monitor = { collect: async () => { calls++; return (await import('../src/demo-arcadia.js')).demoPgData('normal', config); }, close() {} };
  const store = { appendHistory: async p => { appended.push(p); }, readHistory: async () => [{ t: 'x' }], enabled: async () => true, kind: () => 'sqlite', close() {} };
  const service = createArcadiaService({ env: {}, config, monitor, store, now: () => t, nodes: async () => (await import('../src/demo-arcadia.js')).demoHttp('normal', config) });
  const a = await service.get('1h'), b = await service.get('7d');
  assert.equal(calls, 1); assert.equal(appended.length, 1);
  assert.equal(a.body.range, '1h'); assert.equal(b.body.range, '7d');
  assert.equal(a.body.historyStore, 'sqlite'); assert.deepEqual(a.body.history, [{ t: 'x' }]);
  assert.equal(a.body.mode, 'live'); assert.equal(a.httpStatus, 200);
  assert.equal(appended[0].connTotal, 120);
  assert.match(appended[0].t, /^2026-12-10 12:00:00$/);                      // Guatemala = UTC−6, sin Z
  t += 16000; await service.get(); assert.equal(calls, 2);
});
