# Agente de CPU para nodos Windows (WEB01/WEB02). Solo lectura: responde {"cpu": 38.5} por HTTP.
# Uso (PowerShell como administrador, en el nodo):
#   .\cpu-agent.ps1 -Port 8095 -AllowedIp 192.200.104.73
# -AllowedIp es la IP del equipo/servidor donde corre el monitor (ver docs/DESPLIEGUE.md). Se pueden pasar varias separadas por coma.
# Para dejarlo permanente cree una tarea programada "Al iniciar el sistema" que ejecute este script (cuenta SYSTEM).
param(
  [int]$Port = 8095,
  [Parameter(Mandatory = $true)][string[]]$AllowedIp
)
$ErrorActionPreference = 'Stop'
$listener = [System.Net.HttpListener]::new()
$listener.Prefixes.Add("http://+:$Port/cpu/")   # el monitor consulta /cpu/ (con barra final)
# Contador de rendimiento creado una sola vez: responde en milisegundos. (Get-CimInstance tardaba segundos en servidores cargados y el monitor daba TIMEOUT a los 5 s.)
$counter = New-Object System.Diagnostics.PerformanceCounter('Processor', '% Processor Time', '_Total')
[void]$counter.NextValue()
$listener.Start()
Write-Host "Agente de CPU escuchando en el puerto $Port; IP permitidas: $($AllowedIp -join ', ')"
try {
  while ($listener.IsListening) {
    $context = $listener.GetContext()
    $response = $context.Response
    $remote = $context.Request.RemoteEndPoint.Address.ToString()
    if ($AllowedIp -notcontains $remote) { $response.StatusCode = 403; $response.Close(); continue }
    $cpu = [math]::Round([math]::Min(100, $counter.NextValue()), 1)
    $bytes = [System.Text.Encoding]::UTF8.GetBytes((@{ cpu = $cpu } | ConvertTo-Json -Compress))
    $response.ContentType = 'application/json'
    $response.OutputStream.Write($bytes, 0, $bytes.Length)
    $response.Close()
  }
} finally { $listener.Stop() }
