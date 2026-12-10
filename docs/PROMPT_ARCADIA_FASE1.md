# Prompt: implementar el ecosistema Arcadia, fase 1

> Para un agente de código (Claude Code u otro) que trabaje en este repositorio. La supervisión la hacen Rene (DBA) y Claude, revisando en cada punto de control.

---

## Rol y objetivo

Eres un desarrollador full-stack (Node.js/Express en ESM y React con Vite). Trabajas en la plataforma de monitoreo de Servicios Compartidos (`terra-monitoring-platform`), que hoy monitorea el ecosistema **Controller**.

Tu tarea es implementar la **fase 1 del ecosistema Arcadia**:
- Conector PostgreSQL (monitores A1–A8).
- Sondeos HTTP por nodo (B1–B4).
- Modo demo, alertas, historial y vista de Monitoreo.

Todo sin romper nada de Controller.

## Lectura obligatoria antes de escribir código

1. `README.md`
2. `docs/ARQUITECTURA.md`: principios, etapas A/B/C y lo que dejó pendiente la etapa B.
3. `docs/DESPLIEGUE.md`: Docker y PostgreSQL propio.
4. **`docs/ARCADIA.md`: es la especificación.** Inventario, monitores, umbrales, contrato, vista y requisitos. Si algo de este prompt contradice `ARCADIA.md`, manda `ARCADIA.md`. Avisa de la contradicción en tu reporte.
5. El código existente que vas a imitar: `server/src/index.js`, `corte.js`, `history*.js`, `ecosystems.js`, `demo-corte.js`, `web/src/alerts.js`, `corte-view.jsx`, `use-corte.js` y las pruebas en `server/test/`.

## Alcance de la fase 1 (sí)

1. **Configuración por ecosistema:** `config/arcadia.json` con:
   - **Nodos:** PRODUCCION_A 180.1.3.191, PRODUCCION_B 180.1.7.246, PRODUCCION_C 180.1.7.35.
   - Por cada nodo, los servicios que se sondean: puerto, ruta, código esperado y nombre.
   - **Base de datos:** DB_A 180.1.4.176:5432, `max_connections` esperado de 200.
   - **IP de la aplicación**, para clasificar sesiones manuales: los tres nodos más la IP de la propia base de datos.
   - **Umbrales** de advertencia y crítico de A1–A8 y B1–B4, tal como están en `ARCADIA.md`.

   Los secretos **no** van aquí: van en `.env` como `ARCADIA_PG_HOST`, `ARCADIA_PG_PORT`, `ARCADIA_PG_USER`, `ARCADIA_PG_PASSWORD`, `ARCADIA_PG_DATABASE` (`postgres` o `arcadia_cbos`) y `ARCADIA_ENABLED`. Agrégalas a `.env.example` con comentarios.
2. **Conector PostgreSQL** en `server/src/arcadia/pg.js`, con `pg`:
   - **Una conexión persistente** (pool `min 1 / max 1`, `keepAlive: true`, `application_name = 'terra-monitor'`). Es obligatorio y está justificado en `ARCADIA.md` (PostgreSQL 15.10, sin `pg_use_reserved_connections`). Reconexión con espera progresiva.
   - Las consultas de A1–A8 sobre `pg_stat_activity`, `pg_blocking_pids` y `pg_stat_replication`. **Excluir** la propia sesión (`pg_backend_pid()`) y el `application_name` del monitor.
   - `SET statement_timeout = '5s'` en la sesión. Todo debe ser solo lectura.
   - **A5:** si al conectar o reconectar el error tiene `code === '53300'`, el resultado no es "Sin datos". Es `saturated: true` y genera una alerta **crítica** "Conexiones agotadas en PostgreSQL".
   - Recortar `query` a 200 caracteres y no registrar textos de consulta ni credenciales en los logs del servidor.
