// Asisto | Version: 5.00.378 | Fecha: 2026-12-16
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const source = fs.readFileSync(require.resolve('../extensions/whatsapp-support/content.js'), 'utf8');
const matcher = fs.readFileSync(require.resolve('../extensions/whatsapp-support/matcher.js'), 'utf8');
const bridge = fs.readFileSync(require.resolve('../extensions/whatsapp-support/contacts-main.js'), 'utf8');
const pause = (ms = 250) => new Promise(resolve => setTimeout(resolve, ms));
async function mount(serverMessages = [], indexResponder = null) {
  const dom = new JSDOM(`<div id="main"><header data-jid="123@lid"><span dir="auto">Tecnoaplicaciones Magali</span></header><div data-id="unrelated"></div><section id="messages">
    <div role="row" data-id="false_123@lid_AUDIO000001"><div class="message-in"><span data-icon="audio-play"></span></div></div>
    <div role="row" data-id="true_123@lid_AUDIO000002"><div class="message-out"><span data-icon="audio-play"></span></div></div>
    <div role="row" data-id="false_123@lid_TEXT0000001"><div class="message-in"><div data-pre-plain-text="[15:33, 14/9/2026] Magali: "><span class="selectable-text">Ahora sí</span></div></div></div>
    </section><div id="composer"><footer><input></footer></div></div>`, { url: 'https://web.whatsapp.com/', runScripts: 'outside-only', pretendToBeVisual: true });
  const calls = [], w = dom.window;
  w.chrome = { runtime: { id: 'test', onMessage: { addListener(listener) { w.fixtureIncoming = listener; } }, sendMessage: async message => {
    calls.push(message);
    if (message.action === 'INDEX') return indexResponder ? indexResponder(message, calls) : { data: { owner: 'ALSO:also', ownJid: '5491111111111@s.whatsapp.net', chats: [], knownChats: [] } };
    if (message.action === 'ACTIVE_CONTEXT') return { data: { jid: '999@lid', name: 'Otro contacto' } };
    if (message.action === 'MESSAGES') return { data: { jid: message.jid, tasks: [], messages: serverMessages.map(row => ({ jid: message.jid, ...row })) } };
    return { ok: true };
  } }, storage: { onChanged: { addListener(listener) { w.fixtureStorageChanged = listener; } } } };
  w.alert = text => { throw new Error(text); };
  const nativeInterval=w.setInterval.bind(w);
  w.setInterval=(callback,ms)=>{if(ms===30000)w.fixturePoll=callback;return nativeInterval(callback,ms);};
  w.eval(matcher); w.eval(source); await pause();
  return { dom, w, calls };
}

test('replacing WhatsApp main keeps selection controls usable without pending tasks', async () => {
  const { dom, w, calls } = await mount();
  try {
    const old = w.document.querySelector('#main'), replacement = old.cloneNode(true);
    replacement.querySelectorAll('[data-asisto-owned]').forEach(node => node.remove());
    old.replaceWith(replacement); await pause();
    const checks = replacement.querySelectorAll('.asisto-message-control input');
    assert.equal(checks.length, 3);
    checks[2].click(); await pause();
    const bar = replacement.querySelector('.asisto-message-toolbar');
    assert.equal(bar.querySelector('select').value, 'new');
    bar.querySelector('.primary').click(); await pause();
    assert.equal(calls.find(call => call.action === 'ASSIGN_MESSAGES').destination, 'new');
  } finally { dom.window.close(); }
});

test('bare WhatsApp row IDs require a server-verified key and reject a prior chat during a switch', async () => {
  const { dom, w, calls } = await mount();
  try {
    const originalSend = w.chrome.runtime.sendMessage;
    const keys = { BARE00000001: 'false_123@lid_BARE00000001', BARE00000002: 'true_456@lid_BARE00000002',
      BARE00000003: 'false_789@lid_BARE00000003' };
    w.chrome.runtime.sendMessage = async message => {
      if (message.action === 'INDEX') {
        const result = await originalSend(message);
        result.data.knownChats = [{ jid:'5491100000000@s.whatsapp.net', name:'Tercer contacto', count:1 }];
        return result;
      }
      if (message.action === 'MESSAGE_KEYS') return { data: { keys: message.ids.map(id => [id, keys[id]]),
        aliases: { '789@lid': ['789@lid','5491100000000@s.whatsapp.net'] } } };
      if (message.action === 'MESSAGES' && message.jid === '456@lid') {
        calls.push(message);
        return { data: { jid: message.jid, excluded: true, tasks: [], messages: [] } };
      }
      return originalSend(message);
    };
    const section = w.document.querySelector('#messages');
    const row = w.document.createElement('div');
    row.dataset.id = 'BARE00000001';
    row.innerHTML = '<div data-pre-plain-text="[15:33, 14/9/2026] Tecnoaplicaciones Magali: "><span class="selectable-text">Revisar sistema</span></div>';
    section.replaceChildren(row);
    await pause(500);
    assert.equal(w.document.querySelectorAll('.asisto-message-control input').length, 1);
    const heading = w.document.querySelector('#main header');
    heading.dataset.jid = '456@lid';
    heading.querySelector('span').textContent = 'Segundo contacto';
    await pause(500);
    assert.equal(w.document.querySelectorAll('.asisto-message-control input').length, 0);
    assert.equal(calls.some(call => call.action === 'MESSAGES' && call.jid === '456@lid'), false);
    const next = row.cloneNode(true);
    next.dataset.id = 'BARE00000002';
    row.replaceWith(next);
    await pause(500);
    assert.equal(w.document.querySelectorAll('.asisto-message-control input').length, 0);
    assert.match(w.document.querySelector('.asisto-capture-notice').textContent, /excluido/);
    assert.ok(calls.some(call => call.action === 'MESSAGES' && call.jid === '456@lid'));
    const third = row.cloneNode(true);
    third.dataset.id = 'BARE00000003';
    delete heading.dataset.jid;
    heading.querySelector('span').textContent = 'Tercer contacto';
    const sidebar = w.document.createElement('div');
    sidebar.id = 'pane-side';
    sidebar.innerHTML = '<div aria-selected="true"><span dir="auto">Tercer contacto</span></div>';
    w.document.body.append(sidebar);
    w.fixturePoll();
    next.replaceWith(third);
    await pause(500);
    assert.equal(w.document.querySelector('.asisto-capture-notice'), null);
    assert.equal(w.document.querySelectorAll('.asisto-message-control input').length, 1);
    assert.ok(calls.some(call => call.action === 'MESSAGES' && call.jid === '789@lid'));
  } finally { dom.window.close(); }
});

