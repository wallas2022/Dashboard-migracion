import React, { useRef, useState } from 'react';
import { Download, TriangleAlert } from 'lucide-react';
import { COLORS, Empty, LineChart, Panel, Pill, RangePicker, Scroll, dayLabel, fmt, hms, na } from './corte-view.jsx';
import { durationLabel } from './alerts-arcadia.js';
import { exportEvidence } from './corte-export.js';
import logoWhite from '../images/logo-servicios-compartidos.png';

// Vista Monitoreo · Arcadia. Solo lectura: no hay botones para terminar sesiones ni reiniciar nada.
const TONE = { ok: 'ok', warning: 'warn', critical: 'bad', disabled: 'na' };
const STATUS_TEXT = { ok: 'Normal', warning: 'Advertencia', critical: 'Crítico', disabled: 'Desactivado' };
const SCENARIOS = [['normal', 'Normal'], ['incidente-0712', 'Incidente 07/12']];
const STATE_TEXT = { active: 'activa', idle: 'inactiva', 'idle in transaction': 'transacción abierta' };
const tone = status => TONE[status] || 'na';
// Hora de Guatemala (America/Guatemala) como en el resto de la plataforma: 'yyyy-MM-dd HH:mm:ss' para reutilizar dayLabel y hms.
export const guatemalaStamp = iso => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Guatemala', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(iso)).map(p => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
};

function Kpis({ kpis }) {
  const { connections: c, activeQueries, longestQuery, longestManual, manualSessions, nodesDown } = kpis;
  const level = status => (status && status !== 'ok' ? TONE[status] : 'ok');
  return <section className="kpis k5">
    <article className="card kpi"><p>Conexiones usadas</p>{na(c) ? <Empty value={c} /> : c.saturated
      ? <><strong className="bad">Agotadas</strong><span className="bad">el monitor no pudo conectar (53300)</span></>
      : <><strong className={level(c.status)}>{fmt(c.total)}<small> / {fmt(c.usable)} usables</small></strong><span>máx. {fmt(c.max)} · {fmt(c.reserved)} reservadas · {c.pct} %</span><div className="bar" title={`${c.pct} % del cupo usable`}><span style={{ width: Math.min(100, c.pct) + '%', background: c.status === 'critical' ? COLORS.bad : c.status === 'warning' ? COLORS.warn : COLORS.huawei }} /></div></>}</article>
    <article className="card kpi"><p>Consultas activas</p>{na(activeQueries) ? <Empty value={activeQueries} /> : <><strong>{fmt(activeQueries.count)}</strong><span>{c && !na(c) ? `${c.idle} inactivas · ${c.idleInTx} en transacción abierta` : 'sesiones en ejecución'}</span></>}</article>
    <article className="card kpi"><p>Consulta más larga (aplicación)</p>{na(longestQuery) ? <Empty value={longestQuery} /> : <><strong className={level(longestQuery.status)}>{durationLabel(longestQuery.seconds)}</strong><span>sin contar sesiones manuales</span></>}</article>
    <article className="card kpi"><p>Sesión manual más larga</p>{na(longestManual) ? <Empty value={longestManual} /> : <><strong className={level(longestManual.status)}>{longestManual.seconds ? durationLabel(longestManual.seconds) : 'Ninguna'}</strong><span>{manualSessions.active} activa{manualSessions.active === 1 ? '' : 's'}</span></>}</article>
    <article className="card kpi"><p>Servicios caídos</p>{na(nodesDown) ? <Empty value={nodesDown} /> : <><strong className={nodesDown.services ? 'bad' : 'ok'}>{nodesDown.services}</strong><span>{nodesDown.services ? `${nodesDown.nodes} nodo${nodesDown.nodes === 1 ? '' : 's'} con fallas` : 'todos responden'}</span></>}</article>
  </section>;
}

