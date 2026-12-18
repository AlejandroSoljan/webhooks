// Asisto | Version: 5.00.380 | Fecha: 2026-12-16
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { storage } = require('../desktop/support/storage.cjs');
const { EventEmitter } = require('node:events');
const { run } = require('../desktop/support/agent.cjs');

test('contact snapshot restores saved names and aliases without applying app-state changes', async () => {
  const { readContactSnapshot } = require('../desktop/support/agent.cjs');
  const snapshot = { fixture: true }, reads = [];
  const result = await readContactSnapshot({
    extractSyncdPatches: async () => ({ critical_unblock_low: { snapshot } }),
    decodeSyncdSnapshot: async (name, value, getKey, minimum, verify) => {
      assert.equal(name, 'critical_unblock_low'); assert.equal(value, snapshot); assert.equal(minimum, undefined); assert.equal(verify, true); assert.deepEqual(await getKey('key'), { keyData: 'fixture' });
      return { mutationMap: { contact: { index: ['contact', '549111@s.whatsapp.net'], syncAction: { value: { contactAction: { fullName: 'Agenda WhatsApp' } } } }, setting: { index: ['setting', '549111@s.whatsapp.net'], syncAction: { value: { muteAction: {} } } } } };
    },
  }, { query: async (request, timeout) => { assert.equal(request.content[0].content[0].attrs.return_snapshot, 'true'); assert.equal(timeout, 15000); return {}; } }, key => { reads.push(key); return key === 'app-state-sync-key:key' ? { keyData: 'fixture' } : key === 'lid-mapping:549111' ? '123' : undefined; });
  assert.deepEqual([...result], [{ id: '549111@s.whatsapp.net', name: 'Agenda WhatsApp', lid: '123@lid', phoneNumber: '549111@s.whatsapp.net' }]);
  assert.deepEqual(reads, ['app-state-sync-key:key', 'lid-mapping:549111']);
});
test('contact snapshot applies incremental pages when the base snapshot has no contacts', async () => {
  const { readContactSnapshot } = require('../desktop/support/agent.cjs'); let queries = 0, pages = 0;
  const result = await readContactSnapshot({
    extractSyncdPatches: async response => ({ critical_unblock_low: response === 1 ? { snapshot: {}, patches: [{}], hasMorePatches: true } : { patches: [{}], hasMorePatches: false } }),
    decodeSyncdSnapshot: async () => ({ state: { version: 1 }, mutationMap: {} }),
    decodePatches: async (name, patches, state) => ({ state: { version: state.version + 1 }, mutationMap: { contact: { index: ['contact','123@lid'], syncAction: { value: { lidContactAction: { fullName: ++pages === 1 ? 'Anterior' : 'Actual' } } } } } }),
  }, { query: async request => { if (++queries === 2) assert.equal(request.content[0].content[0].attrs.version, '2'); return queries; } }, () => undefined);
  assert.equal(queries, 2); assert.equal(result.length, 1); assert.equal(result[0].name, 'Actual');
});

