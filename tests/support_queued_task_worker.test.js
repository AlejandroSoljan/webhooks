// Asisto | Version: 5.00.366 | Fecha: 2026-12-15
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const { createVault } = require('../src/support/crypto');
const { scopedId } = require('../src/support/core');
const { deviceLeaseId } = require('../src/support/devices');
const { SupportService } = require('../src/support/service');
const { createQueuedTaskWorker } = require('../src/support/queued_task_worker');

let mongo, connection, db, service, now, paidCalls;
const vault = createVault({ test: Buffer.alloc(32, 24).toString('base64') }, 'test');
const jid = '123@s.whatsapp.net';
before(async () => {
  mongo = await MongoMemoryServer.create();
  connection = await new MongoClient(mongo.getUri()).connect();
  db = connection.db('support_queued_tasks_test');
});
after(async () => { await connection?.close(); await mongo?.stop(); });
beforeEach(async () => {
  await db.dropDatabase();
  now = new Date('2026-12-15T12:00:00Z');
  paidCalls = 0;
  service = new SupportService(db, vault, {
    now: () => now, allowPaidTranscription: false,
    transcribe: { run: async () => { paidCalls++; return { text: 'Unexpected provider call' }; } },
    titleAnalyzer: {
      run: async messages => ({
        model: 'fixture', subject: 'Revisar impresión',
        description: messages.map(message => message.text).join(' '),
      }),
    },
  });
});

async function owner({ tenantId = 'TEST', userTenantId = tenantId, state = 'approved' } = {}) {
  const _id = new ObjectId(), scope = { tenantId, userId: _id.toHexString() };
  await db.collection('users').insertOne({ _id, tenantId: userTenantId, role: 'user', allowedPages: ['support'] });
  await service.col('devices').insertOne({ _id: 'device:' + scope.userId, ...scope, state, expiresAt: new Date(+now + 86400000) });
  return scope;
}

async function ingest(scope, id, message = {}) {
  return service.ingest(scope, { id, jid, at: now, fromMe: false, text: 'Manager no imprime la factura', ...message });
}

test('offline task worker processes recent text even with a pending API-mode audio, without billing or consuming the audio', async () => {
  const scope = await owner();
  const audio = await ingest(scope, 'audio', { text: '', audio: { seconds: 12 }, raw: 'fixture-media' });
  const request = await ingest(scope, 'text');
  const worker = createQueuedTaskWorker({ getService: async () => service });
  assert.equal(await worker.tick(), 0, 'the normal incoming-message delay still applies');
  now = new Date(+now + 180001);
  assert.equal(await worker.tick(), 1);
  assert.equal(await worker.tick(), 0);

  const [draft] = await service.listDrafts(scope, undefined, 'tasks');
  assert.ok(draft);
  assert.deepEqual(draft.messageIds, [request.id]);
  assert.match(draft.fields.description, /Manager no imprime la factura/);
  const parked = await service.col('jobs').findOne(scope);
  assert.equal(parked.state, 'done');
  assert.equal(parked.awaitingDesktopAudio, true);
  const saved = await service.col('messages').findOne({ _id: audio.id, ...scope });
  assert.deepEqual(vault.open(saved.payload, saved._id), { text: '', raw: 'fixture-media' });
  assert.equal(paidCalls, 0);

  const desktop = new SupportService(db, vault, {
    now: () => now, titleAnalyzer: service.titleAnalyzer,
    transcribe: { model: 'fixture', run: async () => { paidCalls++; return { text: 'La impresora muestra un error' }; } },
  });
  const check = async () => {};
  assert.equal(await desktop.resumeDesktopAudio(scope, check), true);
  assert.equal(await desktop.resumeDesktopAudio(scope, check), false, 'the deferred job is scheduled only once');
  assert.equal(await worker.tick(), 0, 'only the desktop worker can consume the audio replay');
  assert.equal(await desktop.runOne(check, scope), true);
  const completed = await desktop.col('jobs').findOne(scope);
  assert.equal(completed.state, 'done');
  assert.equal(completed.awaitingDesktopAudio, undefined);
  assert.equal(completed.desktopAudioReplay, undefined);
  const transcribed = await desktop.col('messages').findOne({ _id: audio.id, ...scope });
  assert.equal(vault.open(transcribed.payload, transcribed._id).transcribed, true);
  assert.equal(await desktop.resumeDesktopAudio(scope, check), false);
  assert.equal(paidCalls, 1);
});