// Matriz nodo × servicio: semáforo y tiempo de respuesta. Un servicio desactivado se ve atenuado (no es una falla); "—" = el nodo no lo corre.
function Matrix({ nodes }) {
  if (na(nodes)) return <Empty value={nodes} />;
  const columns = [];
  for (const node of nodes) for (const svc of node.services) if (!columns.some(col => col.id === svc.id)) columns.push({ id: svc.id, name: svc.name, port: svc.port, monitor: svc.monitor });
  return <Scroll><table className="matrix"><thead><tr><th>Nodo</th>{columns.map(col => <th key={col.id}>{col.name}<small className="mono"> :{col.port} · {col.monitor}</small></th>)}</tr></thead>
    <tbody>{nodes.map(node => <tr key={node.key}>
      <th scope="row"><span className={'dot ' + tone(node.status)} aria-hidden="true" /> {node.key}<small className="mono">{node.ip}</small></th>
      {columns.map(col => {
        const svc = node.services.find(s => s.id === col.id);
        if (!svc) return <td key={col.id} className="mx none" title="Este nodo no corre el servicio">—</td>;
        const detail = svc.status === 'disabled' ? 'Desactivado en config/arcadia.json: no se sondea' : svc.error ? `Sin respuesta (${svc.error})` : `HTTP ${svc.httpStatus} · esperado ${svc.expect} · ${svc.ms} ms`;
        return <td key={col.id} className={'mx ' + tone(svc.status) + (svc.status === 'disabled' ? ' off' : '')} title={`${node.key} · ${svc.name} :${svc.port} — ${detail}`}>
          <b>{svc.status === 'disabled' ? 'off' : svc.error ? 'sin resp.' : svc.httpStatus}</b>{svc.status !== 'disabled' && svc.ms != null && <small className="mono">{svc.ms} ms</small>}</td>;
      })}
    </tr>)}</tbody></table>
    <p className="muted note">Sondeo directo a cada nodo y puerto del Tomcat, sin pasar por el balanceador · verde = código esperado y respuesta &lt; 3 s · gris = desactivado o no aplica</p></Scroll>;
}

// Una fila por (rol, base): "cbos · arcadia_cbos", "cbos · arcadia_cas"… El % por fila es del cupo usable; el total y el estado (umbral 40 % / 60 %) son del rol.
function Connections({ a8, nodes }) {
  const keys = nodes && !na(nodes) ? nodes.map(n => n.key) : [];
  const total = a8.byRole.reduce((s, r) => s + r.total, 0), count = a8.byRole.reduce((s, r) => s + r.rows.length, 0);
  const other = byNode => Object.entries(byNode).filter(([k]) => !keys.includes(k)).reduce((s, [, n]) => s + n, 0);
  const otherTitle = byNode => Object.entries(byNode).filter(([k]) => !keys.includes(k)).map(([k, n]) => `${k}: ${n}`).join(' · ');
  return <Scroll><table><thead><tr><th>Rol · base</th><th>Total</th><th>% del cupo</th>{keys.map(k => <th key={k}>{k}</th>)}<th>Otros orígenes</th><th>Por estado</th><th>Total del rol</th></tr></thead>
    <tbody>{a8.byRole.flatMap(role => role.rows.map((row, i) => <tr key={role.user + '|' + row.database} className={i === 0 ? 'role-first' : ''}>
      <td><b>{row.label}</b></td><td className="mono">{row.total}</td><td className="mono dim">{row.pctOfUsable} %</td>
      {keys.map(k => <td key={k} className="mono">{row.byNode[k] || '—'}</td>)}
      <td className="mono" title={otherTitle(row.byNode)}>{other(row.byNode) || '—'}</td>
      <td className="mono dim">{Object.entries(row.byState).map(([st, n]) => `${n} ${STATE_TEXT[st] || st}`).join(' · ')}</td>
      <td>{i === 0 ? <Pill state={tone(role.status)}>{role.total} · {role.pctOfUsable} %</Pill> : null}</td></tr>))}</tbody></table>
    <p className="muted note">{total} sesiones en {a8.byRole.length} roles y {count} combinaciones rol · base · advertencia con un rol por encima del 40 % del cupo usable, crítico por encima del 60 %</p></Scroll>;
}

