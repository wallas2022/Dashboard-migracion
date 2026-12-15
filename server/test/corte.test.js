import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { buildAlerts } from '../../web/src/alerts.js';
import {
  aggregateNginx, blockChains, collectCpu, collectOrigin, corteQueries, originSummary, parseNginxLine, parseOrigin, topClients, createCorteService, corteResponse, corteSettings, counterRate, cpuQueueAlert, flowFrom, heatmapFrom,
  noResponseAlerts, poolUsage, sessionState, summarizeStates, waitDeltas, writeRates, zombieList
} from '../src/corte.js';
import { demoCorte } from '../src/demo-data.js';
import { classifySqlError, serializeSqlError } from '../src/sql.js';

const failureFor = (source, error) => ({ source, category: classifySqlError(error), ...serializeSqlError(error) });
const NOW = Date.parse('2026-11-14T15:42:30Z'); // 09:42:30 en Guatemala (UTC-6)

test('tx/s se calcula por diferencia de contadores acumulados', () => {
  assert.equal(counterRate(1000, 1600, 60000), 10);
  assert.equal(counterRate(null, 1600, 60000), null, 'la primera lectura no tiene base');
  assert.equal(counterRate(2000, 100, 60000), null, 'un contador que baja (reinicio) no produce tasa');
  const first = writeRates(null, [{ object_name: 'MSSQL:Databases', counter_name: 'Write Transactions/sec', instance_name: 'TerraController', cntr_value: '1000' }], 0);
  assert.equal(first.total, null);
  const second = writeRates(first.snapshot, [
    { object_name: 'MSSQL:Databases', counter_name: 'Write Transactions/sec', instance_name: 'TerraController', cntr_value: '1600' },
    { object_name: 'MSSQL:Databases', counter_name: 'Write Transactions/sec', instance_name: 'TerraControllerDataSync', cntr_value: '50' }
  ], 60000);
  assert.equal(second.byDb.TerraController, 10);
  assert.equal(second.total, 10, 'una base sin lectura previa no se suma');
});

test('esperas por minuto: diferencia, orden y top 5', () => {
  const prev = { t: 0, waits: { LCK_M_U: 1000, WRITELOG: 500, OLD: 100 } };
  const { top } = waitDeltas(prev, [{ wait_type: 'LCK_M_U', wait_time_ms: 19400 }, { wait_type: 'WRITELOG', wait_time_ms: 5700 }, { wait_type: 'OLD', wait_time_ms: 100 }], 60000);
  assert.deepEqual(top, [{ wait: 'LCK_M_U', seconds: 18.4 }, { wait: 'WRITELOG', seconds: 5.2 }]);
  assert.equal(waitDeltas(null, [], 0).top, null);
});

test('las consultas son solo SELECT sobre DMV, con timeout y sin la sesión del monitor', () => {
  const queries = corteQueries(corteSettings({ CORTE_MONITOR_APP: "Mi'Monitor" }, NOW));
  for (const [name, sql] of Object.entries(queries)) {
    assert.ok(sql.startsWith('SET LOCK_TIMEOUT 5000; SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;'), name);
    assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE|KILL|BACKUP|RESTORE|DROP|ALTER|EXEC)\b/i, name);
  }
  assert.match(queries.sessions, /@@SPID/);
  assert.match(queries.sessions, /Mi''Monitor/);
  assert.match(queries.counters, /Write Transactions\/sec/);
});

const logLine = (iso, ip, port, status, secs, host = 'app') => `${iso} ${ip}:${port} ${status} ${secs} "${host}" "/x"`;
const sites = [{ name: 'Controller-Api', port: 9093 }, { name: 'API-V2', port: 9095 }];
const nodes = [{ name: 'WEB01', ip: '10.22.0.35' }, { name: 'WEB02', ip: '10.22.0.34' }];

