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
rem Au demarrage de Windows (/silencieux), pas de navigateur qui s'ouvre.
if /I not "%~1"=="/silencieux" start "" "http://localhost:3000"

rem Si le serveur s'arrete ou plante, il repart seul 10 s plus tard :
rem alertes, planning et filet thermique ne restent plus coupes des heures.
rem Pour l'arreter vraiment : fermer cette fenetre.
:boucle
node\node.exe app\server.js
echo.
echo   FindMyMiners s'est arrete (code %errorlevel%) le %date% a %time%.
echo   Relance dans 10 secondes. Fermer cette fenetre pour l'arreter.
timeout /t 10 /nobreak >nul
goto boucle
