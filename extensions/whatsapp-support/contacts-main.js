// Asisto | Version: 5.00.377 | Fecha: 2026-12-15
(() => {
  const SOURCE = 'asisto-whatsapp-contacts-v1';
  const SELF_SOURCE = 'asisto-whatsapp-self-v1';
  function ownPhone(value) {
    const wid = typeof value === 'string' ? value : value?._serialized || value?.$1 ||
      (value?.user && value?.server ? value.user + '@' + value.server : '');
    const phone = /^(\d{7,15})(?::\d+)?@(c\.us|s\.whatsapp\.net)$/.exec(wid || '');
    return phone ? phone[1] + '@s.whatsapp.net' : '';
  }
  function whatsappModule(name) {
    try { return typeof window.require === 'function' ? window.require(name) : null; }
    catch { return null; }
  }
  function modelValue(model, key) {
    for (const read of [
      () => model?.[key],
      () => model?.attributes?.[key],
      () => model?.[`__x_${key}`],
      () => model?.get?.(key),
    ]) {
      try { const value = read(); if (value !== undefined && value !== null) return value; }
      catch { /* WhatsApp model getters can throw while a chat is mounting. */ }
    }
    return undefined;
  }
  function collectionModels(collection) {
    if (!collection) return [];
    for (const read of [
      () => collection.getModelsArray?.(),
      () => collection.models,
      () => collection._models,
    ]) {
      try {
        const result = read();
        if (Array.isArray(result)) return result;
        if (result instanceof Map) return [...result.values()];
        if (result && typeof result === 'object') return Object.values(result);
      } catch { /* Try the next WhatsApp collection shape. */ }
    }
    return [];
  }
  function liveChatModels() {
    const candidates = [
      window.Store?.Chat,
    ];
    for (const collection of candidates) {
      const models = collectionModels(collection);
      if (models.length) return models;
    }
    return [];
  }
  const wid = value => typeof value === 'string' ? value : value?._serialized || value?.$1 ||
    (value?.user && value?.server ? value.user + '@' + value.server : '');
  const normalizedWid = value => wid(value).replace(/@c\.us$/, '@s.whatsapp.net');
  const liveChatContacts = () => {
    try {
      return liveChatModels().flatMap(chat => {
        const id = modelValue(chat, 'id');
        const contact = modelValue(chat, 'contact');
        const groupMetadata = modelValue(chat, 'groupMetadata');
        const jid = normalizedWid(id);
        const name = modelValue(chat, 'subject') || modelValue(groupMetadata, 'subject') ||
          modelValue(chat, 'formattedTitle') || modelValue(chat, 'name') ||
          modelValue(contact, 'name') || modelValue(contact, 'shortName') || modelValue(contact, 'pushname');
        if (!name || !/^\d+(?:-\d+)?@(g\.us|s\.whatsapp\.net|lid)$/.test(jid)) return [];
        const aliases = [...new Set([jid, normalizedWid(modelValue(contact, 'id')), normalizedWid(modelValue(contact, 'phoneNumber'))]
          .filter(value => /^\d{1,20}@(s\.whatsapp\.net|lid)$/.test(value)))];
        if (jid.endsWith('@g.us')) aliases.splice(0, aliases.length, jid);
        return [{ name: String(name).slice(0, 200), aliases }];
      });
    } catch { return []; }
  };
  function mergeContacts(...groups) {
    const merged = [], byAlias = new Map();
    for (const contact of groups.flat()) {
      if (!contact || typeof contact.name !== 'string' || !Array.isArray(contact.aliases)) continue;
      const aliases = [...new Set(contact.aliases.map(normalizedWid).filter(value => /^\d+(?:-\d+)?@(s\.whatsapp\.net|lid|g\.us)$/.test(value)))];
      if (!aliases.length) continue;
      const matches = [...new Set(aliases.map(alias => byAlias.get(alias)).filter(Boolean))];
      let target = matches.shift();
      if (!target) { target = { name: contact.name, aliases: [] }; merged.push(target); }
      else if (!target.name && contact.name) target.name = contact.name;
      for (const duplicate of matches) {
        if (!target.name && duplicate.name) target.name = duplicate.name;
        target.aliases.push(...duplicate.aliases);
        const index = merged.indexOf(duplicate);
        if (index >= 0) merged.splice(index, 1);
        for (const alias of duplicate.aliases) byAlias.set(alias, target);
      }
      target.aliases = [...new Set([...target.aliases, ...aliases])];
      for (const alias of target.aliases) byAlias.set(alias, target);
    }
    return merged;
  }
  function readOwnLine() {
    // These are current self models, never a contact, label or saved wid hint.
    const prefs = whatsappModule('WAWebUserPrefsMeUser');
    const conn = whatsappModule('WAWebConnModel')?.Conn;
    const socket = whatsappModule('WAWebSocketModel')?.Socket;
    const state = socket?.get?.('state') ?? socket?.state;
    if (typeof state === 'string' && /^(?:UNPAIRED(?:_IDLE)?|CONFLICT|DISCONNECTED|OFFLINE|OPENING|PAIRING|TIMEOUT)$/i.test(state)) return '';
    const connected = typeof state === 'string' && /^(?:CONNECTED|SYNCING)$/i.test(state);
    if (!connected && !document.querySelector('#pane-side [role="row"], #main header')) return '';
    const lines = new Set();
    for (const read of [
      () => prefs?.getMaybeMePnUser?.(),
      () => prefs?.getMePnUser?.(),
      () => prefs?.getMaybeMeDevicePn?.(),
      () => prefs?.getMaybeMeUser?.(),
      () => prefs?.getMeUser?.(),
      () => connected ? conn?.wid : null,
      () => connected ? conn?.get?.('wid') : null,
      () => connected ? window.Store?.Conn?.wid : null,
    ]) {
      try { const line = ownPhone(read()); if (line) lines.add(line); }
      catch { /* A self module can be unavailable while the web session is loading. */ }
    }
    return lines.size === 1 ? lines.values().next().value : '';
  }
  async function readStoredContacts() {
    const databases = await indexedDB.databases();
    if (!databases.some(database => database.name === 'model-storage')) return [];
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('model-storage');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const scan = (store, select) => {
        if (!db.objectStoreNames.contains(store)) return Promise.resolve([]);
        return new Promise((resolve, reject) => {
          const rows = [], request = db.transaction(store, 'readonly').objectStore(store).openCursor();
          request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) return resolve(rows);
            const selected = select(cursor.value || {}, cursor.primaryKey);
            if (selected) rows.push(selected);
            cursor.continue();
          };
          request.onerror = () => reject(request.error);
        });
      };
      const [people, groups] = await Promise.all([
        scan('contact', row => {
          const name = row.name || row.shortName || row.pushname || row.verifiedName;
          const aliases = [row.id, row.phoneNumber, row.phone, row.pn, row.jid].map(normalizedWid).filter(value => /^\d+@(s\.whatsapp\.net|lid)$/.test(value));
          return name && aliases.length ? { name: String(name).slice(0, 200), aliases: [...new Set(aliases)] } : null;
        }),
        scan('chat', (row, key) => {
          const jid = normalizedWid(row.id) || normalizedWid(row.jid) || normalizedWid(key);
          const name = row.subject || row.groupMetadata?.subject || row.formattedTitle || row.name || row.contact?.name || row.contact?.shortName;
          if (!name) return null;
          if (/^\d+(?:-\d+)?@g\.us$/.test(jid)) return { name: String(name).slice(0, 200), aliases: [jid] };
          const aliases = [...new Set([jid, normalizedWid(row.contact?.id), normalizedWid(row.contact?.phoneNumber), normalizedWid(row.phoneNumber)]
            .filter(value => /^\d+@(s\.whatsapp\.net|lid)$/.test(value)))];
          return aliases.length ? { name: String(name).slice(0, 200), aliases } : null;
        })
      ]);
      return mergeContacts(people, groups);
    } finally { db.close(); }
  }
  let contactsReady = false, cachedContacts = [];
  function publishContacts() {
    if (!contactsReady) return;
    for (let offset = 0; offset < cachedContacts.length; offset += 500) window.postMessage({ source: SOURCE, contacts: cachedContacts.slice(offset, offset + 500) }, location.origin);
    window.postMessage({ source: SOURCE, complete: true }, location.origin);
  }
  function refreshLiveChats() {
    const live = liveChatContacts();
    if (!live.length) return;
    const next = mergeContacts(cachedContacts, live);
    if (JSON.stringify(next) === JSON.stringify(cachedContacts)) return;
    cachedContacts = next;
    if (contactsReady) publishContacts();
  }
  let directoryRead = null, directoryTimer = null, directoryRetry = 0;
  function scheduleDirectoryRead() {
    if (typeof window.setTimeout !== 'function') return;
    if (typeof window.clearTimeout === 'function') window.clearTimeout(directoryTimer);
    directoryTimer = window.setTimeout(refreshDirectory, contactsReady ? 60000 : Math.min(15000, 1000 * (2 ** directoryRetry++)));
  }
  async function refreshDirectory() {
    if (directoryRead) return directoryRead;
    directoryRead = (async () => {
      try {
        const stored = await readStoredContacts();
        const live = liveChatContacts();
        const next = mergeContacts(cachedContacts, stored, live);
        const changed = JSON.stringify(next) !== JSON.stringify(cachedContacts);
        const newlyReady = !contactsReady && stored.length > 0;
        if (next.length) cachedContacts = next;
        if (newlyReady) contactsReady = true;
        if (contactsReady) {
          directoryRetry = 0;
          if (changed || newlyReady) publishContacts();
        }
      } catch { /* Retry while WhatsApp is still creating its local directory. */ }
      scheduleDirectoryRead();
    })().finally(() => { directoryRead = null; });
    return directoryRead;
  }
  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin || event.data?.request !== true) return;
    if (event.data.source === SOURCE) publishContacts();
    if (event.data.source === SELF_SOURCE && typeof event.data.nonce === 'string' && /^[a-f0-9-]{36}$/.test(event.data.nonce)) {
      window.postMessage({ source: SELF_SOURCE, nonce: event.data.nonce, ownJid: readOwnLine() }, location.origin);
    }
  });
  refreshDirectory();
  if (typeof window.setInterval === 'function') window.setInterval(refreshLiveChats, 15000);
})();
