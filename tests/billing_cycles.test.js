// Asisto | Pruebas sintéticas de períodos y aislamiento, 5.00.385 | 2026-12-30
'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient } = require('mongodb');
const express = require('express');
const { JSDOM } = require('jsdom');
const Excel = require('exceljs');
const { periods, report, minimumFor, setMinimum } = require('../billing_cycles');
const { mountCycleRoutes } = require('../billing_cycle_routes');
const stats = require('../token_control_stats');
const { renderTokenControlPage } = stats;
const rates = { ...stats, loadOfficialUsdArsRate: async () => ({ ok:true,rate:1500,quotedDate:'2026-12-30' }) };
const now = new Date('2026-12-30T15:00Z');
let mongo, client, db, server, url;
const day = value => new Date('2026-12-'+value+'Z');
const admin = {role:'superadmin',uid:'x',tenantId:'AAA'};
const user = tenantId => ({role:'admin',uid:'u',tenantId});
const request = (path,role='AAA',opts={}) => fetch(url+path,{...opts,headers:{'x-actor':role,...opts.headers}});

before(async () => {
  mongo = await MongoMemoryServer.create();
  client = await MongoClient.connect(mongo.getUri());
  db = client.db('synthetic');
  await db.collection('tenant_config').insertMany([
    {_id:'AAA',nom_emp:'Principal',consumption_domains:['BBB','BBB']},
    {_id:'BBB',nom_emp:'Oculto'}, {_id:'CCC'}, {_id:'DDD'}, {_id:'EEE'}, {_id:'FFF'}
  ]);
  await db.collection('monetization_config').insertMany([
    {_id:'AAA',billingEnabled:true}, {_id:'BBB',billingEnabled:true},
    {_id:'CCC',billingEnabled:true}, {_id:'DDD',billingEnabled:false},
    {_id:'EEE',billingEnabled:true}
  ]);
  const beforeCut = day('20T02:59:59.999'), afterCut = day('20T03:00:00');
  const testWindow = (tenantId,windowStartedAt,amount,times) => ({tenantId,windowStartedAt,currency:'ARS',amount,
    contact:'contact',numeroFrom:'number',messages:times.map(at=>({text:'Mensaje sintético',at}))});
  await db.collection('wa_api_message_windows').insertMany([
    testWindow('AAA',beforeCut,50,[beforeCut,day('20T03:12:00')]),
    testWindow('BBB',afterCut,20,[afterCut,day('20T03:00:06'),day('20T04:30:00')]),
    testWindow('CCC',afterCut,12345,[afterCut]),
    testWindow('DDD',afterCut,100,[afterCut])
  ]);
  await db.collection('ai_token_usage_log').insertMany([beforeCut,afterCut].map(createdAt=>({
    createdAt,tenantId:'AAA',kind:'message',inputTokens:100,totalTokens:100,model:'gpt-4o-mini',costUsd:1
  })));
  await db.collection('monetization_events').insertMany([
    {tenantId:'BBB',eventKey:'whatsapp.api_sent',occurredAt:afterCut,billedAmount:85,currency:'ARS'},
    {tenantId:'AAA',eventKey:'whatsapp.api_sent',occurredAt:afterCut,billedAmount:20,currency:'ARS'},
    {tenantId:'AAA',eventKey:'catalog.code_lookup',occurredAt:afterCut,billedAmount:7.17,currency:'ARS'}
  ]);
  const app=express();
  app.use(express.json());
  const auth=require('../auth_ui');
  app.use((req,res,next)=>{
    const k=req.get('x-actor');
    if(k)req.user=k==='root'?admin:user(k);
    next();
  });
  auth.protectRoutes(app);
  mountCycleRoutes(app,auth,(req,res,next)=>next(),async()=>db,rates);
  server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  url='http://127.0.0.1:'+server.address().port+'/api/token-control/billing';
});

after(async () => {
  server?.close();await client?.close();await mongo?.stop();
});

