'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createMecanWhatsAppSender, normalizeRecipient, senderNumber } = require('../mecan_whatsapp_verification');

test('only accepts international WhatsApp numbers and removes formatting', () => {
  assert.equal(normalizeRecipient('+54 9 (3462) 123-456'), '5493462123456');
  assert.equal(normalizeRecipient('5493462123456'), '');
  assert.equal(normalizeRecipient('+1 202 555 0142'), '12025550142');
});

test('sender number understands the WWeb channel representation', () => {
  assert.equal(senderNumber({ displayPhoneNumber: 'wweb:MSM:+54 9 11 1234-5678' }), '5491112345678');
  assert.equal(senderNumber({ phoneNumberId: 'wweb:MSM:5491112345678' }), '5491112345678');
  assert.equal(senderNumber({}), '');
});

test('queues only to the MSM WhatsApp Web channel with an expiry for the code-bearing action', async () => {
  const actions = [];
  let collectionName = '';
  const db = { databaseName: 'Cluster0', collection(name) { collectionName = name; return {
    createIndex: async (keys, options) => { assert.deepEqual(keys, { expiresAt: 1 }); assert.equal(options.expireAfterSeconds, 0); },
    insertOne: async doc => actions.push(doc),
  }; } };
  const now = new Date('2026-12-06T12:00:00.000Z');
  const send = createMecanWhatsAppSender({
    getDb: async () => db,
    getRuntimeByTenantId: async tenant => { assert.equal(tenant, 'MSM'); return { channelType: 'whatsapp', whatsappTransport: 'wweb', displayPhoneNumber: 'wweb:MSM:5491112345678' }; },
    now: () => now,
  });
  assert.deepEqual(await send('+54 9 3462 123456', '123456', 'register'), { queued: true });
  assert.equal(collectionName, 'wa_wweb_actions');
  assert.equal(actions.length, 1);
  assert.equal(actions[0].tenantId, 'MSM');
  assert.equal(actions[0].lockId, 'MSM:5491112345678');
  assert.equal(actions[0].to, '+5493462123456');
  assert.equal(actions[0].action, 'send_message');
  assert.match(actions[0].text, /123456/);
  assert.equal(actions[0].expiresAt.getTime() - now.getTime(), 10 * 60 * 1000);
});

test('does not queue when the MSM runtime is not WhatsApp Web or a recipient is invalid', async () => {
  let dbReads = 0;
  const base = { getDb: async () => { dbReads++; return { databaseName: 'Cluster0', collection: () => ({ createIndex: async () => {}, insertOne: async () => {} }) }; } };
  const wrongChannel = createMecanWhatsAppSender({ ...base, getRuntimeByTenantId: async tenant => { assert.equal(tenant, 'MSM'); return { channelType: 'whatsapp', whatsappTransport: 'api' }; } });
  await assert.rejects(wrongChannel('+5493462123456', '123456'), /mecan_msm_wweb_unavailable/);
  const missingRuntime = createMecanWhatsAppSender({ ...base, getRuntimeByTenantId: async () => null });
  await assert.rejects(missingRuntime('+5493462123456', '123456'), /mecan_msm_wweb_unavailable/);
  const noRecipient = createMecanWhatsAppSender({ ...base, getRuntimeByTenantId: async () => { throw Error('should not be called'); } });
  await assert.rejects(noRecipient('3462 123456', '123456'), /mecan_whatsapp_input_invalid/);
  assert.equal(dbReads, 0);
});

test('refuses non-central database writes', async () => {
  const send = createMecanWhatsAppSender({ getDb: async () => ({ databaseName: 'not-production' }), getRuntimeByTenantId: async () => ({ channelType: 'whatsapp', whatsappTransport: 'wweb', displayPhoneNumber: '5491112345678' }) });
  await assert.rejects(send('+5493462123456', '123456'), /central_database_required/);
});
