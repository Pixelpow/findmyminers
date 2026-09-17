@echo off
title FindMyMiners
cd /d "%~dp0"
set PORT=3000
set HOSTNAME=0.0.0.0
set NODE_ENV=production
set LOCAL_MODE=1
start "" "http://localhost:3000"
node\node.exe app\server.js
pause
