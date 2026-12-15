// Asisto | Version: 5.00.267 | Fecha: 2026-09-29
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const express = require('express');
const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');

const { migrate } = require('../src/support/migration');
const { createVault } = require('../src/support/crypto');
const { SupportService } = require('../src/support/service');

const { createRouter, mountSupport } = require('../src/support/routes');
const { encryptedAuth, BaileysSessions, normalizeMessage } = require('../src/support/baileys');
const { scopedId, hash } = require('../src/support/core');
let mongo, connection, db, service, now;
const scope = { tenantId: 'tenant-a', userId: new ObjectId().toHexString() };
const other = { tenantId: 'tenant-a', userId: new ObjectId().toHexString() };
const foreign = { tenantId: 'tenant-b', userId: scope.userId };
const vault = createVault({ test: Buffer.alloc(32, 9).toString('base64') }, 'test');
before(async () => { mongo = await MongoMemoryServer.create(); connection = await new MongoClient(mongo.getUri()).connect(); db = connection.db('support_test'); });
after(async () => { await connection?.close(); await mongo?.stop(); });
beforeEach(async () => {
  await db.dropDatabase(); await migrate(db); now = new Date('2026-09-01T12:00:00Z');
  service = new SupportService(db, vault, { now: () => now });
  await db.collection('users').insertMany([scope, other].map(s => ({ _id: new ObjectId(s.userId), tenantId: s.tenantId, role: 'user', allowedPages: ['support'] })));
});
const message = (id, seconds = 0, extra = {}) => ({ id, jid: '123@s.whatsapp.net', at: new Date(Date.parse('2026-09-01T11:00:00Z') + seconds * 1000), text: 'Manager no imprime la factura', fromMe: false, name: 'Contacto', ...extra });
async function processMessages(messages, owner = scope) {
  for (const row of messages) await service.ingest(owner, row);
  now = new Date(+now + 180001);
  for (let i = 0; i < 10 && await service.runOne(); i++) { /* drain due work */ }
  return service.listDrafts(owner);
}

test('the same browser message ID in unrelated chats is held and cannot become task evidence', async () => {
  const first = '123@s.whatsapp.net', second = '456@lid', id = 'VISIBLENATIVE0001';
  const origin = await service.ingest(scope, message(id, 0, { jid: first, source: 'baileys', observedJid: first }));
  const otherChat = await service.ingest(scope, message(id, 0, { jid: second, source: 'whatsapp-web-visible', observedJid: second, sourceKey: `false_${second}_${id}` }));
  assert.equal(otherChat.ignored, true);
  const badId = scopedId(scope, 'message', second, id, false);
  await service.col('messages').insertOne({ _id: badId, ...scope, jid: second, id, source: 'whatsapp-web-visible',
    observedJid: second, sourceKey: `false_${second}_${id}`, fromMe: false, at: now, payload: vault.seal({ text: 'Texto de otra conversación' }, badId) });
  const draftId = 'b'.repeat(64), source = { subject: 'Borrador previo' };
  await service.col('drafts').insertOne({ _id: draftId, ...scope, jid: second, state: 'pending', revision: 1,
    messageIds: [badId], fields: vault.seal(source, draftId), source: vault.seal(source, draftId + ':source') });
  assert.deepEqual(await service.listDrafts(scope), []);
  await assert.rejects(service.evidence(scope, draftId), { code: 'draft_chat_identity_unverified' });
  await assert.rejects(service.editDraft(scope, draftId, 1, { subject: 'Guardar' }), { code: 'draft_chat_identity_unverified' });
  const [real] = await processMessages([message(id, 0, { jid: first, source: 'baileys', observedJid: first })]);
  assert.equal(real.jid, first);
  assert.deepEqual(real.messageIds, [origin.id]);
  assert.equal(await service.col('messages').countDocuments({ ...scope, id }), 2);
});

test('browser assignment requires the exact selected origin and direction even for stored evidence', async () => {
  const jid = '123@s.whatsapp.net', id = 'STOREDNATIVE0001';
  await service.ingest(scope, message(id, 0, { jid, source: 'baileys', observedJid: jid }));
  const request = { jid, messageIds: [id], destination: 'new' };
  for (const [source, fromMe] of [['456@lid', false], [jid, true]]) {
    await assert.rejects(service.assignMessages(scope, { ...request, selectedMessages: [
      { id, jid, sourceJid: source, fromMe, sourceKey: `${fromMe}_${source}_${id}` },
    ] }, { requireObservedSource: true }), { code: 'message_chat_identity_unverified' });
  }
  const result = await service.assignMessages(scope, { ...request, selectedMessages: [
    { id, jid, sourceJid: jid, fromMe: false, sourceKey: `false_${jid}_${id}` },
  ] }, { requireObservedSource: true });
  assert.equal(result.assigned, 1);
});

test('matching text and minute do not replace the original browser message ID', async () => {
  const jid = '123@s.whatsapp.net', first = 'VISIBLENATIVE0001', second = 'BAILEYSNATIVE002';
  await service.ingest(scope, message(first, 0, { jid, source: 'whatsapp-web-visible', observedJid: jid, sourceKey: `false_${jid}_${first}` }));
  await service.ingest(scope, message(second, 1, { jid, source: 'baileys', observedJid: jid }));
  assert.equal(await service.col('messages').countDocuments({ ...scope, jid }), 2);
  const result = await service.ingest(scope, message(first, 0, { jid, source: 'baileys', observedJid: jid }));
  assert.equal(result.reconciled, true);
  const original = await service.col('messages').findOne({ ...scope, jid, id: first });
  assert.equal(original.source, 'baileys');
  assert.equal(await service.col('messages').countDocuments({ ...scope, jid }), 2);
});

test('an exact Baileys replay rebuilds a held draft from the real chat and retains the original record', async () => {
  const jid = '123@s.whatsapp.net', waId = 'RECOVEREDNATIVE01';
  const id = scopedId(scope, 'message', jid, waId, false), oldDraftId = scopedId(scope, 'draft', id);
  const hold = { reason: 'duplicate_whatsapp_identity', incident: 'fixture' };
  const stale = { subject: 'Texto importado ambiguo' };
  await service.col('messages').insertOne({ _id: id, ...scope, jid, id: waId, fromMe: false,
    at: now, receivedAt: now, source: 'whatsapp-web-visible', chatIdentityHold: hold, queued: true,
    payload: vault.seal({ text: 'Texto de un chat ajeno' }, id) });
  await service.col('drafts').insertOne({ _id: oldDraftId, ...scope, jid, state: 'pending', messageIds: [id],
    revision: 1, chatIdentityHold: hold, fields: vault.seal(stale, oldDraftId), source: vault.seal(stale, oldDraftId + ':source') });
  await service.col('memory').insertOne({ ...scope, jid, company: 'Empresa equivocada' });
  const before = await service.col('drafts').findOne({ _id: oldDraftId });
  const original = message(waId, 0, { jid, source: 'baileys', observedJid: jid });
  const rebuilt = await processMessages([original]);
  assert.equal(rebuilt.length, 1);
  assert.notEqual(rebuilt[0]._id, oldDraftId);
  assert.deepEqual(rebuilt[0].messageIds, [id]);
  assert.equal(rebuilt[0].fields.company, '');
  assert.match((await service.evidence(scope, rebuilt[0]._id)).description, /Manager no imprime/);
  assert.deepEqual(await service.col('drafts').findOne({ _id: oldDraftId }), before);
  const confirmed = await service.col('messages').findOne({ _id: id });
  assert.equal(vault.open(confirmed.identityRecoveredFrom.payload, id).text, 'Texto de un chat ajeno');
  assert.equal(confirmed.chatIdentityHold, undefined);
});

test('generated-only review consolidates fragments and preserves saved and human-edited records byte for byte', async () => {
 const owner={...scope,tenantId:'ALSO'};await db.collection('users').updateOne({_id:new ObjectId(scope.userId)},{$set:{tenantId:'ALSO'}});
 service.titleAnalyzer={group:async rows=>({groups:rows.map((_,i)=>[i]),model:'fixture'}),run:async()=>({subject:'Solicitud',description:'Se revisa la solicitud.',model:'fixture'})};
 const ds=await processMessages([message('saved',0,{text:'Necesito un reporte'}),message('human',20,{text:'Necesito revisar usuarios'}),message('issue',40,{text:'No imprime'}),message('done',60,{text:'CORREGIDO'})],owner);
 const stored=await service.col('drafts').find({...owner}).sort({createdAt:1,_id:1}).toArray();
 const byMessage=wa=>stored.find(d=>d.messageIds.includes(scopedId(owner,'message','123@s.whatsapp.net',wa,false)));
 const saved=byMessage('saved'),human=byMessage('human');
 await service.col('drafts').updateOne({_id:saved._id},{$set:{hubspot:{ticketId:'42',state:'saved'},state:'approved'}});
 await service.editDraft(owner,human._id,human.revision,{subject:'Mi título',description:'No perder mi descripción',status:'Nuevo'});
 const beforeSaved=await service.col('drafts').findOne({_id:saved._id}),beforeHuman=await service.col('drafts').findOne({_id:human._id});
 service.titleAnalyzer={group:async rows=>({groups:[rows.map((_,i)=>i)],model:'fixture'}),run:async()=>({subject:'Corregir impresión',description:'El cliente confirmó corregido.',status:'Cerrado RESUELTO',model:'fixture'})};
 const job=await service.enqueue(owner,'123@s.whatsapp.net');await service.col('jobs').updateOne({_id:job},{$set:{generatedRepairOnly:true}});await service.runOne(async()=>{},owner);
 assert.deepEqual(await service.col('drafts').findOne({_id:saved._id}),beforeSaved);
 assert.deepEqual(await service.col('drafts').findOne({_id:human._id}),beforeHuman);
 const active=await service.col('drafts').find({...owner,state:'pending',_id:{$ne:human._id}}).toArray();assert.equal(active.length,1);
 assert.equal(vault.open(active[0].fields,active[0]._id).status,'Cerrado RESUELTO');
 assert.equal(await service.col('drafts').countDocuments({...owner,state:'merged'}),1);
});

