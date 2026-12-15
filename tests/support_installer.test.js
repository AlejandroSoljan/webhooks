// Asisto | Version: 5.00.269 | Fecha: 2026-09-29
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');

test('combined Windows installer includes Baileys and the Chrome extension without dependencies', () => {
  const installer = fs.readFileSync(path.join(root, 'desktop/support/Instalar.ps1'), 'utf8');
  const launcher = fs.readFileSync(path.join(root, 'desktop/support/Instalar.cmd'), 'utf8');
  const builder = fs.readFileSync(path.join(root, 'scripts/build_support_desktop.ps1'), 'utf8');
  const panel = fs.readFileSync(path.join(root, 'src/support/panel.html'), 'utf8');
  const download = panel.match(/AsistoTareas-[\d.]+\.zip/);
  assert.ok(download, 'visible installer download');
  const archive = fs.readFileSync(path.join(root, 'static/downloads', download[0]));
  const archiveText = archive.toString('latin1');

  assert.match(installer, /npm-cli\.js'\) ci --omit=dev --ignore-scripts/);
  assert.match(installer, /AsistoSupport\\Extension|Join-Path \$root 'Extension'/);
  assert.match(installer, /Extension Asisto\.lnk/);
  assert.match(installer, /127\.0\.0\.1:17658\/pairing/);
  assert.match(installer, /agent-error\.log/);
  assert.match(installer, /Autorizar Asisto\.txt/);
  assert.match(installer, /https:\/\/asistobot\.com\.ar\/admin\/wweb\?device=/);
  assert.match(installer, /Start-Process \$authorizationUrl/);
  assert.match(launcher, /Esta ventana permanecera abierta/);
  assert.match(launcher, /pause/);
  assert.match(builder, /extensions\/whatsapp-support/);
  assert.match(archiveText, /Extension[\\/]manifest\.json/);
  assert.match(archiveText, /agent\.cjs/);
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
function Set-Status($time, $state) {
  @{ updatedAt = $time; state = $state } | ConvertTo-Json -Compress | Set-Content -LiteralPath $global:fixtureStatus
}
# This is deliberately in the future. A stale status must not be accepted
# merely because its timestamp compares as newer than the start instant.
Set-Status ([DateTimeOffset]::UtcNow.AddMinutes(2).UtcDateTime.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')) 'active'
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
  [PSCustomObject]@{
    ProcessId=123
    ExecutablePath=$global:fixtureNode
    CommandLine=('"' + $global:fixtureNode + '" "' + (Join-Path $global:fixtureRelease 'agent.cjs') + '" "' + $global:fixtureProfile + '"')
  }
  [PSCustomObject]@{
    ProcessId=456
    ExecutablePath=$global:fixtureNode
    CommandLine=('"' + $global:fixtureNode + '" "' + (Join-Path $global:fixtureRelease 'agent.cjs') + '" "' + $global:fixtureProfile + '-another"')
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
    Set-Status ([DateTimeOffset]::UtcNow.AddMinutes(-2).UtcDateTime.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')) 'active'
  }
  if ($global:fixturePolls -ge 3) {
    $now = [DateTimeOffset]::UtcNow.AddSeconds(1)
    $timestamp = if ($scenario -eq 'offset') { $now.ToOffset([TimeSpan]::FromMinutes(330)).ToString('o') }
      else { $now.UtcDateTime.ToString('yyyy-MM-ddTHH:mm:ss.fffZ') }
    $state = if ($scenario -eq 'agent-failure') { 'configuration_required' } else { 'active' }
    Set-Status $timestamp $state
  }
}
$errorText = $null
try { & (Join-Path $env:ASISTO_TEST_PACKAGE 'Actualizar.ps1') } catch { $errorText = $_.Exception.Message }
[PSCustomObject]@{
  shell=$PSVersionTable.PSVersion.Major
  starts=$global:fixtureStarts
  polls=$global:fixturePolls
  stopped=$global:fixtureStopped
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
  const sources = ['Actualizar.ps1', 'agent.cjs', 'transcription.cjs', 'transcribe.py', 'transcription-assets.json', 'local.cjs', 'media-stream-patch.cjs', 'run.ps1'];
  fs.mkdirSync(path.join(packageDir, 'Extension'), { recursive: true });
  for (const file of sources) fs.copyFileSync(path.join(desktop, file), path.join(packageDir, file));
  fs.writeFileSync(path.join(packageDir, 'Extension', 'manifest.json'), '{"version":"1.0.81","background":{"service_worker":"background.js"}}');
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
    fs.writeFileSync(path.join(mediaFolder, 'messages-media.js'), '// Asisto: propagate download errors to the consumer');
    const node = path.join(runtime, 'node.exe');
    try { fs.linkSync(process.execPath, node); } catch { fs.copyFileSync(process.execPath, node); }
    const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
      env: { ...process.env, LOCALAPPDATA: appData, ASISTO_TEST_PACKAGE: packageDir, ASISTO_TEST_SCENARIO: scenario },
      encoding: 'utf8', timeout: 30000,
    });
    assert.equal(result.status, 0, result.error || result.stderr);
    const report = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1));
    assert.equal(report.shell, 5);
    assert.equal(report.starts, 1, result.stdout);
    assert.equal(report.polls, 3, result.stdout);
    assert.deepEqual(report.stopped, [123]);
    assert.equal(report.extension, scenario !== 'extension-failure');
    assert.equal(fs.readFileSync(path.join(profile, 'protected-fixture'), 'utf8'), 'preserve');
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
