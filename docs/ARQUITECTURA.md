# Arquitectura y hoja de ruta

Plataforma de monitoreo de solo lectura de Servicios Compartidos, agrupada por ecosistema.
Última actualización: 10 de diciembre de 2026.

## Contexto

La plataforma nació como dashboard de la migración de TerraController de KIO a Huawei. La migración concluyó con éxito y KIO ya no se expone. El proyecto pasa a ser el **centro de monitoreo** de los ecosistemas de Servicios Compartidos. La ficha "Corte" (que funcionaba muy bien para Controller) es ahora la pestaña **Monitoreo** del ecosistema Controller.

## Estado actual (etapa A completada)

Ecosistema único: **Controller (Huawei)**.

### Servidor (`server/src`, Express en ESM)
| Archivo | Responsabilidad |
|---|---|
| `index.js` | Arranque, `/api/health`, `/api/dashboard`, `/api/corte`, estáticos de `web/dist`, muestreo cada 60 s. Escucha en `HOST` (por defecto `127.0.0.1`) y `PORT` (3100). |
| `sql.js` | `configFor(prefix)` (lee `<PREFIX>_SQL_*`), `withPool`, clasificación y ocultamiento de errores, consultas de inventario por base (`queries`, `syncQueries`). |
| `dashboard.js` | Respuesta de `/api/dashboard`: estado, tablas y jobs de `TerraController` y `TerraControllerDataSync` en Huawei. |
| `corte.js` | Toda la lógica del monitor: consultas DMV (SQL001/SQL002), sondeos HTTP (NGINX, CPU, sitios IIS), cálculos (tx/s, sesiones, pools, zombies, bloqueos, esperas, HA), historial en `.runtime/`. |
| `history.js` | Elige el almacén del historial: PostgreSQL si hay `DATABASE_URL` o `PGHOST`; si no, SQLite. Interfaz asíncrona común `append/read/count/close`. |
| `history-pg.js` | Almacén PostgreSQL (`pg`): crea el esquema al arrancar, `INSERT … ON CONFLICT`, lectura agrupada por rango. |
| `auth.js`, `auth-http.js`, `users-store.js`, `cli-users.js`, `ecosystems.js` | Etapa B: doble factor, sesión, usuarios en PostgreSQL, CLI de usuarios y catálogo de ecosistemas (ver Hoja de ruta). |
| `history-db.js` | Almacén SQLite (`node:sqlite`, `.runtime/monitor.db`, solo desarrollo) y utilidades comunes (rangos, retención, agrupación). Esquema: tabla `samples(ecosystem, ts, tx, tx_main, tx_sync, ha_state, ha_health, ha_send_kb, ha_redo_kb)`, una fila por minuto, retención máxima de 720 h, lectura agrupada por rango. La columna `ecosystem` prepara la etapa B. |
| `demo-data.js`, `demo-corte.js` | Datos del modo `DASHBOARD_MODE=demo` (horas relativas al momento actual). |

Pruebas con `node --test` en `server/test/` (110 pruebas: `sql`, `corte`, `frontend`, `server-views`, `alerts`, `auth`, `history` y las de Arcadia `arcadia-*`).

### Web (`web/src`, React + Vite)
- `app-header.jsx`: encabezado único (logo, título formal, campana de alertas y notificaciones, usuario y cierre de sesión). `alerts.js`: reglas puras que derivan alertas y notificaciones de las respuestas de la API. `use-corte.js`: hook de `/api/corte` compartido entre el encabezado y la vista Monitoreo.
- `main.jsx`: pestañas **Monitoreo**, **Bases de datos**, **Tablas**, **Jobs** (ruta `#monitoreo`, `#resumen`, …).
- `corte-view.jsx`: vista Monitoreo (tema oscuro con alcance `.corte`): indicadores, escrituras de Huawei, nodos, flujo Sankey, mapa de calor, puertos, pools y actividad SQL.
- `corte-export.js`: exporta evidencia PNG (`evidencia-monitoreo-AAAAMMDD-HHMMSS.png`).
- `server-views.jsx`, `api.js`: tablas y utilidades del resumen.

### Contrato de `/api/dashboard`
```json
{ "generatedAt": "…Z", "mode": "live|demo", "status": "ok|partial|error", "warnings": [],
  "databases": [ { "database": "TerraController", "server": "SQL001", "status": "online|standby|offline|notcreated|disabled",
                    "databaseState": "ONLINE", "readOnly": false,
                    "tables": [{ "schema": "", "table": "", "rows": 0, "sizeGb": 0 }],
                    "jobs": [{ "name": "", "enabled": true }] } ] }
```
`/api/corte` conserva su contrato salvo: se eliminaron `window` (fases) y todo lo de KIO; se añadió `now`; `kpis.writes` es `{ huawei, huaweiByDb }`; `range` (1h, 6h, 24h, 7d o 30d, por `?range=`) y `history` son cubetas `{ t, samples, huawei, huaweiMax, huaweiMain, huaweiSync, haSendKb, haRedoKb, haHealth, haBadState }`.

