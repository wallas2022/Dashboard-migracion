# Ecosistema Arcadia (AWS): diseño del monitoreo

Diseño del segundo ecosistema de la plataforma: es la **etapa C** de [ARQUITECTURA.md](ARQUITECTURA.md).
Se construye por fases: primero los monitores que habrían anticipado los incidentes de diciembre de 2026, y después el resto.
Última actualización: 10 de diciembre de 2026.

## Estado de la implementación (fase 1, 10/12/2026)

Implementado y probado en modo demo y con PostgreSQL 16 de prueba; **pendiente de probar en vivo** con el rol `monitor_ro` y el acceso de red (ver [DESPLIEGUE.md](DESPLIEGUE.md)).

| Parte | Estado |
|---|---|
| A1–A8 (conector `pg`, conexión persistente) | Implementado |
| B1–B4 (sondeos por nodo, sin seguir redirecciones) | Implementado |
| Historial `arcadia_samples` (720 h) | Implementado, con la columna extra `manual_max_s` |
| `GET /api/ecosystems/arcadia`, demo (`normal`, `incidente-0712`), alertas y vista de 5 bloques | Implementado |
| Agente Linux (C1–C6), CloudWatch, RabbitMQ, ZooKeeper, respaldos, certificados | Pendiente (fases 1b y 2) |
| Retiro de `/api/corte` y `CORTE_*` | Pendiente, tarea posterior con aprobación |

Ajustes respecto al diseño original, ya aplicados:
- **A1** se calcula sobre el cupo usable (`max_connections` − `superuser_reserved_connections`), porque las aplicaciones reciben `53300` al llegar ahí. La vista muestra ambos valores.
- **A2** y el indicador "consulta más larga" miden solo la aplicación. Las sesiones manuales (A3) se excluyen de A2 y su duración se muestra aparte.
- **Filtro común:** se excluye al monitor por `pid` y por rol (`monitor_ro`, configurable), no por `application_name`, que es falsificable.
- **IP de la aplicación:** son solo los tres nodos. Las sesiones desde 180.1.4.176 (el host de la BD) se ven y se rotulan "DB_A (host BD)"; otras IP, "Externo".
- **A8** agrega los superusuarios frente a `superuser_reserved_connections` (advertencia si quedan 1 o ningún cupo reservado libre; nunca crítica).
- **Adiciones de PC4-bis:** A8 se agrupa por (rol, base) y se muestra "cbos · arcadia_cbos", con el % por fila y el total por rol; los sondeos HTTP se pueden apagar con `ARCADIA_HTTP_ENABLED=false` (fase solo PostgreSQL); las IP se leen con `host(client_addr)` (sin máscara `/32`, que impedía reconocer los nodos); la hora se muestra en America/Guatemala. Probado contra PostgreSQL 15.
- **B2:** un código distinto de 404 es advertencia; solo la falta de respuesta es crítica.
- **Servicios por nodo:** PRODUCCION_B tiene la misma lista que A; PRODUCCION_C solo cbos, CAS y priceBook; el puerto 85 está desactivado (`"enabled": false`) hasta confirmarlo.

## Por qué estos monitores primero

Los incidentes reales marcan la prioridad. El detalle está en el proyecto "Arcadia" de Claude.

| Fecha | Qué pasó | Qué lo habría anticipado |
|---|---|---|
| 07/12/2026 | Un script manual (DBeaver, `unoconsulta`, 180.1.3.125) corrió casi 4 h en producción. Los reportes del dashboard de cbos (`profitabilityChart` / `variationInfo`) se acumularon hasta agotar `max_connections` (200/200). Cayeron todas las aplicaciones, login incluido, durante ~4 h. | Sesión manual larga (A3), consultas largas (A2), conexiones al 70 % (A1), "too many clients" (A5) |
| 09/12/2026 | priceBook no arrancó en `tomcat_cbos` del NODO WEB 1 por una validación puntual de la caché de ZooKeeper. Además, `tomcat_elliott` quedó detenido tras un `start --force` que no arrancó nada. | Salud de priceBook (B3), proceso o URL caída (B1/B2), error de ZooKeeper en el log (C3) |
| 07/12/2026 | `tomcat_occws` llevaba 191 días sin reinicio y tenía la cola del puerto 5001 saturada (Recv-Q 51/50). | Cola de conexiones (C2), tiempo sin reinicio (fase 2) |