test('generated review repartitions overlapping automatic drafts without skipping or losing messages', async () => {
 const owner={...scope,tenantId:'ALSO'};await db.collection('users').updateOne({_id:new ObjectId(scope.userId)},{$set:{tenantId:'ALSO'}});
 service.titleAnalyzer={group:async()=>({groups:[[0,2],[1,3]],model:'fixture'}),run:async()=>({subject:'Anterior',description:'Solicitud anterior.',model:'fixture'})};
 await processMessages([message('a',0,{text:'Necesito reporte'}),message('b',20,{text:'No imprime'}),message('c',40,{text:'Ya está el reporte'}),message('d',60,{text:'CORREGIDO'})],owner);
 const before=await service.col('drafts').find(owner).toArray();const ids=before.flatMap(r=>r.messageIds).sort();
 service.titleAnalyzer={group:async()=>({groups:[[0],[1,2,3]],model:'fixture'}),run:async()=>({subject:'Revisada',description:'Solicitud revisada.',model:'fixture'})};
 const job=await service.enqueue(owner,'123@s.whatsapp.net');await service.col('jobs').updateOne({_id:job},{$set:{generatedRepairOnly:true,reviewMessageIds:ids}});await service.runOne(async()=>{},owner);
 const after=await service.col('drafts').find({...owner,state:{$nin:['merged','ignored']}}).toArray();
 assert.equal(after.length,2);assert.deepEqual(after.flatMap(r=>r.messageIds).sort(),ids);
 assert.ok(after.every(r=>vault.open(r.fields,r._id).subject==='Revisada'));
});

test('generated review validates all summaries before modifying any original draft',async()=>{
 const owner={...scope,tenantId:'ALSO'};await db.collection('users').updateOne({_id:new ObjectId(scope.userId)},{$set:{tenantId:'ALSO'}});
 service.titleAnalyzer={group:async()=>({groups:[[0],[1]],model:'fixture'}),run:async()=>({subject:'Anterior',description:'Conservar.',model:'fixture'})};
 await processMessages([message('first',0,{text:'Necesito reporte'}),message('second',20,{text:'No imprime'})],owner);
 const before=await service.col('drafts').find(owner).sort({_id:1}).toArray();let calls=0;
 service.titleAnalyzer.run=async()=>{if(++calls===2)throw Object.assign(Error('invalid'),{code:'task_assessment_invalid'});return {subject:'No aplicar parcialmente',description:'Validar todo.',model:'fixture'}};
 const job=await service.enqueue(owner,'123@s.whatsapp.net');await service.col('jobs').updateOne({_id:job},{$set:{generatedRepairOnly:true}});await service.runOne(async()=>{},owner);
 assert.deepEqual(await service.col('drafts').find(owner).sort({_id:1}).toArray(),before);
 assert.equal((await service.col('jobs').findOne({_id:job})).error,'task_assessment_invalid');
});

test('objective grouping merges untouched drafts and caches unchanged evidence', async () => {
  const owner = {...scope,tenantId:'ALSO'};
  await db.collection('users').updateOne({_id:new ObjectId(scope.userId)},{$set:{tenantId:'ALSO'}});
  await processMessages([message('access',0,{text:'Necesito recuperar acceso'}),message('invoice',240,{text:'Necesito facturar'})],owner);
  assert.equal(await service.col('drafts').countDocuments({...owner,state:'pending'}),2);
  await service.col('drafts').updateMany(owner,{$push:{events:{action:'changed_source_summarized_ai',at:now}}});
  let calls=0;
  service.titleAnalyzer={group:async rows=>{calls++;return {groups:[rows.map((_,i)=>i)],model:'fixture',inputTokens:10,outputTokens:5,totalTokens:15};},run:async()=>({subject:'Recuperar acceso y facturar',description:'Se revisó el acceso para completar la facturación.',model:'fixture',inputTokens:5,outputTokens:3,totalTokens:8})};
  await service.enqueue(owner,'123@s.whatsapp.net',0); await service.runOne();
  assert.equal(await service.col('drafts').countDocuments({...owner,state:'pending'}),1);
  assert.equal(await service.col('drafts').countDocuments({...owner,state:'merged'}),1);
  await service.enqueue(owner,'123@s.whatsapp.net',0); await service.runOne();
  assert.equal(calls,1);
  assert.equal(await db.collection('ai_token_usage_log').countDocuments({...owner,'meta.source':'support_task_grouping'}),1);
});

test('AI regrouping preserves multiple human-edited tasks and rejects incomplete evidence', async () => {
  const owner = {...scope,tenantId:'ALSO'};
  await db.collection('users').updateOne({_id:new ObjectId(scope.userId)},{$set:{tenantId:'ALSO'}});
  await processMessages([message('access',0,{text:'Necesito recuperar acceso'}),message('invoice',240,{text:'Necesito facturar'})],owner);
  await service.col('drafts').updateMany(owner,{$push:{events:{action:'edited',by:owner.userId,at:now}}});
  const before = await service.col('drafts').find(owner).sort({_id:1}).toArray();
  service.titleAnalyzer={group:async()=>({groups:[[0,1]],model:'fixture',inputTokens:10,outputTokens:5,totalTokens:15})};
  await service.enqueue(owner,'123@s.whatsapp.net',0); await service.runOne();
  assert.deepEqual(await service.col('drafts').find(owner).sort({_id:1}).toArray(),before);
  await service.col('contacts').updateMany(owner,{$unset:{taskGrouping:''}});
  service.titleAnalyzer.group=async()=>({groups:[[0]],model:'fixture',inputTokens:10,outputTokens:5,totalTokens:15});
  await service.enqueue(owner,'123@s.whatsapp.net',0); await service.runOne();
  assert.deepEqual(await service.col('drafts').find(owner).sort({_id:1}).toArray(),before);
  assert.equal((await service.col('jobs').findOne(owner)).error,'task_grouping_invalid');
});

test('one bounded grouping format correction retains every message and meters both calls', async () => {
  const owner={...scope,tenantId:'ALSO'};
  await db.collection('users').updateOne({_id:new ObjectId(scope.userId)},{$set:{tenantId:'ALSO'}});
  let calls=0;
  service.titleAnalyzer={group:async(rows,context)=>{
    calls++;
    if(calls===2) assert.match(context.groupingCorrection,/Índices omitidos: 1/);
    return {groups:calls===1?[[0]]:[[0,1]],model:'fixture',inputTokens:1,outputTokens:1};
  },run:async()=>({subject:'Revisar envío',description:'Sin confirmación de resolución.',model:'fixture',inputTokens:1,outputTokens:1})};
  await processMessages([message('request'),message('reply',30,{fromMe:true,text:'Lo reviso'})],owner);
  const draft=await service.col('drafts').findOne({...owner,state:'pending'});
  assert.equal(draft.messageIds.length,2);assert.equal(calls,2);
  assert.equal(await db.collection('ai_token_usage_log').countDocuments({...owner,'meta.source':'support_task_grouping'}),2);
});

test('regrouping preserves human dismissals and repairs automatic resurrection', async () => {
  const [draft] = await processMessages([message('dismissed')]);
  await service.col('drafts').updateOne({ _id: draft._id }, { $set: { state: 'needs_review', sourceChanged: true, groupingVersion: 'old' }, $push: { events: { action: 'dismissed_from_extension', by: scope.userId, at: now } } });
  await service.history(scope, '2026-09-01T10:00:00Z', '2026-09-01T12:00:00Z');
  await service.runOne();
  const row = await service.col('drafts').findOne({ _id: draft._id });
  assert.equal(row.state, 'ignored');
  assert.equal(row.sourceChanged, false);
  assert.equal(await service.col('drafts').countDocuments(scope), 1);
});

test('analyzer upgrades cannot reopen saved evidence but new messages still produce follow-up', async () => {
  const [draft] = await processMessages([message('saved')]);
  await service.col('drafts').updateOne({ _id: draft._id }, { $set: { state: 'approved', hubspot: { state: 'saved', ticketId: '123' }, groupingVersion: 'old', analyzerVersion: 'old' } });
  await service.history(scope, '2026-09-01T10:00:00Z', '2026-09-01T12:00:00Z');
  await service.runOne();
  const unchanged = await service.col('drafts').findOne({ _id: draft._id });
  assert.equal(unchanged.state, 'approved');
  assert.equal(unchanged.revision, draft.revision);
  await processMessages([message('new', 30)]);
  const changed = await service.col('drafts').findOne({ _id: draft._id });
  assert.equal(changed.hubspot.ticketId, '123');
  assert.equal(changed.sourceChanged, true);
});
test('ALSO new messages cannot attach automatically to a saved ticket even when AI merges topics', async () => {
  const owner={...scope,tenantId:'ALSO'};
  await db.collection('users').updateOne({_id:new ObjectId(scope.userId)},{$set:{tenantId:'ALSO'}});
  const [draft]=await processMessages([message('saved')],owner);
  await service.col('drafts').updateOne({_id:draft._id},{$set:{state:'approved',hubspot:{state:'saved',ticketId:'123',savedAt:now}}});
  const before=await service.col('drafts').findOne({_id:draft._id});
  service.titleAnalyzer={group:async rows=>{assert.ok(rows.every(row=>row._id!==before.messageIds[0]),'saved evidence must not reach grouping');assert.ok(rows.some(row=>row.savedDraftId===draft._id),'saved ticket summary is available as context');return {groups:[rows.map((_,i)=>i)],model:'fixture',inputTokens:1,outputTokens:1,totalTokens:2};},run:async()=>({subject:'Registrar movimientos de caja',description:'Nueva consulta de caja.',model:'fixture',inputTokens:1,outputTokens:1,totalTokens:2})};
  await processMessages([message('cash',300,{text:'Necesito registrar un ingreso de dinero en caja'})],owner);
  assert.deepEqual(await service.col('drafts').findOne({_id:draft._id}),before);
  const pending=await service.col('drafts').findOne({...owner,state:'pending'});
  assert.ok(pending);assert.equal(pending.messageIds.length,1);assert.equal(pending.hubspot,undefined);assert.deepEqual(pending.suggestedFollowupIds,[draft._id]);
  await assert.rejects(service.editDraft(owner,pending._id,pending.revision,{},true),{code:'followup_existing_ticket'});
  await processMessages([message('thanks',600,{text:'Gracias',fromMe:false})],owner);
  assert.equal(await service.col('drafts').countDocuments({...owner,state:'pending'}),1);
  assert.deepEqual(await service.col('drafts').findOne({_id:draft._id}),before);
  service.titleAnalyzer.group = async rows => {
    const independent = rows.findIndex(row => row.text.includes('impresora'));
    assert.ok(independent >= 0);
    return {groups:[rows.map((_,i)=>i).filter(i=>i!==independent),[independent]],model:'fixture',inputTokens:1,outputTokens:1};
  };
  await processMessages([message('printer',900,{text:'La impresora no enciende, necesito ayuda'})],owner);
  assert.equal(await service.col('drafts').countDocuments({...owner,state:'pending',suggestedFollowupIds:{$exists:false}}),1);

});

