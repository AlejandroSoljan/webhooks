const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const { offerMecanIOSInstall } = require('../mecan_ios_install');
const ticket = { id: '0123456789abcdef01234567', claimed: true, status: 'WAITING' };
const origin = 'https://asisto.com.ar/customer-app/MCN';
const script = readFileSync(require.resolve('../ios-mecan/Sources/ImportClipTicket.js'), 'utf8');

function safari({ enabled = true, ua = 'iPhone Version/17 Mobile Safari/604.1', tenant = 'MCN' } = {}) {
  const dom = new JSDOM('<section id="my"></section>', { url: origin });
  const context = vm.createContext({ URL, URLSearchParams, Date, TENANT: tenant, MECAN_IOS_APP_CLIP_ENABLED: enabled,
    navigator: { userAgent: ua }, document: dom.window.document, window: dom.window,
    prepareMecanTicketTransfer: async () => ({ code: 'a'.repeat(43), expiresAt: new Date(Date.now() + 99999).toISOString() })
  });
  vm.runInContext(offerMecanIOSInstall.toString(), context);
  context.offerMecanIOSInstall(ticket);
  return dom;
}
test('only offers an enabled clip to MCN Safari, with the issued ticket', async () => {
  const dom = safari();
  await new Promise(resolve => setImmediate(resolve));
  const link = new URL(dom.window.document.querySelector('a').href);
  assert.equal(link.origin, 'https://appclip.apple.com');
  assert.deepEqual(Object.fromEntries(link.searchParams), { p: 'ar.com.asisto.mecan.Clip', ticket: ticket.id, code: 'a'.repeat(43) });
  dom.window.close();
  for (const options of [{ enabled: false }, { tenant: 'OTRO' }, { ua: 'iPhone Mobile MecanIOS/1.0.1' }, { ua: 'Android Safari/600' }]) {
    const other = safari(options);
    assert.equal(other.window.document.querySelector('a'), null);
    other.window.close();
  }
});

test('imports the same ticket into a different installation and retries without a second transfer', async () => {
  const dom = new JSDOM('', { url: origin });
  const storage = dom.window.localStorage;
  storage.setItem('asistoInstallId', 'full-app');
  storage.setItem('asistoTicketId', 'another-ticket');
  let claimed = false, grants = 0;
  const fetch = async (url, options) => {
    assert.ok(url.startsWith('/api/customer-app/MCN/tickets/' + ticket.id));
    if (url.endsWith('/handoff')) {
      assert.equal(JSON.parse(options.body).installId, 'clip-owner');
      grants++;
      return Response.json({ code: 'grant' });
    }
    if (url.endsWith('/claim')) {
      assert.deepEqual(JSON.parse(options.body), { installId: 'full-app', code: 'grant' });
      claimed = true;
    } else assert.ok(url.endsWith('?installId=full-app'));
    return claimed ? Response.json(ticket) : new Response(null, { status: 404 });
  };
  const c = vm.createContext({ fetch, location: dom.window.location, localStorage: storage, ticket: ticket.id, clipOwner: 'clip-owner' });
  for (let i = 0; i < 2; i++) assert.equal(await vm.runInContext('(async()=>{' + script + '})()', c), 'imported');
  assert.equal(grants, 1);
  assert.deepEqual(JSON.parse(storage.asistoTicketIds), ['another-ticket', ticket.id]);
  assert.equal(storage.asistoTicketId, ticket.id);
  dom.window.close();
});