## Inventario monitoreado

Fuentes: la auditoría de seguridad AWS REQ0557591 (Tigo Business, 11/06/2026, cuenta 520874832185, región us-east-1; está en `Migracion-Huawei/doc/documentacion_tecnica`) y lo observado en los servidores el 07 y el 09/12/2026. La correspondencia entre IP e instancia es **deducida**: la subred y la zona de la IP coinciden con la instancia y su tamaño. Hay que confirmarla con NAVEGA.

**Red:** VPC `vpc-0c7aaad3d4c331c30` (`VPC_Region_GrupTe`, 180.1.0.0/16), Multi-AZ. Subredes públicas 180.1.1.0/24 (1a) y 180.1.5.0/24 (1b); privadas 180.1.2–4.0/24 (1a) y 180.1.6–8.0/24 (1b). Tiene AWS Network Firewall en cada zona. No hay RDS: PostgreSQL corre directamente en EC2.

| Componente | Instancia EC2 (tipo, zona) | Dirección | Qué hay | Cómo se mide |
|---|---|---|---|---|
| PostgreSQL principal | **DB_A** (r5a.16xlarge: 64 vCPU, 512 GiB; 1a) | 180.1.4.176:5432 | PostgreSQL 15.10; `arcadia_cbos`, `opencard`, `elliott`, `arcadia_cas`, `interfaces_*`; `max_connections = 200` | Conector `pg` (solo lectura) |
| PostgreSQL réplica | **DB_B** (r5a.2xlarge: 8 vCPU, 64 GiB; 1b) | por confirmar (subred 1b) | Réplica en streaming (`walsender` en DB_A) | `pg_stat_replication` desde DB_A |
| Nodo de aplicación | **PRODUCCION_A** (m5.4xlarge; 1a), confirmado 10/12 | 180.1.3.191 | `tomcat_occws` :80, `tomcat_aws` :81, `tomcat_elliott` :82, `tomcat_cbos` :83 (incluye priceBook), interfaces :84/:85, `arcadia-cas` :9999, zookeeper :2181 | Sondeos HTTP + agente Linux |
| Nodo de aplicación | **PRODUCCION_B** (m5.4xlarge; 1b), confirmado 10/12 | 180.1.7.246 | Por confirmar (mismos Tomcats) | Sondeos HTTP + agente Linux |
| Nodo de aplicación | **PRODUCCION_C** (m5.2xlarge; 1b), confirmado 10/12 | 180.1.7.35 | Por confirmar (cbos, CAS) | Sondeos HTTP + agente Linux |
| Balanceadores | `ALB-GrupoTerra-App`, `LB-GrupoTerra-App` (ALB) y `NLB-GrupoTerra-App` (NLB), públicos | `tiendas.tduno.com` (:444, :9999); IP internas 180.1.1.21 (1a) y 180.1.5.27 (1b) | Distribuyen entre nodos (cookies `AWSALB`) | CloudWatch (fase 2) |
| Balanceador de `tiendas.tduno.com` | **ALB-GrupoTerra-App**, confirmado por DNS el 10/12 | `alb-grupoterra-app-207784390.us-east-1.elb.amazonaws.com` (públicas 184.197.164.28 y 100.29.62.184) | *Listeners* y *target groups* por revisar | CloudWatch (fase 2) |
| Fuera de alcance | PREPROD_ARCADIA, TEST_QA_ARCADIA, QA, BASTION_HOST_A, Servidor Web/DB PM CLOUD | — | No productivos u otro sistema | Posible ecosistema aparte |

