# Startet LipReader auf diesem PC und macht es über einen kostenlosen Cloudflare-Tunnel
# im Internet erreichbar (https://….trycloudflare.com) – auch vom Handy aus.
# Die Adresse gilt nur, solange dieses Fenster offen ist; bei jedem Start gibt es eine neue.
#
#   .\scripts\start-online.ps1           # (oder Doppelklick auf online-starten.cmd)
#   .\scripts\start-online.ps1 -Local    # ohne Tunnel, nur http://localhost:8000
#
# Beenden: Strg+C oder Fenster schließen.
param([int]$Port = 8000, [switch]$Local)
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$py = Join-Path $root "backend\.venv\Scripts\python.exe"
$logs = Join-Path $root "logs"
New-Item -ItemType Directory -Force $logs | Out-Null

$needed = @($py, "$root\vendor\auto_avsr\espnet", "$root\vendor\multivsr\models.py",
  "$root\models\face_landmarker.task", "$root\frontend\dist\index.html")
if ($needed | Where-Object { -not (Test-Path $_) }) {
  Write-Host "Einrichtung fehlt noch – starte setup-local.ps1 …" -ForegroundColor Yellow
  & "$PSScriptRoot\setup-local.ps1"
}

if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) {
  throw "Port $Port ist schon belegt – läuft LipReader bereits? Sonst mit -Port 8010 starten."
}

$cloudflared = $null
if (-not $Local) {
  $cloudflared = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source
  foreach ($p in "${env:ProgramFiles(x86)}\cloudflared\cloudflared.exe", "$env:ProgramFiles\cloudflared\cloudflared.exe") {
    if (-not $cloudflared -and (Test-Path $p)) { $cloudflared = $p }
  }
  if (-not $cloudflared) { throw "cloudflared fehlt. Installieren mit: winget install --id Cloudflare.cloudflared" }
}

# Alles liegt im Projektordner; Uploads bleiben im Arbeitsspeicher
$env:LIPREADER_AUTO_AVSR_DIR = "$root\vendor\auto_avsr"
$env:LIPREADER_MULTIVSR_DIR = "$root\vendor\multivsr"
$env:LIPREADER_CHECKPOINT = "$root\models\vsr_trlrs2lrs3vox2avsp_base.pth"
$env:LIPREADER_MULTIVSR_MODEL = "$root\models\multivsr\multivsr_slim.pth"
$env:LIPREADER_MULTIVSR_FEATURES = "$root\models\multivsr\feature_extractor.pth"
$env:LIPREADER_FACE_MODEL = "$root\models\face_landmarker.task"
$env:LIPREADER_STATIC_DIR = "$root\frontend\dist"
$env:LIPREADER_MAX_UPLOAD_MB = "100"  # Cloudflare lässt höchstens 100 MB pro Anfrage durch