test('the selected contact gets a badge only while its verified conversation is active', async () => {
  const { dom, w } = await mount();
  try {
    const originalSend = w.chrome.runtime.sendMessage;
    w.chrome.runtime.sendMessage = message => {
      if (message.action === 'INDEX') return Promise.resolve({ data: {
        owner: 'ALSO:also', ownJid: '5491111111111@s.whatsapp.net',
        chats: [
          { jid:'123@lid', name:'Tecnoaplicaciones Magali', count:1 },
          { jid:'456@lid', name:'Otro contacto', count:2 },
          { jid:'5491100000000@s.whatsapp.net', name:'Sin guardar', count:3 },
        ],
        knownChats: [],
      } });
      if (message.action === 'MESSAGES') return Promise.resolve({ data: {
        jid:message.jid, tasks: Array.from({ length:message.jid === '123@lid' ? 1 : 2 },
          (_, index) => ({ id:String(index), status:'pending' })), messages:[],
      } });
      return originalSend(message);
    };
    const sidebar = w.document.createElement('div');
    sidebar.id = 'pane-side';
    sidebar.innerHTML = '<div role="row"><div aria-selected="true"><span dir="auto">Tecnoaplicaciones Magali</span></div></div>' +
      '<div role="row"><div aria-selected="false"><span dir="auto">Otro contacto</span></div></div>' +
      '<div role="row"><div aria-selected="false"><span dir="auto">+54 9 11 0000-0000</span></div></div>';
    w.document.body.prepend(sidebar);
    w.fixturePoll();
    await pause(500);
    const [first, second, phone] = sidebar.querySelectorAll('[role="row"]');
    assert.match(first.querySelector('.asisto-task-badge').textContent, /1/);
    assert.equal(second.querySelector('.asisto-task-badge'), null);
    assert.match(phone.querySelector('.asisto-task-badge').textContent, /3/);

    first.firstElementChild.setAttribute('aria-selected', 'false');
    second.firstElementChild.setAttribute('aria-selected', 'true');
    const heading = w.document.querySelector('#main header');
    heading.dataset.jid = '456@lid';
    heading.querySelector('span').textContent = 'Otro contacto';
    await pause(500);
    assert.equal(first.querySelector('.asisto-task-badge'), null);
    assert.equal(second.querySelector('.asisto-task-badge'), null);

    for (const row of w.document.querySelectorAll('#messages [data-id]')) {
      row.dataset.id = row.dataset.id.replace('123@lid', '456@lid');
    }
    await pause(500);
    assert.equal(first.querySelector('.asisto-task-badge'), null);
    assert.match(second.querySelector('.asisto-task-badge').textContent, /2/);
  } finally { dom.window.close(); }
});

test('a selected chat without exposed message IDs resolves only through its unique verified directory identity', async () => {
  const { dom, w, calls } = await mount();
  try {
    const originalSend = w.chrome.runtime.sendMessage;
    w.chrome.runtime.sendMessage = message => {
      if (message.action === 'INDEX') return Promise.resolve({ data: {
        owner:'ALSO:also', ownJid:'5491111111111@s.whatsapp.net',
        chats:[{ jid:'456@lid', aliases:['456@lid','5499444444444@s.whatsapp.net'], name:'Pettarin Vacarini Alfredo', count:1 }],
        knownChats:[{ jid:'456@lid', aliases:['456@lid','5499444444444@s.whatsapp.net'], name:'Pettarin Vacarini Alfredo', count:1 }],
      } });
      if (message.action === 'SET_CONTEXT') { calls.push(message); return Promise.resolve({ ok:true }); }
      if (message.action === 'MESSAGES') { calls.push(message); return Promise.resolve({ data:{ jid:message.jid, tasks:[], messages:[] } }); }
      return originalSend(message);
    };
    const header = w.document.querySelector('#main header');
    header.removeAttribute('data-jid');
    header.querySelector('span').textContent = 'Pettarin Vacarini Alfredo';
    w.document.querySelector('#messages').replaceChildren();
    const sidebar = w.document.createElement('div');
    sidebar.id = 'pane-side';
    sidebar.innerHTML = '<div role="row"><div aria-selected="true"><span dir="auto">Pettarin Vacarini Alfredo</span></div></div>';
    w.document.body.prepend(sidebar);
    w.dispatchEvent(new w.MessageEvent('message', { source:w, origin:w.location.origin, data:{
      source:'asisto-whatsapp-contacts-v1',
      contacts:[{ name:'Pettarin Vacarini Alfredo', aliases:['456@lid','5499444444444@s.whatsapp.net'] }],
      complete:true,
    } }));
    w.fixturePoll();
    await pause(500);
    assert.ok(calls.some(call => call.action === 'SET_CONTEXT' && call.jid === '456@lid'));
    assert.ok(calls.some(call => call.action === 'MESSAGES' && call.jid === '456@lid'));
  } finally { dom.window.close(); }
});

test('a chat with unresolved visible message IDs still resolves through its unique verified directory identity', async () => {
  const { dom, w, calls } = await mount();
  try {
    const originalSend = w.chrome.runtime.sendMessage;
    w.chrome.runtime.sendMessage = message => {
      if (message.action === 'INDEX') return Promise.resolve({ data: {
        owner:'ALSO:also', ownJid:'5491111111111@s.whatsapp.net',
        chats:[{ jid:'987@lid', aliases:['987@lid','5499777777777@s.whatsapp.net'], name:'Mirko Cubells', count:2 }],
        knownChats:[{ jid:'987@lid', aliases:['987@lid','5499777777777@s.whatsapp.net'], name:'Mirko Cubells', count:2 }],
      } });
      if (message.action === 'MESSAGE_KEYS') return Promise.resolve({ data:{ keys:[] } });
      if (message.action === 'SET_CONTEXT' || message.action === 'MESSAGES') { calls.push(message); return Promise.resolve({ data:{ jid:message.jid, tasks:[], messages:[] } }); }
      return originalSend(message);
    };
    const header = w.document.querySelector('#main header');
    header.removeAttribute('data-jid');
    header.querySelector('span').textContent = 'Mirko Cubells';
    const section = w.document.querySelector('#messages');
    const row = w.document.createElement('div'); row.dataset.id = 'BARE00000019'; section.replaceChildren(row);
    const sidebar = w.document.createElement('div');
    sidebar.id = 'pane-side';
    sidebar.innerHTML = '<div role="row"><div aria-selected="true"><span dir="auto">Mirko Cubells</span></div></div>';
    w.document.body.prepend(sidebar);
    w.dispatchEvent(new w.MessageEvent('message', { source:w, origin:w.location.origin, data:{
      source:'asisto-whatsapp-contacts-v1', contacts:[{ name:'Mirko Cubells', aliases:['987@lid','5499777777777@s.whatsapp.net'] }], complete:true,
    } }));
    w.fixturePoll();
    await pause(600);
    assert.ok(calls.some(call => call.action === 'SET_CONTEXT' && call.jid === '987@lid'));
    assert.ok(calls.some(call => call.action === 'MESSAGES' && call.jid === '987@lid'));
  } finally { dom.window.close(); }
});

