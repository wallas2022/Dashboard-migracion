import { useEffect, useRef, useState } from 'react';
import { notifyUnauthorized } from './api.js';

// Hook genérico de GET /api/ecosystems/:id (rango del historial y, solo en demo, escenario). Se actualiza cada 60 s.
// enabled=false no consulta (por ejemplo, mientras el catálogo de ecosistemas aún no cargó o el ecosistema no está activo).
export function useEcosystem(id, range, { scenario, enabled = true } = {}) {
  const [data, setData] = useState(null), [error, setError] = useState(''), [loading, setLoading] = useState(false);
  const request = useRef(null);
  const load = () => {
    if (!enabled) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const timeout = setTimeout(() => controller.abort(), 25000);
    const query = new URLSearchParams({ range, ...(scenario ? { scenario } : {}) });
    setLoading(true); setError('');
    fetch(`/api/ecosystems/${id}?${query}`, { signal: controller.signal }).then(async response => {
      notifyUnauthorized(response);
      const text = await response.text();
      if (!text.trim()) throw new Error('HTTP ' + response.status + ' sin contenido');
      let body; try { body = JSON.parse(text); } catch { throw new Error('contenido no válido (HTTP ' + response.status + ')'); }
      if (!response.ok && !body.kpis) throw new Error(body.error || 'HTTP ' + response.status);
      return body;
    }).then(setData)
      .catch(e => { if (request.current === controller) { setError(e.name === 'AbortError' ? 'La consulta excedió el tiempo de espera. Intente actualizar.' : e.message); } })
      .finally(() => { clearTimeout(timeout); if (request.current === controller) setLoading(false); });
  };
  useEffect(() => { load(); const timer = enabled ? setInterval(load, 60000) : null; return () => { clearInterval(timer); request.current?.abort(); request.current = null; }; }, [id, range, scenario, enabled]);
  return { data, error, loading, load };
}
