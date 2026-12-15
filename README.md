# Centro de monitoreo · Servicios Compartidos

Plataforma local de monitoreo de solo lectura, agrupada por ecosistema. Hoy incluye los ecosistemas **Controller** (Huawei: SQL001/SQL002, balanceador NGINX y nodos WEB) y **Arcadia** (AWS: PostgreSQL y Tomcats por nodo; fase 1). Está previsto sumar PostgreSQL y Oracle.

**Despliegue en servidor (Docker + PostgreSQL): [docs/DESPLIEGUE.md](docs/DESPLIEGUE.md).** Arquitectura, cambios y hoja de ruta (ecosistemas, doble factor, Arcadia/PostgreSQL/Oracle): [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md).

## Inicio rápido

1. Instale Node.js 22.13 o superior (necesario para `node:sqlite`, que guarda el historial).
2. Copie `.env.example` como `.env` y mantenga `DASHBOARD_MODE=demo` para la primera ejecución.
3. Ejecute `npm ci` y luego `npm run dev`. Abra `http://localhost:5174`.
4. Para datos reales: cuenta SQL de solo lectura, `HUAWEI_ENABLED=true`, `DASHBOARD_MODE=live` y reinicie la API. `server/.env` no se carga; use el `.env` de la raíz.
5. Para publicar en un servidor use Docker: `docker compose up -d --build` (aplicación + PostgreSQL), ver [docs/DESPLIEGUE.md](docs/DESPLIEGUE.md). Sin Docker, use `npm run build` y luego `npm start` (todo en `http://localhost:3100`). La API escucha en `127.0.0.1` salvo que se defina `HOST`.

`npm test` ejecuta las pruebas y `npm run check` valida la sintaxis. `/api/health` comprueba el proceso.

**Seguridad:** active la autenticación con doble factor (`AUTH_ENABLED=true`, ver más abajo); sin ella el dashboard no pide sesión y debe restringirse por firewall o proxy. No publique `.env` ni use cuentas `sysadmin`.

## Encabezado, alertas y sesión

Todas las pestañas comparten un encabezado con el logo de Servicios Compartidos, el título "Centro de Monitoreo de Infraestructura Tecnológica", el modo (en vivo o demostración), la hora de la última actualización y el botón Actualizar.
- **Campana de alertas y notificaciones:** el contador suma las alertas activas (críticas y advertencias). Se calculan en el navegador (`web/src/alerts.js`) a partir de `/api/corte` y `/api/dashboard`: bases que no están ONLINE, nodos sin respuesta, alta disponibilidad no saludable o sin sincronizar, errores 5xx, pools de conexiones sobre el umbral, sesiones zombie, cadenas de bloqueo, cola de CPU sostenida y fuentes sin datos. Las **notificaciones** son informativas y no cuentan como alertas (modo demostración, historial desactivado, base aún no creada).
- **Cerrar sesión:** el botón y el usuario (con su rol) aparecen cuando `GET /api/session` responde `{ "authRequired": true, "user": "…" }`; el botón llama a `POST /api/logout`. Con `AUTH_ENABLED=false` no se muestran.

## Ecosistemas y autenticación (etapa B)

- **Ecosistemas:** `config/ecosystems.json` lista los ecosistemas (`controller` y `arcadia` activos; `postgresql` y `oracle` como "próximamente"). La barra bajo el encabezado cambia de ecosistema; **Resumen general** muestra una tarjeta por ecosistema con su estado y alertas. API: `GET /api/ecosystems`.
- **Doble factor:** con `AUTH_ENABLED=true` (requiere PostgreSQL y `AUTH_SESSION_SECRET` de 32+ caracteres) toda la API exige sesión. El inicio de sesión pide usuario, contraseña y el código de 6 dígitos de una aplicación autenticadora (Google/Microsoft Authenticator, Authy). Contraseñas con scrypt, cookie `HttpOnly` + `SameSite=Strict`, sesión de 8 h (`AUTH_SESSION_HOURS`), bloqueo de 15 min tras 5 intentos fallidos y código TOTP de un solo uso.
- **Roles:** `viewer` (lector: todo el monitoreo) y `admin` (además la pestaña **Accesos** con usuarios y últimos accesos, en solo lectura).
- **Usuarios** (en el servidor): `docker compose exec app node server/src/cli-users.js add <usuario> <viewer|admin>` muestra la contraseña inicial y un **código QR** (Microsoft, Google u Oracle Mobile Authenticator; clave manual de respaldo) **una sola vez**. Otros comandos: `passwd`, `reset-2fa`, `role`, `disable`, `enable`, `list`.

