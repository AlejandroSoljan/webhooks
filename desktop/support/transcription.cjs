// Asisto | Version: 5.00.384 | Fecha: 2026-12-18
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
function child(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(command, args, { windowsHide: true, ...options }); let stdout = '', stderr = '';
    const timeout = setTimeout(() => { p.kill(); reject(Error('local_transcription_timeout')); }, 15 * 60000);
    p.stdout.on('data', data => { stdout += data; if (stdout.length > 300000) p.kill(); });
    p.stderr.on('data', data => { stderr = (stderr + data).slice(-2000); });
    p.on('error', error => { clearTimeout(timeout); reject(Error('local_runtime_unavailable')); });
    p.on('exit', code => { clearTimeout(timeout); code === 0 ? resolve(stdout) : reject(Error('local_transcription_failed')); });
  });
}
function failureCode(stage, error) {
  const code = typeof error?.message === 'string' ? error.message : '';
  if (/^local_[a-z0-9_]+$/.test(code)) return code;
  const status = Number(error?.status ?? error?.statusCode ?? error?.output?.statusCode ?? error?.cause?.status);
  if (Number.isInteger(status) && status >= 100 && status <= 599) return `local_transcription_${stage}_http_${status}`;
  const networkCode = typeof error?.code === 'string' && /^[A-Z0-9_-]{2,24}$/.test(error.code) ? error.code.toLowerCase() : '';
  if (networkCode) return `local_transcription_${stage}_${networkCode}`;
  return ({
    queue: 'local_transcription_queue_failed',
    decode: 'local_audio_message_invalid',
    download: 'local_audio_download_failed',
    store: 'local_audio_storage_failed',
    model: 'local_transcription_failed',
    parse: 'local_transcription_invalid_output',
    save: 'local_transcription_save_failed',
  })[stage] || 'local_transcription_failed';
}
function createLocalTranscriber(profile, { manifest = require('./transcription-assets.json'), fetchImpl = fetch } = {}) {
  const root = path.join(profile, 'transcription'), model = path.join(root, 'model'), runtime = path.join(root, 'runtime');
  fs.mkdirSync(root, { recursive: true });
  for (const name of fs.readdirSync(root)) if (/^audio-[a-f0-9-]{36}\.ogg$/.test(name)) fs.rmSync(path.join(root, name), { force: true });
  let remote, busy = false, installing = false, lastPoll = 0;
  let state = { phase: 'not_installed', progress: 0, language: 'es', model: 'Whisper Small · CPU INT8', error: null };
  const ready = () => fs.existsSync(path.join(root, 'ready.json')) && fs.existsSync(path.join(runtime, 'python.exe')) && manifest.files.every(f => fs.existsSync(path.join(model, f.name)) && fs.statSync(path.join(model, f.name)).size === f.bytes);
  if (ready()) state.phase = 'ready';
  async function download(asset, dest) {
    if (fs.existsSync(dest) && fs.statSync(dest).size === asset.bytes) {
      const savedHash = crypto.createHash('sha256'); for await (const chunk of fs.createReadStream(dest)) savedHash.update(chunk);
      if (savedHash.digest('hex') === asset.sha256) return;
    }
    const response = await fetchImpl(asset.url, { signal: AbortSignal.timeout(30 * 60000) });
    if (!response.ok || !response.body) throw Error('model_download_failed');
    const hash = crypto.createHash('sha256'); let bytes = 0;
    const counter = new Transform({ transform(chunk, encoding, callback) { bytes += chunk.length; if (bytes > asset.bytes) return callback(Error('model_download_invalid')); hash.update(chunk); state.progress = Math.min(99, Math.floor(bytes / asset.bytes * 100)); callback(null, chunk); } });
    try {
      await pipeline(Readable.fromWeb(response.body), counter, fs.createWriteStream(dest + '.part'));
      if (bytes !== asset.bytes || hash.digest('hex') !== asset.sha256) throw Error('model_checksum_failed');
      fs.renameSync(dest + '.part', dest);
    } finally { fs.rmSync(dest + '.part', { force: true }); }
  }
  async function install() {
    if (installing || ready()) return;
    installing = true; state = { ...state, phase: 'downloading', error: null, progress: 0 };
    try {
      if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('local_windows_x64_required');
      const zip = path.join(root, 'runtime.zip'); state.item = 'Motor de transcripción';
      await download(manifest.runtime, zip);
      await child('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Expand-Archive -LiteralPath $env:ASISTO_TRANSCRIPTION_ZIP -DestinationPath $env:ASISTO_TRANSCRIPTION_RUNTIME -Force'], { env: { ...process.env, ASISTO_TRANSCRIPTION_ZIP: zip, ASISTO_TRANSCRIPTION_RUNTIME: runtime } });
      fs.mkdirSync(model, { recursive: true });
      for (const file of manifest.files) { state.item = 'Modelo: ' + file.name; await download(file, path.join(model, file.name)); }
      // Load the model offline before enabling it; catches missing DLLs and unsupported CPUs.
      await child(path.join(runtime, 'python.exe'), ['-c', 'from faster_whisper import WhisperModel; import sys; WhisperModel(sys.argv[1],device="cpu",compute_type="int8",local_files_only=True)', model], { env: { ...process.env, HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1' } });
      fs.writeFileSync(path.join(root, 'ready.json'), JSON.stringify({ revision: manifest.revision, at: new Date().toISOString() }));
      fs.rmSync(zip, { force: true }); state.phase = 'ready'; state.progress = 100;
    } catch (error) { state.phase = 'error'; state.error = error.message; }
    finally { installing = false; }
  }
  async function handle(input) {
    if (!remote) throw Error('agent_starting');
    if (input.action === 'download') { void install(); }
    else if (input.action === 'mode') {
      if (!['local','api'].includes(input.mode)) throw Error('invalid_transcription_mode');
      await remote('transcription/settings', { mode: input.mode });
    } else if (input.action === 'retry') { state.error = null; await remote('transcription/settings', { retry: true }); }
    else if (input.action !== 'status') throw Error('invalid_action');
    const settings = await remote('transcription/settings');
    return { ...state, ...settings, installed: ready(), busy, downloading: installing };
  }
  async function tick(baileys, socket) {
    if (busy || !remote || !ready() || Date.now() - lastPoll < 5000) return;
    busy = true; lastPoll = Date.now();
    let job, audioFile, stage = 'queue';
    try {
      ({ job } = await remote('transcription/next')); if (!job) return;
      if (!job.raw || job.audio?.seconds > 1800 || job.audio?.bytes > 32 * 1024 * 1024) throw Error('local_audio_unavailable_or_too_large');
      stage = 'decode';
      const raw = JSON.parse(job.raw, baileys.BufferJSON.reviver);
      stage = 'download';
      const buffer = await baileys.downloadMediaMessage(raw, 'buffer', { options: { signal: AbortSignal.timeout(60000) } }, { reuploadRequest: socket?.updateMediaMessage });
      if (buffer.length > 32 * 1024 * 1024) throw Error('local_audio_too_large');
      stage = 'store';
      audioFile = path.join(root, 'audio-' + crypto.randomUUID() + '.ogg'); fs.writeFileSync(audioFile, buffer);
      stage = 'model';
      const output = await child(path.join(runtime, 'python.exe'), [path.join(__dirname, 'transcribe.py'), model, audioFile], { env: { ...process.env, HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1' } });
      stage = 'parse';
      const result = JSON.parse(output.trim()); if (!result.text?.trim()) throw Error('local_transcription_empty');
      stage = 'save';
      await remote('transcription/complete', { id: job.id, claim: job.claim, text: result.text }); state.error = null;
    } catch (error) {
      state.error = failureCode(stage, error);
      if (job) try { await remote('transcription/complete', { id: job.id, claim: job.claim, error: state.error }); } catch {}
    } finally { if (audioFile) fs.rmSync(audioFile, { force: true }); busy = false; }
  }
  return { handle, tick, setRemote: fn => { remote = fn; } };
}
module.exports = { createLocalTranscriber, child, failureCode };
