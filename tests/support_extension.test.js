// Asisto | Version: 5.00.269 | Fecha: 2026-09-29
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const { createVault } = require('../src/support/crypto');
const { SupportService } = require('../src/support/service');
const { createExtensionRouter } = require('../src/support/extension');
const { HubSpotContract } = require('../src/support/hubspot');
const { hash, scopedId } = require('../src/support/core');
const { matchContact } = require('../extensions/whatsapp-support/matcher');
let mongo, client, db, service, server, base, remote, writes;
const scope = { tenantId: 'tenant-a', userId: 'user-a' }, id = 'd'.repeat(64), extensionId = 'a'.repeat(32);
const line = (tenant = scope.tenantId) => tenant === 'other' ? '5492222222222@s.whatsapp.net' : '5491111111111@s.whatsapp.net';
const vault = createVault({ test: Buffer.alloc(32, 7).toString('base64') }, 'test');
const fields = { subject:'Consulta de stock', description:'Solicitud y respuesta', company:'Empresa de prueba', contact:'Contacto WhatsApp', category:'Soporte Remoto', errorType:'Consulta', channel:'WhatsApp', messageDate:'2026-09-08T12:00:00Z', proposedAction:'review' };
const metadata = { pipelines:[{id:'p',stages:[{id:'s'}]}], owners:[{id:'owner-1',firstName:'Alejandro',lastName:'Soljan',email:'alejandro@example.test'}], properties:['subject','content','hs_pipeline','hs_pipeline_stage','hubspot_owner_id','category','error','channel'].map(name=>({name,type:'string'})), associationTypes:{companies:[],contacts:[]} };
const mapping = {ownerId:'owner-1',pipelineId:'p',stageId:'s',fields:{category:{property:'category'},errorType:{property:'error'},channel:{property:'channel'}}};
before(async()=>{
 mongo=await MongoMemoryServer.create(); client=await new MongoClient(mongo.getUri()).connect(); db=client.db('extension');
 const app=express(); app.use((req,res,next)=>{req.user={uid:req.headers['test-user']||scope.userId,tenantId:req.headers['test-tenant']||scope.tenantId,role:req.headers['test-role']||'user',allowedPages:['support']};next();});
 app.use(createExtensionRouter({getService:async()=>service,hubspotFactory:()=>remote}));
 server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});base='http://127.0.0.1:'+server.address().port;
});
after(async()=>{await new Promise(resolve=>server.close(resolve));await client.close();await mongo.stop();});
beforeEach(async()=>{
 await db.dropDatabase();service=new SupportService(db,vault);writes=[];
 await db.collection('tenant_config').insertMany([
   {_id:scope.tenantId,numero:'+54 9 111 111-1111'},
   {_id:'other',telefono:'5492222222222'},
 ]);
 remote={metadata:async()=>metadata,preflight:async()=>({portalId:'123',metadata}),search:async()=>({results:[]}),request:async()=>({portalId:123}),ticket:async()=>({properties:{content:'Descripción anterior'}}),findSimilarOpenTicket:async()=>null,prepare:(f,m,p)=>new HubSpotContract('unused').prepare(f,m,p),save:async(payload,ticketId)=>{writes.push({payload,ticketId});return{id:ticketId||'99'};}};
 await service.col('integrations').insertOne({tenantId:scope.tenantId,token:vault.seal('secret',hash(scope.tenantId,'hubspot')),portalId:'123'});
 await service.col('drafts').insertOne({_id:id,...scope,jid:'123@lid',revision:1,mode:'approval',state:'pending',messageIds:[],fields:vault.seal(fields,id),source:vault.seal(fields,id+':source')});
});
async function call(path,body,extra={}) {
 const headers={'X-Asisto-Extension-Id':extensionId,'X-Asisto-Chat-Identity':'1','X-Asisto-WhatsApp-Line':line(extra['test-tenant']),Origin:'chrome-extension://'+extensionId,...extra};
 if (/^\/drafts\/[0-9a-f]{64}(?:\/|$)/.test(path)) {
   if (body) body={jid:'123@lid',...body};
   else if (!path.includes('?')) path+='?jid=123%40lid';
 }
 if (path==='/messages/assign' && body?.messageIds && !body.selectedMessages) {
   const messages=await service.col('messages').find({...scope,jid:body.jid,id:{$in:body.messageIds}}).toArray();
   body={...body,selectedMessages:body.messageIds.map(waId=>keyed(body.jid,waId,{fromMe:messages.find(row=>row.id===waId)?.fromMe===true}))};
 }
 if(body){const r=await fetch(base+'/session',{headers});const session=await r.json();headers['X-Asisto-Extension']=session.csrf;headers['Content-Type']='application/json';}
 const response=await fetch(base+path,{headers,...(body?{method:'POST',body:JSON.stringify(body)}:{})});return{status:response.status,data:await response.json()};
}
async function verifyPair(first, second, name = 'Cliente') {
 await service.col('contacts').insertMany([[first, second], [second, first]].map(([jid, verifiedAlias]) => ({
   _id: scopedId(scope, 'contact', jid), ...scope, jid, name, verifiedAlias, verifiedIdentitySource: 'baileys-address-binding',
 })));
}
const keyed = (jid,id,extra={}) => ({ jid,sourceJid:jid,id,fromMe:false,sourceKey:`${!!extra.fromMe}_${jid}_${id}`,...extra });
test('short row IDs resolve only to unique Baileys evidence in the authorized scope', async () => {
 const jid='123@lid', otherJid='456@lid';
 const row=(id,address=jid,extra={})=>({ _id:scopedId(scope,'message',address,id,false),...scope,
   id,jid:address,fromMe:false,source:'baileys',observedJid:address,...extra });
 const oldAudio=row('LEGACYAUDIO01',jid,{source:undefined,observedJid:undefined,audio:{seconds:5}});
 oldAudio.payload=vault.seal({raw:JSON.stringify({key:{remoteJid:jid,id:oldAudio.id,fromMe:false}})},oldAudio._id);
 const replay=row('LEGACYREPLAY1',jid,{source:undefined,observedJid:undefined,queued:true,at:new Date(),
   payload:vault.seal({text:'Solicitud anterior'},scopedId(scope,'message',jid,'LEGACYREPLAY1',false))});
 for(const legacy of [oldAudio,replay]) { delete legacy.source; delete legacy.observedJid; }
 const uncertain={...row('LEGACYTEXT01')};delete uncertain.source;delete uncertain.observedJid;
 await service.col('messages').insertMany([
   row('CURRENTKEY01'),row('CURRENTKEY01',otherJid,{tenantId:'other'}),
   row('COLLISION001'),row('COLLISION001',otherJid),row('HELDKEY00001',jid,{chatIdentityHold:{incident:'test'}}),
   row('BROWSERCOPY1',jid,{source:'whatsapp-web-visible'}),oldAudio,replay,uncertain,
 ]);
 await service.ingest(scope,{id:replay.id,jid,observedJid:jid,source:'baileys',fromMe:false,at:replay.at,text:'Solicitud anterior'});
 const path='/messages/keys', body={ids:['CURRENTKEY01','COLLISION001','HELDKEY00001','BROWSERCOPY1','LEGACYAUDIO01','LEGACYREPLAY1','LEGACYTEXT01']};
 const result=await call(path,body);
 assert.equal(result.status,200);
 assert.deepEqual(new Map(result.data.keys),new Map([['CURRENTKEY01','false_123@lid_CURRENTKEY01'],
   ['LEGACYAUDIO01','false_123@lid_LEGACYAUDIO01'],['LEGACYREPLAY1','false_123@lid_LEGACYREPLAY1']]));
 assert.equal((await call(path,body,{'X-Asisto-WhatsApp-Line':line('other')})).status,409);
 assert.equal((await call(path,{ids:['bad']})).status,400);
 await verifyPair(jid,'5491111119876@s.whatsapp.net');
 await service.col('messages').insertMany([row('ALIASMATCH01'),row('ALIASMATCH01','5491111119876@s.whatsapp.net')]);
 assert.deepEqual((await call(path,{ids:['ALIASMATCH01']})).data,{
   keys:[['ALIASMATCH01','false_5491111119876@s.whatsapp.net_ALIASMATCH01']],
   aliases:{'5491111119876@s.whatsapp.net':['5491111119876@s.whatsapp.net',jid]},
 });
});

test('a verified key identifies an excluded conversation without returning its tasks or evidence', async () => {
 const jid='123@lid', waId='EXCLUDEDKEY01', _id=scopedId(scope,'message',jid,waId,false);
 await service.saveConfig(scope,{excludedJids:[jid]});
 await service.col('messages').insertOne({_id,...scope,jid,id:waId,fromMe:false,taskExcluded:true,queued:true,at:new Date()});
 await service.ingest(scope,{jid,id:waId,fromMe:false,source:'baileys',observedJid:jid,at:new Date(),text:'Privado'});
 assert.deepEqual((await call('/messages/keys',{ids:[waId]})).data,{keys:[[waId,`false_${jid}_${waId}`]]});
 assert.deepEqual((await call('/messages?jid='+encodeURIComponent(jid))).data,{jid,excluded:true,tasks:[],messages:[]});
 assert.equal((await service.col('messages').findOne({_id})).taskExcluded,true);
});
test('chat routes require the exact configured WhatsApp line while bootstrap remains available', async () => {
 const headers={'X-Asisto-Extension-Id':extensionId,'X-Asisto-Chat-Identity':'1'};
 const missing=await fetch(base+'/index',{headers});
 assert.equal(missing.status,409);
 assert.equal((await missing.json()).error,'whatsapp_chat_line_unverified');
 assert.equal((await fetch(base+'/session',{headers})).status,200);
 assert.equal((await fetch(base+'/whatsapp/session',{headers})).status,200);
 assert.equal((await call('/index')).status,200);
 for(const wrong of [line('other'), '5491111111111@lid', '+5491111111111@s.whatsapp.net', '5491111111111:7@s.whatsapp.net']) {
   const result=await call('/messages?jid=123%40lid',null,{'X-Asisto-WhatsApp-Line':wrong});
   assert.equal(result.data.error,'whatsapp_chat_line_unverified');
 }
 const hdr={'X-Asisto-WhatsApp-Line':line('other')};
 const visible=keyed('123@lid','WRONGLINE001',{at:new Date().toISOString(),text:'No debe guardarse'});
 assert.equal((await call('/messages/visible',{jid:'123@lid',messages:[visible]},hdr)).data.error,'whatsapp_chat_line_unverified');
 assert.equal((await call('/drafts/'+id+'/publish',{revision:1,mapping},hdr)).data.error,'whatsapp_chat_line_unverified');
 assert.equal(await service.col('messages').countDocuments(scope),0);
 assert.equal(writes.length,0);
 const unconfigured=await call('/index',null,{'test-tenant':'unconfigured'});
 assert.equal(unconfigured.data.error,'whatsapp_chat_line_unverified');
});
test('the active WhatsApp line must belong to the cookie or approved device domain', async () => {
 const sameJid='123@lid', other={tenantId:'other',userId:'user-a'}, otherId='a'.repeat(64);
 await service.col('drafts').insertOne({_id:otherId,...other,jid:sameJid,revision:1,state:'pending',messageIds:[],
   fields:vault.seal({...fields,subject:'Tarea del segundo dominio'},otherId),source:vault.seal(fields,otherId+':source')});
 const path='/drafts?jid='+encodeURIComponent(sameJid);
 assert.deepEqual((await call(path)).data.map(draft=>draft.id),[id]);
 assert.deepEqual((await call(path,null,{'test-tenant':'other'})).data.map(draft=>draft.id),[otherId]);
 assert.equal((await call(path,null,{'test-tenant':'other','X-Asisto-WhatsApp-Line':line()})).data.error,'whatsapp_chat_line_unverified');
 assert.equal((await call(path,null,{'X-Asisto-WhatsApp-Line':line('other')})).data.error,'whatsapp_chat_line_unverified');
 const token='G'.repeat(43), deviceUser=new ObjectId();
 await db.collection('users').insertOne({_id:deviceUser,tenantId:'other',role:'user',allowedPages:['support']});
 await service.col('devices').insertOne({_id:hash(token),tenantId:'other',userId:String(deviceUser),state:'approved',expiresAt:new Date(Date.now()+60000)});
 assert.equal((await call(path,null,{Authorization:'Bearer '+token})).data.error,'whatsapp_chat_line_unverified');
 assert.deepEqual((await call(path,null,{Authorization:'Bearer '+token,'X-Asisto-WhatsApp-Line':line('other')})).data,[]);
});

