# Asisto | Version: 5.00.365 | Fecha: 2026-12-14
# Update the existing agent and extension together. Keep pairing, runtime and profile data.
$ErrorActionPreference = 'Stop'
$agentRoot = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'AsistoSupport'))
$profilesDirectory = Join-Path $agentRoot 'profiles'
$extensionSource = Join-Path $PSScriptRoot 'Extension'
$extensionManifest = Join-Path $extensionSource 'manifest.json'
if (-not (Test-Path -LiteralPath $extensionManifest -PathType Leaf)) { throw 'Falta la extension. Extrae el ZIP completo antes de actualizar.' }
$extensionVersion = (Get-Content -LiteralPath $extensionManifest -Raw | ConvertFrom-Json).version
if ($extensionVersion -notmatch '^\d+\.\d+\.\d+$') { throw 'El paquete tiene un manifiesto de extension invalido.' }
$profiles = @(Get-ChildItem -LiteralPath $profilesDirectory -Directory -ErrorAction Stop | Where-Object { $_.Name -match '^[a-fA-F0-9-]{36}$' })
if (-not $profiles.Count) { throw 'No hay un agente instalado para este usuario de Windows. No se creo ningun perfil.' }
$files = @('agent.cjs','transcription.cjs','transcribe.py','transcription-assets.json','local.cjs','media-stream-patch.cjs','run.ps1')
foreach ($name in $files) { if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot $name))) { throw "Falta $name. Extrae el ZIP completo antes de actualizar." } }
foreach ($profile in $profiles) {
  $taskName = 'AsistoSupport-' + $profile.Name
  $task = Get-ScheduledTask -TaskName $taskName -ErrorAction Stop
  $actions = @($task.Actions)
  if ($actions.Count -ne 1) { throw "Accion inesperada: $taskName" }
  $match = [regex]::Match($actions[0].Arguments, '-File\s+"(?<run>[^"]+)"\s+-Profile\s+"(?<profile>[^"]+)"\s+-Node\s+"(?<node>[^"]+)"')
  if (-not $match.Success) { throw "Configuracion de inicio inesperada: $taskName" }
  $run = [IO.Path]::GetFullPath($match.Groups['run'].Value)
  $expectedProfile = [IO.Path]::GetFullPath($match.Groups['profile'].Value)
  if (-not $run.StartsWith($agentRoot + '\',[StringComparison]::OrdinalIgnoreCase) -or
      [IO.Path]::GetFileName($run) -ne 'run.ps1' -or $expectedProfile -ne $profile.FullName) { throw 'El destino no corresponde al perfil de este usuario.' }
  $release = Split-Path -Parent $run
  $node = [IO.Path]::GetFullPath($match.Groups['node'].Value)
  if (-not $node.StartsWith($agentRoot + '\',[StringComparison]::OrdinalIgnoreCase)) { throw 'El runtime no corresponde al agente instalado.' }
  $mediaFile = Join-Path $release 'node_modules/@whiskeysockets/baileys/lib/Utils/messages-media.js'
  & $node -e "require(process.argv[1]).patchSource(require('node:fs').readFileSync(process.argv[2],'utf8'))" (Join-Path $PSScriptRoot 'media-stream-patch.cjs') $mediaFile
  if ($LASTEXITCODE -ne 0) { throw 'La version de Baileys requiere revision. No se modifico ni reinicio el agente.' }
  $backupDirectory = Join-Path $agentRoot 'repair-backups'
  New-Item -ItemType Directory -Path $backupDirectory -Force | Out-Null
  $backup = Join-Path $backupDirectory ('worker-' + $profile.Name + '-' + [Guid]::NewGuid().ToString('N') + '.zip')
  $existing = @($files | ForEach-Object { Join-Path $release $_ } | Where-Object { Test-Path -LiteralPath $_ })
  Compress-Archive -LiteralPath $existing -DestinationPath $backup
  $started = Get-Date
  foreach ($name in $files) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $release $name) -Force }
  Stop-ScheduledTask -TaskName $taskName
  $deadline = (Get-Date).AddSeconds(20)
  while ((Get-ScheduledTask -TaskName $taskName).State -eq 'Running') {
    if ((Get-Date) -ge $deadline) { throw 'El supervisor anterior sigue deteniendose. Reintenta Actualizar.cmd.' }
    Start-Sleep -Milliseconds 250
  }
  Start-ScheduledTask -TaskName $taskName
  $statusFile = Join-Path $profile.FullName 'status.json'
  $deadline = (Get-Date).AddSeconds(60)
  $startedOK = $false
  do {
    Start-Sleep -Seconds 1
    try {
      $status = Get-Content -LiteralPath $statusFile -Raw | ConvertFrom-Json
      if ([datetime]$status.updatedAt -ge $started.ToUniversalTime() -and $status.state -eq 'active') { $startedOK = $true; break }
      if ([datetime]$status.updatedAt -ge $started.ToUniversalTime() -and $status.state -in @('access_revoked','number_mismatch','awaiting_approval')) { break }
    } catch { }
  } while ((Get-Date) -lt $deadline)
  if (-not $startedOK) { throw 'Los archivos se actualizaron, pero falta confirmar el latido del agente. No borres el perfil ni desvincules WhatsApp. Revisa logs en el perfil.' }
  Write-Host "Agente actualizado: $taskName. Perfil y cola conservados. Respaldo: $backup"
}

$extensionDestination = Join-Path $agentRoot 'Extension'
New-Item -ItemType Directory -Path $extensionDestination -Force | Out-Null
Copy-Item -Path (Join-Path $extensionSource '*') -Destination $extensionDestination -Recurse -Force
Write-Host "Extension $extensionVersion copiada a $extensionDestination."
Write-Host 'Pulsa Recargar en chrome://extensions para activar la version nueva y luego recarga WhatsApp Web.'
