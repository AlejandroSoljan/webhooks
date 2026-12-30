'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const express=require('express');
const {MongoMemoryServer}=require('mongodb-memory-server');
const {MongoClient}=require('mongodb');
const {JSDOM}=require('jsdom');
const {mountMecanAccounts}=require('../mecan_accounts');
const {createMecanWhatsAppSender}=require('../mecan_whatsapp_verification');
const {RESET_URL,isPrivateNotice,protectAgentLog,claimAction}=require('../msm_wweb');

const origin='https://asistobot.com.ar';
async function waitFor(fn){
 for(let i=0;i<100;i++){
  const result=await fn();
  if(result)return result;
  await new Promise(resolve=>setTimeout(resolve,25));
 }
 assert.fail('Tiempo agotado');
}
test('recuperación MCN desde el correo registrado y entrega por MSM o correo',async t=>{
 const mongo=await MongoMemoryServer.create();
 let client,server;
 t.after(async()=>{if(server)await new Promise(r=>server.close(r));await client?.close();await mongo.stop();});
 client=await MongoClient.connect(mongo.getUri(),{serverApi:{version:'1',strict:true}});
 const db=client.db('Cluster0'),app=express(),mail=[];
 const accounts=db.collection('mecan_accounts'),pending=db.collection('mecan_account_challenges');
 const queue=db.collection('wa_wweb_actions'),numero='5491100000099';
 await db.collection('wa_locks').insertOne({_id:'MSM:'+numero,state:'ready',lastSeenAt:new Date()});
 let wa=false,em=false;
 const sendWhatsApp=createMecanWhatsAppSender({getDb:async()=>db,getRuntimeByTenantId:async id=>({
  tenantId:id,channelType:'whatsapp',whatsappTransport:'wweb',displayPhoneNumber:numero,
 })});
 mountMecanAccounts(app,{getDb:async()=>db,enabled:()=>true,verificationEnabled:()=>em,whatsappVerificationEnabled:()=>wa,
  sendWhatsApp,sendMail:async(...args)=>mail.push(args)});
 server=app.listen(0,'127.0.0.1');
 await new Promise(r=>server.once('listening',r));
 const root='http://127.0.0.1:'+server.address().port+'/api/mecan-account/';
 const post=(path,data,source=origin)=>fetch(root+path,{method:'POST',headers:{origin:source,'content-type':'application/json'},body:JSON.stringify(data)});
 const me=cookie=>fetch(root+'me',{headers:{cookie}}).then(r=>r.json());
 const email='cliente@example.test',password='palabras',phone='1100000001';
 const data={email,password,phone,name:'Cliente',privacyAccepted:true};
 assert.equal((await post('register',{...data,password:'breve'})).status,400);
 const old=await post('register',data);
 assert.equal(old.status,200);
 const cookie=old.headers.get('set-cookie').split(';')[0];
 const oldSession=await db.collection('mecan_account_sessions').findOne({});
 assert.equal((await me(cookie)).account.email,email);
 wa=true;
 assert.deepEqual((await me('')).recovery,{whatsapp:true,email:false});
 assert.equal((await post('reset-request',{email,channel:'email'})).status,503);
 assert.equal((await post('reset-request',{email},'https://otro.example.test')).status,403);
 const unknown=await post('reset-request',{email:'ausente@example.test'});
 assert.equal(unknown.status,202);
 const req=await post('reset-request',{email:email.toUpperCase(),channel:'whatsapp',phone:'1100000002',tenantId:'OTHER',url:'https://otro.example.test'});
 assert.equal(req.status,202);
 assert.deepEqual(await req.json(),await unknown.json());
 const action=await waitFor(()=>queue.findOne({requestedBy:'mecan_account_password_reset'}));
 assert.equal(action.tenantId,'MSM');
 assert.equal(action.to,'+549'+phone);
 assert.equal(action.text.includes(email),false);
 const link=action.text.split('\n').pop(),token=new URL(link).hash.slice(1);
 assert.equal(link,RESET_URL+token);
 assert.match(token,/^[\w-]{43}$/);
 assert.ok(isPrivateNotice('Reenviado '+link));
 const log={document:{body:action.text}};
 protectAgentLog('MSM',log);
 assert.ok(!log.document.body.includes(token));
 await claimAction(queue,numero,{_id:action._id},{$set:{claimed:true}},{returnDocument:'after'});
 assert.equal((await queue.findOne({_id:action._id})).text,undefined);
 assert.ok(!JSON.stringify(await pending.find().toArray()).includes(token));
 await assert.rejects(sendWhatsApp(phone,'https://otro.example.test/#'+token,'reset'));
 const reset={token,email,password:'renovada'};
 assert.equal((await post('reset',{...reset,email:'otro@example.test'})).status,400);
 assert.equal((await post('reset',{...reset,password:'       '})).status,400);
 const responses=await Promise.all([post('reset',reset),post('reset',reset)]);
 assert.deepEqual(responses.map(r=>r.status).sort(),[200,400]);
 assert.equal((await post('reset',reset)).status,400);
 assert.equal(await db.collection('mecan_account_sessions').countDocuments(),0);
 await db.collection('mecan_account_sessions').insertOne(oldSession);
 assert.equal((await me(cookie)).account,null);
 assert.equal((await post('login',{email,password})).status,401);
 const login=await post('login',reset);
 assert.equal(login.status,200);
 assert.equal((await me(login.headers.get('set-cookie').split(';')[0])).account.email,email);
 assert.equal(await queue.countDocuments(),1);
 em=true;
 await accounts.updateOne({email},{$set:{emailVerifiedAt:new Date()}});
 const request=await post('reset-request',{email,channel:'email',to:'otro@example.test'});
 assert.equal(request.status,202);
 const [to,url,type]=await waitFor(()=>mail[0]);
 assert.equal(to,email);
 assert.equal(type,'reset');
 assert.ok(url.startsWith(RESET_URL));
 const emailReset={...reset,password:'otranueva',token:url.slice(RESET_URL.length)};
 await pending.updateOne({channel:'email'},{$set:{expiresAt:new Date(0)}});
 assert.equal((await post('reset',emailReset)).status,400);
 assert.equal((await post('login',reset)).status,200);
 assert.equal(mail.length,1);
});

