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
import { createAuth } from '../src/auth-http.js';
import { createSessionToken, COOKIE } from '../src/auth.js';
import { createMemoryUsers } from '../src/users-store.js';
import { readFile } from 'node:fs/promises';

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

test('en modo live se ignora ?scenario= y cualquier parámetro de demo', async () => {
  const demoPg = (await import('../src/demo-arcadia.js')).demoPgData('normal', config);
  let demoCalls = 0;
  const monitor = { collect: async () => demoPg, close() {} };
  const service = createArcadiaService({ env: {}, config, monitor, nodes: async () => (await import('../src/demo-arcadia.js')).demoHttp('normal', config) });
  const api = await serve({ arcadia: arcadiaHandler({ mode: 'live', service, demo: () => { demoCalls++; return {}; } }) });
  try {
    const r = await api.get('/api/ecosystems/arcadia?scenario=incidente-0712&mode=demo&demo=1&range=1h');
    assert.equal(r.status, 200);
    assert.equal(r.body.mode, 'live');
    assert.ok(!('scenario' in r.body));
    assert.equal(r.body.kpis.connections.total, 120);          // datos del conector, no del escenario del incidente
    assert.equal(demoCalls, 0);
    assert.equal(r.body.range, '1h');
  } finally { api.close(); await service.close(); }
});

test('con AUTH_ENABLED=true, /api/ecosystems y /api/ecosystems/:id exigen sesión (401 sin cookie)', async () => {
  const store = createMemoryUsers(), clock = { now: 1700000000000 }, secret = 's'.repeat(32);
  await store.create({ username: 'ana', passwordHash: 'x', role: 'viewer', totpSecret: 'ABC' });
  const auth = createAuth({ config: { enabled: true, secret, hours: 8, secureCookie: false, issuer: 'x' }, store, now: () => clock.now });
  // Mismo orden que index.js: primero la protección de /api, después las rutas de ecosistemas
  const app = express();
  app.use('/api', auth.protect); app.use('/api', auth.router);
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/api/ecosystems', (_req, res) => res.json({ ecosystems }));
  app.use('/api', createEcosystemRouter({ ecosystems, handlers: { controller: (req, res) => res.json(demoCorte(req.query.range)), arcadia: arcadiaHandler({ mode: 'demo', demo: o => demoArcadia(config, o) }) } }));
  const server = await new Promise(resolve => { const s2 = app.listen(0, '127.0.0.1', () => resolve(s2)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const path of ['/api/ecosystems', '/api/ecosystems/arcadia', '/api/ecosystems/controller', '/api/ecosystems/arcadia?scenario=incidente-0712']) {
      assert.equal((await fetch(base + path)).status, 401, path);
    }
    const token = createSessionToken({ username: 'ana', role: 'viewer' }, secret, { nowMs: clock.now, hours: 1 });
    const headers = { cookie: `${COOKIE}=${token}` };
    assert.equal((await fetch(base + '/api/ecosystems', { headers })).status, 200);
    assert.equal((await fetch(base + '/api/ecosystems/arcadia', { headers })).status, 200);
    assert.equal((await fetch(base + '/api/health')).status, 200);     // health sigue siendo público
  } finally { server.close(); }
  // y en el servidor real la protección se registra antes que cualquier ruta de ecosistemas
  const source = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
  const at = text => source.indexOf(text);
  assert.ok(at("app.use('/api', auth.protect)") > 0);
  assert.ok(at("app.use('/api', auth.protect)") < at("app.get('/api/ecosystems'"));
  assert.ok(at("app.use('/api', auth.protect)") < at("createEcosystemRouter("));
});

test('ARCADIA_HTTP_ENABLED=false: fase solo PostgreSQL, sin sondeos y respuesta ok (por defecto está activado)', async () => {
  const { arcadiaSettings } = await import('../src/arcadia/config.js');
  assert.equal(arcadiaSettings({}).httpEnabled, true);
  assert.equal(arcadiaSettings({ ARCADIA_HTTP_ENABLED: 'false' }).httpEnabled, false);
  const demo = await import('../src/demo-arcadia.js');
  const monitor = { collect: async () => demo.demoPgData('normal', config), close() {} };
  const appended = [];
  const store = { appendHistory: async p => { appended.push(p); }, readHistory: async () => [], enabled: async () => true, kind: () => 'sqlite', close() {} };
  const service = createArcadiaService({ env: { ARCADIA_HTTP_ENABLED: 'false' }, config, monitor, store });   // sin "nodes" inyectado: si intentara sondear, llegaría a IP reales
  const r = await service.get('1h');
  assert.equal(r.httpStatus, 200);
  assert.equal(r.body.status, 'ok');
  assert.equal(r.body.httpEnabled, false);
  assert.equal(r.body.nodes.unavailable, true);
  assert.match(r.body.nodes.reason, /ARCADIA_HTTP_ENABLED=false/);
  assert.equal(r.body.warnings.length, 0);
  assert.equal(r.body.db.a1.status, 'ok');                       // PostgreSQL funciona
  assert.equal(appended[0].httpDown, null);
  assert.equal(appended[0].connMax, 197);                        // el historial guarda el cupo usable (200 − 3), no max_connections
  const on = createArcadiaService({ env: {}, config, monitor, nodes: async () => demo.demoHttp('normal', config) });
  assert.equal((await on.get()).body.httpEnabled, true);
});
