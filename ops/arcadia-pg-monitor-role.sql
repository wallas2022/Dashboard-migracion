-- Rol de solo lectura del monitor de Arcadia en DB_A (PostgreSQL 15.10). Al estilo de ops/sql-permisos-dashboard.sql.
-- Lo ejecuta un DBA (Rene) en el propio servidor DB_A, por socket local, como el usuario del sistema postgres:
--
--   sudo -u postgres /opt/pgsql/bin/psql -d postgres -v pwd='<contraseña larga y única>' -f arcadia-pg-monitor-role.sql
--
-- La contraseña entra por la variable de psql :pwd (no queda en el archivo). Es la misma que va en ARCADIA_PG_PASSWORD del .env del monitor.
-- El script se puede repetir: si el rol ya existe, solo actualiza contraseña y límites.
-- No otorga escritura, superusuario, replicación ni pg_signal_backend (el monitor no puede terminar ni cancelar sesiones).
\set ON_ERROR_STOP on

-- 0) Datos del servidor que usa el monitor (anótelos: A1 calcula el % sobre max_connections - superuser_reserved_connections)
SHOW server_version;                    -- esperado: 15.10
SHOW max_connections;                   -- esperado: 200
SHOW superuser_reserved_connections;    -- por defecto 3
SHOW password_encryption;               -- debe ser scram-sha-256 (la regla de pg_hba de abajo lo exige)

-- 1) Rol de login con 2 conexiones como máximo: una persistente (la que conserva su cupo cuando la base se satura)
--    y una de margen para que la reconexión no choque con la anterior que aún se está cerrando.
SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'monitor_ro')
            THEN format('ALTER ROLE monitor_ro WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L CONNECTION LIMIT 2', :'pwd')
            ELSE format('CREATE ROLE monitor_ro WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L CONNECTION LIMIT 2', :'pwd')
       END \gexec

-- 2) Ver todas las sesiones, sus consultas y las estadísticas (pg_stat_activity, pg_stat_replication) sin ser superusuario
GRANT pg_monitor TO monitor_ro;

-- 3) Límites propios del rol (el monitor además los fija al conectar)
ALTER ROLE monitor_ro SET statement_timeout = '5s';
ALTER ROLE monitor_ro SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE monitor_ro SET default_transaction_read_only = on;

-- 4) pg_hba.conf de DB_A: /opt/pgsql/data/pg_hba.conf (lo edita el DBA a mano; permitir SOLO la IP del servidor del monitor).
--    PostgreSQL usa la PRIMERA regla que coincide: estas líneas van ANTES de cualquier regla más general que también
--    las alcance (por ejemplo una de 180.1.0.0/16 o "all"); si quedan después, nunca se aplican.
--      host    postgres        monitor_ro    <IP_MONITOR>/32    scram-sha-256
--      host    arcadia_cbos    monitor_ro    <IP_MONITOR>/32    scram-sha-256     -- solo si ARCADIA_PG_DATABASE=arcadia_cbos
--    Recuerde que el Security Group SG_DB_GrupTe también debe abrir el 5432 a esa IP (solicitud a NAVEGA).
--    Después de editar el archivo:
SELECT pg_reload_conf();

-- 5) Verificación como DBA
SELECT rolname, rolcanlogin, rolsuper, rolreplication, rolconnlimit, rolconfig FROM pg_roles WHERE rolname = 'monitor_ro';
SELECT pg_has_role('monitor_ro', 'pg_monitor', 'member')        AS es_pg_monitor,        -- debe ser true
       pg_has_role('monitor_ro', 'pg_signal_backend', 'member') AS puede_terminar_sesiones; -- debe ser false

-- 6) Verificación como el propio monitor (desde el servidor del monitor, con la contraseña real):
--      psql "host=180.1.4.176 dbname=postgres user=monitor_ro" y pegue lo siguiente:
--
--      SELECT current_user, current_setting('statement_timeout') AS timeout, current_setting('default_transaction_read_only') AS solo_lectura;   -- monitor_ro | 5s | on
--      SELECT count(*) FILTER (WHERE query = '<insufficient privilege>') AS sin_permiso, count(*) AS sesiones FROM pg_stat_activity;             -- sin_permiso debe ser 0
--      SELECT application_name, state, replay_lag FROM pg_stat_replication;                                                                      -- 1 fila (DB_B) en streaming
--      SELECT current_setting('max_connections')::int - current_setting('superuser_reserved_connections')::int AS cupo_usable;                   -- 197
--      CREATE TABLE prueba_monitor (a int);                                                                                                      -- debe FALLAR (solo lectura)

-- Retirar el acceso (no ejecutar salvo baja del monitor):
--   REVOKE pg_monitor FROM monitor_ro;  DROP ROLE monitor_ro;
