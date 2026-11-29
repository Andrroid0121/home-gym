@echo off
REM Runs Home Gym in this window (close it to stop). Only when the "Home Gym" task isn't running.
cd /d "%~dp0"
echo On your phone (same Wi-Fi) use this PC's address with :8100 - it is one of these:
ipconfig | findstr /c:"IPv4"
echo.
.venv\Scripts\python.exe serve.py
pause