test('mail directory paginates and returns only deduplicated exact corporate emails', async () => {
 let pages=0;
 remote.request=async(path,body)=>{
   assert.equal(path,'/crm/v3/objects/contacts/search');assert.equal(body.query,'managersistemas.com');pages++;
   return pages===1?{results:[{properties:{email:'ONE@managersistemas.com',firstname:'Uno'}},{properties:{email:'bad@managersistemas.com.evil'}}],paging:{next:{after:'100'}}}:{results:[{properties:{email:'one@managersistemas.com',firstname:'Uno'}},{properties:{email:'two@managersistemas.com',firstname:'Dos'}}]};
 };
 const result=await call('/hubspot/mail-contacts');assert.equal(result.status,200);assert.equal(pages,2);assert.equal(result.data.incomplete,false);
 assert.deepEqual(result.data.contacts.map(x=>x.email).sort(),['one@managersistemas.com','two@managersistemas.com']);
});

test('company contacts filter by association, paginate and do not expose other properties', async () => {
 const api = new HubSpotContract('unused'); let count=0;
 api.request=async(path,body)=>{
   assert.equal(body.filterGroups[0].filters[0].value,'42');assert.equal(body.filterGroups[0].filters[0].propertyName,'associations.company');
   count++;return {results:[{id:String(count),properties:{firstname:'Contacto',email:'test@example.test',secret:'hidden'}}],...(count===1?{paging:{next:{after:'100'}}}:{})};
 };
 remote.companyContacts=id=>api.companyContacts(id);
 const result=await call('/hubspot/company-contacts?id=42');assert.equal(result.status,200);assert.equal(result.data.contacts.length,2);assert.equal(result.data.incomplete,false);assert.equal(result.data.contacts[0].secret,undefined);
 assert.equal((await call('/hubspot/company-contacts?id=bad')).status,400);
});

test('company profile preserves exact subscription categories and only exposes selected properties', async () => {
 let path;
 const api = new HubSpotContract('unused');
 api.request = async value => { path = value; return { id: '42', url: 'https://app.hubspot.com/contacts/7009289/record/0-2/42', properties: { name: 'Example', tipo_cliente: 'No Abonado', cod_cliente: '9', phone: '123', secret: 'hidden' } }; };
 let profile = await api.companyProfile('42');
 assert.equal(profile.status, 'non_subscriber'); assert.equal(profile.customerType, 'No Abonado'); assert.equal(profile.customerCode, '9'); assert.equal(profile.secret, undefined);
 assert.match(path, /tipo_cliente/);
 assert.equal(profile.portalId, '7009289');
 for (const [type, expected] of [['Abonado','subscriber'], ['Abonado (consulta)','other'], ['Baja','other'], ['', 'other']]) {
   api.request = async () => ({ id: '42', properties: { tipo_cliente: type } });
   profile = await api.companyProfile('42'); assert.equal(profile.status, expected); assert.equal(profile.customerType, type || 'Sin dato');
 }
 await assert.rejects(api.companyProfile('../contacts'), /invalid_company_id/);
});
test('company information resolves scoped contact memory and aliases even without pending tasks', async () => {
 remote.companyProfile = async id => ({ id, name: 'Example', customerType: 'Abonado', status: 'subscriber' });
 await verifyPair('123@lid', '549123@s.whatsapp.net');
 await service.col('memory').insertOne({ ...scope, jid: '123@lid', companyId: '42' });
 let response = await call('/hubspot/company?jid=549123%40s.whatsapp.net');
 assert.equal(response.status, 200); assert.equal(response.data.company.id, '42'); assert.equal(response.data.portalId, '123');
 response = await call('/hubspot/company?jid=549123%40s.whatsapp.net', null, { 'test-user': 'other' });
 assert.equal(response.data.company, null);
 assert.equal((await call('/hubspot/company?id=bad')).status, 400);
 await service.col('memory').insertOne({ ...scope, jid: '549123@s.whatsapp.net', companyId: '43' });
 assert.equal((await call('/hubspot/company?jid=549123%40s.whatsapp.net')).data.company, null);
});
test('extension requires the session origin, scoped grant and access to the draft',async()=>{
 assert.equal((await fetch(base+'/session')).status,403);
 assert.equal((await call('/session',null,{Origin:'https://evil.example'})).status,403);
 const session=(await call('/session')).data;
 let response=await fetch(base+'/drafts/'+id+'/save',{method:'POST',headers:{'Content-Type':'application/json','X-Asisto-Extension-Id':extensionId,'X-Asisto-Chat-Identity':'1','X-Asisto-Extension':session.csrf,'test-user':'other'},body:JSON.stringify({jid:'123@lid',revision:1,fields:{subject:'wrong'}})});
 assert.equal(response.status,403);
 assert.equal((await call('/drafts/'+id,null,{'test-tenant':'other'})).status,404);
 assert.equal((await call('/drafts/'+id+'/save',{revision:1,fields:{subject:'Editado'}})).status,200);
 const expired=Buffer.from(JSON.stringify(vault.seal({...scope,origin:'chrome-extension://'+extensionId,expires:0},'extension-csrf'))).toString('base64url');
 response=await fetch(base+'/drafts/'+id+'/save',{method:'POST',headers:{'Content-Type':'application/json','X-Asisto-Extension-Id':extensionId,'X-Asisto-Chat-Identity':'1','X-Asisto-Extension':expired},body:'{}'});assert.equal(response.status,403);
});
test('SMTP routes isolate settings and require access to the task without sending during configuration',async()=>{
 const config={host:'smtp.example.com',port:587,user:'u@example.com',password:'SECRET-SMTP',from:'u@example.com'};
 const saved=await call('/mail/settings',config);assert.equal(saved.status,200);assert.equal(saved.data.password,undefined);
 assert.equal((await call('/mail/settings',null,{'test-user':'other'})).data.configured,false);
 assert.equal((await call('/drafts/'+id+'/mail',null,{'test-user':'other'})).status,404);
 assert.equal((await call('/drafts/'+id+'/mail',{confirm:false})).status,400);
 assert.equal((await call('/drafts/'+id+'/mail')).data.length,0);
});
test('approved desktop authorization lets the extension connect without a web login',async()=>{
 const token='D'.repeat(43), userId=new ObjectId();
 await db.collection('users').insertOne({_id:userId,tenantId:'desktop-tenant',role:'user',allowedPages:['support']});
 await service.col('devices').insertOne({_id:hash(token),tenantId:'desktop-tenant',userId:String(userId),state:'approved',expiresAt:new Date(Date.now()+60000)});
 const response=await fetch(base+'/session',{headers:{Authorization:'Bearer '+token,'X-Asisto-Extension-Id':extensionId,Origin:'chrome-extension://'+extensionId}});
 assert.equal(response.status,200); assert.equal((await response.json()).tenantId,'desktop-tenant');
});
test('extension session exposes the existing Asisto classifications as dropdown choices',async()=>{
 const result=await call('/session');
 assert.ok(result.data.choices.status.includes('En Proceso'));
 assert.ok(result.data.choices.category.includes('Soporte Remoto'));
 assert.ok(result.data.choices.errorType.includes('Consulta / Capacitacion'));
 assert.deepEqual(result.data.choices.channel,['Telefono','Email','WhatsApp','Reunion','Interno']);
});
test('saving a company remembers it for another task of the same WhatsApp contact',async()=>{
 const saved=await call('/drafts/'+id+'/save',{revision:1,fields:{company:'CONFORMA SRL',companyId:'3096337608'}});
 assert.equal(saved.status,200);
 const second='b'.repeat(64);
 await service.col('drafts').insertOne({_id:second,...scope,jid:'123@lid',revision:1,state:'pending',fields:vault.seal({...fields,company:'',companyId:''},second),source:vault.seal(fields,second+':source')});
 const detail=(await call('/drafts/'+second)).data;
 assert.equal(detail.fields.company,'CONFORMA SRL');assert.equal(detail.fields.companyId,'3096337608');
 const other='c'.repeat(64);
 await service.col('drafts').insertOne({_id:other,...scope,jid:'456@lid',revision:1,state:'pending',fields:vault.seal({...fields,company:'',companyId:''},other),source:vault.seal(fields,other+':source')});
 assert.equal((await call('/drafts/'+other+'?jid=456%40lid')).data.fields.company,'');
});
test('contact control excludes aliases for this user and restores monitoring without deleting tickets',async()=>{
 await verifyPair('123@lid','549123@s.whatsapp.net','Esther (local)');
 let rows=(await call('/contact-control?q=%28local%29')).data;assert.equal(rows.length,2);assert.ok(rows.every(row=>row.excluded===false));
 assert.equal((await call('/contact-control',{jid:'123@lid',excluded:true},{'test-user':'other'})).status,404);
 assert.equal((await call('/contact-control',{jid:'123@lid',excluded:true})).status,200);
 assert.equal((await call('/index')).data.chats.length,0);
 assert.equal((await call('/drafts?jid=123%40lid')).data.length,0);
 assert.equal((await call('/messages?jid=549123%40s.whatsapp.net')).data.excluded,true);
 assert.equal((await call('/messages/assign',{jid:'123@lid',messageIds:['EXCLUDEDMSG001'],destination:'new'})).data.error,'conversation_excluded');
 const archived=await service.ingest(scope,{id:'excluded',jid:'549123@s.whatsapp.net',at:new Date(),text:'Necesito ayuda'});assert.equal(archived.archived,true);assert.equal(archived.tasksExcluded,true);assert.equal(await service.col('messages').countDocuments({...scope,jid:'549123@s.whatsapp.net'}),1);assert.equal(await service.col('jobs').countDocuments(scope),0);assert.equal(await service.col('drafts').countDocuments(scope),1);
 assert.equal(await service.col('drafts').countDocuments(scope),1);
 assert.equal((await call('/contact-control',{jid:'549123@s.whatsapp.net',excluded:false})).status,200);
 assert.equal((await call('/index')).data.chats[0].count,1);
 assert.equal((await call('/contact-control')).data[0].excluded,false);
 await service.saveConfig({...scope,userId:'*'},{excludedJids:['123@lid']});
 assert.equal((await call('/contact-control')).data[0].locked,true);
 await call('/contact-control',{jid:'123@lid',excluded:false});
 assert.equal((await call('/contact-control')).data[0].excluded,true);
});
test('index contains contact labels and counts, respects exclusions and omits private task contents',async()=>{
 await service.col('contacts').insertOne({_id:scopedId(scope,'contact','123@lid'),...scope,jid:'123@lid',name:'Juan',aliases:['123@lid','549111@s.whatsapp.net']});
 const result=await call('/index');assert.equal(result.data.chats[0].name,'Juan');assert.equal(result.data.chats[0].count,1);assert.ok(!JSON.stringify(result).includes(fields.description));
 await service.saveConfig(scope,{excludedNames:['Juan']});assert.equal((await call('/index')).data.chats.length,0);
 assert.equal((await call('/drafts/'+id+'/publish',{revision:1,mapping})).data.error,'conversation_excluded');
});
test('pending tasks and message assignments are visible through either stored WhatsApp ID', async () => {
 const lid = '123@lid', phone = '549111@s.whatsapp.net', unrelated = '549222@s.whatsapp.net';
 await verifyPair(lid,phone,'Juan');
 await service.col('contacts').insertOne({ ...scope, userId: 'other', jid: unrelated, name: 'Juan', verifiedIdentitySource: 'baileys-address-binding', verifiedAlias: lid });
 await service.col('messages').insertOne({ _id: 'evidence', ...scope, jid: lid, id: 'wa-evidence', at: new Date() });
 await service.col('drafts').updateOne({ _id: id }, { $set: { messageIds: ['evidence'] } });
 const get = (route, jid) => call(route + '?jid=' + encodeURIComponent(jid));
 const index = (await call('/index')).data;
 assert.deepEqual(index.chats[0].aliases, [lid, phone]);
 assert.equal(matchContact(index.chats, { jid: phone }).jid, lid);
 for (const jid of [lid, phone]) {
   assert.equal((await get('/drafts', jid)).data[0].id, id);
   const overview = (await get('/messages', jid)).data;
   assert.equal(overview.messages[0].assignments[0].draftId, id);
 }
 assert.deepEqual((await get('/drafts', unrelated)).data, []);
 await service.saveConfig(scope, { excludedJids: [phone] });
 assert.deepEqual((await call('/index')).data.chats, []);
 assert.deepEqual((await get('/drafts', lid)).data, []);
 assert.equal((await get('/messages', phone)).data.excluded, true);
});
test('ambiguous WhatsApp aliases do not open another chat’s tasks', async () => {
 const lid = '123@lid', phone = '549111@s.whatsapp.net';
 await verifyPair(lid,phone);
 await service.col('contacts').insertOne({ ...scope, jid:'549222@s.whatsapp.net', verifiedAlias:lid, verifiedIdentitySource:'baileys-address-binding' });
 const index = (await call('/index')).data;
 assert.deepEqual(index.chats[0].aliases, [lid]);
 assert.deepEqual((await call('/drafts?jid=' + encodeURIComponent(phone))).data, []);
 assert.equal((await call('/drafts?jid=' + encodeURIComponent(lid))).data[0].id, id);
});

