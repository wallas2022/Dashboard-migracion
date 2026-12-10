// Respuesta de /api/ecosystems/arcadia: combina lo medido (PostgreSQL y sondeos HTTP) con las reglas. Función pura (sin red ni reloj).
import { NA, classifyBlocks, classifyConnections, classifyIdleTx, classifyLongQueries, classifyManual, classifyProbe, classifyReplica, classifyRoles, isManualSession, nodeLabeler, toolName, worst } from './rules.js';

const stampOf = ms => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

// Fuentes: { pg, http } con la forma de Promise.allSettled ({ status, value | reason }).
export function arcadiaResponse(inputs, { config, now = Date.now(), tzOffsetMs = -6 * 3600000, mode = 'live', scenario, lastUsable } = {}) {
  const th = config.thresholds, warnings = [];
  const pgResult = inputs.pg, httpResult = inputs.http;
  let db, kpis = {}, saturated = false, pgFailed = false;

  if (pgResult?.status === 'fulfilled') {
    const d = pgResult.value, labelOf = nodeLabeler(config);
    const manualRows = d.a3.filter(row => isManualSession(row, config)).map(row => ({ ...row, node: labelOf(row.ip), tool: toolName(row.app) ?? (row.superuser && !row.app ? 'Superusuario (sin herramienta)' : 'Desconocida') }));
    const a1 = classifyConnections(d.a1, th.A1);
    const a2 = classifyLongQueries(d.a2, th.A2);
    a2.queries = a2.queries.map(q => ({ ...q, node: labelOf(q.ip) }));
    const a3 = classifyManual(manualRows, th.A3);
    const a4 = classifyIdleTx(d.a4, th.A4);
    const a6 = classifyBlocks(d.a6, th.A6);
    const a7 = classifyReplica(d.a7, config.database.expectedReplicas, th.A7);
    const a8 = classifyRoles(d.a8, a1, th.A8, labelOf);
    db = { host: config.database.name, version: d.version, saturated: false, status: worst(a1.status, a2.status, a3.status, a4.status, a6.status, a7.status, a8.status), a1, a2, a3, a4, a6, a7, a8 };
    kpis = {
      connections: a1,
      activeQueries: { count: d.a1.active },
      longestQuery: { seconds: d.a2.maxS, status: a2.status },
      longestManual: { seconds: a3.maxActiveSeconds, status: a3.status },
      manualSessions: { active: a3.active, status: a3.status }
    };
  } else if (pgResult?.reason?.category === 'saturated') {
    // A5: no poder conectar por "too many clients" ES el dato, no una fuente sin datos.
    saturated = true;
    db = { host: config.database.name, saturated: true, status: 'critical', message: 'Conexiones agotadas en PostgreSQL: el monitor no pudo abrir una conexión (53300).' };
    const gone = NA('Conexiones agotadas');
    kpis = { connections: { saturated: true, status: 'critical', usable: lastUsable ?? null }, activeQueries: gone, longestQuery: gone, longestManual: gone, manualSessions: gone };
  } else {
    pgFailed = true;
    const reason = pgResult?.reason?.message || 'Fuente no configurada';
    db = NA(reason);
    kpis = { connections: NA(reason), activeQueries: NA(reason), longestQuery: NA(reason), longestManual: NA(reason), manualSessions: NA(reason) };
    if (pgResult) warnings.push({ source: 'PostgreSQL', message: reason });
  }

  let nodes, httpFailed = false, httpOff = false;
  if (httpResult?.status === 'disabled') {
    // Fase solo PostgreSQL (ARCADIA_HTTP_ENABLED=false): no es una falla de la fuente, está apagada a propósito.
    httpOff = true;
    nodes = NA('Sondeos HTTP desactivados (ARCADIA_HTTP_ENABLED=false)'); kpis.nodesDown = nodes;
  } else if (httpResult?.status === 'fulfilled') {
    const byKey = new Map(httpResult.value.map(item => [item.node + '/' + item.id, item]));
    nodes = config.nodes.map(node => {
      const services = (node.services || []).map(svc => {
        if (svc.enabled === false) return { id: svc.id, name: svc.name, monitor: svc.monitor, port: svc.port, expect: svc.expect, enabled: false, httpStatus: null, ms: null, error: null, status: 'disabled' };
        const r = byKey.get(node.key + '/' + svc.id) ?? { status: null, ms: null, error: 'SIN_SONDEO' };
        return { id: svc.id, name: svc.name, monitor: svc.monitor, port: svc.port, expect: svc.expect, enabled: true, httpStatus: r.status, ms: r.ms, error: r.error, status: classifyProbe(svc, r, th.B) };
      });
      return { key: node.key, ip: node.ip, status: worst(...services.filter(s => s.enabled).map(s => s.status)), services };
    });
    const down = nodes.flatMap(n => n.services.filter(s => s.status === 'critical'));
    kpis.nodesDown = { nodes: nodes.filter(n => n.status === 'critical').length, services: down.length, status: down.length ? 'critical' : 'ok' };
  } else {
    httpFailed = true;
    const reason = httpResult?.reason?.message || 'Fuente no configurada';
    nodes = NA(reason); kpis.nodesDown = NA(reason);
    if (httpResult) warnings.push({ source: 'Sondeos HTTP', message: reason });
  }

  const all = nodes.unavailable ? [] : nodes.flatMap(n => n.services.filter(s => s.enabled));
  const lastTotal = db.a1 ? db.a1.total : saturated ? lastUsable ?? null : null;
  const httpGone = httpFailed || httpOff;
  const sample = pgFailed && httpGone ? null : {
    t: stampOf(now + tzOffsetMs),
    connTotal: lastTotal, connActive: db.a1?.active ?? null, connIdleTx: db.a1?.idleInTx ?? null, connMax: db.a1?.usable ?? (saturated ? lastUsable ?? null : null),
    longQ: db.a2 ? db.a2.count : null, maxQS: db.a2 ? db.a2.maxSeconds : null, manualActive: db.a3 ? db.a3.active : null, manualMaxS: db.a3 ? db.a3.maxActiveSeconds : null, blocked: db.a6 ? db.a6.blocked : null,
    replLagS: db.a7 ? db.a7.maxLagSeconds : null,
    httpDown: nodes.unavailable ? null : all.filter(s => s.status === 'critical').length, httpSlow: nodes.unavailable ? null : all.filter(s => s.status === 'warning').length,
    saturated: saturated ? 1 : 0
  };
  const status = pgFailed && httpGone ? 'error' : pgFailed || httpFailed ? 'partial' : 'ok';
  return { httpStatus: status === 'error' ? 503 : 200, sample, localNow: now + tzOffsetMs,
    body: { generatedAt: new Date(now).toISOString(), mode, ...(scenario ? { scenario } : {}), status, httpEnabled: !httpOff, warnings, kpis, db, nodes } };
}