const clip = text => (text && text.length > 110 ? text.slice(0, 110) + '…' : text || '—');
function LongQueries({ a2 }) {
  return <Panel title="Consultas largas · aplicación" aside={<span className="muted">{a2.count} activas con más de 2 min · {a2.over15min} con más de 15 min</span>}>
    {a2.queries.length ? <Scroll><table><thead><tr>{['Duración', 'Rol', 'Nodo', 'Consulta'].map(h => <th key={h}>{h}</th>)}</tr></thead>
      <tbody>{a2.queries.map(q => <tr key={q.pid} className={q.seconds > 900 ? 'blocked' : ''}><td className="mono"><Pill state={q.seconds > 900 ? 'bad' : q.seconds > 300 ? 'warn' : 'na'}>{durationLabel(q.seconds)}</Pill></td><td>{q.user}</td><td className="mono">{q.node}</td><td className="sql" title={q.query}>{clip(q.query)}</td></tr>)}</tbody></table>
      {a2.count > a2.queries.length && <p className="muted note">Se muestran las {a2.queries.length} más largas de {a2.count}.</p>}</Scroll>
      : <p className="muted">Sin consultas activas de más de 2 min.</p>}
  </Panel>;
}

function SessionTable({ rows }) {
  return <Scroll><table><thead><tr>{['Usuario', 'Herramienta', 'Origen', 'Estado', 'Duración', 'Aplicación / consulta'].map(h => <th key={h}>{h}</th>)}</tr></thead>
    <tbody>{rows.map(s => <tr key={s.pid} className={s.state === 'active' && s.seconds > 900 ? 'blocked' : ''}><td><b>{s.user}</b></td><td>{s.tool}</td>
      <td className="mono">{s.node}{s.node !== s.ip && s.ip ? <small className="dim"> · {s.ip}</small> : null}</td>
      <td><Pill state={s.state === 'active' ? (s.seconds > 900 ? 'bad' : s.seconds > 300 ? 'warn' : 'ok') : 'na'}>{STATE_TEXT[s.state] || s.state}</Pill></td>
      <td className="mono">{durationLabel(s.seconds)}</td><td className="sql" title={s.query}>{s.app ? <b>{s.app} · </b> : null}{clip(s.query)}</td></tr>)}</tbody></table></Scroll>;
}

// Arriba las activas (las que alertan). Las inactivas que no son de superusuario van en un bloque plegable; las de superusuario, solo en su tabla.
function ManualSessions({ a3 }) {
  const active = a3.sessions.filter(s => s.state === 'active');
  const inactive = a3.sessions.filter(s => s.state !== 'active' && !s.superuser);
  return <Panel title="Sesiones manuales" aside={<span className="muted">herramienta de escritorio o IP fuera de los nodos · solo alertan las activas</span>}>
    {active.length ? <SessionTable rows={active} /> : <p className="muted">Sin sesiones manuales activas.</p>}
    {inactive.length > 0 && <details className="fold"><summary>Inactivas ({inactive.length})</summary><SessionTable rows={inactive} /></details>}
  </Panel>;
}

