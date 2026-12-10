import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { TriangleAlert } from 'lucide-react';
import { readApiJson } from './api.js';
import { buildAlerts } from './alerts.js';
import { buildArcadiaAlerts } from './alerts-arcadia.js';
import { AppHeader } from './app-header.jsx';
import { DatabaseCards, Inventory, Jobs } from './server-views.jsx';
import { CorteView } from './corte-view.jsx';
import { ArcadiaView } from './arcadia-view.jsx';
import { LoginView } from './login-view.jsx';
import { AdminView } from './admin-view.jsx';
import { ALL, EcosystemBar, EcosystemOverview, PlannedEcosystem, ecosystemHealth } from './ecosystems-view.jsx';
import { useCorte } from './use-corte.js';
import { useEcosystem } from './use-ecosystem.js';
import './styles.css';
const BASE_TABS = [['monitoreo', 'Monitoreo'], ['resumen', 'Bases de datos'], ['tablas', 'Tablas'], ['jobs', 'Jobs']];
const ADMIN_TAB = ['accesos', 'Accesos'];
function Platform({ session, onLogout }) {
  const [data,setData]=useState(null),[error,setError]=useState(''),[loading,setLoading]=useState(true),[ecosystems,setEcosystems]=useState([]),[ecosystem,setEcosystem]=useState(new URLSearchParams(location.search).get('eco')||'controller'); // ?eco=arcadia&scenario=incidente-0712 abre directo un ecosistema (enlaces y capturas)
  const TABS = session?.role === 'admin' ? [...BASE_TABS, ADMIN_TAB] : BASE_TABS;
  const [tab,setTab]=useState(TABS.some(([key])=>'#'+key===location.hash)?location.hash.slice(1):'monitoreo');
  const [range,setRange]=useState('24h');
  const corte = useCorte(range);
  const [scenario,setScenario]=useState(new URLSearchParams(location.search).get('scenario')||'normal');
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
  useEffect(() => { fetch('/api/ecosystems').then(readApiJson).then(b => setEcosystems(b.ecosystems)).catch(() => setEcosystems([{ id: 'controller', name: 'Controller', description: '', status: 'active' }])); },[]);
  const arcadiaEco = ecosystems.find(e => e.id === 'arcadia');
  const arcadia = useEcosystem('arcadia', range, { scenario: scenario, enabled: arcadiaEco?.status === 'active' });
  // Alertas por ecosistema: la campana las junta todas (más graves primero); cada tarjeta del resumen usa solo las suyas.
  const alerts = useMemo(() => buildAlerts({ corte: corte.data, dashboard: data }), [corte.data, data]);
  const arcadiaAlerts = useMemo(() => buildArcadiaAlerts({ arcadia: arcadia.data, warning: arcadiaEco?.warning }), [arcadia.data, arcadiaEco?.warning]);
  const allAlerts = useMemo(() => [...alerts, ...arcadiaAlerts].sort((a, b) => ({ critical: 0, warning: 1, info: 2 }[a.level] - { critical: 0, warning: 1, info: 2 }[b.level])), [alerts, arcadiaAlerts]);
  const refresh = () => { load(); corte.load(); arcadia.load(); };
  const select = key => { setTab(key); history.replaceState(null, '', '#' + key); };
  const mode = (ecosystem === 'arcadia' ? arcadia.data?.mode : null) || corte.data?.mode || data?.mode || 'live';
  const header = <AppHeader mode={mode} loading={loading || corte.loading || arcadia.loading} onRefresh={refresh} alerts={allAlerts} session={session} onLogout={onLogout} ecosystemName={ecosystem === ALL ? 'Resumen general' : (ecosystems.find(e => e.id === ecosystem)?.name || 'Controller')} updatedAt={(ecosystem === 'arcadia' ? arcadia.data?.generatedAt : null) || corte.data?.generatedAt || data?.generatedAt}/>;
  const health = e => ecosystemHealth(e, { corte: corte.data, alerts, arcadia: arcadia.data, arcadiaAlerts });
  const ecoBar = ecosystems.length > 0 && <EcosystemBar ecosystems={ecosystems} selected={ecosystem} onSelect={setEcosystem} health={health}/>;
  const selectedEco = ecosystems.find(e => e.id === ecosystem);
  if (ecosystem === ALL) return <main>{header}{ecoBar}<EcosystemOverview ecosystems={ecosystems} health={health} onSelect={setEcosystem}/></main>;
  if (selectedEco && selectedEco.status !== 'active') return <main>{header}{ecoBar}<PlannedEcosystem ecosystem={selectedEco}/></main>;
  if (ecosystem === 'arcadia') return <main>{header}{ecoBar}<ArcadiaView {...arcadia} range={range} setRange={setRange} scenario={scenario} setScenario={setScenario}/></main>;
  const nav = <nav>{TABS.map(([key,label])=><button key={key} className={tab===key?'active':''} aria-pressed={tab===key} onClick={()=>select(key)}>{label}</button>)}</nav>;
  if (tab === 'accesos' && session?.role === 'admin') return <main>{header}{ecoBar}{nav}<AdminView/></main>;
  if (tab === 'monitoreo') return <main>{header}{ecoBar}{nav}<CorteView {...corte} range={range} setRange={setRange}/></main>;
  if(loading&&!data)return <div className="center">Cargando métricas…</div>;
  if(error&&!data)return <div className="center error"><TriangleAlert/>{error}<button onClick={load}>Reintentar</button></div>;
  return <main>
    {header}
    {ecoBar}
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
// Raíz: consulta la sesión; con autenticación activa y sin sesión muestra el inicio de sesión (la plataforma no consulta datos hasta entonces).
function App() {
  const [session, setSession] = useState(undefined);
  const refresh = () => fetch('/api/session').then(r => r.ok ? r.json() : { authRequired: false, user: null }).then(setSession).catch(() => setSession({ authRequired: false, user: null }));
  useEffect(() => { refresh(); window.addEventListener('tc-unauthorized', refresh); return () => window.removeEventListener('tc-unauthorized', refresh); }, []);
  const logout = () => fetch('/api/logout', { method: 'POST' }).finally(refresh);
  if (session === undefined) return <div className="center">Cargando…</div>;
  if (session.authRequired && !session.user) return <LoginView onSession={setSession}/>;
  return <Platform session={session} onLogout={logout}/>;
}
createRoot(document.getElementById('root')).render(<App/>);