test('20 a las 00 de Argentina, diciembre/enero, febrero y comparación equivalente',()=>{
  assert.equal(periods(undefined,day('20T02:59:59.999')).active.key,'2026-11');
  const p=periods(undefined,day('20T03:00:00'));
  assert.equal(p.active.key,'2026-12');assert.equal(p.active.to,'2027-01-19');
  assert.equal(periods('',now).previous.cut,'2026-11-30');
  assert.equal(periods('',new Date('2028-03-19T13:00Z')).previous.cut,'2028-02-17');
  for(const invalid of ['2026-13','2027-01','invalid',['2026-12']])assert.throws(()=>periods(invalid,now));
});

test('un solo mínimo, mensajes en su fecha, cobro por ventana, IA y otros sin duplicar',async()=>{
  const result=await report(db,{owner:'AAA',compare:true,now},rates);
  assert.equal(result.rows.length,1);
  const r=result.rows[0];
  assert.equal(r.messages,3);assert.equal(r.windows,1);assert.equal(r.wa,20);
  assert.equal(r.ai,1500);assert.equal(r.extra,7.17);
  assert.equal(r.usage,1527.17);assert.equal(r.minimum,10000);
  assert.equal(r.adjustment,8472.83);assert.equal(r.total,10000);
  assert.doesNotMatch(JSON.stringify(result),/BBB|CCC|Oculto|tokens|company|cost|markup|history|contact|real_cost/i);
  const prior=await report(db,{owner:'AAA',key:'2026-11',now},rates);
  assert.equal(prior.rows[0].minimum,0);assert.equal(prior.rows[0].total,1550);
  assert.equal(prior.rows[0].messages,1);
});

test('excluye desactivados y sin configuración, respeta mínimo aun sin actividad y consumo mayor',async()=>{
  const {rows,totals}=await report(db,{admin:true,now},rates);
  assert.equal(rows.length,5);assert.equal(totals.count,3);assert.equal(totals.excluded,2);
  assert.equal(totals.total,32345);
  assert.equal(rows.find(r=>r.owner==='DDD').total,0);
  assert.equal(rows.find(r=>r.owner==='EEE').total,10000);
  assert.equal(rows.find(r=>r.owner==='CCC').adjustment,0);
  assert.ok(rows.every(r=>r.minimum===10000));
});

test('si falta cotización no se sustituye por el mínimo',async()=>{
  const r=await report(db,{admin:true,now},{...rates,loadOfficialUsdArsRate:async()=>({ok:false})});
  assert.equal(r.totals.total,null);assert.equal(r.totals.pending,1);
  assert.equal(r.rows.find(row=>row.owner==='AAA').total,null);
});

test('sesión obligatoria por titular para consulta y descarga, sin escalar a otro dominio',async()=>{
  for (const query of ['?view=admin','?owner=CCC','?tenantId=CCC&format=xlsx','?owner=AAA&format=pdf']){
    assert.equal((await request(query)).status,403);
  }
  assert.equal((await request('','BBB')).status,403);
  assert.equal((await request('','UNKNOWN')).status,403);
  assert.equal((await request('/minimum/AAA','AAA',{method:'PUT'})).status,403);
  assert.equal((await request('/minimum/AAA','root',{method:'PUT'})).status,403);
  assert.equal((await request('?format=xxx')).status,400);
  const data=await (await request('?compare=1')).json();
  assert.equal(data.rows[0].owner,'AAA');assert.ok(data.previous);
  assert.doesNotMatch(JSON.stringify(data),/BBB|CCC|Oculto|company|tokens/);
});

// Recorrido de la apertura directa, sin seguir redirecciones ni sustituir la URL.
async function directPage(response,expectedUrl,originalKey){
  assert.equal(response.status,200);
  assert.equal(response.headers.get('location'),null);
  assert.equal(response.headers.get('referrer-policy'),'no-referrer');
  assert.match(response.headers.get('cache-control'),/no-store/);
  assert.equal(response.url,expectedUrl.href);
  const html=await response.text();
  assert.ok(!html.includes(originalKey) && !html.includes(encodeURIComponent(originalKey)));
  const dom=new JSDOM(html,{runScripts:'outside-only',url:response.url});
  const w=dom.window;
  let credential;
  try{
    w.fetch=(path,options)=>{
      assert.equal(new URL(path,url).pathname,'/mis-consumos/datos');
      assert.ok(!path.includes('apiKey='));
      credential=options.headers['X-API-Key'];
      return fetch(new URL(path,url),options);
    };
    w.eval(w.document.scripts[0].textContent);
    for(let i=0;i<150 && !w.document.getElementById('notice').hidden;i++) await new Promise(done=>setTimeout(done,20));
    assert.ok(w.document.getElementById('notice').hidden,w.document.getElementById('notice').textContent);
    assert.equal(w.location.href,expectedUrl.href);
    assert.ok(credential);
    return credential;
  }finally{w.close();}
}

