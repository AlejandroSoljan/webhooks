'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const { randomUUID } = require('node:crypto');
const express = require('express');
const auth = require('../auth_ui');
const { createInbox } = require('../msm_conversations');
const { PAGE, protectAgentLog, claimAction } = require('../msm_wweb');

test('three MSM admins receive the same private link, then collaborate on one thread', async t => {
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri(), { serverApi: { version:'1', strict:true } });
  const db = client.db('inbox_synthetic');
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    await client.close();
    await mongo.stop();
  });
  const numero = '5491100000000', contact = '5491111111111';
  const ids = ['admin1','admin2','admin3'];
  let enabled = true;
  let at = new Date('2026-12-01T14:00:00Z');
  const inbox = createInbox({
    getDb: async () => db, now: () => at, isEnabled: () => enabled,
    getRuntimeByTenantId: async tenantId => ({ tenantId, displayPhoneNumber: numero, channelType:'whatsapp', whatsappTransport:'wweb' }),
    isClientPhoneAllowed: async (tenant, value) => ({ allowed: tenant === 'MSM' && value === contact }),
    getRecipients: () => '1122222222,1133333333,1144444444,+54 9 11 2222 2222',
  });
  const app = express();
  app.use(express.json(), (req, res, next) => {
    const id = req.get('operator');
    if (id) req.user = { uid: id, username: id, tenantId: id === 'outside' ? 'OTHER' : 'MSM',
      role: id === 'user' ? 'user' : 'admin', allowedPages: id === 'denied' ? [] : ['inbox'] };
    next();
  });
  auth.protectRoutes(app);
  inbox.mount(app, auth);
  server = app.listen(0,'127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const api = '/api/admin/asisto-inbox';
  const request = (operator, path, body) => fetch(base + path, { redirect:'manual',
    method:body ? 'POST' : 'GET', body:body && JSON.stringify(body),
    headers: { operator, 'Content-Type':'application/json', 'X-Asisto-Inbox':'1' } });
  const actions = db.collection('wa_wweb_actions');
  const logs = db.collection('wa_wweb_message_log');
  await db.collection('wa_locks').insertOne({ _id: 'MSM:' + numero, lastSeenAt:at, state:'online' });
  async function receive(overrides={}) {
    const row = { tenantId:'MSM', numero, direction:'in', eventSource:'message', asistoOrigin:'customer',
      messageId:randomUUID(), at, contact, body:'Consulta sintética', ...overrides };
    const { insertedId } = await logs.insertOne(row);
    await inbox.onLogInsert(db, row.tenantId, row.numero, insertedId);
  }
  enabled = false;
  await receive();
  assert.equal((await request(ids[0], PAGE)).status,404);
  enabled = true;
  for (const skip of [{ direction:'out' }, { tenantId:'OTHER' }, { numero:'5491155555555' },
    { contact: '5491166666666' }, { eventSource:'baileys_primary_history' }, { asistoOrigin:'script' }]) await receive(skip);
  assert.equal(await actions.countDocuments(),0);
  await Promise.all([receive(), receive({eventSource:'message_create_fallback'})]);
  const alerts = await actions.find().toArray();
  assert.deepEqual(alerts.map(row => row.to).sort(), ['5491122222222','5491133333333','5491144444444']);
  assert.equal(new Set(alerts.map(row => row.text)).size,1);
  const notice = alerts[0].text;
  assert.ok(!notice.includes(contact) && !notice.includes('sintética'));
  const row = { body:notice };
  protectAgentLog('MSM', { document: row });
  assert.ok(!row.body.includes('https'));
  const url = new URL(notice.split('\n').at(-1));
  const chat = url.searchParams.get('chat');
  assert.equal(url.pathname, PAGE);
  assert.equal(url.origin, 'https://asistobot.com.ar');
  assert.ok(ObjectId.isValid(chat));
  const path = api + '/' + chat;
  const anonymous = await request('', PAGE + url.search);
  assert.equal(anonymous.status,302);
  assert.equal(new URL(anonymous.headers.get('location'),base).searchParams.get('to'), PAGE + url.search);
  const answer = { requestId:randomUUID(), text:'Respuesta' };
  for (const who of ['outside','user','denied']) {
    for (const route of [PAGE, api, path]) assert.equal((await request(who, route)).status,403);
    assert.equal((await request(who, path + '/reply', answer)).status,403);
  }
  assert.equal((await request(ids[0], path + '?tenant=OTHER')).status,403);
  assert.equal((await request(ids[0], api + '/' + new ObjectId())).status,404);
  for (const who of ids) {
    assert.equal((await request(who, PAGE + url.search)).status,200);
    assert.equal((await (await request(who, api)).json()).items.length,1);
    const submit = { ...answer, text:who, to:'5491155555555' };
    for (let retry=0;retry<2;retry++) assert.equal((await request(who, path + '/reply', submit)).status,202);
  }
  const replies = await actions.find({ msmKind:'reply' }).toArray();
  assert.equal(replies.length,3);
  assert.ok(replies.every(r => r.to === contact && r.lockId === 'MSM:' + numero));
  await actions.updateOne({ _id:replies[0]._id },{ $set:{ result:'message_sent' } });
  await actions.updateOne({ _id:replies[1]._id },{ $set:{ result:'error' } });
  for (const who of ids) {
    const data = await (await request(who, path)).json();
    assert.equal(data.messages.length,5);
    const outbound = data.messages.filter(m => m.operator);
    assert.deepEqual(outbound.map(m => m.operator).sort(), ids);
    assert.deepEqual(outbound.map(m => m.status).sort(), ['En cola','Enviado','Falló el envío']);
  }
  at = new Date(+at + 61000);
  await db.collection('wa_locks').updateOne({ _id:'MSM:' + numero },{ $set:{ lastSeenAt:at } });
  await receive();
  assert.equal(await actions.countDocuments({ text:notice }),6);
  await db.collection('wa_wweb_policies').insertOne({ _id:'MSM:' + numero, paused:true });
  assert.equal((await request(ids[0], path + '/reply', { ...answer, requestId:randomUUID() })).status,409);
  const otp = { tenantId:'MSM', numero, lockId:'MSM:' + numero, requestedBy:'mecan_account_phone_verification', text:'synthetic-code' };
  await actions.insertMany([{ ...otp, msmExpiresAt:new Date(0) }, { ...otp, msmExpiresAt:new Date(Date.now()+600000) }]);
  const claim = () => claimAction(actions, numero, { requestedBy:otp.requestedBy, doneAt:{ $exists:false } },
    { $set:{ doneAt:new Date() } }, { returnDocument:'after' });
  const sent = await claim();
  assert.equal(sent.text,otp.text);
  assert.equal((await actions.findOne({ _id:sent._id })).text,undefined);
  assert.equal(await claim(),null);
});
