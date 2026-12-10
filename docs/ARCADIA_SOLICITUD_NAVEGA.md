# Solicitud de acceso de red — monitoreo de Arcadia (solo lectura)

**Para:** NAVEGA (redes y seguridad)  
**Asunto:** Apertura de puertos desde el servidor de monitoreo hacia Arcadia (AWS, VPC `vpc-0c7aaad3d4c331c30`)

## 1. Qué se solicita

Permitir tráfico TCP **desde un único origen**, el servidor del monitor, hacia los destinos de la tabla.

**Origen:** `<IP_MONITOR>/32`

| Destino | Puerto(s) TCP | Servicio | Security Group |
|---|---|---|---|
| 180.1.4.176 | 5432 | PostgreSQL de DB_A (conector de monitoreo) | `SG_DB_GrupTe` (`sg-00d6212703a1862ea`) |
| 180.1.3.191 (PRODUCCION_A) | 80, 81, 82, 83, 84, 9999 | Tomcat de las aplicaciones (sondeo HTTP GET) | `Seguridad_WEB_GrupTe` (`sg-075507c2f53287daa`) / `SECURITY GROUP SERVER WEB` (`sg-02725f65d3faed532`) |
| 180.1.7.246 (PRODUCCION_B) | 80, 81, 82, 83, 84, 9999 | Tomcat de las aplicaciones (sondeo HTTP GET) | ídem |
| 180.1.7.35 (PRODUCCION_C) | 83, 9999 | Tomcat de las aplicaciones (sondeo HTTP GET) | ídem |

Los puertos de los nodos son los de los servicios habilitados en `config/arcadia.json`; el puerto 85 está deshabilitado y no se solicita. El sondeo va **directo al nodo y al puerto de Tomcat**, nunca por el balanceador.

## 2. Condiciones

- Reglas **solo desde `<IP_MONITOR>/32`**; no se piden rangos ni `0.0.0.0/0`.
- **Ruta:** red de la empresa → VPN AWS → `vpc-0c7aaad3d4c331c30` (180.1.0.0/16). Por favor confirmar que el enrutamiento existe en ambos sentidos para el origen.
- **Naturaleza del acceso: solo lectura.** A PostgreSQL se entra con el rol `monitor_ro`, sin privilegios de escritura (no es superusuario, sin replicación ni capacidad de terminar sesiones; solo `pg_monitor`), y solo ejecuta `SELECT` sobre vistas del sistema (`pg_stat_activity`, `pg_stat_replication`, etc.). A los nodos solo se envían peticiones HTTP `GET`, sin seguir redirecciones. No se modifica ningún dato ni configuración.
- Volumen: una conexión persistente a PostgreSQL (límite del rol: 2) y un sondeo HTTP por servicio cada minuto.

## 3. Advertencia sobre `SG_DB_GrupTe`

La auditoría **REQ0557591** recomienda restringir `SG_DB_GrupTe` a los servidores de aplicación. Si se aplica esa restricción, por favor **incluir `<IP_MONITOR>/32`** en el puerto 5432; de lo contrario el monitor dejará de ver la base de datos, justo cuando más se necesita.

## 4. Validación

Una vez aplicado, desde `<IP_MONITOR>` se comprobará la conectividad a cada destino y puerto de la tabla. Cualquier puerto que no abra se reportará en esta misma solicitud.
