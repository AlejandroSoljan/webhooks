const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { JSDOM } = require('jsdom');

test('background checks the live chat before reading or mutating a task', async () => {
  const data = new Map(), requests = [], listeners = [], sidebars = [];
  const extensionId = 'a'.repeat(32), owner = 'ALSO:active', tabId = 5;
  const ownJid = '5491111111111@s.whatsapp.net';
  const old = { owner, jid: '123@lid', contextEpoch: 100 };
  const next = { owner, jid: '456@lid', contextEpoch: 101 };
  let rendered = old;
  const chrome = {
    runtime: {
      id: extensionId,
      getURL: path => 'chrome-extension://' + extensionId + '/' + path,
      onMessage: { addListener: listener => listeners.push(listener) },
    },
    sidePanel: { async open({ tabId: sidebarTab }) { sidebars.push(sidebarTab); } },
    tabs: { async sendMessage(id, query) {
      return { ownJid, active: id === tabId && query.action === 'VERIFY_CHAT_CONTEXT' &&
        ['owner','jid','contextEpoch'].every(key => query[key] === rendered[key]) };
    } },
    action: { onClicked: { addListener() {} } },
    storage: { session: {
      get: async key => ({ [key]: data.get(key) }),
      set: async changes => Object.entries(changes).forEach(([key, value]) => data.set(key, value)),
    } },
  };
  const fetch = async (url, options) => {
    requests.push({ url, options });
    const result = url.includes('127.0.0.1') ? { token: 'a'.repeat(43) } :
      url.endsWith('/session') ? { tenantId: 'ALSO', userId: 'active', csrf: 'fixture' } : { revision: 2 };
    return { ok: true, headers: { get: () => 'application/json' }, json: async () => result };
  };
  runInNewContext(readFileSync(require.resolve('../extensions/whatsapp-support/background.js'), 'utf8'), { chrome, fetch, AbortSignal });
  const whatsapp = { id: extensionId, url: 'https://web.whatsapp.com/', tab: { id: tabId } };
  const panel = { id: extensionId, url: chrome.runtime.getURL('panel.html') };
  const send = (message, sender) => new Promise(resolve => assert.equal(listeners[0](message, sender, resolve), true));

  await send({ action: 'SET_CONTEXT', name: 'Primero', ...old }, whatsapp);
  rendered = next;
  const stale = await send({ action: 'SAVE', id: 'task-old', revision: 1, ...old, tabId }, panel);
  assert.equal(stale.error, 'chat_context_changed', 'the DOM can change before the asynchronous context update arrives');
  assert.equal(requests.some(({ url }) => url.includes('/drafts/')), false);

  await send({ action: 'SET_CONTEXT', name: 'Segundo', ...next }, whatsapp);
  await send({ action:'MESSAGES', ...next, tabId, transcriptMessages:[
    'false_AUDIO000001', 'not-a-whatsapp-key', 'false_AUDIO000001', 'true_AUDIO000002',
  ] }, whatsapp);
  const messagesRequest = requests.find(({ url }) => url.includes('/messages?'));
  const messagesUrl = new URL(messagesRequest.url);
  assert.equal(messagesUrl.searchParams.get('jid'), next.jid);
  assert.equal(messagesUrl.searchParams.get('transcripts'), 'false_AUDIO000001,true_AUDIO000002');
  const staleOpen = await send({ action: 'OPEN', ...old }, whatsapp);
  assert.equal(staleOpen.error, 'chat_context_changed');
  assert.equal((await send({ action: 'OPEN', name:'Segundo', ...next }, whatsapp)).ok, true);
  assert.deepEqual(sidebars, [tabId, tabId]);
  const standalone = { ...panel, url: chrome.runtime.getURL('panel.html') + '?waTab=5' };
  await send({ action: 'DETAIL', id: 'task-new', ...next, tabId }, standalone);
  assert.equal(listeners[0]({ action:'DETAIL', id:'task-new', ...next, tabId:9 }, standalone, () => {}), false);
  const delayed = await send({ action: 'SET_CONTEXT', name: 'Primero', ...old }, whatsapp);
  assert.equal(delayed.error, 'chat_context_changed');
  assert.equal(data.get('selection-' + tabId).jid, next.jid);
  await send({ action: 'SAVE', id: 'task-new', revision: 1, ...next, tabId }, panel);
  const [detail, save] = requests.filter(({ url }) => url.includes('/drafts/'));
  assert.match(detail.url, /task-new\?jid=456%40lid$/);
  assert.equal(JSON.parse(save.options.body).jid, next.jid);
  assert.equal(save.options.headers['X-Asisto-Chat-Identity'], '1');
  assert.equal(save.options.headers['X-Asisto-WhatsApp-Line'], ownJid);
});

