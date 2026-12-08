export const demoData = {
  generatedAt: new Date().toISOString(),
  mode: 'demo',
  status: 'ok',
  warnings: [],
  databases: [
    { database: 'TerraController', server: 'SQL001', status: 'online', databaseState: 'ONLINE', readOnly: false,
      tables: [
        { schema: 'cw_core', table: 'facturas', rows: 92845120, sizeGb: 184.2 },
        { schema: 'cw_core', table: 'item_factura', rows: 241885410, sizeGb: 326.8 },
        { schema: 'cw_core', table: 'clientes', rows: 624101, sizeGb: 8.4 }
      ],
      jobs: [{ name: 'Backup_Log_TerraController', enabled: true }, { name: 'Backup_Full_TerraController', enabled: true }] },
    { database: 'TerraControllerDataSync', server: 'SQL001', status: 'online', databaseState: 'ONLINE', readOnly: false,
      tables: [{ schema: 'DataSync', table: 'Logs', rows: 18420311, sizeGb: 22.6 }],
      jobs: [{ name: 'Backup_Log_TerraControllerDataSync', enabled: true }] }
  ]
};

export { demoCorte } from './demo-corte.js';