test('offline task worker recovers a recent audio-blocked failure only once', async () => {
  const blocked = await owner(), unrelated = await owner();
  await ingest(blocked, 'audio-blocked');
  await ingest(unrelated, 'unrelated');
  now = new Date(+now + 180001);
  await service.col('jobs').updateOne(blocked, { $set: { state: 'failed', attempts: 3, error: 'local_transcription_pending' } });
  await service.col('jobs').updateOne(unrelated, { $set: { state: 'failed', attempts: 3, error: 'task_grouping_invalid' } });
  const worker = createQueuedTaskWorker({ getService: async () => service });
  assert.equal(await worker.tick(), 1);
  const recovered = await service.col('jobs').findOne(blocked);
  assert.equal(recovered.state, 'done');
  assert.deepEqual(recovered.offlineRecoveryAt, now);
  assert.equal((await service.col('jobs').findOne(unrelated)).state, 'failed');
  await service.col('jobs').updateOne(blocked, { $set: { state: 'failed', attempts: 3, error: 'local_transcription_pending' } });
  assert.equal(await worker.tick(), 0);
  assert.equal((await service.col('jobs').findOne(blocked)).state, 'failed');
});

test('offline task scan advances past active and unauthorized devices while leaving old and custom jobs untouched', async () => {
  const active = await owner(), foreign = await owner({ userTenantId: 'OTHER' });
  const ready = await owner(), old = await owner(), custom = await owner();
  for (const [scope, id] of [[active, 'active'], [foreign, 'foreign'], [old, 'old'], [custom, 'custom'], [ready, 'ready']]) {
    await ingest(scope, id);
    now = new Date(+now + 1000);
  }
  now = new Date(+now + 180001);
  await service.col('leases').insertOne({ _id: deviceLeaseId(active), ...active, source: 'desktop', until: new Date(+now + 30000) });
  await service.col('jobs').updateOne(old, { $set: { dueAt: new Date(+now - 49 * 3600000) } });
  await service.col('jobs').updateOne({ _id: scopedId(custom, 'job', jid, 'live'), ...custom }, { $set: { reviewMessageIds: [] } });
  const worker = createQueuedTaskWorker({ getService: async () => service, scanLimit: 1, workLimit: 1 });
  assert.equal(await worker.tick(), 0);
  assert.equal(await worker.tick(), 0);
  assert.equal(await worker.tick(), 1);
  assert.equal((await service.col('jobs').findOne(ready)).state, 'done');
  for (const scope of [active, foreign, old, custom]) assert.equal((await service.col('jobs').findOne(scope)).state, 'pending');
});

test('an overdue job with a fresh heartbeat progresses only when no other task claim is live', async () => {
  const scope = await owner();
  await ingest(scope, 'request');
  now = new Date(+now + 270001);
  await service.col('leases').insertOne({ _id: deviceLeaseId(scope), ...scope, source: 'desktop', until: new Date(+now + 30000) });
  await service.col('jobs').insertOne({
    _id: 'another-task-claim', ...scope, jid: '456@s.whatsapp.net',
    state: 'processing', dueAt: now, leaseUntil: new Date(+now + 10000),
  });
  const worker = createQueuedTaskWorker({ getService: async () => service });
  assert.equal(await worker.tick(), 0);
  now = new Date(+now + 10001);
  assert.equal(await worker.tick(), 1);
  assert.equal((await service.col('jobs').findOne({ _id: scopedId(scope, 'job', jid, 'live') })).state, 'done');
});

test('offline task timer ignores a tick while a prior tick is still resolving its service', async () => {
  let release;
  const worker = createQueuedTaskWorker({ getService: () => new Promise(resolve => { release = resolve; }) });
  const inFlight = worker.tick();
  assert.equal(await worker.tick(), 0);
  release(service);
  assert.equal(await inFlight, 0);
});
