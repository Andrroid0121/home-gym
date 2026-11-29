@echo off
REM Wipes .dev-data\ and restarts Home Gym dev server with fresh sample data.
call "%~dp0dev.bat" --reset
