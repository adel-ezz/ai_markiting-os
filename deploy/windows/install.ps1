<#
.SYNOPSIS
  Installs AI Marketing OS on Windows 10/11 or Windows Server (docs/WINDOWS_DEPLOYMENT.md).
.DESCRIPTION
  Run from an elevated PowerShell inside an extracted release folder. Prerequisites: Node.js 22 LTS
  and PostgreSQL 16 (installed and running). The script:
    1. copies the release to <InstallDir>\releases\<version> and records it as current;
    2. creates <DataDir> (config, assets, logs, backups) with restricted permissions;
    3. generates the master encryption key and database passwords and stores them with Windows
       DPAPI (machine scope) in config\secrets.dpapi, readable only by SYSTEM, Administrators and
       the LOCAL SERVICE account the API runs as;
    4. provisions PostgreSQL (deploy\sql): schema owner, database, migrations, least-privilege
       logins for the API, maintenance and backups;
    5. registers scheduled tasks: the API at startup (auto-restart), daily backup and retention;
    6. starts the API and waits until it is healthy.
  The PostgreSQL superuser password is used only during installation and is never stored.
.EXAMPLE
  .\deploy\windows\install.ps1 -LocalOnly -SmtpHost smtp.example.com -SmtpUser amos
.EXAMPLE
  .\deploy\windows\install.ps1 -PublicUrl https://amos.example.com -SmtpHost smtp.example.com -SmtpUser amos -LicenseFile C:\Temp\license.txt
#>
[CmdletBinding()]
param(
    [string]$InstallDir = (Join-Path $env:ProgramFiles 'AMOS'),
    [string]$DataDir = (Join-Path $env:ProgramData 'AMOS'),
    [string]$PgBin = $(if ($env:PGBIN) { $env:PGBIN } else { (Get-ChildItem 'C:\Program Files\PostgreSQL\*\bin' -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1).FullName }),
    [string]$PgHost = '127.0.0.1',
    [int]$PgPort = 5432,
    [string]$PgSuperuser = 'postgres',
    [securestring]$PgSuperuserPassword,
    [int]$Port = 8080,
    [string]$BindAddress = '127.0.0.1',
    # Public https URL users open (TLS terminates at a reverse proxy, see the docs).
    [ValidatePattern('^https://')][string]$PublicUrl,
    # Single-computer install: no reverse proxy, the app is reachable only from this computer at
    # http://localhost:<Port> (ADR-0037). Every other production control stays on.
    [switch]$LocalOnly,
    [Parameter(Mandatory)][string]$SmtpHost,
    [int]$SmtpPort = 587,
    [ValidateSet('starttls', 'tls')][string]$SmtpSecurity = 'starttls',
    [string]$SmtpUser = '',
    [securestring]$SmtpPassword,
    [string]$EmailFrom = 'AI Marketing OS <no-reply@localhost>',
    [string]$LicenseFile,
    [switch]$NoStart
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'AmosCommon.psm1') -Force
Assert-Administrator

if ($LocalOnly) {
    if ($PublicUrl) { throw 'Use either -LocalOnly or -PublicUrl, not both.' }
    if ($BindAddress -notin @('127.0.0.1', '::1')) { throw '-LocalOnly requires a loopback -BindAddress (127.0.0.1).' }
    $appUrl = "http://localhost:$Port"
} elseif ($PublicUrl) {
    $appUrl = $PublicUrl
} else {
    throw 'Pass -PublicUrl https://... (server install behind HTTPS) or -LocalOnly (this computer only).'
}

$release = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$version = (Get-Content (Join-Path $release 'VERSION') -TotalCount 1).Trim()
$node = (Get-Command node -ErrorAction Stop).Source
# Parse `node --version` (v22.x.y): Windows PowerShell 5.1 strips quotes from native arguments.
$nodeVersion = (& $node --version | Out-String).Trim()
$nodeMajor = if ($nodeVersion -match '^v(\d+)\.') { [int]$Matches[1] } else { 0 }
if ($nodeMajor -lt 22) { throw "Node.js 22 or later is required (found $nodeMajor)." }
if (-not $PgBin -or -not (Test-Path (Join-Path $PgBin 'psql.exe'))) { throw 'PostgreSQL bin folder not found; pass -PgBin.' }
$paths = Get-AmosPaths -DataDir $DataDir
if (Test-Path $paths.Secrets) { throw "An installation already exists in $DataDir. Use upgrade.ps1 instead." }
if (-not $PgSuperuserPassword) { $PgSuperuserPassword = Read-Host -AsSecureString "Password of PostgreSQL user '$PgSuperuser'" }
$superPw = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($PgSuperuserPassword))

