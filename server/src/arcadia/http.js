// Sondeos B1–B4: GET de solo lectura directo a la IP y el puerto del Tomcat de cada nodo (nunca por el balanceador: su permanencia de 1 h ocultaría un nodo caído).
// No se siguen redirecciones (B3 espera 302 hacia /sso/login).
import http from 'node:http';

export function probe(ip, port, path, { timeoutMs = 10000 } = {}) {
  return new Promise(resolve => {
    const started = Date.now();
    const req = http.request({ host: ip, port, path, method: 'GET', timeout: timeoutMs, headers: { 'User-Agent': 'terra-arcadia-monitor' }, agent: false }, res => {
      res.resume(); // el cuerpo no interesa
      res.on('end', () => resolve({ status: res.statusCode, ms: Date.now() - started, error: null }));
      res.on('error', error => resolve({ status: null, ms: Date.now() - started, error: error.code || 'ERROR' }));
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'TIMEOUT' })));
    req.on('error', error => resolve({ status: null, ms: Date.now() - started, error: error.code || 'ERROR' }));
    req.end();
  });
}

// Devuelve [{ node, ip, id, port, status, ms, error }] para todos los servicios habilitados, en paralelo.
export async function collectNodes(config, { request = probe } = {}) {
  const timeoutMs = config.thresholds.B.timeoutMs;
  const jobs = config.nodes.flatMap(node => (node.services || []).filter(svc => svc.enabled !== false).map(svc =>
    request(node.ip, svc.port, svc.path, { timeoutMs }).then(result => ({ node: node.key, id: svc.id, ...result }))));
  return Promise.all(jobs);
}
