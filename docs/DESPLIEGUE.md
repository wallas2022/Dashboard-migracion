# Despliegue en servidor local (Docker + PostgreSQL)

Publica la plataforma de monitoreo en un servidor dentro del segmento de la red empresa. Se despliegan dos contenedores con `docker-compose.yml`:

| Contenedor | Imagen | Función | Se publica |
|---|---|---|---|
| `app` | `terra-monitor` (se compila desde el `Dockerfile`) | API + interfaz web en el puerto 3100 | Sí, en `APP_BIND_ADDRESS:APP_PORT` |
| `db` | `postgres:16-alpine` | Base de datos propia: historial de un mes y, más adelante, usuarios y doble factor | **No**: solo accesible desde `app` por la red interna de Docker |

Los datos de PostgreSQL viven en el volumen `pgdata` y sobreviven a reinicios y actualizaciones.

## Requisitos del servidor
- Linux (o Windows Server) con **Docker Engine 24 o superior** y el plugin **Docker Compose v2** (`docker compose version`).
- Dirección IP fija dentro del segmento de la red empresa y 2 GB de RAM libres como mínimo.
- Salida de red hacia lo que se monitorea: SQL001/SQL002 (puerto 1433), el balanceador (80/443/8081) y los nodos WEB (9100). Estos permisos son los mismos que ya necesita la plataforma fuera de Docker. Para Arcadia, ver la sección "Ecosistema Arcadia (AWS)".
- Cuentas de solo lectura en SQL Server (nunca `sysadmin`); ver el README.

## Primer despliegue
1. Copie el proyecto al servidor (o clone el repositorio) y entre a la carpeta.
2. Cree el archivo de entorno: `cp .env.example .env` y edítelo:
   - `DASHBOARD_MODE=live`, `HUAWEI_ENABLED=true`, `HUAWEI2_ENABLED=true` y las credenciales `HUAWEI_SQL_*` / `HUAWEI2_SQL_*` de las cuentas de solo lectura.
   - `POSTGRES_PASSWORD`: contraseña larga y única para la base propia (`POSTGRES_DB` y `POSTGRES_USER` pueden quedar por defecto).
   - `APP_BIND_ADDRESS`: la IP del servidor en el segmento de la red empresa (por defecto `127.0.0.1`, solo local). `APP_PORT` es el puerto publicado (3100).
   - Proteja el archivo: `chmod 600 .env`. **No lo suba a Git.**
3. Levante todo: `docker compose up -d --build`
4. Compruebe: `docker compose ps` (ambos `healthy`) y abra `http://<IP-del-servidor>:3100`. En `GET /api/corte` el campo `historyStore` debe decir `postgres`.

> **Importante, `$` en valores del `.env`:** Docker Compose interpreta `$NOMBRE` dentro de los valores como una variable. Si una contraseña contiene `$`, escríbala como `$$` (por ejemplo `abc$$def`). Si ve el aviso `The "X" variable is not set`, es este caso.

## Seguridad (léalo antes de publicar)
- **Autenticación:** active el doble factor (sección siguiente). Sin `AUTH_ENABLED=true` la plataforma no pide sesión: publique solo en la IP del servidor y limite con firewall los equipos que pueden abrir el puerto 3100.
- Aun con 2FA, limite el puerto 3100 por firewall a las estaciones de operación. El tráfico es HTTP: las contraseñas y la cookie viajan sin cifrar dentro de la red; para cifrarlas use un proxy con TLS y entonces `AUTH_COOKIE_SECURE=true`.
- PostgreSQL no tiene puertos publicados. No agregue una sección `ports` al servicio `db`.
- El tráfico es HTTP. Para cifrarlo, coloque un proxy inverso con TLS delante (NGINX, Caddy o Traefik) y deje `APP_BIND_ADDRESS=127.0.0.1`.
- Los contenedores corren con el usuario sin privilegios `node` (aplicación). La cuenta de SQL Server sigue siendo de solo lectura.

