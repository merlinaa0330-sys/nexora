#requires -version 5.1
<#
  NEXORA Sports Intelligence - servidor local
  ------------------------------------------------------------------
  Sirve la interfaz web y actua de puente con las fuentes de datos
  publicas (sin claves de API):

    - football-data.co.uk  -> resultados, tiros, corners, tarjetas, xG
    - openfootball         -> calendario de partidos por disputar

  Endpoints:
    GET  /api/config
    GET  /api/estado
    GET  /api/datos?liga=E0&temporadas=2627,2526[&forzar=1]
    GET  /api/calendario?liga=E0&temporada=2627[&forzar=1]
    GET  /api/registro
    GET  /api/verificar
    POST /api/registro      -> anade una prediccion (append-only, hash chain)
    POST /api/resultado     -> anade el resultado real de una prediccion
    POST /api/telegram      -> publica un informe si estan las variables de entorno
    POST /api/refrescar
#>
[CmdletBinding()]
param(
  [int]$Puerto = 8787,
  [switch]$SinNavegador,
  [switch]$Depurar
)

$ErrorActionPreference = 'Stop'
$Raiz     = Split-Path -Parent $MyInvocation.MyCommand.Path
$DirWeb   = Join-Path $Raiz 'web'
$DirDatos = Join-Path $Raiz 'datos'
$DirReg   = Join-Path $Raiz 'registro'
$ArchivoConfig = Join-Path $Raiz 'config/ligas.json'
$ArchivoAcceso = Join-Path $Raiz 'config/acceso.json'
$ArchivoPredicciones = Join-Path $DirReg 'predicciones.jsonl'
$ArchivoResultados   = Join-Path $DirReg 'resultados.jsonl'

# PowerShell 7 en Linux/Mac no define $IsWindows (o lo define en falso).
$EsLinux = ($PSVersionTable.PSEdition -eq 'Core') -and -not $IsWindows

$GUION = [char]0x2014   # em dash, usado en textos

foreach ($d in @($DirDatos, $DirReg)) {
  if (-not (Test-Path $d)) { New-Item -ItemType Directory -Path $d -Force | Out-Null }
}

try { $Config = Get-Content -Path $ArchivoConfig -Raw -Encoding UTF8 | ConvertFrom-Json }
catch { Write-Host "No se pudo leer config\ligas.json: $($_.Exception.Message)" -ForegroundColor Red; exit 1 }

# Control de acceso. Si existe config\acceso.json con una clave, la interfaz
# pide iniciar sesion y los amigos solo pueden leer. Sin ese archivo, el
# servidor queda como antes: uso local sin contrasena.
$Acceso = $null
if (Test-Path $ArchivoAcceso) {
  try { $Acceso = Get-Content -Path $ArchivoAcceso -Raw -Encoding UTF8 | ConvertFrom-Json }
  catch { Write-Host "No se pudo leer config\acceso.json: $($_.Exception.Message)" -ForegroundColor Yellow }
}
$AuthActiva = [bool]($Acceso -and $Acceso.clave)
$script:Sesiones = @{}

# Cache en memoria de los CSV ya parseados (se invalida al cambiar el archivo).
$script:CachePartidos = @{}

# ----------------------------------------------------------------------
# Utilidades
# ----------------------------------------------------------------------
function Write-Registro {
  param([string]$Texto, [string]$Color = 'Gray')
  $hora = (Get-Date).ToString('HH:mm:ss')
  Write-Host "[$hora] $Texto" -ForegroundColor $Color
}

function Get-TemporadaActual {
  $hoy = Get-Date
  $anioInicio = if ($hoy.Month -ge 7) { $hoy.Year } else { $hoy.Year - 1 }
  $a = $anioInicio.ToString().Substring(2, 2)
  $b = ($anioInicio + 1).ToString().Substring(2, 2)
  return "$a$b"
}

function Get-TemporadaAnterior {
  param([string]$Temporada)
  $aa = [int]$Temporada.Substring(0, 2)
  $bb = [int]$Temporada.Substring(2, 2)
  $aa = $aa - 1; $bb = $bb - 1
  if ($aa -lt 0) { $aa += 100 }
  if ($bb -lt 0) { $bb += 100 }
  return ('{0:D2}{1:D2}' -f $aa, $bb)
}

function Get-TextoRemoto {
  param([string]$Url, [int]$Timeout = 45)
  $resp = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec $Timeout -Headers @{ 'User-Agent' = 'NEXORA/1.0 (+local)' }
  # Descarga a nivel de bytes: evita que PowerShell 5.1 decodifique como Latin-1
  $ms = New-Object System.IO.MemoryStream
  $resp.RawContentStream.Position = 0
  $resp.RawContentStream.CopyTo($ms)
  $bytes = $ms.ToArray()
  $ms.Dispose()
  $texto = [System.Text.Encoding]::UTF8.GetString($bytes)
  if ($texto.Length -gt 0 -and $texto[0] -eq [char]0xFEFF) { $texto = $texto.Substring(1) }
  return $texto
}

function Get-Numero {
  param($Valor)
  if ($null -eq $Valor) { return $null }
  $t = ([string]$Valor).Trim()
  if ($t -eq '') { return $null }
  $d = 0.0
  $ok = [double]::TryParse($t, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$d)
  if ($ok) { return $d }
  return $null
}

