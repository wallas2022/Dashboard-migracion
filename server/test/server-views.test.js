import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

test('rendered views group tables, jobs and status by database', async () => {
  const vite = await createServer({ root: fileURLToPath(new URL('../../web', import.meta.url)), configFile: false, server: { middlewareMode: true }, appType: 'custom' });
  try {
    const { Inventory, Jobs, DatabaseCards } = await vite.ssrLoadModule('/src/server-views.jsx');
    const databases = [{ database: 'TerraController', server: 'SQL001', status: 'online', databaseState: 'ONLINE', readOnly: false, tables: [{ schema: 'dbo', table: 'test', rows: 20, sizeGb: 3 }], jobs: [{ name: 'Backup_Log', enabled: true }] }, { database: 'TerraControllerDataSync', status: 'notcreated', databaseState: 'NO CREADA', readOnly: null, tables: [], jobs: [] }];
    const inventory = renderToStaticMarkup(React.createElement(Inventory, { databases }));
    assert.equal((inventory.match(/<th scope=/g) || []).length, 6);
    assert.match(inventory, /Inventario · TerraControllerDataSync/);
    assert.match(inventory, /dbo\.test/);
    assert.match(renderToStaticMarkup(React.createElement(Jobs, { databases })), /Habilitado/);
    const cards = renderToStaticMarkup(React.createElement(DatabaseCards, { databases }));
    assert.match(cards, /No creada/);
    assert.doesNotMatch(inventory + cards, /KIO|migraci/i);
  } finally { await vite.close(); }
});
