import React, { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import logoWhite from '../images/logo-servicios-compartidos.png';

// Inicio de sesión con usuario, contraseña y código de 6 dígitos de la aplicación autenticadora (doble factor).
export function LoginView({ onSession }) {
  const [form, setForm] = useState({ username: '', password: '', code: '' }), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const set = key => e => setForm({ ...form, [key]: key === 'code' ? e.target.value.replace(/\D/g, '').slice(0, 6) : e.target.value });
  const submit = async e => {
    e.preventDefault(); setBusy(true); setError('');
    try {
      const res = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(form) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setError(body.error || 'No fue posible iniciar sesión (HTTP ' + res.status + ').'); setForm(f => ({ ...f, code: '' })); }
      else onSession(body);
    } catch { setError('No hay conexión con el servidor.'); }
    finally { setBusy(false); }
  };
  return <div className="login-page"><form className="login-card" onSubmit={submit}>
    <img className="brand-logo" src={logoWhite} alt="Servicios Compartidos" />
    <h1>Centro de Monitoreo de Infraestructura Tecnológica</h1>
    <p className="login-sub"><ShieldCheck size={15} /> Acceso con doble factor</p>
    <label>Usuario<input autoFocus autoComplete="username" value={form.username} onChange={set('username')} required /></label>
    <label>Contraseña<input type="password" autoComplete="current-password" value={form.password} onChange={set('password')} required /></label>
    <label>Código de verificación (6 dígitos)<input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" value={form.code} onChange={set('code')} required /></label>
    {error && <p className="login-error" role="alert">{error}</p>}
    <button type="submit" disabled={busy || form.code.length !== 6}>{busy ? 'Verificando…' : 'Iniciar sesión'}</button>
  </form></div>;
}