function Get-FechaTexto {
  param($Valor)
  $t = ([string]$Valor).Trim()
  if ($t -eq '') { return $null }
  # OJO: no usar TryParse con la cultura invariante como respaldo.
  # Interpretaria 11/08/2026 como 8 de noviembre (formato EEUU) y descartaria
  # las fechas con dia > 12. Solo formatos explicitos.
  foreach ($formato in @('dd/MM/yyyy', 'd/M/yyyy', 'dd/MM/yy', 'yyyy-MM-dd', 'dd-MM-yyyy')) {
    $f = [datetime]::MinValue
    if ([datetime]::TryParseExact(
        $t, $formato,
        [System.Globalization.CultureInfo]::InvariantCulture,
        [System.Globalization.DateTimeStyles]::None,
        [ref]$f)) {
      return $f.ToString('yyyy-MM-dd')
    }
  }
  return $null
}

function Get-HashSha256 {
  param([string]$Texto)
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $bytes = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($Texto))
    return -join ($bytes | ForEach-Object { $_.ToString('x2') })
  } finally { $sha.Dispose() }
}

function Get-LigaConfig {
  param([string]$Id)
  foreach ($l in $Config.ligas) { if ($l.id -eq $Id) { return $l } }
  return $null
}

function Test-CodigoLiga {
  param([string]$Id)
  return ($Id -match '^[A-Z0-9]{2,3}$') -and ($null -ne (Get-LigaConfig $Id))
}

function Test-CodigoTemporada {
  param([string]$Id)
  return ($Id -match '^[0-9]{4}$')
}

# ----------------------------------------------------------------------
# Datos: football-data.co.uk
# ----------------------------------------------------------------------
function Get-PartidosLiga {
  param(
    [string]$Liga,
    [string]$Temporada,
    [switch]$Forzar
  )

  $cache = Join-Path $DirDatos ("{0}_{1}.csv" -f $Temporada, $Liga)
  $meta  = Join-Path $DirDatos ("{0}_{1}.meta.json" -f $Temporada, $Liga)
  $url   = "https://www.football-data.co.uk/mmz4281/$Temporada/$Liga.csv"

  $necesitaDescarga = $Forzar -or (-not (Test-Path $cache))
  if (-not $necesitaDescarga -and (Test-Path $meta)) {
    try {
      $m = Get-Content $meta -Raw -Encoding UTF8 | ConvertFrom-Json
      $edad = (Get-Date) - [datetime]::Parse($m.descargado)
      if ($edad.TotalHours -ge 6) { $necesitaDescarga = $true }
    } catch { $necesitaDescarga = $true }
  } elseif (-not (Test-Path $meta)) {
    $necesitaDescarga = $true
  }

  if ($necesitaDescarga) {
    try {
      Write-Registro "Descargando $Liga $Temporada desde football-data.co.uk" 'DarkCyan'
      $texto = Get-TextoRemoto $url
      [System.IO.File]::WriteAllText($cache, $texto, (New-Object System.Text.UTF8Encoding($false)))
      $m = [pscustomobject]@{
        liga        = $Liga
        temporada   = $Temporada
        descargado  = (Get-Date).ToString('o')
        fuente      = $url
      }
      [System.IO.File]::WriteAllText($meta, ($m | ConvertTo-Json -Compress), (New-Object System.Text.UTF8Encoding($false)))
    } catch {
      if (-not (Test-Path $cache)) {
        return [pscustomobject]@{ ok = $false; error = "No se pudo descargar $Liga/$Temporada : $($_.Exception.Message)"; partidos = @() }
      }
      Write-Registro "Sin conexion, usando cache anterior de $Liga $Temporada" 'Yellow'
    }
  }

  $texto = [System.IO.File]::ReadAllText($cache, [System.Text.Encoding]::UTF8)
  if ($texto.Length -gt 0 -and $texto[0] -eq [char]0xFEFF) { $texto = $texto.Substring(1) }

  # Si el archivo no ha cambiado desde la ultima peticion, sirve el objeto ya parseado.
  $mtime = (Get-Item $cache).LastWriteTimeUtc.Ticks
  $claveCache = "$Liga|$Temporada|$mtime"
  if ($script:CachePartidos.ContainsKey($claveCache)) {
    return $script:CachePartidos[$claveCache]
  }

  $filas = @($texto | ConvertFrom-Csv)
  $partidos = New-Object System.Collections.ArrayList

  foreach ($f in $filas) {
    if (-not $f.HomeTeam -or -not $f.AwayTeam) { continue }
    $fecha = Get-FechaTexto $f.Date
    if (-not $fecha) { continue }
    $gl = Get-Numero $f.FTHG
    $gv = Get-Numero $f.FTAG
    if ($null -eq $gl -or $null -eq $gv) { continue }

    [void]$partidos.Add([pscustomobject]@{
      fecha      = $fecha
      hora       = if ($f.Time) { ([string]$f.Time).Trim() } else { $null }
      local      = ([string]$f.HomeTeam).Trim()
      visita     = ([string]$f.AwayTeam).Trim()
      gl         = [int]$gl
      gv         = [int]$gv
      htgl       = if ($null -ne (Get-Numero $f.HTHG)) { [int](Get-Numero $f.HTHG) } else { $null }
      htgv       = if ($null -ne (Get-Numero $f.HTAG)) { [int](Get-Numero $f.HTAG) } else { $null }
      tirosL     = Get-Numero $f.HS
      tirosV     = Get-Numero $f.AS
      totL       = Get-Numero $f.HST
      totV       = Get-Numero $f.AST
      cornersL   = Get-Numero $f.HC
      cornersV   = Get-Numero $f.AC
      amarL      = Get-Numero $f.HY
      amarV      = Get-Numero $f.AY
      rojaL      = Get-Numero $f.HR
      rojaV      = Get-Numero $f.AR
      xgL        = Get-Numero $f.HxG
      xgV        = Get-Numero $f.AxG
      arbitro    = if ($f.Referee) { ([string]$f.Referee).Trim() } else { $null }
    })
  }

  $actualizado = (Get-Date).ToString('o')
  if (Test-Path $meta) {
    try { $actualizado = (Get-Content $meta -Raw -Encoding UTF8 | ConvertFrom-Json).descargado } catch { }
  }

  $salida = [pscustomobject]@{
    ok          = $true
    liga        = $Liga
    temporada   = $Temporada
    fuente      = $url
    actualizado = $actualizado
    filas       = $partidos.Count
    partidos    = @($partidos)
  }
  $script:CachePartidos[$claveCache] = $salida
  return $salida
}

