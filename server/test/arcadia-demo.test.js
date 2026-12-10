import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { parseArcadiaConfig } from '../src/arcadia/config.js';
import { demoArcadia } from '../src/demo-arcadia.js';
import { alertCount, worstLevel } from '../../web/src/alerts.js';
import { buildArcadiaAlerts } from '../../web/src/alerts-arcadia.js';

const config = parseArcadiaConfig(readFileSync(new URL('../../config/arcadia.json', import.meta.url), 'utf8'));
const NOW = Date.parse('2026-12-10T18:00:00Z');

test('incidente-0712: las críticas son exactamente A1, A2, A3 y B3 (priceBook caído en un nodo)', () => {
  const demo = demoArcadia(config, { scenario: 'incidente-0712', range: '24h', now: NOW });
  const alerts = buildArcadiaAlerts({ arcadia: demo });
  assert.deepEqual(alerts.filter(a => a.level === 'critical').map(a => a.id).sort(), ['arc-B3-PRODUCCION_A-pricebook', 'arc-a1', 'arc-a2', 'arc-a3']);
  assert.equal(worstLevel(alerts), 'critical');
  assert.ok(alerts.filter(a => a.level === 'warning').every(a => ['arc-a8-cbos', 'arc-a8-super', 'arc-a4'].includes(a.id)), 'solo advertencias aceptadas (A8 cbos / superusuarios, A4)');
  const by = id => alerts.find(a => a.id === id);
  assert.match(by('arc-a1').title, /94\.9 %/);
  assert.match(by('arc-a3').title, /3 h 54 min/);
  assert.match(by('arc-a2').detail, /29 min/);
  assert.equal(by('arc-a8-super').title, '9 sesiones de superusuario abiertas (3 cupos reservados): si se llena el cupo, ni postgres podrá conectarse');
  assert.match(by('arc-a3').detail, /unoconsulta desde 180\.1\.3\.125 \(DBeaver\)/);
  assert.match(by('arc-B3-PRODUCCION_A-pricebook').title, /priceBook caído en PRODUCCION_A/);
});

