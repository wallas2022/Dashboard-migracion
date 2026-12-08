// Resumen de bases de Huawei: estado, inventario de tablas y jobs de TerraController y TerraControllerDataSync.
// 945/926/942: la base misma no está disponible. 916/4060: la base está bien pero la cuenta de monitoreo no tiene usuario o acceso en ella.
const UNREADABLE = [945, 926, 942];
const NO_ACCESS = [916, 4060];
const noAccess = value => value?.queryWarnings?.some(w => NO_ACCESS.includes(w.error?.number));
export function databaseStatus(result, env) {
  if (!result) return { status: 'disabled', databaseState: 'DESACTIVADA', readOnly: null };
  if (result.notCreated) return { status: 'notcreated', databaseState: 'NO CREADA', readOnly: null };
  if (noAccess(result)) return { status: 'noaccess', databaseState: 'SIN PERMISO', readOnly: env?.is_read_only ?? null };
  if (result.queryWarnings?.some(w => UNREADABLE.includes(w.error?.number))) return { status: 'offline', databaseState: 'INACCESIBLE', readOnly: env?.is_read_only ?? null };
  return { status: !env ? 'offline' : env.is_in_standby ? 'standby' : env.state_desc === 'ONLINE' ? 'online' : 'offline', databaseState: env?.is_in_standby ? 'STANDBY' : env?.state_desc || 'SIN DATOS', readOnly: env?.is_read_only ?? null };
}
const tablesOf = rows => (rows || []).map(t => ({ schema: t.schema, table: t.table, rows: Number(t.row_count), sizeGb: Number(t.size_gb) }));
const jobsOf = rows => (rows || []).map(j => ({ name: j.name, enabled: !!j.enabled }));

// Una base (TerraController o DataSync) a partir del resultado de su consulta. `result` es un PromiseSettledResult o undefined si la fuente está desactivada.
export function databaseSection(name, result, failureFor, source) {
  const warnings = [];
  const value = result?.status === 'fulfilled' ? result.value : null;
  if (result?.status === 'rejected') warnings.push(failureFor(source, result.reason));
  if (noAccess(value)) warnings.push({ source, category: 'PERMISOS', message: `La cuenta de monitoreo no tiene acceso de lectura a la base ${name}. Otorgue permisos (ver ops/sql-permisos-dashboard.sql).` });
  else for (const w of value?.queryWarnings || []) warnings.push(failureFor(`${source}_${w.query}`, w.error));
  const env = value?.environment;
  const section = { database: name, server: env?.server_name ?? null, ...databaseStatus(result && (value || { queryWarnings: [] }), env), tables: tablesOf(value?.tables), jobs: jobsOf(value?.jobs) };
  if (result?.status === 'rejected') Object.assign(section, { status: 'offline', databaseState: 'SIN DATOS' });
  return { section, warnings, available: !!value && !value.notCreated };
}
export function dashboardResponse(controllerResult, syncResult, failureFor) {
  const main = databaseSection('TerraController', controllerResult, failureFor, 'HUAWEI');
  const sync = databaseSection('TerraControllerDataSync', syncResult, failureFor, 'HUAWEI_DATASYNC');
  const warnings = [...main.warnings, ...sync.warnings];
  const available = main.available || sync.available;
  return { httpStatus: available ? 200 : 503, body: { generatedAt: new Date().toISOString(), mode: 'live', status: !available ? 'error' : warnings.length ? 'partial' : 'ok', warnings, databases: [main.section, sync.section] } };
}
