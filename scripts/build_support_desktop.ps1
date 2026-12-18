# Asisto | Version: 5.00.380 | Fecha: 2026-12-16
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$source = Join-Path $repo 'desktop/support'
$extension = Join-Path $repo 'extensions/whatsapp-support'
$destination = Join-Path $repo 'static/downloads'
$version = (Get-Content -LiteralPath (Join-Path $repo 'ASISTO_VERSION.json') -Raw | ConvertFrom-Json).version
$manifest = Get-Content -LiteralPath (Join-Path $extension 'manifest.json') -Raw | ConvertFrom-Json
if ($version -notmatch '^\d+\.\d+\.\d+$' -or $manifest.version -notmatch '^\d+\.\d+\.\d+$') { throw 'Las versiones del backend o extensión no son válidas.' }
New-Item -ItemType Directory -Path $destination -Force | Out-Null
$stage = Join-Path ([IO.Path]::GetTempPath()) ('AsistoTareas-' + [Guid]::NewGuid().ToString('N'))
try {
  New-Item -ItemType Directory -Path $stage -Force | Out-Null
  foreach ($name in @('Instalar.cmd','Instalar.ps1','Actualizar.cmd','Actualizar.ps1','run.ps1','startup.ps1','agent.cjs','image-ocr.cjs','media-stream-patch.cjs','local.cjs','storage.cjs','protect.ps1','transcribe.py','transcription.cjs','transcription-assets.json','transcription-runtime-lock.txt','TRANSCRIPCION-LOCAL.txt','package.json','package-lock.json','LEEME.txt')) {
    Copy-Item -LiteralPath (Join-Path $source $name) -Destination (Join-Path $stage $name) -Force
  }
  $ocrStage = Join-Path $stage 'ocr'
  New-Item -ItemType Directory -Path $ocrStage -Force | Out-Null
  foreach ($name in @('index.cjs','package.json','package-lock.json')) {
    Copy-Item -LiteralPath (Join-Path (Join-Path $source 'ocr') $name) -Destination (Join-Path $ocrStage $name) -Force
  }
  Copy-Item -LiteralPath (Join-Path $repo 'ASISTO_VERSION.json') -Destination (Join-Path $stage 'ASISTO_VERSION.json') -Force
  $extensionStage = Join-Path $stage 'Extension'
  New-Item -ItemType Directory -Path $extensionStage -Force | Out-Null
  Copy-Item -Path (Join-Path $extension '*') -Destination $extensionStage -Recurse -Force
  $archive = Join-Path $destination ("AsistoTareas-{0}.zip" -f $version)
  Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $archive -Force
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [IO.Compression.ZipFile]::OpenRead($archive)
  try {
    $entries = @($zip.Entries | ForEach-Object { $_.FullName.Replace('\','/') })
    foreach ($required in @('ASISTO_VERSION.json','Instalar.cmd','Instalar.ps1','Actualizar.cmd','Actualizar.ps1','agent.cjs','image-ocr.cjs','package-lock.json','ocr/index.cjs','ocr/package.json','ocr/package-lock.json','Extension/manifest.json','Extension/background.js','Extension/contacts-main.js','Extension/content.css','Extension/content.js','Extension/hubspot-ui.js','Extension/manager-logo.png','Extension/matcher.js','Extension/pairing-domain.css','Extension/pairing-domain.js','Extension/panel.css','Extension/panel.html','Extension/panel.js')) {
      if ($required -notin $entries) { throw "El instalador generado esta incompleto: falta $required." }
    }
    if ($entries | Where-Object { $_ -match '(^|/)node_modules(/|$)|(^|/)\.env($|/)' }) { throw 'El ZIP contiene dependencias o secretos que no deben distribuirse.' }
    $versionEntry = $zip.Entries | Where-Object { $_.FullName.Replace('\','/') -eq 'ASISTO_VERSION.json' } | Select-Object -First 1
    $manifestEntry = $zip.Entries | Where-Object { $_.FullName.Replace('\','/') -eq 'Extension/manifest.json' } | Select-Object -First 1
    if (-not $versionEntry -or -not $manifestEntry) { throw 'No se pudieron leer las versiones del ZIP generado.' }
    $packagedVersion = [IO.StreamReader]::new($versionEntry.Open())
    try { $archiveVersion = ($packagedVersion.ReadToEnd() | ConvertFrom-Json).version } finally { $packagedVersion.Dispose() }
    $packagedManifest = [IO.StreamReader]::new($manifestEntry.Open())
    try { $archiveExtensionVersion = ($packagedManifest.ReadToEnd() | ConvertFrom-Json).version } finally { $packagedManifest.Dispose() }
    if ($archiveVersion -ne $version -or $archiveExtensionVersion -ne $manifest.version) { throw 'Las versiones incluidas en el instalador no coinciden con sus fuentes.' }
  } finally { $zip.Dispose() }
  Write-Output "Instalador completo $version con extension $($manifest.version): $archive"
} finally {
  if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
}