> **Por confirmar con NAVEGA o infraestructura:**
> - Cuál es el NODO WEB 1 / NODO WEB 2 de Avalon. PRODUCCION_B = 180.1.7.246 y PRODUCCION_C = 180.1.7.35 ya están confirmados.
> - La IP de DB_B.
> - Qué Tomcats corre cada nodo.
> - *Listeners*, *target groups* (destinos, puertos, *health check*), *idle timeout* y *stickiness* de **ALB-GrupoTerra-App**, que es el que sirve `tiendas.tduno.com`. También para qué se usan LB-GrupoTerra-App y NLB-GrupoTerra-App (¿POS o estaciones?).
> - Qué son 180.1.3.165 (entró como `postgres` a `arcadia_cbos` el 07/12) y 180.1.3.125 (el DBeaver de `unoconsulta`).
>
> Todo esto va en `config/arcadia.json`, no en el código.

### ALB-GrupoTerra-App: el balanceador de `tiendas.tduno.com` (consola de AWS, 10/12/2026)

Tiene 10 *listeners*. Todos los HTTPS usan `ELBSecurityPolicy-TLS13-1-2` y el certificado `*.tduno.com`.

| Listener | Grupo de destino | Permanencia (*stickiness*) |
|---|---|---|
| HTTP:80 | redirige a HTTPS:443 | — |
| HTTPS:444 | `AlbTargetGroupArcadiaCbos` (cbos, priceBook) | **3600 s** |
| HTTPS:9999 | `ALBTargetGroupArcadiaCas` (CAS / SSO) | **3600 s** |
| HTTPS:442 | `ALBTargetGroupCBOS` | desactivada |
| HTTPS:441 | `ALBTG-Instancias-App` | desactivada |
| HTTPS:446 | `TG-Interface` | desactivada |
| HTTPS:447 | `ALBTargetGroupInterfacesoc` | desactivada |
| HTTPS:15675 | `ALBRabbitMQ15675` | desactivada |
| HTTP:85 | `TG-Interface-HTTP` (**HTTP sin cifrar**) | desactivada |
| (10.º) | por revisar | |

**Qué implica para el monitoreo:**
- **La permanencia de 1 h en cbos (444) y CAS (9999) explica el incidente de priceBook del 09/12.** Cada usuario queda fijo en un nodo durante una hora. priceBook falló solo en el NODO WEB 1, y los usuarios asignados a ese nodo siguieron cayendo en él, mientras que a los del otro nodo les funcionaba. Desde fuera parecía intermitente.
- **El *health check* del ALB no detecta que un módulo no arrancó.** El nodo siguió "sano" para el ALB aunque priceBook estaba caído. Por eso el monitor B3 debe sondear priceBook **nodo por nodo**, directo al puerto del Tomcat y sin pasar por el ALB. Un sondeo a través de `tiendas.tduno.com` puede caer siempre en el nodo bueno.
- **El 504 del 07/12** lo genera este ALB cuando el destino no responde dentro de su *idle timeout*. Ese valor está en Atributos y falta leerlo.

### Puertos publicados en los otros balanceadores (consola de AWS, 10/12/2026)

Todos los HTTPS/TLS usan el certificado `*.tduno.com`.

| Puerto público | LB-GrupoTerra-App (ALB) → grupo de destino | NLB-GrupoTerra-App (NLB, TLS) → grupo de destino |
|---|---|---|
| 440 | (HTTP:84 redirige a 440) | `NLBTargetGroupElliot` |
| 441 | `TG-Instancias-App` | `NLBTG-Instancias-App` |
| 442 | (HTTP:81 redirige a 442) | `NLBTargetGroupCBOS` |
| 443 | (HTTP:82 redirige a 443) | `NLBTargetGroupOpencard` |
| 444 | `TargetGroupArcadiaCbos` | `NlbTargetGroupArcadiaCbos` |
| 446 | (HTTP:85 redirige a 446) | `NLBTagetGroupInterfacesCbos` |
| 447 | (HTTP:86 redirige a 447) | `NLBTargetGroupInterfacesoc` |
| 9999 | — | `NLBTargetGroupArcadiaCas` |
| 8888 | `TargetGroup8888` | — |
| 15672 / 15674 / 15675 | RabbitMQ (`TargetGroupRabbitMQ`, `…15674`, `RabbitMQ15675to15674`) | `NLBRabbitMQ15675` (15675) |

