// Servicio de Arcadia: orquesta las fuentes (PostgreSQL y sondeos HTTP), arma la respuesta y toma una muestra por minuto aunque nadie mire.
import { arcadiaSettings } from './config.js';
import { collectNodes } from './http.js';
import { createPgMonitor } from './pg.js';
import { arcadiaResponse } from './response.js';
import { createArcadiaStore, nullArcadiaStore } from './history.js';
import { DEFAULT_RANGE, normalizeRange } from '../history-db.js';
import { historyConfig } from '../history.js';

export function createArcadiaService({ env = process.env, config, runtimeDir, now = () => Date.now(), store: injected, monitor: injectedMonitor, nodes: injectedNodes } = {}) {
  const settings = arcadiaSettings(env);
  const store = injected ?? (runtimeDir ? createArcadiaStore({ ...historyConfig(env, runtimeDir), retainHours: settings.historyHours }) : nullArcadiaStore);
  const monitor = injectedMonitor ?? createPgMonitor({ config, settings });
  const probeNodes = injectedNodes ?? (settings.httpEnabled ? () => collectNodes(config) : null);
  let pending = null, cached = null, lastUsable = null;

  async function collect() {
    // Con ARCADIA_HTTP_ENABLED=false solo se consulta PostgreSQL; la sección de nodos queda marcada como desactivada.
    const [pgResult, httpResult] = probeNodes ? await Promise.allSettled([monitor.collect(), probeNodes()]) : [(await Promise.allSettled([monitor.collect()]))[0], { status: 'disabled' }];
    if (pgResult.status === 'fulfilled') lastUsable = pgResult.value.a1.max - pgResult.value.a1.reserved;
    return arcadiaResponse({ pg: pgResult, http: httpResult }, { config, now: now(), tzOffsetMs: settings.tzOffsetMs, lastUsable });
  }
  return {
    // Las fuentes se consultan una vez cada 15 s (compartido entre peticiones); la muestra se guarda y el historial se lee por rango.
    async get(range = DEFAULT_RANGE) {
      let base = cached && now() - cached.at < 15000 ? cached.result : null;
      if (!base) {
        pending ||= collect().then(async value => {
          if (value.sample) await store.appendHistory(value.sample, now());
          cached = { at: now(), result: value }; return value;
        }).finally(() => { pending = null; });
        base = await pending;
      }
      const wanted = normalizeRange(range);
      const history = await store.readHistory(wanted, base.localNow);
      return { httpStatus: base.httpStatus, body: { ...base.body, range: wanted, history, historyEnabled: await store.enabled(), historyStore: store.kind() } };
    },
    async close() { await monitor.close?.(); await store.close?.(); },
    startSampler(intervalMs = 60000) {
      monitor.start?.();
      const tick = () => this.get().catch(() => {});
      tick();
      return setInterval(tick, intervalMs).unref();
    }
  };
}
