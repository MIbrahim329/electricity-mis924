@echo off
cd /d %~dp0
echo Starting Electricity Billing MIS...
echo Google Chrome will open automatically.
echo.
set OPEN_BROWSER=1
node server.js
pause
