# Asisto | Version: 5.00.380 | Fecha: 2026-12-16
# Actualiza agente, dependencias y extension sin reemplazar el perfil de WhatsApp.
$ErrorActionPreference = 'Stop'
$agentRoot = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'AsistoSupport'))
$profilesDirectory = Join-Path $agentRoot 'profiles'
$extensionSource = Join-Path $PSScriptRoot 'Extension'
$extensionManifest = Join-Path $extensionSource 'manifest.json'
$releaseInfoFile = Join-Path $PSScriptRoot 'ASISTO_VERSION.json'
$packageFile = Join-Path $PSScriptRoot 'package.json'
$packageLockFile = Join-Path $PSScriptRoot 'package-lock.json'
foreach ($file in @($extensionManifest, $releaseInfoFile, $packageFile, $packageLockFile)) {
  if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw 'Falta un manifiesto del paquete. Extrae el ZIP completo antes de actualizar.' }
}
$releaseInfo = Get-Content -LiteralPath $releaseInfoFile -Raw | ConvertFrom-Json
$releaseVersion = [string]$releaseInfo.version
$manifest = Get-Content -LiteralPath $extensionManifest -Raw | ConvertFrom-Json
$extensionVersion = [string]$manifest.version
$workerPackage = Get-Content -LiteralPath $packageFile -Raw | ConvertFrom-Json
$workerLockText = Get-Content -LiteralPath $packageLockFile -Raw
$expectedBaileysVersion = [string]$workerPackage.dependencies.'@whiskeysockets/baileys'
$lockMatch = [regex]::Match($workerLockText, '"node_modules/@whiskeysockets/baileys"\s*:\s*\{[^}]*"version"\s*:\s*"([^"]+)"')
$lockedBaileysVersion = if ($lockMatch.Success) { $lockMatch.Groups[1].Value } else { '' }
if ($releaseVersion -notmatch '^\d+\.\d+\.\d+$' -or $extensionVersion -notmatch '^\d+\.\d+\.\d+$' -or
    $manifest.manifest_version -ne 3 -or $expectedBaileysVersion -notmatch '^\d+\.\d+\.\d+$' -or
    $lockedBaileysVersion -ne $expectedBaileysVersion) { throw 'El paquete tiene versiones de agente, Baileys o extension invalidas.' }
