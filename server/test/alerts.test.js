import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { alertCount, buildAlerts, worstLevel } from '../../web/src/alerts.js';
import { demoCorte } from '../src/demo-corte.js';

const healthy = { mode: 'live', dbs: { huawei: [{ name: 'TerraController', state: 'ONLINE', standby: false }] }, nodes: [{ key: 'web01', name: 'WEB01', status: 'ok' }], alerts: [], warnings: [], historyEnabled: true,
  kpis: { ha: { state: 'SYNCHRONIZED', health: 'HEALTHY', logSendQueueKb: 0, redoQueueKb: 0 }, errors: { count: 0, pct: 0 } },
  activity: { pools: [{ app: 'A', pct: 10, alert: false }], zombies: [], blockChains: [], cpuQueue: { sustained: false } } };

test('sin problemas no hay alertas y el nivel es ok', () => {
  const items = buildAlerts({ corte: healthy });
  assert.deepEqual(items, []);
  assert.equal(worstLevel(items), 'ok');
  assert.equal(alertCount(items), 0);
});

test('HA no saludable, nodo caído y fuentes sin datos generan alertas ordenadas por gravedad', () => {
  const corte = { ...healthy, nodes: [{ key: 'web02', name: 'WEB02', ip: '10.0.0.2', status: 'down' }], warnings: [{ source: 'NGINX_LOG', message: 'HTTP 403' }],
    kpis: { ...healthy.kpis, ha: { state: 'NOT SYNCHRONIZING', health: 'NOT_HEALTHY', redoQueueKb: 2048, logSendQueueKb: 0 } },
    activity: { ...healthy.activity, pools: [{ app: 'Controller-Site', pct: 91, alert: true, total: 455, max: 500 }], zombies: [{}, {}] } };
  const items = buildAlerts({ corte });
  assert.deepEqual(items.map(i => i.level), ['critical', 'critical', 'warning', 'warning', 'warning']);
  assert.match(items.find(i => i.id === 'ha-health').title, /NOT_HEALTHY/);
  assert.match(items.find(i => i.id === 'ha-health').detail, /2\.0 MB/);
  assert.equal(alertCount(items), 5);
  assert.equal(worstLevel(items), 'critical');
});

test('las notificaciones informativas no cuentan como alertas', () => {
  const items = buildAlerts({ corte: { ...healthy, mode: 'demo', historyEnabled: false }, dashboard: { warnings: [], databases: [{ database: 'DS', status: 'notcreated' }] } });
  assert.equal(items.length, 3);
  assert.ok(items.every(i => i.level === 'info'));
  assert.equal(alertCount(items), 0);
  assert.equal(worstLevel(items), 'ok');
});

test('un permiso faltante es una advertencia, no una alerta crítica de base caída', () => {
  const items = buildAlerts({ corte: healthy, dashboard: { warnings: [], databases: [{ database: 'TerraController', status: 'noaccess', databaseState: 'SIN PERMISO' }, { database: 'DS', status: 'offline', databaseState: 'INACCESIBLE' }] } });
  assert.deepEqual(items.map(i => [i.level, i.id]), [['critical', 'dbs-DS'], ['warning', 'dbs-noaccess-TerraController']]);
});

test('una respuesta sin datos (unavailable) no rompe el cálculo y el demo sí produce alertas', () => {
  assert.doesNotThrow(() => buildAlerts({ corte: { ...healthy, kpis: { ha: { unavailable: true }, errors: null }, activity: { unavailable: true }, dbs: { huawei: { unavailable: true } } } }));
  const demo = buildAlerts({ corte: demoCorte('24h') });
  assert.ok(demo.some(i => i.id === 'zombies') && demo.some(i => i.level === 'info'));
});

test('el encabezado muestra el contador de alertas y solo ofrece cerrar sesión si la plataforma la exige', async () => {
  const vite = await createServer({ root: fileURLToPath(new URL('../../web', import.meta.url)), configFile: false, server: { middlewareMode: true }, appType: 'custom' });
  try {
    const { AppHeader } = await vite.ssrLoadModule('/src/app-header.jsx');
    const alerts = [{ level: 'critical', id: 'x', title: 'Falla', detail: '' }, { level: 'info', id: 'y', title: 'Nota', detail: '' }];
    const open = props => renderToStaticMarkup(React.createElement(AppHeader, { mode: 'live', loading: false, onRefresh() {}, alerts, onLogout() {}, ...props }));
    const without = open({ session: { authRequired: false, user: null } });
    assert.match(without, /Centro de Monitoreo de Infraestructura Tecnológica/);
    assert.match(without, /bell-count">1</, 'la informativa no suma');
    assert.match(without, /1 alertas activas/);
    assert.doesNotMatch(without, /Cerrar sesión/);
    const withAuth = open({ session: { authRequired: true, user: 'wrosales' } });
    assert.match(withAuth, /Cerrar sesión/);
    assert.match(withAuth, /wrosales/);
  } finally { await vite.close(); }
});
