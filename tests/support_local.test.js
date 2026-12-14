// Asisto | Version: 5.00.074 | Fecha: 2026-09-09
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startLocal } = require('../desktop/support/local.cjs');
const fs = require('node:fs'), vm = require('node:vm');

test('local discovery is loopback-only and exposes device authorization only to the fixed Asisto extension', async () => {
  let account = { code: 'ABCDEF123456', token: 'private-device-secret', expiresAt: new Date(Date.now() + 600000) };
  const server = await startLocal({ port: 0, readAccount: () => account });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { Origin: 'https://asistobot.com.ar', 'X-Asisto-Local': '1' };
  try {
    assert.equal(server.address().address, '127.0.0.1');
    assert.equal((await fetch(base + '/pairing')).status, 403);
    assert.equal((await fetch(base + '/pairing', { headers: { ...headers, Origin: 'https://other.example' } })).status, 403);
    const reboundStatus = await new Promise((resolve, reject) => {
      require('node:http').get(base + '/pairing', { headers: { ...headers, Host: 'rebound.example' } }, response => { response.resume(); resolve(response.statusCode); }).on('error', reject);
    });
    assert.equal(reboundStatus, 403);
    const preflight = await fetch(base + '/pairing', { method: 'OPTIONS', headers: { Origin: headers.Origin, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'x-asisto-local', 'Access-Control-Request-Private-Network': 'true' } });
    assert.equal(preflight.status, 204); assert.equal(preflight.headers.get('access-control-allow-private-network'), 'true');
    const response = await fetch(base + '/pairing', { headers });
    assert.equal(response.headers.get('access-control-allow-origin'), headers.Origin);
    assert.deepEqual(await response.json(), { state: 'pending', code: account.code });
    account.expiresAt = new Date(0);
    assert.deepEqual(await (await fetch(base + '/pairing', { headers })).json(), { state: 'starting' });
    account = { ...account, token: 'A'.repeat(43), approved: true, userId: 'u1', tenantId: 't1' };
    assert.deepEqual(await (await fetch(base + '/pairing', { headers })).json(), { state: 'approved', userId: 'u1', tenantId: 't1' });
    assert.equal((await fetch(base + '/extension-session', { headers: { ...headers, Origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } })).status, 403);
    const extensionHeaders = { ...headers, Origin: 'chrome-extension://mhdkipfdcoobcghfoklghmpfgkcbbaop' };
    assert.deepEqual(await (await fetch(base + '/extension-session', { headers: extensionHeaders })).json(), { token: 'A'.repeat(43) });
    const workerHeaders = { 'X-Asisto-Local': '1', 'X-Asisto-Extension-Id': 'mhdkipfdcoobcghfoklghmpfgkcbbaop' };
    assert.deepEqual(await (await fetch(base + '/extension-session', { headers: workerHeaders })).json(), { token: 'A'.repeat(43) });
    assert.equal((await fetch(base + '/extension-session', { headers: { ...workerHeaders, Origin: 'https://other.example' } })).status, 403);
    assert.equal((await fetch(base + '/extension-session', { headers: { 'X-Asisto-Local': '1' } })).status, 403);
    assert.equal((await fetch(base + '/extension-session', { headers: { ...workerHeaders, 'X-Asisto-Extension-Id': 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } })).status, 403);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('audio recovery is limited to the approved extension, owner and exact message IDs', async () => {
  const account = { approved: true, token: 'A'.repeat(43), tenantId: 't1', userId: 'u1' };
  const accepted = [];
  let connected = false;
  const server = await startLocal({
    port: 0,
    readAccount: () => account,
    recoverAudio(messages) {
      if (!connected) throw new Error('not_connected');
      accepted.push(...messages);
    },
  });
  const url = 'http://127.0.0.1:' + server.address().port + '/recover-audio';
  const headers = { 'Content-Type': 'application/json', 'X-Asisto-Local': '1', Origin: 'chrome-extension://mhdkipfdcoobcghfoklghmpfgkcbbaop' };
  const row = { id: 'ABCDEF0123456789', jid: '123@lid', fromMe: false, at: new Date().toISOString() };
  const body = { owner: 't1:u1', messages: [row] };
  const post = (payload = body, headerChanges = {}) => fetch(url, { method: 'POST', headers: { ...headers, ...headerChanges }, body: JSON.stringify(payload) });
  try {
    assert.equal((await post(body, { Origin: 'https://asistobot.com.ar' })).status, 403);
    assert.equal((await post({ ...body, owner: 't1:u2' })).status, 403);
    account.approved = false;
    assert.equal((await post()).status, 401);
    account.approved = true;
    assert.equal((await post({ ...body, padding: 'X'.repeat(2048) })).status, 413);
    assert.equal((await post({ ...body, messages: [row, row, row, row] })).status, 400);
    assert.equal((await post({ ...body, messages: [{ ...row, id: 'bad_id' }] })).status, 400);
    assert.equal((await post({ ...body, messages: [{ ...row, jid: '123@g.us' }] })).status, 400);
    assert.equal((await post({ ...body, messages: [{ ...row, jid: '123@g.us', participant: 'clara' }] })).status, 400);
    assert.equal((await post({ ...body, messages: [{ ...row, fromMe: 'false' }] })).status, 400);
    assert.equal((await post({ ...body, messages: [{ ...row, at: undefined }] })).status, 400);
    assert.equal((await post({ ...body, messages: [{ ...row, at: new Date(Date.now() - 49 * 3600000).toISOString() }] })).status, 400);
    assert.equal((await post({ ...body, messages: [{ ...row, at: new Date(Date.now() + 6 * 60000).toISOString() }] })).status, 400);
    const disconnected = await post();
    assert.equal(disconnected.status, 409);
    assert.deepEqual(await disconnected.json(), { error: 'whatsapp_not_connected' });
    connected = true;
    assert.deepEqual(await (await post()).json(), { requested: 1 });
    assert.deepEqual(await (await post()).json(), { requested: 0 });
    const incomingGroup = { ...row, jid: '123-456@g.us', participant: '222@s.whatsapp.net' };
    const outgoingGroup = { ...row, jid: '123-456@g.us', fromMe: true };
    assert.deepEqual(await (await post({ ...body, messages: [incomingGroup, outgoingGroup] })).json(), { requested: 2 });
    assert.deepEqual(accepted, [row, incomingGroup, outgoingGroup]);
    for (let i = 0; i < 24; i++) {
      await post({ ...body, messages: [{ ...row, id: String(i).padStart(12, '0') }] });
    }
    assert.equal(accepted.length, 24);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('web connect detects this PC, approves under the logged-in account and blocks another account', async () => {
  const source = fs.readFileSync(require.resolve('../static/support.js'), 'utf8');
  for (const state of ['pending', 'scoped', 'wrongDomain', 'wrongOwner', 'accountChanged', 'approved', 'qr', 'other', 'denied']) {
    const elements = new Map(), calls = [];
    const element = id => {
      if (!elements.has(id)) elements.set(id, { textContent: '', value: '', replaceChildren() {}, append() {}, removeAttribute() {}, classList: { add() {} } });
      return elements.get(id);
    };
    const context = { URLSearchParams, AbortSignal, setTimeout, clearTimeout, setInterval() {}, structuredClone,
      location: { search: '?view=connection' }, window: { addEventListener() {} },
      document: { getElementById: element, querySelector: () => element('header'), body: element('body'), createElement: () => element('temporary') },
      fetch: async (url, options = {}) => {
        calls.push({ url, options });
        let result = {};
        if (url.startsWith('http://127.0.0.1:')) {
          if (state === 'denied') throw new Error('permission denied');
          if (['scoped', 'wrongDomain', 'wrongOwner', 'accountChanged'].includes(state)) {
            result = { state: 'pending', expectedTenant: state === 'wrongDomain' ? 'T2' : 'T1' };
            const headers = options.headers;
            if (state !== 'wrongOwner' && headers['X-Asisto-Pairing-Tenant'] === result.expectedTenant && headers['X-Asisto-Pairing-User'] === 'u1') result.code = 'ABCDEF123456';
          } else {
            result = state === 'pending' ? { state, code: 'ABCDEF123456' } : { state: 'approved', userId: state === 'other' ? 'u2' : 'u1', tenantId: 't1' };
          }
        } else if (url.endsWith('/status')) result = { ready: false, checks: [] };
        else if (url.endsWith('/capabilities')) result = { userId: 'u1', tenantId: state === 'accountChanged' && calls.filter(c => c.url === url).length > 1 ? 't2' : 't1' };
        else if (url.endsWith('/session')) result = state === 'qr' ? { state, desired: 'connected' } : { state: 'disconnected', desired: 'disconnected' };
        return { ok: true, json: async () => result };
      },
    };
    vm.runInNewContext(source, context);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.some(c => c.url.startsWith('http://127.0.0.1:')), false, 'local access only on user click');
    await element('connect').onclick({ preventDefault() {} });
    const mutations = calls.filter(c => c.options.method === 'POST');
    if (state === 'pending' || state === 'scoped') {
      assert.equal(mutations.length, 1, 'approval already starts WhatsApp; a second mutation would clear the QR');
      assert.equal(mutations[0].url, '/api/support/device/approve');
      assert.deepEqual(JSON.parse(mutations[0].options.body), { code: 'ABCDEF123456' });
    } else if (state === 'approved') {
      assert.deepEqual(mutations.map(c => c.url), ['/api/support/session']);
    } else assert.equal(mutations.length, 0);
    assert.equal(element('connect').disabled, false);
  }
});