test('pending pairing and subsequent retries never open the browser', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'asisto-agent-test-'));
  const childProcess = require('node:child_process'), originalSpawn = childProcess.spawn;
  const agentPath = require.resolve('../desktop/support/agent.cjs');
  const data = new Map(); let launches = 0, starts = 0;
  const listeners = new Map(['SIGINT', 'SIGTERM'].map(signal => [signal, new Set(process.listeners(signal))]));
  try {
    childProcess.spawn = () => { launches++; return { unref() {} }; };
    delete require.cache[agentPath];
    const { run: pendingRun } = require(agentPath);
    for (let retry = 0; retry < 2; retry++) {
      await pendingRun({ profile, store: { read: key => data.get(key), write: (key, value) => data.set(key, value) }, loadBaileys: async () => ({}),
        fetchImpl: async url => {
          if (url.endsWith('/start')) { starts++; return { ok: true, json: async () => ({ token: 'fixture', expiresAt: new Date(Date.now() + 600000), verificationUrl: 'https://asistobot.com.ar/admin/wweb?device=ABCDEF123456' }) }; }
          return { ok: false, status: 401 };
        },
      });
    }
    assert.equal(starts, 2); assert.equal(launches, 0);
    assert.equal(JSON.parse(fs.readFileSync(path.join(profile, 'status.json'))).verificationUrl, 'https://asistobot.com.ar/admin/wweb?device=ABCDEF123456');
  } finally {
    childProcess.spawn = originalSpawn; delete require.cache[agentPath];
    for (const [signal, old] of listeners) for (const listener of process.listeners(signal)) if (!old.has(listener)) process.removeListener(signal, listener);
    assert.equal(path.dirname(path.resolve(profile)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(profile).startsWith('asisto-agent-test-'));
    fs.rmSync(profile, { recursive: true, force: true });
  }
});
test('desktop credentials survive restart protected by the Windows user account', { skip: process.platform !== 'win32' }, () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'asisto-storage-test-'));
  try {
    const first = storage(profile);
    first.write('account', { token: 'private-fixture-token' });
    first.write('auth:creds', 'private-fixture-creds');
    assert.deepEqual(storage(profile).read('account'), { token: 'private-fixture-token' });
    assert.equal(storage(profile).read('auth:creds'), 'private-fixture-creds');
    for (const file of fs.readdirSync(profile)) assert.equal(fs.readFileSync(path.join(profile, file)).includes(Buffer.from('private-fixture')), false);
    first.write('account', null); assert.equal(first.read('account'), null);
  } finally {
    assert.equal(path.dirname(path.resolve(profile)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(profile).startsWith('asisto-storage-test-'));
    fs.rmSync(profile, { recursive: true, force: true });
  }
});
test('a previously approved desktop automatically starts Baileys, sends QR/messages and stops on revocation', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'asisto-agent-test-'));
  const data = new Map([['account', { approved: true, token: 'fixture-device-token' }]]), calls = [];
  let heartbeats = 0, connections = 0, ends = 0;
  const previousExitCode = process.exitCode;
  const listeners = new Map(['SIGINT', 'SIGTERM'].map(signal => [signal, new Set(process.listeners(signal))]));
  try {
    await run({ profile, store: { read: key => data.get(key), write: (key, value) => data.set(key, value) }, sleep: () => new Promise(resolve => setTimeout(resolve, 20)),
      loadBaileys: async () => ({ initAuthCreds: () => ({}), BufferJSON: {}, normalizeMessageContent: value => value,
        fetchLatestWaWebVersion: async () => ({ version: [2, 3000, 1059144428], isLatest: true }),
        default({ version }) {
          assert.deepEqual(version, [2, 3000, 1059144428]);
          connections++; const ev = new EventEmitter();
          setImmediate(() => {
            ev.emit('connection.update', { qr: 'fixture-qr' });
            ev.emit('contacts.upsert', [{ id: '123@s.whatsapp.net', lid: '123@lid', name: 'Nombre de agenda' }]);
            ev.emit('contacts.update', [{ id: '123@s.whatsapp.net', notify: 'Nombre del perfil' }]);
            ev.emit('connection.update', { connection: 'open' });
            const messages = Array.from({ length: 60 }, (_, i) => ({ key: { id: 'fixture-message-' + i, remoteJid: '123@s.whatsapp.net', fromMe: i === 0 }, pushName: i === 0 ? 'Nombre propio' : 'Nombre del perfil', messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: 'Manager no imprime' } }));
            messages[1].message = { imageMessage: { caption: 'Revisar el error de la imagen' } };
            messages[2].message = { imageMessage: { mimetype:'image/jpeg', fileLength:1024, directPath:'/synthetic-image', mediaKey:'synthetic-media-key' } };
            messages.splice(25, 0, { ...messages[25], key: { ...messages[25].key, id: 'invalid-date' }, messageTimestamp: undefined });
            ev.emit('messages.upsert', { messages });
          });
          return { ev, end() { ends++; } };
        },
      }),
      fetchImpl: async (url, options) => {
        const route = url.split('/').at(-1), body = JSON.parse(options.body); calls.push({ route, body });
        const revoked = route === 'heartbeat' && ++heartbeats >= 24;
        const uploadFailed = route === 'messages' && calls.filter(call => call.route === 'messages').length === 1;
        return { ok: !revoked && !uploadFailed, status: revoked ? 401 : uploadFailed ? 503 : 200, json: async () => route === 'heartbeat' ? { desired: 'connected', validated: true } : { ok: true } };
      },
      recognizeImage: async image => image.directPath === '/synthetic-image' ? 'Revisar stock del pedido 31' : '',
    });
    assert.equal(connections, 1); assert.equal(ends, 1);
    assert.ok(calls.some(call => call.route === 'session' && call.body.qr === 'fixture-qr'));
    assert.equal(calls.find(call => call.route === 'messages').body.messages[0].text, 'Manager no imprime');
    assert.ok(calls.some(call => call.route === 'contacts' && call.body.contacts.some(contact => contact.jid === '123@lid' && contact.name === 'Nombre de agenda')));
    const uploads = calls.filter(call => call.route === 'messages');
    assert.ok(uploads.some(call => call.body.messages.some(message => message.id === 'fixture-message-1' && message.text === 'Revisar el error de la imagen')));
    const imageOnly = uploads.flatMap(call => call.body.messages).find(message => message.id === 'fixture-message-2');
    assert.equal(imageOnly.text, '[Texto detectado localmente en la imagen]\nRevisar stock del pedido 31');
    assert.deepEqual(imageOnly.image, { mimetype:'image/jpeg', bytes:1024, hasCaption:false });
    assert.equal(imageOnly.raw, null, 'The encrypted WhatsApp image key is never forwarded with the message.');
    assert.ok(uploads.every(call => call.body.messages.every(message => message.name === 'Nombre de agenda')));
    assert.equal(uploads.slice(1).reduce((n, call) => n + call.body.messages.length, 0), 60);
    assert.ok(uploads.every(call => call.body.messages.every(message => message.id !== 'invalid-date')));
    assert.ok(uploads.some(call => call.body.messages.length === 25));
    assert.ok(uploads.every(call => call.body.messages.length <= 25 && Buffer.byteLength(JSON.stringify(call.body)) <= 110000));
    assert.deepEqual(data.get('outbox-index'), []);
    assert.equal(JSON.parse(fs.readFileSync(path.join(profile, 'status.json'))).state, 'access_revoked');
  } finally {
    process.exitCode = previousExitCode;
    for (const [signal, old] of listeners) for (const listener of process.listeners(signal)) if (!old.has(listener)) process.removeListener(signal, listener);
    assert.equal(path.dirname(path.resolve(profile)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(profile).startsWith('asisto-agent-test-'));
    fs.rmSync(profile, { recursive: true, force: true });
  }
});