Notas:
- Lo que se ve en cada balanceador es el **puerto público**. El puerto real del Tomcat en cada nodo lo define el *target group*; falta leerlo en "Grupos de destino".
- Varios *listeners* del LB usan `ELBSecurityPolicy-2016-08`, que admite TLS 1.0 y 1.1. Es un hallazgo de seguridad para NAVEGA, no para este monitoreo.
- RabbitMQ (15672/15674/15675) está publicado en los balanceadores. Sirve para el monitor de RabbitMQ de la fase 2.

## Responsabilidades e impacto en el diseño

Según la auditoría, el servicio es gestionado por **AWS + NAVEGA + UNO Guatemala**:
- **NAVEGA** opera la configuración de AWS (VPC, EC2, Security Groups, IAM, respaldos, monitoreo operativo, CloudWatch), los parches del sistema operativo y la respuesta a incidentes de infraestructura.
- **UNO Guatemala**, y por su encargo Servicios Compartidos, responde por la aplicación, el middleware y los datos.
- **Avalon** da soporte a la aplicación Arcadia.

Consecuencias para este monitoreo:
1. **Abrir puertos y acceso de red es una solicitud a NAVEGA.** Hay que pedir el puerto 5432 en `SG_DB_GrupTe`, los puertos de Tomcat y el 9105 del agente en `Seguridad_WEB_GrupTe` / `SECURITY GROUP SERVER WEB`, todos solo desde la IP del monitor, y validar la ruta desde la red empresa hacia la VPC (VPN AWS).
2. **La auditoría pide restringir `SG_DB_GrupTe`** (hoy abierto a 0.0.0.0/0) a las IP de los servidores de aplicación. Al hacerlo, NAVEGA debe **incluir la IP del monitor**, o el conector PostgreSQL dejará de llegar.
3. **El monitor es un componente de la capa de aplicación.** No reemplaza el monitoreo de NAVEGA (GuardDuty, Security Hub, Config, CloudWatch de infraestructura): lo complementa con lo que ellos no ven, como sesiones de PostgreSQL, salud de los Tomcats y errores de Arcadia.
4. **Credenciales AWS (fase 2):** la auditoría marca como críticos la falta de MFA y una access key sin rotar desde 2021. Para CloudWatch, pedir a NAVEGA un **rol de solo lectura** con permisos mínimos: `cloudwatch:GetMetricData`, `cloudwatch:ListMetrics`, `elasticloadbalancing:Describe*`, `ec2:DescribeInstanceStatus` y `backup:ListBackupJobs`. Si tiene que ser una access key, rotarla cada 90 días y guardarla solo en el `.env` del servidor. Nunca usar usuarios personales.
5. **Ya hay CloudWatch y AWS Backup.** Las métricas de los balanceadores y de EC2 (`CPUUtilization`, `StatusCheckFailed`) y el estado de los respaldos (planes diario, por hora, semanal, `BackupEC2PlanBackupsDBServers`) se leen de AWS sin instalar nada. El agente queda solo para lo que AWS no ve: procesos, colas, logs, memoria y disco.

## Fases

### Fase 1: base de datos y salud de las aplicaciones (sin instalar nada en los nodos)

**A. Conector PostgreSQL** (`server/src/arcadia/pg.js`, librería `pg`, que ya se usa para el historial)

| Id | Monitor | Consulta (resumen) | Advertencia | Crítico |
|---|---|---|---|---|
| A1 | Conexiones usadas | `count(*)` de `pg_stat_activity` (client backend) / `max_connections` | ≥ 70 % | ≥ 85 % |
| A2 | Consultas largas | activas con `now()-query_start` > umbral; cantidad y la más larga | 1 o más > 5 min, o ≥ 10 > 2 min | 1 o más > 15 min |
| A3 | Sesiones manuales | `application_name ~* 'dbeaver\|pgadmin\|psql\|datagrip\|navicat'` o `client_addr` fuera de los nodos, con consulta activa | activa > 5 min | activa > 15 min |
| A4 | Transacciones abiertas | `state = 'idle in transaction'` con `now()-state_change` > 10 min | ≥ 1 | ≥ 5 |
| A5 | Conexiones agotadas | El propio monitor recibe SQLSTATE `53300` (*too many clients*) al conectar | — | siempre |
| A6 | Bloqueos | `cardinality(pg_blocking_pids(pid)) > 0` | ≥ 1 por > 1 min | ≥ 5 o > 5 min |
| A7 | Réplica | `pg_stat_replication`: `state`, `replay_lag` | lag > 60 s | sin réplica conectada o lag > 5 min |
| A8 | Reparto por aplicación | conexiones por `usename` / `client_addr` / `state` (equivale a los pools de Controller) | un rol > 40 % del máximo | un rol > 60 % |

