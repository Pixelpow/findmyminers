@echo off
title FindMyMiners - demarrage automatique
cd /d "%~dp0"
rem Cree un raccourci dans le dossier Demarrage de Windows : FindMyMiners se
rem lance a l'ouverture de session, fenetre reduite, sans ouvrir le navigateur.
rem Rien d'autre n'est modifie. Pour l'enlever : Retirer-demarrage-auto.bat
powershell -NoProfile -Command "$s = (New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Startup') + '\FindMyMiners.lnk'); $s.TargetPath = '%~dp0Demarrer-FindMyMiners.bat'; $s.Arguments = '/silencieux'; $s.WorkingDirectory = '%~dp0'; $s.WindowStyle = 7; $s.Description = 'FindMyMiners au demarrage de Windows'; $s.Save()"
if errorlevel 1 (
  echo.
  echo   Le raccourci n'a pas pu etre cree.
) else (
  echo.
  echo   FindMyMiners demarrera desormais avec Windows, fenetre reduite.
  echo   Pense aussi a empecher la mise en veille du PC : en veille, rien ne tourne.
  echo   Pour annuler : Retirer-demarrage-auto.bat
)
echo.
pause
