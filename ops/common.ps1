# Shared by update.ps1 and install.ps1 (dot-sourced). ASCII only for Windows PowerShell 5.1.
#
# Dry run ($script:DryRun = $true): nothing touches Windows (no scheduled tasks, no firewall);
# the app runs as a plain background process with its PID in logs\dry-run.pid.

$ErrorActionPreference = 'Stop'
$AppsTask = 'Home Gym'
$CodeFolders = @('app', 'core', 'ops')
$KeepOut = @('data', '.venv', 'backups', 'logs', '.dev-data', '__pycache__')

function Say([string]$text) { Write-Host $text }
function Step([string]$text) { Write-Host ''; Write-Host "== $text" -ForegroundColor Cyan }

function Test-Admin {
    $id = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
    return $id.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Invoke-Windows([string]$exe, [string[]]$arguments, [switch]$Quiet) {
    $ErrorActionPreference = 'Continue'
    if ($script:DryRun) { Say "   [dry run] would run: $exe $($arguments -join ' ')"; return 0 }
    $out = & $exe @arguments 2>&1
    if (-not $Quiet -and $LASTEXITCODE -ne 0) { Say "   ($exe $($arguments -join ' '): $out)" }
    return $LASTEXITCODE
}

function Test-Task([string]$name) {
    $ErrorActionPreference = 'Continue'
    if ($script:DryRun) { return $true }
    & schtasks.exe /query /tn $name 2>&1 | Out-Null
    return $LASTEXITCODE -eq 0
}

function Copy-Tree([string]$from, [string]$to, [string[]]$skipFolders = @(), [string[]]$skipFiles = @(), [switch]$Mirror) {
    $ErrorActionPreference = 'Continue'
    $a = @($from, $to, $(if ($Mirror) { '/MIR' } else { '/E' }), '/R:2', '/W:1', '/NFL', '/NDL', '/NJH', '/NJS', '/NP')
    if ($skipFolders.Count) { $a += '/XD'; $a += $skipFolders }
    if ($skipFiles.Count) { $a += '/XF'; $a += $skipFiles }
    & robocopy.exe @a | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "Copying $from to $to failed (robocopy $LASTEXITCODE)." }
}

function Copy-Code([string]$from, [string]$to, [switch]$KeepConfig) {
    foreach ($f in $CodeFolders) {
        $srcSub = Join-Path $from $f
        $dstSub = Join-Path $to $f
        if (Test-Path $srcSub) {
            Copy-Tree $srcSub $dstSub @('__pycache__') -Mirror
        }
    }
    $keepRoot = @{}
    foreach ($file in Get-ChildItem $from -File) {
        $keepRoot[$file.Name.ToLowerInvariant()] = $true
        if ($KeepConfig -and $file.Name -eq 'config.toml' -and (Test-Path (Join-Path $to 'config.toml'))) { continue }
        Copy-Item $file.FullName (Join-Path $to $file.Name) -Force
    }
    foreach ($old in Get-ChildItem $to -File -ErrorAction SilentlyContinue) {
        if ($old.Extension.ToLowerInvariant() -notin @('.bat', '.py', '.md', '.txt')) { continue }
        if (-not $keepRoot.ContainsKey($old.Name.ToLowerInvariant())) {
            Remove-Item -LiteralPath $old.FullName -Force -ErrorAction SilentlyContinue
        }
    }
    Get-ChildItem $to -Recurse -File -Include *.bat, *.ps1, *.py -ErrorAction SilentlyContinue | Unblock-File
}

function Find-Python([string]$oldApp) {
    if ($oldApp) {
        $cfg = Join-Path $oldApp '.venv\pyvenv.cfg'
        if (Test-Path $cfg) {
            $line = Select-String -Path $cfg -Pattern '^\s*executable\s*=\s*(.+)$' | Select-Object -First 1
            if ($line) { $exe = $line.Matches[0].Groups[1].Value.Trim(); if (Test-Path $exe) { return @($exe) } }
            $line = Select-String -Path $cfg -Pattern '^\s*home\s*=\s*(.+)$' | Select-Object -First 1
            if ($line) { $exe = Join-Path $line.Matches[0].Groups[1].Value.Trim() 'python.exe'; if (Test-Path $exe) { return @($exe) } }
        }
    }
    if (Get-Command py.exe -ErrorAction SilentlyContinue) { return @('py.exe', '-3') }
    $p = Get-Command python.exe -ErrorAction SilentlyContinue
    if ($p -and $p.Source -notmatch 'WindowsApps') { return @($p.Source) }
    $found = Get-ChildItem "$env:LOCALAPPDATA\Programs\Python\Python3*\python.exe" -ErrorAction SilentlyContinue |
        Sort-Object FullName -Descending | Select-Object -First 1
    if ($found) { return @($found.FullName) }
    throw 'Python 3 was not found. Install it from https://www.python.org/downloads/ and run this again.'
}

function New-Venv([string]$root, [string[]]$python) {
    $ErrorActionPreference = 'Continue'
    $venvPy = Join-Path $root '.venv\Scripts\python.exe'
    if (-not (Test-Path $venvPy)) {
        Say "   Making the Python environment with $($python -join ' ')"
        $exe = $python[0]; $rest = @($python | Select-Object -Skip 1)
        & $exe @rest -m venv (Join-Path $root '.venv')
        if ($LASTEXITCODE -ne 0) { throw 'Making the Python environment failed.' }
    }
    Install-Packages $root
}

function Install-Packages([string]$root) {
    $ErrorActionPreference = 'Continue'
    $venvPy = Join-Path $root '.venv\Scripts\python.exe'
    Say '   Installing packages (needs internet)...'
    & $venvPy -m pip install -q --disable-pip-version-check -r (Join-Path $root 'requirements.txt')
    if ($LASTEXITCODE -ne 0) { throw 'Installing the Python packages failed (is the internet on?).' }
}

