// Catálogo de ecosistemas monitoreados (config/ecosystems.json). Agregar un ecosistema = agregar una entrada; "active" tiene conector, "planned" aparece como próximamente.
import { readFileSync } from 'node:fs';

export const STATUSES = ['active', 'planned'];
export function parseEcosystems(raw) {
  const list = JSON.parse(raw)?.ecosystems;
  if (!Array.isArray(list) || !list.length) throw new Error('config/ecosystems.json debe tener una lista "ecosystems".');
  const seen = new Set();
  return list.map(item => {
    if (!/^[a-z0-9-]{2,32}$/.test(item?.id ?? '') || seen.has(item.id)) throw new Error('Ecosistema con id no válido o repetido: ' + item?.id);
    seen.add(item.id);
    if (!item.name || !STATUSES.includes(item.status)) throw new Error('Ecosistema "' + item.id + '": requiere name y status (' + STATUSES.join('|') + ').');
    return { id: item.id, name: String(item.name), description: String(item.description || ''), status: item.status };
  });
}
// Agrega una advertencia visible a los ecosistemas cuyo conector no pudo iniciar: { arcadia: 'texto' }.
export const withWarnings = (list, warnings = {}) => list.map(item => (warnings[item.id] ? { ...item, warning: warnings[item.id] } : item));
export const loadEcosystems = file => parseEcosystems(readFileSync(file, 'utf8'));