test('el log de NGINX se agrega por minuto, puerto y nodo', () => {
  const lines = [
    logLine('2026-11-14T09:41:05-06:00', '10.22.0.35', 9093, 200, '0.100'),
    logLine('2026-11-14T09:41:10-06:00', '10.22.0.35', 9093, 200, '0.300'),
    logLine('2026-11-14T09:41:20-06:00', '10.22.0.34', 9093, 502, '0.200'),
    logLine('2026-11-14T09:41:30-06:00', '10.22.0.35', 9095, 200, '0.050'),
    logLine('2026-11-14T09:41:31-06:00', '10.22.0.35, 10.22.0.34', 9095, 200, '0.080, 0.090'), // reintento: cuenta el último upstream
    logLine('2026-11-14T09:42:10-06:00', '10.22.0.35', 9093, 200, '0.100'), // minuto en curso: se ignora
    logLine('2026-11-14T09:41:40-06:00', '10.22.0.35', 8080, 200, '0.100'), // puerto desconocido
    'línea corrupta'
  ].join('\n');
  const agg = aggregateNginx(lines, { now: NOW, sites, nodes });
  assert.equal(agg.minutes.length, 15);
  const last = agg.apps[0].cells.at(-1);
  assert.equal(last.req, 3);
  assert.equal(last.err5xx, 1);
  assert.equal(last.nodes.WEB01.req, 2);
  assert.equal(last.nodes.WEB02.req, 1);
  assert.equal(last.p95, 300);
  assert.equal(agg.total.at(-1).req, 5);
  const flow = flowFrom(agg);
  assert.equal(flow.total, 5);
  assert.equal(flow.links.find(l => l.app === 'API-V2' && l.node === 'WEB02').req, 1);
});

// Genera `n` peticiones del minuto mm (09:mm) hacia la aplicación (puerto) y nodo (IP) indicados.
const burst = (mm, ip, port, n) => Array.from({ length: n }, (_, k) => logLine(`2026-11-14T09:${mm}:${String(5 + k).padStart(2, '0')}-06:00`, ip, port, 200, '0.1'));
const labelOf = ms => new Date(ms - 6 * 3600000).toISOString().slice(11, 16);
const NL = String.fromCharCode(10);

test('un nodo que atendía una aplicación y deja de recibir tráfico sostenido queda "sin respuesta" y alerta desde cuándo', () => {
  const lines = [];
  for (const mm of ['30', '31', '32']) lines.push(...burst(mm, '10.22.0.34', 9095, 6)); // WEB02 sí atendía API-V2
  for (const mm of ['30', '31', '32', '38', '39', '40', '41']) lines.push(...burst(mm, '10.22.0.35', 9095, 12)); // WEB01 sostiene el tráfico
  for (const mm of ['38', '39', '40', '41']) lines.push(...burst(mm, '10.22.0.34', 9093, 12), ...burst(mm, '10.22.0.35', 9093, 12)); // Controller-Api normal
  const agg = aggregateNginx(lines.join(NL), { now: NOW, sites, nodes });
  const flow = flowFrom(agg);
  assert.equal(flow.links.find(l => l.app === 'API-V2' && l.node === 'WEB02').noResponse, true);
  assert.equal(flow.links.find(l => l.app === 'Controller-Api' && l.node === 'WEB02').noResponse, false);
  assert.deepEqual(noResponseAlerts(agg, labelOf).map(a => [a.app, a.node, a.since, a.minutes]), [['API-V2', 'WEB02', '09:38', 4]]);
  assert.deepEqual(heatmapFrom(agg, labelOf).rows[1].cells.at(-1).noNodes, ['WEB02']);
});