test('fragmented generated follow-ups consolidate while saved human edits remain intact', async () => {
  const owner={...scope,tenantId:'ALSO'};
  await db.collection('users').updateOne({_id:new ObjectId(scope.userId)},{$set:{tenantId:'ALSO'}});
  const [saved]=await processMessages([message('old',0)],owner);
  await service.col('drafts').updateOne({_id:saved._id},{$set:{state:'approved',hubspot:{state:'saved',ticketId:'123'}}});
  const before=await service.col('drafts').findOne({_id:saved._id});
  const rows=[message('send',300,{text:'No salen los comprobantes'}),message('check',600,{text:'Revisá números inválidos',fromMe:true}),message('data',900,{text:'Cliente ejemplo, sistema DEMO'})];
  await processMessages(rows,owner);
  service.titleAnalyzer={group:async input=>({groups:[input.map((_,i)=>i)],model:'fixture',inputTokens:1,outputTokens:1}),run:async input=>{assert.equal(input.length,3);return {subject:'Resolver envío de comprobantes',description:'Prueba parcial. Sin confirmación de resolución.',model:'fixture',inputTokens:1,outputTokens:1};}};
  await service.enqueue(owner,'123@s.whatsapp.net',0);await service.runOne();
  assert.equal(await service.col('drafts').countDocuments({...owner,state:'pending'}),1);
  assert.equal((await service.col('drafts').findOne({...owner,state:'pending'})).messageIds.length,3);
  assert.deepEqual(await service.col('drafts').findOne({_id:saved._id}),before);
});

test('automatic out-of-office notification alone never creates an actionable task', async () => {
  const owner={...scope,tenantId:'ALSO'};
  await db.collection('users').updateOne({_id:new ObjectId(scope.userId)},{$set:{tenantId:'ALSO'}});
  service.titleAnalyzer={group:async()=>({groups:[[0]],model:'fixture',inputTokens:1,outputTokens:1}),run:async()=>{throw Error('must not summarize automatic notice');}};
  await processMessages([message('auto',0,{fromMe:true,text:'ESTE ES UN MENSAJE AUTOMATICO\nEstoy fuera de mi horario laboral (Lunes a Viernes)'})],owner);
  assert.equal(await service.col('drafts').countDocuments({...owner,state:'pending'}),0);
  assert.equal((await service.col('drafts').findOne(owner)).state,'ignored');
  // A legacy draft with the same fingerprint must also be repaired, not
  // skipped as unchanged. No human edits are present in this fixture.
  await service.col('drafts').updateMany(owner,{$set:{state:'pending'}});
  await service.enqueue(owner,'123@s.whatsapp.net',0); await service.runOne();
  assert.equal((await service.col('drafts').findOne(owner)).state,'ignored');
});

test('migration is repeatable and unique message identity isolates both users and tenants', async () => {
  await migrate(db);
  await Promise.all([service.ingest(scope, message('one')), service.ingest(other, message('one')), service.ingest(foreign, message('one'))]);
  await service.ingest(scope, message('one'));
  assert.equal(await service.col('messages').countDocuments(), 3);
  const stored = await service.col('messages').findOne(scope);
  assert.equal(stored.text, undefined); assert.ok(!JSON.stringify(stored).includes('no imprime'));
  now = new Date(+now + 180001); await service.runOne(); await service.runOne(); await service.runOne();
  const [draft] = await service.listDrafts(scope);
  await assert.rejects(() => service.editDraft(other, draft._id, 1, { subject: 'steal' }), /not_found/);
  await assert.rejects(() => service.editDraft(foreign, draft._id, 1, { subject: 'steal' }), /not_found/);
});
test('debounce, outgoing context, replay and overlapping history produce one draft', async () => {
  await service.ingest(scope, message('one'));
  assert.equal(await service.runOne(), false);
  await service.ingest(scope, message('two', 90, { fromMe: true, text: 'Se revisó el spooler.' }));
  now = new Date(+now + 180001); await service.runOne();
  let [draft] = await service.listDrafts(scope);
  assert.match(draft.fields.description, /spooler/);
  assert.equal(draft.fields.companyId, '');
  await service.history(scope, '2026-09-01T10:00:00Z', '2026-09-01T12:00:00Z'); await service.runOne();
  assert.equal((await service.listDrafts(scope)).length, 1);
  assert.equal(await service.col('usage').countDocuments({ kind: 'analysis' }), 1);
});

test('burst deadlines are bounded per owner and chat, including arrivals during analysis', async () => {
  const owner = { ...scope, tenantId: 'SANA' };
  await db.collection('users').updateOne({ _id: new ObjectId(scope.userId) }, { $set: { tenantId: 'SANA' } });
  const send = (account, id, text, seconds) => service.ingest(account, message(id, seconds, { text }));
  const start = +now;
  for (const account of [owner, other]) await send(account, 'request', 'Necesito instalar Manager', 0);
  now = new Date(start + 120000);
  await Promise.all([send(owner, 'detail', 'En la PC del local', 1), send(owner, 'thanks', 'Gracias', 2)]);
  now = new Date(start + 180000);
  let injected = false;
  service.titleAnalyzer = { run: async rows => {
    if (!injected) {
      injected = true;
      assert.deepEqual(rows.map(row => row.id), ['request', 'detail', 'thanks']);
      await send(owner, 'second', 'Otra consulta: necesito actualizar el stock', 3);
      const running = await service.col('jobs').findOne(owner);
      assert.equal(running.state, 'processing');
      assert.equal(await service.runOne(async () => {}, owner), false);
    }
    return { model: 'fixture', subject: rows[0].text, description: rows.map(row => row.text).join(' ') };
  } };
  await service.runOne(async () => {}, owner);
  const first = await service.col('drafts').findOne(owner);
  assert.equal(first.messageIds.length, 3);
  const pending = await service.col('jobs').findOne(owner);
  assert.equal(pending.state, 'pending');
  assert.equal(+pending.dueAt, +now + 180000);
  await service.runOne(async () => {}, other);
  assert.equal((await service.col('drafts').findOne(other)).messageIds.length, 1);
  now = new Date(+pending.dueAt);
  await service.runOne(async () => {}, owner);
  const saved = await service.col('drafts').find(owner).toArray();
  assert.deepEqual(saved.map(row => row.messageIds.length).sort(), [1, 3]);
  assert.equal(new Set(saved.flatMap(row => row.messageIds)).size, 4);
  assert.equal((await service.col('jobs').findOne(owner)).state, 'done');
  await send(owner, 'thanks', 'Gracias', 2);
  await send(other, 'request', 'Necesito instalar Manager', 0);
  assert.equal(await service.col('jobs').countDocuments({ state: 'pending' }), 0);
});

test('a live notification activates an archived history message once', async () => {
  const row = message('archive-first', 0, { at: new Date(+now - 30 * 86400000) });
  await service.ingest(scope, row, { historical: true });
  assert.equal(await service.col('jobs').countDocuments(scope), 0);
  await service.ingest(scope, row);
  now = new Date(+now + 180000);
  await service.runOne(async () => {}, scope);
  const [first] = await service.listDrafts(scope);
  assert.equal(first.messageIds.length, 1);
  assert.equal((await service.col('messages').findOne(scope)).historical, false);
  await service.ingest(scope, row, { historical: true });
  assert.equal(await service.col('jobs').countDocuments({ ...scope, state: 'pending' }), 0);
});

test('one rejected summary cannot hide a separate request in the same burst', async () => {
  await service.ingest(scope, message('printing'));
  await service.ingest(scope, message('stock', 1, { text: 'Otra consulta: necesito actualizar el stock' }));
  service.titleAnalyzer = { run: async rows => {
    if (rows[0].id === 'printing') throw Object.assign(new Error('invalid summary'), { code: 'task_assessment_invalid' });
    return { subject: rows[0].text, description: rows[0].text, model: 'fixture' };
  } };
  now = new Date(+now + 180000);
  await service.runOne(async () => {}, scope);
  const drafts = await service.listDrafts(scope);
  assert.equal(drafts.length, 2);
  const fallback = drafts.find(row => row.fields.assessment?.source === 'conversation_evidence');
  assert.equal(fallback.fields.assessment.reason, 'task_assessment_invalid');
  assert.match(fallback.fields.description, /Manager no imprime/);
  assert.equal(fallback.fields.status, 'Nuevo');
  assert.equal(fallback.state, 'pending');
  assert.ok(drafts.some(row => row.fields.subject.includes('stock')));
  assert.equal((await service.col('jobs').findOne(scope)).state, 'done');
  assert.equal(await service.summarizeDraft(scope, fallback._id), false);
});
test('old unavailable audio stays retryable while new messages continue the existing open task', async () => {
  const past = +now - 10 * 86400000;
  const [original] = await processMessages([message('start', 0, { at: new Date(past), text: 'Necesito configurar la caja' })]);
  let summaries = 0;
  service.transcribe = { model: 'fixture', run: async () => { throw Object.assign(new Error('audio unavailable'), { code: 'transcription_failed' }); } };
  service.titleAnalyzer = { run: async group => {
    summaries++;
    return { model: 'fixture', subject: 'Configurar la caja', description: group.map(m => m.text).join(' ') };
  } };
  await service.ingest(scope, message('old-audio', 0, { at: new Date(past + 1000), text: '', audio: { seconds: 20 }, raw: 'fixture' }));
  await service.ingest(scope, message('continue', 0, { at: now, text: 'Sigue pendiente la caja' }));
  await service.ingest(scope, message('ack', 0, { at: new Date(+now + 1000), text: 'Gracias' }));
  now = new Date(+now + 180001);
  await service.runOne(async () => {}, scope);
  assert.equal((await service.col('jobs').findOne(scope)).error, 'transcription_failed');
  const [task] = await service.listDrafts(scope);
  assert.equal(task._id, original._id);
  assert.match(task.fields.description, /Necesito configurar la caja Sigue pendiente la caja Gracias/);
  const oldAudio = await service.col('messages').findOne({ ...scope, id: 'old-audio' });
  assert.ok(!task.messageIds.includes(oldAudio._id));
  assert.equal(task.messageIds.length, 3);
  now = new Date(+now + 30001);
  await service.runOne(async () => {}, scope);
  assert.equal(summaries, 1);
  assert.equal(await service.col('drafts').countDocuments(scope), 1);
});

test('an unavailable audio in the incoming batch never produces an incomplete draft', async () => {
  await service.ingest(scope, message('current-audio', 0, { text: '', audio: { seconds: 5 }, raw: 'fixture' }));
  await service.ingest(scope, message('current-text', 2, { text: 'Me refiero a lo del audio' }));
  now = new Date(+now + 180001);
  await service.runOne(async () => {}, scope);
  assert.equal(await service.col('drafts').countDocuments(scope), 0);
  assert.equal((await service.col('jobs').findOne(scope)).state, 'pending');
});