test('live WhatsApp upserts bypass a slow contact snapshot and retain each conversation JID', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'asisto-agent-test-'));
  const data = new Map([['account', { approved: true, token: 'fixture-device-token' }], ['auth:app-state-sync-key:stored-key', JSON.stringify({ keyData: 'fixture' })]]), uploads = [];
  let events, authKey, snapshotStartedResolve, snapshotFinishedResolve, releaseSnapshot, uploadAt = 0, snapshotFinishedAt = 0;
  const snapshotStarted = new Promise(resolve => { snapshotStartedResolve = resolve; });
  const snapshotFinished = new Promise(resolve => { snapshotFinishedResolve = resolve; });
  const snapshotGate = new Promise(resolve => { releaseSnapshot = resolve; });
  let heartbeats = 0;
  const previousExitCode = process.exitCode;
  const listeners = new Map(['SIGINT', 'SIGTERM'].map(signal => [signal, new Set(process.listeners(signal))]));
  const at = Math.floor(Date.now() / 1000);
  try {
    await run({
      profile,
      store: { read: key => data.get(key), write: (key, value) => data.set(key, value) },
      sleep: async () => new Promise(resolve => setTimeout(resolve, 5)),
      loadBaileys: async () => ({
        initAuthCreds: () => ({}), BufferJSON: {}, normalizeMessageContent: value => value,
        extractSyncdPatches: async () => ({ critical_unblock_low: { snapshot: {} } }),
        decodeSyncdSnapshot: async () => { snapshotFinishedAt = Date.now(); snapshotFinishedResolve(); return { mutationMap: {} }; },
        proto: { Message: { AppStateSyncKeyData: { create: value => ({ ...value, hydrated: true }) } } },
        default({ auth }) {
          void auth.keys.get('app-state-sync-key', ['stored-key']).then(value => { authKey = value['stored-key']; });
          events = new EventEmitter();
          const active = {
            ev: events, user: { id: '5491000000000@s.whatsapp.net' }, end() {},
            async query() { snapshotStartedResolve(); await snapshotGate; return {}; },
          };
          setImmediate(async () => {
            events.emit('connection.update', { connection: 'open' });
            await snapshotStarted;
            events.emit('messages.upsert', { type: 'notify', messages: [
              { key: { id: 'mion-inbound', remoteJid: '5491111111111@s.whatsapp.net', fromMe: false }, messageTimestamp: at, message: { conversation: 'Revisar pedido' } },
              { key: { id: 'otro-chat-inbound', remoteJid: '5492222222222@s.whatsapp.net', fromMe: false }, messageTimestamp: at, message: { conversation: 'Confirmar entrega' } },
            ] });
          });
          return active;
        },
      }),
      fetchImpl: async (url, options) => {
        const route = url.split('/').at(-1);
        if (route === 'messages') { uploads.push(...JSON.parse(options.body).messages); uploadAt = Date.now(); }
        const revoked = route === 'heartbeat' && (++heartbeats > 100 || uploads.length > 0);
        return { ok: !revoked, status: revoked ? 401 : 200, json: async () => route === 'heartbeat' ? { desired: 'connected', validated: true } : { ok: true } };
      },
    });
    assert.deepEqual(uploads.map(row => [row.id, row.jid]), [
      ['mion-inbound', '5491111111111@s.whatsapp.net'],
      ['otro-chat-inbound', '5492222222222@s.whatsapp.net'],
    ]);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(authKey, { keyData: 'fixture', hydrated: true }, 'Baileys 7.2 uses proto create() for stored app-state keys.');
    assert.ok(uploadAt > 0 && snapshotFinishedAt === 0, 'The live messages must upload while contact restoration is still pending.');
    const agentStatus = JSON.parse(fs.readFileSync(path.join(profile, 'status.json')));
    assert.equal(agentStatus.inbound.messagesObserved, 2);
    assert.equal(agentStatus.inbound.lastUpsertType, 'notify');
    releaseSnapshot();
    await snapshotFinished;
    assert.ok(uploadAt < snapshotFinishedAt, 'The upload must precede contact snapshot completion.');
  } finally {
    releaseSnapshot();
    process.exitCode = previousExitCode;
    for (const [signal, old] of listeners) for (const listener of process.listeners(signal)) if (!old.has(listener)) process.removeListener(signal, listener);
    assert.equal(path.dirname(path.resolve(profile)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(profile).startsWith('asisto-agent-test-'));
    fs.rmSync(profile, { recursive: true, force: true });
  }
});