## Pestañas

Las pestañas siguientes son las de **Controller**; la ficha **Arcadia** tiene una sola vista de monitoreo (ver más abajo).

- **Monitoreo**: centro de monitoreo en tiempo real del ecosistema (detalle abajo). Consulta `GET /api/corte?range=1h|6h|24h|7d|30d` cada 60 s.
- **Bases de datos / Tablas / Jobs**: estado, inventario de tablas y jobs de `TerraController` y `TerraControllerDataSync` en Huawei (`GET /api/dashboard`). Si una base no existe se muestra "No creada" sin alertas; si una consulta falla se conservan los datos disponibles y se muestra una advertencia (`ok`, `partial` o `error`).

Las fechas SQL son relojes locales de Guatemala sin zona, publicadas como `yyyy-MM-dd HH:mm:ss.SSS`; `generatedAt` es UTC con `Z`.

## Monitoreo del ecosistema Controller

Solo lee: SELECT sobre DMV y GET HTTP; nada de backups, restores ni KILL. Cada fuente es independiente: si una falla, su sección muestra "Sin datos", la respuesta es `partial` y se agrega una advertencia.

### Variables
Todas están en `.env.example`. `HUAWEI_*` (SQL001) y `HUAWEI2_*` (SQL002, base `master`) se activan con `HUAWEI_ENABLED` / `HUAWEI2_ENABLED`; el resto son los nodos, sitios y umbrales (incluida la alerta de "nodo sin respuesta": `CORTE_NORESPONSE_MIN_REQ` y `CORTE_NORESPONSE_MINUTES`; un nodo solo se marca si antes atendía esa aplicación, la aplicación mantiene tráfico y el nodo lleva varios minutos seguidos sin recibir nada) (`CORTE_*`, nombre heredado que se reemplazará al introducir los ecosistemas).

### Permisos del login de monitoreo (en SQL001 y SQL002; sin sysadmin)
Script completo, incluido el acceso a cada base de datos: [ops/sql-permisos-dashboard.sql](ops/sql-permisos-dashboard.sql). Si falta el acceso a una base, las pestañas muestran "Sin permiso" (advertencia) en lugar de dar la base por caída.
```sql
GRANT VIEW SERVER STATE TO [dashboard_reader];     -- DMV de sesiones, esperas, schedulers, contadores, HADR, ring buffers
GRANT VIEW ANY DEFINITION TO [dashboard_reader];   -- sys.availability_replicas, sys.tcp_endpoints, sys.databases
```
Todos los lotes empiezan con `SET LOCK_TIMEOUT 5000; SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;` y excluyen `@@SPID` y el `program_name` del monitor (`CORTE_MONITOR_APP`, que se envía como `Application Name`).

### NGINX del balanceador 10.22.0.18
Configuración lista para copiar: [ops/nginx-monitor.conf](ops/nginx-monitor.conf). Un `HTTP 403` significa que NGINX responde pero la IP del monitor no está en su lista `allow`.
```nginx
log_format corte '$time_iso8601 $upstream_addr $status $upstream_response_time "$host" "$request_uri" $remote_addr';
access_log /var/log/nginx/corte_access.log corte;

location /nginx_status { stub_status; allow <IP del monitor>; deny all; }
# Sirve las últimas líneas del log al monitor (solo desde la IP del monitor):
location = /corte_access.log { alias /var/log/nginx/corte_access.log; allow <IP del monitor>; deny all; }
```
`$upstream_addr` es `IP:puerto`; el puerto identifica la aplicación. El monitor agrega por minuto (último minuto completo; 15 minutos de mapa de calor). Cuando un nodo no recibe tráfico de una aplicación que sí lo tuvo en el minuto, el flujo muestra una línea roja discontinua "sin respuesta".