3. **Sondeos HTTP** en `server/src/arcadia/http.js`:
   - GET a cada servicio de cada nodo, con timeout de 10 s, **sin seguir redirecciones** (B3 espera 302) y midiendo el tiempo de respuesta.
   - **Directo al nodo y puerto del Tomcat, nunca a través de `tiendas.tduno.com`.** El ALB tiene permanencia de 1 h y ocultaría un nodo caído (ver `ARCADIA.md`, incidente del 09/12).
   - Si una fuente falla, esa sección queda "Sin datos" y la respuesta es `partial`.
4. **Servicio Arcadia** (`server/src/arcadia/service.js`): orquesta las fuentes, calcula los KPIs y el estado de cada monitor con los umbrales, y toma una muestra por minuto aunque no haya nadie viendo (como `startSampler` de Controller).
5. **Historial:** tabla `arcadia_samples` con las columnas de `ARCADIA.md`, retención de 720 h y la misma lectura agrupada por rango. Debe funcionar en PostgreSQL y en SQLite, siguiendo el patrón de `history.js`, `history-pg.js` y `history-db.js`.
6. **API genérica:** `GET /api/ecosystems/:id?range=1h|6h|24h|7d|30d`.
   - Para `arcadia`, la respuesta sigue el contrato de `ARCADIA.md`.
   - Para `controller`, responde lo mismo que hoy `/api/corte`.
   - **No retires `/api/corte` ni las variables `CORTE_*`** en esta fase. Quedan como alias, y su retiro será una tarea aparte con aprobación.
   - En `config/ecosystems.json`, `arcadia` pasa a `active`.
7. **Modo demo:** `server/src/demo-arcadia.js` con dos escenarios seleccionables (por ejemplo `?scenario=normal|incidente-0712`):
   - **normal:** unas 120/200 conexiones, todo en verde.
   - **incidente-0712:**
     - 187/200 conexiones (71 activas, 108 idle, 8 idle in transaction).
     - Sesión manual `unoconsulta` desde 180.1.3.125 con DBeaver (`Script-17.sql`) de 3 h 54 min.
     - 31 consultas `stockmovem0_...` con un máximo de 11 min y 25 consultas `pd.code ... stockMovementType` con un máximo de 29 min.
     - Reparto por nodo: 30 sesiones `cbos` de 180.1.7.35, 23 de 180.1.3.191 y 17 `aws` de 180.1.3.191.
     - Un nodo con priceBook caído (B3 crítico).
   - Las horas, relativas al momento actual.
8. **Alertas** en el encabezado: reglas de Arcadia en `web/src/alerts.js` (o en un `alerts-arcadia.js` que el encabezado combine), con los mismos niveles `critical`, `warning` e `info`. La tarjeta de Arcadia en **Resumen general** debe mostrar su estado y su número de alertas.
9. **Vista Monitoreo · Arcadia:** la estructura de 5 bloques de `ARCADIA.md`:
   1. Indicadores.
   2. Matriz nodo × servicio.
   3. Base de datos: reparto por aplicación y nodo, tabla de consultas largas y tabla de sesiones manuales.
   4. Historial.
   5. Exportar evidencia.

   Misma estética que la vista de Controller, reutilizando sus componentes y estilos donde se pueda. **Sin botones de acción**: nada de terminar sesiones ni reiniciar.
10. **Pruebas** con `node --test` en `server/test/`:
    - Clasificación de umbrales A1–A8 y B1–B4.
    - Error `53300` convertido en `saturated`.
    - Detección de sesión manual (por `application_name` y por IP).
    - Sondeo sin seguir redirecciones.
    - Escenario de demo `incidente-0712`, que debe producir exactamente las alertas críticas esperadas.
    - Historial en SQLite (y en PostgreSQL si está `HISTORY_TEST_DATABASE_URL`).
    - Contrato de `/api/ecosystems/arcadia`.
    - **Las 38 pruebas existentes deben seguir pasando.**
