import { useEffect, useRef, useState } from 'react';
import { notifyUnauthorized } from './api.js';

export function useCorte(range) {
  const [data, setData] = useState(null), [error, setError] = useState(''), [loading, setLoading] = useState(true);
  const request = useRef(null);
  const load = () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const timeout = setTimeout(() => controller.abort(), 25000);
    setLoading(true); setError('');
    fetch('/api/corte?range=' + range, { signal: controller.signal }).then(async response => {
      notifyUnauthorized(response);
      const text = await response.text();
      if (!text.trim()) throw new Error('HTTP ' + response.status + ' sin contenido');
      let body; try { body = JSON.parse(text); } catch { throw new Error('contenido no válido (HTTP ' + response.status + ')'); }
      if (!response.ok && !body.kpis) throw new Error(body.error || 'HTTP ' + response.status);
      return body;
    }).then(setData)
      .catch(e => { if (request.current === controller) setError(e.name === 'AbortError' ? 'La consulta excedió el tiempo de espera. Intente actualizar.' : e.message); })
      .finally(() => { clearTimeout(timeout); if (request.current === controller) setLoading(false); });
  };
  useEffect(() => { load(); const id = setInterval(load, 60000); return () => { clearInterval(id); request.current?.abort(); request.current = null; }; }, [range]);
  return { data, error, loading, load };
}
