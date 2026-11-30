# Fresh install on a Windows PC (run by install.bat, as administrator).
# Creates .venv, opens the home port on the firewall (private networks only), and adds the
# "Home Gym" startup task. External HTTPS routing (/gym/*) is handled separately by home-proxy.
param([switch]$DryRun)
. "$PSScriptRoot\common.ps1"
$script:DryRun = [bool]$DryRun
$Root = Split-Path $PSScriptRoot -Parent

try {
    if (-not $DryRun -and -not (Test-Admin)) { throw 'Please right-click install.bat and choose "Run as administrator".' }
    Step 'Python environment'
    New-Venv $Root (Find-Python '')
    Step 'Startup task'
    Register-AppsTask $Root
    Start-Apps $Root
    if (-not (Test-Apps $Root 120)) { throw 'Home Gym did not start (see logs\serve.log).' }
    $homePort = Get-PyOutput $Root @('-c', 'from core import config; print(config.home_port())')
    Write-Host ''
    Write-Host 'Installed and running.' -ForegroundColor Green
    Say "On your phone (same Wi-Fi) open http://THIS-PC-IP:$homePort - this PC's address is one of these:"
    ipconfig | Select-String 'IPv4'
    Write-Host ''
    Say 'External HTTPS (/gym/*) is routed separately by home-proxy (C:\home-proxy\routes\10-home-gym.caddy).'
    exit 0
} catch {
    Write-Host "PROBLEM: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
