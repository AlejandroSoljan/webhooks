'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {webcrypto}=require('node:crypto');
const {MongoMemoryServer}=require('mongodb-memory-server');
const {MongoClient}=require('mongodb');
const {mountMecanAccounts}=require('../mecan_accounts');

const origin='https://asistobot.com.ar';
async function device(){
 const keys=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
 return {
  deviceKey:Buffer.from(await webcrypto.subtle.exportKey('spki',keys.publicKey)).toString('base64url'),
  async proof(ref,challenge){
   const message=new TextEncoder().encode('mecan-session-v1\n'+origin+'\n'+ref+'\n'+challenge);
   const signature=await webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},keys.privateKey,message);
   return {ref,challenge,signature:Buffer.from(signature).toString('base64url')};
  }
 };
}
test('Android recupera solo la sesión vinculada, sin extenderla ni reabrir accesos revocados',async t=>{
 const mongo=await MongoMemoryServer.create();
 let client,server;
 t.after(async()=>{if(server)await new Promise(r=>server.close(r));await client?.close();await mongo.stop();});
 client=await MongoClient.connect(mongo.getUri(),{serverApi:{version:'1',strict:true}});
 const db=client.db('Cluster0'),app=require('express')(),out=[],sessions=db.collection('mecan_account_sessions');
 mountMecanAccounts(app,{getDb:async()=>db,enabled:()=>true,verificationEnabled:()=>false,
  whatsappVerificationEnabled:()=>true,sendWhatsApp:async(to,value,purpose)=>out.push({purpose,value})});
 server=app.listen(0,'127.0.0.1');
 await new Promise(r=>server.once('listening',r));
 const api='http://127.0.0.1:'+server.address().port+'/api/mecan-account/';
 const post=(path,data,cookie='',source=origin)=>fetch(api+path,{method:'POST',headers:{origin:source,'content-type':'application/json',cookie},body:JSON.stringify(data)});
 const me=(cookie='',ref='')=>fetch(api+'me',{headers:{cookie,'x-mecan-device':ref}}).then(r=>r.json()).then(x=>x.account);
 const cookie=r=>r.headers.get('set-cookie').split(';')[0];
 const challenge=async ref=>(await (await post('resume-challenge',{ref})).json()).challenge;
 const a=await device(),other=await device();
 const email='android@example.test',password='pruebaxs';
 const reg=await post('register',{email,password,name:'Cliente',phone:'1100000001',privacyAccepted:true,deviceKey:a.deviceKey});
 assert.equal(reg.headers.get('x-mecan-device'),null);
 const result=await post('verify',{challenge:(await reg.json()).challenge,code:out[0].value,deviceKey:a.deviceKey});
 const first=cookie(result),ref=result.headers.get('x-mecan-device');
 const old=await sessions.findOne({});
 assert.equal((await me(first,ref)).email,email);
 assert.equal(await me(first,'B'.repeat(43)),null);
 assert.equal(await me(),null);
 assert.equal((await post('resume-challenge',{ref},'','https://otro.example.test')).status,403);
 assert.equal((await post('resume',{installId:'device',pushToken:'push',tenantId:'OTHER'})).status,401);
 const nonce=await challenge(ref);
 assert.equal((await post('resume',await other.proof(ref,nonce))).status,401);
 const proof=await a.proof(ref,nonce);
 const parallel=await Promise.all([post('resume',proof),post('resume',proof)]);
 assert.deepEqual(parallel.map(r=>r.status).sort(),[200,401]);
 const ok=parallel.find(r=>r.ok),next=cookie(ok);
 assert.match(ok.headers.get('set-cookie'),/Secure/);
 assert.match(ok.headers.get('set-cookie'),/HttpOnly/);
 assert.equal(await me(first),null);
 assert.equal((await me(next,ref)).email,email);
 assert.equal((await post('resume',proof)).status,401);
 assert.equal(await sessions.countDocuments(),1);
 assert.deepEqual((await sessions.findOne({})).expiresAt,old.expiresAt);
 const expiredProof=await a.proof(ref,await challenge(ref));
 await sessions.updateOne({},{$set:{resumeUntil:new Date(0)}});
 assert.equal((await post('resume',expiredProof)).status,401);
 const logoutProof=await a.proof(ref,await challenge(ref));
 assert.equal((await post('logout',{},next)).status,200);
 assert.equal((await post('resume',logoutProof)).status,401);
 assert.equal(await sessions.countDocuments(),0);
 const login=async()=>post('login',{email,password,deviceKey:a.deviceKey});
 const res=await login(),ref2=res.headers.get('x-mecan-device');
 assert.notEqual(ref,ref2);
 const resetProof=await a.proof(ref2,await challenge(ref2));
 assert.equal((await post('reset-request',{email})).status,202);
 for(let i=0;i<120&&!out[1];i++)await new Promise(resolve=>setTimeout(resolve,25));
 const token=new URL(out[1].value).hash.slice(1);
 assert.equal((await post('reset',{token,email,password:'reemplazo'})).status,200);
 assert.equal((await post('resume',resetProof)).status,401);
 assert.equal(await me(cookie(res)),null);
 const after=await post('login',{email,password:'reemplazo',deviceKey:other.deviceKey});
 const ref3=after.headers.get('x-mecan-device');
 const deleteProof=await other.proof(ref3,await challenge(ref3));
 assert.equal((await post('delete',{password:'reemplazo',confirm:true},cookie(after))).status,200);
 assert.equal((await post('resume',deleteProof)).status,401);
 assert.equal(await sessions.countDocuments(),0);
});