## Autenticación con doble factor
1. En el `.env` del servidor: `AUTH_ENABLED=true` y `AUTH_SESSION_SECRET=` con el resultado de `openssl rand -hex 32` (solo letras y números, sin signo de dólar).
2. Recree la aplicación: `docker compose up -d --force-recreate app` (crea las tablas `users` y `access_log` en PostgreSQL).
3. Cree el primer administrador: `docker compose exec app node server/src/cli-users.js add <usuario> admin`. Muestra la contraseña inicial y un **código QR** en la terminal (ventana ancha, fuente con bloques). Escanéelo con Microsoft Authenticator ("+" → Otra cuenta), Google Authenticator ("+" → Escanear código QR) u Oracle Mobile Authenticator (Agregar cuenta → Escanear): es el mismo QR TOTP estándar. Si el QR no se ve, la guía imprime también la clave para "introducir manualmente" (tipo basado en tiempo). Todo se muestra una sola vez.
4. Cree el resto: `... add <usuario> viewer`. Si alguien pierde el teléfono: `... reset-2fa <usuario>`. Para bajas: `... disable <usuario>` (su sesión deja de valer de inmediato).
5. Entre en `http://<IP>:3100`: usuario, contraseña y código de 6 dígitos. La hora del servidor debe estar sincronizada (NTP): el código depende del reloj.

Notas: la sesión es una cookie firmada de 8 h; "Cerrar sesión" la borra del navegador, pero una cookie copiada seguiría válida hasta vencer o hasta desactivar al usuario. Los accesos y fallos quedan en `access_log` (90 días) y se ven en la pestaña Accesos.

## Ecosistema Arcadia (AWS)

Arcadia se monitorea desde el mismo servidor, solo con lectura. Nodos, servicios y umbrales están en `config/arcadia.json`; en el `.env` solo van los secretos. El despliegue es por pasos **reversibles**: cada uno se valida antes de seguir, y el último paso del apartado "Reversa" deja el monitor exactamente como estaba (el Controller no se toca).

**Paso 1 — Red.** Enviar a NAVEGA [docs/ARCADIA_SOLICITUD_NAVEGA.md](ARCADIA_SOLICITUD_NAVEGA.md) (completar `<IP_MONITOR>`). Sin esto el monitor no llega ni a la base ni a los nodos.

**Paso 2a — Rol en DB_A (local, por socket).** Un DBA, en el propio servidor DB_A:
```
sudo -u postgres /opt/pgsql/bin/psql -d postgres -v pwd='<contraseña>' -f arcadia-pg-monitor-role.sql
```
([ops/arcadia-pg-monitor-role.sql](../ops/arcadia-pg-monitor-role.sql): crea `monitor_ro` con `pg_monitor`, 2 conexiones, `statement_timeout` de 5 s y solo lectura; se puede repetir.) Luego agregar en `/opt/pgsql/data/pg_hba.conf`:
```
host    postgres    monitor_ro    <IP_MONITOR>/32    scram-sha-256
```
La línea de `monitor_ro` debe ir **antes** de cualquier regla más general que también la alcance (PostgreSQL aplica la primera que coincide). Después: `SELECT pg_reload_conf();`

**Paso 2b — Solo PostgreSQL (sin sondeos HTTP).** En el `.env` del monitor: `DASHBOARD_MODE=live`, `ARCADIA_ENABLED=true`, `ARCADIA_HTTP_ENABLED=false`, `ARCADIA_PG_HOST=180.1.4.176`, `ARCADIA_PG_PORT=5432`, `ARCADIA_PG_USER=monitor_ro`, `ARCADIA_PG_PASSWORD=<la del script>` (si contiene `$`, escríbala `$$`), `ARCADIA_PG_DATABASE=postgres`. Después `docker compose up -d` (la tabla `arcadia_samples` se crea sola). La matriz de nodos muestra "Sondeos HTTP desactivados" y no se envía ninguna petición a los nodos. Con la mitad HTTP apagada, la ficha queda en estado `partial` con esa advertencia: es lo esperado.

