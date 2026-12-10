// Reglas puras de Arcadia: clasifican lo medido (A1–A8, B1–B4) con los umbrales de config/arcadia.json. Sin red ni reloj.
export const RANK = { ok: 0, warning: 1, critical: 2 };
export const worst = (...statuses) => statuses.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), 'ok');
const level = (value, warn, crit) => (value >= crit ? 'critical' : value >= warn ? 'warning' : 'ok');
const round1 = value => Math.round(value * 10) / 10;

const TOOLS = [['dbeaver', 'DBeaver'], ['pgadmin', 'pgAdmin'], ['psql', 'psql'], ['datagrip', 'DataGrip'], ['navicat', 'Navicat']];
export const manualRegex = pattern => new RegExp(pattern, 'i');
export const toolName = app => TOOLS.find(([key]) => String(app || '').toLowerCase().includes(key))?.[1] ?? null;
// Sesión manual: la herramienta lo delata por application_name, o la IP de origen no es de los nodos de aplicación.
// Sin IP (socket local del propio servidor) es "local": solo es manual si la herramienta coincide.
export function isManualSession(row, { appIps, manualApps }) {
  if (manualRegex(manualApps).test(row.app || '')) return true;
  return row.ip != null && row.ip !== '' && !appIps.includes(row.ip);
}
// Etiqueta de origen: nodo de aplicación, host de la BD, "Externo" (la IP se conserva aparte) o "local" (socket del propio servidor).
export const nodeLabeler = config => ip => {
  if (ip == null || ip === '') return 'local';
  const node = config.nodes.find(item => item.ip === ip);
  if (node) return node.key;
  if (ip === config.database.host) return `${config.database.name} (host BD)`;
  return 'Externo';
};

// A1: el % se calcula sobre los cupos usables por la aplicación (max_connections − superuser_reserved_connections): ahí reciben 53300.
export function classifyConnections({ total, active, idle, idleTx, max, reserved }, th) {
  const usable = Math.max(1, max - reserved), pct = round1(total / usable * 100);
  return { total, active, idle, idleInTx: idleTx, max, reserved, usable, pct, status: level(pct, th.warnPct, th.critPct) };
}
export function classifyLongQueries({ overMany, overWarn, overCrit, maxS, list }, th) {
  const status = overCrit >= 1 ? 'critical' : overWarn >= 1 || overMany >= th.warnManyCount ? 'warning' : 'ok';
  return { count: overMany, over5min: overWarn, over15min: overCrit, maxSeconds: maxS, status, queries: list };
}
export function classifyManual(sessions, th) {
  const active = sessions.filter(s => s.state === 'active');
  const maxActive = Math.max(0, ...active.map(s => s.seconds));
  const status = maxActive > th.critSeconds ? 'critical' : maxActive > th.warnSeconds ? 'warning' : 'ok';
  return { total: sessions.length, active: active.length, maxActiveSeconds: maxActive, status, sessions };
}
export const classifyIdleTx = ({ n, maxS }, th) => ({ count: n, maxSeconds: maxS, status: level(n, th.warnCount, th.critCount) });
export function classifyBlocks(list, th) {
  const maxS = Math.max(0, ...list.map(s => s.seconds));
  const status = list.length >= th.critCount || maxS > th.critSeconds ? 'critical' : maxS > th.warnSeconds ? 'warning' : 'ok';
  return { blocked: list.length, maxSeconds: maxS, status, sessions: list };
}
export function classifyReplica(replicas, expected, th) {
  const lag = Math.max(0, ...replicas.map(r => r.replayLagS));
  let status = 'ok';
  if (replicas.length < expected || lag > th.critLagSeconds) status = 'critical';
  else if (lag > th.warnLagSeconds || replicas.some(r => r.state !== 'streaming')) status = 'warning';
  return { expected, connected: replicas.length, maxLagSeconds: round1(lag), status, replicas };
}
// A8: reparto por (rol, base) y total por rol (% del cupo usable) y superusuarios frente a los cupos reservados.
// El estado de A8 sale del total del rol (un rol que concentra el cupo), no de cada fila. Los superusuarios nunca pasan de advertencia.
export function classifyRoles(rows, { usable, reserved }, th, labelOf) {
  const roles = new Map(), pct = n => round1(n / usable * 100);
  const bump = (target, row) => {
    const node = labelOf(row.ip), state = row.state || 'sin estado';
    target.total += row.n; target.byNode[node] = (target.byNode[node] || 0) + row.n; target.byState[state] = (target.byState[state] || 0) + row.n;
  };
  for (const row of rows) {
    const role = roles.get(row.user) ?? { user: row.user, total: 0, byNode: {}, byState: {}, rows: new Map() };
    const db = row.database ?? null, dbRow = role.rows.get(db) ?? { database: db, label: db ? `${row.user} · ${db}` : row.user, total: 0, byNode: {}, byState: {} };
    bump(role, row); bump(dbRow, row);
    role.rows.set(db, dbRow); roles.set(row.user, role);
  }
  const byRole = [...roles.values()].map(role => ({
    user: role.user, total: role.total, pctOfUsable: pct(role.total), status: level(role.total / usable * 100, th.warnPct, th.critPct), byNode: role.byNode, byState: role.byState,
    rows: [...role.rows.values()].sort((x, y) => y.total - x.total).map(r => ({ ...r, pctOfUsable: pct(r.total) }))
  })).sort((x, y) => y.total - x.total);
  const supers = rows.filter(row => row.superuser).map(row => ({ user: row.user, database: row.database ?? null, ip: row.ip ?? null, node: labelOf(row.ip), state: row.state, n: row.n }));
  const used = supers.reduce((sum, row) => sum + row.n, 0);
  const superStatus = reserved - used <= th.superFreeWarn ? 'warning' : 'ok'; // advertencia si quedan 1 o ningún cupo reservado libre
  return { byRole, superusers: { sessions: used, reserved, status: superStatus, list: supers }, status: worst(...byRole.map(r => r.status), superStatus) };
}
// B1–B4: código esperado. B3 solo vale como crítico (módulo no arrancó); B2 sin respuesta es crítico y otro código, advertencia.
export function classifyProbe(service, result, th) {
  if (result.error || result.status == null) return 'critical';
  if (result.status !== service.expect) return service.monitor === 'B2' ? 'warning' : 'critical';
  if (service.monitor !== 'B3' && result.ms > th.slowMs) return 'warning';
  return 'ok';
}

export const NA = reason => ({ unavailable: true, reason });
export const isNA = value => value == null || value.unavailable === true;
