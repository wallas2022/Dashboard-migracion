// Monitoreo del ecosistema Arcadia (modo demo). Genera lo "medido" y lo pasa por las mismas reglas que el modo live (arcadiaResponse).
// Escenarios: normal e incidente-0712 (el del 07/12/2026: sesión manual de DBeaver + consultas del dashboard de cbos hasta agotar conexiones).
// Las horas son relativas al momento actual (hora de Guatemala como "UTC aparente").
import { MAX_POINTS, normalizeRange, rangeHours } from './history-db.js';
import { arcadiaResponse } from './arcadia/response.js';

export const SCENARIOS = ['normal', 'incidente-0712'];
export const normalizeScenario = name => (SCENARIOS.includes(name) ? name : 'normal');
const stampOf = ms => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const N = { A: '180.1.3.191', B: '180.1.7.246', C: '180.1.7.35' };
const DB_HOST_IP = '180.1.4.176', DBEAVER_IP = '180.1.3.125', INCIDENT_MINUTES = 234; // 3 h 54 min de la sesión manual

// "rol|base" → [[ip, activas, inactivas, "idle in transaction"], …]. El CAS entra con cbos, elliott y opencard a la base arcadia_cas (log del 07/12).
// Las bases de aws, opencard, elliott e interfaces son supuestos de la demo.
const NORMAL = {
  'cbos|arcadia_cbos': [[N.C, 3, 5, 0], [N.A, 4, 10, 0], [N.B, 3, 11, 0]], 'cbos|arcadia_cas': [[N.A, 0, 3, 0]],
  'aws|arcadia_cbos': [[N.A, 2, 8, 1], [N.B, 1, 8, 0]], 'opencard|opencard': [[N.A, 2, 10, 1], [N.B, 1, 10, 0]], 'elliott|elliott': [[N.A, 1, 6, 1], [N.B, 0, 6, 0]],
  'elliott|arcadia_cas': [[N.A, 1, 3, 0], [N.B, 0, 3, 0]], 'opencard|arcadia_cas': [[N.B, 0, 4, 0]],
  'interfaces|interfaces_cbos': [[N.A, 1, 5, 0], [N.B, 0, 6, 0]]
};
const INCIDENT = {
  'cbos|arcadia_cbos': [[N.C, 22, 8, 0], [N.A, 17, 6, 0], [N.B, 17, 14, 0]], 'cbos|arcadia_cas': [[N.C, 0, 2, 0], [N.A, 0, 2, 0]],
  'aws|arcadia_cbos': [[N.A, 3, 12, 2], [N.B, 2, 4, 1]], 'opencard|opencard': [[N.A, 2, 10, 2], [N.B, 2, 10, 1]], 'elliott|elliott': [[N.A, 1, 7, 1], [N.B, 1, 7, 1]],
  'elliott|arcadia_cas': [[N.A, 1, 1, 0], [N.B, 1, 1, 0]], 'opencard|arcadia_cas': [[N.A, 0, 2, 0], [N.B, 0, 2, 0]],
  'interfaces|interfaces_cbos': [[N.A, 1, 5, 0], [N.B, 0, 6, 0]],
  'unoconsulta|arcadia_cbos': [[DBEAVER_IP, 1, 0, 0]], 'postgres|postgres': [[DB_HOST_IP, 0, 9, 0]] // 9 sesiones postgres inactivas desde el host de la BD (ocupaban los cupos reservados)
};
const STATES = ['active', 'idle', 'idle in transaction'];
const rowsOf = spec => Object.entries(spec).flatMap(([key, items]) => { const [user, database] = key.split('|'); return items.flatMap(([ip, ...counts]) =>
  counts.map((n, i) => ({ user, database, ip, state: STATES[i], n, superuser: user === 'postgres' })).filter(row => row.n > 0)); });

const STOCK = 'select stockmovem0_.id as id1_58_, stockmovem0_.quantity as quantity2_58_, stockmovem0_.movement_date as movement3_58_ from stock_movement stockmovem0_ where stockmovem0_.store_id=? and stockmovem0_.movement_date between ? and ?';
const PD = 'select pd.code, pd.name, sum(sm.quantity) from product_detail pd inner join stock_movement sm on sm.product_id = pd.id inner join stockMovementType t on t.id = sm.type_id where sm.store_id = ? group by pd.code, pd.name';
// El script de DBeaver del 07/12 (bloque anónimo DO) es una sesión manual (A3): no cuenta en A2, que mide solo la aplicación.
const DBEAVER_QUERY = "DO $$ DECLARE columna record; encontrado boolean; coincidencias integer; BEGIN FOR columna IN select table_schema, table_name, column_name from information_schema.columns where data_type in ('character varying', 'text') LOOP";
function incidentQueries() {
  const ips = [N.C, N.A, N.B], list = [];
  for (let i = 0; i < 25; i++) list.push({ pid: 9100 + i, user: 'cbos', app: 'cbos', ip: ips[i % 3], seconds: 1740 - i * 55, query: PD.slice(0, 200) });
  for (let j = 0; j < 31; j++) list.push({ pid: 9200 + j, user: 'cbos', app: 'cbos', ip: ips[j % 3], seconds: 660 - j * 17, query: STOCK.slice(0, 200) });
  return list.sort((a, b) => b.seconds - a.seconds);
}

