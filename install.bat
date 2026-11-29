@echo off
REM Fresh install on a Windows PC. Click Yes on the admin prompt.
net session >nul 2>nul || (powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs" & exit /b)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0ops\install.ps1" & pause & exit /b