test('accent differences resolve one verified contact without mixing duplicate names', async () => {
  const { dom, w, calls } = await mount();
  try {
    const originalSend = w.chrome.runtime.sendMessage;
    w.chrome.runtime.sendMessage = message => {
      if (message.action === 'INDEX') return Promise.resolve({ data: {
        owner:'ALSO:also', ownJid:'5491111111111@s.whatsapp.net',
        chats:[{ jid:'456@lid', aliases:['456@lid','5499444444444@s.whatsapp.net'], name:'Metalurgica Mion', count:1 }],
        knownChats:[{ jid:'456@lid', aliases:['456@lid','5499444444444@s.whatsapp.net'], name:'Metalurgica Mion', count:1 }],
      } });
      if (message.action === 'SET_CONTEXT' || message.action === 'MESSAGES') { calls.push(message); return Promise.resolve({ data:{ jid:message.jid, tasks:[], messages:[] } }); }
      return originalSend(message);
    };
    const header = w.document.querySelector('#main header');
    header.removeAttribute('data-jid');
    header.querySelector('span').textContent = 'Metalúrgica Mion';
    w.document.querySelector('#messages').replaceChildren();
    const sidebar = w.document.createElement('div');
    sidebar.id = 'pane-side';
    sidebar.innerHTML = '<div role="row"><div aria-selected="true"><span dir="auto">Metalúrgica Mion</span></div></div>';
    w.document.body.prepend(sidebar);
    w.dispatchEvent(new w.MessageEvent('message', { source:w, origin:w.location.origin, data:{
      source:'asisto-whatsapp-contacts-v1',
      contacts:[{ name:'Metalúrgica Mion', aliases:['456@lid','5499444444444@s.whatsapp.net'] }],
      complete:true,
    } }));
    w.fixturePoll();
    await pause(600);
    assert.ok(calls.some(call => call.action === 'SET_CONTEXT' && call.jid === '456@lid'));
    assert.ok(calls.some(call => call.action === 'MESSAGES' && call.jid === '456@lid'));

    const duplicateIndex = [
      { jid:'123@lid', name:'Metalurgica Mion', count:1 },
      { jid:'789@lid', name:'Metalúrgica Mion', count:1 },
    ];
    const duplicateContacts = [
      { name:'Metalurgica Mion', aliases:['123@lid'] },
      { name:'Metalúrgica Mion', aliases:['789@lid'] },
    ];
    assert.equal(w.AsistoMatch.matchNamedContact(duplicateIndex, duplicateContacts, { name:'Metalúrgica Mion' }), null);
  } finally { dom.window.close(); }
});

test('unresolved message IDs never choose between duplicate contact names', async () => {
  const { dom, w, calls } = await mount();
  try {
    const originalSend = w.chrome.runtime.sendMessage;
    w.chrome.runtime.sendMessage = message => {
      if (message.action === 'INDEX') return Promise.resolve({ data: {
        owner:'ALSO:also', ownJid:'5491111111111@s.whatsapp.net',
        chats:[
          { jid:'987@lid', aliases:['987@lid','5499777777777@s.whatsapp.net'], name:'Comercial Norte', count:1 },
          { jid:'654@lid', aliases:['654@lid','5499666666666@s.whatsapp.net'], name:'Comercial Norte', count:1 },
        ], knownChats:[],
      } });
      if (message.action === 'MESSAGE_KEYS') return Promise.resolve({ data:{ keys:[] } });
      if (message.action === 'SET_CONTEXT' || message.action === 'MESSAGES') { calls.push(message); return Promise.resolve({ data:{ jid:message.jid, tasks:[], messages:[] } }); }
      return originalSend(message);
    };
    const header = w.document.querySelector('#main header');
    header.removeAttribute('data-jid');
    header.querySelector('span').textContent = 'Comercial Norte';
    const row = w.document.createElement('div'); row.dataset.id = 'BARE00000020'; w.document.querySelector('#messages').replaceChildren(row);
    const sidebar = w.document.createElement('div');
    sidebar.id = 'pane-side';
    sidebar.innerHTML = '<div role="row"><div aria-selected="true"><span dir="auto">Comercial Norte</span></div></div>';
    w.document.body.prepend(sidebar);
    w.dispatchEvent(new w.MessageEvent('message', { source:w, origin:w.location.origin, data:{
      source:'asisto-whatsapp-contacts-v1', contacts:[
        { name:'Comercial Norte', aliases:['987@lid','5499777777777@s.whatsapp.net'] },
        { name:'Comércial Norte', aliases:['654@lid','5499666666666@s.whatsapp.net'] },
      ], complete:true,
    } }));
    w.fixturePoll();
    await pause(600);
    assert.equal(calls.some(call => ['SET_CONTEXT','MESSAGES'].includes(call.action) && ['987@lid','654@lid'].includes(call.jid)), false);
  } finally { dom.window.close(); }
});

test('the WhatsApp bridge accepts the live device number and rejects conflicting self numbers', async () => {
  const dom = new JSDOM('', { url: 'https://web.whatsapp.com/', runScripts: 'outside-only' });
  const w = dom.window, replies = [];
  try {
    const pn = '5491111111111';
    const prefs = { getMaybeMeDevicePn: () => ({ _serialized: `${pn}:4@c.us` }) };
    const socket = { state: 'CONNECTED' };
    w.require = name => ({ WAWebUserPrefsMeUser: prefs, WAWebSocketModel: { Socket: socket } })[name];
    w.postMessage = data => { if (data.nonce) replies.push(data.ownJid); };
    w.eval(bridge);
    const request = () => w.dispatchEvent(new w.MessageEvent('message', { source: w, origin: w.location.origin,
      data: { source: 'asisto-whatsapp-self-v1', request: true, nonce: '12345678-1234-1234-1234-123456789abc' } }));
    request();
    prefs.getMeUser = () => '5492222222222@c.us';
    request();
    delete prefs.getMeUser;
    socket.state = { observedByWhatsApp: true };
    request();
    w.document.body.innerHTML = '<div id="pane-side"><div role="row"></div></div>';
    request();
    socket.state = 'UNPAIRED';
    request();
    assert.deepEqual(replies, [`${pn}@s.whatsapp.net`, '', '', `${pn}@s.whatsapp.net`, '']);
    await pause(0);
  } finally { dom.window.close(); }
});