test('no alerta con poco tráfico, con un solo minuto, ni con un nodo que nunca atendió la aplicación', () => {
  // 1 petición por minuto: con dos nodos uno siempre queda en 0, no es una falla.
  const low = [];
  for (const mm of ['38', '39', '40', '41']) low.push(...burst(mm, '10.22.0.35', 9095, 1));
  const lowAgg = aggregateNginx(low.join(NL), { now: NOW, sites, nodes });
  assert.deepEqual(noResponseAlerts(lowAgg, labelOf), []);
  assert.equal(flowFrom(lowAgg).links.every(l => !l.noResponse), true);
  // Un solo minuto sin tráfico (por debajo de 3 minutos seguidos), aunque haya volumen y el nodo atendía antes.
  const blip = [];
  for (const mm of ['36', '37', '38', '39', '40']) blip.push(...burst(mm, '10.22.0.34', 9095, 8), ...burst(mm, '10.22.0.35', 9095, 8));
  blip.push(...burst('41', '10.22.0.35', 9095, 16));
  const blipAgg = aggregateNginx(blip.join(NL), { now: NOW, sites, nodes });
  assert.deepEqual(noResponseAlerts(blipAgg, labelOf), [], 'un minuto aislado no alcanza');
  assert.equal(noResponseAlerts(blipAgg, labelOf, { minMinutes: 1 }).length, 1, 'con el umbral en 1 minuto sí alerta');
  // El nodo nunca atendió la aplicación (enrutamiento): no es "sin respuesta".
  const never = [];
  for (const mm of ['36', '37', '38', '39', '40', '41']) never.push(...burst(mm, '10.22.0.35', 9095, 20));
  assert.deepEqual(noResponseAlerts(aggregateNginx(never.join(NL), { now: NOW, sites, nodes }), labelOf), []);
});

test('zombies: sleeping con transacción abierta e inactiva más de 60 s', () => {
  const sleeping = { session_status: 'sleeping', open_transaction_count: 1, idle_s: 120 };
  assert.equal(sessionState(sleeping), 'zombie');
  assert.equal(sessionState({ ...sleeping, idle_s: 30 }), 'sleeping');
  assert.equal(sessionState({ ...sleeping, open_transaction_count: 0 }), 'sleeping');
  assert.equal(sessionState({ session_status: 'running', request_status: 'suspended' }), 'suspended');
  assert.equal(sessionState({ session_status: 'running', request_status: 'runnable' }), 'runnable');
  assert.equal(sessionState({ ...sleeping, request_status: 'running' }), 'running', 'con request activo no es zombie');
});

const rows = [
  { session_id: 112, program_name: 'Controller-Site', client_net_address: '10.22.0.35', login_name: 'app_controller', session_status: 'sleeping', open_transaction_count: 1, idle_s: 372 },
  { session_id: 87, program_name: 'Controller-Api', client_net_address: '10.22.0.34', session_status: 'running', request_status: 'suspended', wait_type: 'LCK_M_U', blocking_session_id: 112, duration_ms: '48000', cpu_time: 400, logical_reads: '1204', sql_text: 'UPDATE  x\n SET y=1' },
  { session_id: 90, program_name: 'Controller-Api', session_status: 'running', request_status: 'suspended', blocking_session_id: 87, duration_ms: 12000 },
  { session_id: 120, program_name: 'RidersApi', session_status: 'running', request_status: 'running', blocking_session_id: 0, duration_ms: 500 },
  { session_id: 130, program_name: 'RidersApi', session_status: 'sleeping', open_transaction_count: 0, idle_s: 5 }
];

test('estados, bloqueos (cadena y raíz) y zombies', () => {
  assert.deepEqual(summarizeStates(rows), { running: 1, runnable: 0, suspended: 2, sleeping: 1, zombie: 1, blocked: 2 });
  const chains = blockChains(rows);
  assert.equal(chains.length, 1);
  assert.equal(chains[0].root.spid, 112);
  assert.deepEqual(chains[0].victims, [87, 90]);
  assert.equal(chains[0].length, 3);
  assert.deepEqual(zombieList(rows).map(z => [z.spid, z.openTransactions, z.idleS, z.login]), [[112, 1, 372, 'app_controller']]);
});