## Cambios de la etapa A (8-dic-2026)

**Eliminado:** fuente KIO (`KIO_*`), variables `LOCAL_*`, dependencia `msnodesqlv8` y su `allowScripts`; retraso KIO→Huawei, cadena de logs y LSN, validación `DBA_Migracion`; ventana de corte (fases, `CORTE_WINDOW_START`, `CORTE_EVENTS`), "primera escritura en Huawei" y `corte-state.json`; el prompt de diseño de la migración (`docs/corte/`).

**Renombrado:** proyecto `terra-monitoring-platform`, título "Centro de monitoreo · Servicios Compartidos", encabezados y exportación de evidencia.

**Conservado a propósito:** los nombres internos `corte.js`, `/api/corte` y variables `CORTE_*`. Se reemplazan en la etapa B, por lo que renombrarlos ahora habría sido trabajo descartable y habría roto el `.env` existente sin beneficio.

**Acción para quien despliega:** las variables `KIO_*`, `LOCAL_*`, `CORTE_WINDOW_START` y `CORTE_EVENTS` del `.env` ya no se usan y pueden borrarse. Tras `git pull`, ejecutar `npm ci` (cambió el lockfile al retirar `msnodesqlv8`). El historial existente en `.runtime/corte-history.jsonl` sigue siendo válido (los puntos antiguos con `kio` se ignoran).

## Despliegue y base propia en PostgreSQL (8-dic-2026)

Decisión: la base propia de la plataforma es **PostgreSQL en contenedor Docker**, incluida en el despliegue (`docker-compose.yml`: `app` + `db`), para publicarla en un servidor local del segmento de la red empresa. Guía completa en [DESPLIEGUE.md](DESPLIEGUE.md).
- La base no se publica fuera de la red interna de Docker; la aplicación la alcanza con `PGHOST=db` y credenciales por variables `PG*` (la contraseña no se codifica en una URL).
- La tabla `samples` es idéntica en SQLite y PostgreSQL (`ts` en segundos, relojes de Guatemala como "UTC aparente"). El mismo conjunto de pruebas corre contra ambos almacenes (PostgreSQL con `HISTORY_TEST_DATABASE_URL`).
- La capa `corteResponse` sigue siendo pura: devuelve la muestra (`sample`) y el servicio la guarda y lee el historial por rango.
- PostgreSQL es también el destino de usuarios y doble factor en la etapa B (nuevas tablas con la columna `ecosystem` donde aplique).
- Probado: construcción de la imagen, arranque conjunto, conexión de la app a PostgreSQL con creación del esquema, `healthy` en ambos contenedores, y respaldo con `pg_dump`.

## Historial (8-dic-2026)

Pedido: hasta un mes de historial de **transacciones SQL** y **alta disponibilidad**, en una **base de datos propia**.
- Se eligió una base local propia para no escribir en los servidores monitoreados (siguen siendo de solo lectura) y no requerir infraestructura nueva. La misma base servirá para usuarios y doble factor en la etapa B.
- Una muestra por minuto (~43 000 filas al mes). Se limpia cada hora lo anterior a la retención.
- El archivo anterior `.runtime/corte-history.jsonl` ya no se usa y puede borrarse.
- Para respaldar el historial basta copiar `.runtime/monitor.db` (con la API detenida, o junto a sus archivos `-wal` y `-shm`).
- El almacén de despliegue es PostgreSQL (ver arriba); SQLite queda solo para desarrollo.

## Hoja de ruta

### Etapa B (implementada): ecosistemas por configuración + autenticación con doble factor
- **Ecosistemas:** `config/ecosystems.json` (id, nombre, descripción, `active`|`planned`), validado por `ecosystems.js` y expuesto en `GET /api/ecosystems`. La interfaz muestra una barra por ecosistema y un **Resumen general** con una tarjeta por ecosistema (`ecosystems-view.jsx`). Hoy solo `controller` tiene conector; los demás muestran "próximamente".
- **Autenticación** (`auth.js`, `auth-http.js`, `users-store.js`, `cli-users.js`), sin dependencias nuevas (`node:crypto`):
  - Contraseña (scrypt con sal, mínimo 12 caracteres) + TOTP RFC 6238 (SHA-1, 6 dígitos, ±1 paso, cada código sirve una sola vez).
  - Sesión: cookie `tc_session` firmada con HMAC-SHA256 (`AUTH_SESSION_SECRET`), `HttpOnly`, `SameSite=Strict`, `Secure` opcional; en cada petición se revalida contra la base que el usuario siga activo.
  - `createAuth().protect` exige sesión en toda `/api` salvo `health`, `session`, `login` y `logout`. Con `AUTH_ENABLED=false` no exige nada (modo etapa A).
  - Límite de 5 intentos fallidos por usuario+IP en 15 min (en memoria: se reinicia con la aplicación); mensaje de error único para no revelar qué usuarios existen; tablas `users` y `access_log` (90 días) en PostgreSQL.
  - Roles `viewer` y `admin`; `admin` ve `GET /api/admin/users` (usuarios y accesos, sin secretos). Las altas y cambios se hacen por `cli-users.js` en el servidor, a propósito: la interfaz web es de solo lectura.
