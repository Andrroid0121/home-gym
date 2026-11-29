@echo off
REM Restarts the Home Gym startup task. Click Yes on the admin prompt.
net session >nul 2>nul || (powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs" & exit /b)
schtasks /end /tn "Home Gym" >nul 2>nul
timeout /t 2 /nobreak >nul
schtasks /run /tn "Home Gym" >nul 2>nul && echo Restarted. || echo The "Home Gym" task isn't installed.
timeout /t 3 >nul
