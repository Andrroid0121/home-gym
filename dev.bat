@echo off
REM Runs Home Gym locally against .dev-data\ for safe dev testing.
REM Usage: dev.bat [--reset] [--local] [--port 8100]
cd /d "%~dp0"
if exist ".venv\Scripts\python.exe" (
    ".venv\Scripts\python.exe" -u dev.py %*
) else (
    python -u dev.py %*
)
pause
