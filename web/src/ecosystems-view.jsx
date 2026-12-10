import React from 'react';
import { Boxes, CircleDashed } from 'lucide-react';
import { alertCount, worstLevel } from './alerts.js';

export const ALL = 'all';
// Salud según las alertas (Crítico / Advertencia / Normal). "Error" y "Sin datos" quedan para fallas de recolección (status error o partial) o cuando aún no hay respuesta.
const LEVEL_TEXT = { critical: 'Crítico', warning: 'Advertencia', ok: 'Normal' };
const KEY_OF = { critical: 'error', warning: 'partial', ok: 'ok' };

// Estado resumido de un ecosistema activo a partir de lo que ya se consulta. Cada ecosistema usa sus propias alertas y su propia respuesta.
export function ecosystemHealth(ecosystem, { corte, alerts, arcadia, arcadiaAlerts = [] }) {
  if (ecosystem.status !== 'active') return { key: 'planned', text: 'Próximamente' };
  const own = ecosystem.id === 'arcadia' ? { data: arcadia, items: arcadiaAlerts } : { data: corte, items: alerts };
  const level = worstLevel(own.items), count = alertCount(own.items);
  if (!own.data) return level === 'ok' ? { key: 'unknown', text: 'Sin datos', count } : { key: KEY_OF[level], text: LEVEL_TEXT[level], count };
  if (own.data.status === 'error') return { key: 'error', text: 'Error', count };
  if (level !== 'ok') return { key: KEY_OF[level], text: LEVEL_TEXT[level], count };
  if (own.data.status !== 'ok') return { key: 'partial', text: 'Sin datos (parcial)', count };
  return { key: 'ok', text: LEVEL_TEXT.ok, count };
}

export function EcosystemBar({ ecosystems, selected, onSelect, health }) {
  return <nav className="eco-bar" aria-label="Ecosistemas">
    <button className={selected === ALL ? 'active' : ''} aria-pressed={selected === ALL} onClick={() => onSelect(ALL)}><Boxes size={15} /> Resumen general</button>
    {ecosystems.map(e => <button key={e.id} className={selected === e.id ? 'active' : ''} aria-pressed={selected === e.id} onClick={() => onSelect(e.id)}>
      <span className={'dot ' + health(e).key} aria-hidden="true" />{e.name}{e.status !== 'active' && <small>próximamente</small>}</button>)}
  </nav>;
}

export function EcosystemOverview({ ecosystems, health, onSelect }) {
  return <section className="eco-grid" aria-label="Resumen por ecosistema">
    {ecosystems.map(e => { const h = health(e); return <button key={e.id} className={'eco-card ' + h.key} onClick={() => onSelect(e.id)}>
      <span className="eco-name">{e.name}</span><span className="eco-desc">{e.description}</span>
      <span className="eco-status"><span className={'dot ' + h.key} aria-hidden="true" />{h.text}{h.count > 0 && ` · ${h.count} alerta${h.count > 1 ? 's' : ''}`}</span>
    </button>; })}
  </section>;
}

export function PlannedEcosystem({ ecosystem }) {
  return <section className="eco-planned"><CircleDashed size={28} /><h2>{ecosystem.name}</h2><p>{ecosystem.description}</p>
    <p>Este ecosistema aún no tiene conector. Se habilita agregando su configuración y cambiando su estado a <code>active</code> en <code>config/ecosystems.json</code>.</p></section>;
}
