@echo off
setlocal
chcp 65001 >nul
node "%~dp0demo.cjs"
set "rc=%errorlevel%"
if not "%~1"=="--no-pause" pause
exit /b %rc%