test('Mis consumos sin sesión controla cada consulta, comparación y archivo por clave del titular',async()=>{
  const configure=(action,revision,actor='root',owner='AAA',extra={})=>request('/link/'+owner,actor,{
    method:'POST',headers:{'content-type':'application/json','X-Asisto-Billing':'1',...extra},body:JSON.stringify({action,revision})
  });
  const publicUrl=path=>new URL('/mis-consumos'+path,url);
  assert.equal((await fetch(url,{redirect:'manual'})).status,302);
  assert.equal((await configure('issue',0,'AAA')).status,403);
  assert.equal((await configure('issue',0,'root','BBB')).status,404);
  assert.equal((await configure('issue',0,'root','AAA',{'sec-fetch-site':'cross-site'})).status,403);
  assert.equal((await configure('issue',0,'root','AAA',{'X-Asisto-Billing':''})).status,403);
  assert.deepEqual(await (await configure('status')).json(),{ok:true,revision:0,active:false});
  const issued=await (await configure('issue',0)).json();
  const link=new URL(issued.path,url), key=new URLSearchParams(link.hash.slice(1)).get('apiKey');
  assert.equal(link.pathname+link.search,'/mis-consumos?dominio=AAA');
  const page=await fetch(link,{redirect:'manual'});
  assert.equal(page.status,200);
  assert.match(page.headers.get('cache-control'),/no-store/);
  assert.equal(page.headers.get('referrer-policy'),'no-referrer');
  const html=await page.text();
  assert.ok(!html.includes(key) && !html.includes('id="webLink"'));
  assert.ok(!JSON.stringify(await db.collection('billing_web_links').findOne({_id:'AAA'})).includes(key));
  assert.deepEqual(await (await configure('status')).json(),{ok:true,revision:1,active:true});
  const direct=await fetch(publicUrl('?tenantId=aaa&apiKey='+key),{redirect:'manual'});
  assert.equal(await directPage(direct,publicUrl('?tenantId=aaa&apiKey='+key),key),key);
  const denied=await fetch(publicUrl('?dominio=CCC&key='+key));
  assert.equal(denied.status,403);
  assert.match(denied.headers.get('content-type'),/text\/html/);
  const deniedHtml=await denied.text();
  assert.match(deniedHtml,/No pudimos validar el acceso/);
  assert.ok(!deniedHtml.includes(key));
  const get=(q='',headers={})=>fetch(publicUrl('/datos?dominio=AAA'+q),{headers:{'x-api-key':key,...headers},redirect:'manual'});
  assert.equal((await fetch(publicUrl('/datos?dominio=AAA'))).status,403);
  assert.equal((await get('',{'x-api-key':'x'.repeat(43)})).status,403);
  for(const q of ['&view=admin','&owner=CCC','&tenantId=AAA','&dominio=CCC','&tenant=CCC','&apiKey='+key]){
    assert.equal((await get(q,{'x-actor':'root'})).status,403);
  }
  assert.equal((await get('',{'x-tenant-id':'CCC'})).status,403);
  for(const format of ['','&format=xlsx','&format=pdf']){
    const r=await fetch(publicUrl('/datos?dominio=CCC&compare=1'+format),{headers:{'x-api-key':key,'x-actor':'root'}});
    assert.equal(r.status,403);
  }
  const data=await (await get('&compare=1')).json();
  assert.equal(data.rows[0].owner,'AAA');
  assert.equal(data.previous.rows[0].owner,'AAA');
  assert.doesNotMatch(JSON.stringify(data),/BBB|CCC|Oculto|company|tokens|revision/);
  const book=new Excel.Workbook();
  await book.xlsx.load(Buffer.from(await (await get('&format=xlsx&compare=1')).arrayBuffer()));
  assert.equal(book.worksheets.length,2);
  for(const sheet of book.worksheets)assert.doesNotMatch(JSON.stringify(sheet.getSheetValues()),/CCC|BBB|DDD|Oculto|Principal/);
  assert.match((await get('&format=pdf')).headers.get('content-type'),/application\/pdf/);
  assert.equal((await configure('issue',0)).status,409);
  const changed=await (await configure('issue',1)).json();
  assert.equal((await get()).status,403);
  const next={'x-api-key':new URLSearchParams(new URL(changed.path,url).hash.slice(1)).get('apiKey')};
  assert.equal((await get('',next)).status,200);
  assert.equal((await configure('revoke',2)).status,200);
  assert.equal((await get('&format=pdf',next)).status,403);
});

