import React, { useEffect, useRef, useState } from 'react';
import { Bell, LogOut, RefreshCw, ShieldAlert, TriangleAlert, Info, CircleCheck, UserRound } from 'lucide-react';
import { alertCount, worstLevel } from './alerts.js';
import logoWhite from '../images/logo-servicios-compartidos.png';

const ICON = { critical: ShieldAlert, warning: TriangleAlert, info: Info };
const LABEL = { critical: 'Crítica', warning: 'Advertencia', info: 'Informativa' };

function AlertList({ title, items, empty }) {
  return <section aria-label={title}><h3>{title} <span>{items.length}</span></h3>
    {items.length ? <ul>{items.map(item => { const Icon = ICON[item.level]; return <li key={item.id} className={'a-' + item.level}><Icon size={16} aria-label={LABEL[item.level]} /><div><b>{item.title}</b>{item.detail && <small>{item.detail}</small>}</div></li>; })}</ul>
      : <p className="a-empty"><CircleCheck size={15} /> {empty}</p>}</section>;
}

export function Notifications({ alerts }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return;
    const close = e => { if (!box.current?.contains(e.target)) setOpen(false); };
    const key = e => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', key); };
  }, [open]);
  const count = alertCount(alerts), level = worstLevel(alerts);
  return <div className="notif" ref={box}>
    <button className={'bell ' + level} aria-haspopup="true" aria-expanded={open} aria-label={`Alertas y notificaciones: ${count} alertas activas`} onClick={() => setOpen(!open)}>
      <Bell size={18} />{count > 0 && <span className="bell-count">{count > 99 ? '99+' : count}</span>}
    </button>
    {open && <div className="notif-panel" role="dialog" aria-label="Alertas y notificaciones">
      <AlertList title="Alertas" items={alerts.filter(a => a.level !== 'info')} empty="Sin alertas activas" />
      <AlertList title="Notificaciones" items={alerts.filter(a => a.level === 'info')} empty="Sin notificaciones" />
    </div>}
  </div>;
}

// session: { authRequired, user } de /api/session. El cierre de sesión solo aparece cuando la plataforma exige autenticación.
export function AppHeader({ ecosystemName = 'CONTROLLER', mode, loading, onRefresh, alerts, session, onLogout, updatedAt }) {
  return <header className="app-header">
    <div className="ah-brand">
      <img className="brand-logo" src={logoWhite} alt="Servicios Compartidos" />
      <div>
        <span className="ah-eyebrow">SERVICIOS COMPARTIDOS · {ecosystemName.toUpperCase()}</span>
        <h1>Centro de Monitoreo de Infraestructura Tecnológica</h1>
      </div>
    </div>
    <div className="ah-actions">
      <span className={'mode ' + mode}>{mode === 'live' ? 'Datos en vivo' : 'Demostración'}</span>
      {updatedAt && <span className="ah-updated">Actualizado {new Date(updatedAt).toLocaleTimeString('es-GT', { timeZone: 'America/Guatemala' })}</span>}
      <button onClick={onRefresh} disabled={loading}><RefreshCw size={16} />{loading ? 'Actualizando…' : 'Actualizar'}</button>
      <Notifications alerts={alerts} />
      {session?.authRequired && session.user && <div className="ah-user"><UserRound size={16} /><span>{session.user}{session.role === 'admin' ? ' · Administrador' : ''}</span><button onClick={onLogout}><LogOut size={16} />Cerrar sesión</button></div>}
    </div>
  </header>;
}