test('the agent publishes reciprocal address mappings from its own linked-device store', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'asisto-agent-test-'));
  const data = new Map([
    ['account', { approved:true, token:'fixture-device-token' }],
    ['contacts', {
      '5491111111111@s.whatsapp.net': { name:'Patricia' },
      '5492222222222@s.whatsapp.net': { name:'Otra persona' },
    }],
    ['contacts-pending', Array.from({ length:60 }, (_, index) => 'unnamed-' + index)],
    ['auth:lid-mapping:5491111111111', JSON.stringify('12345')],
    ['auth:lid-mapping:12345_reverse', JSON.stringify('5491111111111')],
    ['auth:lid-mapping:5492222222222', JSON.stringify('98765')],
    ['auth:lid-mapping:98765_reverse', JSON.stringify('5493333333333')],
  ]);
  const uploaded = [];
  let heartbeats = 0;
  const previousExitCode = process.exitCode;
  const listeners = new Map(['SIGINT', 'SIGTERM'].map(signal => [signal, new Set(process.listeners(signal))]));
  try {
    await run({
      profile,
      store: { read:key => data.get(key), write:(key, value) => data.set(key, value) },
      sleep: async () => new Promise(resolve => setImmediate(resolve)),
      loadBaileys: async () => ({
        initAuthCreds: () => ({}), BufferJSON: {},
        default: () => ({ ev:new EventEmitter(), end() {} }),
      }),
      fetchImpl: async (url, options) => {
        const route = url.split('/').at(-1);
        if (route === 'contacts') uploaded.push(...JSON.parse(options.body).contacts);
        const revoked = route === 'heartbeat' && (++heartbeats > 12 || uploaded.length >= 2);
        return { ok:!revoked, status:revoked ? 401 : 200, json:async () => ({ desired:'connected', validated:true }) };
      },
    });
    const bound = uploaded.filter(contact => contact.addressBinding);
    assert.equal(bound.length, 2);
    assert.deepEqual(bound.map(contact => contact.jid).sort(), ['12345@lid', '5491111111111@s.whatsapp.net']);
    assert.ok(bound.every(contact => contact.addressBinding.pn === '5491111111111@s.whatsapp.net' &&
      contact.addressBinding.lid === '12345@lid'));
    assert.equal(uploaded.some(contact => contact.jid === '5492222222222@s.whatsapp.net'), false);
  } finally {
    process.exitCode = previousExitCode;
    for (const [signal, old] of listeners) for (const listener of process.listeners(signal)) if (!old.has(listener)) process.removeListener(signal, listener);
    assert.equal(path.dirname(path.resolve(profile)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(profile).startsWith('asisto-agent-test-'));
    fs.rmSync(profile, { recursive:true, force:true });
  }
});

