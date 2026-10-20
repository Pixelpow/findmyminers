@echo off
title FindMyMiners - demarrage automatique
rem Enleve le raccourci cree par Installer-demarrage-auto.bat.
powershell -NoProfile -Command "Remove-Item -LiteralPath ([Environment]::GetFolderPath('Startup') + '\FindMyMiners.lnk') -ErrorAction SilentlyContinue"
echo.
echo   FindMyMiners ne demarrera plus avec Windows.
echo.
pause
