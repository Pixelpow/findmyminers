@echo off
title FindMyMiners - Compilation
cd /d "%~dp0app"
echo.
echo   Compilation de FindMyMiners
echo   ===========================
echo.
echo   [1/2] Verification des dependances...
echo.
call npm install
if errorlevel 1 goto erreur
echo.
echo   [2/2] Build de production...
echo.
call npm run build
if errorlevel 1 goto erreur
echo.
echo   Termine. Lance Demarrer-FindMyMiners.bat pour utiliser la nouvelle version.
echo.
pause
exit /b 0

:erreur
echo.
echo   Echec de la compilation. Le message ci-dessus nomme le fichier en cause.
echo   Note : arrete d'abord le serveur de developpement s'il tourne, il
echo   verrouille le dossier .next que le build veut effacer.
echo.
pause
exit /b 1