test('a message replay received after upload is sent again for identity recovery', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'asisto-agent-test-'));
  const data = new Map([['account', { approved: true, token: 'fixture-device-token' }]]);
  const uploads = [];
  const message = {
    key: { id: 'REPLAY0123456789', remoteJid: '123@s.whatsapp.net', fromMe: false },
    messageTimestamp: Math.floor(Date.now() / 1000),
    message: { conversation: 'Revisar el sistema' },
  };
  let events, replayed = false, heartbeats = 0;
  const previousExitCode = process.exitCode;
  const listeners = new Map(['SIGINT', 'SIGTERM'].map(signal => [signal, new Set(process.listeners(signal))]));
  try {
    await run({
      profile,
      store: { read: key => data.get(key), write: (key, value) => data.set(key, value) },
      sleep: async () => {
        await new Promise(resolve => setTimeout(resolve, 10));
        if (uploads.length === 1 && !replayed && !data.get('outbox-index')?.length) {
          replayed = true;
          events.emit('messages.upsert', { messages: [message] });
        }
      },
      loadBaileys: async () => ({
        initAuthCreds: () => ({}), BufferJSON: {}, normalizeMessageContent: value => value,
        default() {
          events = new EventEmitter();
          setImmediate(() => { events.emit('connection.update', { connection: 'open' }); events.emit('messages.upsert', { messages: [message] }); });
          return { ev: events, end() {} };
        },
      }),
      fetchImpl: async (url, options) => {
        const route = url.split('/').at(-1);
        if (route === 'messages') uploads.push(...JSON.parse(options.body).messages);
        const revoked = route === 'heartbeat' && (++heartbeats > 30 || uploads.length >= 2);
        return { ok: !revoked, status: revoked ? 401 : 200, json: async () => route === 'session' ? { ok: true } : { desired: 'connected', validated: true } };
      },
    });
    assert.equal(replayed, true);
    assert.deepEqual(uploads.map(row => row.id), [message.key.id, message.key.id]);
  } finally {
    process.exitCode = previousExitCode;
    for (const [signal, old] of listeners) for (const listener of process.listeners(signal)) if (!old.has(listener)) process.removeListener(signal, listener);
    assert.equal(path.dirname(path.resolve(profile)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(profile).startsWith('asisto-agent-test-'));
    fs.rmSync(profile, { recursive: true, force: true });
  }
});

test('an oversized legacy outbox record does not block later messages', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'asisto-agent-test-'));
  const stored = { jid: '123@s.whatsapp.net', fromMe: false, name: 'Agenda', at: new Date().toISOString(), historical: false };
  const audio = { seconds: 1, mimetype: 'audio/ogg', bytes: 400 };
  const records = [
    { id: 'over-raw-limit', text: '', audio, raw: 'A'.repeat(64001) },
    { id: 'over-frame-limit', text: '', audio, raw: '\\'.repeat(60000) },
    { id: 'oversize-text', text: '\0'.repeat(20000) },
    { id: 'preserve-raw-one', text: '', audio, raw: 'A'.repeat(63000) },
    { id: 'preserve-raw-two', text: '', audio, raw: 'B'.repeat(63000) },
    { id: 'later-message', text: 'Manager no imprime' },
  ];
  const data = new Map([['account', { approved: true, token: 'fixture-device-token' }], ['outbox-index', records.map(row => row.id)]]);
  records.forEach(row => data.set('outbox:' + row.id, { ...stored, ...row }));
  const uploads = [];
  let heartbeats = 0;
  const previousExitCode = process.exitCode;
  const listeners = new Map(['SIGINT', 'SIGTERM'].map(signal => [signal, new Set(process.listeners(signal))]));
  try {
    await run({
      profile,
      store: { read: key => data.get(key), write: (key, value) => data.set(key, value) },
      sleep: async () => {},
      loadBaileys: async () => ({ initAuthCreds: () => ({}), BufferJSON: {}, default: () => ({ ev: new EventEmitter(), end() {} }) }),
      fetchImpl: async (url, options) => {
        const route = url.split('/').at(-1);
        if (route === 'messages') uploads.push(JSON.parse(options.body));
        const revoked = route === 'heartbeat' && (++heartbeats >= 12 || !data.get('outbox-index').length);
        return { ok: !revoked, status: revoked ? 401 : 200, json: async () => ({ desired: 'connected', validated: true }) };
      },
    });
    const sent = uploads.flatMap(upload => upload.messages);
    assert.deepEqual(sent.map(row => row.id), records.map(row => row.id));
    for (const row of sent.slice(0, 2)) {
      assert.deepEqual(row.audio, audio);
      assert.equal(row.raw, null);
    }
    assert.equal(sent[2].text, '');
    assert.equal(sent[2].contentTooLarge, true);
    assert.equal(sent[3].raw, records[3].raw);
    assert.equal(sent[4].raw, records[4].raw);
    assert.equal(sent[5].text, records[5].text);
    assert.ok(uploads.every(body => Buffer.byteLength(JSON.stringify(body)) <= 110000));
    assert.deepEqual(data.get('outbox-index'), []);
  } finally {
    process.exitCode = previousExitCode;
    for (const [signal, old] of listeners) for (const listener of process.listeners(signal)) if (!old.has(listener)) process.removeListener(signal, listener);
    assert.equal(path.dirname(path.resolve(profile)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(profile).startsWith('asisto-agent-test-'));
    fs.rmSync(profile, { recursive: true, force: true });
  }
});

