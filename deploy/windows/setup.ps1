<#
.SYNOPSIS
  Guided installation of AI Marketing OS: checks, questions, install, first administrator.
.DESCRIPTION
  The simplest way to install. Run from an elevated PowerShell inside the extracted release:

    powershell -ExecutionPolicy Bypass -File .\deploy\windows\setup.ps1

  It (1) runs preflight.ps1 and stops with plain-language fixes if something is missing; (2) asks
  whether this is a single-computer install (http://localhost, nothing exposed to the network)
  or a server behind an HTTPS address; (3) asks for the email (SMTP) settings used for password
  resets and verification; (4) runs install.ps1, which provisions PostgreSQL, secrets (DPAPI),
  the Windows service tasks, daily backups and starts the app; (5) creates the first platform
  administrator; (6) offers to save an offline copy of the master key; (7) opens the browser.

  Every answer can also be passed as a parameter; with -NonInteractive nothing is asked and
  missing required values are an error (used by CI). Passwords are never echoed or written to disk
  in plain text.
#>
[CmdletBinding()]
param(
    [ValidateSet('local', 'server')][string]$Mode,
    [string]$PublicUrl,
    [int]$Port = 8080,
    [string]$SmtpHost,
    [int]$SmtpPort = 587,
    [ValidateSet('starttls', 'tls')][string]$SmtpSecurity = 'starttls',
    [string]$SmtpUser,
    [securestring]$SmtpPassword,
    [string]$EmailFrom,
    [securestring]$PgSuperuserPassword,
    [string]$PgBin,
    [string]$LicenseFile,
    [string]$AdminEmail,
    [securestring]$AdminPassword,
    [string]$MasterKeyCopy,
    [switch]$NonInteractive,
    [switch]$NoBrowser
)
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
function Ask([string]$Prompt, [string]$Default = '') {
    if ($NonInteractive) { if ($Default) { return $Default } throw "Missing value: $Prompt" }
    $suffix = if ($Default) { " [$Default]" } else { '' }
    $a = Read-Host "$Prompt$suffix"
    if ([string]::IsNullOrWhiteSpace($a)) { return $Default } else { return $a.Trim() }
}
function AskSecret([string]$Prompt, [switch]$Optional) {
    if ($NonInteractive) { if ($Optional) { return $null } throw "Missing value: $Prompt" }
    $s = Read-Host -AsSecureString $Prompt
    if ($s.Length -eq 0 -and -not $Optional) { throw "$Prompt is required." }
    if ($s.Length -eq 0) { return $null } else { return $s }
}
function Plain([securestring]$s) {
    if (-not $s) { return '' }
    return [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))
}

Write-Host ''
Write-Host '=== AI Marketing OS setup ===' -ForegroundColor Cyan
Write-Host 'Step 1 of 6: checking this computer'
$pre = @{ Port = $Port }
if ($PgBin) { $pre.PgBin = $PgBin }
& (Join-Path $here 'preflight.ps1') @pre
if ($LASTEXITCODE -ne 0) { throw 'Setup stopped: fix the failed checks above, then run setup.ps1 again.' }

Write-Host ''
Write-Host 'Step 2 of 6: how will people open the app?'
if (-not $Mode) {
    Write-Host '  local  = only on this computer, at http://localhost (simplest; nothing is exposed to the network)'
    Write-Host '  server = colleagues open it at an https:// address (you need a domain and an HTTPS reverse proxy)'
    $Mode = Ask 'Choose local or server' 'local'
    if ($Mode -notin @('local', 'server')) { throw "Unknown choice '$Mode'." }
}
if ($Mode -eq 'server' -and -not $PublicUrl) { $PublicUrl = Ask 'Public https:// address (for example https://amos.example.com)' }
if ($Mode -eq 'server' -and $PublicUrl -notmatch '^https://') { throw 'The public address must start with https://' }

