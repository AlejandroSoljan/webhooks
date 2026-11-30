// Asisto | Version: 5.00.360 | Fecha: 2026-11-30
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient } = require('mongodb');
const { createVault } = require('../src/support/crypto');
const { SupportService } = require('../src/support/service');
const local = require('../src/support/local_transcription');
let mongo, client, db, s, calls; const scope={tenantId:'a',userId:'one'}, other={tenantId:'a',userId:'two'};
before(async()=>{mongo=await MongoMemoryServer.create();client=await MongoClient.connect(mongo.getUri());db=client.db('local_test');});
after(async()=>{await client.close();await mongo.stop();});
beforeEach(async()=>{await db.dropDatabase();calls=0;s=new SupportService(db,createVault({test:Buffer.alloc(32,8).toString('base64')},'test'),{transcribe:{model:'paid',run:async()=>{calls++;return{text:'paid'}}}});});
async function audio(){const row={_id:'a'.repeat(64),...scope,jid:'123@lid',audio:{seconds:5},at:new Date()};row.payload=s.vault.seal({text:'',raw:'raw'},row._id);await s.col('messages').insertOne(row);return row;}
test('local mode queues evidence without touching paid provider even when missing or failing',async()=>{
 const row=await audio();await local.settings(s,scope,{mode:'local'});
 for(let i=0;i<2;i++)await assert.rejects(s.transcribeMessage(scope,row,s.vault.open(row.payload,row._id),{jid:row.jid}),{code:'local_transcription_pending'});
 assert.equal(calls,0);assert.equal(await s.col('local_transcriptions').countDocuments(scope),1);
 const {job}=await local.next(s,scope);assert.equal(job.raw,'raw');await local.complete(s,scope,{id:job.id,claim:job.claim,error:'local_transcription_failed'});
 assert.equal((await local.next(s,scope)).job,null);assert.equal((await local.settings(s,scope,{})).lastError,'local_transcription_failed');assert.equal(calls,0);
 await local.settings(s,scope,{retry:true});assert.ok((await local.next(s,scope)).job);
});
test('local result preserves raw audio, scopes ownership, records zero cost and resumes task',async()=>{
 const row=await audio();await local.settings(s,scope,{mode:'local'});await assert.rejects(s.transcribeMessage(scope,row,s.vault.open(row.payload,row._id),{jid:row.jid}));
 assert.equal((await local.next(s,other)).job,null);const {job}=await local.next(s,scope);
 await local.settings(s,other,{mode:'local'});await assert.rejects(local.complete(s,other,{id:job.id,claim:job.claim,text:'foreign'}));
 await local.complete(s,scope,{id:job.id,claim:job.claim,text:'Listo, ya está solucionado'});
 const saved=await s.col('messages').findOne({_id:row._id});const payload=s.vault.open(saved.payload,saved._id);assert.equal(payload.raw,'raw');assert.equal(payload.text,'Listo, ya está solucionado');assert.equal(payload.transcribed,true);assert.equal(calls,0);
 assert.equal((await s.col('usage').findOne(scope)).costUsd,0);assert.equal(await s.col('jobs').countDocuments(scope),1);
 await assert.rejects(local.complete(s,scope,{id:job.id,claim:job.claim,text:'duplicate'}));
});
test('API mode requires explicit choice and local choice is isolated per user',async()=>{
 await local.settings(s,scope,{mode:'local'});assert.equal(await local.mode(s,other),'api');
 await assert.rejects(local.settings(s,scope,{mode:'fallback'}));
 await local.settings(s,scope,{mode:'api'});const row=await audio();await s.transcribeMessage(scope,row,s.vault.open(row.payload,row._id),{jid:row.jid});assert.equal(calls,1);
});

test('local transcription controls require extension origin and matching account, never expose token',async()=>{
 const { startLocal }=require('../desktop/support/local.cjs');let calls=[];
 const account={approved:true,token:'a'.repeat(43),tenantId:'a',userId:'one'};
 const server=await startLocal({port:0,readAccount:()=>account,transcription:{handle:async body=>{calls.push(body);return{mode:'local',installed:false};}}});
 const url='http://127.0.0.1:'+server.address().port+'/transcription';
 const headers={'Content-Type':'application/json','X-Asisto-Local':'1','X-Asisto-Extension-Id':'mhdkipfdcoobcghfoklghmpfgkcbbaop',Origin:'chrome-extension://mhdkipfdcoobcghfoklghmpfgkcbbaop'};
 try {
  assert.equal((await fetch(url,{method:'POST',headers:{...headers,Origin:'https://evil.test'},body:JSON.stringify({action:'mode',mode:'local',owner:'a:one'})})).status,403);
  assert.equal((await fetch(url,{method:'POST',headers,body:JSON.stringify({action:'mode',mode:'local',owner:'a:two'})})).status,403);
  const response=await fetch(url,{method:'POST',headers,body:JSON.stringify({action:'mode',mode:'local',owner:'a:one'})});assert.equal(response.status,200);assert.deepEqual(await response.json(),{mode:'local',installed:false});assert.equal(calls.length,1);
 } finally {server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});

test('agent can select local before download and fails checksum without becoming ready or falling back',async t=>{
 if(process.platform!=='win32')return t.skip('Windows portable runtime');
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const profile=fs.mkdtempSync(path.join(os.tmpdir(),'asisto-local-test-'));let provider='api';const calls=[];
 const agent=require('../desktop/support/transcription.cjs').createLocalTranscriber(profile,{manifest:{files:[],runtime:{url:'https://example.test/runtime.zip',bytes:3,sha256:'0'.repeat(64)}},fetchImpl:async()=>new Response(Buffer.from('bad'))});
 agent.setRemote(async(route,body={})=>{calls.push(route);if(body.mode)provider=body.mode;return{mode:provider,counts:[]};});
 const selected=await agent.handle({action:'mode',mode:'local'});assert.equal(selected.mode,'local');assert.equal(selected.installed,false);
 await agent.handle({action:'download'});await new Promise(resolve=>setTimeout(resolve,100));const status=await agent.handle({action:'status'});
 assert.equal(status.phase,'error');assert.equal(status.error,'model_checksum_failed');assert.equal(status.mode,'local');assert.equal(status.installed,false);
 await agent.tick({},null);assert.ok(calls.every(route=>route==='transcription/settings'));
});