test('one-sided directory hints cannot change the destination of a visible message',async()=>{
 const jid='555@lid', previous='549555@s.whatsapp.net', waId='EXACTMSG00011';
 await service.col('contacts').insertOne({...scope,jid:previous,name:'Hint',aliases:[jid],source:'whatsapp-web'});
 const message=keyed(jid,waId,{at:new Date().toISOString(),text:'Revisar un informe del chat activo'});
 const older=await call('/messages/visible',{jid,messages:[message]},{'X-Asisto-Chat-Identity':'0'});
 assert.equal(older.data.error,'chat_identity_upgrade_required');
 const mixed=await call('/messages/visible',{jid,messages:[message,{...message,sourceKey:`false_${previous}_${waId}`}]});
 assert.equal(mixed.data.error,'chat_identity_required');
 assert.equal(await service.col('messages').countDocuments(scope),0);
 assert.equal((await call('/messages/visible',{jid,name:'Un nombre ajeno',messages:[message]})).data.accepted,1);
 const stored=await service.col('messages').findOne({...scope,id:waId});
 assert.deepEqual([stored.jid,stored.observedJid],[jid,jid]);
 assert.equal(await service.col('messages').countDocuments({...scope,jid:previous}),0);
 assert.equal((await service.col('contacts').findOne({...scope,jid:previous})).name,'Hint');
});