test('all unopened chat rows get their own pending badge from a unique WhatsApp identity', async () => {
  const { dom, w } = await mount();
  try {
    const originalSend = w.chrome.runtime.sendMessage;
    w.chrome.runtime.sendMessage = message => {
      if (message.action === 'INDEX') return Promise.resolve({ data: {
        owner: 'ALSO:also', ownJid: '5491000000000@s.whatsapp.net',
        chats: [
          { jid:'111@lid', aliases:['111@lid','5499111111111@s.whatsapp.net'], name:'Patricia Solían', count:2 },
          { jid:'222@lid', aliases:['222@lid','5499222222222@s.whatsapp.net'], name:'Transcur Conrado', count:1 },
        ],
        knownChats: [],
      } });
      return originalSend(message);
    };
    const sidebar = w.document.createElement('div');
    sidebar.id = 'pane-side';
    sidebar.innerHTML = '<div role="row"><div aria-selected="false"><span dir="auto">Patricia Solían</span></div></div>' +
      '<div role="row"><div aria-selected="false"><span dir="auto">Transcur Conrado</span></div></div>';
    w.document.body.prepend(sidebar);
    w.dispatchEvent(new w.MessageEvent('message', { source:w, origin:w.location.origin, data: {
      source:'asisto-whatsapp-contacts-v1', contacts:[
        { name:'Patricia Solían', aliases:['111@lid','5499111111111@s.whatsapp.net'] },
        { name:'Transcur Conrado', aliases:['222@lid','5499222222222@s.whatsapp.net'] },
      ],
    } }));
    w.fixturePoll();
    await pause(300);
    assert.equal(sidebar.querySelector('.asisto-task-badge'), null, 'do not trust a partially delivered contact directory');
    w.dispatchEvent(new w.MessageEvent('message', { source:w, origin:w.location.origin, data: {
      source:'asisto-whatsapp-contacts-v1', complete:true,
    } }));
    w.fixturePoll();
    await pause(500);
    const [patricia, conrado] = sidebar.querySelectorAll('[role="row"]');
    assert.equal(patricia.querySelector('.asisto-task-badge')?.dataset.jid, '111@lid');
    assert.equal(conrado.querySelector('.asisto-task-badge')?.dataset.jid, '222@lid');
    assert.equal(patricia.querySelector('.asisto-task-badge').textContent, '✓ 2');
    assert.equal(conrado.querySelector('.asisto-task-badge').textContent, '✓ 1');

    patricia.firstElementChild.setAttribute('aria-selected', 'false');
    conrado.firstElementChild.setAttribute('aria-selected', 'true');
    w.document.querySelector('#main header span').textContent = 'Transcur Conrado';
    w.document.querySelector('#main header').dataset.jid = '222@lid';
    await pause(500);
    assert.equal(patricia.querySelector('.asisto-task-badge')?.dataset.jid, '111@lid');
    assert.equal(conrado.querySelector('.asisto-task-badge')?.dataset.jid, '222@lid');
  } finally { dom.window.close(); }
});

test('WhatsApp opening marks all pending chat rows automatically without clicking a contact', async () => {
  const { dom, w } = await mount();
  try {
    const originalSend = w.chrome.runtime.sendMessage;
    w.chrome.runtime.sendMessage = message => message.action === 'INDEX' ? Promise.resolve({ data: {
      owner:'ALSO:also', ownJid:'5491000000000@s.whatsapp.net',
      chats:[
        { jid:'111@lid', aliases:['111@lid','5499111111111@s.whatsapp.net'], name:'Transcur Conrado', count:2 },
        { jid:'222@s.whatsapp.net', name:'Vane', count:1 },
      ], knownChats:[],
    } }) : originalSend(message);
    const contactRows=[
      { id:{$1:'111@lid'}, phoneNumber:{$1:'5499111111111@c.us'}, name:'Transcur Conrado' },
      { id:{$1:'222@s.whatsapp.net'}, name:'Vane' },
    ];
    const contactStore={openCursor(){let position=0;const request={};queueMicrotask(function next(){const value=contactRows[position++];request.result=value?{value,continue:()=>queueMicrotask(next)}:null;request.onsuccess();});return request;}};
    const db={objectStoreNames:{contains:name=>name==='contact'},transaction:()=>({objectStore:()=>contactStore}),close(){}};
    Object.defineProperty(w,'indexedDB',{configurable:true,value:{databases:async()=>[{name:'model-storage'}],open(){const request={result:db};queueMicrotask(()=>request.onsuccess());return request;}}});
    w.postMessage=(data,targetOrigin)=>{
      if(data?.source==='asisto-whatsapp-contacts-v1') w.dispatchEvent(new w.MessageEvent('message',{source:w,origin:w.location.origin,data}));
    };
    const sidebar=w.document.createElement('div');sidebar.id='pane-side';
    sidebar.innerHTML='<div role="row"><span dir="auto">Transcur Conrado</span></div><div role="row"><span dir="auto">Vane</span></div>';
    w.document.body.prepend(sidebar);
    w.eval(bridge);
    w.fixturePoll();
    await pause(600);
    const rows=[...sidebar.querySelectorAll('[role="row"]')];
    assert.equal(rows.every(row=>!row.querySelector('[aria-selected="true"]')),true,'no contact was opened');
    assert.equal(rows[0].querySelector('.asisto-task-badge')?.textContent,'✓ 2');
    assert.equal(rows[1].querySelector('.asisto-task-badge')?.textContent,'✓ 1');
  } finally { dom.window.close(); }
});

test('automatic task marks retry the full index when WhatsApp opens before its line is verified', async () => {
  let attempts = 0;
  const { dom, w } = await mount([], () => {
    attempts++;
    return attempts === 1 ? { error:'whatsapp_chat_line_unverified' } : { data: {
      owner:'ALSO:also', ownJid:'5491000000000@s.whatsapp.net',
      chats:[{ jid:'333@lid', aliases:['333@lid','5499333333333@s.whatsapp.net'], name:'Tra Hughes', count:3 }],
      knownChats:[],
    } };
  });
  try {
    const sidebar = w.document.createElement('div'); sidebar.id = 'pane-side';
    sidebar.innerHTML = '<div role="row"><span dir="auto">Tra Hughes</span></div>';
    w.document.body.prepend(sidebar);
    w.dispatchEvent(new w.MessageEvent('message', { source:w, origin:w.location.origin, data: {
      source:'asisto-whatsapp-contacts-v1', contacts:[{ name:'Tra Hughes', aliases:['333@lid','5499333333333@s.whatsapp.net'] }],
    } }));
    w.dispatchEvent(new w.MessageEvent('message', { source:w, origin:w.location.origin, data: {
      source:'asisto-whatsapp-contacts-v1', complete:true,
    } }));
    w.fixturePoll();
    await pause(1400);
    assert.ok(attempts >= 2, 'the index was retried after the startup identity race');
    assert.equal(sidebar.querySelector('.asisto-task-badge')?.textContent, '✓ 3');
    assert.equal(sidebar.querySelector('[aria-selected="true"]'), null, 'no contact had to be opened');
  } finally { dom.window.close(); }
});

test('duplicate WhatsApp display names never inherit another contact task badge', async () => {
  const { dom, w } = await mount();
  try {
    const originalSend = w.chrome.runtime.sendMessage;
    w.chrome.runtime.sendMessage = message => message.action === 'INDEX' ? Promise.resolve({ data: {
      owner:'ALSO:also', ownJid:'5491111111111@s.whatsapp.net',
      chats:[{ jid:'111@lid', name:'Patricia', count:2 }], knownChats:[],
    } }) : originalSend(message);
    const sidebar = w.document.createElement('div');
    sidebar.id = 'pane-side';
    sidebar.innerHTML = '<div role="row"><div aria-selected="false"><span dir="auto">Patricia</span></div></div>';
    w.document.body.prepend(sidebar);
    w.dispatchEvent(new w.MessageEvent('message', { source:w, origin:w.location.origin, data: {
      source:'asisto-whatsapp-contacts-v1', contacts:[
        { name:'Patricia', aliases:['111@lid'] }, { name:' Patricia ', aliases:['222@lid'] },
      ],
    } }));
    w.dispatchEvent(new w.MessageEvent('message', { source:w, origin:w.location.origin, data: {
      source:'asisto-whatsapp-contacts-v1', complete:true,
    } }));
    w.fixturePoll();
    await pause(500);
    assert.equal(sidebar.querySelector('.asisto-task-badge'), null);
  } finally { dom.window.close(); }
});