test('an exact Baileys audio replay hydrates an empty recording and restarts only eligible work once', async () => {
  const local = require('../src/support/local_transcription');
  const audio = { seconds: 8, bytes: 1000, mimetype: 'audio/ogg' };
  const raw = (row, originalId = row.id) => JSON.stringify({
    key: { remoteJid: row.jid, id: originalId, fromMe: row.fromMe },
    message: { audioMessage: { directPath: '/fixture' } },
  });
  const live = message('missing-raw', 0, { text: '', audio });
  const transcribed = message('already-transcribed', 0, { jid: '124@s.whatsapp.net', text: '', audio });
  const excluded = message('excluded-audio', 0, { jid: '125@s.whatsapp.net', text: '', audio });
  const archived = message('old-history-audio', 0, { jid: '126@s.whatsapp.net', at: new Date(+now - 31 * 86400000), text: '', audio });
  await local.settings(service, scope, { mode: 'local' });
  await service.saveConfig(scope, { excludedJids: [excluded.jid] });
  const [liveMsg, protectedMsg, excludedMsg, archivedMsg] = await Promise.all([
    service.ingest(scope, live), service.ingest(scope, transcribed), service.ingest(scope, excluded),
    service.ingest(scope, archived, { historical: true }),
  ]);
  const previousTranscript = vault.seal({ text: 'Texto de la transcripción original', raw: null, transcribed: true }, protectedMsg.id);
  await service.col('messages').updateOne({ _id: protectedMsg.id, ...scope }, { $set: { payload: previousTranscript } });
  await service.col('local_transcriptions').insertMany([
    { _id: liveMsg.id, ...scope, jid: live.jid, state: 'failed', error: 'local_audio_unavailable_or_too_large', updatedAt: now },
    { _id: protectedMsg.id, ...scope, jid: transcribed.jid, state: 'failed', error: 'local_transcription_empty', updatedAt: now },
  ]);
  const liveJob = scopedId(scope, 'job', live.jid, 'live');
  await service.col('jobs').updateOne({ _id: liveJob, ...scope }, { $set: { state: 'done' } });
  now = new Date(+now + 180001);

  assert.equal((await service.ingest(scope, { ...live, raw: raw(live, 'other-message') })).duplicate, true);
  assert.equal((await service.col('local_transcriptions').findOne({ _id: liveMsg.id, ...scope })).state, 'failed');
  const replays = await Promise.all([
    service.ingest(scope, { ...live, raw: raw(live) }),
    service.ingest(scope, { ...live, raw: raw(live) }),
  ]);
  assert.equal(replays.filter(result => result.audioRecovered).length, 1);
  const hydrated = await service.col('messages').findOne({ _id: liveMsg.id, ...scope });
  assert.equal(vault.open(hydrated.payload, hydrated._id).raw, raw(live));
  assert.deepEqual(hydrated.at, live.at);
  assert.equal(await service.col('messages').countDocuments({ ...scope, id: live.id }), 1);
  assert.equal((await service.col('local_transcriptions').findOne({ _id: liveMsg.id, ...scope })).state, 'pending');
  const next = await service.col('jobs').findOne({ _id: liveJob, ...scope });
  assert.equal(next.state, 'pending');
  assert.deepEqual(next.dueAt, now);
  assert.equal(await service.col('jobs').countDocuments({ ...scope, jid: live.jid }), 1);

  await service.ingest(scope, { ...transcribed, raw: raw(transcribed) });
  await service.ingest(scope, { ...excluded, raw: raw(excluded) });
  await service.ingest(scope, { ...archived, raw: raw(archived) }, { historical: true });
  assert.deepEqual((await service.col('messages').findOne({ _id: protectedMsg.id, ...scope })).payload, previousTranscript);
  assert.equal((await service.col('local_transcriptions').findOne({ _id: protectedMsg.id, ...scope })).error, 'local_transcription_empty');
  const excludedRow = await service.col('messages').findOne({ _id: excludedMsg.id, ...scope });
  assert.equal(vault.open(excludedRow.payload, excludedRow._id).raw, null);
  assert.equal(await service.col('jobs').countDocuments({ ...scope, jid: excluded.jid }), 0);
  const archivedRow = await service.col('messages').findOne({ _id: archivedMsg.id, ...scope });
  assert.equal(vault.open(archivedRow.payload, archivedRow._id).raw, raw(archived));
  assert.equal(await service.col('jobs').countDocuments({ ...scope, jid: archived.jid }), 0);
});

test('a terminal local audio failure lets readable requests through without inventing an audio-only task', async () => {
  const local = require('../src/support/local_transcription');
  const unreadable = { text: '', audio: { seconds: 1 }, raw: 'fixture' };
  const readable = message('readable-request', 0);
  const audioOnlyJid = '456@s.whatsapp.net';
  await service.col('sessions').insertOne({
    _id: scopedId(scope, 'session'), ...scope, desired: 'connected', state: 'connected',
  });
  await local.settings(service, scope, { mode: 'local' });
  await service.ingest(scope, readable);
  await service.ingest(scope, message('unreadable-companion', 1, unreadable));
  await service.ingest(scope, message('unreadable-alone', 1, { ...unreadable, jid: audioOnlyJid }));
  now = new Date(+now + 180001);
  for (let i = 0; i < 2; i++) assert.equal(await service.runOne(async () => {}, scope), true);
  assert.equal(await service.col('drafts').countDocuments(scope), 0);

  for (let i = 0; i < 2; i++) {
    const { job } = await local.next(service, scope);
    await local.complete(service, scope, { id: job.id, claim: job.claim, error: 'local_transcription_empty' });
  }
  now = new Date(+now + 30001);
  for (let i = 0; i < 2; i++) assert.equal(await service.runOne(async () => {}, scope), true);

  const tasks = await service.listDrafts(scope, undefined, 'tasks');
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].jid, readable.jid);
  assert.equal(tasks[0].state, 'pending');
  assert.ok(tasks[0].messageIds.includes(scopedId(scope, 'message', readable.jid, readable.id, false)));
  assert.match(tasks[0].fields.description, /Manager no imprime la factura/);
  assert.equal(await service.col('jobs').countDocuments({ ...scope, state: 'done' }), 2);
  assert.equal(await service.col('local_transcriptions').countDocuments({
    ...scope, state: 'failed', error: 'local_transcription_empty',
  }), 2);
  assert.equal((await local.next(service, scope)).job, null);
});

test('a waiting local transcript does not hold readable work past the analysis retries', async () => {
  const local = require('../src/support/local_transcription');
  await local.settings(service, scope, { mode: 'local' });
  await service.ingest(scope, message('waiting-request', 0));
  await service.ingest(scope, message('waiting-audio', 1, { text: '', audio: { seconds: 7 }, raw: 'fixture' }));
  now = new Date(+now + 180001);
  await service.runOne(async () => {}, scope);
  assert.equal((await service.listDrafts(scope, undefined, 'tasks')).length, 0);
  now = new Date(+now + 30001);
  await service.runOne(async () => {}, scope);
  assert.equal((await service.listDrafts(scope, undefined, 'tasks')).length, 0);
  now = new Date(+now + 60001);
  await service.runOne(async () => {}, scope);
  assert.equal((await service.listDrafts(scope, undefined, 'tasks')).length, 1);
  assert.equal(await service.col('local_transcriptions').countDocuments({ ...scope, state: 'pending' }), 1);
  assert.equal(await service.col('jobs').countDocuments({ ...scope, state: 'done' }), 1);
});