$extensionEntries = @($manifest.background.service_worker, 'panel.html', 'panel.js', 'content.js')
foreach ($name in $extensionEntries) {
  if (-not $name -or -not (Test-Path -LiteralPath (Join-Path $extensionSource $name) -PathType Leaf)) {
    throw 'El paquete tiene una extension incompleta. Extrae el ZIP completo antes de actualizar.'
  }
}
$files = @('agent.cjs','image-ocr.cjs','transcription.cjs','transcribe.py','transcription-assets.json','local.cjs','storage.cjs','protect.ps1','media-stream-patch.cjs','run.ps1','ASISTO_VERSION.json','package.json','package-lock.json')
$ocrFiles = @('index.cjs','package.json','package-lock.json')
foreach ($name in $files) { if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot $name) -PathType Leaf)) { throw "Falta $name. Extrae el ZIP completo antes de actualizar." } }
foreach ($name in $ocrFiles) { if (-not (Test-Path -LiteralPath (Join-Path (Join-Path $PSScriptRoot 'ocr') $name) -PathType Leaf)) { throw "Falta ocr/$name. Extrae el ZIP completo antes de actualizar." } }
function Assert-ChildPath([string]$parent, [string]$target) {
  $parentFull = [IO.Path]::GetFullPath($parent).TrimEnd('\') + '\'
  $targetFull = [IO.Path]::GetFullPath($target)
  if (-not $targetFull.StartsWith($parentFull, [StringComparison]::OrdinalIgnoreCase)) { throw 'Una ruta de actualizacion queda fuera de AsistoSupport.' }
}
function Restore-WorkerBackup([string]$archivePath, [string]$destinationRoot) {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $archive = [IO.Compression.ZipFile]::OpenRead($archivePath)
  try {
    foreach ($entry in $archive.Entries) {
      if ([string]::IsNullOrEmpty($entry.Name)) { continue }
      $destination = Join-Path $destinationRoot $entry.FullName
      Assert-ChildPath $destinationRoot $destination
      New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force | Out-Null
      $inputStream = $entry.Open()
      try {
        $outputStream = [IO.File]::Open($destination, [IO.FileMode]::Create, [IO.FileAccess]::Write, [IO.FileShare]::None)
        try { $inputStream.CopyTo($outputStream) } finally { $outputStream.Dispose() }
      } finally { $inputStream.Dispose() }
    }
  } finally { $archive.Dispose() }
}
function Stop-ProfileWorker([string]$workerRelease, [string]$nodePath, [string]$profilePath) {
  $runScript = Join-Path $workerRelease 'run.ps1'
  $agentScript = Join-Path $workerRelease 'agent.cjs'
  $supervisors = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object {
    $_.CommandLine -and $_.CommandLine.Contains('"' + $runScript + '"') -and $_.CommandLine.Contains('"' + $profilePath + '"')
  })
  foreach ($process in $supervisors) {
    Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue
    Wait-Process -Id $process.ProcessId -Timeout 8 -ErrorAction SilentlyContinue
  }
  $workers = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
    $_.ExecutablePath -eq $nodePath -and $_.CommandLine -and
    $_.CommandLine.Contains('"' + $agentScript + '"') -and $_.CommandLine.Contains('"' + $profilePath + '"')
  })
  foreach ($process in $workers) {
    Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue
    Wait-Process -Id $process.ProcessId -Timeout 8 -ErrorAction SilentlyContinue
  }
  $stopWait = [Diagnostics.Stopwatch]::StartNew()
  do {
    $remainingSupervisors = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object {
      $_.CommandLine -and $_.CommandLine.Contains('"' + $runScript + '"') -and $_.CommandLine.Contains('"' + $profilePath + '"')
    })
    $remainingWorkers = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
      $_.ExecutablePath -eq $nodePath -and $_.CommandLine -and
      $_.CommandLine.Contains('"' + $agentScript + '"') -and $_.CommandLine.Contains('"' + $profilePath + '"')
    })
    if (-not $remainingSupervisors.Count -and -not $remainingWorkers.Count) { return }
    if ($stopWait.Elapsed.TotalSeconds -ge 20) { throw 'Windows no confirmo que el supervisor y su worker se detuvieron.' }
    Start-Sleep -Milliseconds 250
  } while ($true)
}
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
$oldBaileysFile = Join-Path $release 'node_modules/@whiskeysockets/baileys/package.json'
if (-not (Test-Path -LiteralPath $oldBaileysFile -PathType Leaf)) { throw 'No se encuentra Baileys en el agente instalado. No se modifico el perfil.' }
$oldBaileysVersion = [string](Get-Content -LiteralPath $oldBaileysFile -Raw | ConvertFrom-Json).version