test('Mi cuenta ofrece solo los canales disponibles y limpia el enlace sin autenticar al abrir',async t=>{
 const html=readFileSync(require.resolve('../mecan_account.html'),'utf8');
 assert.doesNotMatch(html,/info@managersistemas|mailto:|minlength="10"/);
 const token='a'.repeat(43),email='ejemplo@example.test',calls=[];
 const page=async url=>{
  const dom=new JSDOM(html,{url,runScripts:'dangerously',beforeParse(w){
   w.fetch=async(path,opts)=>{
    if(path.endsWith('/me'))return Response.json({recovery:{whatsapp:true,email:false},account:url.includes('#')?{name:'Cliente'}:null});
    calls.push([path,JSON.parse(opts.body)]);
    return Response.json({ok:true});
   };
  }});
  t.after(()=>dom.window.close());
  await new Promise(r=>setImmediate(r));
  return id=>dom.window.document.getElementById(id);
 };
 const el=await page(origin+'/customer-app/MCN/account');
 el('welcome').querySelector('[data-view=login]').click();
 el('login-form').elements.email.value=email;
 el('recover-link').click();
 assert.equal(el('recover').hidden,false);
 assert.equal(el('recover-mail').hidden,true);
 el('recover-wa').click();
 await new Promise(r=>setImmediate(r));
 assert.equal(el('requested').hidden,false);
 assert.deepEqual(calls,[['/api/mecan-account/reset-request',{email,channel:'whatsapp'}]]);
 const link=await page(RESET_URL+token);
 assert.equal(link('reset').hidden,false);
 assert.equal(link('reset').ownerDocument.location.hash,'');
 assert.equal(calls.length,1);
 const f=link('reset-form');
 f.elements.email.value=email;
 f.elements.password.value='sencilla';
 f.elements.confirmation.value='distinta';
 f.requestSubmit();
 assert.equal(calls.length,1);
 f.elements.confirmation.value='sencilla';
 f.requestSubmit();
 await new Promise(r=>setImmediate(r));
 assert.equal(link('login').hidden,false);
 assert.deepEqual(calls.at(-1),['/api/mecan-account/reset',{email,password:'sencilla',token}]);
});
