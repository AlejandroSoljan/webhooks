// Asisto | Version: 5.00.382 | Fecha: 2026-12-18
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const { storage } = require('./storage.cjs');
const { startLocal } = require('./local.cjs');
const BUILD_VERSION = (() => {
  try {
    const source = fs.readFileSync(__filename, 'utf8').slice(0, 240);
    const embedded = /^\/\/ Asisto \| Version: (\d+\.\d+\.\d+) \|/m.exec(source)?.[1];
    if (embedded) return embedded;
  } catch {}
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'ASISTO_VERSION.json'), 'utf8')).version; }
  catch { return null; }
})();
const BASE = 'https://asistobot.com.ar';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const MAX_UPLOAD_BYTES = 110000;
const uploadBytes = messages => Buffer.byteLength(JSON.stringify({ messages }));

function fitOutboxMessage(message) {
  let fitted = message;
  if (message.raw && (message.raw.length > 64000 || uploadBytes([message]) > MAX_UPLOAD_BYTES)) {
    fitted = { ...message, raw: null };
  }
  if (fitted.text && (fitted.text.length > 20000 || uploadBytes([fitted]) > MAX_UPLOAD_BYTES)) {
    fitted = { ...fitted, text: '', contentTooLarge: true };
  }
  return uploadBytes([fitted]) <= MAX_UPLOAD_BYTES ? fitted : null;
}

// Read a separate contact snapshot without rewinding Baileys' app-state versions,
// replacing authentication, or applying settings/messages from the snapshot.
async function readContactSnapshot(b, socket, readAuth, collection = 'critical_unblock_low') {
  const response = await socket.query({ tag: 'iq', attrs: { to: 's.whatsapp.net', xmlns: 'w:sync:app:state', type: 'set' }, content: [{ tag: 'sync', attrs: {}, content: [{ tag: 'collection', attrs: { name: collection, version: '0', return_snapshot: 'true' } }] }] }, 15000);
  const result = (await b.extractSyncdPatches(response, { signal: AbortSignal.timeout(30000) }))[collection];
  if (!result?.snapshot) throw new Error('contact_snapshot_unavailable');
  const keyCache = new Map();
  const getKey = async key => { if (!keyCache.has(key)) keyCache.set(key, readAuth('app-state-sync-key:' + key)); return keyCache.get(key); }, logger = require('pino')({ level: 'silent' });
  const decoded = await b.decodeSyncdSnapshot(collection, result.snapshot, getKey, undefined, true, logger);
  let state = decoded.state, batch = result;
  for (let page = 0; page < 10; page++) {
    if (batch.patches?.length) {
      const delta = await b.decodePatches(collection, batch.patches, state, getKey, { signal: AbortSignal.timeout(30000) }, undefined, logger);
      state = delta.state; Object.assign(decoded.mutationMap, delta.mutationMap);
    }
    if (!batch.hasMorePatches) break;
    if (page === 9) throw new Error('contact_snapshot_incomplete');
    const more = await socket.query({ tag: 'iq', attrs: { to: 's.whatsapp.net', xmlns: 'w:sync:app:state', type: 'set' }, content: [{ tag: 'sync', attrs: {}, content: [{ tag: 'collection', attrs: { name: collection, version: String(state.version), return_snapshot: 'false' } }] }] }, 15000);
    batch = (await b.extractSyncdPatches(more, { signal: AbortSignal.timeout(30000) }))[collection];
    if (!batch) throw new Error('contact_snapshot_incomplete');
  }
  const contacts = [];
  const actions = {};
  for (const mutation of Object.values(decoded.mutationMap)) {
    for (const key of Object.keys(mutation.syncAction?.value || {})) if (key.endsWith('Action')) actions[key] = (actions[key] || 0) + 1;
    const action = mutation.syncAction?.value?.contactAction || mutation.syncAction?.value?.lidContactAction;
    const id = mutation.index?.[1];
    if (!action || !/^[0-9]+@(s\.whatsapp\.net|lid)$/.test(id || '')) continue;
    const name = action.fullName || action.firstName || action.username;
    if (!name) continue;
    const user = id.split('@')[0], isLid = id.endsWith('@lid');
    const mapped = readAuth('lid-mapping:' + user + (isLid ? '_reverse' : ''));
    contacts.push({ id, name, lid: action.lidJid || (isLid ? id : typeof mapped === 'string' && /^\d+$/.test(mapped) ? mapped + '@lid' : undefined), phoneNumber: action.pnJid || (!isLid ? id : typeof mapped === 'string' && /^\d+$/.test(mapped) ? mapped + '@s.whatsapp.net' : undefined) });
  }
  contacts.diagnostics = { collection, mutations: Object.keys(decoded.mutationMap).length, actions };
  return contacts;
}