11. **Documentación:** actualiza `README.md` (variables y uso), `docs/ARQUITECTURA.md` (estado de la etapa C y archivos nuevos) y `docs/DESPLIEGUE.md` (variables de Arcadia y requisitos de red y de rol). Cambia `docs/ARCADIA.md` solo para marcar qué quedó implementado.

## Fuera de alcance (no lo hagas)

- Agente Linux (fase 1b), CloudWatch, RabbitMQ, ZooKeeper, backups o certificados (fase 2).
- Retirar `/api/corte` o `CORTE_*`, o renombrar `corte.js`.
- Cambiar el comportamiento, los umbrales o la vista de Controller.
- Cualquier escritura, `pg_terminate_backend`, `pg_cancel_backend`, `ALTER` o reinicio sobre sistemas de Arcadia. **Principio de solo lectura sin excepciones.**
- Dependencias nuevas, salvo que sean imprescindibles. `pg`, `express` y `react` ya están. Si crees que hace falta una, pregúntalo en un punto de control.

## Reglas de trabajo

- Rama nueva `arcadia-fase1`, con commits pequeños y mensajes en español.
- No subas `.env` ni secretos. No pongas IP públicas, contraseñas ni nombres de usuario reales en las pruebas, salvo los datos del escenario demo descritos arriba.
- Fechas: hora local de Guatemala sin `Z` para lo que viene de SQL; `generatedAt` en UTC con `Z`.
- La carpeta está sincronizada con Nextcloud. No uses SQLite fuera de desarrollo y no dejes archivos de `.runtime/` en commits.
- Antes de cada punto de control, ejecuta `npm test` y `npm run check`, y reporta el resultado.

## Puntos de control (detente y espera aprobación en cada uno)

**PC1: Plan** (antes de escribir código)
- Lista de archivos a crear o modificar, con una línea de propósito cada uno.
- Borrador de `config/arcadia.json`.
- Contrato JSON de `/api/ecosystems/arcadia`, con un ejemplo.
- Las SQL exactas de A1–A8.
- Dudas o contradicciones encontradas en la documentación.

**PC2: Backend**
- `config`, conector, sondeos, servicio, historial, API y demo funcionando, con sus pruebas.
- Muestra de la respuesta de `/api/ecosystems/arcadia?scenario=incidente-0712` en modo demo.
- Resultado de `npm test` y `npm run check`.

**PC3: Interfaz**
- Vista Monitoreo · Arcadia, alertas y tarjeta de resumen.
- Capturas o descripción de la vista en los dos escenarios de demo.
- Resultado de las pruebas.

**PC4: Cierre**
- Documentación actualizada.
- Resumen de lo hecho, de lo pendiente y de los riesgos.
- Pasos exactos para probar en modo `live` cuando existan el rol `monitor_ro` y el acceso de red. Esos pasos los ejecuta Rene, no el agente.

## Formato del reporte en cada punto de control

```
## PCn – <nombre>
Hecho: …
Archivos: …
Pruebas: npm test → X/Y ok · npm run check → ok/errores
Decisiones tomadas: …
Dudas / bloqueos: …
Siguiente: …
```

## Criterios de aceptación de la fase 1

- [ ] En demo `incidente-0712`, la campana muestra como **críticas**:
  - A1 (conexiones ≥ 85 %).
  - A2 (consulta de más de 15 min).
  - A3 (sesión manual de más de 15 min).
  - B3 (priceBook caído en un nodo).
- [ ] En demo `normal`, no hay alertas críticas ni advertencias.
- [ ] Si el conector recibe `53300`, el resultado es la alerta crítica "Conexiones agotadas" y no "Sin datos".
- [ ] Si se apaga una fuente (por ejemplo, la base de datos no alcanzable), las demás siguen funcionando y la respuesta es `partial`.
- [ ] Controller funciona exactamente igual que antes: `/api/corte`, la vista y las 38 pruebas.
- [ ] Ningún código ejecuta escrituras ni acciones sobre Arcadia.
- [ ] La documentación está actualizada y `.env.example` incluye las variables de Arcadia.
