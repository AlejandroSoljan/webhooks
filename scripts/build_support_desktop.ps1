# Asisto | Version: 5.00.363 | Fecha: 2026-12-14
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
  foreach ($name in @('Instalar.cmd','Instalar.ps1','Actualizar.cmd','Actualizar.ps1','run.ps1','startup.ps1','agent.cjs','media-stream-patch.cjs','local.cjs','storage.cjs','protect.ps1','transcribe.py','transcription.cjs','transcription-assets.json','transcription-runtime-lock.txt','TRANSCRIPCION-LOCAL.txt','package.json','package-lock.json','LEEME.txt')) {
    Copy-Item -LiteralPath (Join-Path $source $name) -Destination (Join-Path $stage $name) -Force
  }
  $extensionStage = Join-Path $stage 'Extension'
  New-Item -ItemType Directory -Path $extensionStage -Force | Out-Null
  Copy-Item -Path (Join-Path $extension '*') -Destination $extensionStage -Recurse -Force
  Compress-Archive -Path (Join-Path $stage '*') -DestinationPath (Join-Path $destination ("AsistoTareas-{0}.zip" -f $version)) -Force
} finally {
  if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
}
