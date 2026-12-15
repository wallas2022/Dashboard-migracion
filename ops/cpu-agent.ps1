# Agente de solo lectura para nodos Windows (WEB01/WEB02). Dos rutas, solo GET:
#   /cpu/     -> {"cpu": 38.5}
#   /origen/  -> {"windowMin": 5, "ips": [{"ip": "10.22.0.18", "req": 1200, "ports": [9092]}]}
#                Cuenta las peticiones por IP de origen (campo c-ip) en los logs de IIS de los últimos minutos, solo en los puertos de las
#                aplicaciones. Lo legítimo llega desde el balanceador y el monitor; cualquier otra IP es un acceso directo al nodo.
# Uso (PowerShell como administrador, en el nodo):
#   .\cpu-agent.ps1 -Port 8095 -AllowedIp 192.200.104.73 -ApiKey '<token>'
# -AllowedIp es la IP del equipo/servidor donde corre el monitor (ver docs/DESPLIEGUE.md). Se pueden pasar varias separadas por coma.
# -ApiKey (opcional, recomendado): si se indica, se exige el encabezado X-Api-Key con ese valor (sin él, HTTP 401).
# -LogRoot: carpeta de los logs de IIS (por defecto C:\inetpub\logs\LogFiles; cada sitio tiene su subcarpeta W3SVC*). Los logs deben tener el campo c-ip
#   (es el formato W3C por defecto) y están en UTC.
# -Ports: puertos de las aplicaciones que se vigilan (por defecto 9090-9999 y 3000).
# Para dejarlo permanente cree una tarea programada "Al iniciar el sistema" que ejecute este script (cuenta SYSTEM).
param(
  [int]$Port = 8095,
  [Parameter(Mandatory = $true)][string[]]$AllowedIp,
  [string]$ApiKey = '',
  [string]$LogRoot = 'C:\inetpub\logs\LogFiles',
  [int[]]$Ports = ((9090..9999) + 3000),
  [int]$WindowMin = 5,
  [int]$MaxLines = 20000,
  [string]$ListenHost = '+'
)
$ErrorActionPreference = 'Stop'
$script:originCache = $null; $script:originAt = [datetime]::MinValue

function Get-Origin {
  $now = (Get-Date).ToUniversalTime()
  if ($script:originCache -and (($now - $script:originAt).TotalSeconds -lt 30)) { return $script:originCache }  # no leer los logs en cada consulta
  $since = $now.AddMinutes(-$WindowMin).ToString('yyyy-MM-dd HH:mm:ss')
  $portSet = New-Object 'System.Collections.Generic.HashSet[int]'; foreach ($p in $Ports) { [void]$portSet.Add($p) }
  $byIp = @{}
  # Los logs se eligen por la fecha UTC del nombre (u_exAAMMDD.log), no por LastWriteTime: Windows no lo actualiza mientras IIS tiene el archivo abierto escribiendo.
  $minDay = $now.AddMinutes(-$WindowMin - 5).ToString('yyMMdd')
  $files = Get-ChildItem -Path $LogRoot -Recurse -Filter *.log -File -ErrorAction SilentlyContinue | Where-Object { if ($_.Name -match '^u_ex(\d{6})') { $Matches[1] -ge $minDay } else { $_.LastWriteTimeUtc -ge $now.AddMinutes(-$WindowMin - 1) } }
  foreach ($file in $files) {
    $fields = $null
    foreach ($line in (Get-Content -LiteralPath $file.FullName -TotalCount 10 -ErrorAction SilentlyContinue)) { if ($line.StartsWith('#Fields:')) { $fields = $line.Substring(8).Trim() -split ' '; break } }
    if (-not $fields) { continue }
    foreach ($line in (Get-Content -LiteralPath $file.FullName -Tail $MaxLines -ErrorAction SilentlyContinue)) {
      if ($line.StartsWith('#')) { if ($line.StartsWith('#Fields:')) { $fields = $line.Substring(8).Trim() -split ' ' }; continue }   # el formato puede cambiar si IIS se reinicia
      $iDate = [array]::IndexOf($fields, 'date'); $iTime = [array]::IndexOf($fields, 'time'); $iIp = [array]::IndexOf($fields, 'c-ip'); $iPort = [array]::IndexOf($fields, 's-port')
      if ($iDate -lt 0 -or $iTime -lt 0 -or $iIp -lt 0) { continue }
      $v = $line -split ' '
      if ($v.Length -le [math]::Max([math]::Max($iDate, $iTime), [math]::Max($iIp, $iPort))) { continue }
      if ("$($v[$iDate]) $($v[$iTime])" -lt $since) { continue }
      $port = 0; if ($iPort -ge 0) { [void][int]::TryParse($v[$iPort], [ref]$port); if (-not $portSet.Contains($port)) { continue } }
      $ip = $v[$iIp]
      if (-not $byIp.ContainsKey($ip)) { $byIp[$ip] = @{ req = 0; ports = New-Object 'System.Collections.Generic.HashSet[int]' } }
      $byIp[$ip].req++; if ($port) { [void]$byIp[$ip].ports.Add($port) }
    }
  }
  $ips = @($byIp.GetEnumerator() | Sort-Object { $_.Value.req } -Descending | Select-Object -First 50 | ForEach-Object { @{ ip = $_.Key; req = $_.Value.req; ports = @($_.Value.ports | Sort-Object) } })
  $script:originCache = @{ windowMin = $WindowMin; ips = $ips }; $script:originAt = $now
  return $script:originCache
}

$listener = [System.Net.HttpListener]::new()
$listener.Prefixes.Add("http://${ListenHost}:$Port/cpu/")      # el monitor consulta /cpu/ y /origen/ (con barra final)
$listener.Prefixes.Add("http://${ListenHost}:$Port/origen/")
$listener.Start()
Write-Host "Agente escuchando en el puerto $Port (/cpu/, /origen/); IP permitidas: $($AllowedIp -join ', ')$(if ($ApiKey) { '; con X-Api-Key' })"
try {
  while ($listener.IsListening) {
    $context = $listener.GetContext()
    $response = $context.Response
    try {
      $remote = $context.Request.RemoteEndPoint.Address.ToString()
      if ($AllowedIp -notcontains $remote) { $response.StatusCode = 403 }
      elseif ($context.Request.HttpMethod -ne 'GET') { $response.StatusCode = 405 }
      elseif ($ApiKey -and $context.Request.Headers['X-Api-Key'] -ne $ApiKey) { $response.StatusCode = 401 }
      else {
        if ($context.Request.Url.AbsolutePath -eq '/origen/') { $payload = Get-Origin }
        else { $payload = @{ cpu = [math]::Round((Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'").PercentProcessorTime, 1) } }
        $bytes = [System.Text.Encoding]::UTF8.GetBytes(($payload | ConvertTo-Json -Compress -Depth 5))
        $response.ContentType = 'application/json'
        $response.OutputStream.Write($bytes, 0, $bytes.Length)
      }
    } catch { $response.StatusCode = 500 }   # un fallo al leer los logs no debe tumbar el agente
    $response.Close()
  }
} finally { $listener.Stop() }