test('pool por aplicación contra Max Pool Size, alerta sobre 80 %', () => {
  const many = Array.from({ length: 85 }, (_, i) => ({ session_id: i, program_name: 'RidersApi', session_status: 'sleeping', idle_s: 1 }));
  const pools = poolUsage([...many, ...rows.slice(0, 2)], { default: 100, 'Controller-Site': 500 });
  assert.equal(pools[0].app, 'RidersApi');
  assert.equal(pools[0].pct, 85);
  assert.equal(pools[0].alert, true);
  assert.equal(pools.find(p => p.app === 'Controller-Site').max, 500);
  assert.equal(pools.find(p => p.app === 'Controller-Site').alert, false);
});

test('cola de CPU: alerta con 2 o más sostenido durante 3 muestras', () => {
  assert.equal(cpuQueueAlert([2, 3, 2]), true);
  assert.equal(cpuQueueAlert([2, 1, 2]), false);
  assert.equal(cpuQueueAlert([3, 3]), false);
});

const huaweiOk = { status: 'fulfilled', value: { queryWarnings: [], dbs: [{ name: 'TerraController', state_desc: 'ONLINE', is_in_standby: 0 }], counters: [{ object_name: 'MSSQL:Databases', counter_name: 'Write Transactions/sec', instance_name: 'TerraController', cntr_value: '10' }] } };
const ctx = () => ({ settings: corteSettings({}), failureFor, now: NOW, runtime: { counters: {}, waits: null, cpuQueue: [] } });

test('respuesta partial cuando falla una fuente y el resto conserva sus datos', () => {
  const result = corteResponse({ huawei: huaweiOk, huawei2: { status: 'rejected', reason: Object.assign(new Error('Tiempo de consulta agotado'), { code: 'DASHBOARD_TIMEOUT' }) } }, ctx());
  assert.equal(result.httpStatus, 200);
  assert.equal(result.body.status, 'partial');
  assert.equal(result.body.warnings[0].source, 'HUAWEI2');
  assert.equal(result.body.warnings[0].category, 'TIMEOUT');
  assert.equal(result.body.dbs.huawei[0].state, 'ONLINE');
  assert.equal(result.body.nodes.find(n => n.key === 'sql002').status, 'down');
  assert.equal(result.body.nodes.find(n => n.key === 'sql001').status, 'ok');
});

test('una consulta que falla dentro de una fuente deja esa sección sin datos y la respuesta partial', () => {
  const huawei = { status: 'fulfilled', value: { queryWarnings: [{ query: 'ha', error: Object.assign(new Error('permiso denegado'), { number: 300 }) }], dbs: [], counters: [], sessions: rows, schedulers: [], waits: [], cpu: [], ha: null, replicas: [], endpoints: [], cluster: [], connections: [], firstWrite: [] } };
  const result = corteResponse({ huawei }, ctx());
  assert.equal(result.body.status, 'partial');
  assert.equal(result.body.kpis.ha.unavailable, true);
  assert.equal(result.body.activity.states.zombie, 1);
  assert.equal(result.body.warnings.some(w => w.source === 'HUAWEI_ha'), true);
});

test('error 503 solo cuando todas las fuentes habilitadas fallan; lo no configurado no es falla', () => {
  const fail = { status: 'rejected', reason: new Error('x') };
  assert.equal(corteResponse({ huawei: fail, huawei2: fail }, ctx()).httpStatus, 503);
  const ok = corteResponse({ huawei: huaweiOk }, ctx());
  assert.equal(ok.body.status, 'ok');
  assert.equal(ok.body.flow.reason, 'No configurado');
});

