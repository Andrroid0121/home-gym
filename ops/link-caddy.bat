@echo off
REM Connects Home Gym (/gym/) to your existing home-apps Caddy reverse proxy.
REM Right-click > Run as administrator (or double-click and click Yes).
net session >nul 2>nul || (powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs" & exit /b)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0link-caddy.ps1" %* & pause & exit /b