test('typing, unrelated page changes and pure scroll skip full scans while preserving selection', async () => {
  const { dom, w } = await mount();
  try {
    const check=w.document.querySelector('.asisto-message-control input');check.click();await pause();
    const original=w.document.querySelectorAll.bind(w.document);let scans=0;
    w.document.querySelectorAll=selector=>{if(selector.includes('#pane-side [role='))scans++;return original(selector);};
    w.document.querySelector('footer').append(w.document.createElement('span'));
    const unrelated=w.document.createElement('aside');w.document.body.append(unrelated);unrelated.textContent='notificación';
    w.document.dispatchEvent(new w.Event('scroll',{bubbles:true}));await pause();
    assert.equal(scans,0);assert.equal(check.checked,true);
    const row=w.document.createElement('div');row.className='message-in';row.dataset.id='false_123@lid_NEW00000001';row.textContent='Mensaje nuevo';
    w.document.querySelector('#messages').append(row);await pause();
    assert.ok(scans>0);assert.equal(original('.asisto-message-control input').length,4);assert.equal(check.checked,true);
  } finally { dom.window.close(); }
});

test('overlapping refreshes share one message request and keep selected evidence', async () => {
  const { dom, w, calls } = await mount();
  try {
    const check=w.document.querySelector('.asisto-message-control input');check.click();
    const original=w.chrome.runtime.sendMessage;let finish,requests=0;
    w.chrome.runtime.sendMessage=message=>message.action==='MESSAGES'?(requests++,new Promise(resolve=>{finish=resolve;})):original(message);
    w.fixtureStorageChanged({contactControlUpdated:{}},'session');
    w.fixtureStorageChanged({contactControlUpdated:{}},'session');
    await pause();assert.equal(requests,1);
    finish({data:{jid:'123@lid',tasks:[],messages:[]}});await pause();
    assert.equal(check.checked,true);
    w.document.querySelector('.asisto-message-toolbar .primary').click();await pause();
    assert.equal(calls.find(call=>call.action==='ASSIGN_MESSAGES').selectedMessages.length,1);
  } finally { dom.window.close(); }
});

test('hidden WhatsApp pauses polling and resuming preserves selected messages', async () => {
  const { dom, w, calls } = await mount();
  try {
    const check=w.document.querySelector('.asisto-message-control input');check.click();
    let visibility='hidden';Object.defineProperty(w.document,'visibilityState',{configurable:true,get:()=>visibility});
    const before=calls.filter(c=>['INDEX','MESSAGES'].includes(c.action)).length;
    w.fixturePoll();await pause();
    assert.equal(calls.filter(c=>['INDEX','MESSAGES'].includes(c.action)).length,before);
    visibility='visible';w.document.dispatchEvent(new w.Event('visibilitychange'));await pause();
    assert.ok(calls.filter(c=>['INDEX','MESSAGES'].includes(c.action)).length>before);
    assert.equal(check.checked,true);
  } finally { dom.window.close(); }
});

test('polling refreshes the open panel only when the current chat pending tasks change', async () => {
  const { dom, w, calls } = await mount();
  try {
    const original = w.chrome.runtime.sendMessage;
    const task = { id: 'one', subject: 'Problema de stock', status: 'pending', updatedAt: '1' };
    let pending = [task], finishOldChat;
    w.chrome.runtime.sendMessage = message => {
      if (message.action !== 'MESSAGES') return original(message);
      if (message.jid === '123@lid' && pending === null) return new Promise(resolve => { finishOldChat = resolve; });
      return Promise.resolve({ data: { jid: message.jid, tasks: pending || [], messages: [] } });
    };
    const updates = () => calls.filter(call => call.action === 'TASKS_UPDATED').map(call => call.jid);
    w.fixturePoll(); await pause();
    assert.deepEqual(updates(), ['123@lid']);
    pending = [{ id: 'saved', status: 'saved' }, { ...task }];
    w.fixturePoll(); await pause();
    assert.deepEqual(updates(), ['123@lid'], 'saved task changes do not refresh the pending task list');
    pending = [{ ...task, updatedAt: '2' }];
    w.fixturePoll(); await pause();
    assert.deepEqual(updates(), ['123@lid', '123@lid'], 'updated evidence refreshes the same pending draft');

    pending = null; w.fixturePoll(); await pause();
    for (const row of w.document.querySelectorAll('#messages [data-id]')) row.dataset.id = row.dataset.id.replace('123@lid', '456@lid');
    w.document.querySelector('#main header').dataset.jid = '456@lid';
    w.document.querySelector('#main header span').textContent = 'Cliente nuevo';
    await pause();
    finishOldChat({ data: { jid:'123@lid', tasks: [{ ...task, updatedAt: '3' }], messages: [] } });
    await pause();
    assert.deepEqual(updates(), ['123@lid', '123@lid'], 'late responses cannot refresh the former chat');
    pending = [task]; w.fixturePoll(); await pause();
    assert.deepEqual(updates(), ['123@lid', '123@lid', '456@lid']);
  } finally { dom.window.close(); }
});

function audioStamp(date) {
  return `[${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}, ${date.getDate()}/${date.getMonth() + 1}/${date.getFullYear()}] Cliente: `;
}

test('polling asks the agent once for exact missing recent audio in the active conversation', async () => {
  const { dom, w, calls } = await mount([{ waId: 'AUDIO000002', fromMe: true, audio: true }]);
  try {
    const audioAt = new Date(Date.now() - 60000);
    audioAt.setSeconds(0, 0);
    const stamp = audioStamp(audioAt);
    const messages = w.document.querySelector('#messages');
    const [incoming, outgoing] = messages.querySelectorAll('[data-id]');
    incoming.setAttribute('data-pre-plain-text', stamp);
    outgoing.setAttribute('data-pre-plain-text', stamp);
    for (const [key, date] of [
      ['false_123@lid_NOAUDIODATE', ''],
      ['false_123@lid_PASTAUDIO01', '[10:00, 01/01/2020] Cliente: '],
    ]) {
      const row = incoming.cloneNode(true);
      row.dataset.id = key;
      row.setAttribute('data-pre-plain-text', date);
      messages.append(row);
    }
    w.fixturePoll(); await pause();
    const recovery = () => calls.filter(call => call.action === 'RECOVER_AUDIO');
    assert.equal(recovery().length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(recovery()[0].messages)), [{ id: 'AUDIO000001', jid: '123@lid', fromMe: false, at: audioAt.toISOString() }]);
    w.fixturePoll(); await pause();
    assert.equal(recovery().length, 1, 'the next poll does not request the same audio again');
  } finally { dom.window.close(); }
});