test('browser line comes from the exact tab and cannot be supplied by the panel', async () => {
  const requests = [], tabReads = [], listeners = [], tabId = 5, extensionId = 'a'.repeat(32);
  const ownJid = '5491111111111@s.whatsapp.net';
  let reported = '5492222222222@s.whatsapp.net';
  const chrome = {
    runtime: { id: extensionId, getURL: suffix => 'chrome-extension://' + extensionId + '/' + suffix,
      onMessage: { addListener: listener => listeners.push(listener) } },
    tabs: { async sendMessage(id, query, options) {
      tabReads.push({id, action:query.action, frameId:options.frameId});
      return { ownJid: reported };
    } },
    action: { onClicked: { addListener() {} } },
  };
  const fetch = async (url, options) => {
    requests.push({ url, options });
    let result, ok = true;
    if (url.includes('127.0.0.1')) result = { token:'a'.repeat(43) };
    else if (url.endsWith('/session')) result = { tenantId:'ALSO', userId:'active' };
    else if (options.headers['X-Asisto-WhatsApp-Line'] !== ownJid) {
      ok = false; result = { error:'whatsapp_chat_line_unverified' };
    } else result = { chats:[] };
    return { ok, headers:{ get: () => 'application/json' }, json:async () => result };
  };
  runInNewContext(readFileSync(require.resolve('../extensions/whatsapp-support/background.js'), 'utf8'), { chrome, fetch, AbortSignal });
  const sender = { id:extensionId, url:chrome.runtime.getURL('panel.html') };
  const panelIndex = () => new Promise(resolve => listeners[0]({ action:'PANEL_INDEX', ownJid, tabId }, sender, resolve));
  assert.equal((await panelIndex()).error, 'whatsapp_chat_line_unverified');
  assert.equal(requests.at(-1).options.headers['X-Asisto-WhatsApp-Line'], reported);
  assert.deepEqual(tabReads, [{id:tabId, action:'GET_WHATSAPP_SELF', frameId:0}]);

  reported = '12345@lid'; requests.length = 0;
  const unverified = await panelIndex();
  assert.equal(unverified.data.ownLineVerified, false);
  assert.equal(unverified.data.index, null);
  assert.equal(requests.some(({ url }) => url.endsWith('/index')), false);
  reported = ownJid;
  assert.equal((await panelIndex()).data.index.owner, 'ALSO:active');
});

test('WhatsApp MAIN-world bridge reports only a live self phone and rejects conflicts', async () => {
  const { window } = new JSDOM('', { url:'https://web.whatsapp.com/', runScripts:'outside-only' });
  const source = 'asisto-whatsapp-self-v1', nonce = 'a'.repeat(36), replies = [];
  let current = { user:'5491111111111', server:'c.us' };
  const getCandidate = () => current;
  window.require = name => ({ WAWebUserPrefsMeUser: { getMaybeMePnUser:getCandidate },
    WAWebSocketModel: { Socket: { state:'CONNECTED' } } })[name];
  window.postMessage = message => { if (message.source === source) replies.push(message); };
  window.Store = {};
  window.eval(readFileSync(require.resolve('../extensions/whatsapp-support/contacts-main.js'), 'utf8'));
  const getLine = () => {
    window.dispatchEvent(new window.MessageEvent('message', {
      source:window, origin:window.location.origin, data:{ source, request:true, nonce },
    }));
    assert.equal(replies.at(-1).nonce, nonce);
    return replies.at(-1).ownJid;
  };
  try {
    assert.equal(getLine(), '5491111111111@s.whatsapp.net');
    window.Store.Conn = { wid:{ _serialized:'5492222222222@c.us' } };
    assert.equal(getLine(), '');
    delete window.Store.Conn;
    current = { _serialized:'999999999999@lid' };
    window.localStorage.setItem('last-wid', '5491111111111@c.us');
    assert.equal(getLine(), '');
    current = { user:'5492222222222', server:'c.us' };
    assert.equal(getLine(), '5492222222222@s.whatsapp.net');
    await new Promise(resolve => setTimeout(resolve, 0));
  } finally { window.close(); }
});

test('panel waits for an exact chat even when its display name matches a known contact', async () => {
  const load = file => readFileSync(require.resolve('../extensions/whatsapp-support/' + file), 'utf8');
  const { window } = new JSDOM(load('panel.html'), { url: 'https://panel.example/?waTab=5', runScripts: 'outside-only' });
  const owner = 'ALSO:active', tabId = 5, calls = [];
  const index = { owner, chats: [{ jid:'123@lid', name:'Nombre repetido', count:3 }], knownChats: [{ jid:'123@lid', name:'Nombre repetido', count:3 }] };
  let stored = { owner, jid:'', name:'Nombre repetido', contextEpoch:1 }, onChanged;
  window.chrome = {
    runtime: { getManifest: () => ({version:'1.0.82'}), sendMessage: async request => {
      calls.push(request);
      return { data: request.action === 'PANEL_INDEX' ? { session:{tenantId:'ALSO',userId:'active',username:'Operador'}, index } : [] };
    } },
    tabs: { query: async () => [{ id:90 }] },
    storage: {
      session: { get: async key => ({ [key]:stored }) },
      onChanged: { addListener: listener => { onChanged = listener; } },
    },
  };
  try {
    window.eval(load('matcher.js')); window.eval(load('panel.js'));
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(calls.find(call => call.action === 'PANEL_INDEX').tabId, tabId);
    assert.equal(calls.some(call => call.action === 'DRAFTS'), false);
    assert.equal(window.document.getElementById('editor').hidden, true);

    stored = { owner, jid:'456@lid', name:'Nombre repetido', contextEpoch:2 };
    await onChanged({ ['selection-' + tabId]: { newValue:stored } }, 'session');
    await new Promise(resolve => setTimeout(resolve, 20));
    const drafts = calls.filter(call => call.action === 'DRAFTS');
    assert.deepEqual(drafts.map(({ jid, contextEpoch }) => [jid, contextEpoch]), [['456@lid',2]]);
  } finally { window.close(); }
});
