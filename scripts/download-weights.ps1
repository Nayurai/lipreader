# Lädt einen vortrainierten Auto-AVSR-VSR-Checkpoint (LRS3, Englisch) nach .\models
# Quelle: Model Zoo in https://github.com/mpc001/auto_avsr (Google Drive)
#
#   .\scripts\download-weights.ps1
#   .\scripts\download-weights.ps1 -Name vsr_trlrs3_base.pth
param([string]$Name = "vsr_trlrs2lrs3vox2avsp_base.pth")
$ErrorActionPreference = "Stop"

$zoo = @{
  "vsr_trlrs2lrs3vox2avsp_base.pth" = @("1r1kx7l9sWnDOCnaFHIGvOtzuhFyFA88_", "49f77")
  "vsr_trlrs3vox2_base.pth"         = @("1shcWXUK2iauRhW9NbwCc25FjU1CoMm8i", "774a6")
  "vsr_trlrs3_base.pth"             = @("12PNM5szUsk_CuaV1yB9dL_YWvSM1zvAd", "c00a7")
}
if (-not $zoo.ContainsKey($Name)) { throw "Unbekannter Checkpoint: $Name" }
$id, $md5 = $zoo[$Name]

$dir = Join-Path (Split-Path $PSScriptRoot -Parent) "models"
New-Item -ItemType Directory -Force $dir | Out-Null
$out = Join-Path $dir $Name

python -m gdown --version *> $null
if ($LASTEXITCODE -ne 0) {
  Write-Host "Installiere gdown (Google-Drive-Downloader) ..."
  python -m pip install --user --quiet gdown
}

python -m gdown "https://drive.google.com/uc?id=$id" -O $out
if ($LASTEXITCODE -ne 0) { throw "Download fehlgeschlagen" }

$sum = (Get-FileHash -Algorithm MD5 $out).Hash.ToLower()
if ($sum.StartsWith($md5)) { Write-Host "OK: $out (MD5 $sum)" }
else { throw "MD5 passt nicht ($sum, erwartet $md5...). Datei pruefen oder manuell laden." }
