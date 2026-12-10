// Configuración del ecosistema Arcadia: config/arcadia.json (nodos, servicios, umbrales) + variables ARCADIA_* del .env (secretos).
import { readFileSync } from 'node:fs';
import { retentionHours } from '../history-db.js';

const IPV4 = /^(\d{1,3})(\.\d{1,3}){3}$/;
const MONITORS = ['B1', 'B2', 'B3', 'B4'];

export function parseArcadiaConfig(raw) {
  const cfg = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const fail = message => { throw new Error('config/arcadia.json: ' + message); };
  if (!cfg?.database?.host || !IPV4.test(cfg.database.host)) fail('database.host debe ser una IP.');
  if (!Array.isArray(cfg.nodes) || !cfg.nodes.length) fail('falta la lista "nodes".');
  if (!Array.isArray(cfg.appIps)) fail('falta "appIps".');
  const keys = new Set();
  for (const node of cfg.nodes) {
    // Los sondeos van directo a la IP del nodo: un nombre (p. ej. tiendas.tduno.com) pasaría por el balanceador y ocultaría un nodo caído.
    if (!node.key || keys.has(node.key)) fail('nodo sin clave o repetido: ' + node.key);
    keys.add(node.key);
    if (!IPV4.test(node.ip || '')) fail(`el nodo ${node.key} debe tener una IP, no un nombre (los sondeos no pasan por el balanceador).`);
    for (const svc of node.services || []) {
      if (!svc.id || !Number.isInteger(svc.port) || !String(svc.path || '').startsWith('/') || !Number.isInteger(svc.expect)) fail(`servicio no válido en ${node.key}: ${svc.id}`);
      if (!MONITORS.includes(svc.monitor)) fail(`monitor no válido en ${node.key}/${svc.id}: ${svc.monitor}`);
    }
  }
  if (!cfg.thresholds?.A1 || !cfg.thresholds?.B) fail('faltan umbrales.');
  return { monitorUser: 'monitor_ro', manualApps: 'dbeaver|pgadmin|psql|datagrip|navicat', ...cfg, database: { monitorUser: 'monitor_ro', expectedReplicas: 0, ...cfg.database } };
}
export const loadArcadiaConfig = file => parseArcadiaConfig(readFileSync(file, 'utf8'));

// Texto visible (API y campana) cuando la configuración no es válida. Nunca incluye secretos: el JSON no los lleva y solo se cita el campo.
export function configWarning(error) {
  const detail = error instanceof SyntaxError ? 'JSON mal formado' : error?.code === 'ENOENT' ? 'falta config/arcadia.json' : String(error?.message || 'error desconocido').replace(/^config\/arcadia\.json:\s*/, '');
  return 'Configuración de Arcadia inválida: ' + detail;
}

// Secretos y opciones de despliegue (nunca van en el JSON).
export function arcadiaSettings(env = process.env) {
  return {
    enabled: env.ARCADIA_ENABLED === 'true',
    httpEnabled: env.ARCADIA_HTTP_ENABLED !== 'false', // false = fase solo PostgreSQL (sin sondeos HTTP a los nodos)
    pg: { host: env.ARCADIA_PG_HOST || '', port: Number(env.ARCADIA_PG_PORT || 5432), user: env.ARCADIA_PG_USER || '', password: env.ARCADIA_PG_PASSWORD || '', database: env.ARCADIA_PG_DATABASE || 'postgres' },
    tzOffsetMs: Number(env.CORTE_TZ_OFFSET_HOURS ?? -6) * 3600000,
    historyHours: retentionHours(env.ARCADIA_HISTORY_HOURS ?? env.CORTE_HISTORY_HOURS)
  };
}
