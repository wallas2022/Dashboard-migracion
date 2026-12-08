import assert from 'node:assert/strict';
import test from 'node:test';
import { classifySqlError, configFor, createQueryAdapter, executeQuery, queries, syncQueries, SYNC_DATABASE, serializeSqlError, withPool } from '../src/sql.js';
import { dashboardResponse } from '../src/dashboard.js';

test('executeQuery uses the public request().query() API and returns recordset', async () => {
  const calls = [];
  const connection = {
    request() {
      calls.push('request');
      return { async query(text) { calls.push(['query', text]); return { recordset: [{ ok: 1 }] }; } };
    }
  };
  assert.deepEqual(await executeQuery(connection, 'SELECT 1'), [{ ok: 1 }]);
  assert.deepEqual(calls, ['request', ['query', 'SELECT 1']]);
});

test('executeQuery returns an empty array when recordset is absent', async () => {
  const connection = { request: () => ({ query: async () => ({ rowsAffected: [0] }) }) };
  assert.deepEqual(await executeQuery(connection, 'SELECT 1 WHERE 1 = 0'), []);
});

test('pools keep driver-specific requests when multiple SQL drivers coexist', async () => {
  const makeDriver = name => ({
    ConnectionPool: class {
      async connect() {}
      async close() {}
      request() { throw new Error('Shared driver request must not be used'); }
    },
    Request: class {
      async query() { return { recordset: [{ driver: name }] }; }
    }
  });
  const results = await Promise.all(['windows', 'remote'].map(name => withPool({}, adapter => adapter.query('SELECT 1'), makeDriver(name))));
  assert.deepEqual(results, [[{ driver: 'windows' }], [{ driver: 'remote' }]]);
});

test('executeQuery propagates query errors', async () => {
  const expected = Object.assign(new Error('invalid object'), { code: 'EREQUEST' });
  const connection = { request: () => ({ query: async () => { throw expected; } }) };
  await assert.rejects(executeQuery(connection, 'SELECT invalid'), error => error === expected);
});

test('Pools use the same executeQuery adapter and close', async () => {
  const instances = [];
  class FakePool {
    constructor(config) { this.config = config; this.closed = false; instances.push(this); }
    async connect() {}
    request() { return { query: async text => ({ recordset: [{ text }] }) }; }
    async close() { this.closed = true; }
  }
  const driver = { ConnectionPool: FakePool };
  for (const kind of ['msnodesqlv8', 'tedious']) {
    const rows = await withPool({ __driver: kind }, adapter => adapter.query('SELECT adapter'), driver);
    assert.deepEqual(rows, [{ text: 'SELECT adapter' }]);
  }
  assert.equal(instances.length, 2);
  assert.ok(instances.every(instance => instance.closed));
});

test('Adapter only requires ConnectionPool.request().query()', async () => {
  const calls = [];
  const pool = {
    request() {
      calls.push('request');
      return {
        async query(text) {
          calls.push(['query', text]);
          return { recordset: [{ value: 'KIO' }] };
        }
      };
    }
  };
  const guardedPool = new Proxy(pool, {
    get(target, property, receiver) {
      if (property === 'queryRaw') throw new Error('queryRaw must never be accessed');
      return Reflect.get(target, property, receiver);
    }
  });
  assert.deepEqual(await createQueryAdapter(guardedPool).query('SELECT KIO'), [{ value: 'KIO' }]);
  assert.deepEqual(calls, ['request', ['query', 'SELECT KIO']]);
});

test('nested native errors serialize without object coercion or secrets', () => {
  const native = Object.assign(new Error('Login failed for user'), {
    code: 'ELOGIN', number: 18456, state: 1,
    originalError: { message: 'Password=secret;Server=private-host' },
    precedingErrors: [{ message: 'first native error', code: 'ODBC_X' }]
  });
  const result = serializeSqlError(native);
  assert.equal(result.message, 'Login failed for user');
  assert.equal(result.originalError.message, '[detalle sensible omitido]');
  assert.equal(result.precedingErrors[0].code, 'ODBC_X');
  assert.equal(classifySqlError(native), 'AUTENTICACION');
  assert.doesNotMatch(JSON.stringify(result), /secret|private-host/);
});

test('withPool always closes the pool after success and failure', async () => {
  const instances = [];
  class FakePool {
    constructor() { this.closed = false; instances.push(this); }
    async connect() { this.connected = true; }
    async close() { this.closed = true; }
  }
  const fakeDriver = { ConnectionPool: FakePool };
  assert.equal(await withPool({ __driver: 'tedious' }, async () => 42, fakeDriver), 42);
  assert.equal(instances[0].closed, true);
  await assert.rejects(withPool({ __driver: 'tedious' }, async () => { throw new Error('query failed'); }, fakeDriver), /query failed/);
  assert.equal(instances[1].closed, true);

  class FailingConnectPool extends FakePool {
    async connect() { throw new Error('connect failed'); }
  }
  await assert.rejects(withPool({ __driver: 'tedious' }, async () => 0, { ConnectionPool: FailingConnectPool }), /connect failed/);
  assert.equal(instances[2].closed, true);
});

