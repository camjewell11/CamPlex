# Starts the Marquee web server (scripts\web-serve.mjs) and waits on it. Run at sign-in by the
# "Marquee Web" scheduled task through the shared hidden-window wrapper
# (C:\Users\camje\AppData\Local\plex-status\run-hidden.vbs). `tailscale serve --https=18450`
# publishes it on the tailnet; that setting survives restarts on its own.
# The script restarts the server after a crash: 5 seconds later, and it gives up after 5 crashes
# within 10 minutes. Each exit is logged in web-serve.log; the server's stderr goes to stderr.log.

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo
$site = 'C:\MarqueeWeb'
$logDir = Join-Path $env:LOCALAPPDATA 'marquee-web\logs'
New-Item -ItemType Directory -Force $logDir | Out-Null
$log = Join-Path $logDir 'web-serve.log'
$errLog = Join-Path $logDir 'stderr.log'
function Write-Log($text) { Add-Content -Encoding utf8 $log "$((Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')) $text" }

# Build the site once if it's missing (for example after a fresh clone).
if (-not (Test-Path (Join-Path $site 'index.html'))) {
    & cmd.exe /d /c "node.exe scripts\web.mjs 2>>`"$errLog`"" | Out-Null
    Write-Log "built the site (exit code $LASTEXITCODE)"
}

$crashes = @()
while ($true) {
    # cmd.exe appends stderr, so PowerShell never wraps its lines as errors.
    & cmd.exe /d /c "node.exe scripts\web-serve.mjs `"$site`" 18451 2>>`"$errLog`"" | Out-Null
    $code = $LASTEXITCODE
    $now = Get-Date
    Write-Log "server exited with code $code"
    $crashes = @($crashes | Where-Object { $_ -gt $now.AddMinutes(-10) }) + $now
    if ($crashes.Count -ge 5) {
        Write-Log '5 crashes in 10 minutes: not restarting'
        exit $code
    }
    Start-Sleep -Seconds 5
}
