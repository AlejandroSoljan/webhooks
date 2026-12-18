# Asisto | Version: 5.00.380 | Fecha: 2026-12-16
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$source = Join-Path $repo 'extensions/whatsapp-support'
$manifest = Get-Content -LiteralPath (Join-Path $source 'manifest.json') -Raw | ConvertFrom-Json
if ($manifest.manifest_version -ne 3 -or $manifest.version -notmatch '^\d+\.\d+\.\d+$') { throw 'El manifiesto de la extensión no tiene una versión válida.' }
$destination = Join-Path $repo ("static/downloads/AsistoChrome-{0}.zip" -f $manifest.version)
Compress-Archive -Path (Join-Path $source '*') -DestinationPath $destination -Force
Write-Output "Extensión $($manifest.version) lista: $destination"
