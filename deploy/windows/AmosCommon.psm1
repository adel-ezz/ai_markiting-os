# Shared helpers for the AI Marketing OS Windows scripts (docs/WINDOWS_DEPLOYMENT.md).
# Compatible with Windows PowerShell 5.1 and PowerShell 7. Secrets never appear on command lines.
Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'

$script:Entropy = [Text.Encoding]::UTF8.GetBytes('AI-Marketing-OS/secrets/v1')
$script:ServiceAccount = 'NT AUTHORITY\LOCAL SERVICE'

function Get-AmosPaths {
    param([string]$DataDir = (Join-Path $env:ProgramData 'AMOS'))
    [pscustomobject]@{
        Data     = $DataDir
        Config   = Join-Path $DataDir 'config'
        Env      = Join-Path $DataDir 'config\amos.env'
        Secrets  = Join-Path $DataDir 'config\secrets.dpapi'
        License  = Join-Path $DataDir 'config\license.txt'
        Assets   = Join-Path $DataDir 'assets'
        Logs     = Join-Path $DataDir 'logs'
        Backups  = Join-Path $DataDir 'backups'
    }
}

function Assert-Administrator {
    $id = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
    if (-not $id.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'Run this script from an elevated PowerShell (Run as administrator).'
    }
}

function New-AmosSecret {
    param([int]$Bytes = 24)
    $buf = New-Object byte[] $Bytes
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($buf) } finally { $rng.Dispose() }
    return $buf
}

function New-AmosPassword {
    # URL-safe so it can sit in a connection string without escaping.
    return ([Convert]::ToBase64String((New-AmosSecret 24))).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

function Protect-AmosSecrets {
    param([Parameter(Mandatory)][hashtable]$Values, [Parameter(Mandatory)][string]$Path)
    Add-Type -AssemblyName System.Security
    $json = [Text.Encoding]::UTF8.GetBytes(($Values | ConvertTo-Json -Compress))
    # LocalMachine scope: the service account can decrypt; the file ACL decides who may read it.
    $blob = [Security.Cryptography.ProtectedData]::Protect($json, $script:Entropy,
        [Security.Cryptography.DataProtectionScope]::LocalMachine)
    [IO.File]::WriteAllBytes($Path, $blob)
    [Array]::Clear($json, 0, $json.Length)
}

function Unprotect-AmosSecrets {
    param([Parameter(Mandatory)][string]$Path)
    Add-Type -AssemblyName System.Security
    $blob = [IO.File]::ReadAllBytes($Path)
    $json = [Security.Cryptography.ProtectedData]::Unprotect($blob, $script:Entropy,
        [Security.Cryptography.DataProtectionScope]::LocalMachine)
    $obj = [Text.Encoding]::UTF8.GetString($json) | ConvertFrom-Json
    [Array]::Clear($json, 0, $json.Length)
    $table = @{}
    foreach ($p in $obj.PSObject.Properties) { $table[$p.Name] = [string]$p.Value }
    return $table
}

function Set-AmosAcl {
    # Replaces inherited permissions: full control for SYSTEM and Administrators, and the given
    # right for the service account. Used for config (Read) and data folders (Modify).
    param([Parameter(Mandatory)][string]$Path, [ValidateSet('Read', 'Modify', 'None')][string]$Service = 'Read')
    $acl = New-Object Security.AccessControl.DirectorySecurity
    if (Test-Path -LiteralPath $Path -PathType Leaf) { $acl = New-Object Security.AccessControl.FileSecurity }
    $acl.SetAccessRuleProtection($true, $false)
    $inherit = if ($acl -is [Security.AccessControl.DirectorySecurity]) { 'ContainerInherit, ObjectInherit' } else { 'None' }
    foreach ($who in @('NT AUTHORITY\SYSTEM', 'BUILTIN\Administrators')) {
        $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who, 'FullControl', $inherit, 'None', 'Allow')))
    }
    if ($Service -ne 'None') {
        $right = if ($Service -eq 'Modify') { 'Modify' } else { 'ReadAndExecute' }
        $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($script:ServiceAccount, $right, $inherit, 'None', 'Allow')))
    }
    Set-Acl -LiteralPath $Path -AclObject $acl
}

function Read-AmosEnv {
    param([Parameter(Mandatory)][string]$Path)
    $table = [ordered]@{}
    foreach ($line in Get-Content -LiteralPath $Path -Encoding UTF8) {
        if ($line -match '^\s*#' -or $line -notmatch '=') { continue }
        $i = $line.IndexOf('=')
        $table[$line.Substring(0, $i).Trim()] = $line.Substring($i + 1).Trim()
    }
    return $table
}

function Write-AmosEnv {
    param([Parameter(Mandatory)][System.Collections.IDictionary]$Values, [Parameter(Mandatory)][string]$Path)
    $lines = @('# AI Marketing OS settings (no secrets here; secrets are in secrets.dpapi).')
    foreach ($k in $Values.Keys) { $lines += "$k=$($Values[$k])" }
    Set-Content -LiteralPath $Path -Value $lines -Encoding UTF8
}

