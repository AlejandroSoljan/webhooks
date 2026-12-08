// Asisto | Tablero de aplicaciones con instalaciones y avisos sintéticos
'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const express = require('express');
const {MongoClient} = require('mongodb');
const {MongoMemoryServer} = require('mongodb-memory-server');
const {mountAppCenter} = require('../app_center');
const {range} = require('../app_activity_summary');
const file = name => readFileSync(path.join(__dirname, '..', name), 'utf8');

test('el resumen usa el período argentino, agrupa alias y aísla el dominio', async t => {
  const mongo = await MongoMemoryServer.create();
  t.after(() => mongo.stop());
  const client = await MongoClient.connect(mongo.getUri());
  t.after(() => client.close());
  const db = client.db('test_dashboard');
  const day = '2026-12-08', start = range(day, day).start;
  const before = new Date(+start - 1), tomorrow = new Date(+start + 86400000);
  const device = (installId, createdAt, extra) => ({
    tenantId: 'TEST', installId, createdAt, pushToken: installId, ...extra
  });
  await db.collection('customer_app_devices').insertMany([
    device('original', before, {deviceKey:'stable'}), device('reinstalado', start, {deviceKey:'stable'}),
    device('nuevo', start, {deviceName:'Teléfono de prueba'}), device('web', start, {pushToken:null}),
    device('fecha-desconocida', null), device('ajeno', start, {tenantId:'OTHER'})
  ]);
  const event = (installId, type, at = start, tenantId = 'TEST') => ({tenantId, installId, type, at});
  await db.collection('customer_app_activity').insertMany([
    event('original','app_open'), event('reinstalado','scan_started'), event('nuevo','app_open'),
    event('nuevo','notification_open'), event('nuevo','product_view', tomorrow),
    event('ajeno','app_open', start, 'OTHER')
  ]);
  await db.collection('customer_app_notifications').insertMany([
    {tenantId:'TEST',createdAt:start,successCount:7,failureCount:1},
    {tenantId:'TEST',createdAt:tomorrow,successCount:2},
    {tenantId:'OTHER',createdAt:start,successCount:100}
  ]);

  const app = express();
  mountAppCenter(app, {getDb: async () => db, auth: {requireAuth(req,res,next) {
    req.user = {tenantId:'TEST',role:'admin'}; next();
  }}});
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = (tenant, from, to) => 'http://127.0.0.1:' + server.address().port +
    '/api/customer-notifications/' + tenant + '/center/summary?from=' + from + '&to=' + to;
  const response = await fetch(url('TEST', day, day));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const data = await response.json();
  assert.deepEqual(data.summary, {registered:1, active:2, sessions:2, opened:1, accepted:7, failed:1});
  assert.equal(data.series.length,24);
  assert.deepEqual(data.series[0], {at:day+' 00:00',registered:1,accepted:7,failed:1,
    counts:{app_open:2,scan_started:1,notification_open:1}});
  assert.deepEqual(data.latestRegistrations, [{installId:'nuevo',name:'Teléfono de prueba',at:start.toISOString()}]);
  assert.equal(data.series[23].registered,0);
  assert.equal((await fetch(url('OTHER', day, day))).status,403);
  assert.equal((await fetch(url('TEST','2026-02-30',day))).status,400);
  const empty = await (await fetch(url('TEST','2027-01-01','2027-01-07'))).json();
  assert.equal(empty.series.length,7);
  assert.deepEqual(Object.values(empty.summary), [0,0,0,0,0,0]);
});

test('el tablero carga, cambia de dominio y período, y enlaza alta, ficha y filtros', async t => {
  const dom = new JSDOM(file('app_center_panel.html').replace('{{TENANTS}}',
    '<option>TEST</option><option>OTHER</option>'), {runScripts:'outside-only',url:'https://example.test/'});
  t.after(() => dom.window.close());
  const {window} = dom;
  window.HTMLElement.prototype.scrollIntoView = () => {};
  const now = new Date().toISOString();
  const device = {installId:'uno',name:'Demo',deviceName:'Demo',shortId:'uno',channel:'app',
    recordCount:1,createdAt:now,lastActivityAt:now,pushAvailable:true,sessions7:3,notificationOpens7:1};
  let calls = [], fail = false;
  window.fetch = async (url, options) => {
    calls.push(url);
    assert.ok(!options?.method || options.method === 'GET');
    let result;
    if (url.includes('/summary?')) {
      if (fail) return {ok:false,status:503};
      const hour = new URL(url,'https://example.test').searchParams;
      result = {hour:hour.get('from')===hour.get('to'), summary:{registered:1,active:1,sessions:3,opened:1,accepted:2,failed:1},
        latestRegistrations:[{...device,at:now}], series:[{at:'2026-12-08',registered:1,accepted:2,failed:1,counts:{app_open:3,scan_started:2}}]};
    } else if (url.endsWith('/devices/uno')) result = {device, events:[]};
    else result = {devices:[device],events:[],history:[],configured:true};
    return {ok:true,json:async()=>result};
  };
  window.eval(file('app_center_panel.js'));
  window.eval(file('app_activity_chart.js'));
  const settle = () => new Promise(resolve => setImmediate(resolve));
  await settle();
  const get = id => window.document.getElementById(id);
  assert.equal(get('activity-content').hidden,false);
  assert.equal(get('activity-stats').querySelectorAll('strong').length,4);
  assert.match(get('activity-usage').textContent,/Apertura del escáner2/);
  assert.equal(get('activity-plot').querySelector('svg').getAttribute('aria-label'),'Sesiones por día');
  get('activity-metric').value='registered';
  get('activity-metric').onchange();
  get('activity-values').open = true;
  get('activity-values').ontoggle();
  assert.match(get('activity-table').textContent,/Celulares nuevos/);
  get('activity-registrations').querySelector('button').click();
  await settle();
  assert.equal(get('ac-devices').hidden,false);
  assert.equal(get('ac-detail').hidden,false);
  get('ac-filter').value='new';
  get('ac-filter').onchange();
  assert.equal(get('ac-device-rows').rows[0].cells.length,7);
  get('activity-preset').value='today';
  get('activity-preset').onchange();
  await settle();
  assert.equal(get('activity-from').value,get('activity-to').value);
  assert.match(get('activity-table-label').textContent,/por hora/);
  fail = true;
  get('ac-app').value='OTHER';
  get('ac-app').dispatchEvent(new window.Event('change'));
  await settle();
  assert.ok(calls.some(url=>url.includes('/OTHER/center/summary?')));
  assert.equal(get('activity-content').hidden,true);
  assert.match(get('activity-status').textContent,/Volvé a intentar/);
});
