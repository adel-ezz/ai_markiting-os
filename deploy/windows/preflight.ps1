<#
.SYNOPSIS
  Checks that this computer is ready for AI Marketing OS before anything is changed.
.DESCRIPTION
  Read-only. Prints one line per check with a plain-language fix and returns an object per check
  (use -Quiet to suppress the table). Exit code 0 when every required check passed, 1 otherwise.
  Checks: Windows version, PowerShell, administrator rights, Node.js 22+, PostgreSQL 16+ (bin
  folder and running service), free port, free disk space, existing installation, release files.
#>
[CmdletBinding()]
param(
    [string]$DataDir = (Join-Path $env:ProgramData 'AMOS'),
    [string]$PgBin = $(if ($env:PGBIN) { $env:PGBIN } else { (Get-ChildItem 'C:\Program Files\PostgreSQL\*\bin' -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1).FullName }),
    [int]$Port = 8080,
    [int]$MinFreeGb = 5,
    [switch]$Quiet,
    [switch]$PassThru
)
$ErrorActionPreference = 'Stop'
$results = New-Object System.Collections.Generic.List[object]
function Add-Check([string]$Name, [bool]$Ok, [string]$Detail, [string]$Fix, [switch]$Warning) {
    $results.Add([pscustomobject]@{
        Check = $Name; Status = $(if ($Ok) { 'OK' } elseif ($Warning) { 'WARN' } else { 'FAIL' })
        Detail = $Detail; Fix = $(if ($Ok) { '' } else { $Fix })
    })
}

# Windows 10 / 11 (build 10240+) or Windows Server 2016+.
$os = [Environment]::OSVersion.Version
$caption = try { (Get-CimInstance Win32_OperatingSystem).Caption } catch { "Windows $os" }
Add-Check 'Windows version' ($os.Major -ge 10) $caption 'Windows 10, Windows 11 or Windows Server 2016 or later is required.'

Add-Check 'PowerShell' ($PSVersionTable.PSVersion -ge [version]'5.1') "$($PSVersionTable.PSVersion)" 'Install Windows PowerShell 5.1 (included with Windows 10/11).'

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
Add-Check 'Administrator' $admin $(if ($admin) { 'elevated' } else { 'not elevated' }) 'Right-click PowerShell and choose "Run as administrator".'

$node = Get-Command node -ErrorAction SilentlyContinue
$nodeMajor = 0
if ($node) { $v = (& $node.Source --version | Out-String).Trim(); if ($v -match '^v(\d+)\.') { $nodeMajor = [int]$Matches[1] } }
Add-Check 'Node.js 22+' ($nodeMajor -ge 22) $(if ($node) { "v$nodeMajor ($($node.Source))" } else { 'not found' }) 'Install Node.js 22 LTS from nodejs.org (Windows Installer, .msi), then open a new PowerShell window.'

$psql = if ($PgBin) { Join-Path $PgBin 'psql.exe' } else { '' }
$pgMajor = 0
if ($psql -and (Test-Path $psql)) { $pv = (& $psql --version | Out-String); if ($pv -match '(\d+)\.\d+') { $pgMajor = [int]$Matches[1] } }
Add-Check 'PostgreSQL 16+' ($pgMajor -ge 16) $(if ($pgMajor) { "$pgMajor ($PgBin)" } else { 'not found' }) 'Install PostgreSQL 16 or later (EDB installer from postgresql.org); note the password you choose for the "postgres" user.'

$svc = Get-Service -Name 'postgresql*' -ErrorAction SilentlyContinue | Select-Object -First 1
Add-Check 'PostgreSQL running' ($svc -and $svc.Status -eq 'Running') $(if ($svc) { "$($svc.Name): $($svc.Status)" } else { 'no service' }) 'Start the PostgreSQL service (services.msc) and set it to start automatically.'

$portFree = $true
try { $l = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $Port); $l.Start(); $l.Stop() } catch { $portFree = $false }
Add-Check "Port $Port free" $portFree $(if ($portFree) { 'free' } else { 'in use' }) "Close the program using port $Port, or choose another port (-Port)."

$drive = [IO.Path]::GetPathRoot($DataDir)
$freeGb = try { [math]::Round((New-Object IO.DriveInfo $drive).AvailableFreeSpace / 1GB, 1) } catch { 0 }
Add-Check 'Disk space' ($freeGb -ge $MinFreeGb) "$freeGb GB free on $drive" "Free at least $MinFreeGb GB on $drive (data, assets and backups)." -Warning

$existing = Test-Path (Join-Path $DataDir 'config\secrets.dpapi')
Add-Check 'No existing install' (-not $existing) $(if ($existing) { "found in $DataDir" } else { 'none' }) 'AI Marketing OS is already installed: use upgrade.ps1, or uninstall.ps1 first.'

$release = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$hasRelease = (Test-Path (Join-Path $release 'VERSION')) -and (Test-Path (Join-Path $release 'app')) -and (Test-Path (Join-Path $release 'MANIFEST.sha256'))
Add-Check 'Release files' $hasRelease $release 'Run this from an extracted release package (it contains VERSION, app and MANIFEST.sha256).'

if (-not $Quiet) { $results | Format-Table -AutoSize -Wrap | Out-String -Width 160 | Write-Host }
$failed = @($results | Where-Object Status -eq 'FAIL')
if ($PassThru) { return $results }
if ($failed.Count -gt 0) {
    if (-not $Quiet) { Write-Host "$($failed.Count) check(s) failed. Fix them and run this again." -ForegroundColor Red }
    exit 1
}
if (-not $Quiet) { Write-Host 'All required checks passed.' -ForegroundColor Green }
exit 0
