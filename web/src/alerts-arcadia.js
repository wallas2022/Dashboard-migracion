// Alertas del ecosistema Arcadia, derivadas de la respuesta de /api/ecosystems/arcadia (los niveles ya vienen calculados con los umbrales del servidor).
// Mismos niveles que alerts.js: critical, warning e info. Los ids llevan el prefijo "arc-" para no chocar con los de Controller.
const LEVEL_ORDER = { critical: 0, warning: 1, info: 2 };
const unavailable = value => value == null || value.unavailable === true;
export const durationLabel = seconds => {
  const s = Math.round(seconds || 0), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h} h ${m} min` : m ? `${m} min` : `${s} s`;
};

// warning: texto de /api/ecosystems cuando la configuración de Arcadia no es válida (el conector no inició).
export function buildArcadiaAlerts({ arcadia, warning } = {}) {
  const items = [];
  const add = (level, id, title, detail = '') => items.push({ level, id, title, detail });
  if (warning) add('warning', 'arc-config', warning, 'Arcadia no se monitorea hasta corregir config/arcadia.json');
  if (!arcadia) return items;
  const db = arcadia.db;
  if (db?.saturated) add('critical', 'arc-a5', 'Conexiones agotadas en PostgreSQL', 'el monitor no pudo abrir una conexión (53300): las aplicaciones tampoco pueden');
  else if (db && !unavailable(db)) {
    const { a1, a2, a3, a4, a6, a7, a8 } = db;
    if (a1.status !== 'ok') add(a1.status, 'arc-a1', `Conexiones al ${a1.pct} % del cupo usable`, `${a1.total} de ${a1.usable} usables (max_connections ${a1.max}, ${a1.reserved} reservadas)`);
    if (a2.status !== 'ok') add(a2.status, 'arc-a2', a2.status === 'critical' ? `${a2.over15min} consulta${a2.over15min > 1 ? 's' : ''} activa${a2.over15min > 1 ? 's' : ''} de más de 15 min` : `${a2.count} consultas activas largas`, `la más larga: ${durationLabel(a2.maxSeconds)}`);
    if (a3.status !== 'ok') { const s = a3.sessions.find(x => x.state === 'active'); add(a3.status, 'arc-a3', `Sesión manual activa de ${durationLabel(a3.maxActiveSeconds)}`, s ? `${s.user} desde ${s.ip || 'local'} (${s.tool})` : ''); }
    if (a4.status !== 'ok') add(a4.status, 'arc-a4', `${a4.count} transacciones abiertas sin actividad`, `la más antigua: ${durationLabel(a4.maxSeconds)}`);
    if (a6.status !== 'ok') add(a6.status, 'arc-a6', `${a6.blocked} sesiones bloqueadas`, `la más larga: ${durationLabel(a6.maxSeconds)}`);
    if (a7.status !== 'ok') add(a7.status, 'arc-a7', a7.connected < a7.expected ? 'Réplica de PostgreSQL desconectada' : 'Réplica de PostgreSQL con retraso', `${a7.connected} de ${a7.expected} réplicas · retraso máximo ${a7.maxLagSeconds} s`);
    for (const role of a8.byRole) if (role.status !== 'ok') add(role.status, `arc-a8-${role.user}`, `Rol ${role.user} con el ${role.pctOfUsable} % de las conexiones`, `${role.total} sesiones · ${role.rows.map(r => `${r.database || 'sin base'} ${r.total}`).join(', ')}`);
    const su = a8.superusers;
    if (su.status !== 'ok') add('warning', 'arc-a8-super', `${su.sessions === 1 ? '1 sesión' : su.sessions + ' sesiones'} de superusuario ${su.sessions === 1 ? 'abierta' : 'abiertas'} (${su.reserved} cupos reservados): si se llena el cupo, ni postgres podrá conectarse`, su.list.map(s => `${s.user} desde ${s.ip || 'local'} (${s.state})`).join(' · '));
  }
  if (!unavailable(arcadia.nodes)) for (const node of arcadia.nodes) for (const svc of node.services) {
    if (svc.status === 'ok' || svc.status === 'disabled') continue;
    const reason = svc.error ? `sin respuesta (${svc.error})` : `HTTP ${svc.httpStatus}, se esperaba ${svc.expect}`;
    add(svc.status, `arc-${svc.monitor}-${node.key}-${svc.id}`, svc.status === 'critical' ? `${svc.name} caído en ${node.key}` : `${svc.name} lento en ${node.key}`, `${svc.monitor} · :${svc.port} · ${svc.status === 'critical' ? reason : svc.ms + ' ms'}`);
  }
  for (const w of arcadia.warnings || []) add('warning', `arc-w-${w.source}`, `${w.source}: ${w.message}`, 'fuente sin datos');
  if (arcadia.httpEnabled === false) add('info', 'arc-http-off', 'Arcadia: sondeos HTTP desactivados', 'fase solo PostgreSQL (ARCADIA_HTTP_ENABLED=false): la matriz de nodos no se muestra');
  if (arcadia.mode === 'demo') add('info', 'arc-demo', `Arcadia: modo demostración${arcadia.scenario ? ' (' + arcadia.scenario + ')' : ''}`, 'los datos mostrados son de ejemplo');
  const seen = new Set();
  return items.filter(item => !seen.has(item.id) && seen.add(item.id)).sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
}
