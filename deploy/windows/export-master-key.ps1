<#
.SYNOPSIS
  Writes the master encryption key(s) to a file for OFFLINE safekeeping (administrator).
  Store the file on removable media or in a password manager held by two people, then remove it
  from this machine. Anyone with this file and a database backup can read stored credentials.
#>
param([Parameter(Mandatory)][string]$Destination, [string]$DataDir = (Join-Path $env:ProgramData 'AMOS'))
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'AmosCommon.psm1') -Force
Assert-Administrator
$sec = Unprotect-AmosSecrets (Get-AmosPaths -DataDir $DataDir).Secrets
if (Test-Path -LiteralPath $Destination) { throw 'Refusing to overwrite an existing file.' }
Set-Content -LiteralPath $Destination -Value $sec['AMOS_ENCRYPTION_KEYS'] -NoNewline
Set-AmosAcl -Path $Destination -Service None
Write-Host "Master key written to $Destination. Move it offline now."
