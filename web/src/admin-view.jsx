import React, { useEffect, useState } from 'react';
import { readApiJson } from './api.js';

const fmt = value => value ? new Date(value).toLocaleString('es-GT', { timeZone: 'America/Guatemala' }) : '—';
// Solo administradores: usuarios y últimos accesos. Las altas y cambios se hacen con la línea de comandos del servidor (docs/DESPLIEGUE.md).
export function AdminView() {
  const [data, setData] = useState(null), [error, setError] = useState('');
  useEffect(() => { fetch('/api/admin/users').then(readApiJson).then(setData).catch(e => setError(e.message)); }, []);
  if (error) return <p className="warning" role="alert">{error}</p>;
  if (!data) return <div className="center">Cargando accesos…</div>;
  return <section className="admin">
    <h2>Usuarios</h2>
    <table><thead><tr><th>Usuario</th><th>Rol</th><th>Estado</th><th>Último acceso</th></tr></thead>
      <tbody>{data.users.map(u => <tr key={u.username}><td>{u.username}</td><td>{u.role === 'admin' ? 'Administrador' : 'Lector'}</td><td>{u.active ? 'Activo' : 'Desactivado'}</td><td>{fmt(u.lastLogin)}</td></tr>)}</tbody></table>
    <h2>Últimos accesos</h2>
    <table><thead><tr><th>Fecha</th><th>Usuario</th><th>IP</th><th>Evento</th></tr></thead>
      <tbody>{data.audit.map((a, i) => <tr key={i}><td>{fmt(a.at)}</td><td>{a.username || '—'}</td><td>{a.ip || '—'}</td><td>{a.event}</td></tr>)}</tbody></table>
  </section>;
}