async function run(options = {}) {
  const profile = options.profile || process.argv[2];
  if (!profile || !path.isAbsolute(profile)) throw new Error('Profile required');
  const store = options.store || storage(profile), instance = crypto.randomUUID(), pause = options.sleep || sleep;
  const inbound = { upsertEvents: 0, messagesObserved: 0, messagesProcessed: 0, pendingBatches: 0, lastUpsertAt: null, lastUpsertType: null };
  const status = value => fs.writeFileSync(path.join(profile, 'status.json'), JSON.stringify({ ...value, ...(BUILD_VERSION ? { agentVersion: BUILD_VERSION } : {}), inbound: { ...inbound }, updatedAt: new Date().toISOString() }));
  let account = store.read('account'), socket, readySocket, socketGeneration = 0, stopped = false, retryAt = 0, tail = Promise.resolve(), releaseInbound = () => {};
  if (!options.loadBaileys) require('./media-stream-patch.cjs').applyMediaStreamPatch();
  const b = await (options.loadBaileys || (() => import('@whiskeysockets/baileys')))();
  let webVersion, refreshWebVersionAt = 0;
  const request = async (route, body = {}) => {
    const response = await (options.fetchImpl || fetch)(BASE + '/api/support/device/' + route, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { 'Content-Type': 'application/json', 'X-Asisto-Instance': instance, ...(account?.token ? { Authorization: 'Bearer ' + account.token } : {}) }, body: JSON.stringify(body) });
    if (!response.ok) { const error = new Error('Agent request failed'); error.status = response.status; throw error; }
    return response.json();
  };
  options.transcription?.setRemote(request);
  const stopSocket = () => { socketGeneration++; releaseInbound(); releaseInbound = () => {}; const current = socket; socket = undefined; readySocket = undefined; current?.end(undefined); };
  if (options.audioRecovery) options.audioRecovery.request = messages => {
    const active = socket;
    if (!active || active !== readySocket || typeof active.requestPlaceholderResend !== 'function') throw new Error('whatsapp_not_connected');
    for (const { jid, id, fromMe, at, participant } of messages) {
      // Baileys requests the missing record from the linked account's phone.
      // Its reply goes through messages.upsert, including normal queue dedup.
      Promise.resolve().then(() => {
        if (socket !== active || readySocket !== active) return;
        const key = { remoteJid: jid, id, fromMe, ...(participant ? { participant } : {}) };
        return active.requestPlaceholderResend(key, { key, messageTimestamp: Math.floor(Date.parse(at) / 1000) });
      }).catch(() => {});
    }
  };
  const quit = () => { stopped = true; stopSocket(); };
  process.on('SIGINT', quit); process.on('SIGTERM', quit);
  if (!account?.approved) {
    if (!account || new Date(account.expiresAt) <= new Date()) {
      account = await request('start', { name: os.hostname(), sessionsPanel: true }); store.write('account', account);
    }
    // Publish the pairing link for manual opening; the background agent never opens a browser.
    const url = new URL(account.verificationUrl);
    if (url.origin !== BASE || !['/ui/support', '/admin/wweb'].includes(url.pathname)) throw new Error('Invalid approval URL');
    status({ state: 'awaiting_approval', verificationUrl: url.href });
    while (!stopped && new Date(account.expiresAt) > new Date()) {
      try {
        const state = await request('poll');
        if (state.state === 'approved') { account = { ...account, ...state, approved: true }; store.write('account', account); break; }
      } catch (error) { if (error.status === 401) { store.write('account', null); return; } }
      await pause(3000);
    }
    if (!account.approved || stopped) return;
  }
  // Auth remains on this Windows user's PC. No MongoDB or global Asisto secret.
  const readAuth = id => { const value = store.read('auth:' + id); return value ? JSON.parse(value, b.BufferJSON.reviver) : null; };
  const writeAuth = (id, value) => {
    const ids = store.read('auth-index') || [];
    if (!ids.includes(id)) store.write('auth-index', [...ids, id]);
    store.write('auth:' + id, value == null ? null : JSON.stringify(value, b.BufferJSON.replacer));
  };
  const clearAuth = () => { for (const id of store.read('auth-index') || []) store.write('auth:' + id, null); store.write('auth-index', []); };
  // Preserve the saved queue order without reading thousands of payload files at startup.
  const order = new Map(Object.entries(store.read('outbox-order') || {})), seen = new Set(store.read('outbox-index') || []);
  const contacts = store.read('contacts') || {}, contactPending = new Set(store.read('contacts-pending') || []);
  const priorityContacts = new Set();
  const contactName = jid => contacts[jid]?.name || contacts[jid]?.notify || contacts[jid]?.verifiedName || '';
  const contactRecord = jid => {
    const { aliases = [], addressBinding, identityConflict } = contacts[jid] || {};
    const name = contactName(jid) || (addressBinding ? contactName(addressBinding.pn) || contactName(addressBinding.lid) : '');
    return { jid, name, aliases, addressBinding, identityConflict };
  };
  const rememberContacts = updates => {
    let changed = false;
    for (const update of updates || []) {
      const aliases = [update.id, update.lid, update.phoneNumber].filter(id => /^[^@]+@(s\.whatsapp\.net|lid)$/.test(id || ''));
      const lids = [...new Set(aliases.filter(id => /^\d+@lid$/.test(id)))];
      const phones = [...new Set(aliases.filter(id => /^\d+@s\.whatsapp\.net$/.test(id)))];
      const binding = lids.length === 1 && phones.length === 1 ? { lid: lids[0], pn: phones[0] } : null;
      for (const jid of aliases) {
        const next = { ...contacts[jid] };
        next.aliases = [...new Set([...(next.aliases || []), ...aliases])].slice(0, 5);
        const previous = next.addressBinding;
        if (lids.length > 1 || phones.length > 1 || (binding && previous && (previous.lid !== binding.lid || previous.pn !== binding.pn))) {
          next.identityConflict = true;
          delete next.addressBinding;
        } else if (binding && !next.identityConflict) {
          next.addressBinding = binding;
          next.aliases = [...new Set([binding.lid, binding.pn, ...next.aliases])].slice(0, 5);
        }
        for (const key of ['name', 'notify', 'verifiedName']) if (typeof update[key] === 'string' && update[key].trim()) next[key] = update[key].trim().slice(0, 200);
        if (JSON.stringify(next) !== JSON.stringify(contacts[jid] || {})) { contacts[jid] = next; contactPending.add(jid); changed = true; }
      }
    }
    if (changed) { store.write('contacts', contacts); store.write('contacts-pending', [...contactPending]); }
  };
  // Baileys can learn address pairs after its contact snapshot was saved.
  // Publish only reciprocal pairs from the linked device's own key store.
  void (async () => {
    const knownBindings = [];
    let scanned = 0;
    for (const jid of Object.keys(contacts)) {
      if (stopped) break;
      const [user, domain] = jid.split('@');
      if (!/^\d+$/.test(user) || !['lid', 's.whatsapp.net'].includes(domain)) continue;
      try {
        const paired = readAuth('lid-mapping:' + user + (domain === 'lid' ? '_reverse' : ''));
        if (typeof paired === 'string' && /^\d+$/.test(paired)) {
          const reverse = readAuth('lid-mapping:' + paired + (domain === 'lid' ? '' : '_reverse'));
          if (reverse === user) {
            const pn = (domain === 'lid' ? paired : user) + '@s.whatsapp.net';
            const lid = (domain === 'lid' ? user : paired) + '@lid';
            if (contactName(pn) || contactName(lid)) knownBindings.push({ id: pn, lid, phoneNumber: pn });
          }
        }
      } catch { /* Skip an unreadable mapping and retain the existing contact. */ }
      if (++scanned % 25 === 0) {
        if (knownBindings.length >= 100) {
          const batch = knownBindings.splice(0);
          rememberContacts(batch);
          for (const { id, lid } of batch) {
            if (contactPending.has(id)) priorityContacts.add(id);
            if (contactPending.has(lid)) priorityContacts.add(lid);
          }
        }
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    }
    if (!stopped && knownBindings.length) {
      rememberContacts(knownBindings);
      for (const { id, lid } of knownBindings) {
        if (contactPending.has(id)) priorityContacts.add(id);
        if (contactPending.has(lid)) priorityContacts.add(lid);
      }
    }
  })().catch(() => { /* Contact changes remain available for the next agent start. */ });
  let uploadLimit = 25;
  const recentFirst = ids => ids.sort((a, b) => (order.get(b) || 0) - (order.get(a) || 0));
  const groupNames = new Map();
  const rememberGroups = rows => { for (const row of rows || []) { const name = row.subject || row.name; if (row.id?.endsWith('@g.us') && name) groupNames.set(row.id, name); } };
  const imageOcr = require('./image-ocr.cjs');
  const recognizeImage = options.recognizeImage || imageOcr.recognizeMessage;
  const queue = async (messages, historical = false, isCurrent = () => true) => {
    for (let offset = 0; offset < messages.length; offset += 50) {
      if (!isCurrent()) return;
      const batch = messages.slice(offset, offset + 50).filter(Boolean);
      rememberContacts(batch.filter(raw => !raw.key?.fromMe && raw.pushName).map(raw => ({ id: raw.key?.remoteJid, notify: raw.pushName })));
      const index = new Set(store.read('outbox-index') || []);
      let changed = false;
      for (const raw of batch) {
        const at = new Date(Number(raw.messageTimestamp) * 1000);
        if (!Number.isFinite(+at) || +at <= 0) continue;
        const msg = b.normalizeMessageContent(raw.message), jid = raw.key?.remoteJid;
        if (!msg || !raw.key?.id || !/^(?:[^@]+@(s\.whatsapp\.net|lid)|\d+(?:-\d+)?@g\.us)$/.test(jid || '')) continue;
        const id = crypto.createHash('sha256').update(JSON.stringify([jid, raw.key.id, !!raw.key.fromMe])).digest('hex');
        if (seen.has(id)) continue;
        const image = msg.imageMessage, video = msg.videoMessage;
        const caption = msg.conversation || msg.extendedTextMessage?.text || image?.caption || video?.caption || msg.documentMessage?.caption || '';
        let content = caption;
        if (image) {
          let recognized = '';
          try { recognized = await recognizeImage(image, b); } catch { /* Keep an honest placeholder; never upload the image bytes. */ }
          if (recognized) content = [caption, '[Texto detectado localmente en la imagen]', recognized].filter(Boolean).join('\n');
          else if (!content) content = '[Imagen recibida sin texto]';
        }
        if (!isCurrent()) return;
        if (video && !content) content = '[Video recibido sin texto]';
        if (!content && !msg.audioMessage) continue;
        const audio = msg.audioMessage;
        const message = { id: raw.key.id, jid, fromMe: !!raw.key.fromMe, name: jid.endsWith('@g.us') ? groupNames.get(jid) || '' : contactName(jid), at: at.toISOString(), text: content.length > 20000 ? '' : content, contentTooLarge: content.length > 20000, audio: audio ? { seconds: Number(audio.seconds || 0), mimetype: audio.mimetype || 'audio/ogg', bytes: Number(audio.fileLength || 0) } : null, image: image ? { mimetype: image.mimetype || 'image/jpeg', bytes: Number(image.fileLength || 0), hasCaption: !!image.caption } : null, raw: audio ? JSON.stringify(raw, b.BufferJSON.replacer) : null };
        // An interrupted upload is replayed idempotently using the WhatsApp ID.
        store.write('outbox:' + id, { ...message, historical }); index.add(id); seen.add(id); order.set(id, +at); changed = true;
      }
      if (changed && isCurrent()) { store.write('outbox-index', recentFirst([...index])); store.write('outbox-order', Object.fromEntries(order)); }
      // Large history events must yield so heartbeat and uploads keep running.
      await pause(0);
    }
  };
  const connect = async () => {
    if (b.fetchLatestWaWebVersion && Date.now() >= refreshWebVersionAt) {
      refreshWebVersionAt = Date.now() + 30_000;
      const latest = await b.fetchLatestWaWebVersion({ signal: AbortSignal.timeout(5_000) }).catch(() => null);
      if (latest?.isLatest && latest.version?.length === 3 && latest.version.every(Number.isSafeInteger)) {
        webVersion = latest.version;
        refreshWebVersionAt = Date.now() + 60 * 60_000;
      }
    }
    if (stopped) return;
    const creds = readAuth('creds') || b.initAuthCreds(); writeAuth('creds', creds);
    const generation = ++socketGeneration;
    const active = b.default({ ...(webVersion ? { version: webVersion } : {}), auth: { creds, keys: {
      async get(type, ids) { const result = {}; for (const id of ids) { let value = readAuth(type + ':' + id); if (type === 'app-state-sync-key' && value) value = b.proto.Message.AppStateSyncKeyData.create(value); result[id] = value; } return result; },
      async set(data) { for (const [type, values] of Object.entries(data)) for (const [id, value] of Object.entries(values)) writeAuth(type + ':' + id, value); },
    } }, logger: require('pino')({ level: 'silent' }), markOnlineOnConnect: false, syncFullHistory: true, shouldSyncHistoryMessage: () => true, shouldIgnoreJid: jid => /@(broadcast|newsletter)$/.test(jid), getMessage: async () => undefined });
    socket = active;
    // Keep inbound messages off the connection/contact event chain. Contact snapshot
    // restoration and history imports can take minutes; neither may hold live upserts.
    let openInbound;
    let inboundOpened = false;
    const inboundReady = new Promise(resolve => { openInbound = () => { if (!inboundOpened) { inboundOpened = true; resolve(); } }; });
    releaseInbound = openInbound;
    const liveMessages = [], historyMessages = [];
    let drainingMessages = false;
    const failSocket = () => { if (generation === socketGeneration) { stopSocket(); retryAt = Date.now() + 15000; } };
    const drainMessages = () => {
      if (drainingMessages) return;
      drainingMessages = true;
      void (async () => {
        await inboundReady;
        while (generation === socketGeneration && readySocket === active) {
          const job = liveMessages.shift() || historyMessages.shift();
          if (!job) break;
          job.before?.();
          await queue(job.messages, job.historical, () => generation === socketGeneration && readySocket === active);
          inbound.messagesProcessed += job.messages.length;
          inbound.pendingBatches = Math.max(0, inbound.pendingBatches - 1);
        }
      })().catch(failSocket).finally(() => {
        drainingMessages = false;
        if (generation === socketGeneration && readySocket === active && (liveMessages.length || historyMessages.length)) drainMessages();
      });
    };
    const enqueueMessages = (messages, historical = false, before) => {
      const rows = messages || [];
      if (!rows.length) { if (before) { (historical ? historyMessages : liveMessages).push({ messages: [], historical, before }); inbound.pendingBatches++; } }
      for (let offset = 0; offset < rows.length; offset += 25) {
        (historical ? historyMessages : liveMessages).push({ messages: rows.slice(offset, offset + 25), historical, ...(offset === 0 && before ? { before } : {}) });
        inbound.pendingBatches++;
      }
      drainMessages();
    };
    const event = fn => { tail = tail.then(async () => { if (generation === socketGeneration) await fn(); }).catch(failSocket); };
    active.ev.on('creds.update', () => event(() => writeAuth('creds', creds)));
    active.ev.on('messages.upsert', update => {
      const messages = update.messages || [];
      inbound.upsertEvents++;
      inbound.messagesObserved += messages.length;
      inbound.lastUpsertAt = new Date().toISOString();
      inbound.lastUpsertType = update.type || 'unspecified';
      enqueueMessages(messages, update.type === 'append');
    });
    active.ev.on('messaging-history.set', update => enqueueMessages(update.messages, true, () => { rememberContacts(update.contacts); rememberGroups(update.chats); }));
    active.ev.on('groups.upsert', rows => rememberGroups(rows));
    active.ev.on('groups.update', rows => rememberGroups(rows));
    active.ev.on('chats.upsert', rows => rememberGroups(rows));
    active.ev.on('contacts.upsert', updates => event(() => rememberContacts(updates)));
    active.ev.on('contacts.update', updates => event(() => rememberContacts(updates)));
    active.ev.on('lid-mapping.update', ({ lid, pn }) => event(() => rememberContacts([{ id: pn, lid, phoneNumber: pn }])));
    let snapshotStarted = false;
    const restoreContactSnapshot = async () => {
      const snapshot = store.read('contact-snapshot') || {};
      if (!active.query || !b.extractSyncdPatches || (snapshot.completed && snapshot.addressBindingVersion === 1) || (snapshot.retryAt && Date.now() < snapshot.retryAt)) return;
      snapshotStarted = true;
      try {
        const restored = [], diagnostics = [];
        for (const collection of ['critical_unblock_low', 'critical_block', 'regular_low', 'regular', 'regular_high']) {
          const rows = await readContactSnapshot(b, active, readAuth, collection);
          restored.push(...rows); diagnostics.push(rows.diagnostics);
          if (rows.length) break;
        }
        if (generation === socketGeneration && readySocket === active) {
          rememberContacts(restored);
          store.write('contact-snapshot', { completed: restored.length > 0, addressBindingVersion: 1, count: restored.length, diagnostics, retryAt: Date.now() + 3600000 });
        }
      } catch {
        if (generation === socketGeneration) store.write('contact-snapshot', { retryAt: Date.now() + 3600000 });
      }
    };
    active.ev.on('connection.update', update => event(async () => {
      if (update.qr) await request('session', { state: 'qr', qr: update.qr });
      if (update.connection === 'open') {
        const connected = await request('session', { state: 'connected', number: active.user?.id || creds.me?.id || '' });
        if (connected?.ok === false && connected.error === 'number_mismatch') {
          try { await active.logout?.(); } catch {}
          clearAuth(); stopSocket(); retryAt = Date.now() + 10000;
          status({ state: 'number_mismatch', whatsapp: 'disconnected' });
          return;
        }
        if (connected?.ok === true) {
          readySocket = active;
          openInbound();
          if (!snapshotStarted) void restoreContactSnapshot();
        }
      }
      if (update.connection === 'close') {
        openInbound();
        socket = undefined; readySocket = undefined; retryAt = Date.now() + 10000;
        liveMessages.length = 0; historyMessages.length = 0; inbound.pendingBatches = 0;
        const code = update.lastDisconnect?.error?.output?.statusCode;
        if (code === 405) refreshWebVersionAt = Math.min(refreshWebVersionAt, Date.now() + 30_000);
        if (Number.isInteger(code)) console.error(`WhatsApp: conexión cerrada (${code})`);
        const logout = code === b.DisconnectReason.loggedOut;
        if (logout) clearAuth();
        await request('session', { state: logout ? 'logged_out' : 'reconnecting' });
      }
    }));
  };
  while (!stopped) {
    try {
      const state = await request('heartbeat', { queuedMessages: (store.read('outbox-index') || []).length });
      status({ state: state.configurationRequired ? 'configuration_required' : 'active', whatsapp: readySocket && readySocket === socket ? 'connected' : socket ? 'connecting' : state.desired === 'connected' ? 'reconnecting' : 'disconnected' });
      if (state.desired !== 'connected') {
        if (socket) { stopSocket(); await request('session', { state: 'disconnected' }); }
      } else if (!socket && Date.now() >= retryAt) await connect();
      const contactBatch = [];
      if (state.validated) {
        for (const jid of new Set([...priorityContacts, ...contactPending])) {
          const contact = contactRecord(jid);
          if (contact.name) contactBatch.push(contact);
          if (contactBatch.length === 50) break;
        }
      }
      if (contactBatch.length) {
        await request('contacts', { contacts: contactBatch });
        for (const contact of contactBatch) {
          if (JSON.stringify(contactRecord(contact.jid)) === JSON.stringify(contact)) {
            contactPending.delete(contact.jid);
            priorityContacts.delete(contact.jid);
          }
        }
        store.write('contacts-pending', [...contactPending]);
      }
      void options.transcription?.tick(b, socket);
      // Processing must progress even when a subsequent upload times out.
      await request('work');
      await request('heartbeat', { queuedMessages: (store.read('outbox-index') || []).length });
      // Bounded batches avoid one HTTP request and one full index rewrite per message.
      const messages = [], ids = [];
      for (const id of store.read('outbox-index') || []) {
        if (ids.length >= uploadLimit) break;
        const stored = store.read('outbox:' + id);
        const message = stored && fitOutboxMessage(stored);
        // Retain corrupt rows for recovery while allowing later valid rows
        // to upload. A valid row that only exceeds the combined cap goes next.
        if (stored && !message) continue;
        if (message && uploadBytes([...messages, message]) > MAX_UPLOAD_BYTES) break;
        ids.push(id); if (message) messages.push(message);
      }
      if (messages.length && state.validated) {
        try { await request('messages', { messages }); }
        catch (error) { uploadLimit = Math.max(1, Math.floor(uploadLimit / 2)); throw error; }
      }
      if (ids.length && state.validated) {
        const sent = new Set(ids);
        store.write('outbox-index', (store.read('outbox-index') || []).filter(value => !sent.has(value)));
        for (const id of ids) {
          store.write('outbox:' + id, null);
          seen.delete(id);
        }
      }
      await request('heartbeat', { queuedMessages: (store.read('outbox-index') || []).length });
    } catch (error) {
      if (error.status === 401 || error.status === 403) { stopSocket(); status({ state: 'access_revoked' }); process.exitCode = 2; return; }
      if (error.status === 409) stopSocket();
      // A slow Asisto request does not require reconnecting WhatsApp and importing history again.
      status({ state: 'retrying', error: error.status || error.name, uploadLimit });
    }
    await pause((store.read('outbox-index') || []).length ? 250 : 5000);
  }
  await tail;
  await (options.closeImageOcr || imageOcr.close)();
}
async function main() {
  const profile = process.argv[2], store = storage(profile);
  const transcription = require('./transcription.cjs').createLocalTranscriber(profile);
  const audioRecovery = { request: () => { throw new Error('whatsapp_not_connected'); } };
  const local = await startLocal({ readAccount: () => store.read('account'), transcription, recoverAudio: messages => audioRecovery.request(messages), getRuntimeInfo: () => ({ version: BUILD_VERSION }) });
  try { await run({ profile, store, transcription, audioRecovery }); }
  finally { local.closeAllConnections(); await new Promise(resolve => local.close(resolve)); }
}
if (require.main === module) main().catch(() => { console.error('Asisto: no se pudo iniciar el agente. Se reintentará automáticamente.'); process.exitCode = 1; });
module.exports = { run, readContactSnapshot };