**Paso 2c — Validar A1 y A8 contra la base, en el mismo minuto.** En DB_A:
```
SELECT usename, datname, state, count(*) FROM pg_stat_activity WHERE backend_type='client backend' GROUP BY 1,2,3;
```
Comparar con la vista Arcadia: el total de sesiones de A1 y las filas de A8 ("usuario · base") deben coincidir (la sesión de `monitor_ro` se excluye de la vista; la consulta la incluye, así que puede diferir en 1). Si no cuadra, no pasar al paso siguiente.

**Paso 2d — Activar los sondeos HTTP.** `ARCADIA_HTTP_ENABLED=true` (o quitar la línea) y `docker compose up -d`. Validar la matriz nodo × servicio (códigos esperados en `config/arcadia.json`; 85 está desactivado) y `GET /api/ecosystems/arcadia`: `"mode": "live"`, `"status": "ok"`. Si sale `partial`, la advertencia dice qué fuente falló.

**Reversa.** `ARCADIA_ENABLED=false` en el `.env` y `docker compose up -d`: Arcadia deja de consultarse y el Controller queda intacto. Opcional, en DB_A: `DROP ROLE monitor_ro;` y quitar la línea de `pg_hba.conf` (+ `SELECT pg_reload_conf();`). Para dejar solo PostgreSQL, volver a `ARCADIA_HTTP_ENABLED=false`.

El monitor mantiene una sola conexión abierta a PostgreSQL (`application_name = terra-monitor`). Si la base se satura y la conexión se pierde, el error `53300` se muestra como alerta crítica "Conexiones agotadas". La hora se muestra en America/Guatemala.

## Operación diaria
| Tarea | Comando |
|---|---|
| Estado | `docker compose ps` |
| Logs de la aplicación | `docker compose logs -f app` |
| Reiniciar | `docker compose restart app` |
| Detener / iniciar | `docker compose stop` / `docker compose start` |
| Cambió el `.env` | `docker compose up -d` (recrea `app` con los valores nuevos) |

## Actualizar a una versión nueva
```
git pull
docker compose up -d --build
```
La base se conserva (volumen `pgdata`) y la tabla se crea o ajusta sola al arrancar (`CREATE TABLE IF NOT EXISTS`). Si la aplicación arranca antes que la base, reintenta cada 30 s sin afectar el monitoreo.

## Respaldo y restauración de la base propia
Respaldo (genera un archivo SQL):
```
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' > respaldo-$(date +%Y%m%d).sql
```
Restauración en una base vacía:
```
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" "$POSTGRES_DB"' < respaldo-AAAAMMDD.sql
```
Recomendación: programar el respaldo diario (cron o Programador de tareas) y guardarlo fuera del servidor. Mientras la plataforma solo guarda historial de métricas, perder la base no afecta el monitoreo en vivo: solo se pierde el historial.

## Retención y tamaño
Una muestra por minuto (~43 000 filas al mes, menos de 10 MB). Lo anterior a `CORTE_HISTORY_HOURS` (máximo 720 h) se elimina automáticamente cada hora.

## Desarrollo sin Docker
Si no se define `DATABASE_URL` ni `PGHOST`, el historial usa SQLite local (`.runtime/monitor.db`, Node 22.13+). No lo use en el servidor: en carpetas sincronizadas (Nextcloud, OneDrive) SQLite puede corromperse.

## Pruebas contra PostgreSQL
```
docker run -d --name pgtest -e POSTGRES_PASSWORD=pgtest -e POSTGRES_DB=t -p 55432:5432 postgres:16-alpine
HISTORY_TEST_DATABASE_URL=postgres://postgres:pgtest@127.0.0.1:55432/t npm test
docker rm -f pgtest
```
Sin `HISTORY_TEST_DATABASE_URL`, las pruebas de PostgreSQL se omiten y solo corren las de SQLite.
