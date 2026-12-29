'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient } = require('mongodb');
const { mountMecanAccounts } = require('../mecan_accounts');
const { createMecanWhatsAppSender } = require('../mecan_whatsapp_verification');
const { claimAction } = require('../msm_wweb');

test('una cuenta previa se verifica sin sustituir sus datos ni conceder acceso solo con un código',async t=>{
  const mongo=await MongoMemoryServer.create();
  let client,server;
  t.after(async()=>{
    if(server)await new Promise(resolve=>server.close(resolve));
    if(client)await client.close();
    await mongo.stop();
  });
  client=await MongoClient.connect(mongo.getUri(),{serverApi:{version:'1',strict:true}});
  const db=client.db('Cluster0'),app=express(),out=[];
  let whatsapp=false;
  mountMecanAccounts(app,{getDb:async()=>db,enabled:()=>true,verificationEnabled:()=>false,
    whatsappVerificationEnabled:()=>whatsapp,sendWhatsApp:async(phone,code)=>out.push({phone,code})});
  server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const post=(path,data,cookie='')=>fetch('http://127.0.0.1:'+server.address().port+'/api/mecan-account/'+path,{
    method:'POST',headers:{origin:'https://asistobot.com.ar','content-type':'application/json',cookie},
    body:JSON.stringify(data),
  });
  const register=async i=>{
    const data={email:'previous'+i+'@example.test',name:'Original',phone:'110000000'+i,password:'test-only-password',privacyAccepted:true};
    const res=await post('register',data);
    assert.equal(res.status,200);
    return {data,cookie:res.headers.get('set-cookie').split(';')[0]};
  };
  const a=await register(1),b=await register(2),c=await register(3);
  const accounts=db.collection('mecan_accounts');
  const original=await accounts.findOne({email:a.data.email});
  await accounts.updateOne({_id:original._id},{$set:{features:['demo']}});
  whatsapp=true;
  assert.equal((await post('phone-request',{})).status,401);
  assert.equal(out.length,0);
  const request=async (path,body,cookie)=>{
    const before=out.length;
    const res=await post(path,body,cookie);
    assert.equal(res.status,200);
    const {challenge,channel}=await res.json();
    assert.equal(channel,'whatsapp');
    assert.equal(out.length,before+1);
    return {challenge,code:out.at(-1).code,fromProfile:path==='phone-request'};
  };
  const proof=await request('phone-request',{phone:c.data.phone},b.cookie);
  assert.equal(out.at(-1).phone,'+549'+b.data.phone);
  assert.equal((await post('verify',proof)).status,401);
  assert.equal((await post('verify',proof,a.cookie)).status,400);
  assert.equal((await post('verify',{...proof,fromProfile:false})).status,400);
  const ok=await post('verify',proof,b.cookie);
  assert.equal((await ok.json()).account.phoneVerified,true);
  assert.equal(ok.headers.get('set-cookie'),null);
  assert.equal((await post('verify',proof,b.cookie)).status,400);
  assert.equal((await post('phone-request',{},b.cookie)).status,409);
  const wrongPhone=await request('register',{...a.data,phone:'1100000009'});
  assert.equal(out.at(-1).phone,'+5491100000009');
  const wrongPassword=await request('register',{...c.data,password:'new-fake-password'});
  for(const x of [wrongPhone,wrongPassword]){
    const res=await post('verify',x);
    assert.equal(res.status,409);
    assert.equal((await res.json()).loginRequired,true);
    assert.equal(res.headers.get('set-cookie'),null);
  }
  assert.equal(await accounts.countDocuments({phoneVerifiedAt:{$type:'date'}}),1);
  const resume=await request('register',{...a.data,phone:'+549'+a.data.phone,name:'Other'});
  assert.equal(out.at(-1).phone,'+549'+a.data.phone);
  const result=await post('verify',resume);
  assert.equal(result.status,200);
  assert.ok(result.headers.get('set-cookie'));
  assert.equal((await result.json()).account.phoneVerified,true);
  assert.equal((await post('verify',resume)).status,400);
  const verified=await accounts.findOne({_id:original._id});
  for(const field of ['name','phone','email','passwordHash','createdAt'])assert.deepEqual(verified[field],original[field]);
  assert.deepEqual(verified.features,['demo']);
  assert.equal(await accounts.countDocuments(),3);
});

test('Mi cuenta declares the WhatsApp verification step and its inline script is valid JavaScript', () => {
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '../mecan_account.html'), 'utf8');
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
  assert.ok(script);
  new (require('node:vm').Script)(script);
  assert.match(html, /id="verify-title"/);
  assert.match(html, /Verificá tu WhatsApp/);
  assert.match(html, /id="phone-status"/);
});

