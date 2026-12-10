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
  assert.match(html, /Superusuario \(sin herramienta\)/);
  assert.match(html, /DB_A \(host BD\)/);
  assert.match(html, /Externo/);
  assert.match(html, /9 sesiones de superusuario abiertas \(3 cupos reservados\)/);
  assert.match(html, /DO \$\$ DECLARE columna record/);
  // Solo lectura: los únicos botones son exportar evidencia y los rangos del historial
  const buttons = [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(m => m[1].replace(/<[^>]+>/g, '').trim());
  assert.deepEqual(buttons, ['Exportar evidencia', '1 h', '6 h', '24 h', '7 días', '30 días']);
  assert.doesNotMatch(html, /terminar|kill|reiniciar|cancelar sesi/i);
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
    assert.equal(hi.key, 'error'); assert.equal(hi.count, 6);                    // 4 críticas + 2 advertencias
    const hn = ecosystemHealth(arcadia, { corte: null, alerts: [], arcadia: normal, arcadiaAlerts: buildArcadiaAlerts({ arcadia: normal }) });
    assert.deepEqual([hn.key, hn.count], ['ok', 0]);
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
