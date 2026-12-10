import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { parseArcadiaConfig, arcadiaSettings } from '../src/arcadia/config.js';
import { arcadiaQueries, bareIp, createPgMonitor, describePgError, normalize } from '../src/arcadia/pg.js';
import { arcadiaResponse } from '../src/arcadia/response.js';
import { buildArcadiaAlerts } from '../../web/src/alerts-arcadia.js';
import { demoPgData, demoHttp } from '../src/demo-arcadia.js';

const config = parseArcadiaConfig(readFileSync(new URL('../../config/arcadia.json', import.meta.url), 'utf8'));
const settings = arcadiaSettings({ ARCADIA_PG_HOST: 'h', ARCADIA_PG_USER: 'u', ARCADIA_PG_PASSWORD: 'secreto-no-debe-salir', ARCADIA_PG_DATABASE: 'postgres' });

// Pool falso: registra cada consulta y falla como se le indique.
function fakePool({ failWith, rows } = {}) {
  const pool = new EventEmitter();
  pool.queries = []; pool.options = null;
  pool.query = async (text, values) => {
    pool.queries.push(text);
    if (failWith) throw failWith;
    return { rows: rows(text, values) };
  };
  pool.end = async () => {};
  return pool;
}
const demoRows = () => {
  const d = demoPgData('normal', config);
  return text => {
    if (/SHOW server_version/.test(text)) return [{ server_version: '15.10' }];
    if (/current_setting\('max_connections'\)/.test(text)) return [{ total: d.a1.total, active: d.a1.active, idle: d.a1.idle, idle_tx: d.a1.idleTx, max: 200, reserved: 3 }];
    if (/over_many/.test(text)) return [{ over_many: 0, over_warn: 0, over_crit: 0, max_s: 0 }];
    if (/FROM pg_stat_replication/.test(text)) return [{ application_name: 'walreceiver', ip: null, state: 'streaming', sync_state: 'async', replay_lag_s: 0.1, lag_bytes: 0 }];
    if (/count\(\*\)::int AS n, COALESCE/.test(text)) return [{ n: 0, max_s: 0 }];
    if (/GROUP BY 1, 2, 3, 4/.test(text)) return d.a8.map(r => ({ usename: r.user, ip: r.ip, state: r.state, superuser: r.superuser, n: r.n }));
    return [];
  };
};

test('el error 53300 se convierte en "saturated" y genera la alerta crítica de conexiones agotadas (no "Sin datos")', async () => {
  const monitor = createPgMonitor({ config, settings, log: () => {}, poolFactory: () => fakePool({ failWith: Object.assign(new Error('sorry, too many clients already'), { code: '53300' }) }) });
  const err = await monitor.collect().then(() => null, e => e);
  assert.equal(err.category, 'saturated');
  assert.equal(err.code, '53300');
  const http = { status: 'fulfilled', value: demoHttp('normal', config) };
  const { body, sample, httpStatus } = arcadiaResponse({ pg: { status: 'rejected', reason: err }, http }, { config, now: Date.parse('2026-12-10T18:00:00Z'), lastUsable: 197 });
  assert.equal(body.db.saturated, true);
  assert.equal(body.db.status, 'critical');
  assert.equal(body.kpis.connections.saturated, true);
  assert.equal(body.status, 'ok');                  // saturación no es una fuente caída
  assert.equal(body.warnings.length, 0);
  assert.equal(httpStatus, 200);
  assert.equal(sample.saturated, 1);
  assert.equal(sample.connTotal, 197);
  const alerts = buildArcadiaAlerts({ arcadia: body });
  assert.equal(alerts.find(a => a.level === 'critical').title, 'Conexiones agotadas en PostgreSQL');
  assert.equal(alerts.filter(a => a.level === 'critical').length, 1);
});

test('si PostgreSQL no es alcanzable, las demás fuentes siguen y la respuesta es partial', async () => {
  const monitor = createPgMonitor({ config, settings, log: () => {}, poolFactory: () => fakePool({ failWith: Object.assign(new Error('connect ECONNREFUSED 180.1.4.176:5432'), { code: 'ECONNREFUSED' }) }) });
  const err = await monitor.collect().then(() => null, e => e);
  assert.equal(err.category, 'unreachable');
  assert.doesNotMatch(err.message, /180\.1\.4\.176/);   // el mensaje no filtra hosts
  const { body, httpStatus } = arcadiaResponse({ pg: { status: 'rejected', reason: err }, http: { status: 'fulfilled', value: demoHttp('normal', config) } }, { config });
  assert.equal(body.status, 'partial');
  assert.equal(httpStatus, 200);
  assert.equal(body.db.unavailable, true);
  assert.equal(body.kpis.connections.unavailable, true);
  assert.equal(body.nodes.length, 3);                   // los sondeos HTTP siguen
  assert.equal(body.warnings[0].source, 'PostgreSQL');
  const both = arcadiaResponse({ pg: { status: 'rejected', reason: err }, http: { status: 'rejected', reason: new Error('x') } }, { config });
  assert.equal(both.body.status, 'error');
  assert.equal(both.httpStatus, 503);
  assert.equal(both.sample, null);
  // y a la inversa: sin sondeos HTTP, la parte de PostgreSQL funciona
  const noHttp = arcadiaResponse({ pg: { status: 'fulfilled', value: demoPgData('normal', config) }, http: { status: 'rejected', reason: new Error('x') } }, { config });
  assert.equal(noHttp.body.status, 'partial');
  assert.equal(noHttp.body.db.a1.status, 'ok');
});