test('the connected agent requests the exact group audio and uploads the ordinary replay', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'asisto-agent-test-'));
  const data = new Map([['account', { approved: true, token: 'fixture-device-token' }]]);
  const audioRecovery = {}, requests = [], uploads = [];
  const at = new Date().toISOString();
  const message = { jid: '120000000000@g.us', id: 'ABCD0123456789', fromMe: false, participant: '123@lid', at };
  const key = { remoteJid: message.jid, id: message.id, fromMe: false, participant: message.participant };
  const timestamp = Math.floor(Date.parse(at) / 1000);
  let heartbeats = 0, approvedConnection = false, requested = false;
  const previousExitCode = process.exitCode;
  const listeners = new Map(['SIGINT', 'SIGTERM'].map(signal => [signal, new Set(process.listeners(signal))]));
  try {
    await run({
      profile, audioRecovery,
      store: { read: name => data.get(name), write: (name, value) => data.set(name, value) },
      sleep: async () => {
        await new Promise(resolve => setImmediate(resolve));
        if (approvedConnection && !requested) {
          requested = true;
          audioRecovery.request([message]);
        }
      },
      loadBaileys: async () => ({
        initAuthCreds: () => ({}), BufferJSON: {}, normalizeMessageContent: value => value,
        default() {
          const ev = new EventEmitter();
          setImmediate(() => ev.emit('connection.update', { connection: 'open' }));
          return {
            ev, user: { id: '5491000000000@s.whatsapp.net' }, end() {},
            async requestPlaceholderResend(requestKey, fallback) {
              requests.push({ requestKey, fallback });
              ev.emit('messages.upsert', { type: 'notify', messages: [{
                key, messageTimestamp: timestamp + 1, message: { audioMessage: { seconds: 5, fileLength: 400 } },
              }] });
            },
          };
        },
      }),
      fetchImpl: async (url, options) => {
        const route = url.split('/').at(-1);
        if (route === 'session') approvedConnection = JSON.parse(options.body).state === 'connected';
        if (route === 'messages') uploads.push(...JSON.parse(options.body).messages);
        const heartbeat = route === 'heartbeat';
        if (heartbeat && ++heartbeats === 1) assert.throws(() => audioRecovery.request([message]), /whatsapp_not_connected/);
        const revoked = heartbeat && (uploads.length > 0 || heartbeats > 30);
        return { ok: !revoked, status: revoked ? 401 : 200, json: async () => ({ ok: true, desired: 'connected', validated: approvedConnection }) };
      },
    });
    assert.deepEqual(requests, [{ requestKey: key, fallback: { key, messageTimestamp: timestamp } }]);
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].id, message.id);
    assert.equal(uploads[0].jid, message.jid);
    assert.equal(uploads[0].audio.seconds, 5);
    assert.equal(uploads[0].at, new Date((timestamp + 1) * 1000).toISOString());
  } finally {
    process.exitCode = previousExitCode;
    for (const [signal, old] of listeners) for (const listener of process.listeners(signal)) if (!old.has(listener)) process.removeListener(signal, listener);
    assert.equal(path.dirname(path.resolve(profile)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(profile).startsWith('asisto-agent-test-'));
    fs.rmSync(profile, { recursive: true, force: true });
  }
});