test('ambiguous saved ownership surfaces new evidence without reopening old tickets', async () => {
  const [first] = await processMessages([message('old-a')]);
  await service.ingest(scope, message('old-b', 10));
  const secondMessage = await service.col('messages').findOne({ ...scope, id: 'old-b' });
  const secondId = scopedId(scope, 'draft', secondMessage._id);
  const stored = await service.col('drafts').findOne({ _id: first._id });
  await service.col('drafts').insertOne({ ...stored, _id: secondId, messageIds: [secondMessage._id], fields: vault.seal(first.fields, secondId), source: vault.seal(first.source, secondId + ':source'), state: 'approved', hubspot: { state: 'saved', ticketId: 'second' } });
  await service.col('drafts').updateOne({ _id: first._id }, { $set: { state: 'approved', hubspot: { state: 'saved', ticketId: 'first' } } });
  await processMessages([message('fresh', 20)]);
  const fresh = await service.col('messages').findOne({ ...scope, id: 'fresh' });
  const review = await service.col('drafts').findOne({ ...scope, messageIds: fresh._id });
  assert.ok(review);
  assert.deepEqual(review.messageIds, [fresh._id]);
  assert.equal(review.reconciliationRequired, true);
  assert.equal(review.candidateDraftIds.length, 2);
  assert.equal((await service.col('drafts').findOne({ _id: first._id })).state, 'approved');
  assert.equal((await service.col('drafts').findOne({ _id: secondId })).state, 'approved');
});
test('a later same-topic conversation remains one draft after configured inactivity', async () => {
  const first = await processMessages([message('first', 0, { text: 'Necesito configurar el acceso al sistema' })]);
  assert.equal(first.length, 1);
  await service.ingest(scope, message('second', 600, { text: 'Buenas tardes, necesito configurar otro acceso al sistema' }));
  const second = await service.col('messages').findOne({ ...scope, id: 'second' });
  await service.col('drafts').updateOne({ _id: first[0]._id }, { $addToSet: { messageIds: second._id }, $set: { groupingVersion: 'legacy-grouping' } });
  await service.col('jobs').deleteMany(scope); assert.equal(await service.repairGrouping(scope), true);
  now = new Date(+now + 180001); await service.runOne();
  const drafts = await service.listDrafts(scope);
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].messageIds.length, 2);
});
test('a later operator message creates another draft when it starts a different task', async () => {
  await processMessages([message('accounting', 0, { text: 'Necesito configurar bancos y el cierre contable' })]);
  await service.ingest(scope, message('access', 600, { fromMe: true, text: 'Ya tengo listo para instalar el acceso al sistema' }));
  now = new Date(+now + 180001); await service.runOne();
  const drafts = await service.listDrafts(scope);
  assert.equal(drafts.length, 2);
  assert.deepEqual(new Set(drafts.map(draft => draft.messageIds.length)), new Set([1]));
});
test('late evidence preserves edits, invalidates approval and checks optimistic revision', async () => {
  const [draft] = await processMessages([message('one')]);
  await service.editDraft(scope, draft._id, 1, { subject: 'Título humano', companyId: '123', proposedAction: 'create' });
  await assert.rejects(() => service.editDraft(scope, draft._id, 1, { subject: 'stale' }), /revision_conflict/);
  await service.editDraft(scope, draft._id, 2, {}, true);
  await processMessages([message('earlier', -30, { text: 'Hola' })]);
  const [changed] = await service.listDrafts(scope);
  assert.equal(changed._id, draft._id); assert.equal(changed.fields.subject, 'Título humano');
  assert.equal(changed.state, 'needs_review'); assert.equal(changed.sourceChanged, true);
  await assert.rejects(() => service.editDraft(scope, changed._id, changed.revision, {}, true), /source_reconciliation_required/);
});
test('an already generated changed-source summary is not billed again when opened', async () => {
  let calls = 0;
  service.titleAnalyzer = { run: async () => {
    calls++;
    return { subject:'Revisar impresión', description:'Se debe revisar la impresión informada.', model:'fixture-mini', inputTokens:10, outputTokens:5, totalTokens:15 };
  } };
  const [draft] = await processMessages([message('base-ai')]);
  await service.editDraft(scope, draft._id, draft.revision, { subject:'Título revisado por una persona' });
  await processMessages([message('late-ai', 30, { text:'Sigue sin imprimir después de reiniciar' })]);
  const changed = await service.col('drafts').findOne({ _id:draft._id });
  assert.equal(changed.sourceSuggestionMessageHash, hash(changed.messageIds));
  assert.equal(calls, 2);
  assert.equal(await service.refreshChangedDraft(scope, draft._id), false);
  assert.equal(calls, 2);
});
test('missing audio provider fails closed, retries are bounded, local transcript is metered and reused', async () => {
  const audio = message('audio', 30, { text: '', raw: 'fixture', audio: { seconds: 5, bytes: 50 } });
  await processMessages([message('one'), audio]);
  assert.equal((await service.listDrafts(scope)).length, 0);
  assert.equal((await service.col('jobs').findOne(scope)).error, 'transcription_provider_required');
  now = new Date(+now + 30000); await service.runOne(); now = new Date(+now + 60000); await service.runOne();
  assert.equal((await service.col('jobs').findOne(scope)).state, 'failed');
  let calls = 0;
  service.transcribe = { model: 'local-fixture', run: async () => { calls++; return { text: 'Necesito actualizar Manager', costUsd: 0 }; } };
  await service.history(scope, '2026-09-01T10:00:00Z', '2026-09-01T12:00:00Z'); await service.runOne();
  assert.equal(calls, 1); assert.equal((await service.listDrafts(scope)).length, 1);
  const usage = await service.col('usage').findOne({ kind: 'transcription' });
  assert.equal(usage.audioSeconds, 5); assert.equal(usage.costUsd, 0); assert.equal(usage.result, 'ok');
  await service.history(scope, '2026-09-01T10:30:00Z', '2026-09-01T12:00:00Z'); await service.runOne();
  assert.equal(calls, 1);
});
test('manual audio selection transcribes before creating its task context', async () => {
  let calls = 0;
  service.transcribe = { model: 'selection-fixture', run: async () => { calls++; return { text: 'No permite guardar el período contable', costUsd: 0.001 }; } };
  await service.ingest(scope, message('selected-audio', 30, { text: '', raw: 'encrypted-audio', audio: { seconds: 9, bytes: 80, mimetype: 'audio/ogg' } }));
  const saved = await service.assignMessages(scope, { jid: '123@s.whatsapp.net', messageIds: ['selected-audio'], destination: 'new' });
  const draft = await service.col('drafts').findOne({ _id: saved.draftId });
  const fields = vault.open(draft.fields, draft._id);
  const stored = await service.col('messages').findOne({ ...scope, id: 'selected-audio' });
  assert.equal(calls, 1);
  assert.match(fields.description, /período contable/i);
  assert.equal(vault.open(stored.payload, stored._id).transcribed, true);
  assert.equal((await service.col('usage').findOne({ kind: 'transcription' })).result, 'ok');
});
test('forwarded audio reuses one encrypted transcript per user', async () => {
  let calls = 0;
  service.transcribe = { model: 'selection-fixture', run: async () => { calls++; return { text: 'Actualizar el sistema del cliente', costUsd: 0.001 }; } };
  const fingerprint = crypto.createHash('sha256').update(Buffer.from('same-whatsapp-audio')).digest('hex');
  const audio = { seconds: 12, bytes: 100, mimetype: 'audio/ogg', fingerprint };
  await processMessages([
    message('forwarded-one', 10, { text: '', raw: 'first-copy', audio }),
    message('forwarded-two', 20, { text: '', raw: 'second-copy', audio }),
  ]);
  assert.equal(calls, 1);
  assert.equal(await service.col('usage').countDocuments({ kind: 'transcription', result: 'ok' }), 1);
  assert.equal(await service.col('transcripts').countDocuments({ ...scope, state: 'done' }), 1);
  assert.equal(await service.col('audit').countDocuments({ ...scope, action: 'transcription_reused' }), 1);
  const stored = await service.col('messages').find({ ...scope, id: { $in: ['forwarded-one', 'forwarded-two'] } }).toArray();
  assert.equal(stored.every(row => vault.open(row.payload, row._id).text === 'Actualizar el sistema del cliente'), true);

  await service.ingest(other, message('foreign-copy', 30, { text: '', raw: 'third-copy', audio }));
  now = new Date(+now + 180001); await service.runOne();
  assert.equal(calls, 2);
  assert.equal(await service.col('transcripts').countDocuments({ state: 'done' }), 2);
});

