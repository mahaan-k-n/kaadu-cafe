@echo off
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed. Install the LTS version from https://nodejs.org then run this again. & start https://nodejs.org/en/download & pause & exit /b 1)
if not exist node_modules call npm install || (echo Install failed. & pause & exit /b 1)
start "" cmd /c "timeout /t 12 >nul & start http://localhost:8780"
echo Starting the demo. Keep this window open. Close it to stop.
call npm run demo
