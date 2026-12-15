# Asisto | Version: 5.00.366 | Fecha: 2026-12-15
# Actualiza el agente y la extension instalados conservando el perfil.
$ErrorActionPreference = 'Stop'
$agentRoot = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'AsistoSupport'))
$profilesDirectory = Join-Path $agentRoot 'profiles'
$extensionSource = Join-Path $PSScriptRoot 'Extension'
$extensionManifest = Join-Path $extensionSource 'manifest.json'
if (-not (Test-Path -LiteralPath $extensionManifest -PathType Leaf)) { throw 'Falta la extension. Extrae el ZIP completo antes de actualizar.' }
$manifest = Get-Content -LiteralPath $extensionManifest -Raw | ConvertFrom-Json
$extensionVersion = $manifest.version
if ($extensionVersion -notmatch '^\d+\.\d+\.\d+$') { throw 'El paquete tiene un manifiesto de extension invalido.' }
$extensionEntries = @($manifest.background.service_worker, 'panel.html', 'panel.js', 'content.js')
foreach ($name in $extensionEntries) {
  if (-not $name -or -not (Test-Path -LiteralPath (Join-Path $extensionSource $name) -PathType Leaf)) {
    throw 'El paquete tiene una extension incompleta. Extrae el ZIP completo antes de actualizar.'
  }
}
$files = @('agent.cjs','transcription.cjs','transcribe.py','transcription-assets.json','local.cjs','media-stream-patch.cjs','run.ps1')
foreach ($name in $files) { if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot $name) -PathType Leaf)) { throw "Falta $name. Extrae el ZIP completo antes de actualizar." } }
$profiles = @(Get-ChildItem -LiteralPath $profilesDirectory -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^[a-fA-F0-9-]{36}$' })
$installed = @(foreach ($candidate in $profiles) {
  foreach ($registered in @(Get-ScheduledTask -TaskName ('AsistoSupport-' + $candidate.Name) -ErrorAction SilentlyContinue)) {
    [PSCustomObject]@{ Profile = $candidate; Task = $registered }
  }
})
if (-not $installed.Count) { throw 'Windows no tiene una tarea de Asisto para este usuario. No se modifico el perfil.' }
if ($installed.Count -ne 1) { throw 'Hay mas de una tarea de Asisto para este usuario. No se modifico ningun perfil.' }
$profile = $installed[0].Profile
$task = $installed[0].Task
$taskName = $task.TaskName
$taskPath = $task.TaskPath
$actions = @($task.Actions)
if ($actions.Count -ne 1) { throw "Accion inesperada: $taskName" }
$match = [regex]::Match($actions[0].Arguments, '-File\s+"(?<run>[^"]+)"\s+-Profile\s+"(?<profile>[^"]+)"\s+-Node\s+"(?<node>[^"]+)"')
if (-not $match.Success) { throw "Configuracion de inicio inesperada: $taskName" }
$run = [IO.Path]::GetFullPath($match.Groups['run'].Value)
$expectedProfile = [IO.Path]::GetFullPath($match.Groups['profile'].Value)
if (-not $run.StartsWith($agentRoot + '\',[StringComparison]::OrdinalIgnoreCase) -or
    [IO.Path]::GetFileName($run) -ne 'run.ps1' -or $expectedProfile -ne $profile.FullName -or
    -not (Test-Path -LiteralPath $run -PathType Leaf)) { throw 'El destino no corresponde al perfil de este usuario.' }
$release = Split-Path -Parent $run
$node = [IO.Path]::GetFullPath($match.Groups['node'].Value)
if (-not $node.StartsWith($agentRoot + '\',[StringComparison]::OrdinalIgnoreCase) -or
    [IO.Path]::GetFileName($node) -ne 'node.exe' -or -not (Test-Path -LiteralPath $node -PathType Leaf)) {
  throw 'El runtime no corresponde al agente instalado.'
}
$mediaFile = Join-Path $release 'node_modules/@whiskeysockets/baileys/lib/Utils/messages-media.js'
& $node -e "require(process.argv[1]).patchSource(require('node:fs').readFileSync(process.argv[2],'utf8'))" (Join-Path $PSScriptRoot 'media-stream-patch.cjs') $mediaFile
if ($LASTEXITCODE -ne 0) { throw 'La version de Baileys requiere revision. No se modifico ni reinicio el agente.' }
$backupDirectory = Join-Path $agentRoot 'repair-backups'
New-Item -ItemType Directory -Path $backupDirectory -Force | Out-Null
$backup = Join-Path $backupDirectory ('worker-' + $profile.Name + '-' + [Guid]::NewGuid().ToString('N') + '.zip')
$existing = @($files | ForEach-Object { Join-Path $release $_ } | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf })
Compress-Archive -LiteralPath $existing -DestinationPath $backup

$extensionDestination = Join-Path $agentRoot 'Extension'
$extensionError = $null
try {
  New-Item -ItemType Directory -Path $extensionDestination -Force | Out-Null
  Copy-Item -Path (Join-Path $extensionSource '*') -Destination $extensionDestination -Recurse -Force
  Write-Host "Extension $extensionVersion copiada a $extensionDestination."
} catch {
  $extensionError = $_.Exception.Message
  Write-Warning "No se pudo copiar la extension $extensionVersion. $extensionError"
}

$statusFile = Join-Path $profile.FullName 'status.json'
$logFile = Join-Path $profile.FullName 'logs\agent-error.log'
$workerError = $null
$restoreBackup = $false
$lastState = 'sin latido nuevo'
$lastStatusError = $null
try {
  if ([string]$task.State -eq 'Disabled') { throw 'La tarea programada de Asisto esta deshabilitada.' }
  if ([string]$task.State -in @('Running','Queued')) { Stop-ScheduledTask -TaskName $taskName -TaskPath $taskPath }
  $stopWait = [Diagnostics.Stopwatch]::StartNew()
  while ([string](Get-ScheduledTask -TaskName $taskName -TaskPath $taskPath).State -in @('Running','Queued')) {
    if ($stopWait.Elapsed.TotalSeconds -ge 20) { throw 'Windows no confirmo que el supervisor anterior se detuvo.' }
    Start-Sleep -Milliseconds 250
  }
  $restoreBackup = $true
  # El supervisor detenido puede haber dejado un hijo. Solo se toma el
  # ejecutable y los argumentos exactos de esta instalacion y perfil.
  $agentScript = Join-Path $release 'agent.cjs'
  $oldWorker = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
    $_.ExecutablePath -eq $node -and $_.CommandLine -and
    $_.CommandLine.Contains('"' + $agentScript + '"') -and
    $_.CommandLine.Contains('"' + $profile.FullName + '"')
  })
  foreach ($process in $oldWorker) {
    Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue
    Wait-Process -Id $process.ProcessId -Timeout 8 -ErrorAction SilentlyContinue
    if (Get-Process -Id $process.ProcessId -ErrorAction SilentlyContinue) { throw 'El agente anterior sigue en ejecucion.' }
  }
  foreach ($name in $files) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $release $name) -Force }
  $previousStatus = Get-Content -LiteralPath $statusFile -Raw -ErrorAction SilentlyContinue
  $started = [DateTimeOffset]::UtcNow
  Start-ScheduledTask -TaskName $taskName -TaskPath $taskPath
  $restoreBackup = $false
  $heartbeatWait = [Diagnostics.Stopwatch]::StartNew()
  do {
    Start-Sleep -Seconds 1
    try {
      $rawStatus = Get-Content -LiteralPath $statusFile -Raw
      if ($rawStatus -eq $previousStatus) { continue }
      $status = $rawStatus | ConvertFrom-Json
      $updatedAt = [DateTimeOffset]$status.updatedAt
      if ($updatedAt -lt $started) { continue }
      $lastState = [string]$status.state
      $lastStatusError = [string]$status.error
      if ($lastState -in @('active','access_revoked','number_mismatch','awaiting_approval','configuration_required')) { break }
    } catch { }
  } while ($heartbeatWait.Elapsed.TotalSeconds -lt 60)
  $terminalProblems = @{
    access_revoked = 'Asisto rechazo la autorizacion de esta PC.'
    number_mismatch = 'La linea de WhatsApp vinculada no coincide con la autorizada en Asisto.'
    awaiting_approval = 'Asisto indica que la autorizacion de esta PC esta pendiente.'
    configuration_required = 'Asisto indica que falta completar la configuracion de este agente.'
  }
  if ($lastState -ne 'active') {
    if ($terminalProblems.ContainsKey($lastState)) { throw $terminalProblems[$lastState] }
    throw 'Windows no confirmo un latido activo del agente actualizado.'
  }
  Write-Host "Agente actualizado: $taskName. Perfil y cola conservados."
} catch {
  $workerError = $_.Exception.Message
  if ($restoreBackup) {
    try {
      Expand-Archive -LiteralPath $backup -DestinationPath $release -Force
      Start-ScheduledTask -TaskName $taskName -TaskPath $taskPath
      Write-Host 'Se restauro el codigo anterior y se solicito iniciar el agente nuevamente.'
    } catch { Write-Warning "Windows no pudo reiniciar el codigo anterior. $($_.Exception.Message)" }
  }
  $currentTask = Get-ScheduledTask -TaskName $taskName -TaskPath $taskPath -ErrorAction SilentlyContinue
  $taskInfo = Get-ScheduledTaskInfo -TaskName $taskName -TaskPath $taskPath -ErrorAction SilentlyContinue
  Write-Warning "Agente: $workerError Estado de Asisto: $lastState. Tarea: $taskName. Estado de Windows: $($currentTask.State). Resultado: $($taskInfo.LastTaskResult)."
  if ($lastStatusError) { Write-Warning "Ultimo error informado por el agente: $lastStatusError" }
  Write-Host "Registro del agente: $logFile"
}

Write-Host "Respaldo del codigo: $backup"
if (-not $extensionError) { Write-Host 'Pulsa Recargar en chrome://extensions para activar la version nueva y luego recarga WhatsApp Web.' }
if ($workerError -or $extensionError) {
  throw 'La actualizacion quedo incompleta. Revisa arriba el resultado del agente y la extension. El perfil y la vinculacion se conservaron.'
}