function Superusers({ su }) {
  return <Panel title="Superusuarios y cupos reservados" aside={<Pill state={tone(su.status)}>{su.sessions} de {su.reserved} cupos</Pill>}>
    {su.list.length ? <><Scroll><table><thead><tr>{['Usuario', 'Base', 'Origen', 'Estado', 'Sesiones'].map(h => <th key={h}>{h}</th>)}</tr></thead>
      <tbody>{su.list.map((s, i) => <tr key={i}><td><b>{s.user}</b></td><td className="mono">{s.database || '—'}</td><td className="mono">{s.node}{s.ip ? <small className="dim"> · {s.ip}</small> : null}</td><td>{STATE_TEXT[s.state] || s.state}</td><td className="mono">{s.n}</td></tr>)}</tbody></table></Scroll>
      {su.status !== 'ok' && <p className="warn note">{su.sessions === 1 ? '1 sesión' : `${su.sessions} sesiones`} de superusuario {su.sessions === 1 ? 'abierta' : 'abiertas'} ({su.reserved} cupos reservados): si se llena el cupo, ni postgres podrá conectarse.</p>}</>
      : <p className="muted">Sin sesiones de superusuario ({su.reserved} cupos reservados libres).</p>}
  </Panel>;
}

function Health({ db }) {
  const tiles = [
    ['Transacciones abiertas', db.a4.count, db.a4.count ? `la más antigua ${durationLabel(db.a4.maxSeconds)} · A4` : 'sin transacciones abiertas más de 10 min · A4', db.a4.status],
    ['Bloqueos', db.a6.blocked, db.a6.blocked ? `la más larga ${durationLabel(db.a6.maxSeconds)} · A6` : 'sin sesiones bloqueadas · A6', db.a6.status],
    ['Réplica', `${db.a7.connected}/${db.a7.expected}`, db.a7.replicas.length ? `${db.a7.replicas.map(r => r.state).join(', ')} · retraso ${db.a7.maxLagSeconds} s · A7` : 'sin réplica conectada · A7', db.a7.status]
  ];
  return <section className="tiles t3">{tiles.map(([label, value, sub, status]) => <article key={label} className={'card tile ' + (status === 'ok' ? 'ok' : TONE[status])}><p>{label}</p><strong>{value}</strong><span>{sub}</span></article>)}</section>;
}

function Database({ db, nodes }) {
  if (na(db)) return <Panel title="Base de datos"><Empty value={db} /></Panel>;
  if (db.saturated) return <Panel title="Base de datos"><p className="alert" role="alert"><TriangleAlert size={16} /> {db.message}</p></Panel>;
  return <>
    <Health db={db} />
    <Panel title="Conexiones por aplicación y nodo" aside={<span className="muted">{db.host} · PostgreSQL {db.version}</span>}><Connections a8={db.a8} nodes={nodes} /></Panel>
    <LongQueries a2={db.a2} />
    <ManualSessions a3={db.a3} />
    <Superusers su={db.a8.superusers} />
  </>;
}

function History({ history, connections }) {
  if (!history.length) return <Empty value={{ reason: 'El historial no está disponible (sin base propia).' }} />;
  const last = history.at(-1), peak = Math.max(0, ...history.map(p => p.connTotal || 0)), sat = history.filter(p => p.saturated).length;
  return <div className="split even">
    <Panel title="Conexiones usadas" aside={<span className="legend"><em><i style={{ background: COLORS.huawei }} />Conexiones</em><em><i style={{ background: COLORS.warn }} />Cupo usable</em></span>}>
      <Scroll><LineChart history={history} series={[{ key: 'connTotal', color: COLORS.huawei }, { key: 'connMax', color: COLORS.warn, dash: '5 4' }]} label="Conexiones usadas y cupo usable" minTop={200} /></Scroll>
      <p className="note">{sat ? <span className="bad">{sat} intervalos con conexiones agotadas (zonas rojas).</span> : <span className="ok">Sin intervalos de saturación en el rango.</span>} · pico {fmt(peak)} · último {last.connTotal == null ? 'sin datos' : fmt(last.connTotal)}{connections && !na(connections) && connections.usable != null ? ` · cupo usable ${fmt(connections.usable)}${connections.max != null ? ` (máx. ${fmt(connections.max)} − ${fmt(connections.reserved)} reservadas)` : ''}` : ''}</p></Panel>
    <Panel title="Consulta más larga" aside={<span className="legend"><em><i style={{ background: COLORS.web02 }} />Aplicación</em><em><i style={{ background: COLORS.bad }} />Sesión manual</em></span>}>
      <Scroll><LineChart history={history} series={[{ key: 'maxQS', color: COLORS.web02 }, { key: 'manualMaxS', color: COLORS.bad, dash: '5 4' }]} label="Consulta más larga de la aplicación y de sesiones manuales" minTop={900} unit="s" /></Scroll>
      <p className="note">Aplicación: pico {durationLabel(Math.max(0, ...history.map(p => p.maxQS || 0)))} · manual: pico {durationLabel(Math.max(0, ...history.map(p => p.manualMaxS || 0)))}</p></Panel>
  </div>;
}

