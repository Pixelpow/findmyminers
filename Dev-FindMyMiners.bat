@echo off
title FindMyMiners - Developpement
cd /d "%~dp0app"
set LOCAL_MODE=1
echo.
echo   Serveur de developpement
echo   ========================
echo.
echo   Les modifications du code sont prises en compte a chaud.
echo   Adresse : http://localhost:3000
echo   Ctrl+C pour arreter.
echo.
call npm run dev
pause