test('playable and downloadable voice notes are queued visually in both directions without selecting them', async () => {
  const { dom, w, calls } = await mount([{ waId: 'AUDIO000001', fromMe: false, audio: true, audioStatus: 'missing' }]);
  try {
    const messages = w.document.querySelector('#messages');
    messages.innerHTML = '<div>Ayer</div>' +
      '<div role="row" data-id="false_123@lid_AUDIO000001"><span data-icon="ptt-play"></span>0:30<span data-testid="msg-meta">09:40</span></div>' +
      '<div role="row" data-id="true_123@lid_AUDIO000002"><span data-icon="ptt-download"></span>0:12<span data-testid="msg-meta">10:21</span></div>' +
      '<div role="row" data-id="false_123@lid_FILE0000001"><span data-icon="download"></span><span data-testid="msg-meta">10:22</span></div>';
    w.fixturePoll(); await pause();
    const recovery = calls.find(call => call.action === 'RECOVER_AUDIO');
    assert.ok(recovery);
    assert.deepEqual(Array.from(recovery.messages, row => row.id).sort(), ['AUDIO000001', 'AUDIO000002']);
    for (const id of ['AUDIO000001', 'AUDIO000002']) {
      const fullKey = messages.querySelector('[data-id$="_' + id + '"]').dataset.id;
      const mark = w.document.querySelector('.asisto-message-control[data-asisto-message-id="' + fullKey + '"] input');
      assert.equal(mark.checked, false);
      assert.equal(mark.indeterminate, true);
      assert.match(mark.title, /pendiente de recuperar/);
    }
    assert.equal(w.document.querySelector('.asisto-message-toolbar'), null);
  } finally { dom.window.close(); }
});

test('group audio recovery requires the exact incoming participant when WhatsApp exposes it', async () => {
  const { dom, w, calls } = await mount();
  try {
    const audioAt = new Date(Date.now() - 60000);
    audioAt.setSeconds(0, 0);
    const stamp = audioStamp(audioAt);
    const messages = w.document.querySelector('#messages');
    const [incoming] = messages.querySelectorAll('[data-id]');
    const group = '10101-9901@g.us';
    const rows = ['false_' + group + '_GROUPAUDIO01_54912345@c.us', 'false_' + group + '_GROUPAUDIO02', 'true_' + group + '_GROUPAUDIO03']
      .map(key => {
        const row = incoming.cloneNode(true);
        row.dataset.id = key;
        row.setAttribute('data-pre-plain-text', stamp);
        return row;
      });
    w.document.querySelector('#main header').dataset.jid = group;
    w.document.querySelector('#main header span').textContent = 'Equipo fixture';
    messages.replaceChildren(...rows);
    await pause();
    const recovery = calls.find(call => call.action === 'RECOVER_AUDIO');
    assert.ok(recovery);
    assert.deepEqual(JSON.parse(JSON.stringify(recovery.messages)), [
      { id: 'GROUPAUDIO01', jid: group, fromMe: false, participant: '54912345@s.whatsapp.net', at: audioAt.toISOString() },
      { id: 'GROUPAUDIO03', jid: group, fromMe: true, at: audioAt.toISOString() },
    ]);
  } finally { dom.window.close(); }
});

test('slow assignment blocks duplicate sends and preserves newly selected messages', async () => {
  const { dom, w, calls } = await mount();
  try {
    const original = w.chrome.runtime.sendMessage;
    let finish;
    w.chrome.runtime.sendMessage = message => message.action === 'ASSIGN_MESSAGES'
      ? (calls.push(message), new Promise(resolve => { finish = resolve; })) : original(message);
    const checks = w.document.querySelectorAll('.asisto-message-control input');
    checks[0].click();
    w.document.querySelector('.asisto-message-toolbar .primary').click();
    checks[1].click();
    const submit = w.document.querySelector('.asisto-message-toolbar .primary');
    assert.equal(submit.disabled, true);
    submit.click();
    assert.equal(calls.filter(call => call.action === 'ASSIGN_MESSAGES').length, 1);
    finish({ data: { draftId: 'created' } }); await pause();
    assert.equal(checks[1].checked, true);
    assert.equal(checks[0].checked, false);
    assert.match(w.document.querySelector('.asisto-message-toolbar strong').textContent, /1 seleccionados/);
    assert.equal(w.document.querySelector('.asisto-message-toolbar .primary').disabled, false);
  } finally { dom.window.close(); }
});
test('nested composer shows selection actions and every message type has one aligned control', async () => {
  const { dom, w, calls } = await mount();
  try {
    assert.equal(w.document.querySelectorAll('.asisto-message-control').length, 3);
    assert.equal(w.document.querySelectorAll('.asisto-message-control input:disabled').length, 0);
    assert.equal(w.document.querySelector('.asisto-message-toolbar'), null);
    const check = w.document.querySelectorAll('.asisto-message-control input')[2]; check.click(); await pause();
    const bar = w.document.querySelector('.asisto-message-toolbar'); assert.ok(bar);
    assert.equal(bar.parentElement.id, 'composer');
    assert.equal(bar.nextElementSibling.tagName, 'FOOTER');
    assert.ok(calls.some(call => call.action === 'SET_CONTEXT' && call.jid === '123@lid'));
    bar.querySelector('.primary').click(); await pause();
    const request = calls.find(call => call.action === 'ASSIGN_MESSAGES');
    assert.equal(request.jid, '123@lid'); assert.equal(request.selectedMessages[0].text, 'Ahora sí');
    assert.equal(request.selectedMessages[0].sourceKey, 'false_123@lid_TEXT0000001');
    assert.equal(request.selectedMessages[0].sourceJid, '123@lid');
    assert.ok(calls.findIndex(call => call.action === 'OPEN') < calls.findIndex(call => call.action === 'ASSIGN_MESSAGES'));
    assert.equal(w.document.querySelector('.asisto-message-toolbar'), null);
  } finally { dom.window.close(); }
});
test('changing the visible chat clears the previous selection and publishes its new identity', async () => {
  const { dom, w, calls } = await mount();
  try {
    w.document.querySelector('.asisto-message-control input').click();
    w.document.querySelector('header').dataset.jid = '456@lid';
    w.document.querySelector('header span').textContent = 'Nuevo contacto';
    w.document.querySelector('#messages').innerHTML = '<div data-id="false_456@lid_OTHER000001" class="message-in">Nuevo mensaje</div>';
    await pause();
    assert.equal(w.document.querySelector('.asisto-message-toolbar'), null);
    assert.equal(calls.filter(call => call.action === 'SET_CONTEXT').at(-1).jid, '456@lid');
    assert.equal(calls.some(call => call.action === 'ACTIVE_CONTEXT'), false);
  } finally { dom.window.close(); }
});

