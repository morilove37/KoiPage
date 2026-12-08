[CmdletBinding()]
param(
    [ValidateSet('nsis', 'msi', 'all')]
    [string]$Bundles = 'nsis',
    [switch]$SkipChecks,
    [switch]$SkipArchive,
    [string]$ArchiveRoot
)

$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location -LiteralPath $projectRoot

function Get-JsonFile([string]$Path) {
    Get-Content -LiteralPath (Join-Path $projectRoot $Path) -Raw | ConvertFrom-Json
}

$package = Get-JsonFile 'package.json'
$tauri = Get-JsonFile 'src-tauri/tauri.conf.json'
$cargoText = Get-Content -LiteralPath (Join-Path $projectRoot 'src-tauri/Cargo.toml') -Raw
$cargoVersion = [regex]::Match($cargoText, '(?m)^version\s*=\s*"([^"]+)"').Groups[1].Value
if (!$cargoVersion -or $package.version -ne $cargoVersion -or $package.version -ne $tauri.version) {
    throw "Version mismatch: package.json=$($package.version), Cargo.toml=$cargoVersion, tauri.conf.json=$($tauri.version)."
}

$signingDirectory = Join-Path (Join-Path $env:LOCALAPPDATA 'KoiPage') 'signing'
$keyPath = Join-Path $signingDirectory 'koipage-update.key'
$passwordPath = Join-Path $signingDirectory 'password.dpapi'
if (!(Test-Path -LiteralPath $keyPath -PathType Leaf)) { throw "Signing private-key file not found: $keyPath" }
if (!(Test-Path -LiteralPath $passwordPath -PathType Leaf)) { throw "DPAPI password file not found: $passwordPath" }

if (!$SkipChecks) {
    & pnpm.cmd check:release
    if ($LASTEXITCODE -ne 0) { throw "Release checks failed with exit code $LASTEXITCODE." }
    & pnpm.cmd check:ipc
    if ($LASTEXITCODE -ne 0) { throw "IPC checks failed with exit code $LASTEXITCODE." }
}

$securePassword = $null
$passwordPointer = [IntPtr]::Zero
try {
    # password.dpapi is a Windows-user-protected SecureString payload.
    $securePassword = ConvertTo-SecureString ([System.IO.File]::ReadAllText($passwordPath).Trim())
    $passwordPointer = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
    $env:TAURI_SIGNING_PRIVATE_KEY = $keyPath
    $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPointer)

    $tauriBundles = if ($Bundles -eq 'all') { @('nsis', 'msi') } else { @($Bundles) }
    & pnpm.cmd tauri build --bundles @($tauriBundles)
    if ($LASTEXITCODE -ne 0) { throw "Tauri build failed with exit code $LASTEXITCODE." }

    $installerPatterns = switch ($Bundles) {
        'nsis' { @('*_x64-setup.exe') }
        'msi' { @('*_x64_zh-CN.msi') }
        'all' { @('*_x64-setup.exe', '*_x64_zh-CN.msi') }
    }
    $artifactDirectory = Join-Path $projectRoot 'src-tauri/target/release/bundle'
    foreach ($installerPattern in $installerPatterns) {
        $installers = Get-ChildItem -LiteralPath $artifactDirectory -Filter $installerPattern -Recurse -File |
            Where-Object { $_.Name -like "*$($package.releaseVersion)*" -or $_.Name -like "*$($package.version)*" }
        if (!$installers) { throw "Build succeeded but no $installerPattern installer for version $($package.version) was found under $artifactDirectory." }
        foreach ($installer in $installers) {
            $signature = "$($installer.FullName).sig"
            if (!(Test-Path -LiteralPath $signature -PathType Leaf) -or (Get-Item -LiteralPath $signature).Length -eq 0) {
                throw "Updater signature is missing or empty: $signature"
            }
            Write-Output "Verified signed installer: $($installer.FullName)"
            Write-Output "Updater signature: $signature"
        }
    }

    if (!$SkipArchive) {
        if ([string]::IsNullOrWhiteSpace($ArchiveRoot)) {
            $ArchiveRoot = Join-Path (Split-Path $projectRoot -Parent) '本地构建'
        }
        $archiveDirectory = Join-Path $ArchiveRoot ("v{0}" -f $package.version)
        New-Item -ItemType Directory -Force -Path $archiveDirectory | Out-Null

        $archiveNames = @()
        foreach ($installerPattern in $installerPatterns) {
            $installers = Get-ChildItem -LiteralPath $artifactDirectory -Filter $installerPattern -Recurse -File |
                Where-Object { $_.Name -like "*$($package.releaseVersion)*" -or $_.Name -like "*$($package.version)*" }
            foreach ($installer in $installers) {
                Copy-Item -LiteralPath $installer.FullName -Destination $archiveDirectory -Force
                Copy-Item -LiteralPath "$($installer.FullName).sig" -Destination $archiveDirectory -Force
                $archiveNames += $installer.Name
                $archiveNames += "$($installer.Name).sig"
            }
        }

        $releaseNotes = Join-Path $projectRoot "docs/releases/v$($package.version).md"
        if (Test-Path -LiteralPath $releaseNotes -PathType Leaf) {
            Copy-Item -LiteralPath $releaseNotes -Destination (Join-Path $archiveDirectory '更新说明.md') -Force
            $archiveNames += '更新说明.md'
        }
        Copy-Item -LiteralPath (Join-Path $projectRoot 'LICENSE') -Destination $archiveDirectory -Force
        $archiveNames += 'LICENSE'

        $hashes = [ordered]@{}
        foreach ($name in $archiveNames) {
            $hashes[$name] = (Get-FileHash -LiteralPath (Join-Path $archiveDirectory $name) -Algorithm SHA256).Hash.ToLower()
        }
        $buildInfo = [ordered]@{
            version        = $package.version
            displayVersion = $package.releaseVersion
            builtAtLocal   = (Get-Date).ToString('yyyy-MM-dd HH:mm zzz')
            source         = 'local-worktree'
            environment    = [ordered]@{ pnpm = (& pnpm.cmd -v); rustc = (& rustc -V); node = (& node -v) }
            artifacts      = [ordered]@{ nsis = ($Bundles -ne 'msi'); msi = ($Bundles -ne 'nsis'); updaterManifestPublished = $false }
            signatures     = [ordered]@{ updaterSignatureFilePresent = $true; authenticode = $false }
            msi            = [ordered]@{
                identifier     = $tauri.identifier
                productVersion = $package.version
                upgradeCode    = $tauri.bundle.windows.wix.upgradeCode
            }
            sha256         = $hashes
            status         = 'local-build-only'
            published      = $false
        }
        $buildInfoPath = Join-Path $archiveDirectory 'build-info.json'
        $buildInfo | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $buildInfoPath -Encoding utf8

        $sumsPath = Join-Path $archiveDirectory 'SHA256SUMS.txt'
        $sumLines = foreach ($name in @($archiveNames + 'build-info.json')) {
            $hash = if ($hashes.Contains($name)) { $hashes[$name] } else { (Get-FileHash -LiteralPath (Join-Path $archiveDirectory $name) -Algorithm SHA256).Hash.ToLower() }
            "$hash  $name"
        }
        $sumLines | Set-Content -LiteralPath $sumsPath -Encoding utf8
        Write-Output "Archived local build: $archiveDirectory"
    }
}
finally {
    Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY -ErrorAction SilentlyContinue
    Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue
    if ($passwordPointer -ne [IntPtr]::Zero) {
        [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer)
    }
    if ($null -ne $securePassword) { $securePassword.Dispose() }
}