test('usa la key ya configurada, incluso repetida, sin copiarla a la URL final ni cruzar titulares',async t=>{
  const old=process.env.AUTH_COOKIE_SECRET;
  process.env.AUTH_COOKIE_SECRET=require('node:crypto').randomBytes(32).toString('hex');
  const key='Ejemplo &+#?=ñ';
  const owners=['AAA','CCC','BBB'];
  const config=db.collection('tenant_config');
  const links=db.collection('billing_web_links');
  const before=await links.find({}).toArray();
  t.after(async()=>{
    if(old===undefined) delete process.env.AUTH_COOKIE_SECRET; else process.env.AUTH_COOKIE_SECRET=old;
    await config.updateMany({_id:{$in:owners}},{$unset:{key:1}});
  });
  await config.updateMany({_id:{$in:owners}},{$set:{key}});
  const open=(id,k=key,field='apiKey')=>fetch(new URL('/mis-consumos?tenantId='+id+'&'+field+'='+encodeURIComponent(k),url),{redirect:'manual'});
  const read=(id,k,extra='')=>fetch(new URL('/mis-consumos/datos?dominio='+id+extra,url),{headers:{'X-API-Key':k},redirect:'manual'});
  const a=await open('aaa'),c=await open('CCC',key,'key');
  const proof=await directPage(a,new URL('/mis-consumos?tenantId=aaa&apiKey='+encodeURIComponent(key),url),key);
  const other=await directPage(c,new URL('/mis-consumos?tenantId=CCC&key='+encodeURIComponent(key),url),key);
  const path='/mis-consumos?dominio=AAA#apiKey='+proof;
  assert.ok(proof && other && proof!==other);
  assert.equal((await open('BBB')).status,403);
  assert.equal((await open('AAA','')).status,403);
  assert.equal((await open('AAA',key+'x')).status,403);
  assert.equal((await open('FFF')).status,403);
  assert.equal((await open('AAA&dominio=CCC')).status,403);
  const status=await request('/link/AAA','root',{method:'POST',headers:{'Content-Type':'application/json','X-Asisto-Billing':'1'},body:'{"action":"status"}'});
  const link=await status.json();
  assert.equal(link.domainKey,true);assert.equal(link.path,path);
  assert.ok(!JSON.stringify(link).includes(key));
  const reportA=await (await read('AAA',proof,'&compare=1')).json();
  assert.deepEqual(reportA.rows.map(r=>r.owner),['AAA']);
  assert.deepEqual(reportA.previous.rows.map(r=>r.owner),['AAA']);
  assert.equal((await (await read('CCC',other)).json()).rows[0].owner,'CCC');
  for(const extra of ['','&format=pdf','&compare=1&format=xlsx']){
    assert.equal((await read('CCC',proof,extra)).status,403);
    assert.equal((await read('AAA',proof,extra)).status,200);
  }
  assert.equal((await config.findOne({_id:'AAA'})).key,key);
  assert.deepEqual(await links.find({}).toArray(),before);
  await config.updateOne({_id:'AAA'},{$set:{key:'abcd'}});
  assert.equal((await read('AAA',proof)).status,403);
  assert.equal((await open('AAA')).status,403);
  assert.equal((await read('AAA','abcd')).status,200);
  assert.equal((await read('CCC',other)).status,200);
});