test('withPool times out and closes a pending pool', async () => {
  let closed = false;
  class PendingPool {
    connect() { return new Promise(() => {}); }
    async close() { closed = true; }
  }
  await assert.rejects(withPool({ __driver: 'tedious', __timeoutMs: 10 }, async () => 0, { ConnectionPool: PendingPool }), error => error.code === 'DASHBOARD_TIMEOUT');
  assert.equal(closed, true);
});

test('withPool response is bounded even if pool.close never settles', async () => {
  let closeCalled = false;
  class WedgedPool {
    connect() { return new Promise(() => {}); }
    close() { closeCalled = true; return new Promise(() => {}); }
  }
  const started = Date.now();
  await assert.rejects(withPool({ __driver: 'tedious', __timeoutMs: 10 }, async () => 0, { ConnectionPool: WedgedPool }), error => error.code === 'DASHBOARD_TIMEOUT');
  assert.equal(closeCalled, true);
  assert.ok(Date.now() - started < 1500);
});

const sample = { environment: { state_desc: 'ONLINE' }, tables: [], jobs: [], history: [], validation: null };
const failureFor = source => ({ source, category: 'TIMEOUT', message: `No fue posible conectar con ${source}.` });


const ok = value => ({ status: 'fulfilled', value });
const row = { environment: { server_name: 'SQL001', state_desc: 'ONLINE', is_read_only: false, is_in_standby: false }, tables: [{ schema: 'cw_core', table: 'facturas', row_count: '10', size_gb: '2.5' }], jobs: [{ name: 'Backup_Log', enabled: 1 }], queryWarnings: [] };

test('inventory queries are read-only and target their database', () => {
  for (const set of [queries, syncQueries]) for (const query of Object.values(set)) assert.doesNotMatch(query, /(?:INSERT|UPDATE|DELETE|MERGE|BACKUP|RESTORE|KILL)/i);
  assert.match(queries.environment, /N'TerraController'/);
  assert.match(syncQueries.environment, new RegExp(`N'${SYNC_DATABASE}'`));
  assert.equal(queries.restoreHistory, undefined);
  assert.equal(queries.latestBusinessPoint, undefined);
});

test('dashboard reports both Huawei databases with tables and jobs', () => {
  const { httpStatus, body } = dashboardResponse(ok(row), ok(row), failureFor);
  assert.equal(httpStatus, 200); assert.equal(body.status, 'ok');
  assert.deepEqual(body.databases.map(d => [d.database, d.status]), [['TerraController', 'online'], ['TerraControllerDataSync', 'online']]);
  assert.deepEqual(body.databases[0].tables, [{ schema: 'cw_core', table: 'facturas', rows: 10, sizeGb: 2.5 }]);
  assert.deepEqual(body.databases[0].jobs, [{ name: 'Backup_Log', enabled: true }]);
  for (const key of ['data', 'environments', 'business', 'chains', 'summary']) assert.equal(body[key], undefined);
});

test('dashboard is partial when one database fails and 503 when none is readable', () => {
  const fail = { status: 'rejected', reason: Object.assign(new Error('Tiempo de consulta agotado'), { code: 'DASHBOARD_TIMEOUT' }) };
  const partial = dashboardResponse(ok(row), fail, failureFor);
  assert.equal(partial.httpStatus, 200); assert.equal(partial.body.status, 'partial');
  assert.equal(partial.body.databases[1].status, 'offline'); assert.equal(partial.body.warnings[0].source, 'HUAWEI_DATASYNC');
  assert.equal(dashboardResponse(fail, fail, failureFor).httpStatus, 503);
});

test('DataSync not created is not an error and unreadable databases are flagged', () => {
  const missing = dashboardResponse(ok(row), ok({ environment: null, notCreated: true, queryWarnings: [] }), failureFor);
  assert.equal(missing.body.status, 'ok'); assert.equal(missing.body.databases[1].status, 'notcreated');
  const denied = { ...row, tables: null, queryWarnings: [{ query: 'tables', error: Object.assign(new Error('x'), { number: 945 }) }] };
  const result = dashboardResponse(ok(denied), ok(row), failureFor);
  assert.equal(result.body.databases[0].databaseState, 'INACCESIBLE'); assert.equal(result.body.status, 'partial');
});

test('falta de permiso en la base se reporta como "sin permiso", no como base inaccesible', () => {
  const denied = { ...row, tables: null, queryWarnings: [{ query: 'tables', error: Object.assign(new Error('The server principal "dashboard_reader" is not able to access the database'), { number: 916 }) }] };
  const { body } = dashboardResponse(ok(denied), ok(row), failureFor);
  assert.equal(body.databases[0].status, 'noaccess');
  assert.equal(body.databases[0].databaseState, 'SIN PERMISO');
  assert.equal(body.warnings.length, 1, 'una sola advertencia clara por base, no una por consulta');
  assert.match(body.warnings[0].message, /no tiene acceso de lectura a la base TerraController/);
  assert.equal(body.warnings[0].category, 'PERMISOS');
});
