# ----------------------------------------------------------------------
# Genera la version estatica de NEXORA para GitHub Pages.
#
# Uso local (con el servidor ya en marcha):
#   powershell -ExecutionPolicy Bypass -File despliegue\github\generar-sitio.ps1
#
# En GitHub Actions el propio script arranca el servidor si no lo encuentra.
# ----------------------------------------------------------------------
param(
  [string]$Salida = '_site',
  [int]$Puerto = 8787
)

$ErrorActionPreference = 'Stop'
$Raiz = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$Base = "http://localhost:$Puerto"
$Utf8 = New-Object System.Text.UTF8Encoding($false)
$ServidorIniciado = $null

function Guardar-Json {
  param([string]$Url, [string]$Ruta)
  $r = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 300
  [System.IO.File]::WriteAllText($Ruta, $r.Content, $Utf8)
}

function Esperar-Servidor {
  param([int]$Segundos = 180)
  $limite = (Get-Date).AddSeconds($Segundos)
  while ((Get-Date) -lt $limite) {
    try {
      $e = Invoke-RestMethod "$Base/api/estado" -TimeoutSec 3
      if ($e.servicio -eq 'nexora') { return $true }
    } catch { }
    Start-Sleep -Seconds 1
  }
  return $false
}

try {
  Write-Host "==> Comprobando el servidor en $Base" -ForegroundColor Cyan
  $activo = $false
  try {
    $e = Invoke-RestMethod "$Base/api/estado" -TimeoutSec 3
    $activo = ($e.servicio -eq 'nexora')
  } catch { }

  if (-not $activo) {
    Write-Host '==> Arrancando el servidor' -ForegroundColor Cyan
    $argumentos = "-NoProfile -ExecutionPolicy Bypass -File `"$Raiz\servidor.ps1`" -SinNavegador -Puerto $Puerto"
    $ServidorIniciado = Start-Process powershell -ArgumentList $argumentos -PassThru -WindowStyle Hidden
    if (-not (Esperar-Servidor)) { throw 'El servidor no respondio a tiempo.' }
  }

  Write-Host '==> Leyendo configuracion' -ForegroundColor Cyan
  $config = Invoke-RestMethod "$Base/api/config" -TimeoutSec 30
  $temps = ($config.temporadas -join ',')

  if (Test-Path $Salida) { Remove-Item $Salida -Recurse -Force }
  $dirDatos = Join-Path $Salida 'datos'
  New-Item -ItemType Directory -Path $dirDatos -Force | Out-Null

  Guardar-Json "$Base/api/config"  (Join-Path $dirDatos 'config.json')
  Guardar-Json "$Base/api/estado"  (Join-Path $dirDatos 'estado.json')
  Guardar-Json "$Base/api/registro" (Join-Path $dirDatos 'registro.json')
  Guardar-Json "$Base/api/verificar" (Join-Path $dirDatos 'verificacion.json')

  # Si aun no hay historico de precios, se publica vacio para que la web
  # no reciba un 404. El paso de instantanea lo rellena despues.
  $historico = Join-Path $dirDatos 'historico.json'
  if (-not (Test-Path $historico)) {
    [System.IO.File]::WriteAllText($historico, '{"generado":null,"orden":[],"instantaneas":[]}', $Utf8)
  }

  foreach ($l in $config.ligas) {
    $id = $l.id
    try {
      Write-Host "    datos $id" -ForegroundColor DarkGray
      Guardar-Json "$Base/api/datos?liga=$id&temporadas=$temps" (Join-Path $dirDatos "datos-$id.json")
    } catch {
      Write-Warning "Sin datos para $id : $($_.Exception.Message)"
    }

    if ($l.fixtures -or $l.feed) {
      try {
        Write-Host "    calendario $id" -ForegroundColor DarkGray
        Guardar-Json "$Base/api/calendario?liga=$id&temporada=$($config.temporadaActual)" (Join-Path $dirDatos "calendario-$id.json")
      } catch {
        Write-Warning "Sin calendario para $id : $($_.Exception.Message)"
      }
    }
  }

  Write-Host '==> Copiando interfaz' -ForegroundColor Cyan
  New-Item -ItemType Directory -Path $Salida -Force | Out-Null
  Copy-Item -Path (Join-Path $Raiz 'web\*') -Destination $Salida -Recurse -Force
  [System.IO.File]::WriteAllText((Join-Path $Salida 'modo.js'), "window.NEXORA_ESTATICO = true;`r`n", $Utf8)
  [System.IO.File]::WriteAllText((Join-Path $Salida '.nojekyll'), '', $Utf8)

  $bytes = (Get-ChildItem $Salida -Recurse -File | Measure-Object -Property Length -Sum).Sum
  Write-Host ("==> Listo: {0} archivos, {1:N1} MB" -f (Get-ChildItem $Salida -Recurse -File).Count, ($bytes / 1MB)) -ForegroundColor Green
}
finally {
  if ($ServidorIniciado) {
    Write-Host '==> Deteniendo el servidor' -ForegroundColor Cyan
    Stop-Process -Id $ServidorIniciado.Id -Force -ErrorAction SilentlyContinue
  }
}
