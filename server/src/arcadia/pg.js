// Conector PostgreSQL de Arcadia (A1–A8). Solo lectura: SELECT/SHOW sobre vistas de sistema.
// Mantiene UNA conexión persistente (PostgreSQL 15 no tiene pg_use_reserved_connections): así conserva su cupo cuando el resto se satura.
// Si al reconectar recibe 53300 (too many clients) no es "Sin datos": es A5, conexiones agotadas.
import pg from 'pg';

export const SATURATED_CODE = '53300';
export const MONITOR_APP = 'terra-monitor';
const TEXT_LIMIT = 200;
// Filtro común F: excluye la sesión del propio monitor (pid y rol, no application_name: es falsificable). $N es el rol del monitor.
const F = n => `backend_type = 'client backend' AND pid <> pg_backend_pid() AND usename IS DISTINCT FROM $${n}`;
// Una sesión es manual (A3) si la herramienta coincide o la IP de origen no es de un nodo de aplicación: A2 mide solo la aplicación.
const MANUAL = (re, ips) => `(application_name ~* $${re} OR (client_addr IS NOT NULL AND NOT client_addr = ANY($${ips}::inet[])))`;
const secs = expr => `COALESCE(extract(epoch FROM ${expr}), 0)::int`;

export function arcadiaQueries(config) {
  const th = config.thresholds, monitor = config.database.monitorUser;
  return {
    version: { text: 'SHOW server_version', values: [] },
    // A1: total y estado de las sesiones cliente (todas, incluida la del monitor: así se mide max_connections) y cupos del servidor.
    a1: { text: `SELECT count(*)::int AS total, count(*) FILTER (WHERE state = 'active')::int AS active, count(*) FILTER (WHERE state = 'idle')::int AS idle,
        count(*) FILTER (WHERE state LIKE 'idle in transaction%')::int AS idle_tx, current_setting('max_connections')::int AS max,
        current_setting('superuser_reserved_connections')::int AS reserved
      FROM pg_stat_activity WHERE backend_type = 'client backend'`, values: [] },
    // A2: consultas activas largas (resumen con los umbrales y lista de las 20 más largas).
    a2Summary: { text: `SELECT count(*) FILTER (WHERE now() - query_start > make_interval(secs => $2))::int AS over_many,
        count(*) FILTER (WHERE now() - query_start > make_interval(secs => $3))::int AS over_warn,
        count(*) FILTER (WHERE now() - query_start > make_interval(secs => $4))::int AS over_crit,
        ${secs('max(now() - query_start)')} AS max_s
      FROM pg_stat_activity WHERE state = 'active' AND ${F(1)} AND NOT ${MANUAL(5, 6)}`, values: [monitor, th.A2.warnManySeconds, th.A2.warnSeconds, th.A2.critSeconds, config.manualApps, config.appIps] },
    a2List: { text: `SELECT pid, usename, application_name, host(client_addr) AS ip, ${secs('now() - query_start')} AS secs, left(query, ${TEXT_LIMIT}) AS query
      FROM pg_stat_activity WHERE state = 'active' AND now() - query_start > make_interval(secs => $2) AND ${F(1)} AND NOT ${MANUAL(3, 4)}
      ORDER BY query_start LIMIT 20`, values: [monitor, th.A2.warnManySeconds, config.manualApps, config.appIps] },
    // A3: sesiones manuales (herramienta o IP fuera de los nodos). Una activa mide desde query_start; una inactiva, desde state_change.
    a3: { text: `SELECT pid, usename, application_name, host(client_addr) AS ip, state, COALESCE((SELECT rolsuper FROM pg_roles WHERE rolname = usename), false) AS superuser,
        ${secs(`now() - CASE WHEN state = 'active' THEN query_start ELSE state_change END`)} AS secs, left(query, ${TEXT_LIMIT}) AS query
      FROM pg_stat_activity WHERE ${F(1)} AND ${MANUAL(2, 3)}
      ORDER BY secs DESC LIMIT 50`, values: [monitor, config.manualApps, config.appIps] },
    // A4: transacciones abiertas sin actividad.
    a4: { text: `SELECT count(*)::int AS n, ${secs('max(now() - state_change)')} AS max_s FROM pg_stat_activity
      WHERE state LIKE 'idle in transaction%' AND now() - state_change > make_interval(secs => $2) AND ${F(1)}`, values: [monitor, th.A4.idleSeconds] },
    // A6: sesiones bloqueadas.
    a6: { text: `SELECT pid, usename, application_name, host(client_addr) AS ip, pg_blocking_pids(pid)::text AS blockers,
        ${secs('now() - query_start')} AS secs, left(query, ${TEXT_LIMIT}) AS query
      FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0 AND ${F(1)} ORDER BY query_start LIMIT 20`, values: [monitor] },
    // A7: réplicas conectadas y su retraso.
    a7: { text: `SELECT application_name, host(client_addr) AS ip, state, sync_state, COALESCE(extract(epoch FROM replay_lag), 0)::float8 AS replay_lag_s,
        COALESCE(pg_wal_lsn_diff(sent_lsn, replay_lsn), 0)::bigint AS lag_bytes FROM pg_stat_replication`, values: [] },
    // A8: sesiones por rol, base, IP y estado (el CAS entra con cbos, elliott y opencard a arcadia_cas); rolsuper marca los superusuarios (consumen los cupos reservados).
    a8: { text: `SELECT a.usename, a.datname, host(a.client_addr) AS ip, a.state, COALESCE(r.rolsuper, false) AS superuser, count(*)::int AS n
      FROM pg_stat_activity a LEFT JOIN pg_roles r ON r.rolname = a.usename
      WHERE a.backend_type = 'client backend' AND a.pid <> pg_backend_pid() AND a.usename IS DISTINCT FROM $1 GROUP BY 1, 2, 3, 4, 5`, values: [monitor] }
  };
}