Write-Host "Installing AI Marketing OS $version"
# 1. Release files
$target = Join-Path $InstallDir "releases\$version"
New-Item -ItemType Directory -Force -Path $target | Out-Null
foreach ($part in 'app', 'web', 'deploy', 'docs', 'VERSION', 'MANIFEST.sha256', 'LICENSE') {
    $src = Join-Path $release $part
    if (Test-Path $src) { Copy-Item -Recurse -Force -Path $src -Destination $target }
}
Set-Content -Path (Join-Path $InstallDir 'current.txt') -Value $version
# The service uses its own copy of node.exe, independent of per-user Node installations.
New-Item -ItemType Directory -Force -Path (Join-Path $InstallDir 'runtime') | Out-Null
Copy-Item -Force -Path $node -Destination (Join-Path $InstallDir 'runtime\node.exe')
$node = Join-Path $InstallDir 'runtime\node.exe'
Set-AmosAcl -Path $InstallDir -Service Read

# 2. Data folders
foreach ($d in $paths.Data, $paths.Config, $paths.Assets, $paths.Logs, $paths.Backups) { New-Item -ItemType Directory -Force -Path $d | Out-Null }
Set-AmosAcl -Path $paths.Data -Service Modify
Set-AmosAcl -Path $paths.Config -Service Read
Set-AmosAcl -Path $paths.Backups -Service Modify
if ($LicenseFile) { Copy-Item -LiteralPath $LicenseFile -Destination $paths.License -Force }

# 3. Secrets (DPAPI)
$secrets = @{
    AMOS_ENCRYPTION_KEYS = "1:" + [Convert]::ToBase64String((New-AmosSecret 32))
    OWNER_DB_PASSWORD    = New-AmosPassword
    API_DB_PASSWORD      = New-AmosPassword
    MAINT_DB_PASSWORD    = New-AmosPassword
    BACKUP_DB_PASSWORD   = New-AmosPassword
    SMTP_PASSWORD        = $(if ($SmtpPassword) { [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($SmtpPassword)) } else { '' })
}
Protect-AmosSecrets -Values $secrets -Path $paths.Secrets
Set-AmosAcl -Path $paths.Secrets -Service Read

$origin = $appUrl.TrimEnd('/')
Write-AmosEnv -Path $paths.Env -Values ([ordered]@{
    NODE_ENV = 'production'; API_HOST = $BindAddress; API_PORT = "$Port"; LOG_LEVEL = 'info'
    APP_BASE_URL = $origin; CORS_ORIGINS = $origin
    WEB_DIST_DIR = (Join-Path $target 'web'); ASSET_STORAGE_DIR = $paths.Assets
    AMOS_LICENSE_FILE = $paths.License
    EMAIL_PROVIDER = 'smtp'; EMAIL_FROM = $EmailFrom; SMTP_HOST = $SmtpHost; SMTP_PORT = "$SmtpPort"
    SMTP_SECURITY = $SmtpSecurity; SMTP_USER = $SmtpUser
    PGHOST = $PgHost; PGPORT = "$PgPort"; PG_BIN = $PgBin; NODE_EXE = $node; INSTALL_DIR = $InstallDir
})
Set-AmosAcl -Path $paths.Env -Service Read

# 4. Database: owner + database (superuser), migrations (owner), logins (owner)
$sql = Join-Path $target 'deploy\sql'
Invoke-AmosPsql -PgBin $PgBin -PgHost $PgHost -Port $PgPort -User $PgSuperuser -Password $superPw `
    -File (Join-Path $sql '01-database.sql') -Vars @{ owner_password = $secrets.OWNER_DB_PASSWORD; backup_password = $secrets.BACKUP_DB_PASSWORD }
$superPw = $null
$ownerEnv = Get-AmosRuntimeEnv -Paths $paths -As owner
$code = Invoke-AmosNode -NodeExe $node -Script 'dist\database\migrate.js' -Env $ownerEnv -WorkingDir (Join-Path $target 'app')
if ($code -ne 0) { throw "Database migration failed (exit $code)." }
Invoke-AmosPsql -PgBin $PgBin -PgHost $PgHost -Port $PgPort -User 'amos_owner' -Password $secrets.OWNER_DB_PASSWORD -Database 'amos' `
    -File (Join-Path $sql '03-logins.sql') -Vars @{ api_password = $secrets.API_DB_PASSWORD; maint_password = $secrets.MAINT_DB_PASSWORD }

# 5. Scheduled tasks (run as LOCAL SERVICE, least privilege)
& (Join-Path $PSScriptRoot 'register-tasks.ps1') -InstallDir $InstallDir -DataDir $DataDir

# 6. Start
if (-not $NoStart) {
    if (-not (Start-AmosApi -Paths $paths)) { throw "The API did not become healthy; see the api-*.log files in $($paths.Logs)" }
}
Write-Host ''
Write-Host "Installed $version. Data: $DataDir. Local URL: http://$($BindAddress):$Port"
Write-Host 'Next steps:'
Write-Host '  1. Create the first platform administrator: .\deploy\windows\amos-cli.ps1 admin:create'
Write-Host '  2. Store an offline copy of the master key NOW: .\deploy\windows\export-master-key.ps1 -Destination <USB path>'
if ($LocalOnly) { Write-Host "  3. Open $appUrl in Edge or Chrome on this computer." }
else { Write-Host '  3. Put an HTTPS reverse proxy in front of the local URL (docs/WINDOWS_DEPLOYMENT.md).' }
