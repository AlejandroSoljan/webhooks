// Asisto | Version: 5.00.384 | Fecha: 2026-12-18
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { failureCode } = require('../desktop/support/transcription.cjs');

test('local transcription failures identify the safe processing stage', () => {
  assert.equal(failureCode('download', new Error('private media URL is unavailable')), 'local_audio_download_failed');
  assert.equal(failureCode('queue', Object.assign(new Error('Agent request failed'), { status: 404 })), 'local_transcription_queue_http_404');
  assert.equal(failureCode('save', Object.assign(new Error('Agent request failed'), { status: 503 })), 'local_transcription_save_http_503');
  assert.equal(failureCode('download', Object.assign(new Error('media unavailable'), { output: { statusCode: 410 } })), 'local_transcription_download_http_410');
  assert.equal(failureCode('download', Object.assign(new Error('media unavailable'), { code: 'ECONNRESET' })), 'local_transcription_download_econnreset');
  assert.equal(failureCode('model', new Error('local_runtime_unavailable')), 'local_runtime_unavailable');
  assert.equal(failureCode('unknown', new Error('conversation text must not leak')), 'local_transcription_failed');
});
