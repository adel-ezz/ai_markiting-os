<#
.SYNOPSIS
  Removes the scheduled tasks and program files (administrator). Data (database, assets, backups,
  config with the DPAPI-protected key) is KEPT unless -RemoveData is given; the database itself is
  never dropped by this script.
#>
param([string]$InstallDir = (Join-Path $env:ProgramFiles 'AMOS'), [string]$DataDir = (Join-Path $env:ProgramData 'AMOS'), [switch]$RemoveData)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'AmosCommon.psm1') -Force
Assert-Administrator
$paths = Get-AmosPaths -DataDir $DataDir
if (Test-Path $paths.Env) { Stop-AmosApi -Paths $paths }
Get-ScheduledTask -TaskPath '\AMOS\' -ErrorAction SilentlyContinue | Unregister-ScheduledTask -Confirm:$false
Remove-Item -Recurse -Force $InstallDir -ErrorAction SilentlyContinue
if ($RemoveData) { Remove-Item -Recurse -Force $DataDir }
Write-Host ('Uninstalled. ' + $(if ($RemoveData) { 'Data removed; the PostgreSQL database "amos" still exists.' } else { "Data kept in $DataDir." }))