- **Límites conocidos:** la sesión es sin estado (no se puede revocar una cookie copiada salvo desactivando al usuario); no hay códigos de recuperación (el administrador usa `reset-2fa`); no hay SSO/directorio corporativo; HTTP sin TLS salvo proxy.

**Cerrado con la etapa C (fase 1 de Arcadia):** API genérica por ecosistema (`GET /api/ecosystems/:id`) y archivo de configuración por ecosistema (`config/arcadia.json`). **Sigue pendiente:** retirar los alias `/api/corte` y `CORTE_*`; queda como tarea posterior con aprobación.

### Etapa C: nuevos ecosistemas
Se agregan como configuración + conectores, sin tocar los paneles existentes:
- **Arcadia (AWS): fase 1 implementada** (ver [ARCADIA.md](ARCADIA.md)). No hay RDS: PostgreSQL corre en EC2, así que se mide con un conector `pg` de solo lectura (A1–A8) más sondeos HTTP por nodo (B1–B4). Quedan para la fase 1b y 2: agente Linux, CloudWatch, RabbitMQ, ZooKeeper, respaldos y certificados.

  | Archivo | Responsabilidad |
  |---|---|
  | `config/arcadia.json` | Nodos, servicios (`enabled`), IP de la aplicación, rol del monitor y umbrales. Sin secretos. |
  | `server/src/arcadia/config.js` | Carga y valida el JSON (los nodos deben ser IP, nunca el balanceador); variables `ARCADIA_*`; advertencia de configuración inválida. |
  | `server/src/arcadia/pg.js` | Conexión persistente, SQL de A1–A8, reconexión con espera progresiva y error `53300` → A5. |
  | `server/src/arcadia/http.js` | Sondeos B1–B4 directo a cada nodo, sin seguir redirecciones. |
  | `server/src/arcadia/rules.js` | Reglas puras: umbrales, sesión manual, etiquetas de origen. |
  | `server/src/arcadia/response.js` | Arma la respuesta y la muestra del historial; función pura. |
  | `server/src/arcadia/service.js` | Orquesta las fuentes, comparte la consulta 15 s y toma una muestra por minuto. |
  | `server/src/arcadia/history.js` | Tabla `arcadia_samples` en PostgreSQL y SQLite (retención 720 h, máximo por cubeta). |
  | `server/src/arcadia/routes.js` | `GET /api/ecosystems/:id` y manejador de Arcadia. |
  | `server/src/demo-arcadia.js` | Demo: escenarios `normal` e `incidente-0712`, que pasan por las mismas reglas. |
  | `web/src/arcadia-view.jsx`, `alerts-arcadia.js`, `use-ecosystem.js` | Vista Monitoreo · Arcadia, alertas y hook genérico. |
  | `ops/arcadia-pg-monitor-role.sql` | Rol `monitor_ro` listo para ejecutar en DB_A. |

  Decisiones: A1 se calcula sobre el cupo usable (`max_connections` − `superuser_reserved_connections`); A2 y el indicador de consulta más larga miden solo la aplicación (las sesiones manuales se ven aparte en A3); el historial guarda el máximo de cada cubeta.
- **PostgreSQL**: conector con `pg`, consultas a `pg_stat_activity`, `pg_stat_replication`, bloqueos y tamaño de bases.
- **Oracle**: conector con `oracledb` (modo thin), vistas `V$SESSION`, `V$SYSTEM_EVENT`, espacio de tablespaces.
Cada conector expone el mismo contrato de panel (sesiones, esperas, replicación, nodos) para reutilizar la interfaz. Principio invariable: **solo lectura**, cuentas con privilegios mínimos.

## Principios
- Solo lectura: SELECT/DMV/vistas de sistema y GET HTTP. Nada de backups, restores, KILL ni escrituras.
- Cada fuente es independiente: si una falla, su sección dice "Sin datos" y la respuesta es `partial`.
- Fechas SQL en hora local de Guatemala, sin `Z`; `generatedAt` en UTC con `Z`.
- Sin cuentas `sysadmin`; `.env` nunca se publica.
