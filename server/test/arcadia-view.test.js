import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { parseArcadiaConfig } from '../src/arcadia/config.js';
import { demoArcadia } from '../src/demo-arcadia.js';
import { buildArcadiaAlerts } from '../../web/src/alerts-arcadia.js';

const config = parseArcadiaConfig(readFileSync(new URL('../../config/arcadia.json', import.meta.url), 'utf8'));
const NOW = Date.parse('2026-12-10T18:00:00Z');
const noop = () => {};
const render = async (data, extra = {}) => {
  const vite = await createServer({ root: fileURLToPath(new URL('../../web', import.meta.url)), configFile: false, server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true } });
  try {
    const { ArcadiaView } = await vite.ssrLoadModule('/src/arcadia-view.jsx');
    return renderToStaticMarkup(React.createElement(ArcadiaView, { data, error: '', loading: false, load: noop, range: '24h', setRange: noop, scenario: 'normal', setScenario: noop, ...extra })).replaceAll('<!-- -->', '');
  } finally { await vite.close(); }
};

test('vista de Arcadia en incidente-0712: indicadores, matriz, tablas y sin botones de acción', async () => {
  const html = await render(demoArcadia(config, { scenario: 'incidente-0712', now: NOW }), { scenario: 'incidente-0712' });
  assert.match(html, /187<small> \/ 197 usables/);
  assert.match(html, /máx\. 200/);
  assert.match(html, /29 min/);                    // consulta más larga de la aplicación
  assert.match(html, /3 h 54 min/);                // sesión manual, por separado
  assert.match(html, /PRODUCCION_A/);
  assert.match(html, /mx bad/);                    // priceBook caído
  assert.match(html, /mx na off/);                 // :85 desactivado: atenuado, no rojo
  // A3: solo la activa; las sesiones de superusuario (inactivas) aparecen únicamente en la tabla Superusuarios
  assert.doesNotMatch(html, /Superusuario \(sin herramienta\)/);
  assert.doesNotMatch(html, /Inactivas \(/);
  assert.equal((html.match(/SELECT 1/g) || []).length, 0);
  assert.match(html, /Superusuarios y cupos reservados/);
  assert.equal((html.match(/<b>postgres<\/b>/g) || []).length, 1);     // solo la tabla de superusuarios (en conexiones es "postgres · postgres")
  assert.match(html, /DB_A \(host BD\)/);
  assert.match(html, /Externo/);
  assert.match(html, /9 sesiones de superusuario abiertas \(3 cupos reservados\)/);
  assert.match(html, /DO \$\$ DECLARE columna record/);
  // Solo lectura: los únicos botones son exportar evidencia y los rangos del historial
  const buttons = [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(m => m[1].replace(/<[^>]+>/g, '').trim());
  assert.deepEqual(buttons, ['Exportar evidencia', '1 h', '6 h', '24 h', '7 días', '30 días']);
  assert.doesNotMatch(html, /terminar|kill|reiniciar|cancelar sesi/i);
});

test('A3: las manuales inactivas que no son de superusuario van en un bloque plegable "Inactivas (n)"', async () => {
  const data = demoArcadia(config, { scenario: 'incidente-0712', now: NOW });
  data.db.a3.sessions.push({ pid: 77, user: 'ana', app: 'DBeaver', tool: 'DBeaver', ip: '180.1.3.99', node: 'Externo', state: 'idle', seconds: 600, query: 'select 1', superuser: false });
  const html = await render(data);
  assert.match(html, /<details class="fold"><summary>Inactivas \(1\)<\/summary>/);
  assert.match(html, /<b>ana<\/b>/);
  assert.equal((html.match(/<b>postgres<\/b>/g) || []).length, 1);     // las de superusuario siguen fuera de A3
});

test('vista de Arcadia en normal: todo en verde, sin consultas ni sesiones manuales', async () => {
  const html = await render(demoArcadia(config, { scenario: 'normal', now: NOW }));
  assert.match(html, /120<small> \/ 197 usables/);
  assert.match(html, /Sin consultas activas de más de 2 min/);
  assert.match(html, /Sin sesiones manuales/);
  assert.match(html, /Ninguna/);
  assert.doesNotMatch(html, /mx bad|mx warn/);
});

test('vista con conexiones agotadas (53300) y con PostgreSQL sin datos', async () => {
  const base = demoArcadia(config, { scenario: 'normal', now: NOW });
  const gone = { unavailable: true, reason: 'Conexiones agotadas' };
  const sat = await render({ ...base, db: { saturated: true, status: 'critical', host: 'DB_A', message: 'Conexiones agotadas en PostgreSQL: el monitor no pudo abrir una conexión (53300).' }, kpis: { ...base.kpis, connections: { saturated: true, status: 'critical', usable: 197 }, activeQueries: gone, longestQuery: gone, longestManual: gone } });
  assert.match(sat, /Agotadas/);
  assert.match(sat, /53300/);
  const partial = await render({ ...base, status: 'partial', warnings: [{ source: 'PostgreSQL', message: 'No se alcanza PostgreSQL (red o puerto).' }], db: { unavailable: true, reason: 'No se alcanza PostgreSQL' }, kpis: { ...base.kpis, connections: { unavailable: true, reason: 'x' }, activeQueries: { unavailable: true, reason: 'x' }, longestQuery: { unavailable: true, reason: 'x' }, longestManual: { unavailable: true, reason: 'x' } } });
  assert.match(partial, /PostgreSQL · Sin datos/);
  assert.match(partial, /No se alcanza PostgreSQL/);
  assert.match(partial, /PRODUCCION_C/);           // la matriz de nodos sigue
});

test('estado por ecosistema y servicios desactivados no generan alertas', async () => {
  const vite = await createServer({ root: fileURLToPath(new URL('../../web', import.meta.url)), configFile: false, server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true } });
  try {
    const { ecosystemHealth } = await vite.ssrLoadModule('/src/ecosystems-view.jsx');
    const incident = demoArcadia(config, { scenario: 'incidente-0712', now: NOW }), normal = demoArcadia(config, { scenario: 'normal', now: NOW });
    const arcadia = { id: 'arcadia', status: 'active' }, controller = { id: 'controller', status: 'active' };
    const hi = ecosystemHealth(arcadia, { corte: null, alerts: [], arcadia: incident, arcadiaAlerts: buildArcadiaAlerts({ arcadia: incident }) });
    assert.deepEqual([hi.key, hi.text], ['error', 'Crítico']); assert.equal(hi.count, 6);                    // 4 críticas + 2 advertencias
    const hn = ecosystemHealth(arcadia, { corte: null, alerts: [], arcadia: normal, arcadiaAlerts: buildArcadiaAlerts({ arcadia: normal }) });
    assert.deepEqual([hn.key, hn.text, hn.count], ['ok', 'Normal', 0]);
    // "Error" y "Sin datos" son de la recolección, no de la salud
    assert.equal(ecosystemHealth(arcadia, { corte: null, alerts: [], arcadia: { status: 'error' }, arcadiaAlerts: [] }).text, 'Error');
    assert.equal(ecosystemHealth(arcadia, { corte: null, alerts: [], arcadia: { status: 'partial' }, arcadiaAlerts: [] }).text, 'Sin datos (parcial)');
    assert.equal(ecosystemHealth(arcadia, { corte: null, alerts: [], arcadia: null, arcadiaAlerts: [] }).text, 'Sin datos');
    const warn = [{ level: 'warning' }];
    assert.equal(ecosystemHealth(arcadia, { corte: null, alerts: [], arcadia: normal, arcadiaAlerts: warn }).text, 'Advertencia');
    // las alertas de Arcadia no contaminan a Controller
    assert.equal(ecosystemHealth(controller, { corte: { status: 'ok' }, alerts: [], arcadia: incident, arcadiaAlerts: buildArcadiaAlerts({ arcadia: incident }) }).key, 'ok');
    assert.equal(ecosystemHealth(arcadia, { corte: null, alerts: [], arcadia: null, arcadiaAlerts: [] }).key, 'unknown');
    const invalid = ecosystemHealth(arcadia, { corte: null, alerts: [], arcadia: null, arcadiaAlerts: buildArcadiaAlerts({ warning: 'Configuración de Arcadia inválida: x' }) });
    assert.deepEqual([invalid.key, invalid.count], ['partial', 1]);
  } finally { await vite.close(); }
  const disabled = normal => normal.nodes.flatMap(n => n.services).filter(s => s.status === 'disabled');
  const demo = demoArcadia(config, { scenario: 'incidente-0712', now: NOW });
  assert.equal(disabled(demo).length, 2);
  assert.ok(!buildArcadiaAlerts({ arcadia: demo }).some(a => a.id.includes('interfaces85')));
});

test('la hora se muestra en America/Guatemala y A8 por (rol, base); el cupo usable se rotula en 197', async () => {
  const html = await render(demoArcadia(config, { scenario: 'incidente-0712', now: NOW }));   // NOW = 18:00:00 UTC
  assert.match(html, /jue 10-dic 12:00:00 \(hora de Guatemala\)/);
  assert.doesNotMatch(html, /UTC · cada/);
  for (const label of ['cbos · arcadia_cbos', 'cbos · arcadia_cas', 'elliott · arcadia_cas', 'opencard · arcadia_cas']) assert.ok(html.includes(`<b>${label}</b>`), label);
  assert.doesNotMatch(html, /arcadia_cas<\/b><\/td><td class="mono">12</);       // no existe un rol "arcadia_cas" con las 12 conexiones
  assert.match(html, /cupo usable 197 \(máx\. 200 − 3 reservadas\)/);
  const data = demoArcadia(config, { scenario: 'incidente-0712', now: NOW });
  assert.ok(data.history.every(p => p.connMax === 197));                                     // la línea "Cupo usable" se dibuja en 197, no en 200
});

test('con los sondeos HTTP desactivados la matriz dice por qué y no se pide nada a los nodos', async () => {
  const base = demoArcadia(config, { scenario: 'normal', now: NOW });
  const reason = 'Sondeos HTTP desactivados (ARCADIA_HTTP_ENABLED=false)';
  const off = { ...base, httpEnabled: false, nodes: { unavailable: true, reason }, kpis: { ...base.kpis, nodesDown: { unavailable: true, reason } } };
  const html = await render(off);
  assert.match(html, /Sondeos HTTP desactivados \(ARCADIA_HTTP_ENABLED=false\)/);
  assert.ok(buildArcadiaAlerts({ arcadia: off }).some(a => a.id === 'arc-http-off' && a.level === 'info'));
  assert.equal(buildArcadiaAlerts({ arcadia: off }).filter(a => a.level !== 'info').length, 0);
});