# ----------------------------------------------------------------------
# Datos: openfootball (calendario)
# ----------------------------------------------------------------------
function Get-Calendario {
  param([string]$Liga, [string]$Temporada, [switch]$Forzar)

  $lg = Get-LigaConfig $Liga
  if ($null -eq $lg -or (-not $lg.fixtures -and -not $lg.feed)) {
    return [pscustomobject]@{ ok = $false; error = 'Este competicion no tiene calendario publico disponible. Usa el analisis manual.'; partidos = @() }
  }

  $anioInicio = 2000 + [int]$Temporada.Substring(0, 2)
  $anioFin    = 2000 + [int]$Temporada.Substring(2, 2)
  if ($anioFin -lt $anioInicio) { $anioFin += 100 }
  $temporadaTexto = "$anioInicio-$($anioFin.ToString().Substring(2, 2))"

  # fixturedownload.com: un solo formato para muchas competiciones, con hora UTC.
  # openfootball queda como respaldo para las que no tienen feed.
  $esFeed = [bool]$lg.feed
  if ($esFeed) {
    $url = "https://fixturedownload.com/feed/json/$($lg.feed)-$anioInicio"
  } else {
    $url = "https://raw.githubusercontent.com/openfootball/football.json/master/$temporadaTexto/$($lg.fixtures).json"
  }

  $sufijo = if ($esFeed) { 'feed' } else { 'open' }
  $cache = Join-Path $DirDatos ("calendario_{0}_{1}_{2}.json" -f $sufijo, $Temporada, $Liga)
  $necesita = $Forzar -or (-not (Test-Path $cache))
  if (-not $necesita) {
    $edad = (Get-Date) - (Get-Item $cache).LastWriteTime
    if ($edad.TotalHours -ge 6) { $necesita = $true }
  }

  if ($necesita) {
    try {
      Write-Registro "Descargando calendario $Liga $temporadaTexto" 'DarkCyan'
      $texto = Get-TextoRemoto $url
      [System.IO.File]::WriteAllText($cache, $texto, (New-Object System.Text.UTF8Encoding($false)))
    } catch {
      if (-not (Test-Path $cache)) {
        return [pscustomobject]@{ ok = $false; error = "No se pudo descargar el calendario: $($_.Exception.Message)"; partidos = @() }
      }
    }
  }

  $json = [System.IO.File]::ReadAllText($cache, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
  $lista = New-Object System.Collections.ArrayList

  if ($esFeed) {
    foreach ($m in @($json)) {
      $iso = ([string]$m.DateUtc).Trim()
      if ($iso -match '^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})') {
        $fecha = $Matches[1]; $hora = $Matches[2]
      } elseif ($iso -match '^(\d{4}-\d{2}-\d{2})') {
        $fecha = $Matches[1]; $hora = $null
      } else { continue }

      $glf = $null; $gvf = $null; $finalizado = $false
      if ($null -ne $m.HomeTeamScore -and $null -ne $m.AwayTeamScore) {
        $glf = [int]$m.HomeTeamScore; $gvf = [int]$m.AwayTeamScore; $finalizado = $true
      }
      [void]$lista.Add([pscustomobject]@{
        fecha     = $fecha
        hora      = $hora
        fechaHora = if ($hora) { "${fecha}T${hora}:00Z" } else { $null }
        local     = [string]$m.HomeTeam
        visita    = [string]$m.AwayTeam
        jornada   = if ($null -ne $m.RoundNumber) { "Jornada $($m.RoundNumber)" } else { $null }
        jugado    = $finalizado
        gl        = $glf
        gv        = $gvf
      })
    }
  } else {
    foreach ($m in $json.matches) {
      $finalizado = $false
      $glf = $null; $gvf = $null
      if ($m.score -and $m.score.ft -and $m.score.ft.Count -ge 2) {
        $glf = [int]$m.score.ft[0]; $gvf = [int]$m.score.ft[1]; $finalizado = $true
      }
      [void]$lista.Add([pscustomobject]@{
        fecha     = $m.date
        hora      = if ($m.time) { $m.time } else { $null }
        fechaHora = $null
        local     = $m.team1
        visita    = $m.team2
        jornada   = if ($m.round) { $m.round } else { $null }
        jugado    = $finalizado
        gl        = $glf
        gv        = $gvf
      })
    }
  }

  return [pscustomobject]@{
    ok          = $true
    liga        = $Liga
    temporada   = $temporadaTexto
    fuente      = $url
    actualizado = (Get-Item $cache).LastWriteTime.ToString('o')
    partidos    = @($lista)
  }
}

# ----------------------------------------------------------------------
# Registro append-only con cadena de hashes
# ----------------------------------------------------------------------
function Get-UltimaLinea {
  param([string]$Ruta)
  if (-not (Test-Path $Ruta)) { return $null }
  $ultima = $null
  $lector = New-Object System.IO.StreamReader($Ruta, [System.Text.Encoding]::UTF8)
  try {
    while (($linea = $lector.ReadLine()) -ne $null) {
      if ($linea.Trim() -ne '') { $ultima = $linea }
    }
  } finally { $lector.Dispose() }
  return $ultima
}

function Add-Linea {
  param([string]$Ruta, [string]$Json)
  $sw = New-Object System.IO.StreamWriter($Ruta, $true, (New-Object System.Text.UTF8Encoding($false)))
  try { $sw.WriteLine($Json) } finally { $sw.Dispose() }
}

function Add-EntradaRegistro {
  param([string]$Ruta, $Payload)

  $ultima = Get-UltimaLinea $Ruta
  $prevHash = 'GENESIS'
  if ($ultima) {
    try { $prevHash = (ConvertFrom-Json $ultima).hash } catch { $prevHash = 'GENESIS' }
  }

  $id = 'P-' + (Get-Date).ToString('yyyyMMdd-HHmmss') + '-' + ([guid]::NewGuid().ToString('N').Substring(0, 6))
  $ts = (Get-Date).ToString('o')
  $canonico = $Payload | ConvertTo-Json -Depth 20 -Compress
  $hash = Get-HashSha256 ("$prevHash|$ts|$canonico")

  $entrada = [pscustomobject]@{
    id       = $id
    ts       = $ts
    prevHash = $prevHash
    hash     = $hash
    payload  = $Payload
  }
  Add-Linea $Ruta ($entrada | ConvertTo-Json -Depth 20 -Compress)
  return $entrada
}

function Import-Lineas {
  param([string]$Ruta)
  $lista = New-Object System.Collections.ArrayList
  if (-not (Test-Path $Ruta)) { return @() }
  $lector = New-Object System.IO.StreamReader($Ruta, [System.Text.Encoding]::UTF8)
  try {
    while (($linea = $lector.ReadLine()) -ne $null) {
      if ($linea.Trim() -eq '') { continue }
      try { [void]$lista.Add((ConvertFrom-Json $linea)) } catch { }
    }
  } finally { $lector.Dispose() }
  return @($lista)
}

function Test-Cadena {
  param([string]$Ruta)
  $entradas = @(Import-Lineas $Ruta)
  $prev = 'GENESIS'
  $i = 0
  $problemas = New-Object System.Collections.ArrayList
  foreach ($e in $entradas) {
    $i++
    $canonico = $e.payload | ConvertTo-Json -Depth 20 -Compress
    $esperado = Get-HashSha256 ("$prev|$($e.ts)|$canonico")
    if ($e.prevHash -ne $prev) {
      [void]$problemas.Add("Entrada $i ($($e.id)): prevHash no coincide.")
    }
    if ($e.hash -ne $esperado) {
      [void]$problemas.Add("Entrada $i ($($e.id)): hash alterado.")
    }
    $prev = $e.hash
  }
  return [pscustomobject]@{
    ok       = ($problemas.Count -eq 0)
    entradas = $i
    problemas = @($problemas)
  }
}

# ----------------------------------------------------------------------
# HTTP
# ----------------------------------------------------------------------
function Send-Bytes {
  param($Ctx, [int]$Codigo, [string]$Tipo, [byte[]]$Datos)
  $r = $Ctx.Response
  $r.StatusCode = $Codigo
  $r.ContentType = $Tipo
  $r.Headers.Add('Cache-Control', 'no-store, no-cache')
  try {
    $r.ContentLength64 = $Datos.Length
    $r.OutputStream.Write($Datos, 0, $Datos.Length)
    $r.OutputStream.Close()
  } catch { }
}

function Send-Json {
  param($Ctx, $Objeto, [int]$Codigo = 200)
  $json = $Objeto | ConvertTo-Json -Depth 20 -Compress
  Send-Bytes $Ctx $Codigo 'application/json; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes($json))
}

function Send-Error {
  param($Ctx, [int]$Codigo, [string]$Mensaje)
  Send-Json $Ctx ([pscustomobject]@{ ok = $false; error = $Mensaje }) $Codigo
}

function Get-Parametro {
  param($Ctx, [string]$Nombre)
  $q = $Ctx.Request.QueryString
  if ($q -and $q[$Nombre]) { return $q[$Nombre] }
  return $null
}

function Get-Cuerpo {
  param($Ctx)
  $lector = New-Object System.IO.StreamReader($Ctx.Request.InputStream, [System.Text.Encoding]::UTF8)
  try { return $lector.ReadToEnd() } finally { $lector.Dispose() }
}

# ----------------------------------------------------------------------
# Sesiones (acceso privado)
# ----------------------------------------------------------------------

function New-TokenSesion {
  $bytes = New-Object byte[] 24
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  return ([Convert]::ToBase64String($bytes)).Replace('+', '-').Replace('/', '_').Replace('=', '')
}

function Get-RolClave {
  param([string]$Clave)
  if (-not $AuthActiva -or -not $Clave) { return $null }
  if ($Acceso.claveAdmin -and $Clave -ceq [string]$Acceso.claveAdmin) { return 'admin' }
  if ($Clave -ceq [string]$Acceso.clave) { return 'ver' }
  return $null
}

function New-Sesion {
  param([string]$Rol)
  $token = New-TokenSesion
  $script:Sesiones[$token] = [pscustomobject]@{
    rol    = $Rol
    expira = (Get-Date).AddDays(30)
  }
  return $token
}

function Test-PeticionLocal {
  param($Ctx)
  # Peticiones hechas en este mismo ordenador (sin pasar por el tunel):
  # se reconocen porque el cliente es loopback y no trae cabeceras de proxy.
  try {
    $dir = $Ctx.Request.RemoteEndPoint.Address
    if (-not [System.Net.IPAddress]::IsLoopback($dir)) { return $false }
  } catch { return $false }
  if ($Ctx.Request.Headers['X-Forwarded-For']) { return $false }
  if ($Ctx.Request.Headers['CF-Connecting-IP']) { return $false }
  return $true
}

function Get-RolSesion {
  param($Ctx)
  if (-not $AuthActiva) { return 'admin' }
  if (Test-PeticionLocal $Ctx) { return 'admin' }
  $cookie = $Ctx.Request.Cookies['nexora_sesion']
  if (-not $cookie -or -not $cookie.Value) { return $null }
  $token = $cookie.Value
  if (-not $script:Sesiones.ContainsKey($token)) { return $null }
  $s = $script:Sesiones[$token]
  if ($s.expira -lt (Get-Date)) {
    $script:Sesiones.Remove($token)
    return $null
  }
  return $s.rol
}

function Test-PeticionHttps {
  param($Ctx)
  if ($Ctx.Request.Url.Scheme -eq 'https') { return $true }
  $proto = [string]$Ctx.Request.Headers['X-Forwarded-Proto']
  return ($proto -match 'https')
}

function Set-CookieSesion {
  param($Ctx, [string]$Token)
  # Se construye la cabecera a mano: HttpListenerResponse.Cookies descarta
  # las marcas HttpOnly/Secure/SameSite, que son las que protegen la sesion.
  $valor = "nexora_sesion=$Token; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax"
  if (Test-PeticionHttps $Ctx) { $valor += '; Secure' }
  $Ctx.Response.AppendHeader('Set-Cookie', $valor)
}

function Clear-CookieSesion {
  param($Ctx)
  $valor = 'nexora_sesion=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax'
  if (Test-PeticionHttps $Ctx) { $valor += '; Secure' }
  $Ctx.Response.AppendHeader('Set-Cookie', $valor)
}

$Mime = @{
  '.html' = 'text/html; charset=utf-8'
  '.css'  = 'text/css; charset=utf-8'
  '.js'   = 'text/javascript; charset=utf-8'
  '.json' = 'application/json; charset=utf-8'
  '.svg'  = 'image/svg+xml'
  '.png'  = 'image/png'
  '.ico'  = 'image/x-icon'
  '.woff2'= 'font/woff2'
}

function Send-Estatico {
  param($Ctx, [string]$RutaRelativa)
  if ($RutaRelativa -eq '/' -or $RutaRelativa -eq '') { $RutaRelativa = '/index.html' }
  $relativa = $RutaRelativa.TrimStart('/').Replace('/', [System.IO.Path]::DirectorySeparatorChar)
  $completo = [System.IO.Path]::GetFullPath((Join-Path $DirWeb $relativa))
  $base = [System.IO.Path]::GetFullPath($DirWeb)
  if (-not $completo.StartsWith($base, [System.StringComparison]::OrdinalIgnoreCase)) {
    Send-Error $Ctx 403 'Ruta no permitida'; return
  }
  if (-not (Test-Path $completo -PathType Leaf)) {
    Send-Error $Ctx 404 "No existe: $RutaRelativa"; return
  }
  $ext = [System.IO.Path]::GetExtension($completo).ToLowerInvariant()
  $tipo = if ($Mime.ContainsKey($ext)) { $Mime[$ext] } else { 'application/octet-stream' }
  $bytes = [System.IO.File]::ReadAllBytes($completo)
  Send-Bytes $Ctx 200 $tipo $bytes
}

function Invoke-Ruta {
  param($Ctx)

  $ruta = $Ctx.Request.Url.AbsolutePath
  $metodo = $Ctx.Request.HttpMethod

  if ($Depurar) { Write-Registro "$metodo $ruta" 'DarkGray' }

  # Control de acceso: la interfaz (HTML/CSS/JS) es publica para poder mostrar
  # el formulario de entrada, pero todos los datos requieren sesion.
  $rol = Get-RolSesion $Ctx
  if (-not $AuthActiva) { $rol = 'admin' }

  $esApi = $ruta -match '^/api/'
  $esPublica = (-not $esApi) -or ($ruta -eq '/api/login') -or ($ruta -eq '/api/estado') -or ($ruta -eq '/api/sesion')

  if ($AuthActiva -and -not $rol -and -not $esPublica) {
    Send-Json $Ctx ([pscustomobject]@{ ok = $false; auth = $true; error = 'Necesitas iniciar sesion.' }) 401
    return
  }

  if ($AuthActiva -and $metodo -ne 'GET' -and $esApi -and $ruta -notmatch '^/api/(login|logout)$' -and $rol -ne 'admin') {
    Send-Error $Ctx 403 'Solo el administrador puede modificar datos.'
    return
  }

  if ($ruta -eq '/api/refrescar' -and $rol -ne 'admin') {
    Send-Error $Ctx 403 'Solo el administrador puede forzar la descarga de datos.'
    return
  }

  switch -Regex ($ruta) {

    '^/api/login$' {
      if ($metodo -ne 'POST') { Send-Error $Ctx 405 'Usa POST'; return }
      if (-not $AuthActiva) {
        Send-Json $Ctx ([pscustomobject]@{ ok = $true; auth = $false; rol = 'admin' })
        return
      }
      $cuerpo = Get-Cuerpo $Ctx
      try { $payload = $cuerpo | ConvertFrom-Json } catch { Send-Error $Ctx 400 'JSON invalido'; return }
      $clave = [string]$payload.clave
      $rolEntrada = Get-RolClave $clave
      if (-not $rolEntrada) {
        Start-Sleep -Milliseconds 500
        Send-Json $Ctx ([pscustomobject]@{ ok = $false; error = 'Contrasena incorrecta.' }) 401
        return
      }
      $token = New-Sesion $rolEntrada
      Set-CookieSesion $Ctx $token
      Send-Json $Ctx ([pscustomobject]@{ ok = $true; auth = $true; rol = $rolEntrada })
      return
    }

    '^/api/sesion$' {
      if (-not $rol) {
        Send-Json $Ctx ([pscustomobject]@{ ok = $false; auth = $true; error = 'Sin sesion.' }) 401
        return
      }
      Send-Json $Ctx ([pscustomobject]@{ ok = $true; auth = $AuthActiva; rol = $rol; local = (Test-PeticionLocal $Ctx) })
      return
    }

    '^/api/logout$' {
      if ($metodo -ne 'POST') { Send-Error $Ctx 405 'Usa POST'; return }
      $cookie = $Ctx.Request.Cookies['nexora_sesion']
      if ($cookie -and $cookie.Value) { $script:Sesiones.Remove($cookie.Value) }
      Clear-CookieSesion $Ctx
      Send-Json $Ctx ([pscustomobject]@{ ok = $true })
      return
    }

    '^/api/config$' {
      $actual = Get-TemporadaActual
      $anterior = Get-TemporadaAnterior $actual
      Send-Json $Ctx ([pscustomobject]@{
        ok              = $true
        version         = $Config.version
        nombre          = $Config.nombre
        temporadaActual = $actual
        temporadas      = @($anterior, $actual)
        ligas           = @($Config.ligas)
        telegram        = [bool]($env:NEXORA_TELEGRAM_TOKEN -and $env:NEXORA_TELEGRAM_CHAT)
      })
      return
    }

    '^/api/estado$' {
      Send-Json $Ctx ([pscustomobject]@{
        ok        = $true
        servicio  = 'nexora'
        version   = $Config.version
        servidor  = $(if ($env:COMPUTERNAME) { $env:COMPUTERNAME } else { [System.Net.Dns]::GetHostName() })
        horaLocal = (Get-Date).ToString('o')
        telegram  = [bool]($env:NEXORA_TELEGRAM_TOKEN -and $env:NEXORA_TELEGRAM_CHAT)
      })
      return
    }

    '^/api/datos$' {
      $liga = Get-Parametro $Ctx 'liga'
      $temps = Get-Parametro $Ctx 'temporadas'
      $forzar = [bool](Get-Parametro $Ctx 'forzar')
      if ($forzar -and $rol -ne 'admin') { $forzar = $false }
      if (-not $liga) { Send-Error $Ctx 400 'Falta el parametro liga'; return }
      if (-not (Test-CodigoLiga $liga)) { Send-Error $Ctx 400 "Competicion no valida: $liga"; return }
      if (-not $temps) { $temps = Get-TemporadaActual }
      $resultado = New-Object System.Collections.ArrayList
      $errores = New-Object System.Collections.ArrayList
      foreach ($t in ($temps -split ',')) {
        $t = $t.Trim()
        if ($t -eq '' -or -not (Test-CodigoTemporada $t)) { continue }
        $d = Get-PartidosLiga -Liga $liga -Temporada $t -Forzar:$forzar
        if ($d.ok) { [void]$resultado.Add($d) } else { [void]$errores.Add($d.error) }
      }
      Send-Json $Ctx ([pscustomobject]@{
        ok        = ($resultado.Count -gt 0)
        liga      = $liga
        temporadas = @($resultado)
        errores   = @($errores)
      })
      return
    }

    '^/api/calendario$' {
      $liga = Get-Parametro $Ctx 'liga'
      $temp = Get-Parametro $Ctx 'temporada'
      $forzar = [bool](Get-Parametro $Ctx 'forzar')
      if ($forzar -and $rol -ne 'admin') { $forzar = $false }
      if (-not $liga) { Send-Error $Ctx 400 'Falta el parametro liga'; return }
      if (-not (Test-CodigoLiga $liga)) { Send-Error $Ctx 400 "Competicion no valida: $liga"; return }
      if (-not $temp) { $temp = Get-TemporadaActual }
      if (-not (Test-CodigoTemporada $temp)) { Send-Error $Ctx 400 'Temporada no valida'; return }
      Send-Json $Ctx (Get-Calendario -Liga $liga -Temporada $temp -Forzar:$forzar)
      return
    }

    '^/api/registro$' {
      if ($metodo -eq 'POST') {
        $cuerpo = Get-Cuerpo $Ctx
        try { $payload = $cuerpo | ConvertFrom-Json } catch { Send-Error $Ctx 400 'JSON invalido'; return }
        $entrada = Add-EntradaRegistro $ArchivoPredicciones $payload
        Send-Json $Ctx ([pscustomobject]@{ ok = $true; id = $entrada.id; ts = $entrada.ts; hash = $entrada.hash })
        return
      }
      $pred = @(Import-Lineas $ArchivoPredicciones)
      $res  = @(Import-Lineas $ArchivoResultados)
      Send-Json $Ctx ([pscustomobject]@{
        ok           = $true
        predicciones = $pred
        resultados   = $res
      })
      return
    }

    '^/api/verificar$' {
      Send-Json $Ctx ([pscustomobject]@{
        predicciones = (Test-Cadena $ArchivoPredicciones)
        resultados   = (Test-Cadena $ArchivoResultados)
      })
      return
    }

    '^/api/resultado$' {
      if ($metodo -ne 'POST') { Send-Error $Ctx 405 'Usa POST'; return }
      $cuerpo = Get-Cuerpo $Ctx
      try { $payload = $cuerpo | ConvertFrom-Json } catch { Send-Error $Ctx 400 'JSON invalido'; return }
      $entrada = Add-EntradaRegistro $ArchivoResultados $payload
      Send-Json $Ctx ([pscustomobject]@{ ok = $true; id = $entrada.id; hash = $entrada.hash })
      return
    }

    '^/api/telegram$' {
      if ($metodo -ne 'POST') { Send-Error $Ctx 405 'Usa POST'; return }
      $token = $env:NEXORA_TELEGRAM_TOKEN
      $chat  = $env:NEXORA_TELEGRAM_CHAT
      if (-not $token -or -not $chat) {
        Send-Json $Ctx ([pscustomobject]@{
          ok    = $false
          error = 'Telegram no configurado.'
          ayuda = 'Crea un bot con @BotFather, anade el bot a tu canal privado como administrador y define las variables de entorno NEXORA_TELEGRAM_TOKEN y NEXORA_TELEGRAM_CHAT antes de iniciar el servidor.'
        }) 400
        return
      }
      $cuerpo = Get-Cuerpo $Ctx
      try { $datos = $cuerpo | ConvertFrom-Json } catch { Send-Error $Ctx 400 'JSON invalido'; return }
      $texto = $datos.texto
      if (-not $texto) { Send-Error $Ctx 400 'Falta el campo texto'; return }

      $cuerpoTg = @{
        chat_id    = $chat
        text       = $texto
        parse_mode = 'HTML'
        disable_web_page_preview = $true
      } | ConvertTo-Json -Compress

      try {
        $resp = Invoke-RestMethod -Method Post -Uri "https://api.telegram.org/bot$token/sendMessage" `
          -ContentType 'application/json; charset=utf-8' `
          -Body ([System.Text.Encoding]::UTF8.GetBytes($cuerpoTg)) -TimeoutSec 30
        if ($resp.ok) {
          Send-Json $Ctx ([pscustomobject]@{ ok = $true; message_id = $resp.result.message_id })
        } else {
          Send-Json $Ctx ([pscustomobject]@{ ok = $false; error = 'Telegram rechazo el mensaje.' }) 502
        }
      } catch {
        Send-Json $Ctx ([pscustomobject]@{ ok = $false; error = "Error al publicar: $($_.Exception.Message)" }) 502
      }
      return
    }

    '^/api/refrescar$' {
      $liga = Get-Parametro $Ctx 'liga'
      $temps = Get-Parametro $Ctx 'temporadas'
      if (-not $liga) { Send-Error $Ctx 400 'Falta el parametro liga'; return }
      if (-not (Test-CodigoLiga $liga)) { Send-Error $Ctx 400 "Competicion no valida: $liga"; return }
      $lista = @()
      if ($temps) { $lista = $temps -split ',' }
      $hechos = @()
      foreach ($t in $lista) {
        $t = $t.Trim()
        if (-not (Test-CodigoTemporada $t)) { continue }
        $d = Get-PartidosLiga -Liga $liga.Trim() -Temporada $t -Forzar
        $hechos += [pscustomobject]@{ temporada = $t; ok = $d.ok; filas = if ($d.ok) { $d.filas } else { 0 } }
      }
      Send-Json $Ctx ([pscustomobject]@{ ok = $true; liga = $liga; resultados = @($hechos) })
      return
    }

    '^/api/.*' { Send-Error $Ctx 404 'Endpoint no encontrado'; return }
  }

  if ($metodo -ne 'GET') { Send-Error $Ctx 405 'Metodo no permitido'; return }
  Send-Estatico $Ctx $ruta
}

# ----------------------------------------------------------------------
# Arranque
# ----------------------------------------------------------------------

# Si ya hay una instancia de NEXORA escuchando, se reutiliza en lugar de
# arrancar una segunda copia. En el servidor (systemd) se desactiva con
# NEXORA_NO_REUSE=1 para que el servicio controle siempre su propio proceso.
$yaActivo = $false
if (-not $env:NEXORA_NO_REUSE) {
  try {
    $sonda = Invoke-WebRequest -Uri "http://localhost:$Puerto/api/estado" -UseBasicParsing -TimeoutSec 2
    $info = $sonda.Content | ConvertFrom-Json
    if ($info.ok -and $info.servicio -eq 'nexora') { $yaActivo = $true }
  } catch { }
}

if ($yaActivo) {
  $urlExistente = "http://localhost:$Puerto/"
  Write-Host ''
  Write-Host '  NEXORA ya esta en marcha' -ForegroundColor Cyan
  Write-Host '  ---------------------------------------------' -ForegroundColor DarkGray
  Write-Host "  Interfaz:  $urlExistente" -ForegroundColor White
  Write-Host '  Se reutiliza la instancia abierta.' -ForegroundColor DarkGray
  Write-Host ''
  if (-not $SinNavegador -and -not $EsLinux) { Start-Process $urlExistente }
  exit 0
}

$listener = $null
$puertoElegido = $Puerto
$arrancado = $false
while (-not $arrancado) {
  # Un HttpListener que ha fallado al arrancar queda inutilizable:
  # se crea uno nuevo en cada intento.
  $intento = New-Object System.Net.HttpListener
  # En Linux no existe HTTP.sys ni las reservas de URL de Windows: se escucha
  # en todas las interfaces (el firewall deja cerrado el puerto hacia fuera).
  if ($EsLinux) { $intento.Prefixes.Add("http://*:$puertoElegido/") }
  else { $intento.Prefixes.Add("http://localhost:$puertoElegido/") }
  try {
    $intento.Start()
    $listener = $intento
    $arrancado = $true
  } catch {
    try { $intento.Close() } catch { }
    $puertoElegido++
    if ($puertoElegido -gt ($Puerto + 10)) {
      Write-Host 'No se pudo abrir ningun puerto local entre ' + $Puerto + ' y ' + ($Puerto + 10) -ForegroundColor Red
      exit 1
    }
  }
}

$url = "http://localhost:$puertoElegido/"
Write-Host ''
Write-Host '  NEXORA Sports Intelligence' -ForegroundColor Cyan
Write-Host '  ---------------------------------------------' -ForegroundColor DarkGray
Write-Host "  Interfaz:  $url" -ForegroundColor White
Write-Host '  Fuentes:   football-data.co.uk + openfootball' -ForegroundColor DarkGray
if ($AuthActiva) {
  Write-Host '  Acceso:    privado (contrasena)' -ForegroundColor Green
  if (Test-Path $ArchivoAcceso) { Write-Host '             config/acceso.json' -ForegroundColor DarkGray }
} else {
  Write-Host '  Acceso:    local (sin contrasena)' -ForegroundColor DarkGray
}
if ($env:NEXORA_TELEGRAM_TOKEN -and $env:NEXORA_TELEGRAM_CHAT) {
  Write-Host '  Telegram:  configurado' -ForegroundColor Green
} else {
  Write-Host '  Telegram:  no configurado (opcional)' -ForegroundColor DarkGray
}
Write-Host '  Cierra esta ventana para detener el servidor.' -ForegroundColor DarkGray
Write-Host ''

if (-not $SinNavegador -and -not $EsLinux) { Start-Process $url }

try {
  while ($listener.IsListening) {
    $ctx = $listener.GetContext()
    try { Invoke-Ruta $ctx }
    catch {
      Write-Registro "ERROR: $($_.Exception.Message)" 'Red'
      try { Send-Error $ctx 500 $_.Exception.Message } catch { }
    }
  }
} finally {
  try { if ($listener.IsListening) { $listener.Stop() } } catch { }
  $listener.Close()
  Write-Host 'Servidor detenido.' -ForegroundColor DarkGray
}