### CPU de WEB y del balanceador
Agente listo para instalar en los nodos Windows: [ops/cpu-agent.ps1](ops/cpu-agent.ps1) (`-Port 8095 -AllowedIp <IP del monitor>`). `ECONNREFUSED` significa que el agente no está corriendo en ese nodo o su puerto está bloqueado.

**Accesos directos a los nodos.** El mismo agente responde en `/origen/` las peticiones por IP de origen de los últimos minutos (campo `c-ip` de los logs de IIS, solo puertos de aplicación; parámetros `-LogRoot`, `-Ports`, `-WindowMin`). Se declara con `CORTE_ORIGIN_URLS=WEB01=http://IP:8095/origen/,WEB02=...` y se usa el mismo token (`CORTE_CPU_API_KEYS`). Lo legítimo es el balanceador (`CORTE_BALANCER_HOST`) y las IP de `CORTE_ORIGIN_ALLOWED` (el monitor); cualquier otra IP se marca como "directo" en la tarjeta del nodo y genera una alerta crítica en la campana. Complemento recomendado, aparte del monitoreo: en el firewall de Windows de cada nodo, permitir los puertos de aplicación solo desde el balanceador y el monitor.
Cada nodo publica su CPU por HTTP (solo lectura) y se declara en `CORTE_CPU_URLS=Balanceador=http://IP:9100/cpu,WEB01=...,WEB02=...`. La respuesta debe ser `{"cpu": 38.5}` (o solo el número, 0 a 100). En Windows (WEB01/WEB02) basta un script PowerShell con `HttpListener` que lea `Win32_PerfFormattedData_PerfOS_Processor` (`_Total`); en el servidor Linux del balanceador, un script Python que lea `/proc/stat`. Abra el puerto elegido solo para la IP del monitor. Si un nodo no responde, muestra "Sin datos" y aparece la advertencia `CPU_<nodo>`. Si el endpoint exige el encabezado `X-Api-Key` (solo GET), declare el token en el `.env`: `CORTE_CPU_API_KEYS=WEB02=<token>` (por nodo) o `CORTE_CPU_API_KEY=<token>` (común); un HTTP 401 indica que falta o no coincide.

### Cálculos y persistencia
- tx/s: diferencia de `Write Transactions/sec` (acumulado) contra la lectura anterior entre los segundos transcurridos. La primera lectura, o un contador que baja, da "Sin datos". Se suman TerraController y TerraControllerDataSync.
- Historial: una muestra por minuto en la **base de datos propia** de la plataforma (PostgreSQL en el despliegue con Docker; SQLite local, `.runtime/monitor.db`, solo para desarrollo sin Docker), con las transacciones SQL (tx/s total y por base) y la alta disponibilidad (salud, estado, cola de envío y de redo). Retención máxima de un mes (`CORTE_HISTORY_HOURS`, 720 h por defecto y tope). Se guarda también con la pestaña cerrada (muestreo del servidor en modo `live`), así que la API debe permanecer corriendo. La interfaz permite ver 1 h, 6 h, 24 h, 7 días o 30 días; el servidor agrupa el rango en hasta 360 puntos conservando promedio y máximo, y las zonas no saludables de HA no se pierden al agrupar. El modo SQLite requiere Node 22.13 o superior (`node:sqlite`); con PostgreSQL no hace falta. Sin ninguna de las dos bases el monitoreo funciona pero sin historial.
- Estados de sesión son excluyentes: zombie = sleeping con `open_transaction_count > 0` e inactiva más de 60 s (no se cuenta además como sleeping); runnable cuenta como running en el pool. El Max Pool Size se compara contra el total de sesiones de la aplicación.
- Las sesiones zombie solo se muestran; no hay botón para matarlas.

### Cómo probarlo
1. `npm test` y `npm run check`.
2. Demo: `DASHBOARD_MODE=demo`, `npm run dev`, abrir `http://localhost:5174/#monitoreo`.
3. En vivo: `DASHBOARD_MODE=live`, `HUAWEI_ENABLED=true` / `HUAWEI2_ENABLED=true`, otorgar los permisos anteriores y reiniciar la API.
4. **Exportar evidencia** descarga `evidencia-monitoreo-AAAAMMDD-HHMMSS.png` con fecha y hora del estado actual.