# Prepara y valida todas las dependencias nuevas antes de detener el agente.
$updateId = [Guid]::NewGuid().ToString('N')
$stageRoot = Join-Path $agentRoot ('update-staging-' + $updateId)
$stageWorker = Join-Path $stageRoot 'worker'
$stageOcr = Join-Path $stageRoot 'ocr'
Assert-ChildPath $agentRoot $stageRoot
New-Item -ItemType Directory -Path $stageWorker,$stageOcr -Force | Out-Null
Copy-Item -LiteralPath $packageFile -Destination (Join-Path $stageWorker 'package.json') -Force
Copy-Item -LiteralPath $packageLockFile -Destination (Join-Path $stageWorker 'package-lock.json') -Force
foreach ($name in $ocrFiles) { Copy-Item -LiteralPath (Join-Path (Join-Path $PSScriptRoot 'ocr') $name) -Destination (Join-Path $stageOcr $name) -Force }
$npmCli = Join-Path (Split-Path -Parent $node) 'node_modules/npm/bin/npm-cli.js'
if (-not (Test-Path -LiteralPath $npmCli -PathType Leaf)) { throw 'No se encuentra npm en el runtime local.' }
$previousPath = $env:PATH
try {
  $env:PATH = (Split-Path -Parent $node) + ';' + $env:PATH
  & $node $npmCli ci --prefix $stageWorker --omit=dev --ignore-scripts
  if ($LASTEXITCODE -ne 0) { throw 'No se pudo preparar Baileys desde el lockfile del instalador.' }
  & $node $npmCli ci --prefix $stageOcr --omit=dev --ignore-scripts
  if ($LASTEXITCODE -ne 0) { throw 'No se pudieron preparar los componentes locales de lectura de imagen.' }
  $stagedBaileysFile = Join-Path $stageWorker 'node_modules/@whiskeysockets/baileys/package.json'
  if (-not (Test-Path -LiteralPath $stagedBaileysFile -PathType Leaf)) { throw 'npm no instalo Baileys desde el paquete.' }
  $stagedBaileysVersion = [string](Get-Content -LiteralPath $stagedBaileysFile -Raw | ConvertFrom-Json).version
  if ($stagedBaileysVersion -ne $expectedBaileysVersion) { throw "Baileys instalado ($stagedBaileysVersion) no coincide con el lockfile ($expectedBaileysVersion)." }
  $stagedMediaFile = Join-Path $stageWorker 'node_modules/@whiskeysockets/baileys/lib/Utils/messages-media.js'
  & $node -e "require(process.argv[1]).patchSource(require('node:fs').readFileSync(process.argv[2],'utf8'))" (Join-Path $PSScriptRoot 'media-stream-patch.cjs') $stagedMediaFile
  if ($LASTEXITCODE -ne 0) { throw 'La version de Baileys del paquete requiere revision. No se modifico ni reinicio el agente.' }
} catch {
  if (Test-Path -LiteralPath $stageRoot) { Assert-ChildPath $agentRoot $stageRoot; Remove-Item -LiteralPath $stageRoot -Recurse -Force }
  throw
} finally { $env:PATH = $previousPath }