$server = $null
$tunnel = $null
try {
  Write-Host "Starte Server und lade die Modelle " -NoNewline
  # Nur auf 127.0.0.1: von außen erreichbar ist LipReader ausschließlich über den Tunnel
  $server = Start-Process -FilePath $py -WorkingDirectory "$root\backend" -NoNewWindow -PassThru `
    -RedirectStandardOutput "$logs\server.out.log" -RedirectStandardError "$logs\server.log" `
    -ArgumentList "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "$Port",
      "--proxy-headers", "--forwarded-allow-ips", "127.0.0.1", "--ws-max-size", "16777216"

  $health = $null
  $deadline = (Get-Date).AddMinutes(5)
  while ((Get-Date) -lt $deadline) {
    if ($server.HasExited) {
      Write-Host ""; Get-Content "$logs\server.log" -Tail 25
      throw "Der Server ist beim Start abgestürzt (Log: logs\server.log)."
    }
    try { $health = Invoke-RestMethod "http://127.0.0.1:$Port/api/health" -TimeoutSec 3 } catch { $health = $null }
    if ($health -and $health.model.state -in "ready", "error") { break }
    Write-Host "." -NoNewline
    Start-Sleep -Seconds 2
  }
  Write-Host ""
  if (-not $health) { throw "Der Server antwortet nicht (Log: logs\server.log)." }
  $langs = @("en", "de") | Where-Object { $health.model.languages.$_ } | ForEach-Object { $_.ToUpper() }
  Write-Host ("Modelle bereit: " + ($langs -join " + ") + " auf " + "$($health.model.device)".ToUpper()) -ForegroundColor Green
  foreach ($m in $health.model.models.PSObject.Properties) {
    if ($m.Value.error) { Write-Warning "$($m.Name): $($m.Value.error)" }
  }

  $url = "http://localhost:$Port"
  if (-not $Local) {
    Write-Host "Öffne Cloudflare-Tunnel " -NoNewline
    Remove-Item "$logs\tunnel.log" -ErrorAction SilentlyContinue
    $tunnel = Start-Process -FilePath $cloudflared -NoNewWindow -PassThru `
      -RedirectStandardOutput "$logs\tunnel.out.log" -RedirectStandardError "$logs\tunnel.err.log" `
      -ArgumentList "tunnel", "--no-autoupdate", "--logfile", "`"$logs\tunnel.log`"", "--url", "http://127.0.0.1:$Port"
    $url = $null
    for ($i = 0; $i -lt 90 -and -not $url; $i++) {
      if ($tunnel.HasExited) { break }
      Start-Sleep -Seconds 1
      Write-Host "." -NoNewline
      $hit = Select-String -Path "$logs\tunnel.log" -Pattern "https://[a-z0-9-]+\.trycloudflare\.com" -ErrorAction SilentlyContinue |
        Select-Object -First 1
      if ($hit) { $url = $hit.Matches[0].Value }
    }
    Write-Host ""
    if (-not $url) {
      Get-Content "$logs\tunnel.log", "$logs\tunnel.err.log" -Tail 15 -ErrorAction SilentlyContinue
      throw "Der Tunnel hat keine Adresse geliefert (Log: logs\tunnel.log)."
    }

    # Neue Adressen sind erst nach 1–3 Minuten im DNS. Direkt beim zuständigen Cloudflare-Nameserver
    # nachfragen (kein Cache) und die Adresse erst dann zeigen – wer zu früh öffnet, bekommt „nicht gefunden“.
    $name = ([uri]$url).Host
    $ns = (Resolve-DnsName trycloudflare.com -Type NS -DnsOnly -ErrorAction SilentlyContinue |
      Where-Object Section -eq Answer | Select-Object -First 1).NameHost
    if (-not $ns) { $ns = "1.1.1.1" }
    Write-Host "Adresse wird freigeschaltet (meist 1–3 Minuten) " -NoNewline
    $ready = $false
    for ($i = 0; $i -lt 100 -and -not $ready -and -not $tunnel.HasExited; $i++) {
      $ready = [bool](Resolve-DnsName -Name $name -Server $ns -Type A -DnsOnly -ErrorAction SilentlyContinue)
      if (-not $ready) { Write-Host "." -NoNewline; Start-Sleep -Seconds 3 }
    }
    Write-Host ""
    if (-not $ready) { Write-Warning "Die Adresse ist noch nicht freigeschaltet – lädt sie nicht, in ein paar Minuten erneut versuchen." }
  }

  Set-Content -Path "$logs\url.txt" -Value $url -Encoding ASCII
  try { Set-Clipboard -Value $url } catch { }
  Write-Host ""
  Write-Host "  LipReader ist erreichbar unter:" -ForegroundColor Green
  Write-Host "  $url" -ForegroundColor Green
  Write-Host ""
  Write-Host "  Die Adresse ist in der Zwischenablage und steht in logs\url.txt."
  if (-not $Local) { Write-Host "  Sie gilt nur, solange dieses Fenster offen ist. Wer sie kennt, kann LipReader benutzen." }
  Write-Host "  Beenden: Strg+C oder Fenster schließen."
  Write-Host ""

  while (-not $server.HasExited -and -not ($tunnel -and $tunnel.HasExited)) { Start-Sleep -Seconds 2 }
  if ($server.HasExited) { Write-Warning "Der Server wurde beendet."; Get-Content "$logs\server.log" -Tail 15 }
  if ($tunnel -and $tunnel.HasExited) { Write-Warning "Der Tunnel wurde beendet."; Get-Content "$logs\tunnel.log" -Tail 15 }
} finally {
  foreach ($p in $tunnel, $server) {
    if ($p -and -not $p.HasExited) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
  }
  Remove-Item "$logs\url.txt" -ErrorAction SilentlyContinue
}
