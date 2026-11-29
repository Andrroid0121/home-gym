# Adds /gym/ reverse-proxy routing to an existing home-apps Caddyfile, validates with caddy.exe,
# restarts the "Household HTTPS" task, and sets public_url in home-gym\config.toml if blank.
# ASCII only for Windows PowerShell 5.1.
param(
    [string]$HomeAppsDir = ''
)
. "$PSScriptRoot\common.ps1"
$Root = Split-Path $PSScriptRoot -Parent

try {
    if (-not (Test-Admin)) { throw 'Please right-click ops\link-caddy.bat and choose "Run as administrator".' }

    if (-not $HomeAppsDir) {
        $parent = Split-Path $Root -Parent
        $defaultDir = ''
        foreach ($cand in @('home-apps', 'household-apps')) {
            $p = Join-Path $parent $cand
            if (Test-Path -LiteralPath (Join-Path $p 'Caddyfile')) {
                $defaultDir = $p
                break
            }
        }
        if ($defaultDir) {
            $entered = Read-Host "Path to your home-apps folder (press Enter for $defaultDir)"
            $HomeAppsDir = if ($entered.Trim()) { $entered.Trim() } else { $defaultDir }
        } else {
            $HomeAppsDir = (Read-Host 'Enter the full path to your home-apps folder (containing Caddyfile and caddy.exe)').Trim()
        }
    }

    $HomeAppsDir = $HomeAppsDir.Trim('"').TrimEnd('\')
    $caddyFile = Join-Path $HomeAppsDir 'Caddyfile'
    $caddyExe = Join-Path $HomeAppsDir 'caddy.exe'
    if (-not (Test-Path -LiteralPath $caddyFile)) { throw "Caddyfile not found in $HomeAppsDir" }
    if (-not (Test-Path -LiteralPath $caddyExe)) { throw "caddy.exe not found in $HomeAppsDir" }

    $cfgPath = Join-Path $Root 'config.toml'
    $outsidePort = Read-ConfigValue $cfgPath 'gym' 'outside_port'
    if (-not $outsidePort) { $outsidePort = '8101' }

    $raw = Get-Content -LiteralPath $caddyFile -Raw
    $backupPath = Join-Path $HomeAppsDir 'Caddyfile.before-gym.bak'
    Set-Content -LiteralPath $backupPath -Value $raw -Encoding ascii -NoNewline

    # Remove any previous Home Gym block so re-running is idempotent.
    $clean = [regex]::Replace($raw, "(?ms)\r?\n?\t# Home Gym \(added by home-gym\\ops\\link-caddy\.bat\)\..*?\r?\n\t# End Home Gym\r?\n", "`n")
    $clean = [regex]::Replace($clean, "(?ms)\r?\n?\t# Home Gym \(added by home-gym\\ops\\link-caddy\.bat\)\..*?\r?\n\t\}\r?\n", "`n")

    $gymBlock = "`t# Home Gym (added by home-gym\ops\link-caddy.bat).`n" +
                "`thandle /.well-known/oauth-protected-resource/gym* {`n" +
                "`t`treverse_proxy 127.0.0.1:$outsidePort`n" +
                "`t}`n" +
                "`thandle /.well-known/oauth-authorization-server/gym* {`n" +
                "`t`treverse_proxy 127.0.0.1:$outsidePort`n" +
                "`t}`n" +
                "`tredir /gym /gym/`n" +
                "`thandle_path /gym/* {`n" +
                "`t`treverse_proxy 127.0.0.1:$outsidePort {`n" +
                "`t`t`theader_up X-Client-IP {remote_host}`n" +
                "`t`t}`n" +
                "`t}`n" +
                "`t# End Home Gym`n`n"

    if ($clean -match '(?m)^(\t handle \{|\thandle \{)') {
        $updated = [regex]::Replace($clean, '(?m)(^\thandle \{)', ($gymBlock + '$1'), 1)
    } else {
        $idx = $clean.LastIndexOf('}')
        if ($idx -lt 0) { throw 'Could not find closing brace in Caddyfile.' }
        $updated = $clean.Substring(0, $idx) + "`n" + $gymBlock + $clean.Substring($idx)
    }

    Set-Content -LiteralPath $caddyFile -Value $updated -Encoding ascii -NoNewline

    Step 'Validating Caddyfile'
    $ErrorActionPreference = 'Continue'
    & $caddyExe validate --config $caddyFile --adapter caddyfile 2>&1 | Out-Host
    if ($LASTEXITCODE -ne 0) {
        Copy-Item -LiteralPath $backupPath -Destination $caddyFile -Force
        throw 'Caddyfile validation failed; restored original Caddyfile.'
    }
    $ErrorActionPreference = 'Stop'

    Step 'Restarting Household HTTPS (Caddy)'
    if (Test-Task $HttpsTask) {
        Invoke-Windows schtasks.exe @('/end', '/tn', $HttpsTask) -Quiet | Out-Null
        Start-Sleep -Seconds 2
        Invoke-Windows schtasks.exe @('/run', '/tn', $HttpsTask) | Out-Null
    } else {
        Say "   Note: Scheduled task '$HttpsTask' not found; restart Caddy manually."
    }

    # Populate public_url in home-gym\config.toml if currently blank.
    $domainMatch = [regex]::Match($updated, '(?m)^\s*([A-Za-z0-9.-]+\.[A-Za-z]{2,})\s*\{')
    if ($domainMatch.Success) {
        $domain = $domainMatch.Groups[1].Value
        $pubUrl = "https://$domain/gym/"
        $existingPub = Read-ConfigValue $cfgPath 'server' 'public_url'
        if (-not $existingPub -and (Test-Path -LiteralPath $cfgPath)) {
            $cfgRaw = Get-Content -LiteralPath $cfgPath -Raw
            $cfgUpdated = [regex]::Replace($cfgRaw, '(?m)^public_url\s*=\s*""', "public_url = `"$pubUrl`"")
            [System.IO.File]::WriteAllText($cfgPath, $cfgUpdated, (New-Object System.Text.UTF8Encoding $false))
            Say "Set public_url = $pubUrl in config.toml"
        }
        Write-Host ''
        Write-Host "Linked! Open $pubUrl on your phone with Wi-Fi OFF to verify." -ForegroundColor Green
    } else {
        Write-Host ''
        Write-Host 'Linked /gym/ in Caddyfile and restarted Caddy.' -ForegroundColor Green
    }
    exit 0
} catch {
    Write-Host "PROBLEM: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
