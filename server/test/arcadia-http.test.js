import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { parseArcadiaConfig } from '../src/arcadia/config.js';
import { collectNodes, probe } from '../src/arcadia/http.js';

const config = parseArcadiaConfig(readFileSync(new URL('../../config/arcadia.json', import.meta.url), 'utf8'));
const listen = handler => new Promise(resolve => { const server = http.createServer(handler); server.listen(0, '127.0.0.1', () => resolve(server)); });

test('el sondeo no sigue redirecciones: B3 recibe el 302 y no la página a la que redirige', async () => {
  const hits = [];
  const server = await listen((req, res) => { hits.push(req.url); if (req.url === '/priceBook/index.html') { res.writeHead(302, { Location: '/sso/login' }); return res.end(); } res.writeHead(200); res.end('login'); });
  try {
    const r = await probe('127.0.0.1', server.address().port, '/priceBook/index.html');
    assert.equal(r.status, 302);
    assert.equal(r.error, null);
    assert.deepEqual(hits, ['/priceBook/index.html']);   // jamás pidió /sso/login
    assert.ok(r.ms >= 0);
  } finally { server.close(); }
});

test('timeout y conexión rechazada se reportan como error, no como excepción', async () => {
  const slow = await listen(() => { /* nunca responde */ });
  try {
    const r = await probe('127.0.0.1', slow.address().port, '/', { timeoutMs: 150 });
    assert.equal(r.status, null);
    assert.equal(r.error, 'TIMEOUT');
  } finally { slow.closeAllConnections?.(); slow.close(); }
  const closed = await listen(() => {}); const port = closed.address().port; await new Promise(r => closed.close(r));
  assert.equal((await probe('127.0.0.1', port, '/', { timeoutMs: 500 })).error, 'ECONNREFUSED');
});

test('collectNodes sondea cada servicio habilitado directo a la IP y puerto del nodo (nunca por el balanceador)', async () => {
  const calls = [];
  const result = await collectNodes(config, { request: async (ip, port, path) => { calls.push({ ip, port, path }); return { status: 200, ms: 5, error: null }; } });
  assert.equal(result.length, 9 + 9 - 1 - 1 + 3);        // A y B: 8 habilitados (el :85 está desactivado) + C: 3 = 19
  assert.ok(!calls.some(c => c.port === 85));
  for (const c of calls) { assert.match(c.ip, /^\d+\.\d+\.\d+\.\d+$/); assert.ok(!/tduno/.test(c.ip)); }
  assert.ok(calls.some(c => c.ip === '180.1.3.191' && c.port === 83 && c.path === '/priceBook/index.html'));
  assert.ok(calls.some(c => c.ip === '180.1.7.35' && c.port === 9999));
  assert.equal(calls.filter(c => c.ip === '180.1.7.35').length, 3);
});
