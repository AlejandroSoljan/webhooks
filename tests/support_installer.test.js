// Asisto | Version: 5.00.380 | Fecha: 2026-12-16
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');

test('combined Windows installer supports update and clean install with Edge/Chrome extension', () => {
  const installer = fs.readFileSync(path.join(root, 'desktop/support/Instalar.ps1'), 'utf8');
  const updater = fs.readFileSync(path.join(root, 'desktop/support/Actualizar.ps1'), 'utf8');
  const launcher = fs.readFileSync(path.join(root, 'desktop/support/Instalar.cmd'), 'utf8');
  const builder = fs.readFileSync(path.join(root, 'scripts/build_support_desktop.ps1'), 'utf8');
  const panel = fs.readFileSync(path.join(root, 'src/support/panel.html'), 'utf8');
  const download = panel.match(/AsistoTareas-[\d.]+\.zip/);
  assert.ok(download, 'visible installer download');
  const archive = fs.readFileSync(path.join(root, 'static/downloads', download[0]));
  const archiveText = archive.toString('latin1');

  assert.match(installer, /npm-cli\.js'\) ci --omit=dev --ignore-scripts/);
  assert.match(installer, /ci --prefix \$ocrRelease --omit=dev --ignore-scripts/);
  assert.match(installer, /image-ocr\.cjs/);
  assert.match(installer, /AsistoSupport\\Extension|Join-Path \$root 'Extension'/);
  assert.match(installer, /Extension Asisto\.lnk/);
  assert.match(installer, /127\.0\.0\.1:17658\/pairing/);
  assert.match(installer, /agent-error\.log/);
  assert.match(installer, /ASISTO_VERSION\.json/);
  assert.match(installer, /app-\{0\}.*releaseVersion/);
  assert.match(installer, /Actualizar\.ps1/);
  assert.match(updater, /ci --prefix \$stageWorker --omit=dev --ignore-scripts/);
  assert.match(updater, /ci --prefix \$stageOcr --omit=dev --ignore-scripts/);
  assert.match(updater, /status\.agentVersion/);
  assert.match(updater, /lastWhatsApp -eq 'connected'/);
  assert.match(updater, /worker-node_modules/);
  assert.match(installer, /requiredExtensionFiles/);
  assert.match(installer, /Autorizar Asisto\.txt/);
  assert.match(installer, /https:\/\/asistobot\.com\.ar\/admin\/wweb\?device=/);
  assert.match(installer, /Start-Process \$authorizationUrl/);
  assert.match(launcher, /Esta ventana permanecera abierta/);
  assert.match(launcher, /pause/);
  assert.match(builder, /extensions\/whatsapp-support/);
  assert.match(builder, /ASISTO_VERSION\.json/);
  assert.match(builder, /node_modules/);
  assert.match(builder, /Extension\/contacts-main\.js/);
  assert.match(builder, /ocr\/package-lock\.json/);
  assert.match(archiveText, /ASISTO_VERSION\.json/);
  assert.match(archiveText, /Extension[\\/]manifest\.json/);
  assert.match(archiveText, /agent\.cjs/);
  assert.match(archiveText, /image-ocr\.cjs/);
  assert.match(archiveText, /ocr[\\/]index\.cjs/);
  assert.doesNotMatch(archiveText, /node_modules/);
  assert.doesNotMatch(archiveText, /\.env/);
});

const updaterHarness = String.raw`
$ProgressPreference = 'SilentlyContinue'
$ErrorActionPreference = 'Stop'
$scenario = $env:ASISTO_TEST_SCENARIO
$root = Join-Path $env:LOCALAPPDATA 'AsistoSupport'
$global:fixtureProfile = Join-Path $root 'profiles\01010101-0101-0101-0101-010101010101'
$global:fixtureRelease = Join-Path $root 'app-test'
$global:fixtureNode = Join-Path $root 'runtime\node.exe'
$global:fixtureExtension = Join-Path $root 'Extension\manifest.json'
$global:fixtureStatus = Join-Path $global:fixtureProfile 'status.json'
$global:fixtureTask = [PSCustomObject]@{
  TaskName = 'AsistoSupport-01010101-0101-0101-0101-010101010101'
  TaskPath = '\'
  State = 'Running'
  Actions = @([PSCustomObject]@{ Arguments = ('-File "' + (Join-Path $global:fixtureRelease 'run.ps1') + '" -Profile "' + $global:fixtureProfile + '" -Node "' + $global:fixtureNode + '"') })
}
$global:fixtureStarts = 0
$global:fixturePolls = 0
$global:fixtureStopped = @()
function Set-Status($time, $state, $version = '5.00.380') {
  @{ updatedAt = $time; state = $state; whatsapp = 'connected'; agentVersion = $version } | ConvertTo-Json -Compress | Set-Content -LiteralPath $global:fixtureStatus
}
# This is deliberately in the future. A stale status must not be accepted
# merely because its timestamp compares as newer than the start instant.
Set-Status ([DateTimeOffset]::UtcNow.AddMinutes(2).UtcDateTime.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')) 'active' '5.00.363'
function Get-ScheduledTask { [CmdletBinding()]param($TaskName, $TaskPath) $global:fixtureTask }
function Get-ScheduledTaskInfo { [CmdletBinding()]param($TaskName, $TaskPath) [PSCustomObject]@{LastTaskResult=267009} }
function Write-Warning { param($Message) Write-Output $Message }
function Stop-ScheduledTask { param($TaskName, $TaskPath) $global:fixtureTask.State = 'Ready' }
function Start-ScheduledTask {
  param($TaskName, $TaskPath)
  if ($scenario -ne 'extension-failure' -and -not (Test-Path -LiteralPath $global:fixtureExtension)) { throw 'Extension must precede agent startup' }
  $global:fixtureStarts++
  $global:fixtureTask.State = 'Running'
}
function Get-CimInstance {
  param($ClassName, $Filter)
  if ($Filter -eq "Name='powershell.exe'") {
    if ($global:fixtureStopped -notcontains 789) {
      [PSCustomObject]@{
        Name='powershell.exe'
        ProcessId=789
        ExecutablePath='C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
        CommandLine=('powershell.exe -File "' + (Join-Path $global:fixtureRelease 'run.ps1') + '" -Profile "' + $global:fixtureProfile + '" -Node "' + $global:fixtureNode + '"')
      }
    }
    return
  }
  if ($global:fixtureStopped -notcontains 123) {
  [PSCustomObject]@{
    Name='node.exe'
    ProcessId=123
    ExecutablePath=$global:fixtureNode
    CommandLine=('"' + $global:fixtureNode + '" "' + (Join-Path $global:fixtureRelease 'agent.cjs') + '" "' + $global:fixtureProfile + '"')
  }
  }
  if ($global:fixtureStopped -notcontains 456) {
  [PSCustomObject]@{
    Name='node.exe'
    ProcessId=456
    ExecutablePath=$global:fixtureNode
    CommandLine=('"' + $global:fixtureNode + '" "' + (Join-Path $global:fixtureRelease 'agent.cjs') + '" "' + $global:fixtureProfile + '-another"')
  }
  }
}
function Stop-Process { [CmdletBinding()]param($Id, [switch]$Force) $global:fixtureStopped += $Id }
function Wait-Process { [CmdletBinding()]param($Id, $Timeout) }
function Get-Process { [CmdletBinding()]param($Id) }
function Copy-Item {
  [CmdletBinding()]param($LiteralPath, $Path, $Destination, [switch]$Recurse, [switch]$Force)
  if ($scenario -eq 'extension-failure' -and $Path) { throw 'fixture de copia' }
  Microsoft.PowerShell.Management\Copy-Item @PSBoundParameters
}
function Start-Sleep {
  param($Seconds, $Milliseconds)
  if (-not $global:fixtureStarts) { return }
  $global:fixturePolls++
  if ($global:fixturePolls -eq 2) {
    Set-Status ([DateTimeOffset]::UtcNow.AddMinutes(-2).UtcDateTime.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')) 'active' '5.00.363'
  }
  if ($global:fixturePolls -ge 3) {
    $now = [DateTimeOffset]::UtcNow.AddSeconds(1)
    $timestamp = if ($scenario -eq 'offset') { $now.ToOffset([TimeSpan]::FromMinutes(330)).ToString('o') }
      else { $now.UtcDateTime.ToString('yyyy-MM-ddTHH:mm:ss.fffZ') }
    $state = if ($scenario -eq 'agent-failure') { 'configuration_required' } else { 'active' }
    Set-Status $timestamp $state '5.00.380'
  }
}
$errorText = $null
try { & (Join-Path $env:ASISTO_TEST_PACKAGE 'Actualizar.ps1') } catch { $errorText = $_.Exception.Message }
[PSCustomObject]@{
  shell=$PSVersionTable.PSVersion.Major
  starts=$global:fixtureStarts
  polls=$global:fixturePolls
  stopped=@($global:fixtureStopped | Sort-Object -Unique)
  extension=(Test-Path -LiteralPath $global:fixtureExtension)
  error=$errorText
} | ConvertTo-Json -Compress
`;

test('updater accepts fresh offset timestamps, rejects old heartbeats and reports each component independently', { skip: process.platform !== 'win32' }, t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'asisto-updater-test-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(temp)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(temp).startsWith('asisto-updater-test-'));
    fs.rmSync(temp, { recursive: true, force: true });
  });
  const packageDir = path.join(temp, 'package');
  const desktop = path.join(root, 'desktop', 'support');
  const sources = ['Actualizar.ps1', 'agent.cjs', 'image-ocr.cjs', 'transcription.cjs', 'transcribe.py', 'transcription-assets.json', 'local.cjs', 'storage.cjs', 'protect.ps1', 'media-stream-patch.cjs', 'run.ps1', 'package.json', 'package-lock.json'];
  fs.mkdirSync(path.join(packageDir, 'Extension'), { recursive: true });
  fs.mkdirSync(path.join(packageDir, 'ocr'), { recursive: true });
  for (const file of sources) fs.copyFileSync(path.join(desktop, file), path.join(packageDir, file));
  fs.copyFileSync(path.join(root, 'ASISTO_VERSION.json'), path.join(packageDir, 'ASISTO_VERSION.json'));
  for (const file of ['index.cjs', 'package.json', 'package-lock.json']) fs.copyFileSync(path.join(desktop, 'ocr', file), path.join(packageDir, 'ocr', file));
  fs.writeFileSync(path.join(packageDir, 'Extension', 'manifest.json'), '{"version":"1.0.81","manifest_version":3,"background":{"service_worker":"background.js"}}');
  fs.writeFileSync(path.join(packageDir, 'ASISTO_VERSION.json'), '{"version":"5.00.380"}');
  fs.writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({ dependencies: { '@whiskeysockets/baileys': '7.2.3' } }));
  fs.writeFileSync(path.join(packageDir, 'package-lock.json'), JSON.stringify({ packages: { 'node_modules/@whiskeysockets/baileys': { version: '7.2.3' } } }));
  for (const file of ['background.js', 'panel.html', 'panel.js', 'content.js']) fs.writeFileSync(path.join(packageDir, 'Extension', file), '');
  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const encoded = Buffer.from(updaterHarness, 'utf16le').toString('base64');
  for (const scenario of ['zulu', 'offset', 'agent-failure', 'extension-failure']) {
    const appData = path.join(temp, scenario), install = path.join(appData, 'AsistoSupport');
    const profile = path.join(install, 'profiles', '01010101-0101-0101-0101-010101010101');
    const app = path.join(install, 'app-test'), runtime = path.join(install, 'runtime');
    const mediaFolder = path.join(app, 'node_modules', '@whiskeysockets', 'baileys', 'lib', 'Utils');
    for (const dir of [profile, runtime, mediaFolder]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(profile, 'protected-fixture'), 'preserve');
    fs.writeFileSync(path.join(app, 'run.ps1'), '# original code');
    fs.writeFileSync(path.join(app, 'node_modules', '@whiskeysockets', 'baileys', 'package.json'), '{"version":"7.0.0-rc14"}');
    fs.writeFileSync(path.join(mediaFolder, 'messages-media.js'), '// Asisto: propagate download errors to the consumer');
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ dependencies: { '@whiskeysockets/baileys': '7.0.0-rc14' } }));
    fs.writeFileSync(path.join(app, 'package-lock.json'), JSON.stringify({ packages: { 'node_modules/@whiskeysockets/baileys': { version: '7.0.0-rc14' } } }));
    const node = path.join(runtime, 'node.exe');
    try { fs.linkSync(process.execPath, node); } catch { fs.copyFileSync(process.execPath, node); }
    const npmCli = path.join(runtime, 'node_modules', 'npm', 'bin', 'npm-cli.js');
    fs.mkdirSync(path.dirname(npmCli), { recursive:true });
    fs.writeFileSync(npmCli, [
      "const fs=require('node:fs'),path=require('node:path');",
      "const args=process.argv.slice(2),prefix=args[args.indexOf('--prefix')+1],pkg=JSON.parse(fs.readFileSync(path.join(prefix,'package.json'),'utf8'));",
      "fs.mkdirSync(path.join(prefix,'node_modules'),{recursive:true});",
      "if(pkg.dependencies&&pkg.dependencies['@whiskeysockets/baileys']){const d=path.join(prefix,'node_modules','@whiskeysockets','baileys'),v=pkg.dependencies['@whiskeysockets/baileys'];fs.mkdirSync(path.join(d,'lib','Utils'),{recursive:true});fs.writeFileSync(path.join(d,'package.json'),JSON.stringify({version:v}));fs.writeFileSync(path.join(d,'lib','Utils','messages-media.js'),\"import { pipeline, Readable, Transform } from 'stream';\\nfunction download(fetched, output) { pipeline(fetched, output, () => {}); return output; }\");}",
      "process.exit(0);",
    ].join('\n'));
    const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
      env: { ...process.env, LOCALAPPDATA: appData, ASISTO_TEST_PACKAGE: packageDir, ASISTO_TEST_SCENARIO: scenario },
      encoding: 'utf8', timeout: 30000,
    });
    assert.equal(result.status, 0, result.error || result.stderr);
    const report = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1));
    assert.equal(report.shell, 5);
    assert.equal(report.starts, scenario === 'agent-failure' ? 2 : 1, result.stdout);
    assert.equal(report.polls, 3, result.stdout);
    assert.deepEqual(report.stopped, [123, 789]);
    assert.equal(report.extension, scenario !== 'extension-failure');
    assert.equal(fs.readFileSync(path.join(profile, 'protected-fixture'), 'utf8'), 'preserve');
    const installedBaileys = JSON.parse(fs.readFileSync(path.join(app, 'node_modules', '@whiskeysockets', 'baileys', 'package.json'), 'utf8')).version;
    assert.equal(installedBaileys, scenario === 'agent-failure' ? '7.0.0-rc14' : '7.2.3');
    if (scenario === 'agent-failure' || scenario === 'extension-failure') {
      assert.match(report.error, /actualizacion quedo incompleta/);
      assert.match(result.stdout, scenario === 'agent-failure' ? /configuration_required/ : /fixture de copia/);
      if (scenario === 'agent-failure') {
        assert.match(result.stdout, /Resultados?: 267009/);
        assert.match(result.stdout, /logs\\agent-error\.log/);
      }
    } else assert.equal(report.error, null, result.stdout);
  }
});
