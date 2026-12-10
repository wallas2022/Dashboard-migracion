import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { configWarning, parseArcadiaConfig } from '../src/arcadia/config.js';
import { withWarnings } from '../src/ecosystems.js';
import { arcadiaQueries } from '../src/arcadia/pg.js';
import { classifyBlocks, classifyConnections, classifyIdleTx, classifyLongQueries, classifyManual, classifyProbe, classifyReplica, classifyRoles, isManualSession, nodeLabeler, toolName } from '../src/arcadia/rules.js';

const config = parseArcadiaConfig(readFileSync(new URL('../../config/arcadia.json', import.meta.url), 'utf8'));
const th = config.thresholds, label = nodeLabeler(config);

test('A1 se calcula sobre el cupo usable (max_connections menos los reservados) y clasifica 70 % / 85 %', () => {
  const a1 = total => classifyConnections({ total, active: 0, idle: 0, idleTx: 0, max: 200, reserved: 3 }, th.A1);
  assert.equal(a1(100).usable, 197);
  assert.equal(a1(100).status, 'ok');
  assert.equal(a1(137).status, 'ok');       // 69,5 %
  assert.equal(a1(138).status, 'warning');  // 70,05 %: el umbral es inclusivo
  assert.equal(a1(167).status, 'warning');
  assert.equal(a1(168).status, 'critical');  // 85,3 %
  assert.equal(a1(187).pct, 94.9);
  assert.equal(a1(187).max, 200);            // se muestran ambos valores
});

test('A2 – consultas largas: 5 min o 10 por encima de 2 min es advertencia; más de 15 min es crítico', () => {
  const q = (o) => classifyLongQueries({ overMany: 0, overWarn: 0, overCrit: 0, maxS: 0, list: [], ...o }, th.A2).status;
  assert.equal(q({}), 'ok');
  assert.equal(q({ overMany: 9 }), 'ok');
  assert.equal(q({ overMany: 10 }), 'warning');
  assert.equal(q({ overWarn: 1, overMany: 1 }), 'warning');
  assert.equal(q({ overCrit: 1, overWarn: 1, overMany: 1 }), 'critical');
});

test('A3 – sesión manual: solo cuenta la activa (más de 5 min advertencia, más de 15 crítico)', () => {
  const s = (state, seconds) => classifyManual([{ state, seconds }], th.A3).status;
  assert.equal(s('idle', 99999), 'ok');
  assert.equal(s('active', 300), 'ok');
  assert.equal(s('active', 301), 'warning');
  assert.equal(s('active', 901), 'critical');
});

test('A4, A6 y A7', () => {
  assert.equal(classifyIdleTx({ n: 0, maxS: 0 }, th.A4).status, 'ok');
  assert.equal(classifyIdleTx({ n: 1, maxS: 700 }, th.A4).status, 'warning');
  assert.equal(classifyIdleTx({ n: 5, maxS: 700 }, th.A4).status, 'critical');
  assert.equal(classifyBlocks([{ seconds: 30 }], th.A6).status, 'ok');
  assert.equal(classifyBlocks([{ seconds: 61 }], th.A6).status, 'warning');
  assert.equal(classifyBlocks([{ seconds: 301 }], th.A6).status, 'critical');
  assert.equal(classifyBlocks(Array(5).fill({ seconds: 5 }), th.A6).status, 'critical');
  const r = (replicas, expected = 1) => classifyReplica(replicas, expected, th.A7).status;
  assert.equal(r([{ state: 'streaming', replayLagS: 0.2 }]), 'ok');
  assert.equal(r([{ state: 'streaming', replayLagS: 61 }]), 'warning');
  assert.equal(r([{ state: 'streaming', replayLagS: 301 }]), 'critical');
  assert.equal(r([]), 'critical');       // sin réplica conectada
  assert.equal(r([], 0), 'ok');          // si no se espera réplica
});

