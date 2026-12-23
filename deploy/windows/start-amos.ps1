<#
.SYNOPSIS
  Launcher run by the "\AMOS\API" scheduled task as LOCAL SERVICE. Decrypts secrets into this
  process only, starts the API of the current release, records its PID (so stop/upgrade can end it
  reliably) and writes its output to logs\api-<timestamp>.log (20 most recent kept).
#>
param([string]$DataDir = (Join-Path $env:ProgramData 'AMOS'))
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'AmosCommon.psm1') -Force
$paths = Get-AmosPaths -DataDir $DataDir
$cfg = Read-AmosEnv $paths.Env
$releaseDir = Get-AmosCurrentRelease -InstallDir $cfg['INSTALL_DIR']
$envs = Get-AmosRuntimeEnv -Paths $paths -As api
$envs['WEB_DIST_DIR'] = Join-Path $releaseDir 'web'
foreach ($k in $envs.Keys) { [Environment]::SetEnvironmentVariable($k, $envs[$k], 'Process') }

Get-ChildItem $paths.Logs -Filter 'api-*.log' -ErrorAction SilentlyContinue |
    Sort-Object Name -Descending | Select-Object -Skip 40 | Remove-Item -ErrorAction SilentlyContinue
$stamp = '{0:yyyyMMdd-HHmmss}' -f (Get-Date)
$p = Start-Process -FilePath $cfg['NODE_EXE'] -ArgumentList 'dist\main.js' -WorkingDirectory (Join-Path $releaseDir 'app') `
    -NoNewWindow -PassThru -RedirectStandardOutput (Join-Path $paths.Logs "api-$stamp.out.log") `
    -RedirectStandardError (Join-Path $paths.Logs "api-$stamp.err.log")
Set-Content -Path (Join-Path $paths.Logs 'api.pid') -Value $p.Id
$p.WaitForExit()
exit $p.ExitCode
