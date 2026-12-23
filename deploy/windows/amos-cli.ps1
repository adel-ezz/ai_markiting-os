<#
.SYNOPSIS
  Runs an AI Marketing OS command with the right database login, without exposing secrets.
.PARAMETER Command
  admin:create  create a platform administrator (prompts for email and password)
  retention     purge data past its retention window (maintenance login)
  keys:rotate   re-wrap stored data keys to the active master key (maintenance login)
  migrate       apply database migrations (schema owner)
#>
param(
    [Parameter(Mandatory)][ValidateSet('admin:create', 'retention', 'keys:rotate', 'migrate')][string]$Command,
    [string]$DataDir = (Join-Path $env:ProgramData 'AMOS')
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'AmosCommon.psm1') -Force
$paths = Get-AmosPaths -DataDir $DataDir
$cfg = Read-AmosEnv $paths.Env
$app = Join-Path (Get-AmosCurrentRelease -InstallDir $cfg['INSTALL_DIR']) 'app'
switch ($Command) {
    'admin:create' {
        $envs = Get-AmosRuntimeEnv -Paths $paths -As api
        # Non-interactive use (automation): AMOS_ADMIN_EMAIL / AMOS_ADMIN_PASSWORD in the caller's env.
        $envs['AMOS_ADMIN_EMAIL'] = if ($env:AMOS_ADMIN_EMAIL) { $env:AMOS_ADMIN_EMAIL } else { Read-Host 'Administrator email' }
        if ($env:AMOS_ADMIN_PASSWORD) { $envs['AMOS_ADMIN_PASSWORD'] = $env:AMOS_ADMIN_PASSWORD }
        else {
            $pw = Read-Host -AsSecureString 'Administrator password (12+ characters)'
            $envs['AMOS_ADMIN_PASSWORD'] = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($pw))
        }
        $script = 'dist\cli\create-admin.js'
    }
    'retention' { $envs = Get-AmosRuntimeEnv -Paths $paths -As maintenance; $script = 'dist\cli\retention.js' }
    'keys:rotate' { $envs = Get-AmosRuntimeEnv -Paths $paths -As maintenance; $script = 'dist\cli\rotate-keys.js' }
    'migrate' { $envs = Get-AmosRuntimeEnv -Paths $paths -As owner; $script = 'dist\database\migrate.js' }
}
$code = Invoke-AmosNode -NodeExe $cfg['NODE_EXE'] -Script $script -Env $envs -WorkingDir $app
exit $code
