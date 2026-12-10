# Downloads and installs the latest update from GitHub (run by update.bat, as administrator), or from a local -Zip.
# Kept as they are: data\, backups\, logs\, config.toml, and .venv\.
# All data is backed up first (backups\all\before-update-<time>.zip) and the current version is kept in
# backups\previous-version\: if the new version fails to start, the previous version is restored automatically.
# For private repos, set github_token under [update] in config.toml or pass -Token.
param(
    [string]$Zip = '',
    [string]$Repo = '',
    [string]$Branch = '',
    [string]$Token = '',
    [string]$ApiBase = 'https://api.github.com',
    [int]$Wait = 120,
    [switch]$DryRun
)
. "$PSScriptRoot\common.ps1"
$script:DryRun = [bool]$DryRun
$Root = Split-Path $PSScriptRoot -Parent
$stamp = Get-Date -Format 'yyyy-MM-dd-HHmmss'
$tmp = Join-Path $env:TEMP "home-gym-update-$stamp"
$extractDir = Join-Path $tmp 'extracted'
$stopped = $false

function Download-GitHubZip([string]$url, [string]$outFile, [string]$token) {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $headers = @{
        'User-Agent' = 'home-gym-updater'
        'Accept'     = 'application/vnd.github+json'
    }
    if ($token) { $headers['Authorization'] = "Bearer $token" }
    $prevProgress = $ProgressPreference
    $ProgressPreference = 'SilentlyContinue'
    try {
        Invoke-WebRequest -Uri $url -Headers $headers -OutFile $outFile -UseBasicParsing
    } catch {
        $status = $null
        if ($_.Exception.Response -and $_.Exception.Response.StatusCode) {
            $status = [int]$_.Exception.Response.StatusCode
        }
        if ($status -in @(401, 403, 404)) {
            throw "GitHub download failed (HTTP $status) for $url. If the repo is private, set github_token in config.toml or pass -Token."
        }
        throw "GitHub download failed for $url ($($_.Exception.Message)). Check your internet connection."
    } finally {
        $ProgressPreference = $prevProgress
    }
}

function Find-ReleaseRoot([string]$dir) {
    if (Test-Path -LiteralPath (Join-Path $dir 'serve.py')) { return $dir }
    $hit = Get-ChildItem -LiteralPath $dir -Directory -ErrorAction SilentlyContinue |
        Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'serve.py') } |
        Select-Object -First 1
    if ($hit) { return $hit.FullName }
    $deep = Get-ChildItem -LiteralPath $dir -Recurse -File -Filter 'serve.py' -ErrorAction SilentlyContinue |
        Sort-Object { $_.FullName.Length } | Select-Object -First 1
    if ($deep) { return $deep.DirectoryName }
    return ''
}

try {
    if (-not $DryRun -and -not (Test-Admin)) { throw 'Please run update.bat and click Yes.' }
    New-Item -ItemType Directory -Force $extractDir | Out-Null

    if ($Zip) {
        if (-not (Test-Path -LiteralPath $Zip)) { throw "Zip file not found: $Zip" }
        Say "Updating from local zip: $Zip"
    } else {
        $cfgPath = Join-Path $Root 'config.toml'
        if (-not $Repo) { $Repo = Read-ConfigValue $cfgPath 'update' 'github_repo' }
        if (-not $Repo) { throw 'Set github_repo under [update] in config.toml or pass -Repo owner/repo.' }
        if ($Repo -notmatch '^[^/\s]+/[^/\s]+$') { throw "Invalid GitHub repo '$Repo' (expected owner/repo)." }
        if (-not $Branch) { $Branch = Read-ConfigValue $cfgPath 'update' 'github_branch' }
        if (-not $Branch) { $Branch = 'main' }
        if (-not $Token) {
            $Token = Read-ConfigValue $cfgPath 'update' 'github_token'
            if (-not $Token) { $Token = Read-ConfigValue $cfgPath 'server' 'github_token' }
        }
        $url = "$($ApiBase.TrimEnd('/'))/repos/$Repo/zipball/$Branch"
        Say "Downloading latest $Branch from GitHub ($Repo)..."
        $Zip = Join-Path $tmp 'github-release.zip'
        Download-GitHubZip -url $url -outFile $Zip -token $Token
    }

    Expand-Archive -LiteralPath $Zip -DestinationPath $extractDir -Force
    $src = Find-ReleaseRoot $extractDir
    if (-not $src) { throw 'That archive is not a Home Gym release (serve.py not found).' }

    Step 'Stopping Home Gym'
    $ports = Get-Ports $Root
    Stop-Apps $Root
    $stopped = $true
    if (-not (Wait-PortsFree $ports 30)) { throw 'Home Gym did not stop.' }

    Step 'Backing up all data'
    if ((Invoke-Py $Root @('-m', 'core.backups', 'before-update')) -ne 0) { throw 'The backup failed, so nothing was changed.' }

    Step 'Installing'
    $prev = Join-Path $Root 'backups\previous-version'
    New-Item -ItemType Directory -Force $prev | Out-Null
    Copy-Code $Root $prev
    Copy-Code $src $Root -KeepConfig
    Install-Packages $Root

    if (-not $DryRun) {
        Update-AppsTaskSettings
        $homePort = Get-PyOutput $Root @('-c', 'from core import config; print(config.home_port())')
        if ($homePort) {
            Invoke-Windows netsh.exe @('advfirewall', 'firewall', 'delete', 'rule', "name=$AppsTask") -Quiet | Out-Null
            Invoke-Windows netsh.exe @('advfirewall', 'firewall', 'add', 'rule', "name=$AppsTask", 'dir=in', 'action=allow', 'protocol=TCP', "localport=$homePort", 'profile=private') | Out-Null
        }
    }

    Step 'Starting'
    Start-Apps $Root
    if (-not (Test-Apps $Root $Wait)) {
        Write-Host 'The new version did not start (see logs\serve.log): putting the previous one back.' -ForegroundColor Red
        Stop-Apps $Root
        Wait-PortsFree $ports 30 | Out-Null
        Copy-Code $prev $Root -KeepConfig
        Start-Apps $Root
        Test-Apps $Root 120 | Out-Null
        $stopped = $false
        throw 'Update not installed; the previous version is running again.'
    }
    $stopped = $false
    Write-Host ''
    Write-Host 'Updated. Refresh the page on your phone.' -ForegroundColor Green
    exit 0
} catch {
    Write-Host "PROBLEM: $($_.Exception.Message)" -ForegroundColor Red
    if ($stopped) { Say 'Starting Home Gym again...'; Start-Apps $Root; Test-Apps $Root 120 | Out-Null }
    exit 1
} finally {
    if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue }
}