test('contact help tooltip never replaces the visible chat name', async () => {
  const { dom, w, calls } = await mount();
  try {
    const header = w.document.querySelector('header');
    header.innerHTML = '<span title="haz clic aquí para ver la información de contacto"></span><span dir="auto" title="haz clic aquí para ver la información de contacto">Cliente nuevo</span>';
    await pause();
    assert.equal(calls.filter(call => call.action === 'SET_CONTEXT').at(-1).name, 'Cliente nuevo');
  } finally { dom.window.close(); }
});
test('a new header appearing before its messages does not retain the former contact', async () => {
  const { dom, w, calls } = await mount();
  try {
    w.document.querySelector('header').dataset.jid = '456@lid';
    w.document.querySelector('header span').textContent = 'CONFORMA SRL Romina';
    await pause();
    assert.equal(calls.filter(call => call.action === 'SET_CONTEXT').at(-1).jid, '');
    assert.equal(calls.filter(call => call.action === 'SET_CONTEXT').at(-1).name, 'CONFORMA SRL Romina');
    w.document.querySelector('#messages').innerHTML = '<div data-id="false_456@lid_OTHER000001" class="message-in">Nueva conversación</div>';
    await pause();
    assert.equal(calls.filter(call => call.action === 'SET_CONTEXT').at(-1).jid, '456@lid');
  } finally { dom.window.close(); }
});
test('a second refresh during a split chat switch cannot relabel or capture the former chat', async () => {
  const { dom, w, calls } = await mount();
  try {
    const header = w.document.querySelector('header'), rows = w.document.querySelector('#messages');
    w.document.querySelector('.asisto-message-control input').click();
    const staleSubmit = w.document.querySelector('.asisto-message-toolbar .primary');
    const before = calls.length;
    let notice = '';
    w.alert = message => { notice = message; };
    header.removeAttribute('data-jid');
    header.querySelector('span').textContent = 'Transcur';
    staleSubmit.click();
    assert.match(notice, /termine de cargar la conversación/);
    await pause();
    w.fixtureStorageChanged({ contactControlUpdated: {} }, 'session');
    await pause();
    assert.equal(calls.filter(call => call.action === 'SET_CONTEXT').at(-1).jid, '');
    assert.equal(calls.filter(call => call.action === 'SET_CONTEXT').at(-1).name, 'Transcur');
    assert.equal(w.document.querySelectorAll('.asisto-message-control').length, 0);
    assert.equal(calls.slice(before).some(call => ['CONTACT','CONTACTS','MESSAGES','ASSIGN_MESSAGES','CAPTURE_VISIBLE'].includes(call.action)), false);

    const orphan = rows.lastElementChild;
    orphan.removeAttribute('data-id');
    orphan.querySelector('[data-pre-plain-text]').setAttribute('data-pre-plain-text', audioStamp(new Date()));
    rows.replaceChildren(orphan);
    await pause(1550);
    assert.equal(calls.slice(before).some(call => call.action === 'CAPTURE_VISIBLE'), false);

    header.dataset.jid = '456@lid';
    const rightful = orphan.cloneNode(true);
    rightful.dataset.id = 'false_456@lid_TRANS000001';
    rightful.querySelector('.selectable-text').textContent = 'Mensaje correcto de Transcur';
    rows.append(rightful);
    await pause(1800);
    assert.equal(w.document.querySelectorAll('.asisto-message-control').length, 1);
    const accepted = calls.slice(before).find(call => call.action === 'CAPTURE_VISIBLE');
    assert.equal(accepted.jid, '456@lid');
    assert.deepEqual(Array.from(accepted.messages, row => [row.sourceKey, row.sourceJid, row.text]), [
      ['false_456@lid_TRANS000001', '456@lid', 'Mensaje correcto de Transcur'],
    ]);
  } finally { dom.window.close(); }
});
test('a keyed chat remains frozen when one mounted row comes from a different JID', async () => {
  const { dom, w, calls } = await mount();
  try {
    const rows = w.document.querySelector('#messages');
    const foreign = rows.lastElementChild.cloneNode(true);
    foreign.dataset.id = 'false_456@lid_OTHER000001';
    rows.append(foreign);
    await pause();
    assert.equal(calls.filter(call => call.action === 'SET_CONTEXT').at(-1).jid, '');
    assert.equal(w.document.querySelectorAll('.asisto-message-control').length, 0);
    foreign.remove(); await pause();
    assert.equal(calls.filter(call => call.action === 'SET_CONTEXT').at(-1).jid, '123@lid');
  } finally { dom.window.close(); }
});
test('a WhatsApp line change invalidates the same exact chat before later actions', async () => {
  const { dom, w, calls } = await mount();
  try {
    const old = calls.find(call => call.action === 'SET_CONTEXT');
    const post = w.postMessage.bind(w);
    let ownJid = '5491111111111@s.whatsapp.net';
    const nonces = new Set();
    w.postMessage = (message, origin) => {
      if (message.source !== 'asisto-whatsapp-self-v1' || !message.request) return post(message, origin);
      nonces.add(message.nonce);
      w.dispatchEvent(new w.MessageEvent('message', { source:w, origin,
        data:{ source:message.source, nonce:message.nonce, ownJid },
      }));
    };
    const verify = () => new Promise(resolve => assert.equal(w.fixtureIncoming({ ...old, action:'VERIFY_CHAT_CONTEXT' }, { id:'test' }, resolve), true));
    assert.equal((await verify()).active, true);
    ownJid = '5492222222222@s.whatsapp.net';
    assert.equal((await verify()).active, false);
    assert.equal(nonces.size, 2);
    assert.equal(calls.filter(call => call.action === 'SET_CONTEXT').at(-1).jid, '');
    assert.equal(w.document.querySelectorAll('.asisto-message-control').length, 0);
  } finally { dom.window.close(); }
});
test('visible recent messages from both sides are automatically sent to the analyzer as a batch', async () => {
  const { dom, w, calls } = await mount();
  try {
    const now = new Date(), stamp = `[${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}, ${now.getDate()}/${now.getMonth()+1}/${now.getFullYear()}] Magali: `;
    const first = w.document.querySelector('[data-id="false_123@lid_TEXT0000001"]');
    first.querySelector('[data-pre-plain-text]').setAttribute('data-pre-plain-text', stamp);
    const next = w.document.createElement('div'); next.className = 'message-out'; next.dataset.id = 'true_123@lid_TEXT0000002';
    next.innerHTML = `<div data-pre-plain-text="${stamp}"><span class="selectable-text">La respuesta ya fue enviada</span></div>`;
    w.document.querySelector('#messages').append(next);
    await pause(1800);
    const sent = calls.filter(call => call.action === 'CAPTURE_VISIBLE');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].jid, '123@lid');
    assert.equal(sent[0].messages.length, 2);
    assert.deepEqual(Array.from(sent[0].messages, message => message.fromMe), [false, true]);
    assert.deepEqual(Array.from(sent[0].messages, message => message.text), ['Ahora sí', 'La respuesta ya fue enviada']);
    assert.ok(sent[0].messages.every(message => message.jid === '123@lid' && Number.isFinite(Date.parse(message.at))));
  } finally { dom.window.close(); }
});
test('failed visible-message delivery is shown to the operator and is not treated as synchronized', async () => {
  const { dom, w, calls } = await mount();
  try {
    const now = new Date(), stamp = `[${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}, ${now.getDate()}/${now.getMonth()+1}/${now.getFullYear()}] Magali: `;
    const row = w.document.querySelector('[data-id="false_123@lid_TEXT0000001"]');
    row.querySelector('[data-pre-plain-text]').setAttribute('data-pre-plain-text', stamp);
    const original = w.chrome.runtime.sendMessage;
    w.chrome.runtime.sendMessage = async message => {
      if (message.action === 'CAPTURE_VISIBLE') { calls.push(message); return { error: 'authentication_required' }; }
      return original(message);
    };
    await pause(1800);
    assert.equal(calls.filter(call => call.action === 'CAPTURE_VISIBLE').length, 1);
    assert.match(w.document.querySelector('.asisto-capture-notice').textContent, /servidor necesita actualizarse/);
    assert.equal(calls.filter(call => call.action === 'MESSAGES').length, 1, 'no refresca ni marca el lote como sincronizado tras el error');
  } finally { dom.window.close(); }
});
test('selection and its evidence survive scrolling, remounting and refreshes', async () => {
  const { dom, w, calls } = await mount();
  try {
    const section = w.document.querySelector('#messages');
    const row = section.lastElementChild;
    let check = [...w.document.querySelectorAll('.asisto-message-control input')].at(-1);
    check.click(); const id = section.lastElementChild.dataset.asistoMessageId;
    const sameCheck = [...w.document.querySelectorAll('.asisto-message-control input')].at(-1);
    w.document.dispatchEvent(new w.Event('scroll', { bubbles: true })); await pause();
    assert.equal([...w.document.querySelectorAll('.asisto-message-control input')].at(-1), sameCheck);
    assert.equal(sameCheck.checked, true);
    section.lastElementChild.remove(); await pause();
    assert.match(w.document.querySelector('.asisto-message-toolbar strong').textContent, /1 seleccionados/);
    section.append(row); await pause();
    check = [...w.document.querySelectorAll('.asisto-message-control input')].at(-1);
    assert.equal(section.lastElementChild.dataset.asistoMessageId, id);
    assert.equal(check.checked, true);
    section.lastElementChild.remove(); await pause();
    w.document.querySelector('.asisto-message-toolbar .primary').click(); await pause();
    const request = calls.find(call => call.action === 'ASSIGN_MESSAGES');
    assert.deepEqual([...request.messageIds], ['TEXT0000001']);
    assert.equal(request.selectedMessages[0].text, 'Ahora sí');
  } finally { dom.window.close(); }
});
test('selecting media without text or an exposed date includes honest evidence without waiting for Baileys', async () => {
  const { dom, w, calls } = await mount();
  try {
    const row = w.document.querySelector('[data-id="false_123@lid_AUDIO000001"]');
    assert.ok(row.dataset.id);
    w.document.querySelector('.asisto-message-control input').click();
    w.document.querySelector('.asisto-message-toolbar .primary').click(); await pause();
    const request = calls.find(call => call.action === 'ASSIGN_MESSAGES');
    assert.match(request.selectedMessages[0].text, /Fecha original no visible/);
    assert.match(request.selectedMessages[0].text, /Audio seleccionado sin texto visible/);
    assert.ok(Number.isFinite(Date.parse(request.selectedMessages[0].at)));
  } finally { dom.window.close(); }
});
test('an audio stays selected when its transcription appears after the click', async () => {
  const { dom, w, calls } = await mount();
  try {
    const section = w.document.querySelector('#messages'), row = section.firstElementChild;
    row.querySelector('.message-in').append(w.document.createTextNode(' 0:34 15:29'));
    await pause();
    w.document.querySelector(`.asisto-message-control[data-asisto-message-id="${row.dataset.asistoMessageId}"] input`).click();
    const id = row.dataset.asistoMessageId;
    const transcript = w.document.createElement('span'); transcript.className = 'selectable-text'; transcript.textContent = 'Falta agregar el período contable';
    row.querySelector('.message-in').append(transcript); await pause();
    assert.equal(row.dataset.asistoMessageId, id);
    assert.equal(w.document.querySelector(`.asisto-message-control[data-asisto-message-id="${id}"] input`).checked, true);
    row.remove(); await pause(); section.insertBefore(row, section.firstElementChild); await pause();
    assert.equal(row.dataset.asistoMessageId, id);
    assert.equal(w.document.querySelector(`.asisto-message-control[data-asisto-message-id="${id}"] input`).checked, true);
    w.document.querySelector('.asisto-message-toolbar .primary').click(); await pause();
    assert.match(calls.find(call => call.action === 'ASSIGN_MESSAGES').selectedMessages[0].text, /período contable/);
  } finally { dom.window.close(); }
});
test('a completed local transcription appears inside its own audio bubble and never shows a PC processing label', async () => {
  const audio = { waId:'AUDIO000001', fromMe:false, audio:true, audioStatus:'pending' };
  const { dom, w, calls } = await mount([audio]);
  try {
    const row = w.document.querySelector('#messages [data-id="false_123@lid_AUDIO000001"]');
    await pause(350);
    assert.equal(row.querySelector('.asisto-audio-transcript'), null, 'pending audio has no transcript label');
    audio.audioStatus = 'transcribed';
    audio.localTranscript = 'El cliente solicita dos kilos de pulpa.';
    w.fixturePoll(); await pause(350);
    const transcript = row.querySelector('.message-in .asisto-audio-transcript');
    assert.equal(transcript?.textContent, audio.localTranscript);
    assert.equal(transcript?.dataset.asistoMessageId, 'false_123@lid_AUDIO000001');
    assert.equal(transcript?.getAttribute('aria-label'), 'Transcripción del audio');
    assert.doesNotMatch(transcript?.textContent || '', /transcripci[oó]n procesada en esta pc/i);
    const request = calls.find(call => call.action === 'MESSAGES');
    assert.ok(request.transcriptMessages.includes('false_AUDIO000001'));
  } finally { dom.window.close(); }
});
test('an assigned message is visually distinct and can still be selected and deselected', async () => {
  const assigned = [{ waId: 'TEXT0000001', at: '2026-09-14T15:33:00.000Z', fromMe: false, audio: false, assignments: [{ draftId: 'draft-1', shortId: '1', subject: 'Revisar factura', status: 'pending' }] }];
  const { dom, w } = await mount(assigned);
  try {
    const check = w.document.querySelector('.asisto-message-control[data-asisto-message-id="false_123@lid_TEXT0000001"] input');
    assert.equal(check.checked, false);
    assert.equal(check.indeterminate, true);
    check.click(); await pause();
    assert.equal(check.checked, true);
    assert.equal(check.indeterminate, false);
    assert.match(w.document.querySelector('.asisto-message-toolbar strong').textContent, /1 seleccionados/);
    check.click(); await pause();
    assert.equal(check.checked, false);
    assert.equal(check.indeterminate, true);
    assert.equal(w.document.querySelector('.asisto-message-toolbar'), null);
  } finally { dom.window.close(); }
});

test('successful assignment requests one explicit panel refresh for the saved draft', async () => {
  const { dom, w, calls } = await mount();
  try {
    w.document.querySelectorAll('.asisto-message-control input')[2].click();
    w.document.querySelector('.asisto-message-toolbar .primary').click(); await pause();
    const refresh = calls.find(call => call.action === 'SET_CONTEXT' && call.refresh === true);
    assert.ok(refresh);
    assert.equal(refresh.jid, '123@lid');
  } finally { dom.window.close(); }
});
