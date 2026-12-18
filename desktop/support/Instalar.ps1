# Asisto | Version: 5.00.380 | Fecha: 2026-12-16
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:LOCALAPPDATA 'AsistoSupport'
$releaseInfoFile = Join-Path $PSScriptRoot 'ASISTO_VERSION.json'
$extensionSource = Join-Path $PSScriptRoot 'Extension'
$extensionManifestFile = Join-Path $extensionSource 'manifest.json'
if (-not (Test-Path -LiteralPath $releaseInfoFile -PathType Leaf)) { throw 'El paquete esta incompleto: falta ASISTO_VERSION.json.' }
if (-not (Test-Path -LiteralPath $extensionManifestFile -PathType Leaf)) { throw 'El paquete esta incompleto: falta la extension de Asisto.' }
$releaseInfo = Get-Content -LiteralPath $releaseInfoFile -Raw | ConvertFrom-Json
$releaseVersion = [string]$releaseInfo.version
$extensionManifest = Get-Content -LiteralPath $extensionManifestFile -Raw | ConvertFrom-Json
$extensionVersion = [string]$extensionManifest.version
if ($releaseVersion -notmatch '^\d+\.\d+\.\d+$' -or $extensionManifest.manifest_version -ne 3 -or $extensionVersion -notmatch '^\d+\.\d+\.\d+$') {
  throw 'El paquete tiene versiones o manifiestos invalidos.'
}
$requiredExtensionFiles = @('background.js','contacts-main.js','content.css','content.js','hubspot-ui.js','manager-logo.png','matcher.js','pairing-domain.css','pairing-domain.js','panel.css','panel.html','panel.js')
foreach ($name in $requiredExtensionFiles) {
  if (-not (Test-Path -LiteralPath (Join-Path $extensionSource $name) -PathType Leaf)) { throw "La extension del paquete esta incompleta: falta $name." }
}
$release = Join-Path $root ("app-{0}" -f $releaseVersion)
$arch = if ([Runtime.InteropServices.RuntimeInformation]::OSArchitecture -eq 'Arm64') { 'arm64' } else { 'x64' }
$runtime = Join-Path $root "node-v24.12.0-win-$arch"
$node = Join-Path $runtime 'node.exe'
Write-Host "Paquete Asisto $releaseVersion con extension $extensionVersion."
$profilesDirectory = Join-Path $root 'profiles'
$existingProfiles = @(Get-ChildItem -LiteralPath $profilesDirectory -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^[a-fA-F0-9-]{36}$' })
$existingTasks = @(Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object {
  if ($_.TaskName -notmatch '^AsistoSupport-[a-fA-F0-9-]{36}$') { return $false }
  @($_.Actions | Where-Object {
    ($_.Arguments -and $_.Arguments.IndexOf($root, [StringComparison]::OrdinalIgnoreCase) -ge 0) -or
    ($_.Execute -and $_.Execute.IndexOf($root, [StringComparison]::OrdinalIgnoreCase) -ge 0)
  }).Count -gt 0
})
if ($existingProfiles.Count -eq 1 -and $existingTasks.Count -eq 1 -and
    $existingTasks[0].TaskName -eq ('AsistoSupport-' + $existingProfiles[0].Name)) {
  Write-Host 'Se detecto una instalacion existente. Se ejecutara Actualizar.ps1 para conservar el perfil y la vinculacion.'
  & (Join-Path $PSScriptRoot 'Actualizar.ps1')
  return
}
if ($existingProfiles.Count -ne 0 -or $existingTasks.Count -ne 0) {
  throw 'Se encontro una instalacion parcial o mas de un perfil. No se modifico ningun perfil; usa Actualizar.cmd con la instalacion correspondiente.'
}
New-Item -ItemType Directory -Path $root -Force | Out-Null
Write-Host 'Preparando Asisto en esta PC...'
if (-not (Test-Path -LiteralPath $node)) {
  $zip = Join-Path $root "node-v24.12.0-win-$arch.zip"
  Invoke-WebRequest -Uri "https://nodejs.org/dist/v24.12.0/node-v24.12.0-win-$arch.zip" -OutFile $zip
  $expected = if ($arch -eq 'arm64') { 'b05e7e066f813d35ad3cd9c24eedaee074c012ac7e00071297608fdd2e948ae3' } else { '9c125f61ae947b52e779095830f9cac267846a043ef7192183c84016aaad2812' }
  if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expected) { throw 'El runtime descargado no paso la verificacion.' }
  Expand-Archive -LiteralPath $zip -DestinationPath $root -Force
  Remove-Item -LiteralPath $zip
}
New-Item -ItemType Directory -Path $release -Force | Out-Null
foreach ($name in @('agent.cjs','image-ocr.cjs','transcription.cjs','transcribe.py','transcription-assets.json','media-stream-patch.cjs','local.cjs','storage.cjs','protect.ps1','run.ps1','startup.ps1','ASISTO_VERSION.json','package.json','package-lock.json')) {
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $release $name) -Force
}
$ocrRelease = Join-Path $release 'ocr'
New-Item -ItemType Directory -Path $ocrRelease -Force | Out-Null
foreach ($name in @('index.cjs','package.json','package-lock.json')) {
  Copy-Item -LiteralPath (Join-Path (Join-Path $PSScriptRoot 'ocr') $name) -Destination (Join-Path $ocrRelease $name) -Force
}
$env:PATH = "$runtime;$env:PATH"
Push-Location $release
try {
  & $node (Join-Path $runtime 'node_modules/npm/bin/npm-cli.js') ci --omit=dev --ignore-scripts
  if ($LASTEXITCODE -ne 0) { throw 'No se pudieron instalar los componentes de WhatsApp.' }
  & $node (Join-Path $runtime 'node_modules/npm/bin/npm-cli.js') ci --prefix $ocrRelease --omit=dev --ignore-scripts
  if ($LASTEXITCODE -ne 0) { throw 'No se pudieron instalar los componentes locales de lectura de imagen.' }
} finally { Pop-Location }
$profileId = [Guid]::NewGuid().ToString()
$profile = Join-Path (Join-Path $root 'profiles') $profileId
New-Item -ItemType Directory -Path $profile -Force | Out-Null
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
& icacls.exe $profile '/inheritance:r' '/grant:r' "*$($sid):(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'No se pudo proteger el perfil local.' }
$runScript = Join-Path $release 'run.ps1'
$arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$runScript`" -Profile `"$profile`" -Node `"$node`""
& (Join-Path $release 'startup.ps1') -Profile $profile -Node $node
# Let Task Scheduler release its previous instance before requesting a new run.
# Otherwise IgnoreNew can discard the start while the old wrapper is exiting.
$taskName = "AsistoSupport-$profileId"
Stop-ScheduledTask -TaskName $taskName
$deadline = (Get-Date).AddSeconds(15)
while ((Get-ScheduledTask -TaskName $taskName).State -eq 'Running') {
  if ((Get-Date) -gt $deadline) { throw 'La tarea anterior no se detuvo. Reintenta la instalacion.' }
  Start-Sleep -Milliseconds 200
}
# Only replace processes for this exact, preserved profile, after registration succeeds.
$owned = @(Get-CimInstance Win32_Process | Where-Object {
  $_.Name -in @('powershell.exe','node.exe') -and $_.CommandLine -and
  $_.CommandLine.Contains('"' + $profile + '"') -and $_.CommandLine.Contains($root + '\') -and
  ($_.CommandLine.Contains('\run.ps1"') -or $_.CommandLine.Contains('\agent.cjs"'))
})
foreach ($proc in ($owned | Sort-Object @{Expression={if ($_.Name -eq 'powershell.exe') {0} else {1}}})) {
  Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
}
Start-ScheduledTask -TaskName $taskName
$deadline = (Get-Date).AddSeconds(10)
while ((Get-ScheduledTask -TaskName $taskName).State -ne 'Running') {
  if ((Get-Date) -gt $deadline) { throw 'Windows no inicio la tarea de Asisto. Revisa el Programador de tareas.' }
  Start-Sleep -Milliseconds 200
}
$pairing = $null
$lastLocalError = $null
$deadline = (Get-Date).AddSeconds(45)
while ((Get-Date) -lt $deadline) {
  try {
    $pairing = Invoke-RestMethod -Uri 'http://127.0.0.1:17658/pairing' -Headers @{ Origin = 'https://asistobot.com.ar'; 'X-Asisto-Local' = '1' } -TimeoutSec 3
    if ($pairing.state -in @('pending','approved')) { break }
  } catch { $lastLocalError = $_.Exception.Message }
  Start-Sleep -Seconds 1
}
if (-not $pairing -or $pairing.state -notin @('pending','approved')) {
  $errorLog = Join-Path $profile 'logs\agent-error.log'
  $detail = if (Test-Path -LiteralPath $errorLog) { (Get-Content -LiteralPath $errorLog -Tail 12) -join [Environment]::NewLine } else { $lastLocalError }
  throw "La tarea se inicio, pero el agente no quedo operativo ni se registro en Asisto. Detalle: $detail`nRegistro: $errorLog"
}
$shell = New-Object -ComObject WScript.Shell
$link = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Vincular Asisto.lnk'
if (Test-Path -LiteralPath $link) {
  $shortcut = $shell.CreateShortcut($link)
  if ($shortcut.Arguments -like '*AsistoSupport*Vincular.ps1*') { Remove-Item -LiteralPath $link }
}
if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'Extension')) {
  $extension = Join-Path $root 'Extension'
  New-Item -ItemType Directory -Path $extension -Force | Out-Null
  Copy-Item -Path (Join-Path $PSScriptRoot 'Extension\*') -Destination $extension -Recurse -Force
  $extensionLink = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Extension Asisto.lnk'
  $shortcut = $shell.CreateShortcut($extensionLink)
  $shortcut.TargetPath = 'explorer.exe'
  $shortcut.Arguments = "`"$extension`""
  $shortcut.WorkingDirectory = $extension
  $shortcut.Description = 'Carpeta permanente de la extensión Asisto para Chrome'
  $shortcut.Save()
  Write-Host ''
  Write-Host 'EXTENSION PREPARADA:' -ForegroundColor Green
  Write-Host "1. En Chrome abre chrome://extensions"
  Write-Host '2. Activa Modo de desarrollador y pulsa Cargar descomprimida.'
  Write-Host "3. Selecciona esta carpeta: $extension"
  Write-Host 'Si ya estaba cargada, pulsa Recargar en la extension Asisto.'
  Write-Host 'Tambien quedo el acceso directo Extension Asisto en el Escritorio.'
}
if ($pairing.state -eq 'pending') {
  $authorizationUrl = "https://asistobot.com.ar/admin/wweb?device=$($pairing.code)"
  $authorizationFile = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Autorizar Asisto.txt'
  @(
    'ASISTO - AUTORIZAR ESTA PC'
    "Codigo: $($pairing.code)"
    "Enlace: $authorizationUrl"
    'Ingresa con el usuario de Asisto que utilizara esta PC y confirma la autorizacion.'
  ) | Set-Content -LiteralPath $authorizationFile -Encoding UTF8
  Write-Host "Agente registrado correctamente. Codigo de esta PC: $($pairing.code)"
  Write-Host 'Se abrira Asisto para autorizar esta PC con el usuario correcto.'
  Write-Host "Si el navegador no abre, usa: $authorizationUrl"
  Start-Process $authorizationUrl
} else {
  Write-Host 'Agente operativo y autorizado. Ingresa a Sesiones WhatsApp Web para ver o reconectar WhatsApp.'
  Start-Process 'https://asistobot.com.ar/ui/support'
}
Write-Host 'Luego el agente iniciara automaticamente al ingresar a Windows.'
Write-Host "Perfil instalado: $profile"
Write-Host "Diagnostico: $(Join-Path $profile 'logs')"