test('incidente-0712: cifras del escenario (187/200, reparto por estado, consultas y nodos)', () => {
  const d = demoArcadia(config, { scenario: 'incidente-0712', now: NOW });
  assert.equal(d.scenario, 'incidente-0712');
  const c = d.kpis.connections;
  assert.deepEqual([c.total, c.active, c.idle, c.idleInTx, c.max, c.usable], [187, 71, 108, 8, 200, 197]);
  assert.equal(d.db.a4.status, 'ok');                       // las 8 "idle in transaction" llevan menos de 10 min
  const sess = d.db.a3.sessions;
  assert.equal(sess.find(s => s.user === 'unoconsulta').ip, '180.1.3.125');
  assert.match(sess.find(s => s.user === 'unoconsulta').app, /Script-17\.sql/);
  assert.equal(sess.filter(s => s.user === 'postgres' && s.ip === '180.1.4.176').length, 9);   // se ven las sesiones desde el host de la BD
  assert.equal(d.db.a8.superusers.list[0].ip, '180.1.4.176');
  assert.equal(d.db.a8.superusers.sessions, 9);
  assert.ok(!('freeReserved' in d.db.a8.superusers));
  assert.equal(d.db.a8.superusers.list[0].node, 'DB_A (host BD)');
  assert.equal(sess.find(s => s.user === 'unoconsulta').node, 'Externo');
  assert.equal(sess.find(s => s.user === 'postgres').tool, 'Superusuario (sin herramienta)');
  assert.equal(sess.find(s => s.user === 'unoconsulta').tool, 'DBeaver');
  assert.match(sess.find(s => s.user === 'unoconsulta').query, /^DO \$\$ DECLARE columna record; encontrado boolean; coincidencias integer; BEGIN FOR columna IN/);
  const cbos = d.db.a8.byRole.find(r => r.user === 'cbos');
  assert.ok(cbos.pctOfUsable >= 40 && cbos.pctOfUsable <= 45);
  assert.equal(cbos.total, 88);
  assert.deepEqual(cbos.rows.find(r => r.database === 'arcadia_cbos').byNode, { PRODUCCION_C: 30, PRODUCCION_A: 23, PRODUCCION_B: 31 });
  assert.equal(d.db.a8.byRole.find(r => r.user === 'aws').byNode.PRODUCCION_A, 17);
  // A8 por (rol, base): el CAS entra con cbos, elliott y opencard a arcadia_cas; no existe un rol "arcadia_cas"
  assert.ok(!d.db.a8.byRole.some(r => r.user === 'arcadia_cas'));
  const labels = d.db.a8.byRole.flatMap(r => r.rows.map(x => x.label));
  for (const label of ['cbos · arcadia_cbos', 'cbos · arcadia_cas', 'elliott · arcadia_cas', 'opencard · arcadia_cas', 'opencard · opencard']) assert.ok(labels.includes(label), label);
  assert.equal(d.db.a8.byRole.flatMap(r => r.rows).filter(x => x.database === 'arcadia_cas').reduce((s, x) => s + x.total, 0), 12);
  assert.equal(d.db.a8.byRole.reduce((s, r) => s + r.total, 0), 187);
  assert.equal(d.db.a8.byRole.find(r => r.user === 'cbos').rows.length, 2);
  // A2 mide solo la aplicación: la sesión manual de DBeaver no cuenta ahí, se muestra aparte (A3 y longestManual)
  assert.deepEqual([d.db.a2.count, d.db.a2.maxSeconds, d.db.a2.status], [56, 1740, 'critical']);
  assert.ok(d.db.a2.queries.every(q => q.user === 'cbos'));
  assert.deepEqual([d.kpis.longestQuery.seconds, d.kpis.longestManual.seconds, d.db.a3.maxActiveSeconds, d.db.a3.status], [1740, 14040, 14040, 'critical']);
  assert.equal(d.nodes.find(n => n.key === 'PRODUCCION_A').services.find(s => s.id === 'pricebook').httpStatus, 404);
  assert.equal(d.kpis.nodesDown.services, 1);
  assert.equal(d.status, 'ok');
  assert.ok(d.history.length > 0 && d.history.at(-1).connTotal === 187 && d.history.at(-1).maxQS === 1740 && d.history.at(-1).manualMaxS === 14040 && d.history.at(-1).longQ === 56);
});

test('normal: unas 120 conexiones y ninguna alerta crítica ni advertencia', () => {
  const d = demoArcadia(config, { scenario: 'normal', now: NOW });
  assert.equal(d.kpis.connections.total, 120);
  assert.equal(d.kpis.connections.status, 'ok');
  const alerts = buildArcadiaAlerts({ arcadia: d });
  assert.equal(alertCount(alerts), 0);
  assert.deepEqual(alerts.map(a => a.level), ['info']);     // solo el aviso de modo demostración
  assert.equal(d.db.status, 'ok');
  assert.ok(d.nodes.every(n => n.status === 'ok'));
});

test('una configuración inválida de Arcadia aparece en la campana como advertencia', () => {
  const items = buildArcadiaAlerts({ warning: 'Configuración de Arcadia inválida: falta config/arcadia.json' });
  assert.deepEqual(items.map(i => [i.level, i.id]), [['warning', 'arc-config']]);
  assert.equal(alertCount(items), 1);
});

test('escenario desconocido usa "normal"; los rangos se normalizan y el historial respeta el máximo de puntos', () => {
  assert.equal(demoArcadia(config, { scenario: 'x', now: NOW }).scenario, 'normal');
  const d = demoArcadia(config, { scenario: 'normal', range: '30d', now: NOW });
  assert.equal(d.range, '30d');
  assert.ok(d.history.length <= 361);
  assert.equal(demoArcadia(config, { range: '99y', now: NOW }).range, '24h');
});
