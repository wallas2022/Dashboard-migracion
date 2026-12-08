-- Permisos de solo lectura para la cuenta de monitoreo (db_dashboard en producción; en QA se llama dashboard_reader: reemplazar el nombre) en SQL Server.
-- Ejecutar con un DBA en SQL001 (primaria). Si las bases están en un grupo de disponibilidad, el usuario de base de datos
-- se replica solo a SQL002; el LOGIN (nivel servidor) debe existir con el mismo SID en ambas réplicas.
-- No otorga escritura ni sysadmin.

-- 1) Nivel servidor (DMV de sesiones, esperas, contadores, HADR)
USE [master];
GRANT VIEW SERVER STATE TO [db_dashboard];
GRANT VIEW ANY DEFINITION TO [db_dashboard];

-- 2) Nivel base de datos: permite que el login entre a la base y lea el inventario (tablas, filas, tamaño)
--    Error que se corrige: "The server principal "db_dashboard" is not able to access the database ... under the current security context"
USE [TerraController];
IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'db_dashboard')
    CREATE USER [db_dashboard] FOR LOGIN [db_dashboard];
GRANT VIEW DATABASE STATE TO [db_dashboard];
GRANT VIEW DEFINITION TO [db_dashboard];
GO

USE [TerraControllerDataSync];
IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'db_dashboard')
    CREATE USER [db_dashboard] FOR LOGIN [db_dashboard];
GRANT VIEW DATABASE STATE TO [db_dashboard];
GRANT VIEW DEFINITION TO [db_dashboard];
GO

-- 3) Los jobs se leen de msdb (si ya aparecen en la pestaña Jobs, este paso ya está hecho)
USE [msdb];
IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'db_dashboard')
    CREATE USER [db_dashboard] FOR LOGIN [db_dashboard];
ALTER ROLE [SQLAgentReaderRole] ADD MEMBER [db_dashboard];
GO

-- Verificación (ejecutar como db_dashboard o con EXECUTE AS LOGIN = 'db_dashboard'):
--   SELECT HAS_DBACCESS(N'TerraController'), HAS_DBACCESS(N'TerraControllerDataSync');   -- ambos deben dar 1
