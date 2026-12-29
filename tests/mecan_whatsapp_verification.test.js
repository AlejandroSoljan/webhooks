'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMecanWhatsAppSender, normalizeRecipient, senderNumber } = require('../mecan_whatsapp_verification');
const { isPrivateNotice, protectAgentLog } = require('../msm_wweb');

test('normalizes Argentine mobile numbers and rejects ambiguous recipients', () => {
  for (const phone of ['+54 9 (3462) 123-456', '3462 123456', '5493462123456', '+54 3462 123456']) {
    assert.equal(normalizeRecipient(phone), '5493462123456');
  }
  for (const phone of ['+54', '123abc4567890', '0123456789', '+54 9 11 123', '']) assert.equal(normalizeRecipient(phone), '');
  assert.equal(normalizeRecipient('+1 202 555 0142'), '12025550142');
  assert.equal(senderNumber({ displayPhoneNumber: 'wweb:MSM:+54 9 11 1234-5678' }), '5491112345678');
  assert.equal(senderNumber({ phoneNumberId: 'wweb:OTHER:5491112345678' }), '');
});

function fixture({ databaseName='Cluster0', state='ready', paused=false, override={} } = {}) {
  const now = new Date('2026-12-06T12:00:00Z');
  const actions = [];
  const db = { databaseName, collection(name) {
    if (name === 'wa_locks') return { findOne: async query => {
      assert.equal(query._id, 'MSM:5491112345678');
      return { state, lastSeenAt: now };
    } };
    if (name === 'wa_wweb_policies') return { findOne: async () => ({ paused }) };
    assert.equal(name, 'wa_wweb_actions');
    return { createIndex: async () => {}, insertOne: async doc => actions.push(doc) };
  } };
  const send = createMecanWhatsAppSender({
    getDb: async () => db, now: () => now, getRuntimeByTenantId: async tenant => {
      assert.equal(tenant, 'MSM');
      return { tenantId: tenant, channelType: 'whatsapp', whatsappTransport: 'wweb', displayPhoneNumber: '5491112345678', ...override };
    },
  });
  return { actions, send, now };
}

test('MSM enqueues one private code with 10 minute TTL and omits it from agent history', async () => {
  const { actions, send, now } = fixture();
  await send('+5493462123456', '123456');
  assert.equal(actions.length, 1);
  const [record] = actions;
  assert.equal(record.to, '+5493462123456');
  assert.equal(record.lockId, 'MSM:5491112345678');
  assert.equal(record.action, 'send_message');
  assert.equal(record.msmExpiresAt - now, 600000);
  assert.match(record.text, /123456/);
  assert.ok(isPrivateNotice(record.text));
  const row = { direction: 'out', body: record.text };
  protectAgentLog('MSM', { update: { $setOnInsert: row } });
  assert.doesNotMatch(row.body, /123456/);
});

test('no code is queued outside the central database, active MSM line and policy', async () => {
  for (const config of [{ databaseName:'other' }, { state:'offline' }, { paused:true },
    { override:{ tenantId:'OTHER' } }, { override:{ whatsappTransport:'api' } }, { override:{ displayPhoneNumber:'' } }]) {
    const { actions, send } = fixture(config);
    await assert.rejects(send('+5493462123456', '123456'));
    assert.equal(actions.length, 0);
  }
});

test('dedicated MSM requires the exact configured Baileys session and never replaces another channel', async () => {
  const { msmChannel } = require('../msm_wweb');
  const now = new Date(), numero = '5491100000000';
  const configured = { tenantId:'MSM', numero, activeWwebEngine:'baileys', state:'online', lastSeenAt:now };
  let lock = configured, paused = false;
  const db = { collection:name => ({ findOne:async filter => {
    if (name === 'tenant_config') {
      assert.deepEqual(filter, { _id:'MSM' });
      return { numero };
    }
    assert.deepEqual(filter, { _id:'MSM:' + numero });
    if (name === 'wa_locks') return lock;
    assert.equal(name, 'wa_wweb_policies');
    return { paused };
  } }) };
  const resolve = () => msmChannel(db, async () => null, now);
  assert.deepEqual(await resolve(), { tenantId:'MSM', numero, lockId:'MSM:' + numero, online:true });
  paused = true;
  assert.equal((await resolve()).online, false);
  paused = false;
  await assert.rejects(msmChannel(db, async () => ({ tenantId:'MSM', whatsappTransport:'api' }), now));
  for (lock of [null, { ...configured, tenantId:'OTHER' }, { ...configured, numero:'5491100000001' },
    { ...configured, activeWwebEngine:'other' }]) await assert.rejects(resolve());
});