test('espera progresiva tras un fallo: no martillea la base y reintenta tras 1 s, 2 s, … hasta 60 s', async () => {
  let t = 0, attempts = 0;
  const monitor = createPgMonitor({ config, settings, now: () => t, log: () => {}, poolFactory: () => {
    const pool = fakePool({ failWith: Object.assign(new Error('x'), { code: 'ECONNREFUSED' }) });
    const query = pool.query; pool.query = (...a) => { attempts++; return query(...a); };
    return pool;
  } });
  await monitor.collect().catch(() => {});
  assert.equal(attempts, 1);
  await monitor.collect().catch(() => {});      // dentro de la espera: no consulta
  assert.equal(attempts, 1);
  t = 1001; await monitor.collect().catch(() => {});
  assert.equal(attempts, 2);
  t = 1001 + 1500; await monitor.collect().catch(() => {});   // la espera ahora es de 2 s
  assert.equal(attempts, 2);
  t = 1001 + 2001; await monitor.collect().catch(() => {});
  assert.equal(attempts, 3);
});

test('una consulta correcta devuelve datos normalizados, solo lectura, con la sesión configurada', async () => {
  const pool = fakePool({ rows: demoRows() });
  let created;
  const monitor = createPgMonitor({ config, settings, log: () => {}, poolFactory: options => { created = options; return pool; } });
  const data = await monitor.collect();
  assert.equal(created.max, 1); assert.equal(created.min, 1); assert.equal(created.idleTimeoutMillis, 0); assert.equal(created.keepAlive, true);
  assert.equal(created.application_name, 'terra-monitor');
  assert.equal(data.version, '15.10');
  assert.equal(data.a1.reserved, 3);
  assert.ok(pool.queries.every(q => /^\s*(SELECT|SHOW)\b/i.test(q)));
  assert.ok(pool.queries.length >= 9);
});

test('el texto de las consultas se recorta a 200 caracteres y los errores no filtran credenciales', () => {
  const long = 'x'.repeat(500);
  const data = normalize({ version: [], a1: [{ total: 1, active: 0, idle: 1, idle_tx: 0, max: 200, reserved: 3 }], a2Summary: [{ over_many: 1, over_warn: 0, over_crit: 0, max_s: 150 }],
    a2List: [{ pid: 1, usename: 'cbos', application_name: 'cbos', ip: '180.1.7.35', secs: 150, query: long }], a3: [], a4: [{ n: 0, max_s: 0 }], a6: [], a7: [], a8: [] });
  assert.equal(data.a2.list[0].query.length, 200);
  const info = describePgError(Object.assign(new Error('password authentication failed for user "monitor_ro" host 180.1.4.176'), { code: '28P01' }));
  assert.equal(info.category, 'auth');
  assert.doesNotMatch(JSON.stringify(info), /monitor_ro|180\.1/);
});

test('las IP llegan sin máscara (host(client_addr)); una IP "x/32" no coincidiría con appIps y todo sería sesión manual', () => {
  assert.equal(bareIp('180.1.7.35/32'), '180.1.7.35');
  assert.equal(bareIp('180.1.7.35'), '180.1.7.35');
  assert.equal(bareIp('::1/128'), '::1');
  assert.equal(bareIp(null), null);
  const q = arcadiaQueries(config);
  for (const name of ['a2List', 'a3', 'a6', 'a7', 'a8']) { assert.match(q[name].text, /host\((a\.)?client_addr\) AS ip/, name); assert.doesNotMatch(q[name].text, /client_addr::text/, name); }
  const data = normalize({ version: [], a1: [{ total: 1, active: 1, idle: 0, idle_tx: 0, max: 200, reserved: 3 }], a2Summary: [{ over_many: 0, over_warn: 0, over_crit: 0, max_s: 0 }], a2List: [],
    a3: [{ pid: 1, usename: 'cbos', application_name: 'cbos', ip: '180.1.7.35/32', state: 'active', secs: 5, query: 'x', superuser: false }], a4: [{ n: 0, max_s: 0 }], a6: [], a7: [], a8: [] });
  assert.equal(data.a3[0].ip, '180.1.7.35');
});
