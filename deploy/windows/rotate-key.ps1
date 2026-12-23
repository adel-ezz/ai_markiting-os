<#
.SYNOPSIS
  Rotates the master encryption key (PP-09, docs/SECURITY_OPERATIONS.md section 3) (administrator).
.DESCRIPTION
  Adds a new key version and makes it active, restarts the API, re-wraps every stored data key
  (keys:rotate) and, with -Retire, removes the old versions once nothing uses them any more.
  Export the new key afterwards (export-master-key.ps1).
#>
param([string]$DataDir = (Join-Path $env:ProgramData 'AMOS'), [switch]$Retire)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'AmosCommon.psm1') -Force
Assert-Administrator
$paths = Get-AmosPaths -DataDir $DataDir
$cfg = Read-AmosEnv $paths.Env
$sec = Unprotect-AmosSecrets $paths.Secrets
$versions = @($sec['AMOS_ENCRYPTION_KEYS'].Split(',') | ForEach-Object { [int]($_.Split(':')[0]) })
$new = ($versions | Measure-Object -Maximum).Maximum + 1
$sec['AMOS_ENCRYPTION_KEYS'] += ",${new}:" + [Convert]::ToBase64String((New-AmosSecret 32))
Protect-AmosSecrets -Values $sec -Path $paths.Secrets
Set-AmosAcl -Path $paths.Secrets -Service Read
$cfg['AMOS_ENCRYPTION_ACTIVE_KEY_VERSION'] = "$new"
Write-AmosEnv -Values $cfg -Path $paths.Env
Set-AmosAcl -Path $paths.Env -Service Read
Stop-AmosApi -Paths $paths
if (-not (Start-AmosApi -Paths $paths)) { throw 'The API did not restart with the new key.' }
& (Join-Path $PSScriptRoot 'amos-cli.ps1') -Command keys:rotate -DataDir $DataDir
if ($LASTEXITCODE -ne 0) { throw "keys:rotate reported remaining rows (exit $LASTEXITCODE); run it again before retiring." }
if ($Retire) {
    $sec['AMOS_ENCRYPTION_KEYS'] = ($sec['AMOS_ENCRYPTION_KEYS'].Split(',') | Where-Object { $_.StartsWith("${new}:") }) -join ','
    Protect-AmosSecrets -Values $sec -Path $paths.Secrets
    Set-AmosAcl -Path $paths.Secrets -Service Read
    Stop-AmosApi -Paths $paths
    if (-not (Start-AmosApi -Paths $paths)) { throw 'The API did not restart after retiring old keys.' }
}
Write-Host "Key version $new is active. Export it now with export-master-key.ps1."
