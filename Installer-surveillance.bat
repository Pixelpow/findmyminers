@echo off
title FindMyMiners - surveillance du serveur
cd /d "%~dp0"
rem Cree une tache planifiee Windows, pour TON compte seulement et sans droits
rem d'administrateur : toutes les dix minutes, Surveillance-FindMyMiners.ps1
rem verifie que FindMyMiners repond et mesure encore, et previent sur ton
rem webhook et ton Telegram si ce n'est plus le cas.
rem Rien d'autre n'est modifie. Pour l'enlever : Retirer-surveillance.bat
schtasks /Create /F /SC MINUTE /MO 10 /TN "FindMyMiners - surveillance" /TR "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File \"%~dp0Surveillance-FindMyMiners.ps1\""
if errorlevel 1 (
  echo.
  echo   La tache n'a pas pu etre creee.
) else (
  echo.
  echo   La surveillance est en place : une verification toutes les dix minutes.
  echo   Elle ne previent que si un webhook ou Telegram est regle dans
  echo   Parametres ^> Notifications.
  echo   Pour annuler : Retirer-surveillance.bat
)
echo.
pause