$backupDirectory = Join-Path $agentRoot 'repair-backups'
New-Item -ItemType Directory -Path $backupDirectory -Force | Out-Null
$backup = Join-Path $backupDirectory ('worker-' + $profile.Name + '-' + $updateId + '.zip')
$dependencyBackup = Join-Path $backupDirectory ('dependencies-' + $profile.Name + '-' + $updateId)
$backupStage = Join-Path $backupDirectory ('worker-stage-' + $updateId)
$releaseHadVersionFile = Test-Path -LiteralPath (Join-Path $release 'ASISTO_VERSION.json') -PathType Leaf
Assert-ChildPath $agentRoot $backupDirectory
Assert-ChildPath $backupDirectory $dependencyBackup
Assert-ChildPath $backupDirectory $backupStage
New-Item -ItemType Directory -Path $backupStage -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $backupStage 'ocr') -Force | Out-Null
foreach ($name in $files) {
  $sourceFile = Join-Path $release $name
  if (Test-Path -LiteralPath $sourceFile -PathType Leaf) { Copy-Item -LiteralPath $sourceFile -Destination (Join-Path $backupStage $name) -Force }
}
foreach ($name in $ocrFiles) {
  $sourceFile = Join-Path (Join-Path $release 'ocr') $name
  if (Test-Path -LiteralPath $sourceFile -PathType Leaf) { Copy-Item -LiteralPath $sourceFile -Destination (Join-Path (Join-Path $backupStage 'ocr') $name) -Force }
}
Compress-Archive -Path (Join-Path $backupStage '*') -DestinationPath $backup -Force
Assert-ChildPath $backupDirectory $backupStage
Remove-Item -LiteralPath $backupStage -Recurse -Force
New-Item -ItemType Directory -Path $dependencyBackup -Force | Out-Null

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
$oldWorkerModulesMoved = $false
$newWorkerModulesInstalled = $false
$oldOcrModulesMoved = $false
$newOcrModulesInstalled = $false
$lastState = 'sin latido nuevo'
$lastWhatsApp = 'sin estado nuevo'
$lastStatusError = $null
$ocrRelease = Join-Path $release 'ocr'
try {
  if ([string]$task.State -eq 'Disabled') { throw 'La tarea programada de Asisto esta deshabilitada.' }
  if ([string]$task.State -in @('Running','Queued')) { Stop-ScheduledTask -TaskName $taskName -TaskPath $taskPath }
  $stopWait = [Diagnostics.Stopwatch]::StartNew()
  while ([string](Get-ScheduledTask -TaskName $taskName -TaskPath $taskPath).State -in @('Running','Queued')) {
    if ($stopWait.Elapsed.TotalSeconds -ge 20) { throw 'Windows no confirmo que el supervisor anterior se detuvo.' }
    Start-Sleep -Milliseconds 250
  }
  $restoreBackup = $true
  # El task puede dejar vivo el wrapper de PowerShell, que relanza el proceso
  # Node. Deten ambos por su ruta y perfil exactos antes de cambiar dependencias.
  Stop-ProfileWorker $release $node $profile.FullName
  foreach ($name in $files) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $release $name) -Force }
  New-Item -ItemType Directory -Path $ocrRelease -Force | Out-Null
  foreach ($name in $ocrFiles) { Copy-Item -LiteralPath (Join-Path (Join-Path $PSScriptRoot 'ocr') $name) -Destination (Join-Path $ocrRelease $name) -Force }
  $oldWorkerNodeModules = Join-Path $release 'node_modules'
  $backupWorkerNodeModules = Join-Path $dependencyBackup 'worker-node_modules'
  Assert-ChildPath $release $oldWorkerNodeModules
  Assert-ChildPath $dependencyBackup $backupWorkerNodeModules
  Move-Item -LiteralPath $oldWorkerNodeModules -Destination $backupWorkerNodeModules
  $oldWorkerModulesMoved = $true
  $stagedWorkerNodeModules = Join-Path $stageWorker 'node_modules'
  Assert-ChildPath $stageRoot $stagedWorkerNodeModules
  Move-Item -LiteralPath $stagedWorkerNodeModules -Destination $oldWorkerNodeModules
  $newWorkerModulesInstalled = $true
  $oldOcrNodeModules = Join-Path $ocrRelease 'node_modules'
  $backupOcrNodeModules = Join-Path $dependencyBackup 'ocr-node_modules'
  if (Test-Path -LiteralPath $oldOcrNodeModules) {
    Assert-ChildPath $release $oldOcrNodeModules
    Assert-ChildPath $dependencyBackup $backupOcrNodeModules
    Move-Item -LiteralPath $oldOcrNodeModules -Destination $backupOcrNodeModules
    $oldOcrModulesMoved = $true
  }
  $stagedOcrNodeModules = Join-Path $stageOcr 'node_modules'
  Assert-ChildPath $stageRoot $stagedOcrNodeModules
  Move-Item -LiteralPath $stagedOcrNodeModules -Destination $oldOcrNodeModules
  $newOcrModulesInstalled = $true

  $previousStatus = Get-Content -LiteralPath $statusFile -Raw -ErrorAction SilentlyContinue
  $started = [DateTimeOffset]::UtcNow
  Start-ScheduledTask -TaskName $taskName -TaskPath $taskPath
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
      $lastWhatsApp = [string]$status.whatsapp
      $lastStatusError = [string]$status.error
      if ($lastState -in @('access_revoked','number_mismatch','awaiting_approval','configuration_required')) { break }
      if ($lastState -eq 'active' -and $lastWhatsApp -eq 'connected' -and [string]$status.agentVersion -eq $releaseVersion) { break }
    } catch { }
  } while ($heartbeatWait.Elapsed.TotalSeconds -lt 120)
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
  if ($lastWhatsApp -ne 'connected') { throw 'El agente activo no confirmo una conexion estable de WhatsApp.' }
  if ([string]$status.agentVersion -ne $releaseVersion) { throw 'El latido activo no confirma la version nueva del agente.' }
  $restoreBackup = $false
  Write-Host "Agente $releaseVersion activo con Baileys $expectedBaileysVersion. Perfil, vinculacion y cola conservados."
} catch {
  $workerError = $_.Exception.Message
  if ($restoreBackup) {
    try {
      $currentTask = Get-ScheduledTask -TaskName $taskName -TaskPath $taskPath -ErrorAction SilentlyContinue
      if ([string]$currentTask.State -in @('Running','Queued')) { Stop-ScheduledTask -TaskName $taskName -TaskPath $taskPath }
      $rollbackWait = [Diagnostics.Stopwatch]::StartNew()
      while ([string](Get-ScheduledTask -TaskName $taskName -TaskPath $taskPath).State -in @('Running','Queued')) {
        if ($rollbackWait.Elapsed.TotalSeconds -ge 20) { throw 'No se pudo detener la version nueva para volver a la anterior.' }
        Start-Sleep -Milliseconds 250
      }
      Stop-ProfileWorker $release $node $profile.FullName
      if ($newWorkerModulesInstalled -and (Test-Path -LiteralPath (Join-Path $release 'node_modules'))) {
        $failedModules = Join-Path $dependencyBackup 'failed-worker-node_modules'
        Assert-ChildPath $release (Join-Path $release 'node_modules')
        Assert-ChildPath $dependencyBackup $failedModules
        Move-Item -LiteralPath (Join-Path $release 'node_modules') -Destination $failedModules
      }
      if ($oldWorkerModulesMoved) { Move-Item -LiteralPath (Join-Path $dependencyBackup 'worker-node_modules') -Destination (Join-Path $release 'node_modules') }
      if ($newOcrModulesInstalled -and (Test-Path -LiteralPath (Join-Path $ocrRelease 'node_modules'))) {
        $failedOcrModules = Join-Path $dependencyBackup 'failed-ocr-node_modules'
        Assert-ChildPath $release (Join-Path $ocrRelease 'node_modules')
        Assert-ChildPath $dependencyBackup $failedOcrModules
        Move-Item -LiteralPath (Join-Path $ocrRelease 'node_modules') -Destination $failedOcrModules
      }
      if ($oldOcrModulesMoved) { Move-Item -LiteralPath (Join-Path $dependencyBackup 'ocr-node_modules') -Destination (Join-Path $ocrRelease 'node_modules') }
      Restore-WorkerBackup $backup $release
      if (-not $releaseHadVersionFile -and (Test-Path -LiteralPath (Join-Path $release 'ASISTO_VERSION.json'))) {
        Assert-ChildPath $release (Join-Path $release 'ASISTO_VERSION.json')
        Remove-Item -LiteralPath (Join-Path $release 'ASISTO_VERSION.json') -Force
      }
      Start-ScheduledTask -TaskName $taskName -TaskPath $taskPath
      $restoreBackup = $false
      Write-Host "Se restauraron Baileys $oldBaileysVersion, el codigo anterior y la sesion guardada."
    } catch { Write-Warning "Windows no pudo completar la restauracion. $($_.Exception.Message)" }
  }
  $currentTask = Get-ScheduledTask -TaskName $taskName -TaskPath $taskPath -ErrorAction SilentlyContinue
  $taskInfo = Get-ScheduledTaskInfo -TaskName $taskName -TaskPath $taskPath -ErrorAction SilentlyContinue
  Write-Warning "Agente: $workerError Estado de Asisto: $lastState. Tarea: $taskName. Estado de Windows: $($currentTask.State). Resultado: $($taskInfo.LastTaskResult)."
  if ($lastStatusError) { Write-Warning "Ultimo error informado por el agente: $lastStatusError" }
  Write-Host "Registro del agente: $logFile"
}

if (Test-Path -LiteralPath $stageRoot) { Assert-ChildPath $agentRoot $stageRoot; Remove-Item -LiteralPath $stageRoot -Recurse -Force }
Write-Host "Respaldo del codigo y las dependencias: $dependencyBackup"
if (-not $extensionError) { Write-Host 'Recarga la extension de Asisto en Edge y luego recarga WhatsApp Web.' }
if ($workerError -or $extensionError) {
  throw 'La actualizacion quedo incompleta. Revisa arriba el resultado del agente y la extension. El perfil y la vinculacion se conservaron.'
}
