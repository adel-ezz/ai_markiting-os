<#
.SYNOPSIS
  Upgrades an installation to the release this script belongs to (administrator).
.DESCRIPTION
  1. verifies every file of the new release against MANIFEST.sha256;
  2. takes a "pre-upgrade" backup (backup.ps1);
  3. copies the release next to the current one (releases\<version>), keeping the old one;
  4. stops the API and applies migrations with the new release (one transaction: a failed
     migration leaves the database unchanged and the old release is started again);
  5. switches current.txt, re-registers the scheduled tasks and starts the API;
  6. if the new API is not healthy, switches back to the previous release and says how to restore
     the pre-upgrade backup (the schema may already be newer than the old release expects).
#>
param([string]$InstallDir = (Join-Path $env:ProgramFiles 'AMOS'), [string]$DataDir = (Join-Path $env:ProgramData 'AMOS'))
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'AmosCommon.psm1') -Force
Assert-Administrator
$paths = Get-AmosPaths -DataDir $DataDir
$cfg = Read-AmosEnv $paths.Env
$release = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$version = (Get-Content (Join-Path $release 'VERSION') -TotalCount 1).Trim()
$previous = (Get-Content (Join-Path $InstallDir 'current.txt') -TotalCount 1).Trim()
if ($version -eq $previous) { throw "Version $version is already installed." }

Write-Host "Verifying release $version"
foreach ($line in Get-Content (Join-Path $release 'MANIFEST.sha256')) {
    $hash, $file = $line -split '  ', 2
    if (-not $file) { continue }
    $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $release $file)).Hash.ToLowerInvariant()
    if ($actual -ne $hash) { throw "Integrity check failed for $file; download the release again." }
}

& (Join-Path $PSScriptRoot 'backup.ps1') -DataDir $DataDir -Label "pre-upgrade-$previous" -Keep 3
$target = Join-Path $InstallDir "releases\$version"
New-Item -ItemType Directory -Force -Path $target | Out-Null
foreach ($part in 'app', 'web', 'deploy', 'docs', 'VERSION', 'MANIFEST.sha256', 'LICENSE') {
    $src = Join-Path $release $part
    if (Test-Path $src) { Copy-Item -Recurse -Force -Path $src -Destination $target }
}
Set-AmosAcl -Path $InstallDir -Service Read

Stop-AmosApi -Paths $paths
$code = Invoke-AmosNode -NodeExe $cfg['NODE_EXE'] -Script 'dist\database\migrate.js' -Env (Get-AmosRuntimeEnv -Paths $paths -As owner) -WorkingDir (Join-Path $target 'app')
if ($code -ne 0) {
    Start-AmosApi -Paths $paths | Out-Null
    throw "Migration failed (exit $code); the database is unchanged and $previous is running again."
}
Set-Content -Path (Join-Path $InstallDir 'current.txt') -Value $version
$cfg['WEB_DIST_DIR'] = Join-Path $target 'web'
Write-AmosEnv -Values $cfg -Path $paths.Env
Set-AmosAcl -Path $paths.Env -Service Read
& (Join-Path $target 'deploy\windows\register-tasks.ps1') -InstallDir $InstallDir -DataDir $DataDir
if (Start-AmosApi -Paths $paths) {
    Write-Host "Upgraded $previous -> $version."
    exit 0
}
Write-Warning "$version did not become healthy; switching back to $previous."
Stop-AmosApi -Paths $paths
Set-Content -Path (Join-Path $InstallDir 'current.txt') -Value $previous
$cfg['WEB_DIST_DIR'] = Join-Path $InstallDir "releases\$previous\web"
Write-AmosEnv -Values $cfg -Path $paths.Env
& (Join-Path $InstallDir "releases\$previous\deploy\windows\register-tasks.ps1") -InstallDir $InstallDir -DataDir $DataDir
Start-AmosApi -Paths $paths | Out-Null
throw "Upgrade rolled back to $previous. If it misbehaves, restore the pre-upgrade backup with restore.ps1."
