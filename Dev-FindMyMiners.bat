@echo off
title FindMyMiners - Developpement
cd /d "%~dp0app"
set LOCAL_MODE=1
echo.
echo   Serveur de developpement
echo   ========================
echo.
echo   Les modifications du code sont prises en compte a chaud.
echo.
echo   Depuis CETTE machine  : http://localhost:3000
echo   Depuis un telephone   : http://ADRESSE-DU-PC:3000
echo   (adresses de ce PC ci-dessous ; « localhost » designe toujours
echo    l'appareil sur lequel on le tape, jamais un autre)
echo.
ipconfig ^| findstr /C:"IPv4"
echo.
echo   Ctrl+C pour arreter.
echo.
call npm run dev
pause