test('la respuesta entrega la muestra del historial (tx y alta disponibilidad) sin guardarla por sí misma', () => {
  const ha = [{ db: 'TerraController', replica_server_name: 'SQL002', is_local: 0, synchronization_state_desc: 'SYNCHRONIZED', synchronization_health_desc: 'HEALTHY', log_send_queue_size: 3, redo_queue_size: 7 }];
  const base = { queryWarnings: [], dbs: [], ha, counters: [{ object_name: 'MSSQL:Databases', counter_name: 'Write Transactions/sec', instance_name: 'TerraController', cntr_value: '10' }] };
  const runtime = { counters: {}, waits: null, cpuQueue: [] };
  const first = corteResponse({ huawei: { status: 'fulfilled', value: base } }, { ...ctx(), runtime });
  assert.equal(first.sample.tx, null, 'la primera lectura no tiene base de tx/s, pero la HA sí se guarda');
  assert.equal(first.sample.ha.redoQueueKb, 7);
  const next = { status: 'fulfilled', value: { ...base, counters: [{ ...base.counters[0], cntr_value: '70' }] } };
  const result = corteResponse({ huawei: next }, { ...ctx(), runtime, now: NOW + 60000, range: '7d' });
  assert.equal(result.body.kpis.writes.huawei, 1);
  assert.equal(result.sample.tx, 1);
  assert.equal(result.sample.txMain, 1);
  assert.equal(result.sample.txAll, null, 'sin contador de transacciones totales no se inventa el dato');
  assert.equal(result.body.range, '7d');
  assert.deepEqual(result.body.history, [], 'el historial lo agrega el servicio');
  const empty = corteResponse({ huawei: { status: 'fulfilled', value: { queryWarnings: [], dbs: [], counters: [], ha: null } } }, ctx());
  assert.equal(empty.sample, null, 'sin tx ni HA no hay muestra');
});

test('el servicio guarda la muestra, lee el historial por rango y sobrevive a un almacén caído', async () => {
  const calls = [];
  const store = { enabled: async () => true, kind: () => 'fake', appendHistory: async p => calls.push(['append', p.t]), readHistory: async range => { calls.push(['read', range]); return [{ range }]; }, close() {}, open: async () => null };
  const ok = { status: 'fulfilled', value: { queryWarnings: [], dbs: [], counters: [], ha: [{ db: 'TerraController', replica_server_name: 'SQL002', is_local: 0, synchronization_state_desc: 'SYNCHRONIZED', synchronization_health_desc: 'HEALTHY', log_send_queue_size: 0, redo_queue_size: 0 }] } };
  const svc = createCorteService({ env: {}, store, now: () => NOW, tasksFor: () => ({ huawei: Promise.resolve(ok.value) }) });
  const result = await svc.get('7d');
  assert.equal(result.body.range, '7d');
  assert.deepEqual(result.body.history, [{ range: '7d' }]);
  assert.equal(result.body.historyStore, 'fake');
  assert.equal(calls.filter(c => c[0] === 'append').length, 1);
  const again = await svc.get('1h'); // misma consulta (caché de 15 s): no vuelve a guardar
  assert.equal(again.body.range, '1h');
  assert.equal(calls.filter(c => c[0] === 'append').length, 1);
  assert.equal(calls.filter(c => c[0] === 'read').length, 2);
  assert.equal(JSON.stringify(result.body).includes('"sample"'), false);
});

test('el demo expone el mismo contrato que la API', () => {
  const demo = demoCorte();
  const live = corteResponse({ huawei: huaweiOk }, ctx()).body;
  for (const key of Object.keys(live)) assert.ok(key in demo, `falta ${key} en demo`);
  assert.equal(demo.window, undefined);
  assert.equal(JSON.stringify(demo).match(/KIO|migraci/i), null);
  assert.equal(demo.flow.links.some(l => l.noResponse), true);
});

