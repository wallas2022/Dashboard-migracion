import React from 'react';
const fmt = value => value == null ? 'Sin datos' : new Intl.NumberFormat('es-GT').format(value);
const STATUS_LABEL = { disabled: 'Desactivada', notcreated: 'No creada', noaccess: 'Sin permiso', online: 'online', standby: 'standby', offline: 'offline' };
export function Table({ heads, rows }) {
  return <div className="table-wrap"><table><thead><tr>{heads.map(head => <th scope="col" key={head}>{head}</th>)}</tr></thead><tbody>{rows.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}</tbody></table>{!rows.length && <p>Sin registros disponibles.</p>}</div>;
}
export function DatabaseCards({ databases = [] }) {
  return <section className="env-grid">{databases.map(d => <article className={'env ' + d.status} key={d.database}><div className="env-top"><span className="status">{STATUS_LABEL[d.status] || d.status}</span></div><h2>{d.database}</h2><p>{d.server || 'Huawei'}</p><dl><div><dt>Base</dt><dd>{d.databaseState}</dd></div><div><dt>Modo</dt><dd>{d.readOnly === true ? 'Solo lectura' : d.readOnly === false ? 'Lectura/escritura' : 'No aplica'}</dd></div></dl></article>)}</section>;
}
export function Inventory({ databases = [] }) {
  return <>{databases.map(d => <section className="panel" key={d.database}><h3>Inventario · {d.database}</h3><p>Conteos aproximados de las tablas.</p><Table heads={['Tabla', 'Filas', 'GB']} rows={d.tables.map(t => [t.schema + '.' + t.table, fmt(t.rows), fmt(t.sizeGb)])}/></section>)}</>;
}
export function Jobs({ databases = [] }) {
  return <>{databases.map(d => <section className="panel" key={d.database}><h3>Jobs · {d.database}</h3><Table heads={['Job', 'Estado']} rows={d.jobs.map(j => [j.name, j.enabled ? 'Habilitado' : 'Deshabilitado'])}/></section>)}</>;
}
