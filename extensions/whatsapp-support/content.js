// Asisto | Version: 5.00.366 | Fecha: 2026-12-15
(() => {
  let chats = [], knownChats = [], owner = '', timer, stopped = false, currentJid = '', currentName = '', taskData = { tasks: [], messages: [] }, anchorId = '';
  const remembered = new Map(), syncedAgenda = new Map(), addressBook = new Map(), addressAliases = new Map(), selected = new Map(), controls = new Map();
  let assignmentBusy = false, messageRequest = 0, tasksInFlight = null, indexInFlight = null, syncTimer, visibleCaptureTimer = null, visibleCaptureJid = '', visibleCaptureBusy = false, visibleCaptureRetryAt = 0;
  let pendingTaskFingerprint = null;
  const capturedVisibleMessages = new Set();
  const audioRecoveryAttempts = new Map();
  let audioRecoveryBusy = false, audioRecoveryRetryAt = 0;
  let chatIndex = AsistoMatch.indexContacts([]), knownIndex = chatIndex, addressIndex = chatIndex;
  const extractJid = value => ((value || '').match(/(?:^|_)((?:[0-9]+@(?:s\.whatsapp\.net|c\.us|lid)|[0-9]+(?:-[0-9]+)?@g\.us))(?:_|$)/)?.[1] || '').replace('@c.us', '@s.whatsapp.net');
  const sameConversation = (left, right) => {
    if (!left || !right) return false;
    if (left === right) return true;
    const leftAlias = addressAliases.get(left), rightAlias = addressAliases.get(right);
    if (leftAlias && leftAlias === rightAlias) return true;
    for (const index of [chatIndex, knownIndex, addressIndex]) {
      const a = AsistoMatch.matchContact(index, { jid: left }), b = AsistoMatch.matchContact(index, { jid: right });
      if (a && b && a.jid === b.jid) return true;
    }
    return false;
  };
  const extractMessageId = value => {
    const raw = String(value || '');
    const groupKey = raw.match(/^(?:true|false)_\d+(?:-\d+)?@g\.us_([^_]+)(?:_|$)/);
    if (groupKey) return groupKey[1];
    return raw.match(/^(?:true|false)_[^_]+_(.+)$/)?.[1] || raw.match(/(?:^|_)([A-Za-z0-9-]{10,})$/)?.[1] || '';
  };
  function messageAt(value) {
    const match = String(value || '').match(/\[(\d{1,2}):(\d{2}),\s*(\d{1,2})\/(\d{1,2})\/(\d{2,4})\]/); if (!match) return NaN;
    const year = Number(match[5]) < 100 ? 2000 + Number(match[5]) : Number(match[5]);
    return +new Date(year, Number(match[4]) - 1, Number(match[3]), Number(match[1]), Number(match[2]));
  }
  const messageText = node => [...node.querySelectorAll('.selectable-text')].filter(element => !element.parentElement?.closest('.selectable-text')).map(element => element.innerText || element.textContent || '').join('\n').trim();
  const AUDIO_SELECTOR = 'audio, [data-icon*="audio" i], [data-icon^="ptt-" i], [data-testid*="audio" i], [data-testid^="ptt-" i], [data-testid*="voice-message" i], [data-testid*="voice-note" i], [aria-label*="mensaje de voz" i], [aria-label*="nota de voz" i], [aria-label*="voice message" i], [aria-label*="voice note" i]';
  const isAudio = node => node.matches(AUDIO_SELECTOR) || !!node.querySelector(AUDIO_SELECTOR);
  const audioSeconds = node => {
    if (!isAudio(node)) return 0;
    const values = (node.textContent || '').match(/\b\d{1,2}:\d{2}\b/g) || [];
    // WhatsApp renders the media duration before the message clock.
    const value = values.length > 1 ? values[0] : '';
    if (!value) return 0;
    const [minutes, seconds] = value.split(':').map(Number), total = minutes * 60 + seconds;
    return total > 0 && total <= 600 ? total : 0;
  };
  const localId = value => { let first = 2166136261, second = 5381; for (const char of value) { first = Math.imul(first ^ char.charCodeAt(0), 16777619); second = Math.imul(second, 33) ^ char.charCodeAt(0); } return 'asisto-local-' + (first >>> 0).toString(36) + (second >>> 0).toString(36); };
  const fromOperator = (node, idNode = node) => {
    const id = idNode?.getAttribute('data-id') || '';
    if (id.startsWith('true_')) return true;
    if (id.startsWith('false_')) return false;
    return !!(node.closest('.message-out') || node.querySelector('.message-out'));
  };
  const snapshot = (node, id) => {
    const pre = node.matches('[data-pre-plain-text]') ? node : node.querySelector('[data-pre-plain-text]');
    const at = visibleMessageAt(node, pre);
    const text = messageText(node);
    const media = isAudio(node) ? 'Audio' : node.querySelector('img, video, [data-icon="image"]') ? 'Imagen o video' : 'Mensaje';
    const capturedAt = new Date().toISOString();
    return { id, jid: currentJid, at: Number.isFinite(at) ? new Date(at).toISOString() : capturedAt, observedAt: !Number.isFinite(at), fromMe: node.dataset.asistoFromMe === 'true', text: (Number.isFinite(at) ? '' : '[Fecha original no visible en WhatsApp] ') + (text || `[${media} seleccionado sin texto visible]`) };
  };
  function improveSelection(node, id) {
    if (!selected.has(id)) return;
    const latest = snapshot(node, id), previous = selected.get(id);
    if (latest.text && !latest.text.includes('seleccionado sin texto visible') && previous.text.includes('seleccionado sin texto visible')) selected.set(id, latest);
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
  const whatsappMessageKey = '[data-id^="true_"], [data-id^="false_"]';
  const messageKeyNode = node => node.matches(whatsappMessageKey) ? node : node.querySelector(whatsappMessageKey);
  function messageNodes() {
    const seenNodes = new Set(), seenIds = new Set(), usedRows = new Set(), result = [];
    const candidates = [...document.querySelectorAll('#main .message-in, #main .message-out, #main [data-testid="msg-container"], #main [data-id^="true_"], #main [data-id^="false_"], #main [data-pre-plain-text], #main [role="row"]')].filter(node => !node.closest('[data-asisto-owned]') && (!node.matches('[role="row"]') || node.querySelector('[data-pre-plain-text], ' + AUDIO_SELECTOR)));
    for (const candidate of candidates) {
      const message = candidate.closest('.message-in, .message-out') || (candidate.matches('.message-in, .message-out') ? candidate : null);
      const node = candidate.closest('[data-id^="true_"], [data-id^="false_"]') || candidate.closest('[role="row"]') || message || candidate;
      if (seenNodes.has(node)) continue;
      const idNode = node.matches('[data-id^="true_"], [data-id^="false_"], [data-testid^="conv-msg-"][data-id]') ? node : node.querySelector('[data-id^="true_"], [data-id^="false_"], [data-testid^="conv-msg-"][data-id]'), pre = node.matches('[data-pre-plain-text]') ? node : node.querySelector('[data-pre-plain-text]');
      let id = extractMessageId(idNode?.getAttribute('data-id')) || (idNode?.getAttribute('data-testid')?.startsWith('conv-msg-') ? idNode.getAttribute('data-id') : '');
      const at = visibleMessageAt(node, pre), fromMe = fromOperator(node, idNode);
      const sourceJid = extractJid(idNode?.getAttribute('data-id'));
      if (!id) {
        const audio = isAudio(node), seconds = audioSeconds(node);
        const matches = (taskData.messages || []).filter(row => !usedRows.has(row.waId) && row.fromMe === fromMe && (!audio || row.audio) && (Number.isFinite(at) ? Math.abs(+new Date(row.at) - at) < 90000 : audio && seconds && Math.abs(Number(row.seconds || 0) - seconds) <= 2));
        matches.sort((left, right) => (Number.isFinite(at) ? Math.abs(+new Date(left.at) - at) - Math.abs(+new Date(right.at) - at) : Math.abs(Number(left.seconds || 0) - seconds) - Math.abs(Number(right.seconds || 0) - seconds)));
        const match = matches[0];
        id = match?.waId || '';
      }
      if (!id && node.dataset.asistoJid === currentJid && node.dataset.asistoMessageId?.startsWith('asisto-local-')) id = node.dataset.asistoMessageId;
      if (!id) {
        const media = isAudio(node) || !!node.querySelector('video, img');
        const clocks = node.textContent?.match(/\b\d{1,2}:\d{2}\b/g) || [];
        // A transcription can arrive after the checkbox is selected. Keep the
        // identity of media tied to its clock/duration, not its changing text.
        const contentKey = media ? clocks.join('|') : messageText(node) || node.textContent?.trim().slice(0, 120);
        id = localId([currentJid, pre?.getAttribute('data-pre-plain-text') || '', Number.isFinite(at) ? at : '', fromMe, contentKey].join('|'));
      }
      if (id && seenIds.has(id)) continue; seenNodes.add(node); if (id) { seenIds.add(id); usedRows.add(id); } node.dataset.asistoMessageId = id; node.classList.add('asisto-message-anchor'); result.push(node);
      node.dataset.asistoJid = currentJid;
      node.dataset.asistoFromMe = String(fromMe);
      if (sourceJid) node.dataset.asistoSourceJid = sourceJid; else delete node.dataset.asistoSourceJid;
    }
    return result;
  }
  function renderMessageControls() {
    const assignments = new Map((taskData.messages || []).map(row => [row.waId, row])), nodes = messageNodes(), visible = new Set();
    const main = document.querySelector('#main');
    if (taskData.excluded) { selected.clear(); for (const control of controls.values()) control.holder.remove(); controls.clear(); document.querySelector('.asisto-message-toolbar')?.remove(); return; }
    for (const node of nodes) {
      const id = node.dataset.asistoMessageId, row = assignments.get(id); visible.add(id);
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
      check.onchange = event => { event.stopPropagation(); anchorId = id; if (check.checked) selected.set(id, snapshot(node, id)); else selected.delete(id); check.indeterminate = (rowAssignments.length > 0 && !check.checked) || (analyzing && !check.checked); renderToolbar(); };
      check.onclick = event => { event.stopPropagation(); };
      const badges = JSON.stringify(rowAssignments);
      if (control.badges !== badges) { holder.querySelectorAll('.asisto-message-assignment').forEach(badge => badge.remove());
      for (const assignment of rowAssignments) {
        const badge = document.createElement('button'); badge.type = 'button'; badge.className = `asisto-message-assignment ${assignment.status}`;
        badge.textContent = `${statusLabel(assignment.status)} · ${assignment.subject || assignment.shortId}`; badge.title = `Tarea ${assignment.shortId}${assignment.ticketId ? ' · Ticket ' + assignment.ticketId : ''}`;
        badge.onclick = event => { event.preventDefault(); event.stopPropagation(); chrome.runtime.sendMessage({ action: 'OPEN', jid: currentJid, name: currentName, draftId: assignment.draftId }).catch(() => {}); }; holder.append(badge);
      }
      control.badges = badges; }
    }
    for (const [id, control] of controls) if (!visible.has(id)) { control.holder.remove(); controls.delete(id); }
    positionControls();
    if (selected.size && !document.querySelector('.asisto-message-toolbar')) renderToolbar(nodes);
    if (!selected.size) document.querySelector('.asisto-message-toolbar')?.remove();
    return nodes;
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
    const all = document.createElement('button'); all.textContent = 'Todos'; all.onclick = () => { nodes.forEach(node => { const id = node.dataset.asistoMessageId; if (id) selected.set(id, snapshot(node, id)); }); renderMessageControls(); renderToolbar(); };
    const none = document.createElement('button'); none.textContent = 'Ninguno'; none.onclick = () => { selected.clear(); renderMessageControls(); };
    const from = document.createElement('button'); from.textContent = 'Desde aquí'; from.disabled = !anchorId; from.onclick = () => { const index = nodes.findIndex(node => node.dataset.asistoMessageId === anchorId); if (index >= 0) nodes.slice(index).forEach(node => { const id = node.dataset.asistoMessageId; if (id) selected.set(id, snapshot(node, id)); }); renderMessageControls(); renderToolbar(); };
    const destination = document.createElement('select'); destinationOptions(destination); if (previousDestination !== undefined && [...destination.options].some(option => option.value === previousDestination)) destination.value = previousDestination;
    const action = document.createElement('select'); [['','Acción sobre ticket'],['followup','Agregar seguimiento'],['update','Actualizar ticket existente']].forEach(([value,label]) => { const item=document.createElement('option'); item.value=value; item.textContent=label; action.append(item); });
    if (previousAction) action.value = previousAction;
    destination.onchange = () => { action.hidden = !(taskData.tasks || []).find(task => task.id === destination.value)?.ticketId; }; destination.onchange();
    const assign = document.createElement('button'); assign.className = 'primary'; assign.disabled = assignmentBusy; destination.onchange = () => { action.hidden = !(taskData.tasks || []).find(task => task.id === destination.value)?.ticketId; assign.textContent = assignmentBusy ? 'Preparando tarea…' : destination.value === 'new' ? 'Crear tarea con seleccionados' : 'Actualizar tarea con seleccionados'; }; destination.onchange(); assign.onclick = async () => {
      if (assignmentBusy) return;
      if (!currentJid) return alert('Todavía no se pudo identificar este contacto. Esperá a que se cargue su información y volvé a intentar.');
      if (!selected.size) return alert('Seleccioná al menos un mensaje.'); if (!destination.value) return alert('Elegí la tarea de destino.');
      const saved = (taskData.tasks || []).find(task => task.id === destination.value)?.ticketId; if (saved && !action.value) return alert('Elegí si querés agregar un seguimiento o actualizar el ticket existente.');
      for (const node of messageNodes()) improveSelection(node, node.dataset.asistoMessageId);
      const selectedMessages = [...selected.values()];
      const request = { action: 'ASSIGN_MESSAGES', jid: currentJid, messageIds: [...selected.keys()], selectedMessages, destination: destination.value, existingAction: action.value };
      chrome.runtime.sendMessage({ action: 'OPEN', jid: currentJid, name: currentName, draftId: destination.value === 'new' ? '' : destination.value }).catch(() => {});
      assignmentBusy = true; assign.disabled = true; assign.textContent = 'Preparando tarea…';
      let response;
      try {
        response = await chrome.runtime.sendMessage(request);
        if (response?.error === 'message_already_assigned' && currentJid === request.jid && confirm('Uno o más mensajes ya pertenecen a otra tarea. ¿Querés reasignarlos?')) response = await chrome.runtime.sendMessage({ ...request, reassign: true });
      } catch { response = { error: 'No se pudo comunicar con Asisto. Volvé a intentar.' }; }
      finally { assignmentBusy = false; }
      if (currentJid !== request.jid) { renderToolbar(); return; }
      if (response?.error) {
        renderToolbar();
        const liveFeedback = document.querySelector('.asisto-message-feedback');
        if (liveFeedback) liveFeedback.textContent = response.error === 'message_selection_not_found' ? 'No se pudo guardar esta selección. Los tildes siguen marcados para que puedas reintentar.' : 'Asisto: ' + response.error;
        return;
      }
      if (currentJid !== request.jid) return;
      for (const message of selectedMessages) if (selected.get(message.id) === message) selected.delete(message.id);
      renderMessageControls(); renderToolbar();
      chrome.runtime.sendMessage({ action: 'SET_CONTEXT', jid: currentJid, name: currentName, draftId: response.data?.draftId || '', refresh: true }).catch(() => {});
      refreshTasks(true, false).catch(() => {});
    };
    const feedback = document.createElement('span'); feedback.className = 'asisto-message-feedback'; feedback.setAttribute('role', 'alert');
    bar.append(title, all, none, from, destination, action, assign, feedback);
  }
  async function refreshTasks(force = false, notifyPanel = true) {
    if (!currentJid) return;
    if (!force && tasksInFlight?.jid === currentJid) return tasksInFlight.promise;
    const requestedJid = currentJid, generation = ++messageRequest;
    const request = { jid: requestedJid };
    request.promise = (async () => {
      const response = await chrome.runtime.sendMessage({ action: 'MESSAGES', jid: requestedJid });
      if (!Array.isArray(response?.data?.tasks) || currentJid !== requestedJid || generation !== messageRequest) return;
      taskData = response.data;
      const nodes = renderMessageControls();
      void recoverVisibleAudio(requestedJid, nodes, taskData);
      const previous = pendingTaskFingerprint;
      pendingTaskFingerprint = JSON.stringify(taskData.tasks.filter(task => task.status === 'pending')
        .map(task => JSON.stringify([task.id, task.subject, task.taskStatus, task.updatedAt])).sort());
      if (notifyPanel && previous !== null && previous !== pendingTaskFingerprint) {
        const result = await chrome.runtime.sendMessage({ action: 'TASKS_UPDATED', jid: requestedJid }).catch(() => null);
        if (!result?.ok && generation === messageRequest) pendingTaskFingerprint = previous;
      }
    })().finally(() => { if (tasksInFlight === request) tasksInFlight = null; });
    tasksInFlight = request; return request.promise;
  }
  function audioRecoveryMessage(node, jid, now) {
    if (!node.isConnected || node.dataset.asistoJid !== jid || !isAudio(node)) return null;
    // A checkbox can have an inferred or synthetic ID. Replay only a real
    // WhatsApp key for this chat and preserve the source JID and direction.
    const dataId = messageKeyNode(node)?.getAttribute('data-id') || '';
    const key = /^(true|false)_(\d{1,20}@(lid|s\.whatsapp\.net|c\.us)|\d{1,20}(?:-\d{1,20})?@g\.us)_([A-Za-z0-9]{10,128})(?:_(\d{1,20}@(lid|s\.whatsapp\.net|c\.us)))?$/.exec(dataId);
    if (!key) return null;
    const sourceJid = key[2].replace('@c.us', '@s.whatsapp.net'), fromMe = key[1] === 'true', id = key[4];
    const group = sourceJid.endsWith('@g.us'), participant = key[5]?.replace('@c.us', '@s.whatsapp.net');
    if (group ? !fromMe && !participant : participant) return null;
    if (!sameConversation(sourceJid, jid)) return null;
    const pre = node.matches('[data-pre-plain-text]') ? node : node.querySelector('[data-pre-plain-text]');
    // A duration rendered on its own is not a reliable message clock.
    if (!Number.isFinite(messageAt(pre?.getAttribute('data-pre-plain-text'))) &&
        !node.querySelector('[data-testid="msg-meta"]') &&
        (node.textContent?.match(/\b\d{1,2}:\d{2}\b/g) || []).length < 2) return null;
    const at = visibleMessageAt(node, pre);
    if (!Number.isFinite(at) || at < now - 48 * 60 * 60 * 1000 || at > now + 5 * 60 * 1000) return null;
    return { id, jid: sourceJid, fromMe, at: new Date(at).toISOString(), ...(participant ? { participant } : {}) };
  }
  async function recoverVisibleAudio(jid, nodes, snapshot) {
    const now = Date.now();
    if (audioRecoveryBusy || now < audioRecoveryRetryAt || !nodes || snapshot.excluded ||
        !Array.isArray(snapshot.messages) || document.visibilityState === 'hidden') return;
    const present = new Set(snapshot.messages.filter(row => row.audioStatus !== 'missing').map(row => row.fromMe + ':' + row.waId));
    const candidates = [];
    for (const [key, retryAt] of audioRecoveryAttempts) if (retryAt <= now) audioRecoveryAttempts.delete(key);
    for (const node of nodes) {
      const message = audioRecoveryMessage(node, jid, now);
      if (!message || present.has(message.fromMe + ':' + message.id)) continue;
      const attemptKey = message.jid + ':' + message.fromMe + ':' + message.id;
      if (!audioRecoveryAttempts.has(attemptKey)) candidates.push({ at: Date.parse(message.at), attemptKey, message });
    }
    if (!candidates.length || jid !== currentJid) return;
    const batch = candidates.sort((left, right) => right.at - left.at).slice(0, 3);
    audioRecoveryBusy = true; audioRecoveryRetryAt = now + 30000;
    for (const row of batch) audioRecoveryAttempts.set(row.attemptKey, now + 5 * 60000);
    try {
      const result = await chrome.runtime.sendMessage({ action: 'RECOVER_AUDIO', messages: batch.map(row => row.message) });
      if (result?.error === 'local_agent_update_required') audioRecoveryRetryAt = Date.now() + 10 * 60000;
    } catch { /* The regular poll retries when the local agent is available. */ }
    finally { audioRecoveryBusy = false; }
  }
  function scheduleVisibleCapture() {
    if (!currentJid || !currentJid.includes('@') || visibleCaptureBusy || Date.now() < visibleCaptureRetryAt) return;
    if (visibleCaptureTimer && visibleCaptureJid === currentJid) return;
    clearTimeout(visibleCaptureTimer); visibleCaptureJid = currentJid;
    visibleCaptureTimer = setTimeout(() => { visibleCaptureTimer = null; captureVisibleMessages(visibleCaptureJid).catch(() => {}); }, 1400);
  }
  async function captureVisibleMessages(jid) {
    if (!jid || jid !== currentJid || visibleCaptureBusy || document.visibilityState === 'hidden') return;
    const now = Date.now(), cutoff = now - 48 * 60 * 60 * 1000, candidates = [];
    for (const node of messageNodes()) {
      if (!node.isConnected || node.dataset.asistoJid !== jid || (node.dataset.asistoSourceJid && !sameConversation(node.dataset.asistoSourceJid, jid))) continue;
      const id = node.dataset.asistoMessageId || '', row = snapshot(node, id), at = +new Date(row.at), content = row.text.trim();
      // Only ingest recent messages with a date actually visible in WhatsApp.
      // This avoids reclassifying old, lazily loaded chat history as new work.
      if (!id || row.observedAt || !Number.isFinite(at) || at < cutoff || at > now + 5 * 60 * 1000 || !content || content.startsWith('[Fecha original no visible') || content.includes('seleccionado sin texto visible')) continue;
      const key = jid + '\n' + id;
      if (capturedVisibleMessages.has(key)) continue;
      candidates.push({ id, jid, at: row.at, fromMe: row.fromMe, text: content.slice(0, 3000) });
    }
    if (!candidates.length) return;
    visibleCaptureBusy = true;
    try {
      const batch = candidates.slice(-8), response = await chrome.runtime.sendMessage({ action: 'CAPTURE_VISIBLE', jid, name: currentName, messages: batch });
      if (jid !== currentJid) return;
      if (response?.data && !response.error) {
        visibleCaptureRetryAt = 0; showCaptureNotice('');
        batch.forEach(message => capturedVisibleMessages.add(jid + '\n' + message.id));
        if (capturedVisibleMessages.size > 3000) capturedVisibleMessages.clear();
        await refreshTasks(true).catch(() => {});
      } else {
        visibleCaptureRetryAt = Date.now() + 30000;
        showCaptureNotice(captureErrorText(response?.error || 'respuesta_inválida'));
      }
    } catch (error) {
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
  function update() {
    if (stopped || document.visibilityState === 'hidden') return; observer.disconnect(); const targets = [...document.querySelectorAll('#pane-side [role="row"], #pane-side [role="listitem"], #main header')], retained = new Set();
    for (const target of targets) {
      if (target.closest('[data-asisto-owned]')) continue;
      const placeholder = value => /(?:haz|hac[eé]) clic aqu[ií]|click here|informaci[oó]n (?:del|de) contacto|contact info/i.test(value || '');
      const labels = [...target.querySelectorAll('span[dir="auto"], span[title]')].filter(node => !node.closest('[data-asisto-owned]'));
      const label = labels.find(node => node.matches('[dir="auto"]') && (node.textContent || '').trim() && !placeholder(node.textContent)) || labels.find(node => !placeholder(node.getAttribute('title')) && !placeholder(node.textContent));
      if (!label) continue;
      const header = target.matches('#main header');
      const name = (label.textContent || '').trim() || label.getAttribute('title') || '';
      const direct = extractJid(target.getAttribute('data-id') || target.querySelector('[data-id]')?.getAttribute('data-id'));
      const messageJids = header && !direct ? [...document.querySelectorAll('#main [data-id]')]
        .map(node => node.getAttribute('data-id')).filter(key => /^(true|false)_/.test(key)).map(extractJid).filter(Boolean) : [];
      const visibleGroup = messageJids.find(id => id.endsWith('@g.us'));
      const named = [AsistoMatch.matchContact(knownIndex, { name }), AsistoMatch.matchContact(addressIndex, { name })].filter(Boolean);
      const namedIds = [...new Set(named.map(chat => chat.jid))];
      const namedGroup = namedIds.length === 1 && namedIds[0].endsWith('@g.us') ? namedIds[0] : '';
      const groupJid = direct.endsWith('@g.us') ? direct : !direct ? namedGroup || visibleGroup || '' : '';
      const jid = groupJid || direct || messageJids[0] || '';
      if (jid && name && remembered.get(jid) !== name && !(header && currentName !== name && jid === currentJid && jid !== namedGroup)) {
        remembered.set(jid, name);
        chrome.runtime.sendMessage({ action: 'CONTACT', jid, name }).then(result => {
          if (result?.data?.saved) refresh();
          else remembered.delete(jid);
        }).catch(() => remembered.delete(jid));
      }
      const match = AsistoMatch.matchContact(chatIndex, { jid, name }), known = AsistoMatch.matchContact(knownIndex, { jid, name }); let button = target.querySelector('.asisto-task-badge');
      const localContact = AsistoMatch.matchContact(addressIndex, { jid, name });
      const changedName = header && !!name && currentName !== name;
      const namedContact = changedName ? AsistoMatch.matchContact(knownIndex, { name }) || AsistoMatch.matchContact(addressIndex, { name }) : null;
      // During a chat switch WhatsApp can show the new header while the old
      // messages are still mounted. Do not publish the former chat's ID.
      const activeJid = header ? ((changedName && jid === currentJid && jid !== namedGroup ? namedContact?.jid || '' : jid || known?.jid || localContact?.jid || '')) : '';
      if (header && (currentJid !== activeJid || changedName)) {
        currentJid = activeJid; currentName = name;
        taskData = { tasks: [], messages: [] }; pendingTaskFingerprint = null;
        ++messageRequest; tasksInFlight = null; selected.clear(); anchorId = '';
        chrome.runtime.sendMessage({ action: 'SET_CONTEXT', jid: currentJid, name: currentName }).catch(() => {});
        if (currentJid) refreshTasks().catch(() => {});
      }
      else if (header) currentName = name;
      if (!match) { button?.remove(); continue; }
      if (!button) { button = document.createElement('button'); button.className = 'asisto-task-badge'; button.type = 'button'; button.dataset.asistoOwned = '1'; button.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); if (event.isTrusted) chrome.runtime.sendMessage({ action: 'OPEN', jid: button.dataset.jid, name: button.dataset.name }).catch(() => {}); }); label.insertAdjacentElement('afterend', button); }
      const currentCount = match.jid === currentJid ? (taskData.tasks || []).filter(task => task.status === 'pending').length : match.count;
      button.dataset.jid = match.jid; button.dataset.name = match.name; button.textContent = '✓ ' + currentCount; button.title = `Asisto: ${currentCount} tarea${currentCount === 1 ? '' : 's'}. Revisar resumen`; button.setAttribute('aria-label', button.title); retained.add(button);
    }
    document.querySelectorAll('.asisto-task-badge').forEach(button => { if (!retained.has(button)) button.remove(); }); renderMessageControls(); scheduleVisibleCapture(); observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['title', 'data-id'] });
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
  function refresh() {
    if (indexInFlight) return indexInFlight;
    indexInFlight = (async () => {
      try {
        const result = await chrome.runtime.sendMessage({ action: 'INDEX' });
        if (owner !== result?.data?.owner) { remembered.clear(); syncedAgenda.clear(); }
        owner = result?.data?.owner || ''; chats = result?.data?.chats || []; knownChats = result?.data?.knownChats || chats;
      } catch { if (!chrome.runtime?.id) stopped = true; }
      chatIndex = AsistoMatch.indexContacts(chats); knownIndex = AsistoMatch.indexContacts(knownChats);
      update(); scheduleAddressSync();
    })().finally(() => { indexInFlight = null; });
    return indexInFlight;
  }
  let addressSyncRunning = false;
  function scheduleAddressSync() { clearTimeout(syncTimer); syncTimer = setTimeout(() => syncAddressBook().catch(() => {}), 300); }
  async function syncAddressBook() {
    if (addressSyncRunning || !chats.length || !addressBook.size) return;
    addressSyncRunning = true;
    try {
      const found = new Map();
      for (const contact of addressBook.values()) for (const alias of contact.aliases) {
        const chat = chatIndex.byJid.get(alias)?.[0];
        if (chat) found.set(chat.jid, { jid: chat.jid, name: contact.name, aliases: contact.aliases });
      }
      const expectedOwner = owner;
      const pending = [...found.values()].filter(contact => syncedAgenda.get(contact.jid) !== contact.name);
      let saved = false;
      for (let offset = 0; offset < pending.length; offset += 50) {
        if (owner !== expectedOwner) break;
        const batch = pending.slice(offset, offset + 50); batch.forEach(contact => syncedAgenda.set(contact.jid, contact.name));
        try { const result = await chrome.runtime.sendMessage({ action: 'CONTACTS', contacts: batch, owner: expectedOwner }); if (result?.error) batch.forEach(contact => syncedAgenda.delete(contact.jid)); else saved = true; }
        catch { batch.forEach(contact => syncedAgenda.delete(contact.jid)); }
      }
      if (saved) refresh().catch(() => {});
    } finally { addressSyncRunning = false; }
  }
  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin || event.data?.source !== 'asisto-whatsapp-contacts-v1' || !Array.isArray(event.data.contacts)) return;
    let changed = false;
    for (const contact of event.data.contacts) {
      if (typeof contact?.name !== 'string' || !Array.isArray(contact.aliases)) continue;
      const aliases = [...new Set(contact.aliases.filter(alias => typeof alias === 'string' && /^(?:\d+@(s\.whatsapp\.net|lid)|\d+(?:-\d+)?@g\.us)$/.test(alias)))];
      if (!aliases.length || (aliases.some(alias => alias.endsWith('@g.us')) && aliases.length !== 1)) continue;
      const key = aliases.map(alias => addressAliases.get(alias)).find(Boolean) || aliases[0], previous = addressBook.get(key);
      const merged = [...new Set([...(previous?.aliases || []), ...aliases])];
      if (previous?.name === contact.name && merged.length === previous.aliases.length) continue;
      addressBook.set(key, { jid: key, name: contact.name, aliases: merged, count: 0 });
      merged.forEach(alias => addressAliases.set(alias, key)); changed = true;
    }
    if (changed) { addressIndex = AsistoMatch.indexContacts([...addressBook.values()]); scheduleUpdate(); scheduleAddressSync(); }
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
