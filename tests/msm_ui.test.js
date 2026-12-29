'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { JSDOM } = require('jsdom');
const page = path => readFileSync(require.resolve('../' + path), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));

test('Mi cuenta permite verificar el teléfono registrado y volver al perfil sin editarlo',async t=>{
  const account={name:'Cliente',phone:'1100000000',email:'perfil@example.test',phoneVerified:false};
  const calls=[];
  const dom=new JSDOM(page('mecan_account.html'),{
    url:'https://asistobot.com.ar/customer-app/MCN/account',runScripts:'dangerously',
    beforeParse(w){
      w.fetch=async(url,opts)=>{
        const path=url.split('/').pop();
        calls.push(path);
        if(path==='me')return Response.json({account,verification:{whatsapp:true}});
        if(path==='phone-request'){
          assert.deepEqual(JSON.parse(opts.body),{});
          return Response.json({challenge:'profile',channel:'whatsapp',message:'Código solicitado'});
        }
        assert.deepEqual(JSON.parse(opts.body),{challenge:'profile',fromProfile:true,code:'123456'});
        return Response.json({account:{...account,phoneVerified:true}});
      };
    },
  });
  t.after(()=>dom.window.close());
  const el=id=>dom.window.document.getElementById(id);
  await flush();
  assert.equal(el('profile').hidden,false);
  assert.equal(el('error').textContent,'');
  assert.equal(el('verify-phone').hidden,false);
  el('verify-phone').click();
  await flush();
  assert.equal(el('verify-back').dataset.view,'profile');
  assert.equal(el('verify-login').hidden,true);
  el('verify-form').elements.code.value='123456';
  el('verify-form').requestSubmit();
  await flush();
  assert.equal(el('profile').hidden,false);
  assert.equal(el('verify-phone').hidden,true);
  assert.equal(el('phone-status').textContent,'WhatsApp verificado');
  assert.deepEqual(calls,['me','phone-request','verify']);
});

test('Mi cuenta requests a WhatsApp code, displays bad input, activates only after confirmation', async t => {
  const calls = [];
  const dom = new JSDOM(page('mecan_account.html'), {
    url:'https://asistobot.com.ar/customer-app/MCN/account', runScripts:'dangerously',
    beforeParse(window) {
      window.fetch = async (url, opts) => {
        const path = url.split('/').pop(), body = JSON.parse(opts.body || '{}');
        calls.push(path);
        if (path === 'me') return Response.json({ verification:{ whatsapp:true } });
        if (path === 'register') return Response.json({ challenge:'synthetic', channel:'whatsapp', message:'Revisá WhatsApp' });
        if (path === 'verify' && body.code === '123456' && body.challenge === 'synthetic') {
          return Response.json({ account:{ phoneVerified:true, features:[], email:'example@example.test', name:'Ana', phone:'+5491100000000' } });
        }
        return Response.json({ error:'Código incorrecto' }, { status:400 });
      };
    },
  });
  t.after(() => dom.window.close());
  const doc = dom.window.document;
  await flush();
  doc.querySelector('[data-view=register]').click();
  assert.match(doc.getElementById('create-account').textContent,/WhatsApp/);
  const form = doc.getElementById('register-form');
  const values = { name:'Ana', phone:'1100000000', email:'example@example.test', password:'synthetic123', confirmation:'synthetic123' };
  for (const [name,value] of Object.entries(values)) form.elements[name].value = value;
  form.elements.privacy.checked = true;
  form.requestSubmit();
  await flush();
  assert.equal(doc.getElementById('verify').hidden,false);
  assert.match(doc.getElementById('verify-title').textContent,/WhatsApp/);
  const verify = doc.getElementById('verify-form');
  verify.elements.code.value = '000000';
  verify.requestSubmit();
  await flush();
  assert.equal(doc.getElementById('profile').hidden,true);
  assert.match(doc.getElementById('error').textContent,/incorrecto/);
  verify.elements.code.value = '123456';
  verify.requestSubmit();
  await flush();
  assert.equal(doc.getElementById('profile').hidden,false);
  assert.equal(doc.getElementById('phone-status').textContent,'WhatsApp verificado');
  assert.deepEqual(calls,['me','register','verify','verify']);
});

test('shared panel opens the private link and keeps drafts scoped to each chat', async t => {
  const a = 'a'.repeat(24), b = 'b'.repeat(24);
  const dom = new JSDOM(page('src/web/msm_conversations.html'), {
    url:'https://asistobot.com.ar/admin/inbox/asisto?chat=' + a, runScripts:'outside-only',
  });
  const win = dom.window;
  t.after(() => win.close());
  const calls = [];
  const rows = [{ _id:a, contact:'5491100000000' }, { _id:b, contact:'5491100000001' }];
  win.fetch = async (path, opts) => {
    if (opts.body) { calls.push([path, JSON.parse(opts.body)]); return Response.json({}); }
    const chat = rows.find(row => path.endsWith(row._id));
    if (!chat) return Response.json({ items:rows, online:true });
    return Response.json({ contact:chat.contact, online:true,
      messages:[{ text:'<b>Mensaje</b>', at:'2026-12-01', operator:'Admin 2', status:'Enviado' }] });
  };
  win.eval(page('static/msm_conversations_client.js'));
  const $ = sel => win.document.querySelector(sel);
  await flush();
  assert.equal($('#contact').textContent,'+' + rows[0].contact);
  assert.equal($('#messages b'),null);
  assert.match($('#messages').textContent,/Admin 2/);
  $('textarea').value = 'Respuesta sintética';
  $('textarea').dispatchEvent(new win.Event('input'));
  $('.contact:last-child').click();
  await flush();
  assert.equal($('textarea').value,'');
  $('.contact:first-child').click();
  await flush();
  assert.equal($('textarea').value,'Respuesta sintética');
  $('.send').click();
  await flush();
  assert.equal(calls.length,1);
  assert.equal(calls[0][0],'/api/admin/asisto-inbox/' + a + '/reply');
  assert.equal(calls[0][1].text,'Respuesta sintética');
  assert.equal($('textarea').value,'');
});
