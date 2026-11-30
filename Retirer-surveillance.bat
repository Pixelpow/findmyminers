@echo off
title FindMyMiners - surveillance du serveur
rem Supprime la tache planifiee creee par Installer-surveillance.bat.
schtasks /Delete /F /TN "FindMyMiners - surveillance"
echo.
pause