export function demoPgData(scenario, config) {
  const incident = scenario === 'incidente-0712';
  const rows = rowsOf(incident ? INCIDENT : NORMAL), sum = state => rows.filter(r => r.state === state).reduce((s, r) => s + r.n, 0);
  const total = rows.reduce((s, r) => s + r.n, 0);
  const queries = incident ? incidentQueries() : [];
  const over = limit => queries.filter(q => q.seconds > limit).length, th = config.thresholds.A2;
  const manual = incident ? [
    { pid: 9001, user: 'unoconsulta', app: 'DBeaver 24.3.0 - Script-17.sql', ip: DBEAVER_IP, state: 'active', seconds: INCIDENT_MINUTES * 60, query: DBEAVER_QUERY.slice(0, 200), superuser: false },
    ...Array.from({ length: 9 }, (_, i) => ({ pid: 9300 + i, user: 'postgres', app: '', ip: DB_HOST_IP, state: 'idle', seconds: 18000 + i * 600, query: 'SELECT 1', superuser: true }))
  ] : [];
  return {
    version: '15.10',
    a1: { total, active: sum('active'), idle: sum('idle'), idleTx: sum('idle in transaction'), max: config.database.expectedMaxConnections, reserved: 3 },
    a2: { overMany: over(th.warnManySeconds), overWarn: over(th.warnSeconds), overCrit: over(th.critSeconds), maxS: queries[0]?.seconds ?? 0, list: queries.slice(0, 20) },
    a3: manual,
    a4: { n: 0, maxS: 0 }, // las 8 "idle in transaction" del incidente llevan menos de 10 min: no cuentan en A4
    a6: [],
    a7: [{ name: 'walreceiver', ip: null, state: 'streaming', sync: 'async', replayLagS: incident ? 0.8 : 0.3, lagBytes: 2048 }],
    a8: rows
  };
}

export function demoHttp(scenario, config) {
  return config.nodes.flatMap((node, ni) => node.services.filter(svc => svc.enabled !== false).map((svc, si) => {
    const down = scenario === 'incidente-0712' && node.key === 'PRODUCCION_A' && svc.id === 'pricebook'; // priceBook no arrancó en un nodo (B3)
    return { node: node.key, id: svc.id, status: down ? 404 : svc.expect, ms: down ? 212 : 38 + ((ni * 7 + si * 13) % 90) + (scenario === 'incidente-0712' ? 400 : 0), error: null };
  }));
}

function demoHistory(scenario, rangeName, nowMs) {
  const range = normalizeRange(rangeName), hours = rangeHours(range), bucketMin = Math.max(1, Math.ceil(hours * 60 / MAX_POINTS));
  const minute = Math.floor(nowMs / 60000) * 60000, incident = scenario === 'incidente-0712', history = [];
  for (let ago = hours * 60; ago >= 0; ago -= bucketMin) {
    const base = 118 + 14 * Math.sin(ago / 37) + 6 * Math.sin(ago / 700);
    const ramp = incident && ago < INCIDENT_MINUTES ? (INCIDENT_MINUTES - ago) / INCIDENT_MINUTES : 0; // sube hasta 187 y la consulta más larga crece
    const total = Math.round(base * (1 - ramp) + 187 * ramp);
    history.push({ t: stampOf(minute - ago * 60000), samples: bucketMin, connTotal: total, connActive: Math.round(total * (0.14 + ramp * 0.24)), connIdleTx: ramp ? Math.round(ramp * 8) : 2,
      connMax: 197, longQ: incident ? Math.round(ramp * 56) : 0, maxQS: incident ? Math.round(ramp * 1740) : 0, manualActive: ramp ? 1 : 0, manualMaxS: incident ? Math.round(ramp * INCIDENT_MINUTES * 60) : 0, blocked: 0,
      replLagS: 0.3, httpDown: incident && ago < 95 ? 1 : 0, httpSlow: 0, saturated: 0 });
  }
  return { range, history };
}

export function demoArcadia(config, { scenario, range, now = Date.now() } = {}) {
  const name = normalizeScenario(scenario), tz = -6 * 3600000;
  const { body } = arcadiaResponse(
    { pg: { status: 'fulfilled', value: demoPgData(name, config) }, http: { status: 'fulfilled', value: demoHttp(name, config) } },
    { config, now, tzOffsetMs: tz, mode: 'demo', scenario: name });
  return { ...body, ...demoHistory(name, range, now + tz), historyEnabled: true, historyStore: 'demo' };
}
