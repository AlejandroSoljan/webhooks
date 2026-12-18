// Asisto | Version: 5.00.382 | Fecha: 2026-12-18
(() => {
  let owner = '', confirmedOwnJid = '', timer, stopped = false, currentJid = '', currentName = '', taskData = { tasks: [], messages: [] }, anchorId = '';
  const addressBook = new Map(), selected = new Map(), controls = new Map();
  let addressBookReady = false;
  let assignmentBusy = false, messageRequest = 0, tasksInFlight = null, indexInFlight = null, indexRetryTimer = null, indexRetryAttempt = 0, visibleCaptureTimer = null, visibleCaptureBusy = false, visibleCaptureRetryAt = 0;
  let pendingTaskFingerprint = null, lastConfirmed = null, contextEpoch = 0;
  const capturedVisibleMessages = new Set();
  const audioRecoveryAttempts = new Map();
  let audioRecoveryBusy = false, audioRecoveryRetryAt = 0;
  let chatIndex = AsistoMatch.indexContacts([]);
  let knownContacts = AsistoMatch.indexContacts([]);
  const selfSource = 'asisto-whatsapp-self-v1';
  const bareMessageId = /^[A-Za-z0-9]{10,128}$/;
  let keySnapshot, pendingKeys;
  const ownPhoneJid = /^\d{7,15}@s\.whatsapp\.net$/;
  function readOwnLine() {
    return new Promise(resolve => {
      const nonce = crypto.randomUUID();
      const finish = value => {
        window.removeEventListener('message', receive);
        clearTimeout(timeout);
        resolve(value);
      };
      const receive = event => {
        if (event.source !== window || event.origin !== location.origin || event.data?.source !== selfSource ||
            event.data.nonce !== nonce || !Object.hasOwn(event.data, 'ownJid')) return;
        finish(typeof event.data.ownJid === 'string' && ownPhoneJid.test(event.data.ownJid) ? event.data.ownJid : '');
      };
      const timeout = setTimeout(() => finish(''), 750);
      window.addEventListener('message', receive);
      window.postMessage({ source: selfSource, nonce, request: true }, location.origin);
    });
  }
  const normalizeJid = value => typeof value === 'string' && /^(?:\d{1,20}@(s\.whatsapp\.net|c\.us|lid)|\d{1,20}(?:-\d{1,20})?@g\.us)$/.test(value) ? value.replace('@c.us', '@s.whatsapp.net') : '';
  function parseMessageKey(sourceKey) {
    const parts = typeof sourceKey === 'string' ? sourceKey.split('_') : [];
    const [direction, rawJid, id, rawParticipant] = parts;
    if ((parts.length !== 3 && parts.length !== 4) || !['true', 'false'].includes(direction) ||
        !/^[A-Za-z0-9]{10,128}$/.test(id || '')) return null;
    const sourceJid = normalizeJid(rawJid), participant = normalizeJid(rawParticipant);
    if (!sourceJid || (rawParticipant && (!sourceJid.endsWith('@g.us') || !participant || participant.endsWith('@g.us')))) return null;
    return { id, sourceKey, sourceJid, fromMe: direction === 'true', participant };
  }
  function messageAt(value) {
    const match = String(value || '').match(/\[(\d{1,2}):(\d{2}),\s*(\d{1,2})\/(\d{1,2})\/(\d{2,4})\]/); if (!match) return NaN;
    const year = Number(match[5]) < 100 ? 2000 + Number(match[5]) : Number(match[5]);
    return +new Date(year, Number(match[4]) - 1, Number(match[3]), Number(match[1]), Number(match[2]));
  }
  const messageText = node => [...node.querySelectorAll('.selectable-text')].filter(element => !element.parentElement?.closest('.selectable-text')).map(element => element.innerText || element.textContent || '').join('\n').trim();
  const AUDIO_SELECTOR = 'audio, [data-icon*="audio" i], [data-icon^="ptt-" i], [data-testid*="audio" i], [data-testid^="ptt-" i], [data-testid*="voice-message" i], [data-testid*="voice-note" i], [aria-label*="mensaje de voz" i], [aria-label*="nota de voz" i], [aria-label*="voice message" i], [aria-label*="voice note" i]';
  const isAudio = node => node.matches(AUDIO_SELECTOR) || !!node.querySelector(AUDIO_SELECTOR);
  const snapshot = node => {
    const evidence = keyForNode(node);
    if (!evidence || evidence.sourceJid !== currentJid) return null;
    const pre = node.matches('[data-pre-plain-text]') ? node : node.querySelector('[data-pre-plain-text]');
    const at = visibleMessageAt(node, pre);
    const text = messageText(node);
    const media = isAudio(node) ? 'Audio' : node.querySelector('img, video, [data-icon="image"]') ? 'Imagen o video' : 'Mensaje';
    const capturedAt = new Date().toISOString();
    return { ...evidence, jid: evidence.sourceJid, at: Number.isFinite(at) ? new Date(at).toISOString() : capturedAt, observedAt: !Number.isFinite(at), text: (Number.isFinite(at) ? '' : '[Fecha original no visible en WhatsApp] ') + (text || `[${media} seleccionado sin texto visible]`) };
  };
  function improveSelection(node, id) {
    if (!selected.has(id)) return;
    const latest = snapshot(node), previous = selected.get(id);
    if (latest?.sourceKey === id && !latest.text.includes('seleccionado sin texto visible') && previous.text.includes('seleccionado sin texto visible')) selected.set(id, latest);
  }
  function visibleMessageAt(node, pre) {
    const exact = messageAt(pre?.getAttribute('data-pre-plain-text'));
    if (Number.isFinite(exact)) return exact;
    const clock = (node.querySelector('[data-testid="msg-meta"], .copyable-text [data-pre-plain-text]')?.textContent || node.textContent || '').match(/\b(\d{1,2}):(\d{2})\b(?![\s\S]*\b\d{1,2}:\d{2}\b)/);
    if (!clock) return NaN;
    const day = new Date(); day.setHours(Number(clock[1]), Number(clock[2]), 0, 0);
    // Date separators may be siblings of the row or its containing wrapper.
    let cursor = node;
    for (let depth = 0; depth < 4 && cursor?.id !== 'main'; depth++, cursor = cursor.parentElement) {
      let prior = cursor.previousElementSibling;
      while (prior) {
        const label = prior.textContent?.trim().toLocaleLowerCase('es') || '';
        const date = label.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
        if (date) { day.setFullYear(Number(date[3]) < 100 ? 2000 + Number(date[3]) : Number(date[3]), Number(date[2]) - 1, Number(date[1])); return +day; }
        if (label === 'hoy') return +day;
        if (label === 'ayer') { day.setDate(day.getDate() - 1); return +day; }
        const weekday = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'].indexOf(label);
        if (weekday >= 0) { day.setDate(day.getDate() - ((day.getDay() - weekday + 7) % 7 || 7)); return +day; }
        prior = prior.previousElementSibling;
      }
    }
    return NaN;
  }
  const statusLabel = status => ({ pending: 'Sin guardar en HubSpot', saved: 'HubSpot', discarded: 'Descartada' }[status] || 'Asignada');
  function bareRows() {
    return [...document.querySelectorAll('#main [data-id]')].filter(node =>
      bareMessageId.test(node.getAttribute('data-id') || '') && !node.closest('header, footer, [data-asisto-owned]')).slice(-120);
  }
  const mainTitle = () => labelText(contactLabel(document.querySelector('#main header')));
  function sameRows(snapshot, nodes) {
    return snapshot && snapshot.title === mainTitle() && snapshot.rows.length === nodes.length &&
      snapshot.rows.every(({ node, id }, index) => node === nodes[index] && id === node.getAttribute('data-id'));
  }
  function requestRowKeys() {
    const nodes = bareRows();
    if (!owner || !nodes.length || sameRows(pendingKeys, nodes) ||
        (sameRows(keySnapshot, nodes) && (keySnapshot.keys.size === nodes.length || Date.now() < keySnapshot.retryAt))) return;
    const snapshot = { owner, title: mainTitle(), rows: nodes.map(node => ({ node, id: node.getAttribute('data-id') })) };
    pendingKeys = snapshot;
    const ids = [...new Set(snapshot.rows.map(row => row.id))];
    chrome.runtime.sendMessage({ action: 'MESSAGE_KEYS', owner, ids }).catch(() => null).then(response => {
      if (pendingKeys !== snapshot) return;
      pendingKeys = null;
      if (snapshot.owner !== owner || !sameRows(snapshot, bareRows())) return;
      const byId = new Map();
      for (const entry of (Array.isArray(response?.data?.keys) ? response.data.keys : []).slice(0, 120)) {
        if (!Array.isArray(entry) || entry.length !== 2) continue;
        const [id, serialized] = entry, key = parseMessageKey(serialized);
        if (key?.id === id) byId.set(id, byId.has(id) ? null : key);
      }
      snapshot.keys = new Map(snapshot.rows.filter(row => byId.get(row.id)).map(row => [row.node, byId.get(row.id)]));
      snapshot.aliases = new Map();
      for (const { sourceJid } of snapshot.keys.values()) {
        const pair = response?.data?.aliases?.[sourceJid];
        if (!Array.isArray(pair) || pair.length !== 2 || !pair.includes(sourceJid)) continue;
        const other = pair.find(value => value !== sourceJid);
        if (!normalizeJid(other) || ![sourceJid, other].some(jid => jid.endsWith('@lid')) ||
            ![sourceJid, other].some(jid => jid.endsWith('@s.whatsapp.net'))) continue;
        snapshot.aliases.set(sourceJid, other);
        snapshot.aliases.set(other, sourceJid);
      }
      snapshot.retryAt = Date.now() + 30_000;
      keySnapshot = snapshot;
      scheduleUpdate();
    });
  }
  function keyForNode(node) {
    const id = node.getAttribute('data-id');
    return parseMessageKey(id) || (keySnapshot?.title === mainTitle() && keySnapshot.keys.get(node)?.id === id ? keySnapshot.keys.get(node) : null);
  }
  function keyedRows() {
    const nodes = [...document.querySelectorAll('#main [data-id]')];
    const bare = nodes.filter(node => bareMessageId.test(node.getAttribute('data-id') || '') &&
      !node.closest('header, footer, [data-asisto-owned]')).slice(-120);
    const cached = sameRows(keySnapshot, bare) ? keySnapshot.keys : null;
    return nodes.flatMap(node => {
      if (node.closest('header, footer, [data-asisto-owned]')) return [];
      const key = parseMessageKey(node.getAttribute('data-id')) || cached?.get(node);
      const parent = node.parentElement?.closest('[data-id]');
      return key && !(parent && (parseMessageKey(parent.getAttribute('data-id')) || cached?.has(parent))) ? [{ node, ...key }] : [];
    });
  }
  function messageNodes() {
    const seen = new Set(), result = [];
    for (const { node, sourceKey, sourceJid } of keyedRows()) {
      if (sourceJid !== currentJid || seen.has(sourceKey)) continue;
      seen.add(sourceKey);
      node.dataset.asistoMessageId = sourceKey;
      node.classList.add('asisto-message-anchor');
      result.push(node);
    }
    return result;
  }
  function renderMessageControls() {
    const assignments = new Map((taskData.messages || []).filter(row => row.jid === currentJid).map(row => [row.waId + ':' + row.fromMe, row])), nodes = contextMatches() ? messageNodes() : [], visible = new Set();
    const main = document.querySelector('#main');
    if (taskData.excluded) { selected.clear(); for (const control of controls.values()) control.holder.remove(); controls.clear(); document.querySelectorAll('.asisto-audio-transcript').forEach(node => node.remove()); document.querySelector('.asisto-message-toolbar')?.remove(); return; }
    for (const node of nodes) {
      const id = node.dataset.asistoMessageId, key = parseMessageKey(id), row = assignments.get(key.id + ':' + key.fromMe); visible.add(id);
      improveSelection(node, id);
      let control = controls.get(id);
      if (!control) {
        const holder = document.createElement('div'); holder.className = 'asisto-message-control'; holder.dataset.asistoOwned = '1'; holder.dataset.asistoMessageId = id;
        const check = document.createElement('input'); check.type = 'checkbox'; holder.append(check); main?.append(holder);
        control = { holder, check, badges: '' }; controls.set(id, control);
      }
      const { holder, check } = control; control.node = node;
      // WhatsApp replaces #main while retaining the same conversation IDs.
      // Reattach cached controls instead of keeping invisible detached inputs.
      if (main && holder.parentElement !== main) main.append(holder);
      const rowAssignments = row?.assignments || [];
      renderLocalTranscript(node, key, row);
      const analysis = row && Object.hasOwn(row, 'analysis') ? row.analysis : row?.queued === true ? 'pending' : null;
      const audio = row?.audioStatus;
      const needsAudio = !rowAssignments.length && (['pending', 'processing'].includes(audio) ||
        ((!row || audio === 'missing') && !!audioRecoveryMessage(node, currentJid, Date.now())));
      const analyzing = !rowAssignments.length && (needsAudio || ['pending', 'processing'].includes(analysis));
      // Checked means "selected for the next action". Existing assignments
      // use the indeterminate state so they never look selected forever.
      check.checked = selected.has(id);
      check.indeterminate = (rowAssignments.length > 0 && !check.checked) || (analyzing && !check.checked);
      check.classList.toggle('assigned', rowAssignments.length > 0);
      check.classList.toggle('analyzing', analyzing);
      check.title = rowAssignments.length ? rowAssignments.map(assignment => `${statusLabel(assignment.status)} · ${assignment.subject || assignment.shortId}`).join('\n') : needsAudio ? (audio === 'pending' || audio === 'processing' ? 'Audio recibido · pendiente de transcripción' : 'Nota de voz · pendiente de recuperar') : analyzing ? 'Asisto está analizando este mensaje' : analysis === 'failed' ? 'Asisto recibió el mensaje y el análisis quedó sin terminar' : 'Seleccionar este mensaje para una tarea';
      check.setAttribute('aria-label', check.title);
      check.onchange = event => { event.stopPropagation(); const evidence = contextMatches() && snapshot(node); if (!evidence || evidence.sourceKey !== id) { check.checked = false; return; } anchorId = id; if (check.checked) selected.set(id, evidence); else selected.delete(id); check.indeterminate = (rowAssignments.length > 0 && !check.checked) || (analyzing && !check.checked); renderToolbar(); };
      check.onclick = event => { event.stopPropagation(); };
      const badges = JSON.stringify(rowAssignments);
      if (control.badges !== badges) { holder.querySelectorAll('.asisto-message-assignment').forEach(badge => badge.remove());
      for (const assignment of rowAssignments) {
        const badge = document.createElement('button'); badge.type = 'button'; badge.className = `asisto-message-assignment ${assignment.status}`;
        badge.textContent = `${statusLabel(assignment.status)} · ${assignment.subject || assignment.shortId}`; badge.title = `Tarea ${assignment.shortId}${assignment.ticketId ? ' · Ticket ' + assignment.ticketId : ''}`;
        badge.onclick = event => { event.preventDefault(); event.stopPropagation(); if (contextMatches()) chrome.runtime.sendMessage({ action: 'OPEN', jid: currentJid, name: currentName, draftId: assignment.draftId, owner, contextEpoch }).catch(() => {}); }; holder.append(badge);
      }
      control.badges = badges; }
    }
    for (const [id, control] of controls) if (!visible.has(id)) { control.holder.remove(); controls.delete(id); }
    for (const transcript of document.querySelectorAll('#main .asisto-audio-transcript')) {
      if (!visible.has(transcript.dataset.asistoMessageId || '')) transcript.remove();
    }
    positionControls();
    if (selected.size && !document.querySelector('.asisto-message-toolbar')) renderToolbar(nodes);
    if (!selected.size) document.querySelector('.asisto-message-toolbar')?.remove();
    return nodes;
  }
  function renderLocalTranscript(node, key, row) {
    const existing = node.querySelector('.asisto-audio-transcript');
    const transcript = row?.jid === currentJid && row.audio === true && row.audioStatus === 'transcribed' &&
      typeof row.localTranscript === 'string' ? row.localTranscript.trim() : '';
    if (!transcript) { existing?.remove(); return; }
    const bubble = node.querySelector('[data-testid="msg-container"]') ||
      node.querySelector('.message-in > div, .message-out > div') ||
      node.querySelector('.message-in, .message-out') || node;
    const label = existing || document.createElement('div');
    label.className = 'asisto-audio-transcript';
    label.dataset.asistoOwned = '1';
    label.dataset.asistoMessageId = key.sourceKey;
    label.setAttribute('aria-label', 'Transcripción del audio');
    label.textContent = transcript;
    if (!existing) bubble.append(label);
  }
  function positionControls() {
    const top = document.querySelector('#main')?.getBoundingClientRect().top || 0;
    const positions = [...controls.values()].filter(control => control.node?.isConnected).map(control => ({ control, rect: control.node.getBoundingClientRect() }));
    for (const { control, rect } of positions) {
      control.holder.style.top = Math.max(4, rect.top - top + rect.height / 2 - 11) + 'px';
    }
  }
  function destinationOptions(select) {
    const tasks = taskData.tasks || [], pending = tasks.filter(task => task.status === 'pending');
    const add = (value, label) => { const item = document.createElement('option'); item.value = value; item.textContent = label; select.append(item); };
    if (pending.length > 1) add('', 'Elegí una tarea'); add('new', 'Nueva tarea');
    for (const task of tasks) add(task.id, `${task.subject}${task.taskStatus ? ' · ' + task.taskStatus : ''} · ${statusLabel(task.status)}${task.ticketId ? ' #' + task.ticketId : ''}`);
    select.value = pending.length === 1 ? pending[0].id : pending.length === 0 ? 'new' : '';
  }
  function renderToolbar(nodes = [...controls.values()].map(control => control.node).filter(node => node?.isConnected)) {
    let bar = document.querySelector('.asisto-message-toolbar'); if (!selected.size) { bar?.remove(); return; }
    if (!bar) { bar = document.createElement('div'); bar.className = 'asisto-message-toolbar'; bar.dataset.asistoOwned = '1'; const main = document.querySelector('#main'), footer = main?.querySelector('footer'); if (footer) footer.parentElement.insertBefore(bar, footer); else main?.append(bar); }
    const previousDestination = bar.querySelector('select')?.value, previousAction = bar.querySelectorAll('select')[1]?.value;
    bar.replaceChildren(); const title = document.createElement('strong'); title.textContent = `Asisto · ${selected.size} seleccionados`;
    const includeNodes = items => {
      if (!contextMatches()) return;
      for (const node of items) {
        const evidence = node.isConnected && snapshot(node);
        if (evidence) selected.set(evidence.sourceKey, evidence);
      }
      renderMessageControls(); renderToolbar();
    };
    const all = document.createElement('button'); all.textContent = 'Todos'; all.onclick = () => includeNodes(nodes);
    const none = document.createElement('button'); none.textContent = 'Ninguno'; none.onclick = () => { selected.clear(); renderMessageControls(); };
    const from = document.createElement('button'); from.textContent = 'Desde aquí'; from.disabled = !anchorId; from.onclick = () => { const index = nodes.findIndex(node => node.dataset.asistoMessageId === anchorId); if (index >= 0) includeNodes(nodes.slice(index)); };
    const destination = document.createElement('select'); destinationOptions(destination); if (previousDestination !== undefined && [...destination.options].some(option => option.value === previousDestination)) destination.value = previousDestination;
    const action = document.createElement('select'); [['','Acción sobre ticket'],['followup','Agregar seguimiento'],['update','Actualizar ticket existente']].forEach(([value,label]) => { const item=document.createElement('option'); item.value=value; item.textContent=label; action.append(item); });
    if (previousAction) action.value = previousAction;
    destination.onchange = () => { action.hidden = !(taskData.tasks || []).find(task => task.id === destination.value)?.ticketId; }; destination.onchange();
    const assign = document.createElement('button'); assign.className = 'primary'; assign.disabled = assignmentBusy; destination.onchange = () => { action.hidden = !(taskData.tasks || []).find(task => task.id === destination.value)?.ticketId; assign.textContent = assignmentBusy ? 'Preparando tarea…' : destination.value === 'new' ? 'Crear tarea con seleccionados' : 'Actualizar tarea con seleccionados'; }; destination.onchange(); assign.onclick = async () => {
      if (assignmentBusy) return;
      if (!contextMatches()) return alert('Esperá a que WhatsApp termine de cargar la conversación.');
      if (!selected.size) return alert('Seleccioná al menos un mensaje.'); if (!destination.value) return alert('Elegí la tarea de destino.');
      const saved = (taskData.tasks || []).find(task => task.id === destination.value)?.ticketId; if (saved && !action.value) return alert('Elegí si querés agregar un seguimiento o actualizar el ticket existente.');
      for (const node of messageNodes()) improveSelection(node, node.dataset.asistoMessageId);
      const selectedMessages = [...selected.values()];
      const request = { action: 'ASSIGN_MESSAGES', jid: currentJid, owner, contextEpoch, messageIds: selectedMessages.map(message => message.id), selectedMessages, destination: destination.value, existingAction: action.value };
      chrome.runtime.sendMessage({ action: 'OPEN', jid: currentJid, name: currentName, draftId: destination.value === 'new' ? '' : destination.value, owner, contextEpoch }).catch(() => {});
      assignmentBusy = true; assign.disabled = true; assign.textContent = 'Preparando tarea…';
      let response;
      try {
        response = await chrome.runtime.sendMessage(request);
        if (response?.error === 'message_already_assigned' && contextMatches(request) && confirm('Uno o más mensajes ya pertenecen a otra tarea. ¿Querés reasignarlos?') && contextMatches(request)) response = await chrome.runtime.sendMessage({ ...request, reassign: true });
      } catch { response = { error: 'No se pudo comunicar con Asisto. Volvé a intentar.' }; }
      finally { assignmentBusy = false; }
      if (!contextMatches(request)) { renderToolbar(); return; }
      if (response?.error) {
        renderToolbar();
        const liveFeedback = document.querySelector('.asisto-message-feedback');
        if (liveFeedback) liveFeedback.textContent = response.error === 'message_selection_not_found' ? 'No se pudo guardar esta selección. Los tildes siguen marcados para que puedas reintentar.' : 'Asisto: ' + response.error;
        return;
      }
      for (const message of selectedMessages) if (selected.get(message.sourceKey) === message) selected.delete(message.sourceKey);
      renderMessageControls(); renderToolbar();
      chrome.runtime.sendMessage({ action: 'SET_CONTEXT', jid: currentJid, name: currentName, draftId: response.data?.draftId || '', refresh: true, owner, contextEpoch }).catch(() => {});
      refreshTasks(true, false).catch(() => {});
    };
    const feedback = document.createElement('span'); feedback.className = 'asisto-message-feedback'; feedback.setAttribute('role', 'alert');
    bar.append(title, all, none, from, destination, action, assign, feedback);
  }
  async function refreshTasks(force = false, notifyPanel = true) {
    if (!contextMatches()) return;
    if (!force && tasksInFlight?.jid === currentJid) return tasksInFlight.promise;
    const requestedJid = currentJid, generation = ++messageRequest;
    const transcriptMessages = messageNodes().map(node => parseMessageKey(node.dataset.asistoMessageId))
      .filter(key => key?.sourceJid === requestedJid).map(key => `${key.fromMe}_${key.id}`);
    const request = { jid: requestedJid, owner, contextEpoch, transcriptMessages };
    request.promise = (async () => {
      const response = await chrome.runtime.sendMessage({ action: 'MESSAGES', ...request });
      if (response?.data?.jid !== requestedJid || !Array.isArray(response.data.tasks) || generation !== messageRequest || !contextMatches(request)) return;
      taskData = response.data;
      if (taskData.excluded) showCaptureNotice('Este chat está excluido del análisis de tareas en Asisto.');
      const nodes = renderMessageControls();
      void recoverVisibleAudio(requestedJid, nodes, taskData);
      const previous = pendingTaskFingerprint;
      pendingTaskFingerprint = JSON.stringify(taskData.tasks.filter(task => task.status === 'pending')
        .map(task => JSON.stringify([task.id, task.subject, task.taskStatus, task.updatedAt])).sort());
      if (notifyPanel && previous !== null && previous !== pendingTaskFingerprint) {
        const result = await chrome.runtime.sendMessage({ action: 'TASKS_UPDATED', jid: requestedJid, owner: request.owner, contextEpoch: request.contextEpoch }).catch(() => null);
        if (!result?.ok && generation === messageRequest) pendingTaskFingerprint = previous;
      }
    })().finally(() => { if (tasksInFlight === request) tasksInFlight = null; });
    tasksInFlight = request; return request.promise;
  }
  function audioRecoveryMessage(node, jid, now) {
    if (!node.isConnected || !isAudio(node)) return null;
    const key = keyForNode(node);
    if (!key || key.sourceJid !== jid || (jid.endsWith('@g.us') && !key.fromMe && !key.participant)) return null;
    const pre = node.matches('[data-pre-plain-text]') ? node : node.querySelector('[data-pre-plain-text]');
    // A duration rendered on its own is not a reliable message clock.
    if (!Number.isFinite(messageAt(pre?.getAttribute('data-pre-plain-text'))) &&
        !node.querySelector('[data-testid="msg-meta"]') &&
        (node.textContent?.match(/\b\d{1,2}:\d{2}\b/g) || []).length < 2) return null;
    const at = visibleMessageAt(node, pre);
    if (!Number.isFinite(at) || at < now - 48 * 60 * 60 * 1000 || at > now + 5 * 60 * 1000) return null;
    return { id: key.id, jid, fromMe: key.fromMe, at: new Date(at).toISOString(), ...(key.participant ? { participant: key.participant } : {}) };
  }
  async function recoverVisibleAudio(jid, nodes, snapshot) {
    const now = Date.now();
    if (audioRecoveryBusy || now < audioRecoveryRetryAt || !nodes || snapshot.excluded ||
        !Array.isArray(snapshot.messages) || document.visibilityState === 'hidden') return;
    const present = new Set(snapshot.messages.filter(row => row.jid === jid && row.audioStatus !== 'missing').map(row => row.fromMe + ':' + row.waId));
    const candidates = [];
    for (const [key, retryAt] of audioRecoveryAttempts) if (retryAt <= now) audioRecoveryAttempts.delete(key);
    for (const node of nodes) {
      const message = audioRecoveryMessage(node, jid, now);
      if (!message || present.has(message.fromMe + ':' + message.id)) continue;
      const attemptKey = message.jid + ':' + message.fromMe + ':' + message.id;
      if (!audioRecoveryAttempts.has(attemptKey)) candidates.push({ at: Date.parse(message.at), attemptKey, message });
    }
    if (!candidates.length || jid !== currentJid || !contextMatches()) return;
    const batch = candidates.sort((left, right) => right.at - left.at).slice(0, 3);
    audioRecoveryBusy = true; audioRecoveryRetryAt = now + 30000;
    for (const row of batch) audioRecoveryAttempts.set(row.attemptKey, now + 5 * 60000);
    try {
      const result = await chrome.runtime.sendMessage({ action: 'RECOVER_AUDIO', jid, owner, contextEpoch, messages: batch.map(row => row.message) });
      if (result?.error === 'local_agent_update_required') audioRecoveryRetryAt = Date.now() + 10 * 60000;
    } catch { /* The regular poll retries when the local agent is available. */ }
    finally { audioRecoveryBusy = false; }
  }
  function scheduleVisibleCapture() {
    if (!currentJid || taskData.excluded || visibleCaptureTimer || visibleCaptureBusy || Date.now() < visibleCaptureRetryAt) return;
    const context = { jid: currentJid, owner, contextEpoch };
    visibleCaptureTimer = setTimeout(() => { visibleCaptureTimer = null; captureVisibleMessages(context).catch(() => {}); }, 1400);
  }
  async function captureVisibleMessages(context) {
    if (!contextMatches(context) || taskData.excluded || visibleCaptureBusy || document.visibilityState === 'hidden') return;
    const now = Date.now(), cutoff = now - 48 * 60 * 60 * 1000, candidates = [];
    for (const node of messageNodes()) {
      if (!parseMessageKey(node.getAttribute('data-id'))) continue;
      const row = node.isConnected && snapshot(node);
      if (!row || row.sourceJid !== context.jid) continue;
      const at = +new Date(row.at), content = row.text.trim();
      // Only ingest recent messages with a date actually visible in WhatsApp.
      // This avoids reclassifying old, lazily loaded chat history as new work.
      if (row.observedAt || !Number.isFinite(at) || at < cutoff || at > now + 5 * 60 * 1000 || !content || content.includes('seleccionado sin texto visible')) continue;
      const key = context.owner + '\n' + row.sourceKey;
      if (capturedVisibleMessages.has(key)) continue;
      candidates.push({ ...row, text: content.slice(0, 3000) });
    }
    if (!candidates.length) return;
    visibleCaptureBusy = true;
    try {
      const batch = candidates.slice(-8), response = await chrome.runtime.sendMessage({ action: 'CAPTURE_VISIBLE', ...context, messages: batch });
      if (!contextMatches(context)) return;
      if (response?.data && !response.error) {
        visibleCaptureRetryAt = 0; showCaptureNotice('');
        batch.forEach(message => capturedVisibleMessages.add(context.owner + '\n' + message.sourceKey));
        if (capturedVisibleMessages.size > 3000) capturedVisibleMessages.clear();
        await refreshTasks(true).catch(() => {});
      } else {
        visibleCaptureRetryAt = Date.now() + 30000;
        showCaptureNotice(captureErrorText(response?.error || 'respuesta_inválida'));
      }
    } catch (error) {
      if (!contextMatches(context)) return;
      visibleCaptureRetryAt = Date.now() + 30000;
      showCaptureNotice(captureErrorText(error?.message || 'error_de_conexión'));
    } finally { visibleCaptureBusy = false; }
  }
  function captureErrorText(code) {
    if (['authentication_required', 'invalid_action', 'not_found', 'support_setup_required'].includes(code)) return 'Asisto no está recibiendo mensajes todavía: el servidor necesita actualizarse. La extensión reintentará automáticamente.';
    return 'No se pudieron sincronizar los mensajes con Asisto. Se reintentará automáticamente.';
  }
  function showCaptureNotice(message) {
    const main = document.querySelector('#main'); if (!main) return;
    let notice = main.querySelector('.asisto-capture-notice');
    if (!message) { notice?.remove(); return; }
    if (!notice) { notice = document.createElement('div'); notice.className = 'asisto-capture-notice'; notice.dataset.asistoOwned = '1'; notice.setAttribute('role', 'status'); notice.setAttribute('aria-live', 'polite'); main.prepend(notice); }
    notice.textContent = message;
  }
  function contactLabel(target) {
    if (!target) return null;
    const placeholder = value => /(?:haz|hac[eé]) clic aqu[ií]|click here|informaci[oó]n (?:del|de) contacto|contact info/i.test(value || '');
    const labels = [...target.querySelectorAll('span[dir="auto"], span[title]')].filter(node => !node.closest('[data-asisto-owned]'));
    return labels.find(node => node.matches('[dir="auto"]') && node.textContent.trim() && !placeholder(node.textContent)) ||
      labels.find(node => !placeholder(node.textContent) && !placeholder(node.getAttribute('title'))) || null;
  }
  const labelText = label => label?.textContent.trim() || label?.getAttribute('title') || '';
  const normalizeName = name => name.normalize('NFKC').normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase().replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D]/gu, '').replace(/\s+/g, ' ').trim();
  function directIdentity(target) {
    if (!target) return '';
    const explicit = normalizeJid(target.getAttribute('data-id')) || normalizeJid(target.getAttribute('data-jid'));
    if (explicit) return explicit;
    const exposed = [...target.querySelectorAll('[data-id], [data-jid]')].filter(node => !node.closest('[data-asisto-owned]')).map(node =>
      normalizeJid(node.getAttribute('data-id')) || normalizeJid(node.getAttribute('data-jid'))).filter(Boolean);
    const ids = [...new Set(exposed)];
    return ids.length === 1 ? ids[0] : '';
  }
  function identifyConversation() {
    const header = document.querySelector('#main header'), name = labelText(contactLabel(header));
    if (!header || !name) return { jid: '', name };
    const bare = bareRows();
    const keySnapshotMatches = bare.length > 0 && sameRows(keySnapshot, bare);
    const aliases = keySnapshotMatches ? keySnapshot.aliases : null;
    const sameAddress = (a, b) => !!b && (a === b || aliases?.get(a) === b);
    const rows = keyedRows();
    const actualIds = [...new Set(rows.map(row => row.sourceJid))];
    const selectedRows = [...document.querySelectorAll('#pane-side [aria-selected="true"], #pane-side [aria-current="true"], #pane-side [aria-current="page"]')];
    const selected = selectedRows.map(target => ({ name: labelText(contactLabel(target)), jid: directIdentity(target) }));
    if (selected.some(row => row.name && normalizeName(row.name) !== normalizeName(name))) return { jid: '', name };
    const evidence = [directIdentity(header), ...selected.filter(row => row.name).map(row => row.jid)].filter(Boolean);
    // An unopened/just-opened WhatsApp chat can have no keyed messages or
    // exposed JID yet. Reuse the same unique directory-to-task match as the
    // sidebar badge only when the selected row and header agree by name.
    const selectedNameMatchesHeader = selected.some(row => row.name && normalizeName(row.name) === normalizeName(name));
    const directoryMatch = !actualIds.length && !evidence.length && selectedNameMatchesHeader && addressBookReady
      ? AsistoMatch.matchNamedContact(chatIndex, [...addressBook.values()], { name }) : null;
    const jid = actualIds[0] || evidence[0] || directoryMatch?.jid || '';
    if (!jid || evidence.some(id => !sameAddress(jid, id)) || actualIds.some(id => !sameAddress(jid, id))) return { jid: '', name };
    const named = addressBookReady ? [...addressBook.values()].filter(contact => normalizeName(contact.name) === normalizeName(name)) : [];
    const known = AsistoMatch.matchContact(knownContacts, { name });
    const verifiedSelection = rows.length > 0 && selected.some(row => normalizeName(row.name) === normalizeName(name)) &&
      !!known && sameAddress(jid, known.jid);
    if (named.length && !named.some(contact => contact.aliases.some(id => sameAddress(jid, id))) && !verifiedSelection) return { jid: '', name };
    // WhatsApp can mount the new title and the former keyed messages in
    // separate renders. A matching old JID is not evidence for a new header.
    const sameName = lastConfirmed && normalizeName(lastConfirmed.name) === normalizeName(name);
    if (!evidence.length && lastConfirmed && (!!sameAddress(jid, lastConfirmed.jid) !== !!sameName)) return { jid: '', name };
    const repeat = lastConfirmed && sameAddress(jid, lastConfirmed.jid) && sameName;
    const matchingSender = rows.some(({ node, fromMe }) => {
      if (fromMe || jid.endsWith('@g.us')) return false;
      const pre = node.matches('[data-pre-plain-text]') ? node : node.querySelector('[data-pre-plain-text]');
      const sender = /^\[[^\]]+\]\s*(.+?):\s*$/.exec(pre?.getAttribute('data-pre-plain-text') || '')?.[1];
      return sender && normalizeName(sender) === normalizeName(name);
    });
    const matchingPhone = sameAddress(jid, normalizeJid(/^[+\d\s().-]{7,}$/.test(name) ? name.replace(/\D/g, '') + '@s.whatsapp.net' : ''));
    const namedMatch = addressBookReady && named.length === 1 && named[0].aliases.some(id => sameAddress(jid, id));
    if (!evidence.length && !repeat && !matchingSender && !matchingPhone && !namedMatch && !verifiedSelection) return { jid: '', name };
    return { jid, name };
  }
  function contextMatches(expected = { jid: currentJid, owner, contextEpoch }) {
    if (!owner || !currentJid || expected.owner !== owner || expected.jid !== currentJid || expected.contextEpoch !== contextEpoch) return false;
    const live = identifyConversation();
    return live.jid === currentJid && live.name === currentName;
  }
  function update() {
    if (stopped || document.visibilityState === 'hidden') return;
    observer.disconnect();
    requestRowKeys();
    const active = identifyConversation(), jid = owner ? active.jid : '';
    if (currentJid !== jid || currentName !== active.name) {
      currentJid = jid; currentName = active.name;
      if (jid) lastConfirmed = active;
      contextEpoch = Math.max(contextEpoch + 1, Date.now());
      taskData = { tasks: [], messages: [] }; pendingTaskFingerprint = null;
      showCaptureNotice('');
      clearTimeout(visibleCaptureTimer); visibleCaptureTimer = null;
      ++messageRequest; tasksInFlight = null; selected.clear(); anchorId = '';
      const context = { jid, owner, contextEpoch };
      chrome.runtime.sendMessage({ action: 'SET_CONTEXT', name: active.name, ...context }).then(() => {
        if (contextMatches(context)) refreshTasks().catch(() => {});
      }).catch(() => {});
    }
    const targets = [...document.querySelectorAll('#pane-side [role="row"], #pane-side [role="listitem"], #main header')];
    const selectedElements = [...document.querySelectorAll('#pane-side [aria-selected="true"], #pane-side [aria-current="true"], #pane-side [aria-current="page"]')];
    const selectedRow = selectedElements.length === 1 ? selectedElements[0].closest('[role="row"], [role="listitem"]') : null;
    const retained = new Set();
    for (const target of targets) {
      const label = contactLabel(target);
      if (!label) continue;
      const isHeader = target.matches('#main header');
      const labelName = labelText(label);
      const phoneJid = /^[+\d\s().-]{7,}$/.test(labelName)
        ? normalizeJid(labelName.replace(/\D/g, '') + '@s.whatsapp.net') : '';
      const targetJid = isHeader || (jid && target === selectedRow && normalizeName(labelName) === normalizeName(active.name))
        ? jid : directIdentity(target) || phoneJid;
      const match = targetJid ? AsistoMatch.matchContact(chatIndex, { jid: targetJid })
        : addressBookReady ? AsistoMatch.matchNamedContact(chatIndex, [...addressBook.values()], { name: labelName }) : null;
      if (!match) continue;
      const badgeJid = targetJid || match.jid;
      const count = targetJid === currentJid && pendingTaskFingerprint !== null
        ? taskData.tasks.filter(task => task.status === 'pending').length : match.count;
      if (!count) continue;
      let button = target.querySelector('.asisto-task-badge');
      if (!button) {
        button = document.createElement('button'); button.type = 'button'; button.className = 'asisto-task-badge';
        button.dataset.asistoOwned = '1';
        button.addEventListener('click', event => {
          if (!event.isTrusted || currentJid !== button.dataset.jid || !contextMatches()) return;
          event.preventDefault(); event.stopPropagation();
          chrome.runtime.sendMessage({ action: 'OPEN', jid: currentJid, name: currentName, owner, contextEpoch }).catch(() => {});
        });
        label.insertAdjacentElement('afterend', button);
      }
      button.dataset.jid = badgeJid; button.textContent = '✓ ' + count;
      button.title = 'Asisto · ' + count + (count === 1 ? ' tarea' : ' tareas');
      button.setAttribute('aria-label', button.title); retained.add(button);
    }
    document.querySelectorAll('.asisto-task-badge').forEach(button => { if (!retained.has(button)) button.remove(); });
    renderMessageControls(); scheduleVisibleCapture();
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['title', 'data-id', 'data-jid', 'aria-selected', 'aria-current'], characterData: true });
  }
  function scheduleUpdate() { clearTimeout(timer); timer = setTimeout(update, 180); }
  const observer = new MutationObserver(records => {
    const relevant = records.some(record => {
      const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
      if (target?.closest('[data-asisto-owned], #main footer, #main [contenteditable="true"]')) return false;
      const changed = [...record.addedNodes || [], ...record.removedNodes || []];
      if (record.type === 'childList' && changed.length && changed.every(node => node.nodeType === 1 && node.matches?.('[data-asisto-owned]'))) return false;
      if (target?.closest('#main, #pane-side')) return true;
      return changed.some(node => node.nodeType === 1 && (node.matches('#main, #pane-side') || node.querySelector('#main, #pane-side')));
    });
    if (relevant) scheduleUpdate();
  });
  function retryIndexSoon() {
    if (indexRetryTimer || stopped || document.visibilityState === 'hidden') return;
    const delays = [1000, 2000, 4000, 8000, 15000];
    if (indexRetryAttempt >= delays.length) return;
    const delay = delays[indexRetryAttempt];
    indexRetryAttempt++;
    indexRetryTimer = setTimeout(() => {
      indexRetryTimer = null;
      if (!stopped && document.visibilityState !== 'hidden') refresh();
    }, delay);
  }
  function refresh() {
    if (indexInFlight) return indexInFlight;
    indexInFlight = (async () => {
      try {
        const result = await chrome.runtime.sendMessage({ action: 'INDEX' });
        const nextOwnJid = ownPhoneJid.test(result?.data?.ownJid || '') ? result.data.ownJid : '';
        const nextOwner = nextOwnJid ? result?.data?.owner || '' : '';
        if (owner !== nextOwner || confirmedOwnJid !== nextOwnJid) {
          lastConfirmed = null;
          keySnapshot = null; pendingKeys = null;
          capturedVisibleMessages.clear(); audioRecoveryAttempts.clear();
          currentJid = ''; currentName = '';
        }
        owner = nextOwner;
        confirmedOwnJid = nextOwnJid;
        chatIndex = AsistoMatch.indexContacts(owner ? result?.data?.chats || [] : []);
        knownContacts = AsistoMatch.indexContacts(owner ? result?.data?.knownChats || [] : []);
        if (owner) {
          indexRetryAttempt = 0;
          clearTimeout(indexRetryTimer); indexRetryTimer = null;
        } else retryIndexSoon();
      } catch {
        if (!chrome.runtime?.id) stopped = true;
        else retryIndexSoon();
      }
      update();
    })().finally(() => { indexInFlight = null; });
    return indexInFlight;
  }
  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin || event.data?.source !== 'asisto-whatsapp-contacts-v1') return;
    let changed = false;
    for (const contact of Array.isArray(event.data.contacts) ? event.data.contacts : []) {
      if (typeof contact?.name !== 'string' || !Array.isArray(contact.aliases)) continue;
      const aliases = [...new Set(contact.aliases.map(normalizeJid).filter(Boolean))].sort();
      const group = aliases.some(alias => alias.endsWith('@g.us'));
      if (!aliases.length || (group && aliases.length !== 1) || aliases.length > 2 ||
          (aliases.length === 2 && aliases[0].split('@')[1] === aliases[1].split('@')[1])) continue;
      const key = aliases.join('|'), previous = addressBook.get(key);
      if (previous?.name === contact.name) continue;
      addressBook.set(key, { name: contact.name, aliases }); changed = true;
    }
    if (event.data.complete === true) {
      const newlyReady = !addressBookReady;
      addressBookReady = true;
      if (changed || newlyReady) scheduleUpdate();
    } else if (changed && addressBookReady) scheduleUpdate();
  });
  chrome.runtime.onMessage?.addListener((message, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id || !['GET_WHATSAPP_SELF', 'VERIFY_CHAT_CONTEXT'].includes(message.action)) return false;
    const verifyChat = message.action === 'VERIFY_CHAT_CONTEXT';
    if (verifyChat && !contextMatches(message)) { sendResponse({ active: false }); return false; }
    readOwnLine().then(ownJid => {
      if (!verifyChat) { sendResponse({ ownJid }); return; }
      const sameLine = !!ownJid && ownJid === confirmedOwnJid;
      if (!sameLine) {
        owner = ''; confirmedOwnJid = ''; lastConfirmed = null;
        chatIndex = AsistoMatch.indexContacts([]);
        update();
      }
      const active = sameLine && contextMatches(message);
      sendResponse({ active, ownJid: active ? ownJid : '' });
    }).catch(() => sendResponse({ active: false, ownJid: '' }));
    return true;
  });
  window.postMessage({ source: 'asisto-whatsapp-contacts-v1', request: true }, location.origin);
  let scrollFrame = 0;
  document.addEventListener('scroll', () => {
    if (!scrollFrame) scrollFrame = requestAnimationFrame(() => { scrollFrame = 0; positionControls(); });
  }, true);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { refresh(); refreshTasks().catch(() => {}); } });
  refresh(); const interval = setInterval(() => { if (stopped) clearInterval(interval); else if (document.visibilityState !== 'hidden') { refresh(); refreshTasks().catch(() => {}); scheduleVisibleCapture(); } }, 30000);
  chrome.storage.onChanged.addListener((changes, area) => { if (area === 'session' && changes.contactControlUpdated) { refresh(); refreshTasks().catch(() => {}); } });
})();