// El mensaje de un error de pg puede traer host, usuario o texto de consultas: solo se conserva una categoría legible.
export function describePgError(error) {
  const code = error?.code ?? null;
  if (code === SATURATED_CODE) return { code, category: 'saturated', message: 'Conexiones agotadas en PostgreSQL (too many clients).' };
  if (code === '28P01' || code === '28000') return { code, category: 'auth', message: 'PostgreSQL rechazó las credenciales del monitor.' };
  if (code === '57014') return { code, category: 'timeout', message: 'Una consulta del monitor excedió el límite de 5 s.' };
  if (code === 'ECONNREFUSED' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || code === 'ENOTFOUND') return { code, category: 'unreachable', message: 'No se alcanza PostgreSQL (red o puerto).' };
  if (code === 'ETIMEDOUT' || /timeout/i.test(error?.message || '')) return { code, category: 'timeout', message: 'PostgreSQL no respondió a tiempo.' };
  return { code, category: 'error', message: 'No fue posible consultar PostgreSQL.' };
}

// host(client_addr) ya entrega la IP sin máscara; si llegara como "1.2.3.4/32" (cast a texto de inet) se quita: una IP con máscara no coincidiría con appIps y todo sería "manual".
export const bareIp = value => (value == null ? null : String(value).replace(/\/(32|128)$/, ''));
const clip = text => (text == null ? null : String(text).slice(0, TEXT_LIMIT));
const num = value => Number(value ?? 0);
const row = (r, extra = {}) => ({ pid: r.pid, user: r.usename, app: r.application_name || '', ip: bareIp(r.ip), seconds: num(r.secs), query: clip(r.query), ...extra });

// Convierte las filas crudas de cada consulta a la forma que consumen las reglas.
export function normalize(raw) {
  const a1 = raw.a1[0], s = raw.a2Summary[0], a4 = raw.a4[0];
  return {
    version: raw.version?.[0]?.server_version ?? null,
    a1: { total: num(a1.total), active: num(a1.active), idle: num(a1.idle), idleTx: num(a1.idle_tx), max: num(a1.max), reserved: num(a1.reserved) },
    a2: { overMany: num(s.over_many), overWarn: num(s.over_warn), overCrit: num(s.over_crit), maxS: num(s.max_s), list: raw.a2List.map(r => row(r)) },
    a3: raw.a3.map(r => row(r, { state: r.state, superuser: r.superuser === true })),
    a4: { n: num(a4.n), maxS: num(a4.max_s) },
    a6: raw.a6.map(r => row(r, { blockers: r.blockers })),
    a7: raw.a7.map(r => ({ name: r.application_name, ip: bareIp(r.ip), state: r.state, sync: r.sync_state, replayLagS: num(r.replay_lag_s), lagBytes: num(r.lag_bytes) })),
    a8: raw.a8.map(r => ({ user: r.usename, database: r.datname ?? null, ip: bareIp(r.ip), state: r.state, superuser: r.superuser === true, n: num(r.n) }))
  };
}

// poolFactory se puede reemplazar en las pruebas. Devuelve { collect, start, close }.
export function createPgMonitor({ config, settings, poolFactory = options => new pg.Pool(options), now = () => Date.now(), log = message => console.error(message) }) {
  const queries = arcadiaQueries(config);
  let pool = null, failures = 0, retryAt = 0, lastError = null, timer = null;
  const open = () => {
    if (pool) return pool;
    pool = poolFactory({
      host: settings.pg.host, port: settings.pg.port, user: settings.pg.user, password: settings.pg.password, database: settings.pg.database,
      application_name: MONITOR_APP, statement_timeout: 5000, options: '-c default_transaction_read_only=on', // la sesión nace con tope de 5 s por consulta y de solo lectura (equivale a SET statement_timeout / default_transaction_read_only)
      max: 1, min: 1, idleTimeoutMillis: 0, keepAlive: true, keepAliveInitialDelayMillis: 10000, connectionTimeoutMillis: 5000, query_timeout: 8000
    });
    pool.on('error', () => { /* la conexión inactiva se perdió: la siguiente consulta (o el vigilante) la recompone */ });
    return pool;
  };
  const fail = error => {
    const info = describePgError(error);
    lastError = Object.assign(new Error(info.message), info);
    retryAt = now() + Math.min(60000, 1000 * 2 ** failures); failures += 1; // espera progresiva 1 s → 60 s
    log(`Arcadia PostgreSQL: ${info.category}${info.code ? ' (' + info.code + ')' : ''}; reintento en ${Math.round((retryAt - now()) / 1000)} s`);
    return lastError;
  };
  async function collect() {
    if (now() < retryAt && lastError) throw lastError;
    const raw = {};
    try {
      const db = open();
      for (const [name, query] of Object.entries(queries)) raw[name] = (await db.query(query.text, query.values)).rows;
    } catch (error) { throw fail(error); }
    failures = 0; retryAt = 0; lastError = null;
    return normalize(raw);
  }
  return {
    collect,
    // Vigilante: tras una caída reintenta la conexión sin esperar la siguiente muestra, para recuperar el cupo cuanto antes.
    start(intervalMs = 5000) {
      timer = setInterval(() => { if (lastError && now() >= retryAt) collect().catch(() => {}); }, intervalMs);
      timer.unref?.();
    },
    async close() { clearInterval(timer); const p = pool; pool = null; await p?.end().catch(() => {}); }
  };
}
