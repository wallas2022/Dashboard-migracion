// Alertas y notificaciones del encabezado, derivadas de las respuestas de /api/corte y /api/dashboard.
// Alertas: algo requiere atención (critical > warning). Notificaciones (info): contexto de la plataforma, no son fallas.
const unavailable = value => value == null || value.unavailable === true;
const LEVEL_ORDER = { critical: 0, warning: 1, info: 2 };
const kbLabel = kb => kb >= 1024 ? (kb / 1024).toFixed(1) + ' MB' : kb + ' KB';

export function buildAlerts({ corte, dashboard } = {}) {
  const items = [];
  const add = (level, id, title, detail = '') => items.push({ level, id, title, detail });
  if (corte) {
    for (const [name, dbs] of Object.entries(corte.dbs || {})) {
      if (unavailable(dbs)) continue;
      for (const db of dbs) if (db.state !== 'ONLINE' && !db.standby) add('critical', `db-${name}-${db.name}`, `Base ${db.name} en estado ${db.state}`, 'Servidor SQL de Huawei');
    }
    for (const node of corte.nodes || []) if (node.status === 'down') add('critical', `node-${node.key}`, `${node.name} sin respuesta`, node.ip || '');
    for (const a of corte.alerts || []) add('critical', `noresp-${a.node}-${a.port}`, `${a.node} sin respuesta en ${a.app} :${a.port}`, a.since ? `desde ${a.since}` : '');
    for (const d of corte.directAccess || []) add('critical', `direct-${d.node}-${d.ip}`, `${d.node} recibe peticiones directas desde ${d.ip}`, `${d.req} en los últimos minutos${d.ports?.length ? ' · puerto ' + d.ports.join(', ') : ''} · no pasan por el balanceador`);
    const ha = corte.kpis?.ha;
    if (!unavailable(ha)) {
      if (ha.health && ha.health !== 'HEALTHY') add('critical', 'ha-health', `Alta disponibilidad: ${ha.health}`, `estado ${ha.state || 'sin dato'} · redo ${kbLabel(ha.redoQueueKb || 0)}`);
      else if (ha.state && ha.state !== 'SYNCHRONIZED') add('warning', 'ha-state', `Alta disponibilidad: ${ha.state}`, `cola de envío ${kbLabel(ha.logSendQueueKb || 0)} · redo ${kbLabel(ha.redoQueueKb || 0)}`);
    }
    const errors = corte.kpis?.errors;
    if (!unavailable(errors) && errors.count > 0) add('warning', 'errors-5xx', `${errors.count} errores 5xx en el último minuto (${errors.pct}%)`, errors.topApp ? `${errors.topApp.name} :${errors.topApp.port}` : '');
    const act = corte.activity;
    if (act && !unavailable(act)) {
      if (!unavailable(act.pools)) for (const pool of act.pools) if (pool.alert) add('warning', `pool-${pool.app}`, `Pool ${pool.app} al ${pool.pct}%`, `${pool.total} de ${pool.max} conexiones`);
      if (!unavailable(act.zombies) && act.zombies.length) add('warning', 'zombies', `${act.zombies.length} sesiones zombie`, 'transacciones abiertas sin actividad');
      if (!unavailable(act.blockChains) && act.blockChains.length) add('warning', 'blocks', `${act.blockChains.length} cadenas de bloqueo`, 'sesiones esperando a otra sesión');
      if (!unavailable(act.cpuQueue) && act.cpuQueue.sustained) add('warning', 'cpu-queue', 'Cola de CPU sostenida', 'tareas esperando CPU en varias muestras seguidas');
    }
    for (const w of corte.warnings || []) add('warning', `w-${w.source}`, `${w.source}: ${w.message}`, 'fuente sin datos');
    if (corte.historyEnabled === false) add('info', 'no-history', 'Historial desactivado', 'requiere Node 22.13 o superior (node:sqlite)');
    if (corte.mode === 'demo') add('info', 'demo', 'Modo demostración', 'los datos mostrados son de ejemplo');
  }
  if (dashboard) {
    for (const w of dashboard.warnings || []) add('warning', `d-${w.source}`, `${w.source}: ${w.message}`, 'bases de datos');
    for (const db of dashboard.databases || []) if (db.status === 'offline') add('critical', `dbs-${db.database}`, `Base ${db.database} inaccesible`, db.databaseState || '');
    for (const db of dashboard.databases || []) if (db.status === 'noaccess') add('warning', `dbs-noaccess-${db.database}`, `Sin permiso de lectura en ${db.database}`, 'la cuenta de monitoreo no tiene acceso a esa base (no es una falla de la base)');
    for (const db of dashboard.databases || []) if (db.status === 'notcreated') add('info', `dbs-nc-${db.database}`, `${db.database} aún no existe en Huawei`, 'no es una falla');
  }
  const seen = new Set();
  return items.filter(item => !seen.has(item.id) && seen.add(item.id)).sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
}
export const alertCount = items => items.filter(item => item.level !== 'info').length;
export const worstLevel = items => items.find(item => item.level === 'critical') ? 'critical' : items.find(item => item.level === 'warning') ? 'warning' : 'ok';
