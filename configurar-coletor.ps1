param([string]$Sc9Url = 'http://127.0.0.1:3000', [switch]$AutoStart)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
if (!(Get-Command node -ErrorAction SilentlyContinue)) { throw 'Instale o Node.js 22.13 ou superior.' }
& node -e "if(require('node:process').versions.node.split('.').map(Number).slice(0,2).reduce((a,b)=>a*1000+b)<22013)process.exit(1)"
if ($LASTEXITCODE -ne 0) { throw 'Requer Node.js 22.13 ou superior.' }
& npm.cmd install --ignore-scripts
if ($LASTEXITCODE -ne 0) { throw 'Não foi possível instalar as dependências. Confira a conexão com o npm.' }
function New-Secret {
  $bytes = New-Object byte[] 32
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  return [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
}
$configFile = Join-Path $PSScriptRoot '.collector-config.json'
if (!(Test-Path -LiteralPath $configFile)) {
  $token = New-Secret
  $password = Read-Host 'Defina a senha do SC9 local' -AsSecureString
  $config = @{
    url = $Sc9Url
    token = (ConvertTo-SecureString $token -AsPlainText -Force | ConvertFrom-SecureString)
    password = ($password | ConvertFrom-SecureString)
    sessionSecret = (ConvertTo-SecureString (New-Secret) -AsPlainText -Force | ConvertFrom-SecureString)
  }
  $config | ConvertTo-Json | Set-Content -LiteralPath $configFile -Encoding UTF8
}
if ($AutoStart) {
  # Somente o usuário conectado: Chrome e MFA exigem uma sessão interativa.
  $launcher = Join-Path $PSScriptRoot 'iniciar-coletor.ps1'
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -File "' + $launcher + '"') -WorkingDirectory $PSScriptRoot
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User ([Security.Principal.WindowsIdentity]::GetCurrent().Name)
  $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
  Register-ScheduledTask -TaskName 'SC9 Portal Collector' -Action $action -Trigger $trigger -Settings $settings -Description 'Atualiza o SC9 usando a sessão autorizada do portal.' | Out-Null
}
Write-Host 'Configuração salva, protegida pelo usuário Windows. Execute iniciar-coletor.ps1 e faça o primeiro login no Chrome.'
