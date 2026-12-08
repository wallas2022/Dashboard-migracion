import React from 'react';
import { Boxes, CircleDashed } from 'lucide-react';
import { alertCount, worstLevel } from './alerts.js';

export const ALL = 'all';
const STATUS_TEXT = { ok: 'Operativo', partial: 'Con advertencias', error: 'Con fallas', unknown: 'Sin datos' };

// Estado resumido de un ecosistema activo a partir de lo que ya se consulta (hoy solo Controller).
export function ecosystemHealth(ecosystem, { corte, alerts }) {
  if (ecosystem.status !== 'active') return { key: 'planned', text: 'Próximamente' };
  const level = worstLevel(alerts), count = alertCount(alerts);
  if (!corte) return { key: 'unknown', text: STATUS_TEXT.unknown, count };
  const key = level === 'critical' ? 'error' : level === 'warning' || corte.status !== 'ok' ? 'partial' : 'ok';
  return { key, text: STATUS_TEXT[key], count };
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