test('persisted foreign evidence is suppressed and cannot be opened, emailed or sent to HubSpot',async()=>{
 const active='123@lid', foreign='999@lid', sourceId='foreign-evidence', waId='OTHERMSG0001';
 await service.col('messages').insertOne({_id:sourceId,...scope,jid:foreign,id:waId,fromMe:false,at:new Date(),source:'baileys',payload:vault.seal({text:'Texto de otro chat'},sourceId)});
 assert.equal((await call('/drafts/'+id+'?jid='+encodeURIComponent(foreign))).status,404);
 assert.equal((await call('/drafts/'+id+'/publish',{jid:foreign,revision:1,mapping})).status,404);
 await service.col('drafts').updateOne({_id:id},{$set:{messageIds:[sourceId]}});
 assert.deepEqual((await call('/index')).data.chats,[]);
 assert.deepEqual((await call('/drafts?jid='+encodeURIComponent(active))).data,[]);
 assert.deepEqual((await call('/messages?jid='+encodeURIComponent(active))).data.tasks,[]);
 assert.equal((await call('/drafts/'+id)).data.error,'draft_chat_identity_unverified');
 for(const operation of ['publish','manual-authorize','manual-complete','mail','save']) {
   const response=await call('/drafts/'+id+'/'+operation,{jid:active,revision:1,mapping});
   assert.equal(response.data.error,'draft_chat_identity_unverified',operation);
 }
 assert.deepEqual(writes,[]);
 assert.equal((await service.col('drafts').findOne({_id:id})).revision,1);
});
test('task indicator remains pending until HubSpot save or explicit dismissal',async()=>{
 assert.equal((await call('/index')).data.chats[0].count,1);
 assert.equal((await call('/drafts/'+id+'/save',{revision:1,fields:{subject:'Editado'}})).status,200);
 assert.equal((await call('/index')).data.chats[0].count,1);
 assert.equal((await call('/drafts/'+id+'/dismiss',{revision:2})).status,200);
 assert.equal((await call('/index')).data.chats.length,0);
});
test('saved tasks stay available and new source messages restore their pending indicator without duplicating tickets',async()=>{
 await service.col('drafts').updateOne({_id:id},{$set:{hubspot:{state:'saved',ticketId:'48435078214'},sourceChanged:false}});
 let tasks=(await call('/drafts?jid=123%40lid')).data;
 assert.equal(tasks.length,0);
 assert.equal((await call('/drafts/'+id)).data.hubspot.ticketId,'48435078214');
 assert.equal((await call('/index')).data.chats.length,0);
 await service.col('drafts').updateOne({_id:id},{$set:{sourceChanged:true,reconciliationRequired:true}});
 tasks=(await call('/drafts?jid=123%40lid')).data;
 assert.equal(tasks[0].status,'pending');assert.equal(tasks[0].hubspot.ticketId,'48435078214');
 assert.equal((await call('/index')).data.chats[0].count,1);
 assert.equal(await service.col('drafts').countDocuments(scope),1);
 await service.col('drafts').updateOne({_id:id},{$set:{state:'ignored'}});
 assert.equal((await call('/drafts?jid=123%40lid')).data.length,0);
 assert.equal((await call('/index')).data.chats.length,0);
 assert.equal((await call('/messages?jid=123%40lid')).data.tasks[0].status,'discarded');
});
test('new source changes can be discarded without dismissing or modifying the saved HubSpot ticket',async()=>{
 await service.col('drafts').updateOne({_id:id},{$set:{state:'needs_review',sourceChanged:true,reconciliationRequired:true,hubspot:{state:'saved',ticketId:'hs-88',portalId:'123',pendingFollowup:true,followupAction:'update'}}});
 const result=await call('/drafts/'+id+'/discard-changes',{revision:1});
 assert.equal(result.status,200);assert.equal(result.data.ticketId,'hs-88');assert.equal(result.data.revision,2);
 const row=await service.col('drafts').findOne({_id:id});
 assert.equal(row.state,'approved');assert.equal(row.hubspot.state,'saved');assert.equal(row.hubspot.ticketId,'hs-88');
 assert.equal(row.hubspot.pendingFollowup,false);assert.equal(row.hubspot.followupAction,undefined);
 assert.equal(row.sourceChanged,false);assert.equal(row.reconciliationRequired,false);
 assert.equal(row.events.at(-1).action,'source_changes_discarded');assert.equal(writes.length,0);
 assert.equal((await call('/index')).data.chats.length,0);
 assert.equal((await call('/drafts/'+id+'/discard-changes',{revision:2})).status,409);
});
test('task can wait for the tenant HubSpot connection without losing its indicator',async()=>{
 await service.col('integrations').deleteMany({tenantId:scope.tenantId});
 assert.deepEqual((await call('/hubspot')).data,{configured:false});
 const queued=await call('/drafts/'+id+'/queue',{revision:1});assert.equal(queued.status,200);assert.equal(queued.data.revision,2);
 const row=await service.col('drafts').findOne({_id:id});assert.equal(row.hubspot.state,'awaiting_configuration');
 assert.equal((await call('/index')).data.chats[0].count,1);
});
test('extension searches HubSpot companies without exposing the configured credential',async()=>{
 remote.search=async(type,query,limit)=>({results:[{id:'company-1',properties:{name:'Empresa Uno',domain:'empresa.test'}}],type,query,limit});
 const result=await call('/hubspot/search?type=companies&q=Empresa');
 assert.equal(result.status,200);assert.equal(result.data.results[0].id,'company-1');assert.equal(result.data.results[0].properties.name,'Empresa Uno');assert.ok(!JSON.stringify(result).includes('secret'));
});
test('confirmed browser creation closes the indicator without requiring the HubSpot API',async()=>{
 await service.col('integrations').deleteMany({tenantId:scope.tenantId});
 let queued=await call('/drafts/'+id+'/queue',{revision:1});
 const completed=await call('/drafts/'+id+'/manual-complete',{revision:queued.data.revision,ticketId:'manual-123'});
 assert.equal(completed.status,200);assert.equal(completed.data.method,'browser_extension');
 assert.equal((await call('/index')).data.chats.length,0);
 const row=await service.col('drafts').findOne({_id:id});assert.equal(row.state,'approved');assert.equal(row.hubspot.ticketId,'manual-123');
});
test('visible WhatsApp contact names cannot replace the agent directory',async()=>{
 const original={ ...scope, jid:'123@lid', name:'Contacto del agente', source:'whatsapp' };
 await service.col('contacts').insertOne(original);
 assert.equal((await call('/contact',{jid:'123@lid',name:'Nombre de WhatsApp'})).data.saved,false);
 assert.equal((await call('/index')).data.chats[0].name,'Contacto del agente');
 assert.equal((await call('/contact',{jid:'123@lid',name:'Ajeno'},{'test-user':'other'})).data.saved,false);
 assert.equal(await service.col('contacts').countDocuments(),1);
 const saved=await service.col('drafts').findOne({_id:id});assert.equal(vault.open(saved.fields,id).contact,'Contacto WhatsApp');
});
test('visible WhatsApp text is authenticated, deduplicated, and queued for the normal task analyzer',async()=>{
 const jid='5491111222233@s.whatsapp.net',at=new Date(Date.now()-30000);
 const message=keyed(jid,'VISIBLEMSG001',{at:at.toISOString(),text:'Necesito revisar el cierre contable'});
 const result=await call('/messages/visible',{jid,name:'Contacto visible',messages:[
   message,message,keyed(jid,'OLDMESSAGE001',{text:message.text,at:new Date(+at-49*60*60*1000).toISOString()}),
   keyed(jid,'FUTUREMSG0001',{text:message.text,at:new Date(Date.now()+10*60*1000).toISOString()}),
 ]});
 assert.equal(result.status,200);assert.equal(result.data.accepted,1);assert.equal(result.data.received,1);
 const stored=await service.col('messages').findOne({...scope,jid,id:message.id});
 assert.ok(stored);assert.equal(stored.source,'whatsapp-web-visible');assert.equal(stored.observedJid,jid);assert.equal(stored.queued,true);assert.match(vault.open(stored.payload,stored._id).text,/cierre contable/);
 const overview=await call('/messages?jid='+encodeURIComponent(jid));assert.equal(overview.data.messages.find(row=>row.waId===message.id).queued,true);
 assert.equal(await service.col('jobs').countDocuments({...scope,jid,state:'pending'}),1);
 const replay=await call('/messages/visible',{jid,name:'Contacto visible',messages:[message]});
 assert.equal(replay.status,200);assert.equal(replay.data.accepted,0);assert.equal(await service.col('messages').countDocuments({...scope,jid}),1);
 const foreign=await call('/messages/visible',{jid,name:'Contacto',messages:[{...message,jid:'999999@s.whatsapp.net'}]},{'test-user':'other'});
 assert.equal(foreign.status,409);assert.equal(await service.col('messages').countDocuments({'tenantId':scope.tenantId,'userId':'other',jid}),0);
});
test('message analysis follows the live job instead of the ingestion flag',async()=>{
  const jid='123@lid';
  await service.ingest(scope,{id:'request-1',jid,fromMe:false,at:new Date(),text:'Revisar la sesión'});
  const path='/messages?jid='+encodeURIComponent(jid), jobId=scopedId(scope,'job',jid,'live');
  const state=async()=>{const result=await call(path);assert.equal(result.status,200);return result.data.messages[0];};
  assert.equal((await state()).analysis,'pending');
  await service.col('jobs').updateOne({_id:jobId},{$set:{state:'failed'}});
  assert.equal((await state()).analysis,'failed');
  await service.col('jobs').updateOne({_id:jobId},{$set:{state:'done',completedAt:new Date()}});
  const finished=await state();
  assert.equal(finished.queued,true);
  assert.equal(finished.analysis,null);
});

test('audio overview distinguishes missing media, active transcription and saved text',async()=>{
  const jid='123@lid';
  const {id:messageId}=await service.ingest(scope,{id:'audio-metadata',jid,fromMe:false,at:new Date(),text:'',audio:{seconds:12}});
  const status=async()=>{const result=await call('/messages?jid='+encodeURIComponent(jid));return result.data.messages[0].audioStatus;};
  assert.equal(await status(),'missing');
  await service.col('messages').updateOne({_id:messageId,...scope},{$set:{payload:vault.seal({text:'',raw:'fixture'},messageId)}});
  assert.equal(await status(),'pending');
  await service.col('local_transcriptions').insertOne({_id:messageId,...scope,jid,state:'processing'});
  assert.equal(await status(),'processing');
  await service.col('messages').updateOne({_id:messageId,...scope},{$set:{payload:vault.seal({text:'Revisar el sistema',raw:'fixture',transcribed:true},messageId)}});
  assert.equal(await status(),'transcribed');
});

test('messages exposes only requested saved transcripts for the exact chat and verified message',async()=>{
 const jid='123@lid',other='456@lid';
 const {id:localId}=await service.ingest(scope,{id:'LOCALTRANSCRIPT01',jid,fromMe:false,at:new Date(),text:'',audio:{seconds:8}});
 const {id:apiId}=await service.ingest(scope,{id:'APITRANSCRIPT0001',jid,fromMe:false,at:new Date(),text:'',audio:{seconds:9}});
 const {id:otherId}=await service.ingest(scope,{id:'OTHERTRANSCRIPT01',jid:other,fromMe:false,at:new Date(),text:'',audio:{seconds:7}});
 await service.col('messages').updateOne({_id:localId,...scope},{$set:{payload:vault.seal({text:'Pedir dos kilos de pulpa',raw:null,transcribed:true,transcriptionProvider:'local'},localId)}});
 await service.col('messages').updateOne({_id:apiId,...scope},{$set:{payload:vault.seal({text:'Texto del proveedor API',raw:null,transcribed:true,transcriptionProvider:'api'},apiId)}});
 await service.col('messages').updateOne({_id:otherId,...scope},{$set:{payload:vault.seal({text:'Conversación distinta',raw:null,transcribed:true,transcriptionProvider:'local'},otherId)}});
 const result=await call('/messages?jid='+encodeURIComponent(jid)+'&transcripts='+encodeURIComponent('false_LOCALTRANSCRIPT01,false_APITRANSCRIPT0001,false_OTHERTRANSCRIPT01'));
 assert.equal(result.status,200);
 const local=result.data.messages.find(row=>row.waId==='LOCALTRANSCRIPT01');
 const api=result.data.messages.find(row=>row.waId==='APITRANSCRIPT0001');
 assert.equal(local.localTranscript,'Pedir dos kilos de pulpa');
 assert.equal(api.localTranscript,'Texto del proveedor API');
 assert.equal(result.data.messages.some(row=>row.waId==='OTHERTRANSCRIPT01'),false);
});