import { parseCpu } from '../src/corte.js';
test('CPU de balanceador y WEB: acepta JSON o número y descarta lo no válido', () => {
  assert.equal(parseCpu('{"cpu": 38.46}'), 38.5);
  assert.equal(parseCpu('22'), 22);
  assert.equal(parseCpu('{"cpu":"x"}'), null);
  assert.equal(parseCpu('150'), null);
  assert.equal(parseCpu('<html>'), null);
  const cpu = { status: 'fulfilled', value: { values: { Balanceador: 22, WEB01: 38.5, WEB02: null }, queryWarnings: [{ query: 'WEB02', error: new Error('Sin respuesta (ECONNREFUSED)') }] } };
  const result = corteResponse({ huawei: huaweiOk, cpu }, ctx()).body;
  assert.equal(result.nodes.find(n => n.name === 'WEB01').cpuPct, 38.5);
  assert.equal(result.nodes.find(n => n.name === 'Balanceador').cpuPct, 22);
  assert.equal(result.nodes.find(n => n.name === 'WEB02').cpuPct, null);
  assert.equal(result.status, 'partial');
  assert.equal(result.warnings[0].source, 'CPU_WEB02');
});

test('las transacciones totales (lectura y escritura) se calculan aparte de las escrituras', () => {
  const row = (counter, db, value) => ({ object_name: 'MSSQL$X:Databases', counter_name: counter, instance_name: db, cntr_value: String(value) });
  const first = writeRates(null, [row('Write Transactions/sec', 'TerraController', 100), row('Transactions/sec', 'TerraController', 1000), row('Transactions/sec', 'TerraControllerDataSync', 500)], 0);
  assert.equal(first.total, null);
  const second = writeRates(first.snapshot, [row('Write Transactions/sec', 'TerraController', 160), row('Transactions/sec', 'TerraController', 1600), row('Transactions/sec', 'TerraControllerDataSync', 560)], 60000);
  assert.equal(second.total, 1, 'solo Write Transactions/sec');
  assert.equal(second.byDb.TerraController, 1);
  assert.equal(second.totalAll, 11, '10 tx/s de TerraController + 1 de DataSync');
  assert.deepEqual(second.allByDb, { TerraController: 10, TerraControllerDataSync: 1 });
  assert.match(corteQueries(corteSettings({})).counters, /N'Transactions\/sec'/);
});

