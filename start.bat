@echo off
title WA Broadcast
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Node.js is not installed. Download the LTS version from https://nodejs.org and run this again.
  echo.
  pause
  exit /b 1
)
if not exist node_modules (
  echo   First start: installing, please wait a few minutes...
  call npm install --omit=dev
)
call npm start
pause
