@echo off
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is required: https://nodejs.org & pause & exit /b 1)
if not exist vendor\gamekit\motion-matching.js (
  call npm ci && call npm run vendor
  if errorlevel 1 (pause & exit /b 1)
)
node tools\serve.mjs --open
pause
