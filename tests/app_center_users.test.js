'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {MongoMemoryServer}=require('mongodb-memory-server');
const {MongoClient}=require('mongodb');
const {mountAppCenter}=require('../app_center');
const {passwordHash}=require('../mecan_accounts');
const {sessionTag}=require('../app_center_users');

test('Usuarios de MCN separa cuentas, sesiones y dispositivos, y revalida el envío personal',async t=>{
 const mongo=await MongoMemoryServer.create();
 let client,server;
 t.after(async()=>{if(server)await new Promise(r=>server.close(r));await client?.close();await mongo.stop();});
 client=await MongoClient.connect(mongo.getUri(),{serverApi:{version:'1',strict:true}});
 const db=client.db('Cluster0'),app=require('express')(),out=[];
 const auth={requireAuth(req,res,next){
  const tenantId=req.headers['x-tenant'];
  if(!tenantId)return res.sendStatus(401);
  req.user={tenantId,role:tenantId==='ROOT'?'superadmin':'admin',allowedPages:req.headers['x-deny']?[]:['notifications']};next();
 }};
 mountAppCenter(app,{auth,getDb:async()=>db,firebaseSender:async()=>async(push,payload)=>out.push({push,payload})});
 server=app.listen(0,'127.0.0.1');
 await new Promise(r=>server.once('listening',r));
 const root='http://127.0.0.1:'+server.address().port,base='/api/customer-notifications/MCN/center';
 const post=(path,body,cookie='')=>fetch(root+path,{method:'POST',headers:{origin:'https://asistobot.com.ar','content-type':'application/json',cookie,'x-tenant':'MCN','user-agent':'MecanIOS/1.0.1'},body:JSON.stringify(body)});
 const get=(path,h={'x-tenant':'MCN'})=>fetch(root+base+path,{headers:h});
 const day=n=>new Date(Date.now()-86400000*n);
 const user={_id:'u1',name:'María Prueba',email:'uno@example.test',phone:'1100000001',passwordHash:await passwordHash('password'),createdAt:day(3),lastActiveAt:day(2),expiresAt:day(-80)};
 await db.collection('mecan_accounts').insertMany([user,
  {...user,_id:'u2',email:'dos@example.test',name:'Persona dos',createdAt:day(90),lastActiveAt:day(40)},
  {...user,_id:'u3',email:'tres@example.test',expiresAt:day(1)},
  {...user,_id:'u4',email:'otro@example.test',tenantId:'OTHER'}]);
 const session={_id:'anterior',accountId:'u2',expiresAt:day(-2),sessionVersion:'expired-version'};
 await db.collection('mecan_account_sessions').insertMany([session,{...session,_id:'vencida',sessionVersion:null,expiresAt:day(1)}]);
 const device={tenantId:'MCN',installId:'instalacion-00001',pushToken:'private-device',deviceName:'Celular de prueba',createdAt:day(7),lastActivityAt:day(1)};
 await db.collection('customer_app_devices').insertMany([device,{...device,installId:'otra',pushToken:'other-target',accountId:'u2',accountLinkedAt:day(5)},
  {...device,tenantId:'OTHER',installId:'ajena',accountId:'u1',accountLinkedAt:day(1)}]);
 assert.equal((await get('/users',{})).status,401);
 assert.equal((await get('/users',{'x-tenant':'OTHER'})).status,403);
 assert.equal((await get('/users',{'x-tenant':'MCN','x-deny':'1'})).status,403);
 assert.equal((await fetch(root+base.replace('/MCN/','/OTHER/')+'/users',{headers:{'x-tenant':'ROOT'}})).status,403);
 assert.equal((await get('/users/u4')).status,404);
 assert.equal((await get('/users/u3')).status,404);
 const login=await post('/api/mecan-account/login',{email:user.email,password:'password'});
 assert.equal(login.status,200);
 const cookie=login.headers.get('set-cookie').split(';')[0];
 assert.equal((await post('/api/mecan-account/link-device',device,cookie)).status,200);
 const linked=await db.collection('customer_app_devices').findOne({tenantId:'MCN',installId:device.installId});
 assert.equal(linked.accountSessionTag,sessionTag(await db.collection('mecan_account_sessions').findOne({accountId:'u1'})));
 const response=await get('/users',{'x-tenant':'ROOT'});
 assert.match(response.headers.get('cache-control'),/no-store/);
 const directory=await response.json();
 assert.deepEqual(directory.counts,{all:2,recent:1,returning:1,inactive:1,session:1,offline:1,reachable:1});
 assert.equal((await (await get('/users?filter=inactive')).json()).rows[0].id,'u2');
 assert.equal((await (await post(base+'/users/search',{search:'maria'})).json()).total,1);
 assert.equal((await (await post(base+'/users/search',{search:'11 0000 0001'})).json()).total,2);
 await db.collection('customer_app_activity').insertMany(['MCN','OTHER','MCN'].map((tenantId,i)=>({tenantId,installId:device.installId,
  at:i===2?day(1):new Date(),expiresAt:day(-1),type:i===0?'app_open':'scan_started'})));
 const detail=await (await get('/users/u1')).json();
 assert.equal(detail.user.sessions[0].platform,'iOS');
 assert.equal(detail.user.devices.length,1);
 assert.equal(detail.events[0].type,'login');
 assert.deepEqual(detail.activity.map(e=>e.type),['app_open']);
 assert.doesNotMatch(JSON.stringify([detail,directory]),/passwordHash|pushToken|private-device|sessionVersion|accountSessionTag|otro@example/);
 const payload={requestId:'test-notification-001',accountId:'u1',title:'Aviso',body:'Prueba',purpose:'service',installIds:[device.installId]};
 assert.equal((await post(base+'/send',{...payload,installIds:['otra']})).status,409);
 assert.equal((await post(base+'/send',{...payload,installIds:['ajena']})).status,409);
 assert.equal((await post(base+'/send',payload)).status,200);
 assert.equal((await post(base+'/send',payload)).status,200);
 assert.deepEqual(out.map(x=>x.push),['private-device']);
 await post('/api/mecan-account/logout',{},cookie);
 assert.equal((await post(base+'/send',{...payload,requestId:'test-notification-002'})).status,409);
 assert.equal(out.length,1);
 assert.equal((await (await get('/users/u1')).json()).user.sessionCount,0);
});
