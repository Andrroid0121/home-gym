@echo off
REM Downloads and installs the latest update from GitHub (main branch). Click Yes on the admin prompt.
REM Your data, backups, and settings (config.toml) are kept; all data is backed up first.
net session >nul 2>nul || (powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs" & exit /b)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0ops\update.ps1" & pause & exit /b