test('la clave de la ventana QR abre sólo el consolidado pedido y la firma no sirve para otro titular',async t=>{
  for(const name of ['WWEB_API_KEY','DOMAIN_STATUS_API_KEY','AUTH_COOKIE_SECRET']){
    const saved=process.env[name];
    t.after(()=>{if(saved===undefined) delete process.env[name]; else process.env[name]=saved;});
  }
  const crypto=require('node:crypto');
  const qrKey='QR prueba &+#=', tenantKey='clave local de prueba';
  const secret=crypto.randomBytes(32).toString('hex');
  process.env.AUTH_COOKIE_SECRET=secret;
  process.env.WWEB_API_KEY=qrKey;
  process.env.DOMAIN_STATUS_API_KEY='estado-independiente';
  const tenants=db.collection('tenant_config');
  await tenants.updateOne({_id:'AAA'},{$set:{key:tenantKey}});
  t.after(()=>tenants.updateOne({_id:'AAA'},{$unset:{key:1}}));
  const before=await db.collection('billing_web_links').find({}).toArray();
  const page=(q,headers={})=>fetch(new URL('/mis-consumos?'+q,url),{redirect:'manual',headers});
  const open=(id,key=qrKey)=>page(new URLSearchParams({tenantId:id,apiKey:key}));
  const read=(id,key,q='')=>fetch(new URL('/mis-consumos/datos?dominio='+id+q,url),
    {redirect:'manual',headers:{'X-API-Key':key}});
  const res=await open('aaa');
  const expected=new URL('/mis-consumos?'+new URLSearchParams({tenantId:'aaa',apiKey:qrKey}),url);
  const proof=await directPage(res,expected,qrKey);
  assert.match(proof,/^v1\./);
  const path='/mis-consumos?dominio=AAA#apiKey='+proof;
  const viaHeader=await page('dominio=AAA',{'X-API-Key':qrKey});
  assert.deepEqual(await viaHeader.json(),{ok:true,path});
  assert.match(viaHeader.headers.get('cache-control'),/no-store/);
  assert.equal((await page('tenantId=AAA&key=otra',{'X-API-Key':qrKey})).status,403);
  assert.equal((await page('tenantId=AAA&view=admin',{'X-API-Key':qrKey})).status,403);
  assert.equal((await open('BBB')).status,403);
  assert.equal((await open('UNKNOWN')).status,403);
  assert.equal((await open('CCC')).status,200); // Titular sin key local.
  assert.equal((await open('AAA',process.env.DOMAIN_STATUS_API_KEY)).status,403);
  const data=await (await read('AAA',proof,'&compare=1')).json();
  assert.deepEqual(data.rows.map(r=>r.owner),['AAA']);
  assert.deepEqual(data.previous.rows.map(r=>r.owner),['AAA']);
  assert.equal((await read('AAA',qrKey)).status,200);
  for(const q of ['','&format=pdf','&compare=1&format=xlsx']){
    assert.equal((await read('CCC',proof,q)).status,403);
    assert.equal((await read('AAA',proof,q)).status,200);
  }
  const previous='v1.'+crypto.createHmac('sha256',secret)
    .update(JSON.stringify(['asisto:billing:read:v1','AAA',tenantKey])).digest('base64url');
  assert.notEqual(proof,previous);
  assert.equal((await read('AAA',previous)).status,200);
  assert.equal((await open('AAA',tenantKey)).status,200);
  process.env.WWEB_API_KEY='';
  assert.equal((await open('AAA')).status,403);
  assert.equal((await read('AAA',proof)).status,403);
  assert.equal((await read('AAA',previous)).status,200);
  assert.equal((await tenants.findOne({_id:'AAA'})).key,tenantKey);
  assert.deepEqual(await db.collection('billing_web_links').find({}).toArray(),before);
});

test('periodos vencidos y montos inválidos se rechazan, mínimo cero se conserva y se detectan ediciones simultáneas',async()=>{
  const input={period:'2026-12',amount:0,revision:0};
  for(const amount of [null,-1,1.234,'5',true,NaN]){
    await assert.rejects(setMinimum(db,'DDD',{...input,amount},admin,now),{status:400});
  }
  await assert.rejects(setMinimum(db,'DDD',{...input,period:'2026-11'},admin,now),{status:409});
  await assert.rejects(setMinimum(db,'BBB',input,admin,now),{status:404});
  await setMinimum(db,'DDD',input,admin,now);
  await assert.rejects(setMinimum(db,'DDD',input,admin,now),{status:409});
  const stored=await db.collection('billing_minimums').findOne({_id:'DDD'});
  assert.equal(minimumFor(stored,'2027-01'),0);
  assert.equal((await db.collection('monetization_config').findOne({_id:'DDD'})).billingEnabled,false);
  await setMinimum(db,'DDD',{period:'2027-01',amount:500,revision:1},admin,new Date('2027-01-21T06:00Z'));
  const updated=await db.collection('billing_minimums').findOne({_id:'DDD'});
  assert.equal(minimumFor(updated,'2026-12'),0);assert.equal(minimumFor(updated,'2027-01'),500);
});