Notas de diseño:
- **A5 se detecta por el fallo de conexión del monitor.** Cuando PostgreSQL está saturado, el monitor tampoco puede entrar. Ese error es la señal: la sección se marca "Conexiones agotadas" (crítica) y no "Sin datos".
- **Cupo garantizado (PostgreSQL 15.10):** esta versión no tiene `pg_use_reserved_connections` (llegó en la 16), y los cupos de `superuser_reserved_connections` son solo para superusuarios, que el monitor no debe usar. Por eso el conector mantiene **una conexión persistente abierta** (pool `min: 1, max: 1`, con keepalive) en lugar de abrir y cerrar en cada muestra. Una vez dentro, conserva su cupo aunque el resto se sature y puede seguir midiendo durante el incidente. Si esa conexión se pierde y al reconectar recibe `53300`, se aplica A5.
- Se muestran las sesiones manuales y las consultas largas **sin botón para terminarlas**, igual que las zombies de Controller (principio de solo lectura).
- `query` se recorta a 200 caracteres y se oculta en el registro de errores, por si contiene datos sensibles.

**B. Sondeos HTTP por nodo** (GET de solo lectura, como los sitios IIS de Controller)

| Id | Monitor | URL (por nodo) | Esperado | Advertencia | Crítico |
|---|---|---|---|---|---|
| B1 | Servicios web aws | `:81/ArcadiaWebService/monitor.html` | 200 | > 3 s | otro código o timeout (10 s) |
| B1 | OpenCard WS | `:80/OpenCardCreditWebService/monitor.html` | 200 | > 3 s | ídem |
| B1 | cbos | `:83/cbos/version.html` | 200 | > 3 s | ídem |
| B1 | elliott / interfaces | `:82/elliott/version.html`, `:84/interfaceMonitor/version.html` | 200 | > 3 s | ídem |
| B2 | CAS (login) | `:9999/` | 404 de Tomcat (guía de Avalon pág. 33) | > 3 s | sin respuesta |
| B3 | priceBook (**por nodo**, directo al Tomcat; no a través del ALB, por la permanencia de 1 h) | `:83/priceBook/index.html` | 302 hacia `/sso/login` | — | otro código (el módulo no arrancó) |
| B4 | PriceBook WS | `:81/PriceBookWebService/services/PriceBook?wsdl` | 200 | > 3 s | otro código |

Las rutas y los puertos salen de la guía de Avalon (Anexo III, pág. 50) y de lo verificado el 07 y el 09/12. Se configuran por nodo en `config/arcadia.json`.

### Fase 1b: agente Linux en los nodos (procesos, colas y logs)

Equivale a `ops/cpu-agent.ps1`, pero para Linux: `ops/arcadia-agent.py` (Python 3 sin dependencias, `http.server`). Escucha en `:9105`, responde solo a la IP del monitor y es de **solo lectura**: no reinicia ni modifica nada.

`GET /status` devuelve:
```json
{ "host": "ip-180-1-3-191", "cpu": 23.4, "memPct": 61.0, "diskPct": {"/": 67, "/opt": 40},
  "tomcats": [ { "name": "tomcat_cbos", "pid": 3128743, "uptimeS": 86400, "port": 83, "recvQ": 0, "backlog": 100 } ],
  "logs": { "tomcat_cbos": { "grave5m": 0, "zkInconsistent": 0, "oom": 0, "serverStartupAt": "2026-12-09T12:30:11" } },
  "heapDumps": [ { "tomcat": "tomcat_cbos", "file": "java_pid123.hprof", "mtime": "…" } ] }
```