test('A8 – reparto por rol (40 % / 60 %) y superusuarios frente a los cupos reservados (nunca crítico)', () => {
  const ctx = { usable: 197, reserved: 3 };
  const rows = [{ user: 'cbos', ip: '180.1.7.35', state: 'active', n: 80, superuser: false }, { user: 'aws', ip: '180.1.3.191', state: 'idle', n: 10, superuser: false }];
  const a8 = classifyRoles(rows, ctx, th.A8, label);
  assert.equal(a8.byRole[0].user, 'cbos');
  assert.equal(a8.byRole[0].status, 'warning');          // 40,6 %
  assert.equal(a8.byRole[0].byNode.PRODUCCION_C, 80);
  assert.deepEqual([a8.superusers.sessions, a8.superusers.reserved], [0, 3]);
  assert.ok(!('freeReserved' in a8.superusers));
  assert.equal(a8.superusers.status, 'ok');
  assert.equal(classifyRoles([{ ...rows[0], n: 120 }], ctx, th.A8, label).status, 'critical'); // 60,9 %
  const supers = classifyRoles([{ user: 'postgres', ip: '180.1.4.176', state: 'idle', n: 2, superuser: true }], ctx, th.A8, label).superusers;
  assert.equal(supers.sessions, 2);
  assert.equal(supers.status, 'warning');                // quedan ≤ 1 cupos reservados libres
  assert.equal(supers.list[0].ip, '180.1.4.176');
  const over = classifyRoles([{ user: 'postgres', ip: '180.1.4.176', state: 'idle', n: 9, superuser: true }], ctx, th.A8, label);
  assert.equal(over.superusers.sessions, 9);
  assert.notEqual(over.superusers.status, 'critical');
});

test('B1–B4: código esperado, lentitud > 3 s y sin respuesta; B3 solo es crítico', () => {
  const svc = monitor => ({ monitor, expect: monitor === 'B3' ? 302 : monitor === 'B2' ? 404 : 200 });
  assert.equal(classifyProbe(svc('B1'), { status: 200, ms: 120 }, th.B), 'ok');
  assert.equal(classifyProbe(svc('B1'), { status: 200, ms: 3001 }, th.B), 'warning');
  assert.equal(classifyProbe(svc('B1'), { status: 500, ms: 50 }, th.B), 'critical');
  assert.equal(classifyProbe(svc('B1'), { status: null, error: 'TIMEOUT', ms: 10000 }, th.B), 'critical');
  assert.equal(classifyProbe(svc('B2'), { status: 404, ms: 80 }, th.B), 'ok');
  assert.equal(classifyProbe(svc('B2'), { status: null, error: 'ECONNREFUSED' }, th.B), 'critical');
  assert.equal(classifyProbe(svc('B3'), { status: 302, ms: 9000 }, th.B), 'ok');
  assert.equal(classifyProbe(svc('B3'), { status: 404, ms: 100 }, th.B), 'critical');
  assert.equal(classifyProbe(svc('B4'), { status: 200, ms: 100 }, th.B), 'ok');
});

test('sesión manual: por application_name o por IP fuera de los nodos; sin IP (socket local) solo por herramienta', () => {
  const ctx = { appIps: config.appIps, manualApps: config.manualApps };
  assert.equal(isManualSession({ app: 'DBeaver 24.3.0 - Main', ip: '180.1.3.191' }, ctx), true);   // herramienta desde un nodo
  assert.equal(isManualSession({ app: 'PostgreSQL JDBC Driver', ip: '180.1.3.125' }, ctx), true);  // IP desconocida
  assert.equal(isManualSession({ app: 'cbos', ip: '180.1.7.35' }, ctx), false);
  assert.equal(isManualSession({ app: '', ip: '180.1.4.176' }, ctx), true);                        // el host de la BD ya no es "de la aplicación"
  assert.equal(isManualSession({ app: 'psql', ip: null }, ctx), true);
  assert.equal(isManualSession({ app: 'autovacuum', ip: null }, ctx), false);                      // local
  assert.equal(toolName('pgAdmin 4 - CONN:1'), 'pgAdmin');
  assert.equal(toolName('cbos'), null);
  assert.ok(!config.appIps.includes('180.1.4.176'));
});

