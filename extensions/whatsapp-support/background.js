// Asisto | Version: 5.00.384 | Fecha: 2026-12-18
const BASE = 'https://asistobot.com.ar/api/support/extension';
const LOCAL = 'http://127.0.0.1:17658/extension-session';
const selectedContexts = new Map();
const exactJid = /^(?:\d{1,20}@(s\.whatsapp\.net|lid)|\d{1,20}(?:-\d{1,20})?@g\.us)$/;
const exactOwnPhone = /^\d{7,15}@s\.whatsapp\.net$/;
const chatActions = new Set(['DRAFTS','MESSAGES','CAPTURE_VISIBLE','RECOVER_AUDIO','ASSIGN_MESSAGES','TASKS_UPDATED',
  'DETAIL','RESOLVE_FOLLOWUP','SAVE','RECONCILE','QUEUE','MANUAL_HUBSPOT','DISMISS','DISCARD_CHANGES','MAIL_HISTORY','MAIL_SEND','PUBLISH']);
const ownLineActions = new Set(['INDEX','MESSAGE_KEYS','CONTACT_CONTROL','SET_CONTACT_CONTROL','COMPANY_PROFILE',
  'COMPANY_CONTACTS','MAIL_CONTACTS','HUBSPOT_SEARCH']);
function confirmedOwnLine(response) {
  if (typeof response?.ownJid !== 'string' || !exactOwnPhone.test(response.ownJid)) throw Error('whatsapp_chat_line_unverified');
  return response.ownJid;
}
async function verifyOwnLine(tabId) {
  if (!Number.isInteger(tabId)) throw Error('whatsapp_chat_line_unverified');
  const response = await chrome.tabs.sendMessage(tabId, { action:'GET_WHATSAPP_SELF' }, { frameId:0 }).catch(() => null);
  return confirmedOwnLine(response);
}
async function verifyChatContext(tabId, message) {
  if (!Number.isInteger(tabId) || !exactJid.test(message.jid || '') || !message.owner || !Number.isSafeInteger(message.contextEpoch)) throw Error('chat_context_changed');
  const key = 'selection-' + tabId;
  const selected = (await chrome.storage.session.get(key))[key];
  if (selected?.jid !== message.jid || selected.owner !== message.owner || selected.contextEpoch !== message.contextEpoch) throw Error('chat_context_changed');
  const confirmation = await chrome.tabs.sendMessage(tabId, {
    action:'VERIFY_CHAT_CONTEXT', jid:message.jid, owner:message.owner, contextEpoch:message.contextEpoch,
  }, { frameId:0 }).catch(() => null);
  if (confirmation?.active !== true) throw Error('chat_context_changed');
  return confirmedOwnLine(confirmation);
}
function updateChatContext(tabId, message, open = false) {
  const key = 'selection-' + tabId;
  const previous = selectedContexts.get(tabId) || Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    const existing = (await chrome.storage.session.get(key))[key];
    const jid = String(message.jid || ''), owner = String(message.owner || ''), epoch = message.contextEpoch;
    if (!Number.isSafeInteger(epoch) || (jid && (!exactJid.test(jid) || !owner)) ||
        (existing?.contextEpoch || 0) > epoch) throw Error('chat_context_changed');
    if (open) await verifyChatContext(tabId, message);
    if (!open && existing?.contextEpoch === epoch && (existing?.jid !== jid || existing?.owner !== owner)) throw Error('chat_context_changed');
    const draftId = jid ? String(message.draftId || '') : '';
    if (!open && message.refresh !== true && existing?.contextEpoch === epoch && !draftId) return {unchanged:true};
    await chrome.storage.session.set({ [key]: { jid, owner, contextEpoch: epoch, name: String(message.name || ''), draftId, refreshAt: Date.now() } });
    return {unchanged:false};
  });
  selectedContexts.set(tabId, next);
  return next.finally(() => { if (selectedContexts.get(tabId) === next) selectedContexts.delete(tabId); });
}
async function request(path, token, body, grant, ownJid = '') {
  const response = await fetch(BASE + path, { credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(['/session', '/index'].includes(path) ? 10000 : 30000), headers: {
    'X-Asisto-Extension-Id': chrome.runtime.id, 'X-Asisto-Chat-Identity': '1', Authorization: 'Bearer ' + token,
    ...(ownJid ? { 'X-Asisto-WhatsApp-Line': ownJid } : {}),
    ...(body ? { 'Content-Type': 'application/json', 'X-Asisto-Extension': grant } : {}),
  }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('authentication_required');
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'request_failed');
  return result;
}
async function authenticatedSession() {
  // The local WhatsApp agent owns this workflow. A browser cookie may belong
  // to another tenant and must never select the extension's account.
  const local = await fetch(LOCAL, { cache: 'no-store', signal: AbortSignal.timeout(5000), headers: { 'X-Asisto-Local': '1', 'X-Asisto-Extension-Id': chrome.runtime.id } });
  if (local.status === 403) throw new Error('agent_access_denied');
  if (local.status === 401) throw new Error('pc_approval_required');
  if (local.status === 503) throw new Error('agent_profile_unavailable');
  if (!local.ok || !local.headers.get('content-type')?.includes('application/json')) throw new Error('agent_response_invalid');
  const result = await local.json();
  const token = result.token;
  if (!/^[A-Za-z0-9_-]{43}$/.test(token || '')) throw new Error('agent_not_authorized');
  return { session: await request('/session', token), token };
}
async function openTasks(tabId, contextReady) {
  // Invoke open immediately to preserve the browser's user gesture.
  await Promise.all([chrome.sidePanel.open({ tabId }), contextReady]);
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const fromWhatsApp = sender.tab && sender.url?.startsWith('https://web.whatsapp.com/');
  const panelUrl = chrome.runtime.getURL('panel.html');
  const panelQuery = sender.url?.startsWith(panelUrl) ? sender.url.slice(panelUrl.length) : null;
  const boundTab = /^\?waTab=([1-9]\d*)$/.exec(panelQuery || '')?.[1];
  const fromPanel = panelQuery === '' || (boundTab && Number(boundTab) === message.tabId);
  if (sender.id !== chrome.runtime.id || (!fromWhatsApp && !fromPanel)) return false;
  if (message.action === 'OPEN' && fromWhatsApp) {
    const tabId = sender.tab.id;
    openTasks(tabId, updateChatContext(tabId, message, true))
      .then(() => reply({ ok: true }), error => reply({ error: error.message || 'panel_open_failed' }));
    return true;
  }
  if (message.action === 'SET_CONTEXT' && fromWhatsApp) {
    updateChatContext(sender.tab.id, message).then(result => reply({ ok: true, ...result }), error => reply({ error: error.message || 'context_failed' }));
    return true;
  }
  if (message.action === 'TASKS_UPDATED' && fromWhatsApp) {
    const jid = String(message.jid || '');
    if (!jid) return false;
    // Keep task refreshes separate from selection so a delayed poll cannot
    // override the current chat or the task explicitly opened by the user.
    verifyChatContext(sender.tab.id, message).then(() => chrome.storage.session.set({ ['task-update-' + sender.tab.id]: { jid, owner: message.owner, contextEpoch: message.contextEpoch, at: Date.now() } }))
      .then(() => reply({ ok: true }), () => reply({ error: 'context_failed' }));
    return true;
  }
  if (message.action === 'RECOVER_AUDIO' && !fromWhatsApp) return false;
  if (fromWhatsApp && !['INDEX', 'MESSAGE_KEYS', 'MESSAGES', 'ASSIGN_MESSAGES', 'CAPTURE_VISIBLE', 'RECOVER_AUDIO', 'ACTIVE_CONTEXT'].includes(message.action)) return false;
  (async () => {
    const { session, token } = await authenticatedSession();
    const tabId = fromWhatsApp ? sender.tab.id : message.tabId;
    if (message.owner && message.owner !== session.tenantId + ':' + session.userId) throw new Error('account_changed');
    let ownJid = '';
    if (chatActions.has(message.action) || (message.action === 'COMPANY_PROFILE' && message.jid)) ownJid = await verifyChatContext(tabId, message);
    else if (ownLineActions.has(message.action)) ownJid = await verifyOwnLine(tabId);
    const api = (path, body, grant) => request(path, token, body, grant, ownJid);
    if (message.action === 'MESSAGE_KEYS' && fromWhatsApp) {
      if (!Array.isArray(message.ids) || !message.ids.length || message.ids.length > 120 ||
          message.ids.some(id => typeof id !== 'string' || !/^[A-Za-z0-9]{10,128}$/.test(id))) throw Error('invalid_message_ids');
      return api('/messages/keys', { ids: message.ids }, session.csrf);
    }
    if (message.action === 'PANEL_INDEX' && fromPanel) {
      try { ownJid = await verifyOwnLine(tabId); }
      catch (error) {
        if (error.message !== 'whatsapp_chat_line_unverified') throw error;
        return { session: { ...session, csrf: undefined }, index: null, ownLineVerified: false };
      }
      const index = await api('/index');
      return { session: { ...session, csrf: undefined }, index: { ...index, owner: session.tenantId + ':' + session.userId }, ownLineVerified: true };
    }
    if (message.action === 'SESSION') return { ...session, csrf: undefined };
    if (message.action === 'INDEX') {
      if (sender.tab?.id) chrome.sidePanel?.setOptions?.({ tabId: sender.tab.id, path: 'panel.html', enabled: true }).catch(() => {});
      return { ...await api('/index'), owner: session.tenantId + ':' + session.userId, ownJid };
    }
    if (message.action === 'ACTIVE_CONTEXT' && sender.tab?.id) {
      const key = 'selection-' + sender.tab.id, stored = await chrome.storage.session.get(key);
      const context = stored[key];
      if (!context?.jid || context.owner !== session.tenantId + ':' + session.userId) return null;
      await verifyChatContext(sender.tab.id, context);
      return context;
    }
    const id = encodeURIComponent(String(message.id || ''));
    const jid = String(message.jid || ''), jidQuery = '?jid=' + encodeURIComponent(jid);
    const draftPath = '/drafts/' + id;
    const writeDraft = (suffix, body = {}) => api(draftPath + suffix, { ...body, jid }, session.csrf);
    switch (message.action) {
      case 'LOCAL_TRANSCRIPTION': {
        const response = await fetch('http://127.0.0.1:17658/transcription', { method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(20000), headers: { 'Content-Type': 'application/json', 'X-Asisto-Local': '1', 'X-Asisto-Extension-Id': chrome.runtime.id }, body: JSON.stringify({ action: message.operation || 'status', mode: message.mode, owner: session.tenantId + ':' + session.userId }) });
        if (!response.headers.get('content-type')?.includes('application/json') || response.status === 404 || response.status === 403) throw Error('local_agent_update_required');
        const result = await response.json(); if (!response.ok) throw Error(result.error || 'local_agent_update_required'); return result;
      }
      case 'WHATSAPP_STATUS': return api('/whatsapp/session');
      case 'WHATSAPP_CONNECT': return api('/whatsapp/session', {}, session.csrf);
      case 'CONTACT_CONTROL': return api('/contact-control?q=' + encodeURIComponent(String(message.query || '')));
      case 'SET_CONTACT_CONTROL': return api('/contact-control', { jid: String(message.jid || ''), excluded: message.excluded === true }, session.csrf);
      case 'DRAFTS': return api('/drafts' + jidQuery);
      case 'MESSAGES': {
        const transcriptMessages = Array.isArray(message.transcriptMessages) ? message.transcriptMessages : [];
        const transcripts = [...new Set(transcriptMessages.filter(value => typeof value === 'string' && /^(?:true|false)_[A-Za-z0-9]{10,128}$/.test(value)))]
          .slice(0, 120).join(',');
        return api('/messages' + jidQuery + (transcripts ? '&transcripts=' + encodeURIComponent(transcripts) : ''));
      }
      case 'CAPTURE_VISIBLE': return api('/messages/visible', { jid, messages: Array.isArray(message.messages) ? message.messages : [] }, session.csrf);
      case 'RECOVER_AUDIO': {
        const messages = message.messages;
        const direct = /^\d{1,20}@(lid|s\.whatsapp\.net)$/;
        const group = /^\d{1,20}(?:-\d{1,20})?@g\.us$/;
        const now = Date.now();
        if (!Array.isArray(messages) || !messages.length || messages.length > 3 || !messages.every(row => {
          if (typeof row?.id !== 'string' || !/^[A-Za-z0-9]{10,128}$/.test(row.id) || row.jid !== jid || typeof row.fromMe !== 'boolean') return false;
          if (typeof row.at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(row.at)) return false;
          const at = Date.parse(row.at);
          if (!Number.isFinite(at) || at < now - 48 * 60 * 60 * 1000 || at > now + 5 * 60 * 1000) return false;
          if (direct.test(row.jid)) return row.participant === undefined;
          return group.test(row.jid) && (row.participant === undefined ? row.fromMe : typeof row.participant === 'string' && direct.test(row.participant));
        })) throw Error('invalid_audio_recovery');
        const response = await fetch('http://127.0.0.1:17658/recover-audio', {
          method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000),
          headers: { 'Content-Type': 'application/json', 'X-Asisto-Local': '1', 'X-Asisto-Extension-Id': chrome.runtime.id },
          body: JSON.stringify({ owner: session.tenantId + ':' + session.userId, messages: messages.map(({ id, jid, fromMe, participant, at }) => ({ id, jid, fromMe, participant, at })) })
        });
        if (response.status === 404 || !response.headers.get('content-type')?.includes('application/json')) throw Error('local_agent_update_required');
        const result = await response.json();
        if (!response.ok) throw Error(result.error || 'audio_recovery_failed');
        return result;
      }
      case 'ASSIGN_MESSAGES': return api('/messages/assign', { jid: String(message.jid || ''), messageIds: Array.isArray(message.messageIds) ? message.messageIds : [], selectedMessages: Array.isArray(message.selectedMessages) ? message.selectedMessages : [], destination: String(message.destination || ''), existingAction: String(message.existingAction || ''), reassign: message.reassign === true, duplicate: message.duplicate === true }, session.csrf);
      case 'DETAIL': return api(draftPath + jidQuery);
      case 'RESOLVE_FOLLOWUP': return writeDraft('/resolve-followup', { revision: message.revision, choice: message.choice, targetId: message.targetId });
      case 'SAVE': return writeDraft('/save', { revision: message.revision, fields: message.fields });
      case 'RECONCILE': return writeDraft('/reconcile', { revision: message.revision, fields: message.fields });
      case 'QUEUE': return writeDraft('/queue', { revision: message.revision });
      case 'MANUAL_HUBSPOT': {
        const verified = await writeDraft('/manual-authorize', { revision: message.revision });
        if (await verifyChatContext(tabId, message) !== ownJid) throw Error('whatsapp_chat_line_unverified');
        const job = { id: message.id, revision: verified.revision, fields: verified.fields, jid, ownJid, tabId, contextEpoch: message.contextEpoch, owner: message.owner, createdAt: Date.now() };
        await chrome.storage.session.set({ hubspotManualJob: job });
        const tabs = await chrome.tabs.query({ url: 'https://app.hubspot.com/*' });
        if (tabs[0]?.id) {
          await chrome.tabs.update(tabs[0].id, { active: true }); await chrome.windows.update(tabs[0].windowId, { focused: true });
          await chrome.scripting.executeScript({ target: { tabId: tabs[0].id }, files: ['hubspot-ui.js'] });
        }
        else await chrome.tabs.create({ url: 'https://app.hubspot.com/contacts/', active: true });
        return { started: true };
      }
      case 'DISMISS': return writeDraft('/dismiss', { revision: message.revision });
      case 'DISCARD_CHANGES': return writeDraft('/discard-changes', { revision: message.revision });
      case 'HUBSPOT': return api('/hubspot');
      case 'MAIL_SETTINGS': return api('/mail/settings');
      case 'MAIL_SAVE': return api('/mail/settings', message.config, session.csrf);
      case 'MAIL_VERIFY': return api('/mail/verify', {}, session.csrf);
      case 'MAIL_HISTORY': return api(draftPath + '/mail' + jidQuery);
      case 'MAIL_SEND': return writeDraft('/mail', message.mail);
      case 'COMPANY_PROFILE': return api('/hubspot/company?id=' + encodeURIComponent(String(message.companyId || '')) + '&jid=' + encodeURIComponent(String(message.jid || '')));
    case 'MAIL_CONTACTS': return api('/hubspot/mail-contacts');
    case 'COMPANY_CONTACTS': return api('/hubspot/company-contacts?id=' + encodeURIComponent(String(message.companyId || '')));
    case 'HUBSPOT_SEARCH': return api('/hubspot/search?type=' + encodeURIComponent(String(message.type || '')) + '&q=' + encodeURIComponent(String(message.query || '')));
      case 'CONNECT': return api('/hubspot/connect', { token: message.token }, session.csrf);
      case 'PUBLISH': return writeDraft('/publish', { revision: message.revision, mapping: message.mapping });
      default: throw new Error('invalid_action');
    }
  })().then(data => reply({ data }), error => reply({ error: error.name === 'TimeoutError' ? 'connection_timeout' : error.message === 'Failed to fetch' ? 'connection_failed' : error.message }));
  return true;
});
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith('https://app.hubspot.com/')) return false;
  (async () => {
    const stored = await chrome.storage.session.get('hubspotManualJob'), job = stored.hubspotManualJob;
    if (message.action === 'HUBSPOT_UI_READY') {
      if (!job || Date.now() - job.createdAt >= 15 * 60 * 1000) return null;
      if (await verifyChatContext(job.tabId, job) !== job.ownJid) throw Error('whatsapp_chat_line_unverified');
      return job;
    }
    if (message.action === 'HUBSPOT_UI_COMPLETE' && job && message.id === job.id) {
      const { session, token } = await authenticatedSession();
      if (job.owner !== session.tenantId + ':' + session.userId) throw Error('account_changed');
      const ownJid = await verifyOwnLine(job.tabId);
      if (ownJid !== job.ownJid) throw Error('whatsapp_chat_line_unverified');
      const result = await request('/drafts/' + encodeURIComponent(job.id) + '/manual-complete', token, { jid: job.jid, revision: job.revision, ticketId: String(message.ticketId || 'manual') }, session.csrf, ownJid);
      await chrome.storage.session.remove('hubspotManualJob');
      return result;
    }
    if (message.action === 'HUBSPOT_UI_FAILED' && job) { await chrome.storage.session.set({ hubspotManualResult: { error: String(message.error || 'No se pudo completar HubSpot'), at: Date.now() } }); await chrome.storage.session.remove('hubspotManualJob'); return { saved: false }; }
    return null;
  })().then(data => reply({ data }), error => reply({ error: error.message }));
  return true;
});
chrome.action.onClicked.addListener(tab => {
  if (tab.id && tab.url?.startsWith('https://web.whatsapp.com/'))
    openTasks(tab.id).catch(() => {});
});
chrome.runtime.onInstalled?.addListener(async () => {
  const pages = await chrome.tabs.query({url:'https://asistobot.com.ar/admin/support*'});
  await Promise.allSettled(pages.filter(tab => tab.id).map(async tab => {
    const target = {tabId:tab.id};
    await chrome.scripting.insertCSS({target, files:['pairing-domain.css']});
    await chrome.scripting.executeScript({target, files:['pairing-domain.js'], world:'MAIN'});
  }));
});
