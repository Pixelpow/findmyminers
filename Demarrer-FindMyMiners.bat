@echo off
title FindMyMiners
cd /d "%~dp0"
set PORT=3000
set HOSTNAME=0.0.0.0
set NODE_ENV=production
set LOCAL_MODE=1
echo.
echo   Depuis CETTE machine  : http://localhost:3000
echo   Depuis un telephone   : http://ADRESSE-DU-PC:3000
echo   (adresses de ce PC ci-dessous ; « localhost » designe toujours
echo    l'appareil sur lequel on le tape, jamais un autre)
echo.
ipconfig ^| findstr /C:"IPv4"
echo.
start "" "http://localhost:3000"
node\node.exe app\server.js
pause
