import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { TriangleAlert } from 'lucide-react';
import { readApiJson } from './api.js';
import { buildAlerts } from './alerts.js';
import { AppHeader } from './app-header.jsx';
import { DatabaseCards, Inventory, Jobs } from './server-views.jsx';
import { CorteView } from './corte-view.jsx';
import { useCorte } from './use-corte.js';
import './styles.css';
const TABS = [['monitoreo', 'Monitoreo'], ['resumen', 'Bases de datos'], ['tablas', 'Tablas'], ['jobs', 'Jobs']];
function App() {
  const [data,setData]=useState(null),[error,setError]=useState(''),[loading,setLoading]=useState(true),[session,setSession]=useState(null);
  const [tab,setTab]=useState(TABS.some(([key])=>'#'+key===location.hash)?location.hash.slice(1):'monitoreo');
  const [range,setRange]=useState('24h');
  const corte = useCorte(range);
  const request = useRef(null);
  const load = () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const timeout = setTimeout(() => controller.abort(), 25000);
    setLoading(true); setError('');
    fetch('/api/dashboard', { signal: controller.signal }).then(readApiJson).then(setData)
      .catch(e => { if (request.current === controller) setError(e.name === 'AbortError' ? 'La consulta excedió el tiempo de espera. Intente actualizar.' : e.message); })
      .finally(() => { clearTimeout(timeout); if (request.current === controller) setLoading(false); });
  };
  useEffect(() => { load(); const id=setInterval(load,60000); return () => { clearInterval(id); request.current?.abort(); request.current=null; }; },[]);
  useEffect(() => { fetch('/api/session').then(r => r.ok ? r.json() : null).then(setSession).catch(() => setSession(null)); },[]);
  const alerts = useMemo(() => buildAlerts({ corte: corte.data, dashboard: data }), [corte.data, data]);
  const refresh = () => { load(); corte.load(); };
  const logout = () => fetch('/api/logout', { method: 'POST' }).finally(() => location.reload());
  const select = key => { setTab(key); history.replaceState(null, '', '#' + key); };
  const mode = corte.data?.mode || data?.mode || 'live';
  const header = <AppHeader mode={mode} loading={loading || corte.loading} onRefresh={refresh} alerts={alerts} session={session} onLogout={logout} updatedAt={corte.data?.generatedAt || data?.generatedAt}/>;
  const nav = <nav>{TABS.map(([key,label])=><button key={key} className={tab===key?'active':''} aria-pressed={tab===key} onClick={()=>select(key)}>{label}</button>)}</nav>;
  if (tab === 'monitoreo') return <main>{header}{nav}<CorteView {...corte} range={range} setRange={setRange}/></main>;
  if(loading&&!data)return <div className="center">Cargando métricas…</div>;
  if(error&&!data)return <div className="center error"><TriangleAlert/>{error}<button onClick={load}>Reintentar</button></div>;
  return <main>
    {header}
    {nav}
    {error&&<p className="warning" role="alert">{error} · Se conservan los últimos datos disponibles.</p>}
    {data.warnings?.map((w,i)=><p className="warning" role="status" key={i}><strong>{w.source}</strong>: {w.message}</p>)}
    {data.status==='error'&&<p className="warning" role="alert">No hay fuentes SQL disponibles. Revise las conexiones e intente actualizar.</p>}
    {tab==='resumen'&&<DatabaseCards databases={data.databases}/>}
    {tab==='tablas'&&<Inventory databases={data.databases}/>}
    {tab==='jobs'&&<Jobs databases={data.databases}/>}
    <footer>Actualizado {new Date(data.generatedAt).toLocaleString('es-GT',{timeZone:'America/Guatemala'})} · refresco automático cada 60 segundos</footer>
  </main>;
}
createRoot(document.getElementById('root')).render(<App/>);