| Id | Monitor | Fuente | Advertencia | Crítico |
|---|---|---|---|---|
| C1 | Proceso Tomcat | `ps` por `catalina.base=/opt/tomcat_*` (lista esperada en la configuración) | — | falta un proceso esperado, o hay dos del mismo Tomcat |
| C2 | Cola de conexiones | `ss -lnt`: Recv-Q por puerto de Tomcat | > 0 sostenido 5 min | Recv-Q ≥ backlog |
| C3 | Error de ZooKeeper | `zookeeper cache is inconsistent` en `catalina`/`localhost` del día | — | ≥ 1 desde el último arranque |
| C4 | Memoria Java | `OutOfMemoryError` en logs, o `.hprof` nuevo en `HeapDump/` | — | ≥ 1 |
| C5 | Errores GRAVE | `GRAVE` en los últimos 5 min, excluyendo los benignos de la guía (`sesiones desde almacenamiento persistente`, `port 5001`) y `checkThreadLocalMapForLeaks` al detener | ≥ 5 | ≥ 50 |
| C6 | Recursos del nodo | CPU, memoria, disco | 80 % | 90 % (disco: 85 % / 95 %) |

El agente lee los logs con `tail` acotado (últimos 5 MB) para no cargar el nodo.

### Fase 2: lo que se agrega después

| Área | Monitor | Fuente |
|---|---|---|
| Balanceador | `HTTPCode_ELB_5XX_Count`, `HTTPCode_Target_5XX_Count`, `TargetResponseTime` p95, `UnHealthyHostCount` | CloudWatch (`cloudwatch:GetMetricData`, rol IAM de solo lectura) |
| Instancias EC2 | `CPUUtilization`, `StatusCheckFailed` de DB_A, DB_B y PRODUCCION_A/B/C | CloudWatch (mismo rol) |
| Respaldos AWS | Último trabajo de `BackupEC2PlanBackupsDBServers` / `AppServers` en estado `COMPLETED` en las últimas 26 h | `backup:ListBackupJobs` |
| Mensajería | RabbitMQ :5672/:15672 arriba y profundidad de colas | API de gestión de RabbitMQ (usuario `monitoring`) |
| ZooKeeper | `ruok` / `mntr` en :2181 | Comando de 4 letras (debe estar en `4lw.commands.whitelist`) |
| Base de datos | Estadísticas viejas (`last_autoanalyze`), `n_dead_tup`, tamaño de las bases y tablas de stock | `pg_stat_user_tables` |
| Base de datos | Consultas más costosas del día | `pg_stat_statements` (si se habilita) |
| Mantenimiento | Backup diario presente en `/opt/backups/daily` | Agente en el servidor de BD |
| Certificados | Días para que venza el certificado de `tiendas.tduno.com` | TLS handshake desde el monitor |
| Tomcats | Tiempo sin reinicio (> 90 días: advertencia), pools JDBC y pausas de GC | Agente / PSI-Probe |
| Uso | Cargas por hora de `profitabilityChart` / `variationInfo` | Access log vía agente |

## Historial (misma base propia)

Tabla nueva `arcadia_samples`, una fila por minuto, con la misma retención (720 h) y la misma agrupación por rango que `samples`:

```
arcadia_samples(ts, conn_total, conn_active, conn_idle_tx, conn_max, long_q, max_q_s,
                manual_active, blocked, repl_lag_s, http_down, http_slow, saturated)
```

Con esto se pueden ver al día siguiente curvas como la del 07/12: conexiones subiendo hasta 200 y la consulta más larga creciendo.

## Cambios en la plataforma (cierra lo pendiente de la etapa B)

