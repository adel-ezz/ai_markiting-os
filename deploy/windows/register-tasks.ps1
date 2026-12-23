<#
.SYNOPSIS
  (Re)registers the AI Marketing OS scheduled tasks under \AMOS\ (called by install/upgrade).
  API: at startup, restarts on failure. Backup: daily 02:15. Retention: daily 03:15.
  All run as NT AUTHORITY\LOCAL SERVICE (no interactive rights, no admin rights).
#>
param(
    [string]$InstallDir = (Join-Path $env:ProgramFiles 'AMOS'),
    [string]$DataDir = (Join-Path $env:ProgramData 'AMOS')
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'AmosCommon.psm1') -Force
Assert-Administrator
$scripts = Join-Path (Get-AmosCurrentRelease -InstallDir $InstallDir) 'deploy\windows'
$ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$principal = New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\LOCAL SERVICE' -LogonType ServiceAccount -RunLevel Limited

function Register-AmosTask($Name, $Script, $Trigger, $ExtraArgs = '') {
    $action = New-ScheduledTaskAction -Execute $ps -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$(Join-Path $scripts $Script)`" -DataDir `"$DataDir`" $ExtraArgs"
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew `
        -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
    Register-ScheduledTask -TaskPath '\AMOS\' -TaskName $Name -Action $action -Trigger $Trigger `
        -Principal $principal -Settings $settings -Force | Out-Null
}
Register-AmosTask 'API' 'start-amos.ps1' (New-ScheduledTaskTrigger -AtStartup)
Register-AmosTask 'Backup' 'backup.ps1' (New-ScheduledTaskTrigger -Daily -At '02:15')
Register-AmosTask 'Retention' 'amos-cli.ps1' (New-ScheduledTaskTrigger -Daily -At '03:15') '-Command retention'
Write-Host 'Scheduled tasks registered under \AMOS\.'
