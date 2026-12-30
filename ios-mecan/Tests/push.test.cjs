'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const source=require('node:fs').readFileSync(require('node:path').join(__dirname,'../Sources/PushBridge.js'),'utf8');
const main='https://asisto.com.ar/customer-app/MCN';
const profile='https://asistobot.com.ar/customer-app/MCN/account';
function simulate(url,{id='iphone-id-001',old='',migrate=false,frame=false}={}){
  const messages=[],events=[];
  const env={localStorage:{asistoInstallId:old,removeItem(k){delete this[k]}},location:new URL(url),
    webkit:{messageHandlers:{mecanInstallation:{postMessage:x=>messages.push(x)}}},
    CustomEvent:class{constructor(type,o){this.type=type;this.detail=o.detail}},
    dispatchEvent:e=>events.push(e),document:{dispatchEvent:e=>events.push(e)}};
  env.window=env;env.top=frame?{}:env;
  vm.runInNewContext(source+'('+JSON.stringify(id)+','+migrate+')',env);
  return {messages,events,env,bridge:env.AsistoNative};
}
test('Migración, permiso y rotación de token entre turnos y Mi cuenta',()=>{
  const home=simulate(main,{old:'legacy-iphone-001',migrate:true});
  assert.deepEqual(home.messages,['legacy-iphone-001']);
  const id=home.bridge.getInstallId();
  assert.equal(home.env.localStorage.asistoInstallId,id);
  assert.equal(home.env.AsistoNativePushToken,undefined);
  home.bridge.registered('otro-id-test','wrong');
  assert.equal(home.events.length,0);
  home.bridge.registered(id,'initial');
  assert.equal(home.events[0].type,'asisto-activity');
  const page=simulate(profile,{id});
  page.bridge.registered(id,'initial');
  page.bridge.registered(id,'rotated');
  assert.equal(page.bridge.getInstallId(),id);
  assert.equal(page.events[1].type,'asisto-push-token');
  assert.equal(page.events[1].detail,'rotated');
  page.bridge.registered(id,'');
  assert.equal(page.env.AsistoNativePushToken,undefined);
  assert.equal(page.env.localStorage.asistoPushToken,undefined);
  assert.equal(simulate('https://asistobot.com.ar/qr/MCN',{id,old:'another-install'}).bridge.getInstallId(),id);
});
test('No entrega identificador a otros dominios, tenants, páginas ni marcos',()=>{
  for (const url of [main.replace('MCN','OTRO'),main+'/kiosk',main.replace('https','http'),
    main.replace('.ar/','.ar.example.test/'),profile+'/outside',main.replace('.ar/','.ar:9876/')]){
    assert.equal(simulate(url).bridge,undefined);
  }
  assert.equal(simulate(main,{frame:true}).bridge,undefined);
});
test('El dispositivo iOS se registra, se vincula, recibe un único envío simulado y acredita la apertura',async t=>{
  const {MongoMemoryServer}=require('mongodb-memory-server'),{MongoClient}=require('mongodb');
  const mongo=await MongoMemoryServer.create({instance:{launchTimeout:60000}});
  const client=await MongoClient.connect(mongo.getUri());
  let server;
  t.after(async()=>{if(server)await new Promise(r=>server.close(r));await client.close();await mongo.stop()});
  const db=client.db('Cluster0'),app=require('express')(),sent=[];
  t.mock.method(require('../../db'),'getDb',async()=>db);
  t.mock.method(require('../../customer_notifications'),'firebaseSender',async()=>async()=>{throw Error('unexpected delivery')});
  require('../../customer_app_web').mountCustomerApp(app);
  const auth={requireAuth(req,res,next){
    req.user={tenantId:req.headers['x-tenant'],role:'admin',allowedPages:['notifications']};next();
  }};
  require('../../app_center').mountAppCenter(app,{auth,getDb:async()=>db,firebaseSender:async()=>async(push,n)=>sent.push({push,n})});
  server=app.listen(0,'127.0.0.1');
  await new Promise(r=>server.once('listening',r));
  const root='http://127.0.0.1:'+server.address().port,base='/api/customer-notifications/MCN/center';
  function send(path,body,cookie='',tenant='MCN'){
    return fetch(root+path,{method:body?'POST':'GET',headers:{'user-agent':'MecanIOS/1.0.2 (iPhone)',
      'content-type':'application/json',origin:'https://asistobot.com.ar','x-tenant':tenant,cookie},body:JSON.stringify(body)});
  }
  const id=simulate(main).bridge.getInstallId(),device={installId:id,deviceName:'iPhone',pushToken:'synthetic-token'};
  const path='/api/customer-app/MCN/devices';
  assert.equal((await send(path,device)).status,200);
  const credentials={email:'prueba@example.test',password:'example-password'};
  const passwordHash=await require('../../mecan_accounts').passwordHash(credentials.password);
  await db.collection('mecan_accounts').insertOne({_id:'unit-ios',name:'Ejemplo',email:credentials.email,
    phone:'1100000000',passwordHash,createdAt:new Date(),expiresAt:new Date(Date.now()+86400000)});
  const session=await send('/api/mecan-account/login',credentials);
  assert.equal(session.status,200);
  const cookie=session.headers.get('set-cookie').split(';')[0];
  const page=simulate(profile,{id});page.bridge.registered(id,device.pushToken);
  assert.equal((await send('/api/mecan-account/link-device',{installId:page.bridge.getInstallId(),pushToken:page.events[0].detail},cookie)).status,200);
  device.pushToken='rotated-synthetic-token';
  assert.equal((await send(path,device)).status,200);
  const panel=await (await send(base)).json();
  assert.equal(panel.devices.length,1);
  assert.equal(panel.devices[0].platform,'iOS');
  assert.equal(panel.devices[0].deviceName,'iPhone');
  assert.equal(panel.devices[0].pushAvailable,true);
  const command={requestId:'ios-message-00001',accountId:'unit-ios',title:'Aviso',body:'Ejemplo',purpose:'service',installIds:[id]};
  assert.equal((await send(base+'/send',command,'','OTHER')).status,403);
  assert.equal((await send(base+'/send',command)).status,200);
  assert.equal((await send(base+'/send',command)).status,200);
  assert.deepEqual(sent.map(m=>m.push),[device.pushToken]);
  const notice=new URL(sent[0].n.url).searchParams.get('asisto_notice');
  assert.equal(notice.length,43);
  const activity={...device,sessionId:'test-iphone-session-12345',notice};
  assert.equal((await send('/api/customer-app/MCN/activity',activity)).status,200);
  assert.equal((await send('/api/customer-app/MCN/activity',activity)).status,200);
  assert.equal(await db.collection('customer_app_activity').countDocuments({tenantId:'MCN',type:'notification_open'}),1);
  await send('/api/mecan-account/logout',{},cookie);
  assert.equal((await send(base+'/send',{...command,requestId:'ios-message-00002'})).status,409);
});
