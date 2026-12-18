// Asisto | Version: 5.00.380 | Fecha: 2026-12-16
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const stream = require('node:stream');
const { patchSource } = require('../desktop/support/media-stream-patch.cjs');
const original = "import { Readable, Transform } from 'stream';\nfunction download(fetched, output) { return fetched.pipe(output, { end: true }); }";
const patched = patchSource(original);
const download = vm.runInNewContext(patched.replace("import { Readable, Transform, pipeline } from 'stream';", '') + '\ndownload', { ...stream });
test('download reset rejects consumer, closes source and permits next successful download', async () => {
  const input = new stream.Readable({ read() { this.destroy(Object.assign(new Error('terminated'), { code: 'ECONNRESET' })); } });
  const output = download(input, new stream.PassThrough());
  // Reproduce a consumer attaching after the HTTP source already failed.
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(async () => { for await (const chunk of output) {} }, { code: 'ECONNRESET' });
  assert.equal(input.destroyed, true);
  const success = download(stream.Readable.from([Buffer.from('complete')]), new stream.PassThrough());
  let text = ''; for await (const chunk of success) text += chunk;
  assert.equal(text, 'complete');
});
test('download consumer cancellation destroys upstream and patch is idempotent', async () => {
  const input = new stream.PassThrough(), output = download(input, new stream.PassThrough());
  output.destroy(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(input.destroyed, true); assert.equal(patchSource(patched), patched);
  assert.throws(() => patchSource('unexpected upstream source'), /Unsupported/);
});
test('Baileys 7.2.3 upstream pipeline passes preflight without rewriting the library', () => {
  const upstream = "import { pipeline, Readable, Transform } from 'stream';\nfunction download(fetched, output) { pipeline(fetched, output, () => {}); return output; }";
  assert.equal(patchSource(upstream), upstream);
});
