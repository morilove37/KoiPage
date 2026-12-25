param([string]$NodePath = '')

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$appPath = Join-Path $projectRoot 'src-tauri\target\debug\galgame-manager.exe'
$vitePath = Join-Path $projectRoot 'node_modules\vite\bin\vite.js'
$mutex = New-Object System.Threading.Mutex($false, 'Local\KoiPageDesktopLauncher')
$ownsMutex = $false

function Test-AppFrontend {
    try {
        $page = Invoke-WebRequest -Uri 'http://127.0.0.1:14200' -UseBasicParsing -TimeoutSec 2
        return $page.Content.Contains('/src/main.tsx') -and $page.Content.Contains('KoiPage')
    } catch {
        return $false
    }
}

try {
    try { $ownsMutex = $mutex.WaitOne(30000) }
    catch [System.Threading.AbandonedMutexException] { $ownsMutex = $true }
    if (-not $ownsMutex) { throw 'Another KoiPage launch is still in progress. Please try again shortly.' }
    if (-not (Test-Path -LiteralPath $appPath -PathType Leaf)) {
        throw 'The development app is missing. Build the desktop app before using this shortcut.'
    }

    if (-not (Test-AppFrontend)) {
        if (-not $NodePath) { $NodePath = (Get-Command node.exe -ErrorAction Stop).Source }
        if (-not (Test-Path -LiteralPath $NodePath -PathType Leaf)) { throw 'Node.js could not be found.' }
        if (-not (Test-Path -LiteralPath $vitePath -PathType Leaf)) { throw 'Frontend dependencies are missing. Run pnpm install in the project folder.' }
        $listeners = @(Get-NetTCPConnection -LocalPort 14200 -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.OwningProcess -gt 0 } | Select-Object -ExpandProperty OwningProcess -Unique)
        foreach ($ownerPid in $listeners) {
            $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $ownerPid" -ErrorAction SilentlyContinue
            if ($proc -and $proc.CommandLine -and $proc.CommandLine.IndexOf($vitePath, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
                Stop-Process -Id $ownerPid -Force -ErrorAction SilentlyContinue
            } else {
                $procName = if ($proc -and $proc.Name) { $proc.Name } else { 'unknown process' }
                throw ("Port 14200 is already occupied by {0} (PID {1}). Stop that process and try again." -f $procName, $ownerPid)
            }
        }
        if ($listeners.Count -gt 0) {
            $releaseDeadline = [DateTime]::UtcNow.AddSeconds(3)
            while ((Get-NetTCPConnection -LocalPort 14200 -State Listen -ErrorAction SilentlyContinue) -and [DateTime]::UtcNow -lt $releaseDeadline) {
                Start-Sleep -Milliseconds 150
            }
        }
        $logDirectory = Join-Path $projectRoot '.tmp\logs'
        New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
        $server = Start-Process -FilePath $NodePath -ArgumentList @(('"{0}"' -f $vitePath), '--host', '127.0.0.1') -WorkingDirectory $projectRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logDirectory 'desktop-vite.log') -RedirectStandardError (Join-Path $logDirectory 'desktop-vite-error.log') -PassThru
        $deadline = [DateTime]::UtcNow.AddSeconds(25)
        while (-not (Test-AppFrontend)) {
            if ($server.HasExited) { throw ('The local frontend service failed to start. See {0}' -f $logDirectory) }
            if ([DateTime]::UtcNow -gt $deadline) {
                Stop-Process -Id $server.Id -ErrorAction SilentlyContinue
                throw ('The local frontend service did not become ready. See {0}' -f $logDirectory)
            }
            Start-Sleep -Milliseconds 250
        }
    }

    # A dev WebView may use different browser flags from the installed copy.
    # Separate its browser cache so both environments can initialize correctly.
    if (-not $env:WEBVIEW2_USER_DATA_FOLDER) {
        $env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $env:LOCALAPPDATA 'KoiPage\webview2-development'
    }

    # Let the app's atomic single-instance guard handle both first launch and
    # re-launch. It owns the notice, tray restore and foreground handoff.
    Start-Process -FilePath $appPath -WorkingDirectory $projectRoot -WindowStyle Normal | Out-Null
} catch {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show($_.Exception.Message, 'KoiPage', 'OK', 'Error') | Out-Null
    exit 1
} finally {
    if ($ownsMutex) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