test('el superadmin configura un mínimo sin modificar los cobros ni permitir escrituras cruzadas',async()=>{
  const options={method:'PUT',headers:{'Content-Type':'application/json','X-Asisto-Billing':'1'},
    body:JSON.stringify({period:periods().active.key,amount:333.25,revision:0,billingEnabled:true})};
  assert.equal((await request('/minimum/FFF','root',options)).status,200);
  assert.equal((await request('/minimum/FFF','root',options)).status,409);
  assert.equal((await request('?view=admin&owner=FFF','root').then(r=>r.json())).rows[0].minimum,333.25);
  assert.equal(await db.collection('monetization_config').findOne({_id:'FFF'}),null);
});

test('PDF y Excel reales, filtros y totales numéricos sin información de otros dominios', async()=>{
  const file=await request('?format=xlsx&compare=1');
  const book=new Excel.Workbook();
  await book.xlsx.load(Buffer.from(await file.arrayBuffer()));
  assert.equal(book.worksheets.length,2);
  assert.equal(book.worksheets[0].getCell('A5').value,'AAA');
  assert.equal(typeof book.worksheets[0].getCell('J5').value,'number');
  for(const sheet of book.worksheets)assert.doesNotMatch(JSON.stringify(sheet.getSheetValues()),/CCC|BBB|DDD|Oculto|Principal/);
  const adminFile=await request('?view=admin&format=xlsx','root');
  await book.xlsx.load(Buffer.from(await adminFile.arrayBuffer()));
  const s=book.worksheets[0];
  assert.equal(s.getCell('A8').value,'TOTAL');
  assert.equal(s.getCell('J8').value,s.getCell('J5').value+s.getCell('J6').value+s.getCell('J7').value);
  const pdf=await request('?format=pdf&compare=1');
  assert.equal(pdf.headers.get('content-type'),'application/pdf');
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0,5).toString(),'%PDF-');
});

test('la ventana compacta tiene detalle y comparación en el mismo espacio y el administrador genera listado',async()=>{
  assert.match(renderTokenControlPage(admin),/token-control\/billing/);
  for(const isAdmin of [false,true]){
    const path='/admin/token-control/'+(isAdmin?'billing':'mine');
    const html=await fetch(new URL(path,url),{headers:{'x-actor':isAdmin?'root':'AAA'}}).then(r=>r.text());
    const dom=new JSDOM(html,{runScripts:'outside-only',url:new URL(path,url).href});
    const w=dom.window, el=k=>w.document.getElementById(k);
    w.fetch=async()=>({ok:true,json:()=>report(db,{admin:isAdmin,owner:isAdmin?'':'AAA',compare:true,now},rates)});
    try{
      w.eval(w.document.scripts[0].textContent);
      for(let i=0;i<80 && !el('notice').hidden;i++)await new Promise(done=>setTimeout(done,20));
      assert.ok(el('notice').hidden,el('notice').textContent);
      if(isAdmin){
        assert.equal(el('rows').children.length,5);
        el('generate').click();
        assert.equal(el('rows').children.length,3);
        assert.match(el('foot').textContent,/32.345/);
        assert.ok(!el('files').hidden);
      }else{
        assert.match(el('total').textContent,/10.000/);
        w.document.querySelector('[data-mode=detalle]').click();
        assert.match(el('items').textContent,/8.472,83/);
        w.document.querySelector('[data-mode=comparar]').click();
        assert.match(el('changes').textContent,/Mensajes/);
        assert.equal(w.document.querySelector('#filter'),null);
      }
    }finally{w.close();}
  }
});
