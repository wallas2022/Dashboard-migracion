import dotenv from 'dotenv';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { demoData, demoCorte } from './demo-data.js';
import { configFor, queries, syncQueries, SYNC_DATABASE, withPool, classifySqlError, serializeSqlError } from './sql.js';
import { dashboardResponse } from './dashboard.js';
import { createCorteService } from './corte.js';
import { authConfig } from './auth.js';
import { createAuth } from './auth-http.js';
import { openUsers } from './users-store.js';
import { loadEcosystems, withWarnings } from './ecosystems.js';
import { loadArcadiaConfig, configWarning } from './arcadia/config.js';
import { createArcadiaService } from './arcadia/service.js';
import { createEcosystemRouter, arcadiaHandler } from './arcadia/routes.js';
import { demoArcadia } from './demo-arcadia.js';
const here = path.dirname(fileURLToPath(import.meta.url));
// DASHBOARD_ENV_FILE permite alternar entornos (p. ej. .env.qa / .env.prod) sin reescribir variables; por defecto, .env de la raíz.
dotenv.config({ path: path.resolve(here, '../..', process.env.DASHBOARD_ENV_FILE || '.env') });
const app = express();
app.disable('x-powered-by');
const mode = process.env.DASHBOARD_MODE || 'demo';
if (!['demo', 'live'].includes(mode)) throw new Error('DASHBOARD_MODE debe ser demo o live');
async function collect(prefix, set = queries, database = 'TerraController') {
  return withPool(configFor(prefix), async adapter => {
    const environment = (await adapter.query(set.environment))[0];
    if (!environment) {
      // DataSync puede no existir aún: no es un error, solo "no creada".
      if (set === syncQueries) return { environment: null, notCreated: true, queryWarnings: [] };
      throw new Error(`Base ${database} no encontrada o no visible`);
    }
    const result = { environment, queryWarnings: [] };
    for (const name of ['tables', 'jobs']) {
      try { result[name] = await adapter.query(set[name]); }
      catch (error) { result[name] = null; result.queryWarnings.push({ query: name, error }); }
    }
    return result;
  });
}
// Autenticación (etapa B): con AUTH_ENABLED=true toda la API exige sesión con contraseña + código TOTP; los usuarios viven en PostgreSQL.
const authSettings = authConfig(process.env);
const usersStore = authSettings.enabled ? await openUsers(process.env) : null;
const auth = createAuth({ config: authSettings, store: usersStore });
app.use('/api', auth.protect);
app.use('/api', auth.router);
const ecosystems = loadEcosystems(path.resolve(here, '../../config/ecosystems.json'));
// Arcadia (etapa C): si su configuración no es válida, Controller sigue funcionando y la advertencia se ve en /api/ecosystems y en la campana.
let arcadiaConfig = null, arcadiaWarning = '';
try { arcadiaConfig = loadArcadiaConfig(path.resolve(here, '../../config/arcadia.json')); } catch (error) { arcadiaWarning = configWarning(error); console.error(arcadiaWarning); }
app.get('/api/ecosystems', (_req, res) => res.json({ ecosystems: withWarnings(ecosystems, { arcadia: arcadiaWarning }) }));
app.get('/api/health', (_req, res) => res.json({ status: 'ok', mode, auth: authSettings.enabled }));
let pending;
app.get('/api/dashboard', async (_req, res) => {
  if (mode === 'demo') return res.json({ ...demoData, generatedAt: new Date().toISOString() });
  try {
    if (process.env.HUAWEI_ENABLED !== 'true') return res.status(503).json({ error: 'Huawei está desactivado (HUAWEI_ENABLED=false).' });
    pending ||= Promise.allSettled([collect('HUAWEI'), collect('HUAWEI', syncQueries, SYNC_DATABASE)]).then(([main, sync]) => dashboardResponse(main, sync, (source, error) => ({ source, category: classifySqlError(error), ...serializeSqlError(error) }))).finally(() => { pending = null; });
    const result = await pending;
    res.status(result.httpStatus).json(result.body);
  } catch { res.status(500).json({ error: 'No fue posible procesar las métricas SQL.' }); }
});
const corte = mode === 'live' && process.env.CORTE_ENABLED !== 'false' ? createCorteService({ runtimeDir: path.resolve(here, '../../.runtime') }) : null;
const corteHandler = async (req, res) => {
  if (mode === 'demo') return res.json(demoCorte(req.query.range));
  if (!corte) return res.status(503).json({ error: 'El monitoreo está desactivado (CORTE_ENABLED=false).' });
  try { const result = await corte.get(req.query.range); res.status(result.httpStatus).json(result.body); }
  catch { res.status(500).json({ error: 'No fue posible procesar el monitor.' }); }
};
app.get('/api/corte', corteHandler); // alias de /api/ecosystems/controller (se retirará en una tarea posterior con aprobación)
// Arcadia: PostgreSQL y sondeos HTTP por nodo, solo lectura.
const arcadia = arcadiaConfig && mode === 'live' && process.env.ARCADIA_ENABLED === 'true' ? createArcadiaService({ config: arcadiaConfig, runtimeDir: path.resolve(here, '../../.runtime') }) : null;
app.use('/api', createEcosystemRouter({ ecosystems, handlers: {
  controller: corteHandler,
  arcadia: arcadiaHandler({ mode, service: arcadia, unavailable: arcadiaWarning, demo: options => demoArcadia(arcadiaConfig, options) })
} }));
corte?.startSampler(); // una muestra por minuto aunque la pestaña esté cerrada (historial de escrituras)
arcadia?.startSampler(); // ídem para Arcadia
app.use('/api', (_req, res) => res.status(404).json({ error: 'Ruta API no encontrada' }));
const webDist = path.resolve(here, '../../web/dist');
app.use(express.static(webDist));
app.get('*', (_req, res) => res.sendFile(path.join(webDist, 'index.html')));
const server = app.listen(Number(process.env.PORT || 3100), process.env.HOST || '127.0.0.1', () => console.log('Terra dashboard: http://' + (process.env.HOST || 'localhost') + ':' + (process.env.PORT || 3100) + ' (' + mode + ')'));
server.on('error', error => { console.error(error.message); process.exitCode = 1; });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { server.close(); Promise.resolve(corte?.close()).catch(() => {}); Promise.resolve(arcadia?.close()).catch(() => {}); Promise.resolve(usersStore?.close()).catch(() => {}); });