const dbBadge = data => {
  const db = data.db;
  if (db?.saturated) return { text: 'PostgreSQL · conexiones agotadas', tone: 'bad' };
  if (na(db)) return { text: 'PostgreSQL · Sin datos', tone: 'na' };
  return { text: `PostgreSQL ${db.host} · ${STATUS_TEXT[db.status]}`, tone: tone(db.status) };
};

export function ArcadiaView({ data, error, loading, load, range, setRange, scenario, setScenario }) {
  const root = useRef(null);
  const [exporting, setExporting] = useState(false), [exportError, setExportError] = useState('');
  const doExport = async () => { setExporting(true); setExportError(''); try { await exportEvidence(root.current, data?.generatedAt); } catch (e) { setExportError(e.message); } finally { setExporting(false); } };
  if (!data) return <div className="corte"><p className="muted">{error ? '' : 'Cargando monitoreo…'}</p>{error && <p className="alert" role="alert"><TriangleAlert size={16} /> {error} <button onClick={load}>Reintentar</button></p>}</div>;
  const badge = dbBadge(data);
  return <div className="corte" ref={root}>
    <header className="c-evidence" data-export-only aria-hidden="true">
      <img className="c-logo" src={logoWhite} alt="Servicios Compartidos" />
      <div><span className="eyebrow">SERVICIOS COMPARTIDOS · ECOSISTEMA ARCADIA</span><h2>Centro de Monitoreo de Infraestructura Tecnológica</h2></div>
    </header>
    <div className="c-toolbar">
      <span className={'badge ' + badge.tone}>{badge.text}</span>
      {data.mode === 'demo' && setScenario && <label className="scenario" data-no-export>Escenario <select value={scenario} onChange={e => setScenario(e.target.value)}>{SCENARIOS.map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></label>}
      <span className="mono clock">{dayLabel(guatemalaStamp(data.generatedAt))} {hms(guatemalaStamp(data.generatedAt))} (hora de Guatemala) · cada 60 s</span>
      <button data-no-export onClick={doExport} disabled={exporting}><Download size={14} />{exporting ? 'Exportando…' : 'Exportar evidencia'}</button>
    </div>
    {error && <p className="alert" role="alert"><TriangleAlert size={16} /> {error} · Se conservan los últimos datos disponibles.</p>}
    {exportError && <p className="alert" role="alert" data-no-export>{exportError}</p>}
    {data.warnings.map((w, i) => <p className="alert" role="status" key={i}><b>{w.source}</b>: {w.message}</p>)}
    {data.status === 'error' && <p className="alert" role="alert">No hay fuentes disponibles. Revise las conexiones e intente actualizar.</p>}
    <Kpis kpis={data.kpis} />
    <Panel title="Nodos · servicios por nodo"><Matrix nodes={data.nodes} /></Panel>
    <div className="section-title"><h3>Base de datos · PostgreSQL</h3><span className="mono muted">pg_stat_activity · pg_blocking_pids · pg_stat_replication</span></div>
    <Database db={data.db} nodes={data.nodes} />
    <div className="hist-bar"><h3>Historial</h3><RangePicker range={range} onChange={setRange} /></div>
    <History history={data.history} connections={data.kpis.connections} />
  </div>;
}
