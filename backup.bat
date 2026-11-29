@echo off
REM Backs up all data to backups\all\manual-<date>.zip. (serve.py also makes one every day.)
cd /d "%~dp0"
.venv\Scripts\python.exe -m core.backups manual
pause