function Invoke-Py([string]$root, [string[]]$arguments) {
    $ErrorActionPreference = 'Continue'
    Push-Location $root
    try { & (Join-Path $root '.venv\Scripts\python.exe') @arguments | Out-Host; return $LASTEXITCODE } finally { Pop-Location }
}

function Get-PyOutput([string]$root, [string[]]$arguments) {
    $ErrorActionPreference = 'Continue'
    Push-Location $root
    try { return ((& (Join-Path $root '.venv\Scripts\python.exe') @arguments) -join "`n").Trim() } finally { Pop-Location }
}

function Get-Ports([string]$root) {
    $p = Get-PyOutput $root @('ops\check.py', '--ports')
    return @($p -split ' ' | Where-Object { $_ } | ForEach-Object { [int]$_ })
}

function Wait-PortsFree([int[]]$ports, [int]$seconds = 30) {
    $end = (Get-Date).AddSeconds($seconds)
    do {
        $busy = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $ports -contains $_.LocalPort })
        if (-not $busy.Count) { return $true }
        Start-Sleep -Seconds 1
    } while ((Get-Date) -lt $end)
    Say "   Still in use: port(s) $(($busy | ForEach-Object LocalPort | Sort-Object -Unique) -join ', ')"
    return $false
}

function Start-Apps([string]$root) {
    if ($script:DryRun) {
        New-Item -ItemType Directory -Force (Join-Path $root 'logs') | Out-Null
        $p = Start-Process -FilePath (Join-Path $root '.venv\Scripts\pythonw.exe') -ArgumentList "`"$(Join-Path $root 'serve.py')`"" `
            -WorkingDirectory $root -PassThru
        Set-Content -Path (Join-Path $root 'logs\dry-run.pid') -Value $p.Id -Encoding ascii
        Say "   [dry run] started serve.py as process $($p.Id) instead of the task"
    } else {
        Invoke-Windows schtasks.exe @('/run', '/tn', $AppsTask) | Out-Null
    }
}

function Stop-Apps([string]$root) {
    if ($script:DryRun) {
        $pidFile = Join-Path $root 'logs\dry-run.pid'
        if (Test-Path $pidFile) {
            $id = [int](Get-Content $pidFile)
            Stop-Process -Id $id -Force -ErrorAction SilentlyContinue
            Wait-Process -Id $id -Timeout 15 -ErrorAction SilentlyContinue
            Remove-Item $pidFile -ErrorAction SilentlyContinue
            Say "   [dry run] stopped process $id instead of the task"
        }
    } else {
        Invoke-Windows schtasks.exe @('/end', '/tn', $AppsTask) -Quiet | Out-Null
    }
}

function Test-Apps([string]$root, [int]$seconds = 90) {
    return (Invoke-Py $root @('ops\check.py', '--wait', "$seconds")) -eq 0
}

function New-AppsTaskSettings {
    return (New-ScheduledTaskSettingsSet `
        -AllowStartIfOnBatteries `
        -DontStopIfGoingOnBatteries `
        -StartWhenAvailable `
        -ExecutionTimeLimit (New-TimeSpan -Seconds 0) `
        -RestartCount 3 `
        -RestartInterval (New-TimeSpan -Minutes 1))
}

function Update-AppsTaskSettings {
    if ($script:DryRun) { Say "   [dry run] would update task settings for: $AppsTask"; return }
    if (Get-ScheduledTask -TaskName $AppsTask -ErrorAction SilentlyContinue) {
        Set-ScheduledTask -TaskName $AppsTask -Settings (New-AppsTaskSettings) | Out-Null
    }
}

function Register-AppsTask([string]$root) {
    $pyw = Join-Path $root '.venv\Scripts\pythonw.exe'
    $serve = Join-Path $root 'serve.py'
    if ($script:DryRun) {
        Say "   [dry run] would register task: $AppsTask ($pyw $serve)"
    } else {
        $action = New-ScheduledTaskAction -Execute $pyw -Argument "`"$serve`"" -WorkingDirectory $root
        $trigger = New-ScheduledTaskTrigger -AtStartup
        $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
        Register-ScheduledTask -TaskName $AppsTask -Action $action -Trigger $trigger -Principal $principal -Settings (New-AppsTaskSettings) -Force | Out-Null
    }
    $homePort = Get-PyOutput $root @('-c', 'from core import config; print(config.home_port())')
    if ($homePort) {
        Invoke-Windows netsh.exe @('advfirewall', 'firewall', 'delete', 'rule', "name=$AppsTask") -Quiet | Out-Null
        Invoke-Windows netsh.exe @('advfirewall', 'firewall', 'add', 'rule', "name=$AppsTask", 'dir=in', 'action=allow', 'protocol=TCP', "localport=$homePort", 'profile=private') | Out-Null
    }
}

function Read-ConfigValue([string]$path, [string]$section, [string]$key) {
    if (-not (Test-Path -LiteralPath $path)) { return '' }
    $cur = ''
    foreach ($raw in Get-Content -LiteralPath $path) {
        $line = $raw.Trim()
        if (-not $line -or $line.StartsWith('#')) { continue }
        if ($line -match '^\[([^\]]+)\]') { $cur = $Matches[1].Trim(); continue }
        if ($cur -eq $section -and $line -match "^$([regex]::Escape($key))\s*=\s*(.+)$") {
            $val = $Matches[1].Trim()
            if ($val -match '^"([^"]*)"') { return $Matches[1] }
            if ($val -match "^'([^']*)'") { return $Matches[1] }
            return ($val -replace '\s+#.*$', '').Trim()
        }
    }
    return ''
}
