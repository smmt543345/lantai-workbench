@echo off
chcp 65001 >nul
cd /d "%~dp0"
title LANTAI - Local Host

curl.exe -fsS http://127.0.0.1:3780/api/health >nul 2>nul
if %errorlevel%==0 (
  echo [Historia] Local host is already running. Opening browser...
  start "" "http://127.0.0.1:3780"
  exit /b 0
)

if not exist "node_modules\express" (
  echo [Historia] Installing npm dependencies...
  call npm install
  if errorlevel 1 goto failed
)

if not exist "public\pdfjs\pdf.worker.min.mjs" (
  node scripts\prepare-assets.mjs
)

if not exist "dist\client\index.html" (
  echo [Historia] Building frontend...
  call npm run build
  if errorlevel 1 goto failed
)

echo [Historia] Starting local server at http://127.0.0.1:3780
echo [Historia] Press Ctrl+C to stop.
start "" "http://127.0.0.1:3780"
npm start
exit /b %errorlevel%

:failed
echo [Historia] Startup preparation failed. Please read the error above.
pause
exit /b 1