test('visible capture does not recreate a saved task when Baileys already stored the same message under a contact alias',async()=>{
 const canonical='123@lid',alias='5491234567890@s.whatsapp.net',at=new Date(Date.now()-20000),body='El cliente confirmó que ya quedó resuelto';
 await verifyPair(canonical,alias);
 const waId='BAILEYSMSG001';
 await service.ingest(scope,{id:waId,jid:canonical,fromMe:false,name:'Cliente',at,text:body,source:'baileys'});
 const existing=await service.col('messages').findOne({...scope,id:waId});
 await service.col('drafts').updateOne({_id:id},{$set:{jid:canonical,messageIds:[existing._id],state:'approved',hubspot:{state:'saved',ticketId:'ticket-123'}}});
 const result=await call('/messages/visible',{jid:alias,name:'Cliente',messages:[keyed(alias,waId,{at:at.toISOString(),text:body})]});
 assert.equal(result.status,200);assert.equal(result.data.accepted,0);
 assert.equal(await service.col('messages').countDocuments({...scope,jid:canonical}),1);
 const saved=await service.col('drafts').findOne({_id:id});assert.deepEqual(saved.messageIds,[existing._id]);assert.equal(saved.hubspot.ticketId,'ticket-123');
});
test('Baileys arriving after a visible capture confirms the exact message without a duplicate',async()=>{
 const jid='5491111222244@s.whatsapp.net',at=new Date(Date.now()-10000),body='La impresora ya quedó configurada';
 const waId='BAILEYSMSG002';
 const capture=await call('/messages/visible',{jid,name:'Contacto',messages:[keyed(jid,waId,{at:at.toISOString(),fromMe:true,text:body})]});
 assert.equal(capture.data.accepted,1);
 await service.ingest(scope,{id:waId,jid,fromMe:true,name:'Contacto',at:new Date(+at+25000),text:'La impresora ya quedó   configurada',source:'baileys'});
 assert.equal(await service.col('messages').countDocuments({...scope,jid}),1);
 const stored=await service.col('messages').findOne({...scope,jid});assert.equal(stored.id,waId);assert.equal(stored.source,'baileys');
});
test('unverified browser address-book batches cannot overwrite an agent binding',async()=>{
 await service.col('drafts').insertOne({_id:'e'.repeat(64),...scope,jid:'456@s.whatsapp.net',revision:1,state:'pending',fields:vault.seal(fields,'e'.repeat(64)),source:vault.seal(fields,'e'.repeat(64)+':source')});
 await verifyPair('123@lid','549123@s.whatsapp.net','Cliente original');
 const result=await call('/contacts',{contacts:[{jid:'123@lid',name:'Vane',aliases:['123@lid','456@s.whatsapp.net']},{jid:'456@s.whatsapp.net',name:'Gime',aliases:['123@lid']},{jid:'999@lid',name:'Ajeno',aliases:['999@lid']}]});
 assert.equal(result.status,200);assert.equal(result.data.saved,0);
 const index=(await call('/index')).data.chats;assert.equal(index.find(row=>row.jid==='123@lid').name,'Cliente original');assert.equal(index.find(row=>row.jid==='456@s.whatsapp.net').name,'');
 assert.deepEqual(index.find(row=>row.jid==='123@lid').aliases,['123@lid','549123@s.whatsapp.net']);
 assert.equal(await service.col('contacts').countDocuments({jid:'999@lid'}),0);
});
test('message selection creates a draft when the chat has no pending task and is idempotent',async()=>{
 await service.col('drafts').deleteMany({});
 await service.ingest(scope,{id:'KNOWNMSG0001',jid:'123@lid',fromMe:false,name:'Vane',at:new Date('2026-09-10T10:00:00Z'),text:'Necesito configurar una impresora'});
 let result=await call('/messages/assign',{jid:'123@lid',messageIds:['KNOWNMSG0001'],destination:'new'});
 assert.equal(result.status,200);assert.equal(result.data.created,true);const draftId=result.data.draftId;
 result=await call('/messages/assign',{jid:'123@lid',messageIds:['KNOWNMSG0001'],destination:draftId});
 assert.equal(result.status,200);assert.equal(result.data.assigned,0);assert.equal(await service.col('drafts').countDocuments({jid:'123@lid'}),1);
 const overview=(await call('/messages?jid=123%40lid')).data;assert.equal(overview.messages[0].assignments[0].draftId,draftId);assert.equal(overview.messages[0].assignments[0].status,'pending');
});
test('message assignments are visible and selectable through a verified reciprocal WhatsApp contact alias',async()=>{
 await verifyPair('123@lid','549123@s.whatsapp.net','Vane');
 await service.ingest(scope,{id:'ALIASMESSAGE1',jid:'549123@s.whatsapp.net',fromMe:false,name:'Vane',at:new Date('2026-09-10T10:00:00Z'),text:'Necesito configurar una impresora'});
 const stored=await service.col('messages').findOne({...scope,id:'ALIASMESSAGE1'});
 await service.col('drafts').updateOne({_id:id},{$set:{messageIds:[stored._id]}});
 const overview=(await call('/messages?jid=549123%40s.whatsapp.net')).data;
 assert.equal(overview.tasks.length,1);assert.equal(overview.messages[0].assignments[0].draftId,id);
 const result=await call('/messages/assign',{jid:'549123@s.whatsapp.net',messageIds:['ALIASMESSAGE1'],destination:id});
 assert.equal(result.status,200);assert.equal(result.data.assigned,0);
});
test('message selection appends to one chosen task and preserves manual edits',async()=>{
 await service.ingest(scope,{id:'KNOWNMSG0002',jid:'123@lid',fromMe:false,name:'Vane',at:new Date('2026-09-10T11:00:00Z'),text:'También debe imprimir por TSPrint'});
 await service.col('drafts').updateOne({_id:id},{$set:{events:[{action:'edited'}],fields:vault.seal({...fields,subject:'Título escrito por el usuario',description:'Detalle manual'},id),messageIds:[]}});
 const result=await call('/messages/assign',{jid:'123@lid',messageIds:['KNOWNMSG0002'],destination:id});assert.equal(result.status,200);assert.equal(result.data.assigned,1);
 const row=await service.col('drafts').findOne({_id:id}),saved=vault.open(row.fields,id);assert.equal(saved.subject,'Título escrito por el usuario');assert.match(saved.description,/Detalle manual/);assert.match(saved.description,/Actualización:/);assert.equal(row.events.at(-1).action,'messages_assigned_existing');
});
test('multiple pending tasks require an explicit destination and reassignment is audited',async()=>{
 const other='f'.repeat(64);
 const previous=await service.ingest(scope,{id:'EARLIERMSG003',jid:'123@lid',fromMe:false,source:'baileys',at:new Date('2026-09-10T11:30:00Z'),text:'Revisar los permisos de acceso'});
 await service.col('drafts').insertOne({_id:other,...scope,jid:'123@lid',revision:1,state:'pending',messageIds:[previous.id],fields:vault.seal({...fields,subject:'Segunda tarea'},other),source:vault.seal(fields,other+':source'),events:[{action:'generated'}]});
 await service.ingest(scope,{id:'KNOWNMSG0003',jid:'123@lid',fromMe:false,name:'Vane',at:new Date('2026-09-10T12:00:00Z'),text:'Revisar el servidor'});
 assert.equal((await call('/messages/assign',{jid:'123@lid',messageIds:['KNOWNMSG0003'],destination:''})).status,404);
 let result=await call('/messages/assign',{jid:'123@lid',messageIds:['KNOWNMSG0003'],destination:id});assert.equal(result.status,200);
 result=await call('/messages/assign',{jid:'123@lid',messageIds:['KNOWNMSG0003'],destination:other});assert.equal(result.data.error,'message_already_assigned');
 result=await call('/messages/assign',{jid:'123@lid',messageIds:['KNOWNMSG0003'],destination:other,reassign:true});assert.equal(result.status,200);
 assert.equal((await service.col('drafts').findOne({_id:id})).messageIds.includes((await service.col('messages').findOne({id:'KNOWNMSG0003'}))._id),false);
 assert.equal((await service.col('drafts').findOne({_id:id})).events.at(-1).action,'messages_reassigned_out');
 assert.equal((await call('/index')).data.chats[0].count,1);
 assert.equal((await call('/drafts/'+id)).data.error,'draft_chat_identity_unverified');
});
test('a saved HubSpot ticket requires an explicit follow-up action and stays visible in message status',async()=>{
 await service.col('drafts').updateOne({_id:id},{$set:{hubspot:{state:'saved',ticketId:'hs-77',portalId:'123',companyId:'',contactId:''},state:'approved',messageIds:[]}});
 await service.ingest(scope,{id:'KNOWNMSG0004',jid:'123@lid',fromMe:true,name:'',at:new Date('2026-09-10T13:00:00Z'),text:'Se realizó una nueva prueba'});
 let result=await call('/messages/assign',{jid:'123@lid',messageIds:['KNOWNMSG0004'],destination:id});assert.equal(result.data.error,'saved_ticket_action_required');
 result=await call('/messages/assign',{jid:'123@lid',messageIds:['KNOWNMSG0004'],destination:id,existingAction:'followup'});assert.equal(result.status,200);assert.equal(result.data.savedTicket,true);
 const overview=(await call('/messages?jid=123%40lid')).data;assert.equal(overview.messages.find(row=>row.waId==='KNOWNMSG0004').assignments[0].status,'pending');assert.equal(overview.tasks.find(task=>task.id===id).ticketId,'hs-77');
 const index=(await call('/index')).data;assert.equal(index.chats[0].jid,'123@lid');assert.equal(index.knownChats[0].jid,'123@lid');
 result=await call('/drafts/'+id+'/reconcile',{revision:2,fields:vault.open((await service.col('drafts').findOne({_id:id})).fields,id)});assert.equal(result.status,200);
 result=await call('/drafts/'+id+'/publish',{revision:4,mapping});assert.equal(result.status,200,JSON.stringify(result.data));assert.equal(writes[0].ticketId,'hs-77');assert.match(writes[0].payload.properties.content,/Descripción anterior/);assert.match(writes[0].payload.properties.content,/Seguimiento desde WhatsApp/);
});
test('publish creates once and subsequent explicit saves update the same HubSpot ticket',async()=>{
 let result=await call('/drafts/'+id+'/publish',{revision:1,mapping});assert.equal(result.status,200);assert.equal(result.data.ticketId,'99');
 assert.equal((await service.col('settings').findOne(scope)).hubspotOwnerId,'owner-1');
 assert.equal((await call('/hubspot')).data.preferredOwnerId,'owner-1');
 assert.equal((await call('/drafts/'+id+'/publish',{revision:1,mapping})).status,409);
 result=await call('/drafts/'+id+'/save',{revision:2,fields:{description:'Ampliado'}});assert.equal(result.status,200);
 result=await call('/drafts/'+id+'/publish',{revision:3,mapping});assert.equal(result.status,200);assert.equal(writes.length,2);assert.equal(writes[0].ticketId,undefined);assert.equal(writes[1].ticketId,'99');assert.match(writes[1].payload.properties.content,/Ampliado/);assert.match(writes[1].payload.properties.content,/Contacto WhatsApp/);
});
test('a similar open company ticket is linked without creating a duplicate',async()=>{
 remote.findSimilarOpenTicket=async()=>({id:'existing-42',properties:{subject:'Consulta de stock'}});
 const result=await call('/drafts/'+id+'/publish',{revision:1,mapping});
 assert.equal(result.status,200);assert.equal(result.data.ticketId,'existing-42');assert.equal(result.data.matched,true);assert.equal(writes.length,0);
 assert.equal((await call('/index')).data.chats.length,0);
 const row=await service.col('drafts').findOne({_id:id});assert.equal(row.hubspot.method,'matched_existing');
});
test('the extension incorporates newly analyzed messages before publishing',async()=>{
 const latest={...fields,subject:'Configurar impresora con TSPrint',description:'Se debe configurar TSPrint como impresora predeterminada.'};
 await service.col('drafts').updateOne({_id:id},{$set:{sourceChanged:true,reconciliationRequired:true,state:'needs_review',source:vault.seal(latest,id+':source')}});
 let result=await call('/drafts/'+id+'/publish',{revision:1,mapping});assert.equal(result.data.error,'source_reconciliation_required');
 result=await call('/drafts/'+id+'/reconcile',{revision:1,fields});
 assert.equal(result.status,200);assert.equal(result.data.revision,3);assert.equal(result.data.fields.subject,latest.subject);
 result=await call('/drafts/'+id+'/publish',{revision:3,mapping});assert.equal(result.status,200,JSON.stringify(result.data));assert.equal(writes[0].payload.properties.subject,latest.subject);assert.match(writes[0].payload.properties.content,/configurar TSPrint/);
});
test('a changed source displays its current task title instead of the stale draft title',async()=>{
 const latest={...fields,subject:'Configurar impresión de comandas',description:'Conversación original',summaryDescription:'Se debe corregir la impresión de comandas.'};
 await service.col('drafts').updateOne({_id:id},{$set:{sourceChanged:true,source:vault.seal(latest,id+':source')}});
 const detail=(await call('/drafts/'+id)).data;assert.equal(detail.fields.subject,latest.subject);assert.equal(detail.source.summaryDescription,latest.summaryDescription);
});
test('opening a changed draft regenerates a stale source title from its assigned messages',async()=>{
 service.titleAnalyzer={run:async()=>({subject:'Corregir importes cobrados con tarjeta',description:'La clienta consulta diferencias en importes y recargos de pagos con tarjeta.',model:'fixture',inputTokens:12,outputTokens:7,totalTokens:19})};
 const ingested=await service.ingest(scope,{id:'wa-title',jid:'123@lid',fromMe:false,name:'Esther',at:new Date('2026-09-10T14:00:00Z'),text:'Me sigue apareciendo una diferencia en centavos con tarjeta'});
 await service.col('drafts').updateOne({_id:id},{$set:{messageIds:[ingested.id],sourceChanged:true,source:vault.seal({...fields,subject:'Título viejo de notebook'},id+':source')}});
 const detail=(await call('/drafts/'+id)).data;assert.equal(detail.fields.subject,'Corregir importes cobrados con tarjeta');assert.equal(detail.source.summaryDescription,'La clienta consulta diferencias en importes y recargos de pagos con tarjeta.');
 assert.equal(await db.collection('ai_token_usage_log').countDocuments({'meta.source':'extension_changed_source'}),1);
 await call('/drafts/'+id);
 assert.equal(await db.collection('ai_token_usage_log').countDocuments(),1);
});
test('opening a current generated summary never calls AI or changes its revision',async()=>{
 let calls=0;service.titleAnalyzer={run:async()=>{calls++;throw Error('unexpected AI call');}};
 const evidence=await service.ingest(scope,{id:'CURRENTMSG001',jid:'123@lid',fromMe:false,source:'baileys',at:new Date('2026-09-10T14:00:00Z'),text:'¿Se puede revisar el saldo de stock?'});
 await service.col('drafts').updateOne({_id:id},{$set:{messageIds:[evidence.id],analyzerVersion:require('../src/support/core').ANALYZER_VERSION,events:[{action:'generated'}]}});
 const first=await call('/drafts/'+id),second=await call('/drafts/'+id);
 assert.equal(first.data.revision,1);assert.equal(second.data.revision,1);assert.equal(calls,0);
});
test('in-flight delivery blocks duplicate publishing and editing; uncertain outcomes cannot create again',async()=>{
 let release, started;const entered=new Promise(resolve=>started=resolve);remote.save=async()=>{started();await new Promise(resolve=>release=resolve);throw Error('network_timeout');};
 const first=call('/drafts/'+id+'/publish',{revision:1,mapping});await entered;
 assert.equal((await call('/drafts/'+id+'/publish',{revision:1,mapping})).status,409);
 assert.equal((await call('/drafts/'+id+'/save',{revision:1,fields:{subject:'race'}})).status,409);
 release();assert.equal((await first).data.error,'hubspot_delivery_unconfirmed');
 assert.equal((await call('/drafts/'+id+'/publish',{revision:1,mapping})).status,409);
});
test('confirmed rejection can retry and connection secrets remain backend-managed',async()=>{
 remote.save=async()=>{const e=Error('rejected');e.remoteStatus=400;throw e;};
 assert.equal((await call('/drafts/'+id+'/publish',{revision:1,mapping})).data.error,'hubspot_request_failed');
 assert.equal((await service.col('drafts').findOne({_id:id})).hubspot.state,'failed');
 assert.equal((await call('/hubspot/connect',{token:'private-token'})).status,410);
 const result=await call('/hubspot/connect',{token:'private-token'},{'test-role':'admin'});assert.equal(result.status,410);assert.ok(!JSON.stringify(result).includes('private-token'));
});
test('HubSpot transport uses POST for new tickets, PATCH for existing tickets and preserves rejection status',async()=>{
 const calls=[];const contract=new HubSpotContract('test',async(url,options)=>{calls.push({url,options});return{ok:true,json:async()=>({id:'99'})};});
 await contract.save({properties:{subject:'A'},associations:[]});await contract.save({properties:{subject:'B'},associations:[]},'99');
 assert.equal(calls[0].options.method,'POST');assert.equal(calls[1].options.method,'PATCH');assert.equal(calls[1].url,'https://api.hubapi.com/crm/v3/objects/tickets/99');assert.equal(JSON.parse(calls[1].options.body).associations,undefined);
 await assert.rejects(()=>new HubSpotContract('test',async()=>({ok:false,status:403})).save({properties:{}}),e=>e.remoteStatus===403&&e.code==='hubspot_tickets_forbidden');
});
test('HubSpot preflight does not require account-info or an unused contact search',async()=>{
 const calls=[];
 const contract=new HubSpotContract('test',async(url,options)=>{
  calls.push(url);
  if(url.includes('/properties/tickets')) return {ok:true,json:async()=>({results:metadata.properties})};
  if(url.includes('/pipelines/tickets')) return {ok:true,json:async()=>({results:metadata.pipelines})};
  if(url.includes('/associations/tickets/companies/labels')) return {ok:true,json:async()=>({results:[]})};
  if(url.includes('/associations/tickets/contacts/labels')) return {ok:true,json:async()=>({results:[]})};
  if(url.includes('/owners')) return {ok:true,json:async()=>({results:metadata.owners})};
  if(url.includes('/objects/companies/search')) return {ok:true,json:async()=>({results:[]})};
  return {ok:false,status:403,json:async()=>({})};
 });
 const checked=await contract.preflight();assert.equal(checked.portalId,null);
 assert.equal(calls.some(url=>url.includes('/account-info/')),false);
 assert.equal(calls.some(url=>url.includes('/objects/contacts/search')),false);
});
test('a configured owner id avoids the owners API while retaining ticket ownership',async()=>{
 const calls=[];
 const contract=new HubSpotContract('test',async(url)=>{
  calls.push(url);
  if(url.includes('/properties/tickets')) return {ok:true,json:async()=>({results:metadata.properties})};
  if(url.includes('/pipelines/tickets')) return {ok:true,json:async()=>({results:metadata.pipelines})};
  if(url.includes('/associations/')) return {ok:true,json:async()=>({results:[]})};
  if(url.includes('/objects/companies/search')) return {ok:true,json:async()=>({results:[]})};
  return {ok:false,status:403,json:async()=>({})};
 });
 const checked=await contract.preflight('owner-fixed');
 assert.equal(checked.metadata.owners[0].id,'owner-fixed');
 assert.equal(calls.some(url=>url.includes('/owners')),false);
});
test('an owned reference ticket resolves the reusable HubSpot owner id',async()=>{
 const calls=[];
 const contract=new HubSpotContract('test',async(url)=>{calls.push(url);return {ok:true,json:async()=>({properties:{hubspot_owner_id:'owner-alejandro'}})};});
 assert.equal(await contract.ownerFromTicket('48433472163'),'owner-alejandro');
 assert.match(calls[0],/\/crm\/v3\/objects\/tickets\/48433472163\?properties=hubspot_owner_id$/);
});
test('contact matching handles aliases and refuses ambiguous equal names',()=>{
 const chats=[{jid:'1@lid',aliases:['5491@s.whatsapp.net'],name:'Juan',count:2},{jid:'2@lid',name:'Juan',count:1}];
 assert.equal(matchContact(chats,{name:'Juan'}),null);assert.equal(matchContact(chats,{jid:'5491@s.whatsapp.net',name:'Juan'}).count,2);
 assert.equal(matchContact(chats,{name:'Juana'}),null);assert.equal(matchContact(chats.slice(0,1),{name:' JUAN '}).jid,'1@lid');
 assert.equal(matchContact(chats,{jid:'999@lid',name:'Juan'}),null);
 assert.equal(matchContact([{jid:'5493415551234@s.whatsapp.net',count:1}],{name:'+54 9 341 555-1234'}).count,1);
});
test('WhatsApp contact reader exports only names and normalized identifiers from its contact store',async()=>{
 const vm=require('node:vm'),fs=require('node:fs');const messages=[];
 const rows=[{id:'123@lid',phoneNumber:'549123@c.us',name:'Vane',privateField:'never-copy'},{id:'456@lid',shortName:'Gime'},{id:'group@g.us',name:'Grupo'}];let position=0;
 const store={openCursor(){const request={};queueMicrotask(function next(){const value=rows[position++];request.result=value?{value,continue:()=>queueMicrotask(next)}:null;request.onsuccess();});return request;}};
 const db={objectStoreNames:{contains:name=>name==='contact'},transaction:()=>({objectStore:()=>store}),close(){}};
 const indexedDB={databases:async()=>[{name:'model-storage'}],open(){const request={result:db};queueMicrotask(()=>request.onsuccess());return request;}};
 let listener; const page={postMessage:(value,target)=>messages.push({value,target}),addEventListener:(_type,callback)=>{listener=callback;}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../extensions/whatsapp-support/contacts-main.js'),'utf8'),{indexedDB,location:{origin:'https://web.whatsapp.com'},window:page,queueMicrotask});
 await new Promise(resolve=>setTimeout(resolve,20));const contacts=messages.flatMap(message=>message.value.contacts||[]);
 assert.deepEqual(JSON.parse(JSON.stringify(contacts)),[{name:'Vane',aliases:['123@lid','549123@s.whatsapp.net']},{name:'Gime',aliases:['456@lid']}]);assert.ok(!JSON.stringify(messages).includes('never-copy'));assert.ok(messages.at(-1).value.complete);
 messages.length=0; listener({source:page,origin:'https://web.whatsapp.com',data:{source:'asisto-whatsapp-contacts-v1',request:true}});
 assert.equal(messages[0].value.contacts[0].name,'Vane');
});
test('WhatsApp contact reader merges direct chat identities and LID aliases from model-storage',async()=>{
 const vm=require('node:vm'),fs=require('node:fs');const messages=[],requestedModules=[];
 const stores={
  contact:[{id:{$1:'111@lid'},phoneNumber:{$1:'5499111111111@c.us'},name:'Transcur Conrado',privateField:'never-copy'}],
  chat:[{id:{$1:'111@lid'},formattedTitle:'Transcur Conrado'},{id:{$1:'222@s.whatsapp.net'},name:'Vane'},{id:{$1:'123-456@g.us'},subject:'Grupo ALSO'}],
 };
 const db={objectStoreNames:{contains:name=>Object.hasOwn(stores,name)},transaction:name=>({objectStore:()=>({openCursor(){let position=0;const rows=stores[name];const request={};queueMicrotask(function next(){const value=rows[position++];request.result=value?{value,continue:()=>queueMicrotask(next)}:null;request.onsuccess();});return request;}})}),close(){}};
 const indexedDB={databases:async()=>[{name:'model-storage'}],open(){const request={result:db};queueMicrotask(()=>request.onsuccess());return request;}};
 const page={require:name=>{requestedModules.push(name);return null;},postMessage:(value,target)=>messages.push({value,target}),addEventListener(){}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../extensions/whatsapp-support/contacts-main.js'),'utf8'),{indexedDB,location:{origin:'https://web.whatsapp.com'},window:page});
 await new Promise(resolve=>setTimeout(resolve,20));
 const contacts=messages.flatMap(message=>message.value.contacts||[]);
 assert.deepEqual(JSON.parse(JSON.stringify(contacts)),[
  {name:'Transcur Conrado',aliases:['111@lid','5499111111111@s.whatsapp.net']},
  {name:'Vane',aliases:['222@s.whatsapp.net']},
  {name:'Grupo ALSO',aliases:['123-456@g.us']},
 ]);
 assert.deepEqual(requestedModules,[],'automatic contact marks do not query version-specific WhatsApp modules');
 assert.ok(!JSON.stringify(messages).includes('never-copy'));assert.ok(messages.at(-1).value.complete);
});
test('WhatsApp directory retries until model-storage is ready and does not mark a partial directory complete',async()=>{
 const vm=require('node:vm'),fs=require('node:fs');const messages=[];let available=false,timer;
 const rows=[{id:{$1:'333@lid'},phoneNumber:{$1:'5499333333333@c.us'},name:'Tra Hughes'}];
 const store={openCursor(){let position=0;const request={};queueMicrotask(function next(){const value=rows[position++];request.result=value?{value,continue:()=>queueMicrotask(next)}:null;request.onsuccess();});return request;}};
 const db={objectStoreNames:{contains:name=>name==='contact'},transaction:()=>({objectStore:()=>store}),close(){}};
 const indexedDB={databases:async()=>available?[{name:'model-storage'}]:[],open(){const request={result:db};queueMicrotask(()=>request.onsuccess());return request;}};
 const page={postMessage:(value,target)=>messages.push({value,target}),addEventListener(){},setTimeout:callback=>{timer=callback;return 1;},clearTimeout(){}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../extensions/whatsapp-support/contacts-main.js'),'utf8'),{indexedDB,location:{origin:'https://web.whatsapp.com'},window:page});
 await new Promise(resolve=>setTimeout(resolve,20));
 assert.equal(messages.some(message=>message.value.complete),false,'do not complete before WhatsApp has loaded its address book');
 assert.equal(typeof timer,'function');available=true;await timer();await new Promise(resolve=>setTimeout(resolve,20));
 const contacts=messages.flatMap(message=>message.value.contacts||[]);
 assert.deepEqual(JSON.parse(JSON.stringify(contacts)),[{name:'Tra Hughes',aliases:['333@lid','5499333333333@s.whatsapp.net']}]);
 assert.equal(messages.at(-1).value.complete,true);
});
test('explicit selection imports missing keyed readable messages once and preserves stored evidence', async () => {
 const jid = '123@s.whatsapp.net';
 const input = { jid, destination: 'new', messageIds: ['SELECTIONTXT1', 'SELECTIONCAP1'], selectedMessages: [
   keyed(jid,'SELECTIONTXT1',{at:'2026-09-14T14:31:00Z',text:'Buenos días'}),
   keyed(jid,'SELECTIONCAP1',{at:'2026-09-14T14:33:00Z',text:'Esta factura figura en julio pero el período difiere en ingreso de comprobantes'}),
 ] };
 const first = await service.assignMessages(scope, input);
 const row = await service.col('drafts').findOne({ _id: first.draftId });
 assert.equal(row.messageIds.length, 2);
 assert.match(vault.open(row.fields, row._id).description, /factura/);
 assert.equal(await service.col('messages').countDocuments({ ...scope, historical: true }), 2);
 const again = await service.assignMessages(scope, { ...input, destination: first.draftId, selectedMessages: input.selectedMessages.map(m => ({ ...m, text: 'incorrect replacement' })) });
 assert.equal(again.assigned, 0);
 const stored = await service.col('messages').findOne({ ...scope, id: 'SELECTIONCAP1' });
 assert.match(vault.open(stored.payload, stored._id).text, /factura/);
 assert.equal(await service.col('drafts').countDocuments({ _id: first.draftId }), 1);
});

test('missing selection cannot import another contact or silently omit unreadable messages', async () => {
 const input = { jid: '123@s.whatsapp.net', destination: 'new', messageIds: ['MISSINGMSG01'], selectedMessages: [keyed('999@s.whatsapp.net','MISSINGMSG01',{at:'2026-09-14T14:31:00Z',text:'Private other contact'})] };
 await assert.rejects(service.assignMessages(scope, input), /message_chat_identity_unverified/);
 await assert.rejects(service.assignMessages(scope, { ...input, selectedMessages: [keyed(input.jid,'MISSINGMSG01',{at:'2026-09-14T14:31:00Z',text:''})] }), /message_chat_identity_unverified/);
 assert.equal(await service.col('messages').countDocuments(scope), 0);
});
test('an exact keyed manual selection without a visible date imports at server receipt', async () => {
 const jid = '123@lid', id = 'MEDIAKEY0001';
 const result = await service.assignMessages(scope, { jid, destination: 'new', messageIds: [id], selectedMessages: [keyed(jid,id,{observedAt:true,at:'2099-01-01T00:00:00Z',text:'Contexto comprobado del mensaje'})] });
 assert.ok(result.draftId);
 const row = await service.col('messages').findOne({ ...scope, id });
 assert.ok(row);
 assert.ok(row.at < new Date('2099-01-01T00:00:00Z'));
 assert.match(vault.open(row.payload, row._id).text, /Contexto comprobado/);
});

test('extension always selects the local agent account and never falls back to a browser login', async () => {
 const vm = require('node:vm'), fs = require('node:fs');
 const listeners = [], calls = []; let available = true;
 const chrome = { runtime: { id: extensionId, getURL: p => 'chrome-extension://' + extensionId + '/' + p, onMessage: { addListener: fn => listeners.push(fn) } }, action: { onClicked: { addListener() {} } } };
 vm.runInNewContext(fs.readFileSync(require.resolve('../extensions/whatsapp-support/background.js'), 'utf8'), { chrome, AbortSignal, fetch: async (url, options) => {
   calls.push({ url, options });
   if (url.includes('127.0.0.1')) return { ok: available, status: available ? 200 : 401, headers: { get: () => 'application/json' }, json: async () => ({ token: 'A'.repeat(43) }) };
   return { ok: true, headers: { get: () => 'application/json' }, json: async () => options.credentials === 'omit' && options.headers.Authorization ? { tenantId: 'ALSO', userId: 'agent-user' } : { tenantId: 'CARICO', userId: 'browser-user' } };
 } });
 const send = () => new Promise(resolve => listeners[0]({ action: 'SESSION' }, { id: extensionId, url: chrome.runtime.getURL('panel.html') }, resolve));
 assert.equal((await send()).data.tenantId, 'ALSO');
 assert.match(calls[0].url, /127\.0\.0\.1/);
 calls.length = 0; available = false;
 assert.equal((await send()).error, 'pc_approval_required');
 assert.equal(calls.length, 1, 'no remote browser-account fallback');
});
test('simultaneous panel requests retain their own agent token while one local login waits', async () => {
 const vm = require('node:vm'), fs = require('node:fs');
 const listeners = [], calls = [], held = []; let localCalls = 0;
 const chrome = { runtime: { id: extensionId, getURL: p => 'chrome-extension://' + extensionId + '/' + p, onMessage: { addListener: fn => listeners.push(fn) } }, tabs:{sendMessage:async()=>({ownJid:'5491111111111@s.whatsapp.net'})}, action: { onClicked: { addListener() {} } }, sidePanel: { setOptions: async () => {} } };
 const json = value => ({ ok: true, headers: { get: () => 'application/json' }, json: async () => value });
 vm.runInNewContext(fs.readFileSync(require.resolve('../extensions/whatsapp-support/background.js'), 'utf8'), { chrome, AbortSignal, fetch: (url, options) => {
   if (url.includes('127.0.0.1')) { localCalls++; return localCalls === 2 ? new Promise(resolve => held.push(() => resolve(json({ token: 'B'.repeat(43) })))) : Promise.resolve(json({ token: 'A'.repeat(43) })); }
   calls.push({ url, options }); return Promise.resolve(json(url.endsWith('/session') ? { ...scope, csrf: 'private-grant' } : { chats: [] }));
 } });
 const sender = { id: extensionId, url: chrome.runtime.getURL('panel.html') };
 const send = action => new Promise(resolve => listeners[0]({ action, tabId:7 }, sender, resolve));
 const first = send('INDEX');
 while (!calls.some(call => call.url.endsWith('/session'))) await new Promise(resolve => setImmediate(resolve));
 const second = send('SESSION');
 while (localCalls < 2) await new Promise(resolve => setImmediate(resolve));
 assert.ok((await first).data);
 assert.equal(calls.find(call => call.url.endsWith('/index')).options.headers.Authorization, 'Bearer ' + 'A'.repeat(43));
 held[0](); assert.ok((await second).data);
});

test('background restricts WhatsApp messages, exposes the active chat and forces panel refreshes',async()=>{
 const vm=require('node:vm'),fs=require('node:fs');const listeners=[];let action;const calls=[],opened=[],selections=[],sessionStore={};let now=100;
 const context={owner:scope.tenantId+':'+scope.userId,jid:'123@lid',name:'Juan',contextEpoch:100};
 const chrome={runtime:{id:extensionId,getURL:p=>'chrome-extension://'+extensionId+'/'+p,onMessage:{addListener:fn=>listeners.push(fn)}},tabs:{sendMessage:async (_tab,msg)=>({ownJid:'5491111111111@s.whatsapp.net',active:msg.action==='VERIFY_CHAT_CONTEXT'&&msg.jid===context.jid})},sidePanel:{setOptions:async()=>{},open:args=>{opened.push(args);return Promise.resolve();}},storage:{session:{set:async value=>{selections.push(value);Object.assign(sessionStore,value);},get:async key=>({[key]:sessionStore[key]})}},action:{onClicked:{addListener:fn=>action=fn}}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../extensions/whatsapp-support/background.js'),'utf8'),{chrome,AbortSignal,Date:{now:()=>++now},fetch:async(url,options)=>{calls.push({url,options});return{ok:true,headers:{get:()=> 'application/json'},json:async()=>url.includes('127.0.0.1')?{token:'A'.repeat(43)}:url.endsWith('/session')?{...scope,csrf:'private-grant'}:{chats:[]}};}});
 const listener=(message,sender,reply)=>{for(const candidate of listeners){const handled=candidate(message,sender,reply);if(handled)return handled;}return false;};
 assert.equal(opened.length,0);const sender={id:extensionId,url:'https://web.whatsapp.com/',tab:{id:7}};
 assert.equal(listener({action:'PUBLISH',id},sender,()=>{}),false);assert.equal(calls.length,0);
 const index=await new Promise(resolve=>listener({action:'INDEX'},sender,resolve));assert.ok(!JSON.stringify(index).includes('private-grant'));
 await new Promise(resolve=>listener({action:'SET_CONTEXT',...context},sender,resolve));assert.equal(selections[0]['selection-7'].jid,'123@lid');assert.equal(selections[0]['selection-7'].refreshAt,101);
 const unchanged=await new Promise(resolve=>listener({action:'SET_CONTEXT',...context},sender,resolve));assert.equal(unchanged.unchanged,true);assert.equal(selections.length,1);
 const forced=await new Promise(resolve=>listener({action:'SET_CONTEXT',...context,draftId:'draft-new',refresh:true},sender,resolve));assert.equal(forced.unchanged,false);assert.equal(selections.at(-1)['selection-7'].draftId,'draft-new');
 const active=await new Promise(resolve=>listener({action:'ACTIVE_CONTEXT'},sender,resolve));assert.equal(active.data.jid,'123@lid');
 await new Promise(resolve=>listener({action:'OPEN',...context},sender,resolve));assert.equal(opened[0].tabId,7);assert.equal(selections.at(-1)['selection-7'].refreshAt,103);
 await new Promise(resolve=>listener({action:'SAVE',...context,tabId:7,id,revision:1,fields:{}},{id:extensionId,url:chrome.runtime.getURL('panel.html')},resolve));
 const save=calls.at(-1);assert.equal(save.options.headers['X-Asisto-Extension'],'private-grant');assert.equal(save.options.credentials,'omit');assert.equal(save.options.headers.Authorization,'Bearer '+'A'.repeat(43));assert.match(save.url,/^https:\/\/asistobot\.com\.ar\/api\/support\/extension\//);
 assert.equal(typeof action,'function');
});

 test('WhatsApp QR is scoped, expires and reconnect never resets active credentials', async () => {
   const sid = scopedId(scope, 'session');
   await service.col('sessions').insertOne({_id:sid,...scope,state:'qr',desired:'connected',qr:vault.seal('test-qr',sid+':qr'),qrExpiresAt:new Date(Date.now()+45000)});
   const visible=await call('/whatsapp/session'); assert.equal(visible.status,200); assert.match(visible.data.qr,/^data:image\/png;base64,/);
   const other=await call('/whatsapp/session',null,{'test-tenant':'OTHER'}); assert.equal(other.data.qr,null);
   await service.col('sessions').updateOne({_id:sid},{$set:{qrExpiresAt:new Date(0)}});
   assert.equal((await call('/whatsapp/session')).data.qr,null);
   await service.col('sessions').updateOne({_id:sid},{$set:{state:'connected',desired:'connected'}});
   const before=await service.col('sessions').findOne({_id:sid});
   await call('/whatsapp/session',{}); assert.deepEqual(await service.col('sessions').findOne({_id:sid}),before);
   await service.col('sessions').updateOne({_id:sid},{$set:{state:'logged_out',desired:'disconnected'}});
   assert.equal((await call('/whatsapp/session',{})).data.state,'queued');
   assert.deepEqual(writes,[]);
 });

async function seedFollowup() {
 const target='e'.repeat(64);
 await service.col('messages').insertMany(['old-message','new-audio','new-text'].map(messageId=>({
   _id:messageId,...scope,jid:'123@lid',id:messageId,fromMe:false,at:new Date(),source:'baileys',
   payload:vault.seal({text:'Evidencia de la misma conversación'},messageId),
 })));
 await service.col('drafts').insertOne({_id:target,...scope,jid:'123@lid',revision:4,mode:'approval',state:'approved',messageIds:['old-message'],hubspot:{state:'saved',ticketId:'777',portalId:'123',companyId:'',contactId:''},fields:vault.seal({...fields,subject:'Instalación original'},target),source:vault.seal(fields,target+':source')});
 await service.col('drafts').updateOne({_id:id},{$set:{suggestedFollowupIds:[target],messageIds:['new-audio','new-text']}});
 return target;
}
test('followup resolution keeps every message and original ticket, appends content with PATCH',async()=>{
 const target=await seedFollowup(); const before=await service.col('drafts').findOne({_id:target});
 assert.equal((await call('/drafts/'+id+'/publish',{revision:1,mapping})).status,409);
 const detail=(await call('/drafts/'+id)).data; assert.equal(detail.suggestedFollowups[0].subject,'Instalación original');
 assert.equal((await call('/drafts/'+id+'/save',{revision:1,fields:{description:'Edición del operador'}})).status,200);
 let result=await call('/drafts/'+id+'/resolve-followup',{revision:2,choice:'existing',targetId:target});assert.equal(result.status,200);
 let row=await service.col('drafts').findOne({_id:id});assert.deepEqual(row.messageIds,['new-audio','new-text']);assert.equal(row.hubspot.ticketId,'777');assert.equal(row.suggestedFollowupIds,undefined);assert.equal(vault.open(row.fields,id).description,'Edición del operador');
 remote.ticket=async()=>({properties:{subject:'Título original HubSpot',content:'Historial anterior'}});
 result=await call('/drafts/'+id+'/publish',{revision:3,mapping});assert.equal(result.status,200,JSON.stringify(result.data));
 assert.equal(writes.length,1);assert.equal(writes[0].ticketId,'777');assert.match(writes[0].payload.properties.content,/Historial anterior[\s\S]*Edición del operador/);assert.equal(writes[0].payload.properties.subject,'Título original HubSpot');
 assert.deepEqual(await service.col('drafts').findOne({_id:target}),before);
 assert.equal((await call('/drafts/'+id+'/publish',{revision:3,mapping})).status,409);assert.equal(writes.length,1);
});
test('explicit other task creates new ticket even if similarity matcher would choose old ticket',async()=>{
 await seedFollowup();remote.findSimilarOpenTicket=async()=>{throw Error('must not auto-match explicit new task');};
 assert.equal((await call('/drafts/'+id+'/resolve-followup',{revision:1,choice:'new'})).status,200);
 const result=await call('/drafts/'+id+'/publish',{revision:2,mapping});assert.equal(result.status,200,JSON.stringify(result.data));assert.equal(writes.length,1);assert.equal(writes[0].ticketId,undefined);
 const row=await service.col('drafts').findOne({_id:id});assert.deepEqual(row.messageIds,['new-audio','new-text']);assert.equal(row.followupResolution.choice,'new');
});
test('followup resolution rejects stale revisions, foreign or unrelated target and uncertain delivery without changing evidence',async()=>{
 const target=await seedFollowup();const before=await service.col('drafts').findOne({_id:id});
 assert.equal((await call('/drafts/'+id+'/resolve-followup',{revision:0,choice:'new'})).status,409);
 assert.equal((await call('/drafts/'+id+'/resolve-followup',{revision:1,choice:'existing',targetId:'f'.repeat(64)})).status,409);
 assert.equal((await call('/drafts/'+id+'/resolve-followup',{revision:1,choice:'new'},{'test-user':'other'})).status,404);
 await service.col('drafts').updateOne({_id:target},{$set:{userId:'other'}});
 assert.equal((await call('/drafts/'+id+'/resolve-followup',{revision:1,choice:'existing',targetId:target})).status,409);
 assert.deepEqual(await service.col('drafts').findOne({_id:id}),before);
 await service.col('drafts').updateOne({_id:id},{$set:{'hubspot.state':'uncertain'}});
 assert.equal((await call('/drafts/'+id+'/resolve-followup',{revision:1,choice:'new'})).status,409);
});

for(const choice of ['new','existing']) test('legacy SAVE transport resolves '+choice+' without losing messages or edits',async()=>{
 const target=await seedFollowup();const before=await service.col('drafts').findOne({_id:id});
 const result=await call('/drafts/'+id+'/save',{revision:1,fields:{_followupResolution:{choice,targetId:target}}});
 assert.equal(result.status,200,JSON.stringify(result.data));const row=await service.col('drafts').findOne({_id:id});
 assert.deepEqual(row.messageIds,before.messageIds);assert.equal(vault.open(row.fields,id).description,vault.open(before.fields,id).description);assert.equal(row.followupResolution.choice,choice);assert.equal(row.suggestedFollowupIds,undefined);
 assert.equal((await call('/drafts/'+id+'/save',{revision:1,fields:{_followupResolution:{choice,targetId:target}}})).status,409);
});
test('legacy resolution transport rejects cross-user and mixed edits',async()=>{
 await seedFollowup();const before=await service.col('drafts').findOne({_id:id});
 assert.equal((await call('/drafts/'+id+'/save',{revision:1,fields:{_followupResolution:{choice:'new'}}},{'test-user':'other'})).status,404);
 assert.equal((await call('/drafts/'+id+'/save',{revision:1,fields:{subject:'lost?',_followupResolution:{choice:'new'}}})).status,400);
 assert.deepEqual(await service.col('drafts').findOne({_id:id}),before);
});