- `config/ecosystems.json`: `arcadia` pasa a `"status": "active"`.
- **Configuración por ecosistema:** `config/arcadia.json` con nodos, puertos, URL, Tomcats esperados y umbrales. Los secretos van en `.env` como `ARCADIA_PG_*`, `ARCADIA_AGENT_IPS`, etc.
- **API genérica:** `GET /api/ecosystems/arcadia?range=1h|6h|24h|7d|30d`. Los alias `/api/corte` y `CORTE_*` se retirarán en una tarea posterior con aprobación.
- **Contrato de respuesta** (mismo estilo que `/api/corte`): `generatedAt`, `mode`, `status: ok|partial|error`, `warnings[]`, `kpis` (conexiones, activas, consulta más larga, sesiones manuales, nodos caídos), `db` (A1–A8), `nodes[]` (B y C por nodo), `history[]`.
- **Alertas:** reglas de Arcadia en `web/src/alerts.js` (o `alerts-arcadia.js`), con los mismos niveles `critical`, `warning` e `info` y la misma campana.
- **Modo demo:** `demo-arcadia.js`, que incluya el escenario del 07/12 para probar la interfaz y las alertas.
- **Pruebas:** reglas de umbrales, clasificación del error `53300` y agente con salidas de ejemplo de `ps` y `ss`.

## Vista Monitoreo · Arcadia (misma estética que Controller)

1. **Indicadores:** conexiones usadas (x/200 con barra), consultas activas, consulta más larga, sesiones manuales activas, nodos o servicios caídos.
2. **Nodos:** matriz nodo × servicio (occws, aws, elliott, cbos, interfaces, CAS, priceBook) con semáforo y tiempo de respuesta.
3. **Base de datos:** conexiones por aplicación (`cbos`, `aws`, `opencard`, `elliott`, `interfaces`) y por nodo (como los pools); tabla de consultas largas y tabla de sesiones manuales con usuario, IP, herramienta y duración.
4. **Historial:** conexiones y consulta más larga por rango.
5. **Exportar evidencia:** PNG, igual que en Controller.

## Requisitos previos

1. **Red (solicitud a NAVEGA):** el servidor del monitor (segmento de la red empresa) debe llegar a 180.1.4.176:5432, a los nodos (:80–85, :9999, :9105) y, en fase 2, a la API de CloudWatch. Hay que validar la ruta hacia la VPC `vpc-0c7aaad3d4c331c30` (VPN AWS) y pedir las reglas en los Security Groups, solo desde la IP del monitor (ver "Responsabilidades e impacto en el diseño").
2. **Rol de monitoreo en PostgreSQL** (solo lectura, con poco impacto):
   ```sql
   CREATE ROLE monitor_ro LOGIN PASSWORD '<secreto>' CONNECTION LIMIT 2;
   GRANT pg_monitor TO monitor_ro;                         -- ve todas las sesiones y estadísticas
   ALTER ROLE monitor_ro SET statement_timeout = '5s';
   ALTER ROLE monitor_ro SET idle_in_transaction_session_timeout = '30s';
   ```
   Versión confirmada: **PostgreSQL 15.10** (10/12/2026). No existe `pg_use_reserved_connections`, de ahí la conexión persistente de la nota de A5. En `pg_hba.conf`, permitirlo solo desde la IP del monitor (`host ... monitor_ro <IP>/32 scram-sha-256`) y hacer `SELECT pg_reload_conf();`.
3. **Agente (fase 1b):** Python 3 en los nodos, puerto 9105 abierto solo a la IP del monitor (Security Group), usuario sin privilegios con lectura de `/opt/tomcat_*/logs` y `HeapDump`.
4. **Avalon:** informarles que se agrega monitoreo de solo lectura (sondeos GET a `monitor.html` / `version.html`, como sugiere su propia guía).

## Principios (los mismos de la plataforma)

- **Solo lectura:** SELECT a vistas de sistema y GET HTTP. Nada de `pg_terminate_backend`, reinicios ni escrituras en los sistemas de Arcadia.
- **Fuentes independientes:** si una fuente falla, su sección dice "Sin datos" y la respuesta es `partial`. La excepción es A5: no poder conectar por *too many clients* **es** el dato.
- **Fechas:** hora local de Guatemala sin `Z`; `generatedAt` en UTC con `Z`. Cuidado: el log de PostgreSQL de Arcadia está en UTC.
- **Credenciales:** sin superusuario; `.env` nunca se publica.
