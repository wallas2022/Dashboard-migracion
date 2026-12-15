import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Download, TriangleAlert, X } from 'lucide-react';
import { sankey, sankeyLinkHorizontal } from 'd3-sankey';
import { linkHorizontal } from 'd3-shape';
import { exportEvidence } from './corte-export.js';
import logoWhite from '../images/logo-servicios-compartidos.png';

export const COLORS = { huawei: '#2BB39A', web01: '#2BB39A', web02: '#8B8CF8', lb: '#6C63D9', warn: '#F2B84B', bad: '#F2696B' };
export const nf = new Intl.NumberFormat('es-GT');
export const fmt = value => value == null ? 'Sin datos' : nf.format(value);
export const na = value => value == null || value.unavailable === true;
const hm = text => text ? text.slice(11, 16) : '—';
export const hms = text => text ? text.slice(11, 19) : '—';
export const localMs = text => Date.parse(text.replace(' ', 'T') + 'Z');
const DOW = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'], MON = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
export const dayLabel = text => { const d = new Date(localMs(text)); return `${DOW[d.getUTCDay()]} ${String(d.getUTCDate()).padStart(2, '0')}-${MON[d.getUTCMonth()]}`; };
const compact = n => n >= 1e6 ? (n / 1e6).toFixed(1) + ' M' : n >= 1e3 ? Math.round(n / 1e3) + ' K' : String(n);
const duration = ms => ms < 1000 ? `${ms} ms` : ms < 60000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60000)} min ${Math.round(ms % 60000 / 1000)} s`;
const idle = s => s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;

export const Empty = ({ value }) => <p className="muted">{value?.reason || 'Sin datos'}</p>;
export const Panel = ({ title, aside, children, className = '' }) => <section className={'card panel ' + className}><div className="panel-head"><h3>{title}</h3>{aside}</div>{children}</section>;
export const Pill = ({ state, children }) => <span className={'pill ' + state}>{children}</span>;
export const Scroll = ({ children }) => <div className="scroll">{children}</div>;

function Kpis({ kpis }) {
  const { writes, sessions, requests, errors, ha } = kpis;
  return <section className="kpis">
    <article className="card kpi"><p>Escrituras Huawei</p>{na(writes) ? <Empty value={writes} /> : <><strong>{writes.huawei == null ? 'Sin datos' : fmt(writes.huawei)}<small> tx/s</small></strong><span>{writes.huaweiByDb ? Object.entries(writes.huaweiByDb).map(([db, n]) => `${db.replace('TerraController', 'TC')} ${fmt(n)}`).join(' · ') : ' '}{writes.all != null ? ` · totales ${fmt(writes.all)} tx/s` : ''}</span></>}</article>
    <article className="card kpi"><p>Sesiones de aplicación</p>{na(sessions) ? <Empty value={sessions} /> : <><strong>{fmt(sessions.total)}</strong><span>{sessions.groups.map(g => `${g.label} ${g.n}`).join(' · ')}</span></>}</article>
    <article className="card kpi"><p>Peticiones al balanceador</p>{na(requests) ? <Empty value={requests} /> : <><strong>{fmt(requests.perMin)}<small> /min</small></strong><span>{requests.p95Ms == null ? 'p95 sin datos' : `p95 ${requests.p95Ms} ms`}</span></>}</article>
    <article className="card kpi"><p>Errores 5xx</p>{na(errors) ? <Empty value={errors} /> : <><strong className={errors.count ? 'warn' : 'ok'}>{errors.pct.toLocaleString('es-GT', { minimumFractionDigits: 2 })}%</strong><span className={errors.topApp ? 'warn' : ''}>{errors.topApp ? `${errors.count} en ${errors.topApp.name} :${errors.topApp.port}` : 'Sin errores en el último minuto'}</span></>}</article>
    <article className="card kpi"><p>Alta disponibilidad</p>{na(ha) ? <Empty value={ha} /> : <><strong className={ha.health === 'HEALTHY' ? 'ok' : 'bad'}>{ha.health || 'Sin datos'}</strong><span>{ha.state ? ha.state.toLowerCase() : 'sin estado'} · cola {fmt(ha.logSendQueueKb)} KB · redo {fmt(ha.redoQueueKb)} KB</span></>}</article>
  </section>;
}

export const RANGES = [['1h', '1 h'], ['6h', '6 h'], ['24h', '24 h'], ['7d', '7 días'], ['30d', '30 días']];
const durationShort = s => { const v = Math.round(s); return v >= 3600 ? (v / 3600).toFixed(v % 3600 ? 1 : 0) + ' h' : v >= 60 ? Math.round(v / 60) + ' min' : v + ' s'; };
const kb = v => v >= 1024 ? (v / 1024).toFixed(1) + ' MB' : v + ' KB';

// Gráfica de líneas genérica sobre el historial agrupado. series: [{ key, color, label, dash? }]; marks: [{ t, color }] para zonas con problemas.
export function LineChart({ history, series, label, minTop = 50, unit = '' }) {
  const W = 760, H = 250, M = { l: 46, r: 14, t: 16, b: 34 };
  const HOUR = 3600000;
  const start = localMs(history[0].t), end = Math.max(localMs(history.at(-1).t), start + 60000);
  const top = Math.max(minTop, ...history.flatMap(p => series.map(sr => p[sr.key] || 0)));
  const nice = Math.pow(10, Math.floor(Math.log10(top))), ymax = Math.ceil(top / nice * 2) / 2 * nice;
  const x = ms => M.l + (ms - start) / (end - start) * (W - M.l - M.r), y = v => M.t + (1 - v / ymax) * (H - M.t - M.b);
  const path = key => { let d = '', open = false; for (const p of history) { if (p[key] == null) { open = false; continue; } d += `${open ? 'L' : 'M'}${x(localMs(p.t)).toFixed(1)},${y(p[key]).toFixed(1)}`; open = true; } return d; };
  const span = end - start, steps = [10, 30, 60, 120, 180, 360, 720, 1440, 2880].map(m => m * 60000), step = steps.find(st => span / st <= 8) || steps.at(-1);
  const ticks = []; for (let t = Math.ceil(start / step) * step; t <= end; t += step) ticks.push(t);
  const multiDay = span > 24 * HOUR;
  const bad = history.filter(p => (p.haHealth && p.haHealth !== 'HEALTHY') || p.saturated);
  const colW = Math.max(3, (W - M.l - M.r) / history.length);
  return <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label={label}>
    {[0, 0.5, 1].map(f => <g key={f}><line x1={M.l} x2={W - M.r} y1={y(ymax * f)} y2={y(ymax * f)} className="grid" /><text x={M.l - 6} y={y(ymax * f) + 4} textAnchor="end" className="tick">{unit === 'kb' ? kb(Math.round(ymax * f)) : unit === 's' ? durationShort(ymax * f) : Math.round(ymax * f)}</text></g>)}
    {ticks.map(t => { const dt = new Date(t); return <text key={t} x={x(t)} y={H - 10} textAnchor="middle" className="tick mono">{multiDay ? `${String(dt.getUTCDate()).padStart(2, '0')}-${MON[dt.getUTCMonth()]} ` : ''}{String(dt.getUTCHours()).padStart(2, '0')}:{String(dt.getUTCMinutes()).padStart(2, '0')}</text>; })}
    {bad.map(p => <rect key={p.t} x={x(localMs(p.t)) - colW / 2} y={M.t} width={colW} height={H - M.t - M.b} fill={COLORS.bad} opacity=".18"><title>{p.t.slice(0, 16)} · {p.haHealth || 'conexiones agotadas'}</title></rect>)}
    {series.map(sr => <path key={sr.key} d={path(sr.key)} fill="none" stroke={sr.color} strokeWidth="2" strokeDasharray={sr.dash} />)}
  </svg>;
}

export function RangePicker({ range, onChange }) {
  return <div className="ranges" role="group" aria-label="Rango del historial" data-no-export>{RANGES.map(([key, name]) => <button key={key} aria-pressed={range === key} className={range === key ? 'on' : ''} onClick={() => onChange(key)}>{name}</button>)}</div>;
}

function HaHistory({ history }) {
  const last = history.at(-1), bad = history.filter(p => p.haHealth && p.haHealth !== 'HEALTHY').length;
  const peak = Math.max(0, ...history.map(p => p.haRedoKb || 0)), peakSend = Math.max(0, ...history.map(p => p.haSendKb || 0));
  return <>
    <Scroll><LineChart history={history} series={[{ key: 'haRedoKb', color: COLORS.web02 }, { key: 'haSendKb', color: COLORS.warn, dash: '5 4' }]} label="Cola de redo y de envío de log" minTop={100} unit="kb" /></Scroll>
    <p className="note">{bad ? <span className="bad">{bad} intervalos con estado no saludable (zonas rojas).</span> : <span className="ok">Sin intervalos no saludables en el rango.</span>} · Pico de redo {kb(peak)} · pico de envío {kb(peakSend)} · último estado {last.haHealth || 'sin datos'}</p>
  </>;
}

function NodeCard({ node }) {
  const color = { lb: COLORS.lb, web01: COLORS.web01, web02: COLORS.web02 }[node.key] || COLORS.huawei;
  const state = { ok: 'ok', warn: 'warn', down: 'bad', na: 'na' }[node.status];
  const rate = node.kind === 'NGINX' || node.kind === 'IIS' ? `${node.reqPerMin == null ? 'Sin datos' : fmt(node.reqPerMin) + ' req/min'}` : node.txPerSec != null ? `${fmt(node.txPerSec)} tx/s` : '';
  return <article className={'node ' + (node.key === 'lb' ? 'wide' : '')}>
    <div className="node-top"><b>{node.name}</b>{node.key === 'lb' ? (node.backends ? <span className={node.backends.healthy === node.backends.total ? 'ok' : 'bad'}>{node.backends.healthy} de {node.backends.total} backends sanos</span> : <span className="muted">sin datos</span>) : node.role ? <span className="role">{node.role === 'PRIMARY' ? 'PRIMARIA' : node.role === 'SECONDARY' ? 'SECUNDARIA' : node.role}</span> : <i className={'dot ' + state} />}</div>
    <p className="mono sub">{node.ip || 'IP sin configurar'}{node.kind ? ` · ${node.kind}` : ''}{node.port ? ` · ${node.port}` : ''}{node.key === 'lb' ? ' · 443 → 9090–9999, 3000' : ''}</p>
    {node.key === 'sql002' && <p className="mono sub">{node.sync || 'sin estado'} · redo {fmt(node.redoKb)} KB</p>}
    <p className="mono nodeline">CPU {node.cpuPct == null ? 'Sin datos' : node.cpuPct + '%'}{rate ? ` · ${rate}` : ''}{node.connections != null ? ` · ${fmt(node.connections)} conexiones activas` : ''}</p>
    <div className="bar"><span style={{ width: (node.cpuPct || 0) + '%', background: color }} /></div>
    {node.origin && <div className={'clients origin' + (node.origin.directIps ? ' direct' : '')} title="IP que se conectaron directo a este nodo (log de IIS del nodo). Lo permitido: balanceador y monitor.">
      <span className={node.origin.directIps ? 'bad' : 'dim'}>{node.origin.directIps ? `⚠ ${node.origin.directIps} IP con acceso directo al nodo` : 'Origen en el nodo · solo balanceador y monitor'}{node.origin.windowMin ? ` · últimos ${node.origin.windowMin} min` : ''}</span>
      <ul>{node.origin.ips.slice(0, 8).map(c => <li key={c.ip} className={c.allowed ? '' : 'bad'}><span className="mono">{c.ip}{c.allowed ? (c.ip === node.origin.allowed[0] ? ' · balanceador' : '') : ' · directo'}</span><b className="mono">{fmt(c.req)}</b></li>)}</ul>
    </div>}
    {node.clients && <div className="clients" title="IP que piden el servicio en el último minuto completo (campo $remote_addr del log de NGINX)">
      <span className="dim">Origen visto por el balanceador · req/min{node.clients.total > node.clients.top.length ? ` · ${node.clients.total} IP distintas` : ''}</span>
      {node.clients.top.length ? <ul>{node.clients.top.map(c => <li key={c.ip}><span className="mono">{c.ip}</span><b className="mono">{fmt(c.req)}</b></li>)}{node.clients.otherReq > 0 && <li className="dim"><span>otras</span><b className="mono">{fmt(node.clients.otherReq)}</b></li>}</ul> : <span className="dim">sin peticiones</span>}
    </div>}
  </article>;
}

// Líneas de IP de origen (más activas primero) bajo la etiqueta de un nodo del diagrama; vacío si el log del balanceador no trae $remote_addr.
const ipLines = (x, clients, limit) => clients?.top?.length ? <>
  <tspan x={x} dy="15" className="ip-head">Origen visto por el balanceador · req/min</tspan>
  {clients.top.slice(0, limit).map(c => <tspan key={c.ip} x={x} dy="12.5" className="mono ip">{c.ip} · {fmt(c.req)}</tspan>)}
  {clients.total > Math.min(limit, clients.top.length) && <tspan x={x} dy="12.5" className="mono ip dim">+{clients.total - Math.min(limit, clients.top.length)} IP más</tspan>}
</> : null;

function Flow({ flow, nodes = [] }) {
  const layout = useMemo(() => {
    if (na(flow) || !flow.links.some(l => l.req > 0)) return null;
    const W = 1000, H = 440, nodeIds = ['lb', ...flow.apps.filter(a => a.req > 0).map(a => 'app:' + a.port), ...flow.nodes.map(n => 'node:' + n.name)];
    const nodes = nodeIds.map(id => ({ id })), links = [];
    for (const app of flow.apps.filter(a => a.req > 0)) links.push({ source: 'lb', target: 'app:' + app.port, value: app.req });
    for (const link of flow.links.filter(l => l.req > 0)) links.push({ source: 'app:' + link.port, target: 'node:' + link.node, value: link.req });
    const graph = sankey().nodeId(d => d.id).nodeWidth(14).nodePadding(10).nodeSort(null).extent([[0, 8], [W - 160, H - 34]])({ nodes, links });
    const byId = Object.fromEntries(graph.nodes.map(n => [n.id, n]));
    return { W, H, graph, byId };
  }, [flow]);
  if (!layout) return <Empty value={na(flow) ? flow : { reason: 'Sin peticiones en el último minuto' }} />;
  const { W, H, graph, byId } = layout, path = sankeyLinkHorizontal(), dashed = linkHorizontal().x(d => d[0]).y(d => d[1]);
  const appOf = id => flow.apps.find(a => 'app:' + a.port === id), nodeColor = name => name === 'WEB02' ? COLORS.web02 : COLORS.web01;
  const dead = flow.links.filter(l => l.noResponse);
  return <Scroll><svg viewBox={`0 0 ${W} ${H}`} className="sankey" role="img" aria-label="Flujo de peticiones del balanceador a los nodos web">
    {graph.links.map((link, i) => <path key={i} d={path(link)} fill="none" strokeWidth={Math.max(1, link.width)} stroke={link.source.id === 'lb' ? COLORS.lb : nodeColor(link.target.id.slice(5))} strokeOpacity={link.source.id === 'lb' ? 0.32 : 0.5}><title>{link.source.id === 'lb' ? `${appOf(link.target.id)?.name}: ${fmt(link.value)} req/min` : `${appOf(link.source.id)?.name} → ${link.target.id.slice(5)}: ${fmt(link.value)} req/min`}</title></path>)}
    {dead.map((link, i) => { const a = byId['app:' + link.port], n = byId['node:' + link.node]; if (!a || !n) return null; const d = dashed({ source: [a.x1, (a.y0 + a.y1) / 2], target: [n.x0, n.y1 - 3] }); return <g key={i}><path d={d} fill="none" stroke={COLORS.bad} strokeWidth="1.6" strokeDasharray="6 4" /></g>; })}
    {graph.nodes.map(n => { const isLb = n.id === 'lb', isApp = n.id.startsWith('app:'), name = n.id.slice(n.id.indexOf(':') + 1); const color = isLb ? COLORS.lb : isApp ? COLORS.web01 : nodeColor(name); const app = isApp ? appOf(n.id) : null, node = !isLb && !isApp ? flow.nodes.find(x => x.name === name) : null;
      return <g key={n.id}><rect x={n.x0} y={n.y0} width={n.x1 - n.x0} height={Math.max(2, n.y1 - n.y0)} fill={color} rx="2" />
        {isLb && <text x={n.x1 + 10} y={(n.y0 + n.y1) / 2 - 4} className="slabel"><tspan fontWeight="700">Balanceador</tspan><tspan x={n.x1 + 10} dy="17" className="mono dim">{flow.total ? fmt(flow.total) + ' req/min' : ''}</tspan>{ipLines(n.x1 + 10, nodes.find(x => x.key === 'lb')?.clients, 6)}</text>}
        {isApp && <text x={n.x0 - 8} y={(n.y0 + n.y1) / 2 + 4} textAnchor="end" className="slabel">{app.name.replace(/^Controller-/, '')} :{app.port} · {fmt(app.req)}</text>}
        {node && <text x={n.x1 + 8} y={(n.y0 + n.y1) / 2 + 4} className="slabel"><tspan fontWeight="700">{name}</tspan><tspan x={n.x1 + 8} dy="16" className="mono dim">{fmt(node.req)} · {flow.total ? Math.round(node.req / flow.total * 100) : 0}%</tspan>{ipLines(n.x1 + 8, nodes.find(x => x.name === name)?.clients, 5)}</text>}</g>; })}
    {dead.map((link, i) => <text key={i} x={W - 160} y={H - 8 - i * 16} textAnchor="end" className="slabel bad">{link.app.replace(/^Controller-/, '')} → {link.node} sin respuesta</text>)}
  </svg></Scroll>;
}

function Heatmap({ heatmap }) {
  if (na(heatmap)) return <Empty value={heatmap} />;
  const n = heatmap.minutes.length;
  return <Scroll><div className="heat" style={{ gridTemplateColumns: `170px repeat(${n}, minmax(18px, 1fr))` }}>
    {heatmap.rows.map(row => <React.Fragment key={row.port}><span className="heat-label">{row.name.replace(/^Controller-/, '')} <em className="mono">:{row.port}</em></span>{row.cells.map((cell, i) => {
      const bad = cell.err5xx > 0 || cell.noNodes.length > 0, level = heatmap.max ? cell.req / heatmap.max : 0;
      const background = bad ? `rgba(242,105,107,${0.45 + 0.5 * Math.min(1, level + 0.3)})` : `rgba(43,179,154,${0.1 + 0.9 * level})`;
      const tip = `${row.name} :${row.port} · ${heatmap.minutes[i]} · ${fmt(cell.req)} req/min${cell.err5xx ? ` · ${cell.err5xx} errores 5xx` : ''}${cell.noNodes.length ? ` · sin tráfico a ${cell.noNodes.join(', ')}` : ''}`;
      return <i key={i} className="cell" style={{ background }} title={tip} aria-label={tip} />; })}</React.Fragment>)}
    <span />{heatmap.minutes.map((m, i) => <em key={i} className="mono hx">{i % 7 === 0 || i === n - 1 ? m : ''}</em>)}
  </div><p className="muted note">Más intenso = más peticiones · rojo = errores 5xx o un nodo sin respuesta</p></Scroll>;
}

function Ports({ ports }) {
  return <ul className="ports">{ports.map((p, i) => <li key={i}><b className="mono">{p.port}</b><span title={p.sites ? p.sites.map(s => `${s.name} :${s.port} → ` + Object.entries(s.nodes).map(([k, v]) => `${k} ${v ? (v.ok ? 'ok ' + v.ms + ' ms' : 'sin respuesta') : '—'}`).join(', ')).join('\n') : undefined}>{p.label}</span><Pill state={p.state}>{p.badge}</Pill></li>)}</ul>;
}

const SEGMENTS = [['running', COLORS.huawei], ['suspended', COLORS.warn], ['sleeping', '#3B4A58'], ['zombie', COLORS.bad]];
function Pools({ pools }) {
  if (na(pools)) return <Empty value={pools} />;
  return <div className="pools">{pools.map(pool => <div key={pool.app} className="pool"><span>{pool.app}</span><div className="track" title={`${pool.running} running · ${pool.suspended} suspended · ${pool.sleeping} sleeping · ${pool.zombie} zombie`}>{SEGMENTS.map(([key, color]) => pool[key] ? <i key={key} style={{ width: pool[key] / pool.max * 100 + '%', background: color }} /> : null)}</div><b className={'mono' + (pool.alert ? ' bad' : '')}>{fmt(pool.total)} / {fmt(pool.max)}{pool.alert ? ' ⚠' : ''}</b></div>)}</div>;
}

function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
  const area = document.createElement('textarea'); area.value = text; area.style.position = 'fixed'; area.style.opacity = '0';
  document.body.appendChild(area); area.select();
  try { document.execCommand('copy'); return Promise.resolve(); } catch (err) { return Promise.reject(err); } finally { area.remove(); }
}

function SqlDialog({ view, onClose }) {
  const { proc, at } = view;
  const tabs = [['stmt', 'Sentencia en ejecución', proc.sqlStatement || proc.sql], ['batch', 'Lote / procedimiento completo', proc.sqlBatch]].filter(t => t[2]);
  const [tab, setTab] = useState(tabs[0]?.[0]), [wrap, setWrap] = useState(true), [copied, setCopied] = useState('');
  const text = (tabs.find(t => t[0] === tab) || tabs[0])?.[2] || '';
  useEffect(() => { const onKey = e => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, [onClose]);
  const copy = () => copyText(text).then(() => setCopied('Copiado'), () => setCopied('No se pudo copiar')).finally(() => setTimeout(() => setCopied(''), 1800));
  return <div className="sql-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="sql-dialog" role="dialog" aria-modal="true" aria-label={`SQL del SPID ${proc.spid}`}>
      <div className="sql-head">
        <div><h3>SPID {proc.spid} · {proc.app || 'sin aplicación'}</h3>
          <p className="mono">{proc.origin || '—'} · {proc.status} · {duration(proc.durationMs)} · CPU {(proc.cpuMs / 1000).toFixed(1)} s · {compact(proc.reads)} lecturas{proc.blockedBy ? ` · bloqueado por ${proc.blockedBy}` : ''} · instantánea {at}</p></div>
        <button type="button" className="sql-icon" onClick={onClose} aria-label="Cerrar"><X size={18} /></button>
      </div>
      <div className="sql-bar">
        <div className="sql-tabs">{tabs.map(([k, label]) => <button type="button" key={k} className={k === tab ? 'on' : ''} onClick={() => setTab(k)}>{label}</button>)}</div>
        <span className="muted mono">{text.length.toLocaleString('es-GT')} caracteres</span>
        <label className="sql-wrap"><input type="checkbox" checked={wrap} onChange={e => setWrap(e.target.checked)} /> Ajustar líneas</label>
        <button type="button" className="sql-copy" onClick={copy}><Copy size={14} /> {copied || 'Copiar'}</button>
      </div>
      <pre className={'sql-code mono' + (wrap ? ' wrap' : '')}>{text}</pre>
      {text.length >= 20000 && <p className="muted note">Texto recortado a 20 000 caracteres.</p>}
    </div>
  </div>;
}

function Activity({ activity, connections }) {
  const [sqlView, setSqlView] = useState(null);
  if (na(activity)) return <Panel title="Actividad de SQL Server"><Empty value={activity} /></Panel>;
  const { states, pools, cpuQueue, waits, processes, blockChains, zombies, counters, thresholds } = activity;
  const tiles = states && !na(states) ? [['Running', states.running, 'ejecutando ahora', 'ok'], ['Runnable', states.runnable, 'en cola de CPU', 'ok'], ['Suspended', states.suspended, 'esperando un recurso', 'warn'], ['Sleeping', states.sleeping, 'conexión inactiva en pool', 'na'], ['Zombie', states.zombie, 'sleeping con tx abierta', 'bad'], ['Bloqueadas', states.blocked, 'sesiones bloqueadas', 'bad']] : [];
  const maxWait = Math.max(1, ...(waits?.perMinute || []).map(w => w.seconds));
  return <>
    <div className="section-title"><h3>Actividad de SQL Server · {activity.server}</h3><span className="mono muted">sys.dm_exec_sessions · dm_exec_requests · dm_os_schedulers · dm_os_wait_stats</span></div>
    {tiles.length ? <section className="tiles">{tiles.map(([label, value, sub, tone]) => <article key={label} className={'card tile ' + tone}><p>{label}</p><strong>{value}</strong><span>{sub}</span></article>)}</section> : <Empty value={states} />}
    <div className="split">
      <Panel title="Pool de conexiones por aplicación" aside={<span className="legend">{SEGMENTS.map(([k, c]) => <em key={k}><i style={{ background: c }} />{k}</em>)}</span>}><Pools pools={pools} /><p className="muted note">Ancho total = Max Pool Size configurado (CORTE_POOL_MAX) · rojo por encima del 80 %.</p></Panel>
      <div className="stack">
        <Panel title="Cola de CPU por scheduler">{na(cpuQueue) ? <Empty value={cpuQueue} /> : <><p className="muted note">Tareas runnable esperando CPU · alerta con 2 o más sostenido 3 min{cpuQueue.sustained ? ' — ACTIVA' : ''}</p><div className="bars">{cpuQueue.schedulers.map(s => <div key={s.id}><b className="mono">{s.runnable}</b><i style={{ height: 8 + s.runnable * 18, background: cpuQueue.sustained ? COLORS.bad : s.runnable >= 2 ? COLORS.warn : COLORS.huawei }} /><em className="mono">{s.id}</em></div>)}</div></>}</Panel>
        <Panel title="Esperas principales · último minuto">{na(waits) ? <Empty value={waits} /> : <>{waits.perMinute ? waits.perMinute.map((w, i) => <div key={w.wait} className="wait"><span className="mono">{w.wait}</span><div className="track"><i style={{ width: w.seconds / maxWait * 100 + '%', background: i === 0 ? COLORS.bad : i < 3 ? COLORS.warn : COLORS.web02 }} /></div><b className="mono">{w.seconds} s</b></div>) : <p className="muted">Calculando (se necesita una segunda lectura)…</p>}{waits.current.length > 0 && <p className="muted note">Ahora: {waits.current.map(w => `${w.wait} ×${w.sessions}`).join(' · ')}</p>}</>}</Panel>
      </div>
    </div>
    <Panel title="Procesos en ejecución · ordenados por duración" aside={<span className="muted">Ámbar ≥ {thresholds.amberS} s · rojo ≥ {thresholds.redS} s · bloqueos resaltados</span>}>
      {na(processes) ? <Empty value={processes} /> : <Scroll><table><thead><tr>{['SPID', 'Aplicación', 'Origen', 'Estado', 'Espera', 'Duración', 'CPU', 'Lecturas', 'Bloqueado por', 'Consulta'].map(h => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{processes.map(p => <tr key={p.spid} className={p.blockedBy ? 'blocked' : ''}><td className="mono">{p.spid}</td><td>{p.app || '—'}</td><td className="mono">{p.origin || '—'}</td><td><Pill state={p.status === 'bloqueada' ? 'bad' : p.status === 'suspended' ? 'warn' : 'ok'}>{p.status}</Pill></td><td className="mono">{p.wait || '—'}</td><td className={'mono ' + (p.level === 'red' ? 'bad' : p.level === 'amber' ? 'warn' : '')}>{duration(p.durationMs)}</td><td className="mono">{(p.cpuMs / 1000).toFixed(1)} s</td><td className="mono">{compact(p.reads)}</td><td className={'mono ' + (p.blockedBy ? 'bad' : '')}>{p.blockedBy || '—'}</td><td className="mono sql">{p.sql ? <button type="button" className="sql-open" title="Ver SQL completo" onClick={() => setSqlView({ proc: p, at: new Date().toLocaleTimeString('es-GT') })}>{p.sql}</button> : '—'}</td></tr>)}</tbody></table>{!processes.length && <p className="muted">Sin procesos en ejecución.</p>}</Scroll>}
      {sqlView && <SqlDialog view={sqlView} onClose={() => setSqlView(null)} />}
    </Panel>
    <div className="split even">
      <Panel title="Cadena de bloqueo">{na(blockChains) ? <Empty value={blockChains} /> : blockChains.length ? blockChains.map(c => <p key={c.root.spid} className="chain"><b className="mono bad">SPID {c.root.spid}</b> ({c.root.app || 'sin aplicación'}{c.root.origin ? ' · ' + c.root.origin : ''}{c.root.state ? ' · ' + c.root.state : ''}) bloquea a {c.victims.map(v => <b key={v} className="mono"> {v}</b>)} · cadena de {c.length} sesiones</p>) : <p className="muted">Sin bloqueos.</p>}</Panel>
      <Panel title="Contadores de conexión">{na(counters) ? <Empty value={counters} /> : <dl className="counters">{[['User Connections', counters.userConnections], ['Logins/sec', counters.loginsSec], ['Logouts/sec', counters.logoutsSec], ['Connection Reset/sec', counters.resetSec]].map(([k, v]) => <div key={k}><dt>{k}</dt><dd className="mono">{v == null ? 'Sin datos' : fmt(v)}</dd></div>)}</dl>}</Panel>
    </div>
    <Panel title="Sesiones zombie · sleeping con transacción abierta" aside={<span className="bad">Retienen bloqueos y no dejan truncar el log</span>}>
      {na(zombies) ? <Empty value={zombies} /> : <Scroll><table><thead><tr>{['SPID', 'Aplicación', 'Origen', 'Tx abiertas', 'Inactiva hace', 'Login'].map(h => <th key={h}>{h}</th>)}</tr></thead><tbody>{zombies.map(z => <tr key={z.spid}><td className="mono">{z.spid}</td><td>{z.app || '—'}</td><td className="mono">{z.origin || '—'}</td><td className="mono warn">{z.openTransactions}</td><td className="mono warn">{idle(z.idleS)}</td><td className="mono">{z.login || '—'} · {hms(z.loginTime)}</td></tr>)}</tbody></table>{!zombies.length && <p className="muted">Sin sesiones zombie.</p>}</Scroll>}
    </Panel>
    <Panel title="Aplicaciones conectadas a la base">
      {na(connections) ? <Empty value={connections} /> : <Scroll><table><thead><tr>{['Origen', 'Aplicación', 'Destino', 'Sesiones', 'Cifrado', 'Desde'].map(h => <th key={h}>{h}</th>)}</tr></thead><tbody>{connections.map((c, i) => <tr key={i}><td className="mono">{c.source}</td><td>{c.app || '—'}</td><td className="mono">{c.dest}</td><td className="mono">{fmt(c.sessions)}</td><td className={c.encrypt ? 'ok' : 'warn'}>{c.encrypt ? 'TLS' : 'Sin cifrar'}</td><td className="mono">{hms(c.firstLogin)}</td></tr>)}</tbody></table></Scroll>}
    </Panel>
  </>;
}

const envBadge = (name, dbs) => {
  if (na(dbs) || !dbs.length) return { text: `${name} · Sin datos`, tone: 'na', title: '' };
  const states = [...new Set(dbs.map(d => d.standby ? 'STANDBY' : d.state))];
  return { text: `${name} · ${states.join(' / ')}`, tone: states.every(s => s === 'ONLINE') ? 'ok' : states.includes('RESTORING') || states.includes('STANDBY') ? 'warn' : 'bad', title: dbs.map(d => `${d.name}: ${d.standby ? 'STANDBY' : d.state}`).join('\n') };
};

export function CorteView({ data, error, loading, load, range, setRange }) {
  const root = useRef(null);
  const [exporting, setExporting] = useState(false), [exportError, setExportError] = useState('');
  const doExport = async () => { setExporting(true); setExportError(''); try { await exportEvidence(root.current, data?.generatedAt); } catch (e) { setExportError(e.message); } finally { setExporting(false); } };
  if (!data) return <div className="corte"><p className="muted">{error ? '' : 'Cargando monitoreo…'}</p>{error && <p className="alert" role="alert"><TriangleAlert size={16} /> {error} <button onClick={load}>Reintentar</button></p>}</div>;
  const huawei = envBadge('Huawei', data.dbs.huawei);
  return <div className="corte" ref={root}>
    <header className="c-evidence" data-export-only aria-hidden="true">
      <img className="c-logo" src={logoWhite} alt="Servicios Compartidos" />
      <div><span className="eyebrow">SERVICIOS COMPARTIDOS · ECOSISTEMA CONTROLLER</span><h2>Centro de Monitoreo de Infraestructura Tecnológica</h2></div>
    </header>
    <div className="c-toolbar">
      <span className={'badge ' + huawei.tone} title={huawei.title}>{huawei.text}</span>
      <span className="mono clock">{dayLabel(data.now)} {hms(data.now)} · cada 60 s</span>
      <button data-no-export onClick={doExport} disabled={exporting}><Download size={14} />{exporting ? 'Exportando…' : 'Exportar evidencia'}</button>
    </div>
    {error && <p className="alert" role="alert"><TriangleAlert size={16} /> {error} · Se conservan los últimos datos disponibles.</p>}
    {exportError && <p className="alert" role="alert" data-no-export>{exportError}</p>}
    {data.warnings.map((w, i) => <p className="alert" role="status" key={i}><b>{w.source}</b>: {w.message}</p>)}
    {data.status === 'error' && <p className="alert" role="alert">No hay fuentes disponibles. Revise las conexiones e intente actualizar.</p>}
    <Kpis kpis={data.kpis} />
    <div className="hist-bar"><h3>Historial</h3><RangePicker range={range} onChange={setRange} /></div>
    <div className="split even">
      <Panel title="Transacciones SQL por segundo" aside={<span className="legend"><em><i style={{ background: COLORS.huawei }} />Escrituras</em><em><i style={{ background: COLORS.warn }} />Máx. escrituras</em><em><i style={{ background: COLORS.web02 }} />Totales</em></span>}>{data.history.length ? <Scroll><LineChart history={data.history} series={[{ key: 'huaweiAll', color: COLORS.web02 }, { key: 'huaweiMax', color: COLORS.warn, dash: '5 4' }, { key: 'huawei', color: COLORS.huawei }]} label="Transacciones por segundo de Huawei: escrituras, máximo de escrituras y totales" /></Scroll> : <p className="muted">{data.historyEnabled === false ? 'Historial desactivado: requiere Node 22.13 o superior (node:sqlite).' : 'Sin historial todavía: se guarda una muestra por minuto.'}</p>}</Panel>
      <Panel title="Alta disponibilidad · cola de redo y de envío" aside={<span className="legend"><em><i style={{ background: COLORS.web02 }} />Redo</em><em><i style={{ background: COLORS.warn }} />Envío</em></span>}>{data.history.length ? <HaHistory history={data.history} /> : <p className="muted">Sin historial todavía.</p>}</Panel>
    </div>
    <Panel title="Nodos"><div className="nodes">{data.nodes.map(n => <NodeCard key={n.key} node={n} />)}</div>{data.alerts.map((a, i) => <p key={i} className="warn note">{a.node} sin respuesta en {a.app} :{a.port} desde {a.since}</p>)}</Panel>
    <Panel title="Flujo de peticiones · balanceador → aplicación y puerto → nodo" aside={<span className="legend"><em><i style={{ background: COLORS.web01 }} />WEB01</em><em><i style={{ background: COLORS.web02 }} />WEB02</em><em className="bad"><i className="dash" />sin respuesta</em><em>ancho = req/min</em></span>}><Flow flow={data.flow} nodes={data.nodes} /></Panel>
    <div className="split">
      <Panel title="Mapa de calor · peticiones por minuto, últimos 15 min"><Heatmap heatmap={data.heatmap} /></Panel>
      <Panel title="Puertos"><Ports ports={data.ports} /></Panel>
    </div>
    <Activity activity={data.activity} connections={data.connections} />
  </div>;
}
