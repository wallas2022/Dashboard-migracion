// API genérica por ecosistema: GET /api/ecosystems/:id?range=…  Cada ecosistema activo registra su manejador; Controller responde lo mismo que /api/corte.
import express from 'express';

export function createEcosystemRouter({ ecosystems, handlers }) {
  const router = express.Router();
  router.get('/ecosystems/:id', async (req, res) => {
    const ecosystem = ecosystems.find(item => item.id === req.params.id);
    if (!ecosystem) return res.status(404).json({ error: 'Ecosistema no encontrado.' });
    const handler = ecosystem.status === 'active' ? handlers[ecosystem.id] : null;
    if (!handler) return res.status(404).json({ error: 'Este ecosistema aún no tiene conector.' });
    return handler(req, res);
  });
  return router;
}

// En demo responde el escenario pedido (?scenario=normal|incidente-0712); en live usa el servicio (null = desactivado).
export const arcadiaHandler = ({ mode, service, demo, unavailable }) => async (req, res) => {
  if (unavailable) return res.status(503).json({ error: unavailable });
  if (mode === 'demo') {
    try { return res.json(demo({ scenario: req.query.scenario, range: req.query.range })); }
    catch { return res.status(500).json({ error: 'No fue posible generar la demostración de Arcadia.' }); }
  }
  if (!service) return res.status(503).json({ error: 'El monitoreo de Arcadia está desactivado (ARCADIA_ENABLED=false).' });
  try { const result = await service.get(req.query.range); res.status(result.httpStatus).json(result.body); }
  catch { res.status(500).json({ error: 'No fue posible procesar el monitor de Arcadia.' }); }
};