test('Mecan registration verifies the phone through the mocked MSM sender before creating an account', async t => {
  const old = Object.fromEntries(['MECAN_ACCOUNTS_ENABLED', 'MECAN_EMAIL_VERIFY_ENABLED', 'MECAN_WHATSAPP_VERIFY_ENABLED'].map(key => [key, process.env[key]]));
  process.env.MECAN_ACCOUNTS_ENABLED = 'true';
  process.env.MECAN_EMAIL_VERIFY_ENABLED = 'false';
  process.env.MECAN_WHATSAPP_VERIFY_ENABLED = 'true';
  let mongod, client, server;
  t.after(async () => {
    for (const [key, value] of Object.entries(old)) value === undefined ? delete process.env[key] : process.env[key] = value;
    if (server) await new Promise(resolve => server.close(resolve));
    if (client) await client.close();
    if (mongod) await mongod.stop();
  });
  mongod = await MongoMemoryServer.create();
  client = new MongoClient(mongod.getUri());
  await client.connect();
  const db = client.db('Cluster0');
  let delivered = null;
  const app = express();
  mountMecanAccounts(app, { getDb: async () => db, sendWhatsApp: async (...args) => {
    if (args[0] === '+5491100000000') throw Error('offline');
    delivered = args;
  } });
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/mecan-account`;
  const headers = { origin: 'https://asistobot.com.ar', 'content-type': 'application/json' };
  const registration = await fetch(`${base}/register`, { method: 'POST', headers, body: JSON.stringify({ name: 'Cliente Sintético', email: 'cliente@example.test', phone: '+54 9 3462 123456', password: 'synthetic-password-123', privacyAccepted: true, promotions: true, tenantId: 'OTHER' }) });
  assert.equal(registration.status, 200);
  const challenge = await registration.json();
  assert.equal(challenge.channel, 'whatsapp');
  assert.deepEqual(delivered, ['+5493462123456', delivered[1], 'register']);
  assert.match(delivered[1], /^\d{6}$/);
  assert.equal(await db.collection('mecan_accounts').countDocuments(), 0);
  const invalid = await fetch(`${base}/verify`, { method: 'POST', headers, body: JSON.stringify({ challenge: challenge.challenge, code: '000000' }) });
  assert.equal(invalid.status, 400);
  const verified = await fetch(`${base}/verify`, { method: 'POST', headers, body: JSON.stringify({ challenge: challenge.challenge, code: delivered[1] }) });
  assert.equal(verified.status, 200);
  const result = await verified.json();
  assert.equal(result.account.phoneVerified, true);
  assert.equal(result.account.emailVerified, false);
  assert.equal(result.account.promotions, false);
  assert.equal(await db.collection('mecan_accounts').countDocuments(), 1);
  const replay = await fetch(`${base}/verify`, { method: 'POST', headers, body: JSON.stringify({ challenge: challenge.challenge, code: delivered[1] }) });
  assert.equal(replay.status, 400);
  const post = (path,body) => fetch(base + '/' + path, { method:'POST', headers, body:JSON.stringify(body) });
  const register = (phone) => post('register', {
    name:'Test', phone, email:phone+'@example.test', password:'synthetic-pass', privacyAccepted:true,
  });
  const offline = await register('1100000000');
  assert.equal(offline.status,503);
  assert.equal(await db.collection('mecan_account_challenges').countDocuments({ phone:'+5491100000000' }),0);
  const limited = await (await register('1100000001')).json();
  const code = delivered[1];
  for (let i=0;i<5;i++) {
    assert.equal((await post('verify',{challenge:limited.challenge,code:'000000'})).status,400);
  }
  assert.equal((await post('verify',{challenge:limited.challenge,code})).status,400);
  const expired = await (await register('1100000002')).json();
  await db.collection('mecan_account_challenges').updateOne({ phone:'+5491100000002' },{ $set:{ expiresAt:new Date(0) } });
  assert.equal((await post('verify',{challenge:expired.challenge,code:delivered[1]})).status,400);
  assert.equal(await db.collection('mecan_accounts').countDocuments(),1);
});

test('only the selected channel can complete registration, including a change to MSM during signup', async t => {
  const mongo = await MongoMemoryServer.create();
  let client, server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    if (client) await client.close();
    await mongo.stop();
  });
  client = await MongoClient.connect(mongo.getUri(), { serverApi: { version:'1', strict:true } });
  const db = client.db('Cluster0');
  const getDb = async () => db;
  const numero = '5491100000000';
  const getRuntimeByTenantId = async tenantId => ({
    tenantId, channelType:'whatsapp', whatsappTransport:'wweb', displayPhoneNumber:numero,
  });
  const app = express();
  let useWhatsApp = false, mailCode;
  mountMecanAccounts(app, {
    getDb, enabled:() => true, verificationEnabled:() => true, whatsappVerificationEnabled:() => useWhatsApp,
    sendMail:async (_, code) => { mailCode = code; },
    sendWhatsApp:createMecanWhatsAppSender({ getDb, getRuntimeByTenantId }),
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const post = (path, body) => fetch('http://127.0.0.1:' + server.address().port + '/api/mecan-account/' + path, {
    method:'POST', headers:{ origin:'https://asistobot.com.ar', 'content-type':'application/json' }, body:JSON.stringify(body),
  });
  const signup = { name:'Test', phone:'1111111111', email:'test@example.test', password:'synthetic-password', privacyAccepted:true };
  const mail = await (await post('register', signup)).json();
  assert.match(mailCode, /^\d{6}$/);
  useWhatsApp = true;
  assert.equal((await post('verify', { challenge:mail.challenge, code:mailCode })).status, 400);
  const lockId = 'MSM:' + numero;
  await db.collection('wa_locks').insertOne({ _id:lockId, lastSeenAt:new Date(), state:'online' });
  const { challenge, channel } = await (await post('register', signup)).json();
  assert.equal(channel, 'whatsapp');
  const queue = db.collection('wa_wweb_actions');
  const message = await claimAction(queue, numero, { lockId, doneAt:{ $exists:false } },
    { $set:{ doneAt:new Date() } }, { returnDocument:'after' });
  assert.equal(message.to, '+5491111111111');
  const code = message.text.match(/\b\d{6}\b/)[0];
  assert.equal((await queue.findOne({ _id:message._id })).text, undefined);
  useWhatsApp = false;
  assert.equal((await post('verify', { challenge, code })).status, 400);
  assert.equal(await db.collection('mecan_accounts').countDocuments(), 0);
  useWhatsApp = true;
  const verified = await post('verify', { challenge, code });
  assert.equal(verified.status, 200);
  const { account } = await verified.json();
  assert.equal(account.phoneVerified, true);
  assert.equal(account.emailVerified, false);
  assert.equal(await db.collection('mecan_accounts').countDocuments(), 1);
});
