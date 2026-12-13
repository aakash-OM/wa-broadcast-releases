@echo off
title WA Broadcast (Demo)
cd /d "%~dp0"
if not exist node_modules call npm install --omit=dev
call npm run mock
pause