Write-Host ''
Write-Host 'Step 3 of 6: email delivery (password resets, verification, invitations)'
Write-Host '  Use your mail provider''s SMTP settings; Gmail and Outlook require an app password.'
if (-not $SmtpHost) { $SmtpHost = Ask 'SMTP server (for example smtp.gmail.com)' }
if (-not $PSBoundParameters.ContainsKey('SmtpPort') -and -not $NonInteractive) { $SmtpPort = [int](Ask 'SMTP port' "$SmtpPort") }
if (-not $PSBoundParameters.ContainsKey('SmtpUser')) { $SmtpUser = Ask 'SMTP user name (blank if none)' ' ' ; $SmtpUser = $SmtpUser.Trim() }
if (-not $SmtpPassword -and $SmtpUser) { $SmtpPassword = AskSecret 'SMTP password or app password' -Optional }
if (-not $EmailFrom) { $EmailFrom = Ask 'Sender shown on emails' $(if ($SmtpUser -match '@') { "AI Marketing OS <$SmtpUser>" } else { 'AI Marketing OS <no-reply@localhost>' }) }

Write-Host ''
Write-Host 'Step 4 of 6: installing (database, secrets, service, daily backups)'
if (-not $PgSuperuserPassword) { $PgSuperuserPassword = AskSecret 'Password of the PostgreSQL "postgres" user (used once, never stored)' }
$install = @{
    Port = $Port; SmtpHost = $SmtpHost; SmtpPort = $SmtpPort; SmtpSecurity = $SmtpSecurity
    SmtpUser = $SmtpUser; EmailFrom = $EmailFrom; PgSuperuserPassword = $PgSuperuserPassword
}
if ($Mode -eq 'local') { $install.LocalOnly = $true } else { $install.PublicUrl = $PublicUrl }
if ($SmtpPassword) { $install.SmtpPassword = $SmtpPassword }
if ($PgBin) { $install.PgBin = $PgBin }
if (-not $LicenseFile -and -not $NonInteractive) { $LicenseFile = Ask 'License file path (blank: run read-only until you add one)' ' '; $LicenseFile = $LicenseFile.Trim() }
if ($LicenseFile) { $install.LicenseFile = $LicenseFile }
& (Join-Path $here 'install.ps1') @install

Write-Host ''
Write-Host 'Step 5 of 6: first platform administrator'
if (-not $AdminEmail) { $AdminEmail = Ask 'Administrator email' }
if (-not $AdminPassword) { $AdminPassword = AskSecret 'Administrator password (12+ characters, not a common password)' }
$current = Get-Content (Join-Path $env:ProgramFiles 'AMOS\current.txt') -TotalCount 1
$cli = Join-Path $env:ProgramFiles "AMOS\releases\$current\deploy\windows\amos-cli.ps1"
$env:AMOS_ADMIN_EMAIL = $AdminEmail
$env:AMOS_ADMIN_PASSWORD = Plain $AdminPassword
try { & $cli -Command admin:create; $code = $LASTEXITCODE }
finally { Remove-Item Env:AMOS_ADMIN_PASSWORD, Env:AMOS_ADMIN_EMAIL -ErrorAction SilentlyContinue }
if ($code -ne 0) { throw 'Creating the administrator failed (see the message above). Run amos-cli.ps1 admin:create to retry.' }

Write-Host ''
Write-Host 'Step 6 of 6: protect the master key'
Write-Host '  The master key decrypts stored credentials. Without a copy, a broken disk means they are lost.'
if (-not $MasterKeyCopy -and -not $NonInteractive) { $MasterKeyCopy = Ask 'Save a copy to (USB path, blank to do it later)' ' '; $MasterKeyCopy = $MasterKeyCopy.Trim() }
if ($MasterKeyCopy) { & (Join-Path $env:ProgramFiles "AMOS\releases\$current\deploy\windows\export-master-key.ps1") -Destination $MasterKeyCopy }
else { Write-Host '  Later: .\deploy\windows\export-master-key.ps1 -Destination <USB path>' -ForegroundColor Yellow }

$url = if ($Mode -eq 'local') { "http://localhost:$Port" } else { $PublicUrl }
Write-Host ''
Write-Host "Done. Open $url and sign in as $AdminEmail." -ForegroundColor Green
Write-Host 'You will be asked to set up two-factor sign-in (an authenticator app) on first login.'
if (-not $NoBrowser -and -not $NonInteractive) { Start-Process $url }
