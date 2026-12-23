<#
.SYNOPSIS
  Restores a backup folder created by backup.ps1 (administrator; needs the PostgreSQL superuser).
.DESCRIPTION
  Stops the API, replaces the database with the dump (superuser, because restoring into tables
  with row-level security requires it), recreates the least-privileged logins, re-applies
  migrations, restores the asset files and starts the API.
  On a NEW machine: run install.ps1 -NoStart first, then this script with -MasterKeyFile pointing
  at the key exported from the original installation; without the same key, stored credentials,
  MFA secrets and lead contact details cannot be decrypted.
#>
param(
    [Parameter(Mandatory)][string]$BackupDir,
    [string]$DataDir = (Join-Path $env:ProgramData 'AMOS'),
    [string]$PgSuperuser = 'postgres',
    [securestring]$PgSuperuserPassword,
    [string]$MasterKeyFile
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'AmosCommon.psm1') -Force
Assert-Administrator
$paths = Get-AmosPaths -DataDir $DataDir
$cfg = Read-AmosEnv $paths.Env
$sec = Unprotect-AmosSecrets $paths.Secrets
$dump = Join-Path $BackupDir 'amos.dump'
if (-not (Test-Path $dump)) { throw "No amos.dump in $BackupDir" }
if (-not $PgSuperuserPassword) { $PgSuperuserPassword = Read-Host -AsSecureString "Password of PostgreSQL user '$PgSuperuser'" }
$superPw = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($PgSuperuserPassword))
if ($MasterKeyFile) {
    $key = (Get-Content -LiteralPath $MasterKeyFile -TotalCount 1).Trim()
    if ($key -notmatch '^\d+:[A-Za-z0-9+/=]{44}(,\d+:[A-Za-z0-9+/=]{44})*$') { throw 'The master key file is not in the expected format.' }
    $sec['AMOS_ENCRYPTION_KEYS'] = $key
    Protect-AmosSecrets -Values $sec -Path $paths.Secrets
    Set-AmosAcl -Path $paths.Secrets -Service Read
}

Stop-AmosApi -Paths $paths
$release = Get-AmosCurrentRelease -InstallDir $cfg['INSTALL_DIR']
$sql = Join-Path $release 'deploy\sql'
$pg = @{ PgBin = $cfg['PG_BIN']; PgHost = $cfg['PGHOST']; Port = [int]$cfg['PGPORT'] }
$drop = Join-Path $env:TEMP 'amos-drop.sql'
Set-Content $drop 'DROP DATABASE IF EXISTS amos WITH (FORCE);'
Invoke-AmosPsql @pg -User $PgSuperuser -Password $superPw -File $drop
Remove-Item $drop
Invoke-AmosPsql @pg -User $PgSuperuser -Password $superPw -File (Join-Path $sql '01-database.sql') `
    -Vars @{ owner_password = $sec['OWNER_DB_PASSWORD']; backup_password = $sec['BACKUP_DB_PASSWORD'] }
Invoke-AmosPsql @pg -User $PgSuperuser -Password $superPw -File (Join-Path $sql '02-restore-roles.sql')
$env:PGPASSWORD = $superPw
try {
    & (Join-Path $cfg['PG_BIN'] 'pg_restore.exe') --exit-on-error -h $cfg['PGHOST'] -p $cfg['PGPORT'] -U $PgSuperuser -d amos $dump
    if ($LASTEXITCODE -ne 0) { throw "pg_restore failed (exit $LASTEXITCODE)" }
} finally { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue; $superPw = $null }
# 01 resets the owner and backup passwords; 03 resets the API and maintenance logins.
Invoke-AmosPsql @pg -User 'amos_owner' -Password $sec['OWNER_DB_PASSWORD'] -Database 'amos' -File (Join-Path $sql '03-logins.sql') `
    -Vars @{ api_password = $sec['API_DB_PASSWORD']; maint_password = $sec['MAINT_DB_PASSWORD'] }
$code = Invoke-AmosNode -NodeExe $cfg['NODE_EXE'] -Script 'dist\database\migrate.js' -Env (Get-AmosRuntimeEnv -Paths $paths -As owner) -WorkingDir (Join-Path $release 'app')
if ($code -ne 0) { throw "Migration after restore failed (exit $code)" }
if (Test-Path (Join-Path $BackupDir 'assets')) {
    & robocopy (Join-Path $BackupDir 'assets') $paths.Assets /MIR /R:2 /W:2 /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "Asset restore failed (robocopy exit $LASTEXITCODE)" }
}
if (-not (Start-AmosApi -Paths $paths)) { throw 'The API did not become healthy after the restore.' }
Write-Host "Restored $BackupDir and restarted the API."
