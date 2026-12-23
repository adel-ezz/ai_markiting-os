<#
.SYNOPSIS
  Backs up the database (pg_dump -Fc with the read-only amos_backup login) and the asset files into
  <DataDir>\backups\<timestamp>\. Runs daily as LOCAL SERVICE; can also be run by an administrator.
  The master encryption key is deliberately NOT included: keep it separately (export-master-key.ps1).
#>
param([string]$DataDir = (Join-Path $env:ProgramData 'AMOS'), [int]$Keep = 14, [string]$Label = 'daily')
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'AmosCommon.psm1') -Force
$paths = Get-AmosPaths -DataDir $DataDir
$cfg = Read-AmosEnv $paths.Env
$sec = Unprotect-AmosSecrets $paths.Secrets
$dir = Join-Path $paths.Backups ('{0:yyyyMMdd-HHmmss}-{1}' -f (Get-Date), $Label)
New-Item -ItemType Directory -Force -Path $dir | Out-Null

$env:PGPASSWORD = $sec['BACKUP_DB_PASSWORD']
try {
    & (Join-Path $cfg['PG_BIN'] 'pg_dump.exe') -Fc -h $cfg['PGHOST'] -p $cfg['PGPORT'] -U amos_backup -d amos -f (Join-Path $dir 'amos.dump')
    if ($LASTEXITCODE -ne 0) { throw "pg_dump failed (exit $LASTEXITCODE)" }
} finally { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue }

# robocopy exit codes below 8 mean success.
& robocopy $paths.Assets (Join-Path $dir 'assets') /MIR /R:2 /W:2 /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw "Asset copy failed (robocopy exit $LASTEXITCODE)" }
$version = (Get-Content (Join-Path (Get-AmosCurrentRelease -InstallDir $cfg['INSTALL_DIR']) 'VERSION') -TotalCount 1).Trim()
@{ version = $version; createdAt = (Get-Date).ToUniversalTime().ToString('o'); label = $Label } |
    ConvertTo-Json | Set-Content (Join-Path $dir 'backup.json')

Get-ChildItem $paths.Backups -Directory | Where-Object Name -like "*-$Label" | Sort-Object Name -Descending |
    Select-Object -Skip $Keep | Remove-Item -Recurse -Force
Write-Host "Backup written to $dir"