test('Baileys stores a stable content fingerprint without persisting it in clear text', async () => {
  const b = await import('@whiskeysockets/baileys');
  const fileSha256 = Buffer.from('whatsapp-content-hash');
  const normalized = normalizeMessage({
    key: { remoteJid: '123@s.whatsapp.net', id: 'audio-hash' },
    messageTimestamp: Date.parse('2026-09-01T11:00:00Z') / 1000,
    message: { audioMessage: { seconds: 3, fileLength: 20, mimetype: 'audio/ogg', fileSha256 } },
  }, b);
  assert.equal(normalized.audio.fingerprint, crypto.createHash('sha256').update(fileSha256).digest('hex'));
  assert.equal(normalized.audio.fingerprint.includes(fileSha256.toString('hex')), false);
});
test('Baileys preserves an image without caption as task evidence', async () => {
  const b = await import('@whiskeysockets/baileys');
  const normalized = normalizeMessage({
    key: { remoteJid: '123@s.whatsapp.net', id: 'image-only' },
    messageTimestamp: Date.parse('2026-09-30T12:00:00Z') / 1000,
    message: { imageMessage: { mimetype: 'image/png', fileLength: 321 } },
  }, b);
  assert.equal(normalized.text, '[Imagen recibida sin texto]');
  assert.deepEqual(normalized.image, { mimetype: 'image/png', bytes: 321, hasCaption: false });
});
test('queue repairs an insertion/enqueue crash', async () => {
  await service.ingest(scope, message('one'));
  await service.col('jobs').deleteMany({}); await service.col('messages').updateMany({}, { $set: { queued: false } });
  await service.repairQueue(); assert.equal(await service.col('jobs').countDocuments(), 1);
});
test('exclusions do not cross tenants and block approval if changed after generation', async () => {
  await service.saveConfig({ ...scope, userId: '*' }, { excludedNames: ['Juan Garziera'] });
  const archived = await service.ingest(scope, message('internal', 0, { name: 'Juan Garziera' })); assert.equal(archived.archived, true); assert.equal(archived.tasksExcluded, true); assert.equal(await service.col('messages').countDocuments(scope), 1); assert.equal(await service.col('jobs').countDocuments(scope), 0);
  assert.ok((await service.ingest(foreign, message('internal', 0, { name: 'Juan Garziera' }))).id);
  const [draft] = await processMessages([message('one')]);
  await service.saveConfig(scope, { excludedJids: ['123@s.whatsapp.net'] });
  await assert.rejects(() => service.editDraft(scope, draft._id, 1, { companyId: '1', proposedAction: 'create' }, true), /conversation_excluded/);
});
test('encrypted Baileys auth persists binary keys without filesystem credentials', async () => {
  const b = await import('@whiskeysockets/baileys');
  const auth = await encryptedAuth(service, scope, b, async () => {});
  await auth.state.keys.set({ session: { abc: Buffer.from([1, 2, 3]) } }); await auth.saveCreds();
  const restored = await encryptedAuth(service, scope, b, async () => {});
  assert.deepEqual((await restored.state.keys.get('session', ['abc'])).abc, Buffer.from([1, 2, 3]));
  const separate = await encryptedAuth(service, other, b, async () => {});
  assert.equal((await separate.state.keys.get('session', ['abc'])).abc, null);
  await restored.state.keys.set({ session: { abc: null } });
  assert.equal((await restored.state.keys.get('session', ['abc'])).abc, null);
});
test('Baileys QR, live/history ingestion and logout operate through backend events', async () => {
  const b = await import('@whiskeysockets/baileys');
  const ev = new EventEmitter(), fakeSocket = { ev, end() {} };
  const runtime = new BaileysSessions(service, async () => {}, async () => ({ ...b, default: () => fakeSocket }));
  const id = scopedId(scope, 'session');
  await service.col('sessions').insertOne({ _id: id, ...scope, desired: 'connected' });
  await runtime.sync();
  ev.emit('connection.update', { qr: 'fake-qr' }); await runtime.sockets.get(id).tail;
  const row = await service.col('sessions').findOne(scope);
  assert.equal(row.state, 'qr'); assert.equal(vault.open(row.qr, id + ':qr'), 'fake-qr');
  const raw = { key: { remoteJid: '123@s.whatsapp.net', id: 'baileys-one' }, messageTimestamp: Date.parse('2026-09-01T11:00:00Z') / 1000, message: { conversation: 'Manager tiene un error' } };
  ev.emit('messages.upsert', { messages: [raw] }); await runtime.sockets.get(id).tail;
  ev.emit('messaging-history.set', { messages: [raw] }); await runtime.sockets.get(id).tail;
  assert.equal(await service.col('messages').countDocuments(scope), 1);
  const entry = runtime.sockets.get(id);
  ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: b.DisconnectReason.loggedOut } } } }); await entry.tail;
  assert.equal((await service.col('sessions').findOne(scope)).desired, 'disconnected');
  assert.equal(await service.col('auth').countDocuments(scope), 0); await runtime.stop();
});
test('HTTP scope ignores caller tenant/user overrides, rejects CSRF and hides credentials', async () => {
  const app = express();
  app.use((req, res, next) => { req.user = { uid: scope.userId, tenantId: scope.tenantId, role: req.headers['test-role'] || 'user', allowedPages: ['support'] }; next(); });
  app.use('/api/support', createRouter({ getService: async () => service, publicOrigin: 'https://asisto.example', hubspotEnabled: true, hubspotFactory: () => ({ metadata: async () => ({ properties: [] }) }) }));
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/support`;
  const headers = { 'Content-Type': 'application/json', Origin: 'https://asisto.example', 'X-Asisto-Support': '1' };
  try {
    let response = await fetch(base + '/settings', { method: 'PUT', headers: { ...headers, Origin: 'https://evil.example' }, body: '{}' }); assert.equal(response.status, 403);
    response = await fetch(base + '/settings?tenantId=evil', { method: 'PUT', headers, body: JSON.stringify({ userId: other.userId, inactivityMs: 60000 }) }); assert.equal(response.status, 200);
    assert.equal((await service.col('settings').findOne(scope)).config.inactivityMs, 60000); assert.equal(await service.col('settings').findOne(other), null);
    response = await fetch(base + '/hubspot', { method: 'PUT', headers, body: JSON.stringify({ token: 'fake-private-token' }) }); assert.equal(response.status, 410);
    response = await fetch(base + '/hubspot', { method: 'PUT', headers: { ...headers, 'test-role': 'admin' }, body: JSON.stringify({ token: 'fake-private-token' }) });
    assert.equal(response.status, 410); assert.equal((await response.text()).includes('fake-private-token'), false);
    assert.equal(await service.col('integrations').findOne({ tenantId: scope.tenantId }), null);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('oversized message blocks its entire window instead of producing a partial draft', async () => {
  await processMessages([message('one'), message('too-long', 30, { text: 'x'.repeat(20001) })]);
  assert.equal((await service.listDrafts(scope)).length, 0);
  assert.equal((await service.col('jobs').findOne(scope)).error, 'message_too_large');
});
test('revoked user cannot incur processing after messages were queued', async () => {
  await service.ingest(scope, message('one'));
  await db.collection('users').updateOne({ _id: new ObjectId(scope.userId) }, { $set: { isLocked: true } });
  now = new Date(+now + 180001); await service.runOne();
  assert.equal(await service.col('usage').countDocuments(scope), 0);
  assert.equal((await service.col('jobs').findOne(scope)).error, 'access_revoked');
});
test('two simultaneous job claims produce only one analysis and an abandoned claim recovers', async () => {
  await service.ingest(scope, message('one')); now = new Date(+now + 180001);
  await Promise.all([service.runOne(), service.runOne()]);
  assert.equal(await service.col('usage').countDocuments({ kind: 'analysis' }), 1);
  await service.col('jobs').updateOne(scope, { $set: { state: 'processing', leaseUntil: new Date(+now - 1), claim: 'crashed-worker' } });
  await service.runOne(); assert.equal((await service.col('jobs').findOne(scope)).state, 'done');
  assert.equal((await service.listDrafts(scope)).length, 1);
});

test('Asisto menu, shell and user editor expose support only under the intended access rules', async () => {
  const dbModule = require('../db'), originalGetDb = dbModule.getDb;
  dbModule.getDb = async () => db;
  let auth;
  try { auth = require('../auth_ui'); } finally { dbModule.getDb = originalGetDb; }
  const app = express();
  app.use((req, res, next) => {
    req.user = { uid: scope.userId, username: 'fixture', tenantId: scope.tenantId, role: 'admin', allowedPages: req.headers['test-denied'] ? ['users'] : req.headers['test-both'] ? ['wweb', 'support'] : req.headers['test-legacy'] ? ['wweb'] : ['support', 'users'] };
    next();
  });
  auth.protectRoutes(app);
  auth.mountAuthRoutes(app);
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const previous = process.env.SUPPORT_ENABLED;
  try {
    process.env.SUPPORT_ENABLED = 'true';
    const menu = await (await fetch(base + '/app')).text();
    assert.doesNotMatch(menu, /href="\/ui\/support"/);
    assert.match(menu, /href="\/admin\/wweb"/);
    const sessions = await fetch(base + '/admin/wweb?device=ABCDEF123456');
    assert.equal(sessions.status, 200);
    const personal = await sessions.text();
    assert.match(personal, /view=connection&amp;device=ABCDEF123456/);
    assert.doesNotMatch(personal, /id="wwebBody"/);
    assert.equal((await fetch(base + '/api/wweb/locks')).status, 403);
    assert.equal((await fetch(base + '/admin/wweb', { headers: { 'test-denied': '1' } })).status, 403);
    const legacy = await (await fetch(base + '/admin/wweb', { headers: { 'test-legacy': '1' } })).text();
    assert.match(legacy, /id="wwebBody"/);
    assert.doesNotMatch(legacy, /title="Vincular mi PC y WhatsApp"/);
    const combined = await (await fetch(base + '/admin/wweb', { headers: { 'test-both': '1' } })).text();
    for (const id of ['wwebBody', 'wwebSearch', 'wwebStateFilter', 'qrModal', 'statsModal']) assert.ok(combined.includes(`id="${id}"`));
    assert.match(combined, /id="personalQrOpen">Escanear mi QR/);
    assert.doesNotMatch(combined, /<dialog[^>]*\sopen[\s>]/);
    assert.doesNotMatch(combined, /<iframe[^>]*\ssrc=/);
    assert.doesNotMatch(combined, /Mi WhatsApp en esta PC|height:850px/);
    assert.ok(combined.indexOf('<h2 style="margin:0 0 6px">Sesiones WhatsApp Web') < combined.indexOf('id="personalQrOpen"'));
    const invalidCode = await (await fetch(base + '/admin/wweb?device=%22%3E%3Cscript%3E')).text();
    assert.doesNotMatch(invalidCode, /view=connection&amp;device=/);
    const shell = await fetch(base + '/ui/support'); assert.equal(shell.status, 200);
    assert.match(shell.url, /\/admin\/wweb$/); assert.doesNotMatch(await shell.text(), /Tickets desde WhatsApp/);
    const editor = await (await fetch(base + '/admin/users')).text();
    assert.match(editor, /key: "support", title: "Extensión de tareas WhatsApp"/);
    assert.match(editor, /key: "resto", title: "Restaurante"/);
    const denied = await fetch(base + '/ui/support', { headers: { 'test-denied': '1' } }); assert.equal(denied.status, 403);
    const restrictedMenu = await (await fetch(base + '/app', { headers: { 'test-denied': '1' } })).text();
    assert.doesNotMatch(restrictedMenu, /href="\/ui\/support"/);
    process.env.SUPPORT_ENABLED = 'false';
    assert.doesNotMatch(await (await fetch(base + '/app')).text(), /href="\/ui\/support"/);
    assert.equal((await fetch(base + '/ui/support')).status, 200);
  } finally {
    if (previous === undefined) delete process.env.SUPPORT_ENABLED; else process.env.SUPPORT_ENABLED = previous;
    await new Promise(resolve => server.close(resolve));
  }
});

test('incomplete setup leaves the panel visible and operations blocked without crashing Asisto', async () => {
  const original = process.env.SUPPORT_ENCRYPTION_KEYS;
  process.env.SUPPORT_ENCRYPTION_KEYS = 'invalid-secret-fixture';
  const app = express();
  app.use((req, res, next) => { req.user = { uid: scope.userId, tenantId: scope.tenantId, role: 'user', allowedPages: ['support'] }; next(); });
  try { mountSupport(app); } finally { if (original === undefined) delete process.env.SUPPORT_ENCRYPTION_KEYS; else process.env.SUPPORT_ENCRYPTION_KEYS = original; }
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const response = await fetch(base + '/api/support/status'), status = await response.json();
    assert.equal(response.status, 200); assert.equal(status.ready, false);
    assert.equal(JSON.stringify(status).includes('invalid-secret-fixture'), false);
    const panel = await fetch(base + '/admin/support');
    assert.equal(panel.status, 200);
    const directives = new Map(panel.headers.get('content-security-policy').split(';').map(part => { const [name, ...sources] = part.trim().split(/\s+/); return [name, sources]; }));
    assert.deepEqual(directives.get('connect-src'), ["'self'", 'http://127.0.0.1:17658']);
    assert.deepEqual(directives.get('script-src'), ["'self'"]);
    assert.deepEqual(directives.get('frame-ancestors'), ["'self'"]);
    assert.equal((await fetch(base + '/api/support/session', { method: 'POST' })).status, 503);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
test('unassigned live messages recover once without resetting failed jobs or importing old unrequested history', async () => {
  await service.ingest(scope, message('live'));
  await service.ingest(other, message('foreign'));
  await service.ingest(scope, message('history', 30, { at: new Date(+now - 25 * 86400000) }), { historical: true });
  await service.col('jobs').deleteMany({});
  assert.equal(await service.repairUnassigned(scope), false);
  now = new Date(+now + 180001);
  assert.equal(await service.repairUnassigned(scope), true);
  assert.equal(await service.col('jobs').countDocuments(other), 0);
  await service.runOne();
  const [draft] = await service.listDrafts(scope);
  assert.equal(draft.messageIds.length, 1);
  assert.equal(await service.repairUnassigned(scope), false);
  await service.col('drafts').deleteMany(scope);
  await service.col('jobs').updateMany(scope, { $set: { state: 'failed', attempts: 3 } });
  assert.equal(await service.repairUnassigned(scope), false);
  assert.equal((await service.col('jobs').findOne(scope)).attempts, 3);
});

test('an early live job stays pending until its newest message settles', async () => {
  await service.ingest(scope, message('early'));
  await service.enqueue(scope, '123@s.whatsapp.net', 0);
  await service.runOne();
  const job = await service.col('jobs').findOne(scope);
  assert.equal(job.state, 'pending');
  assert.equal(+job.dueAt, +now + 180000);
  assert.equal(await service.col('drafts').countDocuments(scope), 0);
  now = new Date(+now + 180001);
  await service.runOne();
  assert.equal(await service.col('drafts').countDocuments(scope), 1);
});
test('recent Baileys catch-up history enters the live task flow after a short disconnection', async () => {
  await service.ingest(scope, message('catchup', 0, { text: 'Necesito cambiar los precios porque no aparecen artículos.' }), { historical: true });
  assert.equal(await service.col('jobs').countDocuments(scope), 1);
  const stored = await service.col('messages').findOne({ ...scope, id: 'catchup' });
  assert.equal(stored.historical, true);
  assert.equal(stored.catchup, true);
  now = new Date(+now + 180001);
  await service.runOne(async () => {}, scope);
  const [draft] = await service.listDrafts(scope);
  assert.equal(draft.messageIds.includes(stored._id), true);
  assert.match(draft.source.description, /cambiar los precios/);
});

test('a later timestamp from one chat cannot archive a delayed burst from another chat', async () => {
  const owner = { ...scope, tenantId: 'SANA' };
  await service.captureHistoryResume(owner);
  now = new Date(+now + 3 * 86400000);
  await service.ingest(owner, message('recent-other', 0, { at: now, jid: '222@s.whatsapp.net' }));
  await service.captureHistoryResume(owner);
  const delayed = message('delayed', 0, { at: new Date(+now - 2 * 86400000) });
  await service.ingest(owner, delayed, { historical: true });
  assert.equal((await service.col('messages').findOne({ ...owner, id: delayed.id })).catchup, true);
  assert.equal((await service.ingest(owner, delayed, { historical: true })).duplicate, true);
  assert.ok(await service.col('jobs').findOne({ ...owner, jid: delayed.jid, state: 'pending' }));
});

test('ALSO reconnection excludes pre-checkpoint history but explicit periods remain available', async () => {
  const owner={...scope,tenantId:'ALSO'};
  await db.collection('users').updateOne({_id:new ObjectId(scope.userId)},{$set:{tenantId:'ALSO'}});
  const oldAt=new Date(+now-5*86400000), recentAt=new Date(+now-23*3600000);
  await service.ingest(owner,message('old-import',0,{at:oldAt}),{historical:true});
  assert.equal((await service.col('messages').findOne({...owner,id:'old-import'})).catchup,false);
  assert.equal(await service.col('jobs').countDocuments(owner),0);
  // Stored flags from the former 24-day bug cannot bypass the new rule.
  await service.col('messages').updateMany(owner,{$set:{catchup:true}});
  await service.ingest(owner,message('recent-import',0,{at:recentAt}),{historical:true});
  now=new Date(+now+180001); await service.runOne(async()=>{},owner);
  const live=await service.col('drafts').findOne(owner);
  const recent=await service.col('messages').findOne({...owner,id:'recent-import'});
  assert.deepEqual(live.messageIds,[recent._id]);
  await service.repairUnassigned(owner);
  assert.equal((await service.col('messages').findOne({...owner,id:'old-import'})).catchup,false);
  await service.history(owner,new Date(+oldAt-1000).toISOString(),new Date(+oldAt+1000).toISOString());
  await service.runOne(async()=>{},owner);
  assert.equal(await service.col('drafts').countDocuments(owner),2);
});

test('reconnection recovers several missed days from last sync and replay never duplicates saved tasks', async () => {
  const owner={...scope,tenantId:'ALSO'};
  await db.collection('users').updateOne({_id:new ObjectId(scope.userId)},{$set:{tenantId:'ALSO'}});
  const oldAt=new Date(+now-10*86400000);
  const [original]=await processMessages([message('synced',0,{at:oldAt})],owner);
  await service.col('drafts').updateOne({_id:original._id},{$set:{state:'approved',hubspot:{state:'saved',ticketId:'keep'}}});
  await service.captureHistoryResume(owner);
  const missed=message('missed-five-days',0,{at:new Date(+now-5*86400000)});
  await service.ingest(owner,missed,{historical:true});
  assert.equal((await service.col('messages').findOne({...owner,id:missed.id})).catchup,true);
  // A second reconnection cannot invalidate accepted but unprocessed evidence.
  await service.captureHistoryResume(owner);
  now=new Date(+now+180001);await service.runOne(async()=>{},owner);
  assert.equal(await service.col('drafts').countDocuments({...owner,state:'pending'}),1);
  const finished = await service.col('jobs').findOne(owner);
  assert.equal((await service.ingest(owner,missed,{historical:true})).duplicate,true);
  assert.equal((await service.col('jobs').findOne(owner)).generation,finished.generation);
  now=new Date(+now+180001);await service.runOne(async()=>{},owner);
  assert.equal(await service.col('drafts').countDocuments(owner),2);
  assert.equal((await service.col('drafts').findOne({_id:original._id})).hubspot.ticketId,'keep');
});

test('history import repair archives only untouched old-only drafts and is recoverable and repeatable', async () => {
  const { repair } = require('../scripts/repair_support_history_import.cjs');
  const owner={...scope,tenantId:'ALSO'}, start=new Date(+now-1000), oldAt=new Date(+now-5*86400000);
  await db.collection('users').updateOne({_id:new ObjectId(scope.userId)},{$set:{tenantId:'ALSO'}});
  for(let i=0;i<5;i++) await service.ingest(owner,message('archive-'+i,0,{jid:i+'@lid',at:oldAt}),{historical:true});
  await service.history(owner,new Date(+oldAt-1000).toISOString(),new Date(+oldAt+1000).toISOString());
  now=new Date(+now+180001);
  while(await service.runOne(async()=>{},owner)) {}
  const rows=await service.col('drafts').find(owner).sort({jid:1}).toArray();
  await service.col('drafts').updateOne({_id:rows[0]._id},{$push:{events:{action:'edited',by:owner.userId}}});
  await service.col('drafts').updateOne({_id:rows[1]._id},{$set:{hubspot:{state:'saved',ticketId:'keep'}}});
  await service.ingest(owner,message('recent-keep',0,{jid:rows[2].jid,at:new Date(+now-3600000)}),{historical:true});
  const recent=await service.col('messages').findOne({...owner,id:'recent-keep'});
  await service.col('drafts').updateOne({_id:rows[2]._id},{$push:{messageIds:recent._id}});
  const options={scope:owner,start,end:new Date(+now+1000),boundary:new Date(+oldAt+86400000)};
  assert.equal((await repair(db,vault,options)).archiveDrafts,2);
  assert.equal(await service.col('drafts').countDocuments({...owner,state:'ignored'}),0);
  const result=await repair(db,vault,{...options,apply:true});
  assert.equal(result.archived,2);assert.equal(result.conflicts,0);
  assert.equal(await service.col('drafts').countDocuments({...owner,state:'ignored'}),2);
  for(const row of rows.slice(3)) {
    const id='history-import-v1:draft:'+row._id, backup=await service.col('audit').findOne({_id:id});
    assert.equal(vault.open(backup.snapshot,id)._id,row._id);
    assert.equal(vault.open(backup.snapshot,id).state,'pending');
  }
  assert.equal((await repair(db,vault,{...options,apply:true})).archived,0);
});
test('AI task analysis creates a title and operational summary under the dedicated token-control type', async () => {
  service.titleAnalyzer = { run: async () => ({ subject: 'Corregir impresión de facturas', description: 'El cliente informa que la factura no se imprime. Queda pendiente revisar la configuración de impresión.', model: 'fixture-ai', inputTokens: 40, outputTokens: 8, totalTokens: 48 }) };
  const [draft] = await processMessages([message('ai-title', 0, { text: 'Esto no aparece, así que lo vuelvo a generar.' })]);
  assert.equal(draft.fields.subject, 'Corregir impresión de facturas');
  assert.match(draft.fields.description, /Queda pendiente/);
  assert.match(draft.source.description, /Esto no aparece/);
  assert.doesNotMatch(draft.fields.description, /Esto no aparece/);
  const usage = await db.collection('ai_token_usage_log').findOne({ tenantId: scope.tenantId, channelType: 'whatsapp_tasks' });
  assert.equal(usage.meta.usageType, 'whatsapp_task_summary');
  assert.equal(usage.totalTokens, 48);
});
test('old generated task titles are repaired without overwriting a human title', async () => {
  let calls = 0;
  service.titleAnalyzer = { run: async () => { calls++; return { subject: 'Coordinar entrega de mercadería pendiente', description: 'Se debe coordinar la entrega de mercadería que continúa pendiente.', model: 'fixture-ai', inputTokens: 20, outputTokens: 6, totalTokens: 26 }; } };
  let [draft] = await processMessages([message('old-title', 0, { text: 'Después sigo teniendo el tema de la mercadería pendiente de entrega.' })]);
  await service.col('drafts').updateOne({ _id: draft._id }, { $set: { analyzerVersion: 'support-task-groups-v4' } });
  assert.equal(await service.repairTitle(scope), true);
  [draft] = await service.listDrafts(scope); assert.equal(draft.fields.subject, 'Coordinar entrega de mercadería pendiente'); assert.match(draft.fields.description, /coordinar la entrega/);
  await service.editDraft(scope, draft._id, draft.revision, { subject: 'Título definido por la persona' });
  await service.col('drafts').updateOne({ _id: draft._id }, { $set: { analyzerVersion: 'support-task-groups-v4' } });
  assert.equal(await service.repairTitle(scope), true);
  [draft] = await service.listDrafts(scope); assert.equal(draft.fields.subject, 'Título definido por la persona'); assert.equal(calls, 2);
});
test('opening an edited legacy task preserves even a description copied from its source conversation', async () => {
  let summary = 'Resumen inicial.';
  service.titleAnalyzer = { run: async () => ({ subject: 'Título de IA', description: summary, model: 'fixture-ai', inputTokens: 10, outputTokens: 5, totalTokens: 15 }) };
  let [draft] = await processMessages([message('legacy-description', 0, { text: 'Necesito revisar la configuración del servidor.' })]);
  await service.editDraft(scope, draft._id, draft.revision, { subject: 'Título definido por el usuario', description: draft.source.description, category: 'Soporte Servidor Virtual' });
  [draft] = await service.listDrafts(scope);
  const differentSource = { ...draft.source, description: 'Conversación de origen:\n' + draft.source.description };
  await service.col('drafts').updateOne({ _id: draft._id }, { $set: { source: service.vault.seal(differentSource, draft._id + ':source') } });
  summary = 'El cliente solicita revisar la configuración del servidor. Queda pendiente realizar el diagnóstico.';
  assert.equal(await service.summarizeDraft(scope, draft._id), true);
  [draft] = await service.listDrafts(scope);
  assert.equal(draft.fields.subject, 'Título definido por el usuario');
  assert.equal(draft.fields.category, 'Soporte Servidor Virtual');
  assert.match(draft.fields.description, /2026-09-01T11:00:00.000Z Contacto: Necesito revisar/);
  assert.match(draft.source.description, /Necesito revisar/);
});

test('discarded conversations have evidence, a separate scoped view, and populate fields when later history reveals a task', async () => {
  const [generated] = await processMessages([message('greeting', 0, { text: 'Buen día' })]);
  await service.col('drafts').updateOne({ _id: generated._id }, { $set: { state: 'ignored', analyzerVersion: 'manager-rules-v1' } });
  const [discarded] = await service.listDrafts(scope, null, 'ignored');
  assert.equal(discarded.state, 'ignored');
  assert.match(discarded.source.description, /Buen día/);
  assert.equal((await service.listDrafts(scope, null, 'tasks')).length, 0);
  assert.equal((await service.listDrafts(scope, null, 'ignored')).length, 1);
  assert.equal((await service.listDrafts(other, null, 'ignored')).length, 0);
  assert.match((await service.evidence(scope, discarded._id)).description, /Buen día/);
  await assert.rejects(() => service.evidence(other, discarded._id), /not_found/);
  await assert.rejects(() => service.listDrafts(scope, null, 'invalid'), /invalid_draft_view/);
  await processMessages([message('problem', 30)]);
  const [draft] = await service.listDrafts(scope, null, 'tasks');
  assert.equal(draft._id, discarded._id);
  assert.equal(draft.state, 'pending');
  assert.match(draft.fields.subject, /Manager/);
  assert.match(draft.fields.description, /Buen día/);
  assert.equal(draft.sourceChanged, false);
  assert.equal((await service.listDrafts(scope, null, 'ignored')).length, 0);
});

test('more history keeps a non-excluded conversation available for review', async () => {
  await processMessages([message('greeting', 0, { text: 'Hola' })]);
  await processMessages([message('reply', 30, { text: 'Buen día', fromMe: true })]);
  assert.equal((await service.listDrafts(scope, null, 'tasks')).length, 1);
  const [draft] = await service.listDrafts(scope, null, 'tasks');
  assert.match(draft.source.description, /Buen día/);
});

test('history requested before sync processes later messages only within the selected period and owner', async () => {
  const from = '2026-09-01T10:00:00Z', to = '2026-09-01T12:00:00Z';
  assert.equal((await service.history(scope, from, to)).messages, 0);
  await service.ingest(scope, message('older', -7200, { at: new Date(+now - 25 * 86400000) }), { historical: true });
  assert.equal(await service.col('jobs').countDocuments(scope), 0);
  await service.ingest(other, message('other-history', 0, { at: new Date(+now - 25 * 86400000) }), { historical: true });
  assert.equal(await service.col('jobs').countDocuments(other), 0);
  await service.ingest(scope, message('in-range'), { historical: true });
  now = new Date(+now + 1001); await service.runOne();
  const [draft] = await service.listDrafts(scope);
  assert.equal(draft.messageIds.length, 1);
  assert.equal((await service.historyStatus(scope, from, to)).done, 1);
  assert.equal((await service.historyStatus(other, from, to)).done, 0);
  assert.equal((await service.history(scope, from, to)).messages, 1);
});
test('history works with the strict MongoDB Stable API used by Asisto', async () => {
  await service.ingest(scope, message('strict-history'));
  const strict = await new MongoClient(mongo.getUri(), { serverApi: { version: '1', strict: true } }).connect();
  try {
    const strictService = new SupportService(strict.db('support_test'), vault, { now: () => now });
    assert.equal((await strictService.history(scope, '2026-09-01T10:00:00Z', '2026-09-01T12:00:00Z')).conversations, 1);
    assert.equal((await strictService.history(other, '2026-09-01T10:00:00Z', '2026-09-01T12:00:00Z')).conversations, 0);
  } finally { await strict.close(); }
});
test('manual identity flows into a draft and permits local approval with no HubSpot IDs or token', async () => {
  const identity = await service.rememberContact(scope, { jid: '123@s.whatsapp.net', company: 'Empresa de prueba', contact: 'Contacto de prueba' });
  assert.equal(identity.source, 'manual');
  assert.equal(await service.col('memory').findOne(other), null);
  assert.equal(await service.col('memory').findOne(foreign), null);
  const [draft] = await processMessages([message('local-only')]);
  assert.equal(draft.fields.company, identity.company);
  assert.equal(draft.fields.contact, identity.contact);
  assert.equal(draft.fields.companyId, ''); assert.equal(draft.fields.contactId, '');
  assert.equal(draft.fields.identitySource, 'manual');
  const approval = await service.editDraft(scope, draft._id, draft.revision, { proposedAction: 'create' }, true);
  assert.equal(approval.state, 'approved'); assert.equal(approval.remoteWrite, false);
  assert.equal(await service.col('integrations').countDocuments(), 0);
});

test('manual identity edits clear previous remote verification and reject fabricated verification', async () => {
  await service.col('memory').insertOne({ ...scope, jid: '123@s.whatsapp.net', companyId: 'remote-1', contactId: 'remote-2', verifiedAt: now, source: 'hubspot' });
  await service.rememberContact(scope, { jid: '123@s.whatsapp.net', company: 'Otra empresa', contact: 'Nombre manual' });
  const identity = await service.col('memory').findOne(scope);
  assert.equal(identity.source, 'manual'); assert.equal(identity.companyId, undefined); assert.equal(identity.contactId, undefined); assert.equal(identity.verifiedAt, undefined);
  assert.equal(identity.events.at(-1).action, 'identity_recorded_manually');
  await assert.rejects(() => service.rememberContact(scope, { jid: '123@s.whatsapp.net', company: 'Nombre', source: 'hubspot' }), /manual_identity_fields_only/);
  await assert.rejects(() => service.rememberContact(scope, { jid: '123@s.whatsapp.net', company: '  ' }), /company_required/);
});

test('deferred HubSpot phase rejects all connection endpoints before invoking the remote client', async () => {
  let remoteCalls = 0;
  const app = express();
  app.use((req, res, next) => { req.user = { uid: scope.userId, tenantId: scope.tenantId, role: 'admin', allowedPages: ['support'] }; next(); });
  app.use('/api/support', createRouter({ getService: async () => service, publicOrigin: 'https://asisto.example', hubspotEnabled: false, hubspotFactory: () => { remoteCalls++; throw new Error('unexpected_remote_call'); } }));
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/support`;
  const headers = { 'Content-Type': 'application/json', Origin: 'https://asisto.example', 'X-Asisto-Support': '1' };
  try {
    assert.deepEqual(await (await fetch(base + '/capabilities')).json(), { hubspotEnabled: false, ...scope });
    for (const [path, method] of [['/hubspot', 'PUT'], ['/hubspot/metadata', 'GET'], ['/hubspot/companies/123/tickets', 'GET'], ['/memory/verify', 'PUT']]) {
      const response = await fetch(base + path, { method, headers, ...(method === 'PUT' ? { body: '{}' } : {}) });
      assert.equal(response.status, 409); assert.equal((await response.json()).error, 'hubspot_deferred');
    }
    const saved = await fetch(base + '/memory', { method: 'PUT', headers, body: JSON.stringify({ jid: '123@s.whatsapp.net', company: 'Empresa manual', contact: 'Contacto manual' }) });
    assert.equal(saved.status, 200); assert.equal((await saved.json()).source, 'manual');
    assert.equal(remoteCalls, 0);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
test('upgraded analysis recovers an old discarded task even when its message fingerprint is unchanged', async () => {
  const rows = [message('totals', 0, { text: 'Necesitaría un totalizador por cuenta entre fechas para revisar gastos.' }), message('guidance', 60, { fromMe: true, text: 'Tenés que ir al módulo de contabilidad para sumas y saldos. Ahora te paso un video.' })];
  const [draft] = await processMessages(rows);
  const old = { ...draft.fields, result: 'ignored', subject: '', description: '', reason: 'no_explicit_manager_task' };
  await service.col('drafts').updateOne({ _id: draft._id }, { $set: { analyzerVersion: 'manager-rules-v1', state: 'ignored', fields: vault.seal(old, draft._id), source: vault.seal(old, draft._id + ':source') } });
  await service.history(scope, '2026-09-01T10:00:00Z', '2026-09-01T12:00:00Z');
  await service.runOne();
  const [recovered] = await service.listDrafts(scope, null, 'tasks');
  assert.equal(recovered._id, draft._id);
  assert.equal(recovered.fingerprint, draft.fingerprint);
  assert.equal(recovered.state, 'pending');
  assert.equal(recovered.fields.subject, 'Totalizador de gastos por cuenta y período');
  assert.equal(recovered.fields.status, 'En Proceso');
  assert.equal(recovered.revision, 2);
  assert.equal((await service.listDrafts(scope, null, 'ignored')).length, 0);
});
test('historical fragments consolidate idempotently while retaining their records and one human edit', async () => {
  const input = [message('request', 0, { text: 'Necesito revisar el stock para cargar una venta' }), message('reply', 180, { text: 'Revisemos la cuenta contable', fromMe: true }), message('ack', 2700, { text: 'Dale, ya te paso' })];
  for (const row of input) await service.ingest(scope, row);
  const messages = await service.col('messages').find(scope).sort({ at: 1 }).toArray();
  for (const [index, row] of messages.entries()) {
    const id = scopedId(scope, 'draft', row._id), fields = { subject: index === 1 ? 'Título revisado' : input[index].text, contact: '', messageDate: row.at.toISOString(), proposedAction: 'review' };
    await service.col('drafts').insertOne({ _id: id, ...scope, jid: row.jid, messageIds: [row._id], fingerprint: hash([row._id]), analyzerVersion: 'support-documentation-v3', state: 'pending', revision: 1, fields: vault.seal(fields, id), source: vault.seal(fields, id + ':source'), createdAt: now, events: [{ action: index === 1 ? 'edited' : 'generated' }] });
  }
  await service.history(scope, '2026-09-01T10:00:00Z', '2026-09-01T12:00:00Z'); await service.runOne();
  const [draft] = await service.listDrafts(scope);
  assert.equal((await service.listDrafts(scope)).length, 1);
  assert.equal(draft.fields.subject, 'Título revisado');
  assert.equal(draft.messageIds.length, 3); assert.equal(draft.mergedDraftIds.length, 2);
  assert.match(draft.source.description, /Dale, ya te paso/);
  assert.equal(draft.sourceChanged, true);
  const merged = await service.col('drafts').findOne({ ...scope, state: 'merged' });
  assert.equal(merged.mergedInto, draft._id);
  await assert.rejects(() => service.editDraft(scope, merged._id, merged.revision, { subject: 'stale form' }), /draft_merged/);
  await service.history(scope, '2026-09-01T10:00:00Z', '2026-09-01T12:00:00Z'); await service.runOne();
  assert.equal((await service.listDrafts(scope)).length, 1);
  assert.equal((await service.listDrafts(scope))[0].revision, draft.revision);
});

test('late WhatsApp names fill blank contacts and preserve manually entered contact names', async () => {
  const [draft] = await processMessages([message('anonymous', 0, { name: '' }), message('later-name', 30, { name: 'Nombre del perfil' })]);
  assert.equal(draft.fields.contact, 'Nombre del perfil');
  await service.col('contacts').insertOne({ _id: scopedId(scope, 'contact', draft.jid), ...scope, jid: draft.jid, name: 'Nombre de agenda' });
  await service.editDraft(scope, draft._id, draft.revision, { contact: '' });
  assert.equal((await service.listDrafts(scope))[0].fields.contact, 'Nombre de agenda');
  const current = await service.col('drafts').findOne({ _id: draft._id });
  await service.editDraft(scope, draft._id, current.revision, { contact: 'Nombre corregido' });
  assert.equal((await service.listDrafts(scope))[0].fields.contact, 'Nombre corregido');
  assert.equal((await service.listDrafts(other)).length, 0);
});

test('WhatsApp groups generate isolated review drafts while broadcasts are ignored', async () => {
  const group = '120363000001-123456@g.us';
  const otherGroup = '120363000002@g.us';
  await processMessages([
    message('same-wa-id', 0, { jid: group, name: 'Soporte Norte' }),
    message('same-wa-id', 0, { jid: otherGroup, name: 'Soporte Sur' }),
    message('status', 0, { jid: 'status@broadcast' })
  ]);
  const drafts = await service.col('drafts').find(scope).toArray();
  assert.deepEqual(drafts.map(row => row.jid).sort(), [group, otherGroup].sort());
  assert.equal(drafts.find(row => row.jid === group).messageIds.length, 1);
  assert.equal(drafts.find(row => row.jid === otherGroup).messageIds.length, 1);
  assert.equal(await service.col('drafts').countDocuments(other), 0);
  assert.equal(await service.col('messages').countDocuments({ ...scope, jid: 'status@broadcast' }), 0);
});
