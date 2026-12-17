@echo off
rem LipReader auf diesem PC starten und ueber einen kostenlosen Cloudflare-Tunnel online stellen.
rem Beim ersten Mal richtet es alles ein (dauert einige Minuten). Beenden: Fenster schliessen.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-online.ps1" %*
pause