test('collectCpu envía X-Api-Key (por nodo o común) y un 401 explica la causa sin mostrar el token', async () => {
  const seen = {};
  const srv = http.createServer((req, res) => {
    seen[req.url] = req.headers['x-api-key'] ?? null;
    if (req.headers['x-api-key'] !== 'secreto-123') { res.statusCode = 401; return res.end('no'); }
    res.end('{"cpu": 41.5}');
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const ok = await collectCpu({ cpuUrls: { WEB02: `${base}/a`, WEB01: `${base}/b` }, cpuApiKeys: { WEB02: 'secreto-123' }, cpuApiKey: '' });
    assert.equal(ok.values.WEB02, 41.5);
    assert.equal(ok.values.WEB01, null);
    assert.equal(seen['/a'], 'secreto-123');
    assert.equal(seen['/b'], null);
    const bad = await collectCpu({ cpuUrls: { WEB02: `${base}/a` }, cpuApiKeys: {}, cpuApiKey: 'otro' });
    assert.match(bad.queryWarnings[0].error.message, /HTTP 401/);
    assert.doesNotMatch(bad.queryWarnings[0].error.message, /otro|secreto/);
  } finally { srv.close(); }
});

test('el log con $remote_addr muestra las IP de origen por nodo y para el balanceador; sin ese campo todo sigue igual', () => {
  const now = Date.parse('2026-12-15T10:05:30Z');
  const sites = [{ name: 'Controller', port: 9090 }];
  const nodes = [{ name: 'WEB01', ip: '10.22.0.35' }, { name: 'WEB02', ip: '10.22.0.34' }];
  const line = (upstream, client) => `2026-12-15T10:04:10+00:00 ${upstream} 200 0.010 "h" "/x"${client ? ' ' + client : ''}`;
  const lines = [line('10.22.0.35:9090', '192.168.1.5'), line('10.22.0.35:9090', '192.168.1.5'), line('10.22.0.35:9090', '192.168.1.6'), line('10.22.0.34:9090', '192.168.1.6'), line('10.22.0.34:9090', '-'),
    '2026-12-15T09:59:10+00:00 10.22.0.34:9090 200 0.010 "h" "/x" 192.168.9.9'].join('\n'); // el último es de otro minuto
  assert.equal(parseNginxLine(lines.split('\n')[0]).client, '192.168.1.5');
  assert.equal(parseNginxLine(lines.split('\n')[4]).client, null);
  const agg = aggregateNginx(lines, { now, sites, nodes });
  assert.deepEqual(topClients(agg, 'WEB01'), { top: [{ ip: '192.168.1.5', req: 2 }, { ip: '192.168.1.6', req: 1 }], total: 2, otherReq: 0 });
  assert.deepEqual(topClients(agg, 'WEB02').top, [{ ip: '192.168.1.6', req: 1 }]);
  assert.deepEqual(topClients(agg, '*').top.map(c => c.req), [2, 2]); // empate: orden por IP
  assert.equal(topClients(agg, '*').top.find(c => c.ip === '192.168.1.6').req, 2);
  assert.equal(topClients(agg, '*', 1).otherReq, 2);
  const old = aggregateNginx(lines.split('\n').map(l => l.replace(/ [\d.]+$| -$/, '')).join('\n'), { now, sites, nodes });
  assert.equal(topClients(old, '*'), null);
  assert.equal(old.total.at(-1).req, 5);
});

test('origen en los nodos: el agente /origen/ se lee con X-Api-Key y lo que no sea balanceador o monitor es acceso directo', async () => {
  assert.equal(parseOrigin('no es json'), null);
  assert.equal(parseOrigin('{"ips": 3}'), null);
  assert.deepEqual(parseOrigin('{"windowMin":5,"ips":[{"ip":"10.22.0.18","req":40,"ports":[9092]},{"x":1}]}'), { windowMin: 5, ips: [{ ip: '10.22.0.18', req: 40, ports: [9092] }] });
  const summary = originSummary({ windowMin: 5, ips: [{ ip: '192.168.50.23', req: 5, ports: [9092] }, { ip: '10.22.0.18', req: 40, ports: [9092] }] }, ['10.22.0.18', '192.200.107.40']);
  assert.deepEqual(summary.ips.map(i => [i.ip, i.allowed]), [['10.22.0.18', true], ['192.168.50.23', false]]);
  assert.equal(summary.directReq, 5); assert.equal(summary.directIps, 1);
  assert.equal(originSummary(null, []), null);
  const srv = http.createServer((req, res) => {
    if (req.headers['x-api-key'] !== 'tok') { res.statusCode = 401; return res.end(); }
    res.end('{"windowMin":5,"ips":[{"ip":"192.168.50.23","req":7,"ports":[9090]}]}');
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const settings = { originUrls: { WEB02: base + '/origen/', WEB01: base + '/origen/' }, cpuApiKeys: { WEB02: 'tok' }, cpuApiKey: '' };
    const got = await collectOrigin(settings);
    assert.equal(got.values.WEB02.ips[0].ip, '192.168.50.23');
    assert.equal(got.values.WEB01, null);
    assert.match(got.queryWarnings[0].error.message, /HTTP 401/);
    const origin = { status: 'fulfilled', value: { values: { WEB02: got.values.WEB02, WEB01: null }, queryWarnings: [] } };
    const body = corteResponse({ huawei: huaweiOk, origin }, { ...ctx(), settings: { ...corteSettings({}), originAllowed: ['10.22.0.18'], originUrls: settings.originUrls } }).body;
    assert.deepEqual(body.directAccess, [{ node: 'WEB02', ip: '192.168.50.23', req: 7, ports: [9090] }]);
    assert.equal(body.nodes.find(n => n.name === 'WEB01').origin, null);
    assert.equal(buildAlerts({ corte: body }).find(a => a.id === 'direct-WEB02-192.168.50.23').level, 'critical');
  } finally { srv.close(); }
});