## Monitoreo del ecosistema Arcadia (etapa C, fase 1)

Solo lectura: `SELECT`/`SHOW` sobre vistas de sistema de PostgreSQL y GET HTTP; nada de `pg_terminate_backend`, reinicios ni escrituras, y la vista no tiene botones de acción. Diseño y umbrales: [docs/ARCADIA.md](docs/ARCADIA.md).

- **Qué mide:** A1–A8 en PostgreSQL (conexiones sobre el cupo usable, consultas largas de la aplicación, sesiones manuales, transacciones abiertas, conexiones agotadas, bloqueos, réplica, reparto por rol y superusuarios) y B1–B4 por nodo (servicios web, CAS, priceBook), directo al nodo y puerto del Tomcat, **sin pasar por el balanceador**.
- **Configuración:** `config/arcadia.json` (nodos, servicios con `enabled`, IP de la aplicación, umbrales; sin secretos). Si el archivo no es válido, Arcadia se desactiva con una advertencia visible (`/api/ecosystems` y la campana) y Controller sigue funcionando.
- **Variables del `.env`** (secretos): `ARCADIA_ENABLED` (`true` para activar en modo live), `ARCADIA_PG_HOST`, `ARCADIA_PG_PORT`, `ARCADIA_PG_USER`, `ARCADIA_PG_PASSWORD`, `ARCADIA_PG_DATABASE` (`postgres` o `arcadia_cbos`) y, opcional, `ARCADIA_HTTP_ENABLED` (`false` apaga los sondeos HTTP y deja solo PostgreSQL; por defecto `true`), `ARCADIA_HISTORY_HOURS` (máximo 720). El rol `monitor_ro` se crea con [ops/arcadia-pg-monitor-role.sql](ops/arcadia-pg-monitor-role.sql).
- **API:** `GET /api/ecosystems/arcadia?range=1h|6h|24h|7d|30d` (misma protección de sesión que el resto). `GET /api/ecosystems/controller` responde lo mismo que `/api/corte`, que sigue existiendo como alias junto con las variables `CORTE_*`.
- **Fuentes independientes:** si PostgreSQL no responde, esa sección dice "Sin datos" y la respuesta es `partial`; los sondeos HTTP siguen. La excepción es A5: un error `53300` (*too many clients*) al conectar **es** el dato y genera la alerta crítica "Conexiones agotadas en PostgreSQL".
- **Una conexión persistente** (pool `min 1`, `max 1`, sin cierre por inactividad, `application_name = terra-monitor`), con reconexión de 1 s hasta 60 s. Cada consulta corre con `statement_timeout` de 5 s y la sesión en solo lectura.
- **Historial:** tabla `arcadia_samples`, una muestra por minuto aunque nadie mire la pantalla, 720 h de retención, mismo almacén que Controller (PostgreSQL en el despliegue; SQLite solo en desarrollo). Cada cubeta del historial guarda el máximo.
- **Demo:** con `DASHBOARD_MODE=demo` la vista trae un selector de escenario (`normal` e `incidente-0712`, el del 07/12/2026). También se abre con `http://localhost:5174/?eco=arcadia&scenario=incidente-0712`. En modo live se ignora `?scenario=`.
- **Alertas:** reglas en `web/src/alerts-arcadia.js`; la campana junta las de todos los ecosistemas y cada tarjeta del Resumen general usa solo las suyas.

### Cómo probarlo
1. `npm test` y `npm run check` (las pruebas de historial en PostgreSQL requieren `HISTORY_TEST_DATABASE_URL`, ver [docs/DESPLIEGUE.md](docs/DESPLIEGUE.md)).
2. Demo: `DASHBOARD_MODE=demo`, `npm run dev`, abrir `http://localhost:5174/?eco=arcadia&scenario=incidente-0712` y alternar el escenario `normal`.
3. En vivo: crear `monitor_ro` con [ops/arcadia-pg-monitor-role.sql](ops/arcadia-pg-monitor-role.sql), abrir la red, completar las variables `ARCADIA_*`, `DASHBOARD_MODE=live` y reiniciar la API.