function Invoke-AmosPsql {
    # Runs psql with the password in PGPASSWORD (never on the command line) and psql variables.
    param(
        [Parameter(Mandatory)][string]$PgBin, [Parameter(Mandatory)][string]$PgHost, [int]$Port = 5432,
        [Parameter(Mandatory)][string]$User, [Parameter(Mandatory)][string]$Password,
        [string]$Database = 'postgres', [Parameter(Mandatory)][string]$File, [hashtable]$Vars = @{}
    )
    $psqlArgs = @('-X', '-q', '-v', 'ON_ERROR_STOP=1', '-h', $PgHost, '-p', "$Port", '-U', $User, '-d', $Database, '-f', $File)
    foreach ($k in $Vars.Keys) { $psqlArgs += @('-v', "$k=$($Vars[$k])") }
    $env:PGPASSWORD = $Password
    try {
        & (Join-Path $PgBin 'psql.exe') @psqlArgs
        if ($LASTEXITCODE -ne 0) { throw "psql failed for $File (exit $LASTEXITCODE)" }
    } finally { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue }
}

function Get-AmosRuntimeEnv {
    # Builds the process environment for the API or a CLI from amos.env + secrets.dpapi.
    param([Parameter(Mandatory)]$Paths, [ValidateSet('api', 'maintenance', 'owner')][string]$As = 'api')
    $cfg = Read-AmosEnv $Paths.Env
    $sec = Unprotect-AmosSecrets $Paths.Secrets
    $db = "$($cfg['PGHOST']):$($cfg['PGPORT'])/amos"
    $login = switch ($As) {
        'api' { "amos_api:$($sec['API_DB_PASSWORD'])" }
        'maintenance' { "amos_maint:$($sec['MAINT_DB_PASSWORD'])" }
        'owner' { "amos_owner:$($sec['OWNER_DB_PASSWORD'])" }
    }
    $envs = @{}
    foreach ($k in $cfg.Keys) { if ($k -notin @('PGHOST', 'PGPORT', 'PG_BIN', 'NODE_EXE', 'INSTALL_DIR')) { $envs[$k] = $cfg[$k] } }
    $envs['DATABASE_URL'] = "postgres://$login@$db"
    $envs['DATABASE_MIGRATION_URL'] = "postgres://amos_owner:$($sec['OWNER_DB_PASSWORD'])@$db"
    $envs['AMOS_ENCRYPTION_KEYS'] = $sec['AMOS_ENCRYPTION_KEYS']
    if ($sec.ContainsKey('SMTP_PASSWORD') -and $sec['SMTP_PASSWORD']) { $envs['SMTP_PASSWORD'] = $sec['SMTP_PASSWORD'] }
    if ($As -ne 'owner') { $envs.Remove('DATABASE_MIGRATION_URL') }
    return $envs
}

function Get-AmosCurrentRelease {
    param([Parameter(Mandatory)][string]$InstallDir)
    $marker = Join-Path $InstallDir 'current.txt'
    if (-not (Test-Path $marker)) { throw "No current release recorded in $marker" }
    return Join-Path $InstallDir ("releases\" + (Get-Content $marker -TotalCount 1).Trim())
}

function Invoke-AmosNode {
    # Runs a Node script of the current release with the given environment; returns the exit code.
    param([Parameter(Mandatory)][string]$NodeExe, [Parameter(Mandatory)][string]$Script,
          [Parameter(Mandatory)][hashtable]$Env, [string]$WorkingDir)
    $saved = @{}
    foreach ($k in $Env.Keys) { $saved[$k] = [Environment]::GetEnvironmentVariable($k, 'Process'); [Environment]::SetEnvironmentVariable($k, $Env[$k], 'Process') }
    try {
        Push-Location $WorkingDir
        & $NodeExe $Script | Out-Host
        return $LASTEXITCODE
    } finally {
        Pop-Location
        foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k], 'Process') }
    }
}

function Wait-AmosHealthy {
    param([Parameter(Mandatory)][string]$Url, [int]$Seconds = 90)
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $deadline) {
        try {
            $r = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 5
            if ($r.StatusCode -eq 200) { return $true }
        } catch { Start-Sleep -Seconds 2 }
    }
    return $false
}

Export-ModuleMember -Function *-Amos*, Assert-Administrator

function Stop-AmosApi {
    param([Parameter(Mandatory)]$Paths)
    Stop-ScheduledTask -TaskPath '\AMOS\' -TaskName 'API' -ErrorAction SilentlyContinue
    $pidFile = Join-Path $Paths.Logs 'api.pid'
    if (Test-Path $pidFile) {
        $id = [int](Get-Content $pidFile -TotalCount 1)
        $proc = Get-Process -Id $id -ErrorAction SilentlyContinue
        if ($proc -and $proc.ProcessName -eq 'node') { Stop-Process -Id $id -Force; $proc.WaitForExit(15000) | Out-Null }
        Remove-Item $pidFile -ErrorAction SilentlyContinue
    }
}

function Start-AmosApi {
    param([Parameter(Mandatory)]$Paths, [int]$Seconds = 90)
    $cfg = Read-AmosEnv $Paths.Env
    Start-ScheduledTask -TaskPath '\AMOS\' -TaskName 'API'
    return (Wait-AmosHealthy -Url "http://$($cfg['API_HOST']):$($cfg['API_PORT'])/api/v1/health/ready" -Seconds $Seconds)
}

Export-ModuleMember -Function Stop-AmosApi, Start-AmosApi