test('etiquetas de origen: nodo, host de la BD, Externo y local', () => {
  assert.equal(label('180.1.7.35'), 'PRODUCCION_C');
  assert.equal(label('180.1.4.176'), 'DB_A (host BD)');
  assert.equal(label('180.1.3.125'), 'Externo');
  assert.equal(label(null), 'local');
});

test('configuración inválida: advertencia visible sin secretos y marca en el ecosistema', () => {
  assert.equal(configWarning(Object.assign(new Error('no such file, open secreto.json'), { code: 'ENOENT' })), 'Configuración de Arcadia inválida: falta config/arcadia.json');
  assert.equal(configWarning(new SyntaxError('Unexpected token } in JSON at position 5')), 'Configuración de Arcadia inválida: JSON mal formado');
  let message; try { parseArcadiaConfig({ database: { host: '180.1.4.176' }, appIps: [], nodes: [{ key: 'X', ip: 'tiendas.tduno.com' }], thresholds: { A1: {}, B: {} } }); } catch (e) { message = configWarning(e); }
  assert.match(message, /^Configuración de Arcadia inválida: el nodo X debe tener una IP/);
  const list = withWarnings([{ id: 'controller' }, { id: 'arcadia' }], { arcadia: message });
  assert.equal(list[0].warning, undefined);
  assert.equal(list[1].warning, message);
  assert.deepEqual(withWarnings([{ id: 'a' }], { arcadia: '' }), [{ id: 'a' }]);
});

test('la configuración rechaza nombres de host en los nodos (los sondeos no pueden pasar por el balanceador)', () => {
  const bad = JSON.parse(readFileSync(new URL('../../config/arcadia.json', import.meta.url), 'utf8'));
  bad.nodes[0].ip = 'tiendas.tduno.com';
  assert.throws(() => parseArcadiaConfig(bad), /IP, no un nombre/);
  const disabled = config.nodes[0].services.find(s => s.port === 85);
  assert.equal(disabled.enabled, false);
  assert.deepEqual(config.nodes.map(n => n.key), ['PRODUCCION_A', 'PRODUCCION_B', 'PRODUCCION_C']);
  assert.deepEqual(config.nodes[2].services.map(s => s.id), ['cbos', 'cas', 'pricebook']);
});

test('las consultas son solo lectura, excluyen al monitor por rol y pid, y no filtran por application_name', () => {
  const qs = arcadiaQueries(config);
  for (const [name, q] of Object.entries(qs)) {
    assert.match(q.text.trim(), /^(SELECT|SHOW)\b/i, name);
    assert.doesNotMatch(q.text, /\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|TRUNCATE|pg_terminate_backend|pg_cancel_backend)\b/i, name);
  }
  for (const name of ['a2Summary', 'a2List', 'a3', 'a4', 'a6', 'a8']) {
    assert.match(qs[name].text, /pg_backend_pid\(\)/, name);
    assert.match(qs[name].text, /usename IS DISTINCT FROM \$\d/, name);
    assert.ok(qs[name].values.includes('monitor_ro'), name);
    assert.doesNotMatch(qs[name].text.replace(/application_name ~\* \$2/, ''), /application_name\s*(<>|=|!=)/, name);
  }
  // A2 excluye las sesiones manuales
  assert.ok(qs.a2Summary.text.includes('NOT (application_name ~* $5 OR'));
  assert.ok(qs.a2List.text.includes('NOT (application_name ~* $3 OR'));
  assert.match(qs.a1.text, /superuser_reserved_connections/);
  assert.match(qs.a8.text, /pg_roles/);
});
