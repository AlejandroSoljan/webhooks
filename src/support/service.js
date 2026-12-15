// Asisto | Version: 5.00.365 | Fecha: 2026-12-14
const crypto = require('node:crypto');
const taskGrouping = require('./task_grouping');
const { validChatJid, parseSourceKey, contactDirectory } = require('./chat_identity');
const MAX_TASK_ATTEMPTS = 3;
const AUDIO_WITHOUT_TEXT = new Set(['local_transcription_unavailable', 'audio_file_unavailable', 'audio_limit_exceeded', 'invalid_audio_path', 'desktop_audio_required']);
const RETRYABLE_RECOVERED_AUDIO = ['local_audio_unavailable_or_too_large', 'local_audio_or_connection_failed'];
const { fail, scopedId, hash, settings, excluded, groupTasks, analyze, ANALYZER_VERSION, GROUPING_VERSION, text, range } = require('./core');
const browserEvidence = new Set(['whatsapp-web-visible', 'whatsapp-web-manual', 'baileys-visible-reconciled']);
function hasBoundSource(row) {
  const key = parseSourceKey(row.sourceKey);
  return key && key.jid === row.jid && row.observedJid === row.jid && key.id === row.id && key.fromMe === row.fromMe;
}

class SupportService {
  constructor(db, vault, { transcribe = null, titleAnalyzer = null, now = () => new Date(), allowPaidTranscription = true } = {}) {
    this.db = db; this.vault = vault; this.transcribe = transcribe; this.titleAnalyzer = titleAnalyzer; this.now = now;
    this.allowPaidTranscription = allowPaidTranscription;
  }
  col(name) { return this.db.collection(`support_${name}`); }
  async filterChatEvidence(scope, rows) {
    const candidates = rows.filter(row => !row.chatIdentityHold && !row.taskExcluded &&
      !String(row.id || '').startsWith('asisto-local-') &&
      (!browserEvidence.has(row.source) || hasBoundSource(row)));
    const ids = [...new Set(candidates.filter(row => browserEvidence.has(row.source)).map(row => row.id).filter(Boolean))];
    if (!ids.length) return candidates;
    const copies = await this.col('messages').find({ ...scope, id: { $in: ids } },
      { projection: { id: 1, jid: 1, fromMe: 1, source: 1 } }).toArray();
    const forContact = await contactDirectory(this, scope, [...new Set([...candidates, ...copies].map(row => row.jid))]);
    const byMessage = new Map();
    for (const row of copies) {
      const key = (row.fromMe === true) + ':' + row.id;
      const corresponding = byMessage.get(key) || [];
      corresponding.push(row);
      byMessage.set(key, corresponding);
    }
    return candidates.filter(row => {
      if (!browserEvidence.has(row.source)) return true;
      const aliases = forContact(row.jid).aliases;
      const matching = byMessage.get((row.fromMe === true) + ':' + row.id) || [];
      return matching.every(other => aliases.includes(other.jid));
    });
  }
  async filterDraftChat(scope, drafts) {
    const candidates = drafts.filter(row => !row.chatIdentityHold && validChatJid(row.jid) &&
      (row.messageIds?.length || !row.events?.some(event => ['generated', 'messages_assigned_new', 'messages_reassigned_out'].includes(event.action))));
    if (!candidates.length) return candidates;
    const ids = [...new Set(candidates.flatMap(row => row.messageIds || []))];
    const rows = ids.length ? await this.col('messages').find({ ...scope, _id: { $in: ids } },
      { projection: { jid: 1, id: 1, fromMe: 1, source: 1, sourceKey: 1, observedJid: 1, chatIdentityHold: 1, taskExcluded: 1 } }).toArray() : [];
    const safe = new Map((await this.filterChatEvidence(scope, rows)).map(row => [row._id, row]));
    const forContact = await contactDirectory(this, scope, [...new Set(candidates.map(row => row.jid))]);
    return candidates.filter(draft => {
      const jids = forContact(draft.jid).aliases;
      return (draft.messageIds || []).every(id => jids.includes(safe.get(id)?.jid));
    });
  }
  async assertDraftChat(scope, draft) {
    if (!(await this.filterDraftChat(scope, [draft])).length) fail('draft_chat_identity_unverified', 409);
  }
  async captureHistoryResume(scope) {
    if (!taskGrouping.enabled(scope.tenantId)) return null;
    const last = await this.col('messages').find({ ...scope, at: { $lte: this.now() } }, { projection: { at: 1 } }).sort({ at: -1 }).limit(1).next();
    const now = this.now();
    const session = await this.col('sessions').findOne(scope, { projection: { historyResumeAt: 1, historyTrackingStart: 1 } });
    const latest = last?.at || new Date(+now - 86400000);
    // A newer message from one chat doesn't prove that all other chats have arrived.
    const trackingStart = session?.historyTrackingStart || session?.historyResumeAt || latest;
    const overlap = Math.max(+trackingStart, +now - 10 * 86400000);
    const boundary = new Date(Math.min(+latest, overlap));
    await this.col('sessions').updateOne({ ...scope }, { $set: { historyResumeAt: boundary, historyResumeCapturedAt: now, historyTrackingStart: trackingStart }, $setOnInsert: { _id: scopedId(scope, 'session') } }, { upsert: true });
    return boundary;
  }
  async historyBoundary(scope) {
    if (!taskGrouping.enabled(scope.tenantId)) return null;
    const session = await this.col('sessions').findOne(scope, { projection: { historyResumeAt: 1 } });
    if (session?.historyResumeAt) return session.historyResumeAt;
    return this.captureHistoryResume(scope);
  }
  recentHistory(scope, message, receivedAt = this.now(), boundary = null) {
    const age = +new Date(receivedAt) - +new Date(message.at);
    if (taskGrouping.enabled(scope.tenantId) && boundary) return Number.isFinite(age) && age >= -300000 && +new Date(message.at) >= +new Date(boundary);
    const window = taskGrouping.enabled(scope.tenantId) ? 86400000 : 24 * 86400000;
    return Number.isFinite(age) && age >= -300000 && age <= window;
  }
  liveEvidence(scope, message, boundary = null) {
    return !message.historical || (message.catchup === true && this.recentHistory(scope, message, message.receivedAt, message.historyResumeAt || boundary));
  }
  async audit(scope, action, recordId, outcome = 'ok') {
    await this.col('audit').insertOne({ ...scope, action, recordId, outcome, at: this.now() });
  }
  audioFingerprint(row, payload) {
    if (/^[a-f0-9]{64}$/i.test(row.audio?.fingerprint || '')) return row.audio.fingerprint.toLowerCase();
    if (!payload.raw) return '';
    try {
      const raw = JSON.parse(payload.raw);
      const pending = [raw];
      while (pending.length) {
        const value = pending.pop();
        if (!value || typeof value !== 'object') continue;
        if (value.audioMessage?.fileSha256) {
          const source = value.audioMessage.fileSha256;
          const bytes = source?.type === 'Buffer' && Array.isArray(source.data) ? Buffer.from(source.data)
            : typeof source === 'string' ? Buffer.from(source, 'base64') : null;
          if (bytes?.length) return crypto.createHash('sha256').update(bytes).digest('hex');
        }
        pending.push(...Object.values(value));
      }
    } catch { /* A legacy provider fixture or malformed raw payload has no reusable fingerprint. */ }
    return '';
  }
  async transcribeMessage(scope, row, payload, context, check = async () => {}) {
    if (payload.transcribed) return payload;

    const fingerprint = this.audioFingerprint(row, payload);
    const cacheId = fingerprint ? scopedId(scope, 'transcript', fingerprint) : '';
    const applyCached = async cached => {
      const saved = this.vault.open(cached.payload, cacheId);
      payload.text = text(saved.text, 50000); payload.transcribed = true;
      const sealed = this.vault.seal(payload, row._id);
      await check();
      await this.col('messages').updateOne({ _id: row._id, ...scope }, { $set: { payload: sealed, ...(fingerprint ? { 'audio.fingerprint': fingerprint } : {}) } });
      row.payload = sealed;
      await this.audit(scope, 'transcription_reused', row._id);
      return payload;
    };
    if (cacheId) { const cached = await this.col('transcripts').findOne({ _id: cacheId, ...scope, state: 'done' }); if (cached) return applyCached(cached); }
    if (!payload.raw) fail('audio_file_unavailable', 422);
    await require('./local_transcription').requireLocal(this, scope, row);
    if (!this.allowPaidTranscription) fail('desktop_audio_required', 409);
    if (!this.transcribe) fail('transcription_provider_required', 422);
    let claim = null;
    if (cacheId) {
      const cached = await this.col('transcripts').findOne({ _id: cacheId, ...scope, state: 'done' });
      if (cached) return applyCached(cached);
      claim = crypto.randomUUID();
      try {
        await this.col('transcripts').insertOne({ _id: cacheId, ...scope, fingerprint, state: 'processing', claim, leaseUntil: new Date(+this.now() + 120000), createdAt: this.now(), updatedAt: this.now() });
      } catch (error) {
        if (error.code !== 11000) throw error;
        for (;;) {
          const current = await this.col('transcripts').findOne({ _id: cacheId, ...scope });
          if (current?.state === 'done') return applyCached(current);
          if (!current || current.state !== 'processing' || current.leaseUntil <= this.now()) {
            const taken = await this.col('transcripts').updateOne({ _id: cacheId, ...scope, state: { $ne: 'done' }, $or: [{ state: { $ne: 'processing' } }, { leaseUntil: { $lte: this.now() } }] }, { $set: { state: 'processing', claim, leaseUntil: new Date(+this.now() + 120000), updatedAt: this.now() } });
            if (taken.modifiedCount) break;
          }
          await new Promise(resolve => setTimeout(resolve, 250));
        }
      }
    }
    const attemptId = crypto.randomUUID(), started = Date.now();
    const units = { inputTokens: 0, outputTokens: 0, audioSeconds: row.audio.seconds, processingUnits: row.audio.seconds, costUsd: null };
    await this.col('usage').insertOne({ _id: attemptId, ...scope, conversationId: context.jid, messageId: row._id, model: this.transcribe.model, kind: 'transcription', ...units, result: 'started', at: this.now() });
    try {
      await require('./local_transcription').requireLocal(this, scope, row);
      const result = await this.transcribe.run(payload.raw, row.audio, { ...scope, ...context, messageId: row._id });
      payload.text = text(result.text, 50000); payload.transcribed = true;
      await check();
      const sealed = this.vault.seal(payload, row._id);
      await this.col('messages').updateOne({ _id: row._id, ...scope }, { $set: { payload: sealed, ...(fingerprint ? { 'audio.fingerprint': fingerprint } : {}) } });
      row.payload = sealed;
      if (cacheId) await this.col('transcripts').updateOne({ _id: cacheId, ...scope, claim }, { $set: { state: 'done', payload: this.vault.seal({ text: payload.text }, cacheId), model: result.model || this.transcribe.model, updatedAt: this.now() }, $unset: { claim: '', leaseUntil: '', error: '' } });
      await this.col('usage').updateOne({ _id: attemptId }, { $set: { result: 'ok', model: result.model || this.transcribe.model, durationMs: Date.now() - started, costUsd: result.costUsd ?? null } });
      return payload;
    } catch (error) {
      if (cacheId) await this.col('transcripts').updateOne({ _id: cacheId, ...scope, claim }, { $set: { state: 'failed', error: error.code || 'transcription_failed', updatedAt: this.now() }, $unset: { claim: '', leaseUntil: '' } });
      await this.col('usage').updateOne({ _id: attemptId }, { $set: { result: 'error', error: error.code || 'transcription_failed', durationMs: Date.now() - started } });
      throw error;
    }
  }
  async config(scope) {
    const [tenant, user] = await Promise.all([
      this.col('settings').findOne({ tenantId: scope.tenantId, userId: '*' }),
      this.col('settings').findOne(scope),
    ]);
    const own = settings(user?.config);
    return { ...own, excludedJids: [...(tenant?.config.excludedJids || []), ...own.excludedJids], excludedNames: [...(tenant?.config.excludedNames || []), ...own.excludedNames] };
  }
  async excludedChat(scope, message, config = null) {
    const jid = String(message?.jid || '');
    if (!/^(?:[^@]+@(s\.whatsapp\.net|lid)|\d+(?:-\d+)?@g\.us)$/.test(jid)) return true;
    const effective = config || await this.config(scope);
    if (effective.excludedJids.includes(jid)) return true;
    if (!effective.excludedNames.length) return false;
    if (excluded(message, effective)) return true;
    const contact = await this.col('contacts').findOne({ _id: scopedId(scope, 'contact', jid), ...scope }, { projection: { name: 1 } });
    return !!contact?.name && excluded({ ...message, name: contact.name }, effective);
  }
  async saveConfig(scope, input) {
    const config = settings(input);
    await this.col('settings').updateOne(scope, { $set: { config, updatedAt: this.now() }, $push: { events: { action: 'settings_saved', at: this.now() } } }, { upsert: true });
    return config;
  }
  async rememberContact(scope, input) {
    const jid = text(input.jid);
    if (!/^(?:[^@]+@(s\.whatsapp\.net|lid)|\d+(?:-\d+)?@g\.us)$/.test(jid)) fail('invalid_jid');
    // Manual labels must never inherit a previously verified remote identity.
    if (['companyId', 'contactId', 'verifiedAt', 'source'].some(key => Object.hasOwn(input, key))) fail('manual_identity_fields_only');
    const company = text(input.company || ''), contact = text(input.contact || '');
    if (!company) fail('company_required');
    const identity = { company, contact, source: 'manual', updatedAt: this.now() };
    await this.col('memory').updateOne({ ...scope, jid }, {
      $set: identity, $unset: { companyId: '', contactId: '', verifiedAt: '' },
      $push: { events: { action: 'identity_recorded_manually', by: scope.userId, at: this.now() } },
    }, { upsert: true });
    return { jid, ...identity };
  }
  async retryRecoveredLocalAudio(scope, row) {
    if (!row.audioRecoveredAt || row.audio?.seconds > 1800 || row.audio?.bytes > 32 * 1024 * 1024) return;
    await this.col('local_transcriptions').updateOne({
      _id: row._id, ...scope, state: 'failed', error: { $in: RETRYABLE_RECOVERED_AUDIO },
      $or: [{ updatedAt: { $lte: row.audioRecoveredAt } }, { updatedAt: { $exists: false } }],
    }, {
      $set: { state: 'pending', updatedAt: this.now() },
      $unset: { error: '', claim: '', leaseUntil: '' },
    });
  }
  async hydrateAudioReplay(scope, row, message, boundary) {
    if (!row?.audio || row.taskExcluded || !message.audio || typeof message.raw !== 'string' ||
        !message.raw || message.raw.length > 64000 || (message.source && message.source !== 'baileys')) return false;
    const payload = this.vault.open(row.payload, row._id);
    if (payload.raw || payload.transcribed || String(payload.text || '').trim()) return false;
    let replay;
    try { replay = JSON.parse(message.raw); } catch { return false; }
    const fromMe = !!message.fromMe;
    if (!replay?.message || replay.key?.remoteJid !== message.jid || replay.key?.id !== message.id || !!replay.key?.fromMe !== fromMe) return false;
    const live = this.liveEvidence(scope, row, boundary || (row.historical ? await this.historyBoundary(scope) : null));
    const audioRecoveredAt = this.now();
    const hydrated = await this.col('messages').updateOne({
      _id: row._id, ...scope, jid: message.jid, id: message.id, fromMe,
      taskExcluded: { $ne: true }, payload: row.payload,
    }, { $set: { payload: this.vault.seal({ ...payload, raw: message.raw }, row._id), audioRecoveredAt, ...(live ? { queued: false } : {}) } });
    if (!hydrated.modifiedCount) return false;
    if (live) {
      await this.retryRecoveredLocalAudio(scope, { ...row, audioRecoveredAt });
      await this.enqueueLiveBatch(scope, row.jid, 0);
      await this.col('messages').updateOne({ _id: row._id, ...scope }, { $set: { queued: true } });
    }
    return true;
  }
  async ingest(scope, message, { historical = false } = {}) {
    const config = await this.config(scope);
    if (!/^(?:[^@]+@(s\.whatsapp\.net|lid)|\d+(?:-\d+)?@g\.us)$/.test(String(message?.jid || '')) || !message.id || !Number.isFinite(+message.at) || message.at > new Date(+this.now() + 300000)) return { ignored: true };
    if (browserEvidence.has(message.source)) {
      if (!hasBoundSource(message) || !(await this.filterChatEvidence(scope, [message])).length) return { ignored: true };
    }
    const taskExcluded = await this.excludedChat(scope, message, config);
    const _id = scopedId(scope, 'message', message.jid, message.id, !!message.fromMe);
    const { text: content = '', raw = null, ...metadata } = message;
    const contentTooLarge = String(content).length > 20000;
    // Baileys reports messages recovered after a short disconnection as
    // history. Keep recent catch-up messages in the semi-automatic flow; old
    // history still requires an explicit period request.
    const boundary = historical ? await this.historyBoundary(scope) : null;
    const catchup = historical && this.recentHistory(scope, message, this.now(), boundary);
    const doc = { _id, ...scope, ...metadata, historical, catchup, ...(boundary ? { historyResumeAt: boundary } : {}), contentTooLarge, ...(taskExcluded ? { taskExcluded: true } : {}), payload: this.vault.seal({ text: contentTooLarge ? '' : String(content), raw: taskExcluded ? null : raw }, _id), queued: taskExcluded, receivedAt: this.now() };
    const inserted = await this.col('messages').updateOne({ _id, ...scope }, { $setOnInsert: doc }, { upsert: true });
    if (!inserted.upsertedCount && message.source === 'baileys' && message.observedJid === message.jid) {
      await this.col('messages').updateOne({ _id, ...scope, jid: message.jid, id: message.id,
        fromMe: !!message.fromMe, source: { $exists: false }, chatIdentityHold: { $exists: false },
        baileysKeyVerifiedAt: { $exists: false } }, { $set: { baileysKeyVerifiedAt: this.now() } });
    }
    if (taskExcluded) {
      if (!inserted.upsertedCount) await this.col('messages').updateOne({ _id, ...scope }, { $set: { queued: true, taskExcluded: true } });
      return { id: _id, archived: true, tasksExcluded: true };
    }
    if (!inserted.upsertedCount) {
      // A history import can precede the live notification for the same WhatsApp ID.
      // Promote archived-only evidence before treating the notification as a replay.
      if (!historical) await this.col('messages').updateOne(
        { _id, ...scope, historical: true, catchup: { $ne: true }, taskExcluded: { $ne: true } },
        { $set: { historical: false, queued: false } }
      );
      const previous = await this.col('messages').findOne({ _id, ...scope });
      const hold = previous?.chatIdentityHold;
      const recoverHeldOrigin = hold?.reason === 'duplicate_whatsapp_identity' && !!hold.incident;
      if (message.source === 'baileys' && browserEvidence.has(previous?.source) &&
          !previous.taskExcluded && (!hold || recoverHeldOrigin)) {
        const payload = this.vault.open(previous.payload, _id);
        const auditCopy = recoverHeldOrigin ? {
          identityRecoveredFrom: { hold, source: previous.source, observedJid: previous.observedJid,
            sourceKey: previous.sourceKey, at: previous.at, payload: previous.payload },
        } : {};
        const holdGuard = hold ? { 'chatIdentityHold.incident': hold.incident } : { chatIdentityHold: { $exists: false } };
        const confirmed = await this.col('messages').updateOne(
          { _id, ...scope, jid: message.jid, id: message.id, fromMe: !!message.fromMe, source: previous.source,
            taskExcluded: { $ne: true }, ...holdGuard, payload: previous.payload },
          { $set: { source: 'baileys', observedJid: message.jid, at: message.at, audio: message.audio || null,
            payload: this.vault.seal({ ...payload, text: contentTooLarge ? '' : String(content), raw }, _id),
            contentTooLarge, queued: false, baileysReceivedAt: this.now(), ...auditCopy },
            $unset: { chatIdentityHold: '', sourceKey: '' } });
        if (confirmed.modifiedCount) {
          await this.enqueueMessage(scope, { ...previous, ...message }, 0);
          await this.col('messages').updateOne({ _id, ...scope }, { $set: { queued: true } });
          if (recoverHeldOrigin) await this.audit(scope, 'chat_identity_confirmed_by_baileys', _id);
          return { id: _id, recovered: true, reconciled: true };
        }
      }
      if (await this.hydrateAudioReplay(scope, previous, message, boundary)) return { id: _id, recovered: true, audioRecovered: true };
      if (previous?.queued) return { id: _id, duplicate: true };
      await this.enqueueMessage(scope, previous || doc, config.inactivityMs);
      await this.col('messages').updateOne({ _id, ...scope }, { $set: { queued: true } });
      return { id: _id, recovered: true };
    }
    await this.enqueueMessage(scope, { ...message, historical, catchup }, config.inactivityMs);
    await this.col('messages').updateOne({ _id, ...scope }, { $set: { queued: true } });
    return { id: _id };
  }
  async enqueueMessage(scope, message, delay) {
    if (await this.excludedChat(scope, message)) return;
    if (this.liveEvidence(scope, message, await this.historyBoundary(scope))) await this.enqueueLiveBatch(scope, message.jid, delay);
    if (!message.historical) return;
    const requests = await this.col('history_requests').find({ ...scope, 'dates.start': { $lte: message.at }, 'dates.end': { $gt: message.at }, expiresAt: { $gt: this.now() } }).toArray();
    for (const request of requests) await this.enqueue(scope, message.jid, 1000, request.dates);
  }
  async enqueueLiveBatch(scope, jid, delay) {
    const _id = scopedId(scope, 'job', jid, 'live');
    const now = this.now(), deadline = new Date(+now + delay);
    const processing = { $eq: ['$state', 'processing'] };
    const pending = { $eq: ['$state', 'pending'] };
    // The first arrival fixes the deadline. While a worker owns this chat, new
    // arrivals reserve one more pass without cancelling the current snapshot.
    const batchReadyAt = { $cond: [pending, { $min: [{ $ifNull: ['$batchReadyAt', deadline] }, deadline] }, deadline] };
    await this.col('jobs').updateOne({ _id, ...scope }, [{ $set: {
      jid: { $literal: jid }, dates: null, createdAt: { $ifNull: ['$createdAt', now] },
      state: { $cond: [processing, 'processing', 'pending'] },
      generation: { $ifNull: ['$generation', 1] },
      attempts: { $cond: [{ $in: ['$state', ['processing', 'pending']] }, '$attempts', 0] },
      dueAt: { $cond: [processing, '$dueAt', { $cond: [pending, { $min: ['$dueAt', deadline] }, deadline] }] },
      batchReadyAt: { $cond: [processing, '$batchReadyAt', batchReadyAt] },
      nextBatchAt: { $cond: [processing, { $ifNull: ['$nextBatchAt', deadline] }, '$$REMOVE'] },
      desktopAudioReplay: { $cond: [processing, '$desktopAudioReplay', '$$REMOVE'] },
    } }], { upsert: true });
  }
  async enqueue(scope, jid, delay = 0, dates = null) {
    if (await this.excludedChat(scope, { jid })) return null;
    const _id = scopedId(scope, 'job', jid, dates ? [dates.start.toISOString(), dates.end.toISOString()] : 'live');
    await this.col('jobs').updateOne({ _id, ...scope }, {
      $set: { jid, dates, state: 'pending', dueAt: new Date(+this.now() + delay), attempts: 0 },
      $inc: { generation: 1 }, $setOnInsert: { createdAt: this.now() }, $unset: { batchReadyAt: '', nextBatchAt: '' },
    }, { upsert: true });
    return _id;
  }
  async history(scope, from, to) {
    const dates = range(from, to);
    await this.col('history_requests').updateOne({ _id: scopedId(scope, 'history', dates.start.toISOString(), dates.end.toISOString()), ...scope }, { $set: { dates, updatedAt: this.now(), expiresAt: new Date(+this.now() + 30 * 86400000) } }, { upsert: true });
    // Asisto's MongoDB pool uses Stable API v1 with apiStrict:true.
    // distinct is unavailable there; aggregate preserves the scoped grouping.
    const chats = await this.col('messages').aggregate([
      { $match: { ...scope, at: { $gte: dates.start, $lt: dates.end } } },
      { $group: { _id: '$jid', messages: { $sum: 1 } } },
    ]).toArray();
    const eligibleChats = [];
    for (const chat of chats) if (!await this.excludedChat(scope, { jid: chat._id })) eligibleChats.push(chat);
    const jids = eligibleChats.map(chat => chat._id);
    for (const jid of jids) await this.enqueue(scope, jid, 0, dates);
    await this.audit(scope, 'history_requested', `${dates.start.toISOString()}/${dates.end.toISOString()}`);
    return { conversations: jids.length, messages: eligibleChats.reduce((n, chat) => n + chat.messages, 0), source: 'locally_synced_messages', completeHistoryGuaranteed: false };
  }
  async historyStatus(scope, from, to) {
    const dates = range(from, to);
    const rows = await this.col('jobs').aggregate([
      { $match: { ...scope, 'dates.start': dates.start, 'dates.end': dates.end } },
      { $group: { _id: { state: '$state', error: '$error' }, count: { $sum: 1 } } },
    ]).toArray();
    const result = { pending: 0, processing: 0, done: 0, failed: 0, retrying: 0, errors: [] };
    for (const row of rows) {
      if (Object.hasOwn(result, row._id.state) && typeof result[row._id.state] === 'number') result[row._id.state] += row.count;
      if (row._id.error && ['pending', 'failed'].includes(row._id.state)) result.errors.push(row._id.error);
      if (row._id.error && row._id.state === 'pending') result.retrying += row.count;
    }
    result.errors = [...new Set(result.errors)];
    const lease = await this.col('leases').findOne({ ...scope, source: 'desktop', until: { $gt: this.now() } });
    result.syncPending = lease?.queuedMessages ?? null;
    return result;
  }
  async resumeDesktopAudio(scope, check) {
    if (!this.allowPaidTranscription || !this.transcribe) return false;
    const pendingReplay = {
      ...scope, state: 'done', awaitingDesktopAudio: true, dates: null,
      generatedRepairOnly: { $ne: true }, reviewMessageIds: { $exists: false },
    };
    const jobs = await this.col('jobs').find(pendingReplay, { projection: { jid: 1, generation: 1 } })
      .sort({ completedAt: 1 }).limit(8).toArray();
    for (const job of jobs) {
      if (job._id !== scopedId(scope, 'job', job.jid, 'live') || await this.excludedChat(scope, { jid: job.jid })) continue;
      await check();
      const now = this.now();
      const queued = await this.col('jobs').updateOne({ _id: job._id, generation: job.generation, ...pendingReplay }, {
        $set: { state: 'pending', attempts: 0, dueAt: now, batchReadyAt: now, desktopAudioReplay: true },
        $inc: { generation: 1 },
        $unset: { awaitingDesktopAudio: '', completedAt: '', error: '', nextBatchAt: '' },
      });
      if (queued.modifiedCount) return true;
    }
    return false;
  }
  async repairQueue(owner = {}) {
    const rows = await this.col('messages').find({ ...owner, queued: false }).limit(100).toArray();
    for (const row of rows) {
      const scope = { tenantId: row.tenantId, userId: row.userId };
      if (row.audioRecoveredAt && !await this.excludedChat(scope, row) && this.liveEvidence(scope, row, row.historical ? await this.historyBoundary(scope) : null))
        await this.retryRecoveredLocalAudio(scope, row);
      await this.enqueueMessage(scope, row, (await this.config(scope)).inactivityMs);
      await this.col('messages').updateOne({ _id: row._id, ...scope }, { $set: { queued: true } });
    }
  }
  async repairGrouping(scope) {
    const draft = await this.col('drafts').findOne({ ...scope, groupingVersion: { $ne: GROUPING_VERSION }, state: { $nin: ['merged', 'ignored'] }, 'hubspot.state': { $nin: ['saved', 'sending', 'uncertain'] } }, { sort: { updatedAt: 1 }, projection: { jid: 1 } });
    if (!draft) return false;
    await this.enqueue(scope, draft.jid, 0);
    return true;
  }
  async repairUnassigned(scope) {
    const config = await this.config(scope);
    const boundary = await this.historyBoundary(scope);
    const scanned = await this.col('messages').find({ ...scope, $or: [{ historical: false }, { catchup: true }], assignmentRecoveryV1: { $ne: true }, receivedAt: { $lte: new Date(+this.now() - config.inactivityMs) } }, { projection: { jid: 1, name: 1, at: 1, receivedAt: 1, historical: 1, catchup: 1, historyResumeAt: 1 } }).sort({ at: -1 }).limit(100).toArray();
    const invalid = scanned.filter(row => !this.liveEvidence(scope, row, boundary));
    if (invalid.length) await this.col('messages').updateMany({ ...scope, _id: { $in: invalid.map(row => row._id) } }, { $set: { assignmentRecoveryV1: true, catchup: false } });
    const candidates = scanned.filter(row => this.liveEvidence(scope, row, boundary));
    if (!candidates.length) return false;
    const candidateIds = candidates.map(row => row._id);
    const drafts = await this.col('drafts').find({ ...scope, state: { $ne: 'merged' }, messageIds: { $in: candidateIds } }, { projection: { messageIds: 1 } }).toArray();
    const assigned = new Set(drafts.flatMap(row => row.messageIds || []));
    const checked = candidates.filter(message => assigned.has(message._id) || excluded(message, config)).map(row => row._id);
    if (checked.length) await this.col('messages').updateMany({ ...scope, _id: { $in: checked } }, { $set: { assignmentRecoveryV1: true } });
    const row = candidates.find(message => !assigned.has(message._id) && !excluded(message, config));
    if (!row) return false;
    const start = new Date(row.at); start.setUTCHours(0, 0, 0, 0);
    const end = new Date(+start + 86400000);
    await this.enqueue(scope, row.jid, 0);
    // Schedule each orphan only once. Failed jobs retain their bounded retry
    // policy rather than being reset on every desktop heartbeat.
    await this.col('messages').updateMany({ ...scope, jid: row.jid, at: { $gte: start, $lt: end } }, { $set: { assignmentRecoveryV1: true } });
    return true;
  }
  async repairTitle(scope) {
    if (!this.titleAnalyzer) return false;
    const row = await this.col('drafts').findOne({ ...scope, chatIdentityHold: { $exists: false }, analyzerVersion: { $ne: ANALYZER_VERSION }, state: { $nin: ['merged', 'ignored'] }, 'hubspot.state': { $ne: 'saved' } }, { sort: { updatedAt: 1 } });
    return this.summarizeDraft(scope, row);
  }
  async summarizeDraft(scope, selected) {
    if (!this.titleAnalyzer) return false;
    const row = typeof selected === 'string'
      ? await this.col('drafts').findOne({ _id: text(selected, 64), ...scope, state: { $nin: ['merged', 'ignored'] }, 'hubspot.state': { $ne: 'saved' } })
      : selected;
    if (!row || row.hubspot?.ticketId || ['saved','sending','uncertain'].includes(row.hubspot?.state)) return false;
    if (!(await this.filterDraftChat(scope, [row])).length) return false;
    if (excluded({ jid: row.jid }, await this.config(scope))) return false;
    const fields = this.vault.open(row.fields, row._id), source = this.vault.open(row.source, row._id + ':source');
    const generatedOnly = taskGrouping.enabled(scope.tenantId) ? require('./task_assessment').repairable(row) : row.events?.every(event => ['generated', 'source_changed', 'tasks_merged'].includes(event.action)) === true;
    // Older drafts can contain the raw transcript with small differences from
    // source.description (for example a heading or a truncated final line).
    // Detect the transcript itself instead of requiring byte-for-byte equality.
    const description = String(fields.description || '');
    const transcriptLines = description.split('\n').filter(line => /^\d{4}-\d{2}-\d{2}T\S+\s+(?:Contacto|Operador|CLIENTE|OPERADOR):/i.test(line.trim()));
    const copiedConversation = transcriptLines.length >= 2 || (transcriptLines.length === 1 && transcriptLines[0].length >= description.trim().length * 0.75);
    // Opening a current summary is a read, not another billable AI analysis.
    // Changed sources are summarized by refreshChangedDraft with their own hash.
    if (row.analyzerVersion === ANALYZER_VERSION && (!copiedConversation || fields.assessment?.source === 'conversation_evidence')) return false;
    if (!generatedOnly) {
      await this.col('drafts').updateOne({ _id: row._id, ...scope, revision: row.revision }, { $set: { analyzerVersion: ANALYZER_VERSION, titleUpgradeSkipped: 'human_edited', updatedAt: this.now() } });
      return true;
    }
    const messages = await this.col('messages').find({ ...scope, _id: { $in: row.messageIds || [] } }).sort({ at: 1, _id: 1 }).limit(500).toArray();
    const decoded = messages.map(message => ({ ...message, text: this.vault.open(message.payload, message._id).text || '' })).filter(message => message.text.trim());
    if (!decoded.length) return false;
    const title = await this.titleAnalyzer.run(decoded, { ...scope, jid: row.jid, draftId: row._id });
    if (generatedOnly) { fields.subject = title.subject; source.subject = title.subject; }
    if (generatedOnly && title.status) { fields.status = title.status; source.status = title.status; }
    fields.description = title.description || fields.description;
    const updated = await this.col('drafts').updateOne({ _id: row._id, ...scope, revision: row.revision }, { $set: { fields: this.vault.seal(fields, row._id), source: this.vault.seal(source, row._id + ':source'), analyzerVersion: ANALYZER_VERSION, updatedAt: this.now() }, $inc: { revision: 1 }, $push: { events: { action: copiedConversation ? 'description_summarized_ai' : 'title_regenerated_ai', at: this.now() } } });
    if (!updated.matchedCount) return false;
    await this.db.collection('ai_token_usage_log').insertOne({ ...scope, conversationId: row.jid, waId: row.jid, kind: 'message', provider: 'openai', model: title.model, inputTokens: title.inputTokens, outputTokens: title.outputTokens, totalTokens: title.totalTokens || title.inputTokens + title.outputTokens, channelType: 'whatsapp_tasks', meta: { usageType: 'whatsapp_task_summary', source: 'support_task_summary_repair' }, createdAt: this.now() });
    return true;
  }
  async refreshChangedDraft(scope, id) {
    if (!this.titleAnalyzer) return false;
    const row = await this.col('drafts').findOne({ _id: text(id, 64), ...scope, state: { $nin: ['merged', 'ignored'] }, $or: [{ sourceChanged: true }, { reconciliationRequired: true }] });
    if (!row?.messageIds?.length) return false;
    if (!(await this.filterDraftChat(scope, [row])).length) return false;
    if (excluded({ jid: row.jid }, await this.config(scope))) return false;
    const messageHash = hash(row.messageIds);
    if (row.sourceSuggestionMessageHash === messageHash) return false;
    const messages = await this.col('messages').find({ ...scope, _id: { $in: row.messageIds } }).sort({ at: 1, _id: 1 }).limit(500).toArray();
    const decoded = messages.map(message => ({ ...message, text: this.vault.open(message.payload, message._id).text || '' })).filter(message => message.text.trim());
    if (!decoded.length) return false;
    const title = await this.titleAnalyzer.run(decoded, { ...scope, jid: row.jid, draftId: row._id });
    const source = this.vault.open(row.source, row._id + ':source'); source.subject = title.subject; source.summaryDescription = title.description;
    const updated = await this.col('drafts').updateOne({ _id: row._id, ...scope, revision: row.revision }, { $set: { source: this.vault.seal(source, row._id + ':source'), sourceSuggestionMessageHash: messageHash, updatedAt: this.now() }, $inc: { revision: 1 }, $push: { events: { action: 'changed_source_summarized_ai', at: this.now() } } });
    if (!updated.matchedCount) return false;
    await this.db.collection('ai_token_usage_log').insertOne({ ...scope, conversationId: row.jid, waId: row.jid, kind: 'message', provider: 'openai', model: title.model, inputTokens: title.inputTokens, outputTokens: title.outputTokens, totalTokens: title.totalTokens || title.inputTokens + title.outputTokens, channelType: 'whatsapp_tasks', meta: { usageType: 'whatsapp_task_summary', source: 'extension_changed_source' }, createdAt: this.now() });
    return true;
  }
  async runOne(assertOwner = async () => {}, owner = {}) {
    const claim = crypto.randomUUID();
    const job = await this.col('jobs').findOneAndUpdate({ ...owner, $or: [
      { state: 'pending', dueAt: { $lte: this.now() } },
      { state: 'processing', leaseUntil: { $lte: this.now() } },
    ] }, { $set: { state: 'processing', claim, leaseUntil: new Date(+this.now() + 120000) }, $inc: { attempts: 1 } }, { sort: { dueAt: 1 }, returnDocument: 'after' });
    if (!job) return false;
    const scope = { tenantId: job.tenantId, userId: job.userId };
    const filter = { ...scope, _id: job._id, claim, generation: job.generation, state: 'processing' };
    const check = async () => {
      await assertOwner();
      const r = await this.col('jobs').updateOne({ ...filter, state: 'processing', leaseUntil: { $gt: this.now() } }, { $set: { leaseUntil: new Date(+this.now() + 120000) } });
      if (!r.matchedCount) fail('job_lease_lost', 409);
    };
    // Decide completion and handoff in one write, including arrivals between
    // the final lease check and this update. An expired or replaced claim cannot finish.
    const finish = async (state, dueAt, error = null, awaitingDesktopAudio = false) => {
      const followup = { $ne: [{ $ifNull: ['$nextBatchAt', null] }, null] };
      await this.col('jobs').updateOne(filter, [{ $set: {
        state: { $cond: [followup, 'pending', state] },
        dueAt: { $ifNull: ['$nextBatchAt', dueAt] },
        batchReadyAt: { $ifNull: ['$nextBatchAt', '$batchReadyAt'] },
        attempts: { $cond: [followup, 0, error || state === 'done' ? '$attempts' : 0] },
        completedAt: state === 'done' ? { $cond: [followup, '$$REMOVE', this.now()] } : '$$REMOVE',
        error: error ? { $literal: error } : '$$REMOVE', nextBatchAt: '$$REMOVE',
        ...(state === 'done' ? {
          awaitingDesktopAudio: { $cond: [followup, '$awaitingDesktopAudio', awaitingDesktopAudio ? true : '$$REMOVE'] },
          desktopAudioReplay: '$$REMOVE',
        } : {}),
      } }]);
    };
    try {
      const analysis = { awaitingDesktopAudio: false };
      const deferredUntil = await this.process(scope, job, check, analysis);
      await check();
      if (deferredUntil instanceof Date) await finish('pending', deferredUntil);
      else await finish('done', job.dueAt, null, analysis.awaitingDesktopAudio);
    } catch (error) {
      const code = error.code || 'processing_failed';
      await finish(job.attempts >= MAX_TASK_ATTEMPTS ? 'failed' : 'pending', new Date(+this.now() + 30000 * job.attempts), code);
      await this.audit(scope, 'processing_failed', job._id, code);
    }
    return true;
  }
  async recoverPastBlockedAudio(scope, job, eligible, blocked, check) {
    // A short exchange must wait for its audio. An older unavailable recording
    // can stay retryable while a later batch with complete evidence is reviewed.
    const start = +eligible.at(-1).at - 86400000;
    if (+blocked.at >= start) return;
    const drafts = await this.col('drafts').find({ ...scope, jid: job.jid, state: { $ne: 'merged' } }, {
      projection: { messageIds: 1, state: 1, 'hubspot.state': 1, 'hubspot.ticketId': 1 },
    }).toArray();
    const owned = new Set(drafts.flatMap(draft => draft.messageIds));
    const recent = eligible.filter(message => +message.at >= start && !owned.has(message._id));
    if (!recent.length) return;
    // Keep earlier open objectives in the grouping input even across days.
    const open = drafts.filter(draft => draft.state !== 'ignored' && !draft.hubspot?.ticketId &&
      !['saved', 'sending', 'uncertain'].includes(draft.hubspot?.state));
    const ids = new Set(open.flatMap(draft => draft.messageIds));
    if (ids.has(blocked._id)) return;
    for (const row of recent) ids.add(row._id);
    await check();
    await this.process(scope, { ...job, reviewMessageIds: [...ids], batchReadyAt: this.now() }, check);
  }
  async process(scope, job, check, analysis = {}) {
    const { ObjectId } = require('mongodb');
    const actor = ObjectId.isValid(scope.userId) ? await this.db.collection('users').findOne({ _id: new ObjectId(scope.userId), tenantId: scope.tenantId, isLocked: { $ne: true } }) : null;
    if (!actor || !['user', 'admin', 'superadmin'].includes(actor.role) || (actor.role !== 'superadmin' && Array.isArray(actor.allowedPages) && !actor.allowedPages.includes('support'))) fail('access_revoked', 403);
    const config = await this.config(scope);
    const whatsappContact = await this.col('contacts').findOne({ _id: scopedId(scope, 'contact', job.jid), ...scope });
    const boundary = await this.historyBoundary(scope);
    const rows = (await this.col('messages').find({ ...scope, jid: job.jid }).sort({ at: 1, _id: 1 }).limit(5001).toArray()).map(row => ({ ...row, name: whatsappContact?.name || row.name }));
    if (rows.length > 5000) fail('conversation_requires_pagination', 422);
    const reviewIds = job.reviewMessageIds ? new Set(job.reviewMessageIds) : null;
    const eligible = await this.filterChatEvidence(scope, rows.filter(m => !excluded(m, config) &&
      (reviewIds ? reviewIds.has(m._id) : job.dates ? m.at >= job.dates.start && m.at < job.dates.end : this.liveEvidence(scope, m, boundary))));
    // A queued job can become due before the last received message has settled.
    // Keep it pending instead of silently completing without creating a draft.
    if (!job.dates && eligible.length) {
      const readyAt = job.batchReadyAt ? +job.batchReadyAt : Math.max(...eligible.map(row => +new Date(row.receivedAt) || 0)) + config.inactivityMs;
      if (readyAt > +this.now()) return new Date(readyAt);
    }
    const decoded = [];
    // Group on the actual text, including cached audio transcriptions.
    for (const row of eligible) {
      await check();
      const payload = this.vault.open(row.payload, row._id);
      if (row.audio && !payload.transcribed) {
        try {
          await this.transcribeMessage(scope, row, payload, { jid: job.jid, conversationId: job._id }, check);
        } catch (error) {
          // Keep the failed recording available for retry, but analyze the readable messages.
          if (error.code === 'desktop_audio_required') analysis.awaitingDesktopAudio = true;
          const localWaitExpired = error.code === 'local_transcription_pending' && job.attempts >= MAX_TASK_ATTEMPTS;
          if (AUDIO_WITHOUT_TEXT.has(error.code) || localWaitExpired) continue;
          if (!job.dates && !job.reviewMessageIds && !job.generatedRepairOnly) {
            await check();
            await this.recoverPastBlockedAudio(scope, job, eligible, row, check);
          }
          throw error;
        }
      }
      decoded.push({ ...row, text: payload.text });
    }
    // Human dismissals remain authoritative across regrouping and analyzer
    // upgrades. Keep their evidence owned so recovery cannot create it again.
    const dismissed = await this.col('drafts').find({ ...scope, jid: job.jid, state: { $ne: 'merged' }, 'events.action': 'dismissed_from_extension' }).toArray();
    for (const row of dismissed) {
      if (job.generatedRepairOnly) continue;
      if (row.state === 'ignored' || row.hubspot?.ticketId) continue;
      const lastDismissal = row.events.findLastIndex(event => event.action === 'dismissed_from_extension');
      if (row.events.slice(lastDismissal + 1).some(event => event.by)) continue;
      await this.col('drafts').updateOne({ _id: row._id, ...scope, revision: row.revision, 'hubspot.state': { $nin: ['sending', 'uncertain', 'saved'] } }, { $set: { state: 'ignored', sourceChanged: false, reconciliationRequired: false, updatedAt: this.now() }, $inc: { revision: 1 }, $push: { events: { action: 'dismissal_restored', at: this.now() } } });
    }
    const dismissedIds = new Set(dismissed.filter(row => !row.hubspot?.ticketId && !row.events.slice(row.events.findLastIndex(event => event.action === 'dismissed_from_extension') + 1).some(event => event.by)).flatMap(row => row.messageIds || []));
    // Already registered evidence is immutable in automatic detection. Exclude
    // it BEFORE grouping, not only afterwards: old tickets must not dominate or
    // invalidate the analysis of a new request. Manual assignment is separate.
    const registered = taskGrouping.enabled(scope.tenantId) ? await this.col('drafts').find({ ...scope, jid: job.jid, state: { $ne: 'merged' }, $or: [{ 'hubspot.ticketId': { $exists: true, $nin: ['', null] } }, { 'hubspot.state': 'saved' }] }).toArray() : [];
    const registeredIds = new Set(registered.flatMap(row => row.messageIds || []));
    const repairProtected = job.generatedRepairOnly ? (await this.col('drafts').find({ ...scope, jid: job.jid, state: { $ne: 'merged' } }).toArray()).filter(row => !require('./task_assessment').repairable(row)) : [];
    const repairProtectedIds = new Set(repairProtected.flatMap(row => row.messageIds || []));
    const groupingMessages = decoded.filter(message => !dismissedIds.has(message._id) && !registeredIds.has(message._id) && !repairProtectedIds.has(message._id));
    const followupCandidates = new Map();
    let detectedGroups;
    if (groupingMessages.length && taskGrouping.enabled(scope.tenantId) && this.titleAnalyzer?.group) {
      const latestAt = +groupingMessages.at(-1).at;
      const previousTickets = await this.filterDraftChat(scope, registered);
      const savedContext = job.generatedRepairOnly || groupingMessages.length > 495 || groupingMessages.reduce((n, m) => n + m.text.length, 0) > 80000
        ? []
        : previousTickets.filter(row => row.hubspot?.state === 'saved' && row.hubspot.ticketId && Math.abs(latestAt - +new Date(row.hubspot.savedAt)) <= 7 * 86400000)
          .sort((a, b) => +new Date(b.hubspot.savedAt) - +new Date(a.hubspot.savedAt)).slice(0, 5)
          .map(row => {
            const fields = this.vault.open(row.fields, row._id);
            return { _id: 'saved-context:' + row._id, at: row.hubspot.savedAt, fromMe: true, savedDraftId: row._id, text: (fields.subject + ': ' + fields.description).slice(0, 1000) };
          });
      const groupingInput = [...groupingMessages, ...savedContext];
      const key = hash([taskGrouping.VERSION, ...groupingInput.map(m => [m._id, m.text, m.at, m.fromMe])]);
      const cached = job.generatedRepairOnly ? null : whatsappContact?.taskGrouping;
      const signatures = groupingMessages.map(m => hash([m._id, m.text, m.at, m.fromMe]));
      let groups = cached?.key === key ? cached.groups : null;
      if (!groups) {
        await check();
        const prior = await this.col('drafts').find({ ...scope, jid: job.jid, state: { $nin: ['merged', 'ignored'] } }).toArray();
        const summaries = prior.map(row => { const fields = this.vault.open(row.fields, row._id); return { messageIds: row.messageIds || [], text: `${fields.subject || ''}: ${fields.description || ''}`.slice(0, 1000) }; });
        const units = savedContext.length ? null : taskGrouping.incrementalInput(groupingMessages, cached, signatures, summaries);
        const input = units || groupingInput;
        let result, groupingCorrection;
        for (let attempt = 0; attempt < 2; attempt++) {
          await check();
          result = await this.titleAnalyzer.group(input, { ...scope, jid: job.jid, jobId: job._id, groupingCorrection });
          await this.db.collection('ai_token_usage_log').insertOne({ ...scope, conversationId: job.jid, waId: job.jid, kind: 'message', provider: 'openai', model: result.model, inputTokens: result.inputTokens, outputTokens: result.outputTokens, totalTokens: result.totalTokens || result.inputTokens + result.outputTokens, channelType: 'whatsapp_tasks', meta: { usageType: 'whatsapp_task_summary', source: 'support_task_grouping', formatCorrection: attempt > 0 }, createdAt: this.now() });
          try { taskGrouping.validateGroups(result.groups, input); break; }
          catch (error) {
            if (error.code !== 'task_grouping_invalid' || attempt === 1) throw error;
            const indices = Array.isArray(result.groups) ? result.groups.filter(Array.isArray).flat() : [];
            const seen = new Set(indices);
            const missing = input.map((_, i) => i).filter(i => !seen.has(i));
            groupingCorrection = `Índices omitidos: ${missing.join(',') || 'ninguno'}. Revisá también índices repetidos, fuera de rango o grupos vacíos.`;
          }
        }
        groups = units ? result.groups.map(group => group.flatMap(i => units[i].indices).sort((a,b) => a-b)) : result.groups;
        taskGrouping.validateGroups(groups, groupingInput);
        await check();
        await this.col('contacts').updateOne({ _id: scopedId(scope, 'contact', job.jid), ...scope }, { $set: { taskGrouping: { version: taskGrouping.VERSION, key, groups, signatures } }, $setOnInsert: { jid: job.jid, name: groupingMessages.find(m => !m.fromMe && m.name)?.name || '' } }, { upsert: true });
      }
      detectedGroups = taskGrouping.validateGroups(groups, groupingInput).map(group => {
        const candidates = group.filter(message => message.savedDraftId).map(message => message.savedDraftId);
        const evidence = group.filter(message => !message.savedDraftId);
        if (candidates.length) for (const message of evidence) followupCandidates.set(message._id, candidates);
        return evidence;
      }).filter(group => group.length);
    } else detectedGroups = groupTasks(groupingMessages, config.inactivityMs);
    const summaries = new Map();
    const summarize = async group => {
      let title, error;
      try { title = await this.titleAnalyzer.run(group, { ...scope, jid: job.jid, jobId: job._id }); } catch (e) { error = e; }
      const usage = title || error?.usage;
      if (usage) await this.db.collection('ai_token_usage_log').insertOne({ ...scope, conversationId: job.jid, waId: job.jid, kind: 'message', provider: 'openai', model: usage.model, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, totalTokens: usage.totalTokens || usage.inputTokens + usage.outputTokens, channelType: 'whatsapp_tasks', meta: { usageType: 'whatsapp_task_summary', source: 'support_task_summary', ...(error ? { rejected: true } : {}) }, createdAt: this.now() });
      if (error) throw error;
      return title;
    };
    // Validate every proposed replacement before changing any old membership.
    // A later contradictory summary must not leave half a repartition applied.
    if (job.generatedRepairOnly && this.titleAnalyzer) for (const group of detectedGroups) {
      if (require('./task_assessment').contextOnly(group) || group.every(taskGrouping.automaticNotice)) continue;
      await check();
      summaries.set(hash(group.map(m => m._id)), await summarize(group));
    }
    for (const detectedGroup of detectedGroups) {
      let group = detectedGroup.filter(message => !dismissedIds.has(message._id));
      if (!group.length) continue;
      await check();
      let ids = group.map(m => m._id);
      if (group.some(m => m.contentTooLarge)) fail('message_too_large', 422);
      if (ids.length > 500 || group.reduce((n, m) => n + m.text.length, 0) > 100000) fail('conversation_window_too_large', 422);
      let existing = await this.col('drafts').find({ ...scope, jid: job.jid, state: { $ne: 'merged' }, messageIds: { $in: ids } }).sort({ createdAt: 1, _id: 1 }).toArray();
      // A model suggestion is not authorization to modify an existing ticket.
      // Keep saved evidence immutable; only explicit user assignment may update it.
      if (taskGrouping.enabled(scope.tenantId)) {
        if (existing.some(row => ['sending', 'uncertain'].includes(row.hubspot?.state))) fail('hubspot_delivery_in_progress', 409);
        const protectedRows = existing.filter(row => row.hubspot?.ticketId || row.hubspot?.state === 'saved');
        const protectedIds = new Set(protectedRows.flatMap(row => row.messageIds || []));
        group = group.filter(message => !protectedIds.has(message._id));
        ids = group.map(message => message._id);
        if (!ids.length) continue;
        existing = existing.filter(row => !protectedRows.includes(row) && row.messageIds.some(id => ids.includes(id)));
      }
      const active = await this.filterDraftChat(scope, existing);
      const activeIds = new Set(active.map(row => row._id));
      const heldDraftIds = new Set(existing.filter(row => !activeIds.has(row._id)).map(row => row._id));
      existing = active;
      // Replaying already saved evidence is not a new follow-up, even if
      // grouping now spans several tickets or an analyzer version changed.
      const savedIds = new Set(existing.filter(row => row.hubspot?.state === 'saved').flatMap(row => row.messageIds || []));
      if (ids.every(id => savedIds.has(id))) continue;
      if (existing.length === 1 && existing[0].hubspot?.state === 'saved' && existing[0].hubspot.savedAt && !group.some(message => !savedIds.has(message._id) && +new Date(message.receivedAt) > +new Date(existing[0].hubspot.savedAt))) continue;
      const ownedIds = new Set(existing.flatMap(row => row.messageIds || []));
      if (savedIds.size && ids.every(id => ownedIds.has(id))) continue;
      if (existing.some(row => ['sending', 'uncertain'].includes(row.hubspot?.state))) fail('hubspot_delivery_in_progress', 409);
      const untouched = row => taskGrouping.enabled(scope.tenantId) ? require('./task_assessment').repairable(row) : !row.hubspot?.ticketId && row.events?.every(event => !event.by && ['generated', 'source_changed', 'tasks_merged', 'changed_source_summarized_ai', 'history_import_archived'].includes(event.action)) === true;
      const splittingLegacy = existing.length === 1 && (job.generatedRepairOnly || existing[0].groupingVersion !== GROUPING_VERSION) && untouched(existing[0]) && existing[0].messageIds.some(id => !ids.includes(id));
      // A narrower historical request must not shrink a consolidated task.
      if (!job.generatedRepairOnly && !splittingLegacy && existing.length === 1 && existing[0].analyzerVersion === ANALYZER_VERSION && existing[0].groupingVersion === GROUPING_VERSION && ids.every(id => existing[0].messageIds.includes(id)) && !(taskGrouping.enabled(scope.tenantId) && untouched(existing[0]) && existing[0].state !== 'ignored' && group.every(taskGrouping.automaticNotice))) continue;
      // A regrouped conversation can contain a new fragment while the existing
      // draft still owns older context. Analyze the union instead of discarding
      // that context or leaving a stale title in the extension.
      if (!splittingLegacy && existing.length === 1 && existing[0].messageIds.some(id => !ids.includes(id))) {
        ids = [...new Set([...existing[0].messageIds, ...ids])];
        const wanted = new Set(ids); group = decoded.filter(message => wanted.has(message._id));
      }
      if (ids.length > 500 || group.reduce((n, m) => n + m.text.length, 0) > 100000) fail('conversation_window_too_large', 422);
      const fingerprint = hash(ids);
      let edited = existing.filter(row => !untouched(row));
      const suggestedFollowupIds = [...new Set(ids.flatMap(id => followupCandidates.get(id) || []))];
      let candidateDraftIds = [];
      if (edited.length > 1 || (!splittingLegacy && !(job.generatedRepairOnly && existing.every(untouched)) && existing.some(row => row.messageIds.some(id => !ids.includes(id))))) {
        // Ambiguous old ownership must not reopen every task or swallow new
        // evidence. Surface only unassigned messages for review, retaining
        // candidate links and blocking publication until reconciliation.
        const newMessages = group.filter(message => !ownedIds.has(message._id));
        if (!newMessages.length) continue;
        candidateDraftIds = existing.map(row => row._id);
        group = newMessages; ids = group.map(message => message._id);
        existing = []; edited = [];
      }
      if (edited.length === 1) existing.sort((a, b) => Number(b._id === edited[0]._id) - Number(a._id === edited[0]._id));
      const started = Date.now(), result = analyze(group, { strictResolution: taskGrouping.enabled(scope.tenantId) }), evidenceDescription = result.description;
      if (taskGrouping.enabled(scope.tenantId) && (group.every(taskGrouping.automaticNotice) || require('./task_assessment').contextOnly(group))) {
        result.result = 'ignored'; result.reason = 'automatic_notice_only';
      }
      let summaryHash = null;
      if (result.result === 'draft' && this.titleAnalyzer) {
        let title;
        try {
          title = summaries.get(fingerprint) || await summarize(group);
        } catch (error) {
          if (job.generatedRepairOnly || !['task_assessment_invalid', 'task_title_failed'].includes(error.code)) throw error;
          // The grouped evidence remains valid even if the model produced an
          // invalid title or an unsupported resolution. Leave a reviewable draft.
          title = analyze(group, { strictResolution: true });
          title.assessment = { source: 'conversation_evidence', reason: error.code };
        }
        result.subject = title.subject;
        result.description = title.description || result.description;
        if (title.assessment?.source === 'conversation_evidence' || (taskGrouping.enabled(scope.tenantId) && title.status)) {
          result.status = title.status;
          result.assessment = title.assessment;
        }
        summaryHash = fingerprint;
      }
      if (result.description?.length > 100000) fail('conversation_window_too_large', 422);
      const proposedId = job.generatedRepairOnly ? scopedId(scope, 'review-draft', job._id, hash(ids)) : scopedId(scope, 'draft', ids[0]);
      const replacesHeldDraft = !existing.length && heldDraftIds.has(proposedId);
      const _id = existing[0]?._id || (replacesHeldDraft ? scopedId(scope, 'identity-recovered-draft', proposedId) : proposedId);
      const mutableGuard = { chatIdentityHold: { $exists: false }, ...(taskGrouping.enabled(scope.tenantId)
        ? { 'hubspot.ticketId': { $in: [null, ''] }, 'hubspot.state': { $nin: ['saved', 'sending', 'uncertain'] }, ...(job.generatedRepairOnly ? { 'events.by': { $exists: false } } : {}) }
        : { 'hubspot.state': { $nin: ['sending', 'uncertain'] } }) };
      await check();
      await this.col('usage').insertOne({ ...scope, conversationId: job.jid, recordId: _id, fingerprint, model: ANALYZER_VERSION, kind: 'analysis', inputTokens: 0, outputTokens: 0, audioSeconds: 0, processingUnits: group.reduce((n, m) => n + m.text.length, 0), unit: 'characters', costUsd: 0, durationMs: Date.now() - started, result: result.result, at: this.now() });
      const memory = replacesHeldDraft ? null : await this.col('memory').findOne({ ...scope, jid: job.jid });
      const draft = { ...result, messageDate: group[0].at.toISOString(), companyId: memory?.companyId || '', company: memory?.company || '', contactId: memory?.contactId || '', contact: memory?.contact || whatsappContact?.name || group.find(m => !m.fromMe && m.name)?.name || '', identitySource: memory?.source || (memory?.verifiedAt ? 'hubspot' : 'unassigned'), proposedAction: 'review' };
      const sourceDraft = { ...draft, description: evidenceDescription, summaryDescription: result.description };
      if (existing.length) {
        const generatedOnly = untouched(existing[0]);
        const saved = await this.col('drafts').updateOne({ _id, ...scope, revision: existing[0].revision, ...mutableGuard, state: { $ne: 'merged' } }, { $set: { fingerprint, analyzerVersion: ANALYZER_VERSION, groupingVersion: GROUPING_VERSION, messageIds: ids, ...(summaryHash ? { sourceSuggestionMessageHash: summaryHash } : {}), ...(suggestedFollowupIds.length && !existing[0].followupResolution ? { suggestedFollowupIds } : {}), state: generatedOnly ? (result.result === 'ignored' ? 'ignored' : 'pending') : 'needs_review', sourceChanged: !generatedOnly, reconciliationRequired: false, ...(generatedOnly ? { fields: this.vault.seal(draft, _id) } : {}), source: this.vault.seal(sourceDraft, _id + ':source'), updatedAt: this.now() }, $inc: { revision: 1 }, $push: { events: { action: existing.length > 1 ? 'tasks_merged' : 'source_changed', at: this.now() } } });
        if (!saved.matchedCount) fail('revision_conflict', 409);
        for (const duplicate of existing.slice(1)) {
          const merged = await this.col('drafts').updateOne({ _id: duplicate._id, ...scope, revision: duplicate.revision, ...mutableGuard, state: { $ne: 'merged' } }, { $set: { state: 'merged', mergedInto: _id, updatedAt: this.now() }, $inc: { revision: 1 }, $push: { events: { action: 'tasks_merged', into: _id, at: this.now() } } });
          if (!merged.matchedCount) fail('revision_conflict', 409);
          await this.col('drafts').updateOne({ _id, ...scope }, { $addToSet: { mergedDraftIds: duplicate._id } });
        }
      } else {
        await this.col('drafts').updateOne({ _id, ...scope }, { $setOnInsert: { ...scope, jid: job.jid, messageIds: ids, fingerprint: hash(ids), ...(summaryHash ? { sourceSuggestionMessageHash: summaryHash } : {}), ...(candidateDraftIds.length ? { candidateDraftIds, reconciliationRequired: true } : {}), ...(suggestedFollowupIds.length ? { suggestedFollowupIds } : {}), analyzerVersion: ANALYZER_VERSION, groupingVersion: GROUPING_VERSION, state: result.result === 'ignored' ? 'ignored' : 'pending', revision: 1, fields: this.vault.seal(draft, _id), source: this.vault.seal(sourceDraft, _id + ':source'), mode: config.mode, createdAt: this.now(), updatedAt: this.now(), events: [{ action: 'generated', at: this.now() }] } }, { upsert: true });
      }
    }
  }

  async listDrafts(scope, before, view = 'all') {
    if (!['all', 'tasks', 'ignored'].includes(view)) fail('invalid_draft_view');
    const candidates = await this.col('drafts').find({ ...scope, chatIdentityHold: { $exists: false }, state: { $ne: 'merged' }, ...(view === 'tasks' ? { state: { $nin: ['ignored', 'merged'] } } : view === 'ignored' ? { state: 'ignored' } : {}), ...(before ? { _id: { $lt: text(before, 64) } } : {}) }).sort({ _id: -1 }).limit(50).toArray();
    const rows = await this.filterDraftChat(scope, candidates);
    const decoded = rows.map(({ fields, source, ...row }) => ({ ...row, fields: this.vault.open(fields, row._id), source: this.vault.open(source, row._id + ':source') }));
    const missing = [...new Set(decoded.filter(row => !row.fields.contact).map(row => row.jid))];
    if (missing.length) {
      const contacts = await this.col('contacts').find({ ...scope, _id: { $in: missing.map(jid => scopedId(scope, 'contact', jid)) } }).toArray();
      const names = new Map(contacts.map(contact => [contact.jid, contact.name]));
      const messages = await this.col('messages').aggregate([{ $match: { ...scope, jid: { $in: missing.filter(jid => !names.has(jid)) }, fromMe: false, name: { $type: 'string', $ne: '' } } }, { $sort: { at: -1 } }, { $group: { _id: '$jid', name: { $first: '$name' } } }]).toArray();
      for (const row of messages) names.set(row._id, row.name);
      for (const row of decoded) if (!row.fields.contact && names.has(row.jid)) row.fields.contact = names.get(row.jid);
    }
    return decoded;
  }
  async evidence(scope, id) {
    const draft = await this.col('drafts').findOne({ _id: text(id, 64), ...scope });
    if (!draft) fail('not_found', 404);
    await this.assertDraftChat(scope, draft);
    const rows = await this.col('messages').find({ ...scope, _id: { $in: draft.messageIds } }).sort({ at: 1, _id: 1 }).limit(500).toArray();
    return { description: rows.map(row => {
      const payload = this.vault.open(row.payload, row._id);
      return `${row.at.toISOString()} ${row.fromMe ? 'Operador' : 'Contacto'}: ${row.audio && !payload.transcribed ? '[Audio pendiente de transcripción]' : payload.text}`;
    }).join('\n').slice(0, 100000) };
  }
  async assignMessages(scope, input, { requireObservedSource = false } = {}) {
    const jid = text(input.jid, 200);
    if (!validChatJid(jid)) fail('invalid_jid');
    const waIds = Array.isArray(input.messageIds) ? [...new Set(input.messageIds.map(id => text(id, 200)))] : [];
    if (!waIds.length || waIds.length > 200) fail('invalid_message_selection');
    const observed = new Map();
    if (requireObservedSource) {
      const selected = Array.isArray(input.selectedMessages) ? input.selectedMessages : [];
      if (selected.length !== waIds.length) fail('message_chat_identity_unverified', 409);
      for (const row of selected) {
        const key = parseSourceKey(row?.sourceKey);
        if (!key || row.sourceJid !== jid || row.jid !== jid || key.jid !== jid || key.id !== row.id ||
            key.fromMe !== row.fromMe || !waIds.includes(key.id) || observed.has(key.id)) fail('message_chat_identity_unverified', 409);
        observed.set(key.id, key.fromMe);
      }
    }
    const contact = (await contactDirectory(this, scope, [jid]))(jid);
    if (excluded({ jid, name: contact?.name }, await this.config(scope))) fail('conversation_excluded', 409);
    const jids = contact.aliases;
    let rows = await this.col('messages').find({ ...scope, jid: { $in: jids }, id: { $in: waIds } }).sort({ at: 1, _id: 1 }).toArray();
    if (rows.length !== waIds.length && Array.isArray(input.selectedMessages)) {
      const found = new Set(rows.map(row => row.id));
      const missing = waIds.filter(id => !found.has(id));
      // Explicit message selection may include history not delivered by Baileys.
      // Import only selected, readable evidence; never replace stored content.
      const imports = missing.map(id => input.selectedMessages.find(row => row?.id === id));
      const validImport = row => {
        const key = parseSourceKey(row?.sourceKey);
        return key && row.sourceJid === jid && row.jid === jid && key.jid === jid &&
          key.id === row.id && key.fromMe === row.fromMe &&
          typeof row.text === 'string' && row.text.trim() && row.text.length <= 20000 &&
          (row.observedAt === true || (row.at && Number.isFinite(+new Date(row.at))));
      };
      if (imports.some(row => !validImport(row))) fail('message_chat_identity_unverified', 409);
      for (const row of imports) await this.ingest(scope, { id: row.id, jid, observedJid: jid,
        source: 'whatsapp-web-manual', sourceKey: row.sourceKey, at: row.observedAt === true ? this.now() : new Date(row.at),
        text: row.text, fromMe: row.fromMe, name: contact.name || '' }, { historical: true });
      rows = await this.col('messages').find({ ...scope, jid: { $in: jids }, id: { $in: waIds } }).sort({ at: 1, _id: 1 }).toArray();
      await this.audit(scope, 'selected_messages_imported', jid);
    }
    if (rows.length !== waIds.length) fail('message_selection_not_found', 404);
    if (requireObservedSource && rows.some(row => observed.get(row.id) !== !!row.fromMe)) fail('message_chat_identity_unverified', 409);
    if ((await this.filterChatEvidence(scope, rows)).length !== rows.length) fail('message_chat_identity_unverified', 409);
    // Manual selection must use the same server-side transcription path as the
    // automatic queue.  Otherwise an audio selected from WhatsApp was added to
    // the draft with an empty string and the summary ignored it completely.
    // Cache the transcript on the message so later regrouping and evidence
    // views reuse it instead of paying for another transcription.
    for (const row of rows) {
      if (!row.audio) continue;
      const payload = this.vault.open(row.payload, row._id);
      if (payload.transcribed) continue;
      await this.transcribeMessage(scope, row, payload, { jid, conversationId: input.destination || 'manual-selection' });
    }
    const destination = input.destination === 'new' ? 'new' : text(input.destination, 64);
    let draft = destination === 'new' ? null : await this.col('drafts').findOne({ _id: destination, ...scope, jid: { $in: jids }, state: { $ne: 'merged' } });
    if (destination !== 'new' && !draft) fail('draft_not_found', 404);
    if (draft) await this.assertDraftChat(scope, draft);
    if (draft?.hubspot?.ticketId && !['followup', 'update'].includes(input.existingAction)) fail('saved_ticket_action_required', 409);
    const conflicts = await this.col('drafts').find({ ...scope, jid: { $in: jids }, state: { $ne: 'merged' }, ...(draft ? { _id: { $ne: draft._id } } : {}), messageIds: { $in: rows.map(row => row._id) } }, { projection: { _id: 1 } }).toArray();
    if (conflicts.length && input.reassign === true) {
      for (const conflict of conflicts) await this.col('drafts').updateOne({ _id: conflict._id, ...scope, state: { $ne: 'merged' } }, { $pull: { messageIds: { $in: rows.map(row => row._id) } }, $inc: { revision: 1 }, $set: { sourceChanged: true, state: 'needs_review', updatedAt: this.now() }, $push: { events: { action: 'messages_reassigned_out', by: scope.userId, messageIds: rows.map(row => row._id), at: this.now() } } });
    } else if (conflicts.length && input.duplicate !== true) fail('message_already_assigned', 409);
    const selectedIds = rows.map(row => row._id), now = this.now();
    if (!draft) {
      const _id = scopedId(scope, 'manual-draft', ...selectedIds.sort());
      draft = await this.col('drafts').findOne({ _id, ...scope });
      if (draft) await this.assertDraftChat(scope, draft);
      if (!draft) {
        const contact = await this.col('contacts').findOne({ ...scope, jid });
        const memory = await this.col('memory').findOne({ ...scope, jid });
        const decoded = rows.map(row => ({ ...row, text: this.vault.open(row.payload, row._id).text || '' }));
        const result = analyze(decoded);
        if (result.result === 'draft' && this.titleAnalyzer) {
          const title = await this.titleAnalyzer.run(decoded, { ...scope, jid, draftId: _id });
          result.subject = title.subject; result.description = title.description || result.description;
          await this.db.collection('ai_token_usage_log').insertOne({ ...scope, conversationId: jid, waId: jid, kind: 'message', provider: 'openai', model: title.model, inputTokens: title.inputTokens, outputTokens: title.outputTokens, totalTokens: title.totalTokens || title.inputTokens + title.outputTokens, channelType: 'whatsapp_tasks', meta: { usageType: 'whatsapp_task_summary', source: 'extension_message_selection' }, createdAt: now });
        }
        const fields = { ...result, messageDate: rows[0].at.toISOString(), companyId: memory?.companyId || '', company: memory?.company || '', contactId: memory?.contactId || '', contact: memory?.contact || contact?.name || rows.find(row => !row.fromMe && row.name)?.name || '', identitySource: memory?.source || 'unassigned', proposedAction: 'review' };
        await this.col('drafts').insertOne({ _id, ...scope, jid, messageIds: selectedIds, fingerprint: hash(selectedIds), analyzerVersion: ANALYZER_VERSION, groupingVersion: GROUPING_VERSION, state: 'pending', revision: 1, fields: this.vault.seal(fields, _id), source: this.vault.seal(fields, _id + ':source'), mode: (await this.config(scope)).mode, createdAt: now, updatedAt: now, events: [{ action: 'messages_assigned_new', by: scope.userId, messageIds: selectedIds, at: now }] });
        await this.audit(scope, 'messages_assigned_new', _id);
        return { draftId: _id, revision: 1, created: true, assigned: selectedIds.length };
      }
    }
    const added = selectedIds.filter(id => !(draft.messageIds || []).includes(id));
    if (!added.length) return { draftId: draft._id, revision: draft.revision, created: false, assigned: 0 };
    const allIds = [...new Set([...(draft.messageIds || []), ...added])];
    const allRows = await this.col('messages').find({ ...scope, _id: { $in: allIds } }).sort({ at: 1, _id: 1 }).toArray();
    const decoded = allRows.map(row => ({ ...row, text: this.vault.open(row.payload, row._id).text || '' }));
    const currentFields = this.vault.open(draft.fields, draft._id), source = { ...currentFields };
    let summary = analyze(decoded);
    if (summary.result === 'draft' && this.titleAnalyzer) {
      const title = await this.titleAnalyzer.run(decoded, { ...scope, jid, draftId: draft._id });
      summary.subject = title.subject; summary.description = title.description || summary.description;
      await this.db.collection('ai_token_usage_log').insertOne({ ...scope, conversationId: jid, waId: jid, kind: 'message', provider: 'openai', model: title.model, inputTokens: title.inputTokens, outputTokens: title.outputTokens, totalTokens: title.totalTokens || title.inputTokens + title.outputTokens, channelType: 'whatsapp_tasks', meta: { usageType: 'whatsapp_task_summary', source: 'extension_message_append' }, createdAt: now });
    }
    source.subject = summary.subject || source.subject; source.description = summary.description || source.description;
    const humanEdited = draft.events?.some(event => ['edited', 'source_reviewed_from_extension'].includes(event.action));
    const fields = { ...currentFields };
    if (!humanEdited) { fields.subject = source.subject; fields.description = source.description; }
    else if (source.description && !fields.description.includes(source.description)) fields.description = `${fields.description}\n\nActualización: ${source.description}`.slice(0, 100000);
    const update = await this.col('drafts').updateOne({ _id: draft._id, ...scope, revision: draft.revision, state: { $ne: 'merged' }, 'hubspot.state': { $nin: ['sending', 'uncertain'] } }, { $set: { messageIds: allIds, fingerprint: hash(allIds), fields: this.vault.seal(fields, draft._id), source: this.vault.seal(source, draft._id + ':source'), sourceChanged: true, state: draft.hubspot?.ticketId ? 'approved' : 'needs_review', updatedAt: now, ...(draft.hubspot?.ticketId ? { 'hubspot.pendingFollowup': true, 'hubspot.followupAction': input.existingAction } : {}) }, $inc: { revision: 1 }, $push: { events: { action: draft.hubspot?.ticketId ? 'messages_assigned_saved_ticket' : 'messages_assigned_existing', existingAction: input.existingAction || null, by: scope.userId, messageIds: added, at: now } } });
    if (!update.matchedCount) fail('revision_conflict', 409);
    await this.audit(scope, draft.hubspot?.ticketId ? 'messages_assigned_saved_ticket' : 'messages_assigned_existing', draft._id);
    return { draftId: draft._id, revision: draft.revision + 1, created: false, assigned: added.length, savedTicket: !!draft.hubspot?.ticketId };
  }
  async editDraft(scope, id, revision, input, approve = false) {
    if (!Number.isInteger(revision) || revision < 1) fail('revision_required', 409);
    const current = await this.col('drafts').findOne({ _id: text(id, 64), ...scope });
    if (!current) fail('not_found', 404);
    await this.assertDraftChat(scope, current);
    if (approve && current.suggestedFollowupIds?.length) fail('followup_existing_ticket', 409);
    if (current.state === 'merged') fail('draft_merged', 409);
    if (current.hubspot?.state === 'sending') fail('hubspot_delivery_in_progress', 409);
    if (approve) {
      const config = await this.config(scope);
      const sources = await this.col('messages').find({ ...scope, _id: { $in: current.messageIds } }).toArray();
      if (sources.some(m => excluded(m, config))) fail('conversation_excluded', 409);
    }
    const fields = this.vault.open(current.fields, id);
    const previousClosedDate = fields.closedDate || '';
    const editable = ['subject', 'description', 'companyId', 'company', 'contactId', 'contact', 'status', 'channel', 'category', 'errorType', 'messageDate', 'closedDate', 'proposedAction'];
    for (const [key, value] of Object.entries(input || {})) {
      if (!editable.includes(key)) fail('invalid_draft_field');
      fields[key] = text(value, key === 'description' ? 100000 : 200);
    }
    if (!['review', 'create', 'update', 'close', 'ignore'].includes(fields.proposedAction)) fail('invalid_action');
    if (!Number.isFinite(+new Date(fields.messageDate))) fail('invalid_message_date');
    if (/^Cerrado /i.test(fields.status || '')) {
      const date = fields.closedDate || new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires' }).format(this.now());
      const day = String(date).slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(+new Date(day)) || new Date(day).toISOString().slice(0, 10) !== day) fail('invalid_closed_date');
      fields.closedDate = day;
    } else fields.closedDate = ''; 
    if (approve && (current.reconciliationRequired || current.sourceChanged)) fail('source_reconciliation_required', 409);
    if (approve && current.mode === 'suggest') fail('suggestion_only', 409);
    if (approve && (!fields.subject || (!fields.company && !fields.companyId) || fields.proposedAction === 'review')) fail('approval_fields_required');
    const state = approve ? 'approved' : 'pending';
    const result = await this.col('drafts').updateOne({ _id: id, ...scope, revision, chatIdentityHold: { $exists: false }, state: { $ne: 'merged' }, 'hubspot.state': { $ne: 'sending' } }, {
      $set: { fields: this.vault.seal(fields, id), state, updatedAt: this.now() }, $inc: { revision: 1 },
      $push: { events: { action: approve ? 'approved' : 'edited', by: scope.userId, revision: revision + 1, ...(previousClosedDate !== fields.closedDate ? { closedDateChange: { from: previousClosedDate, to: fields.closedDate } } : {}), at: this.now() } },
    });
    if (!result.matchedCount) fail('revision_conflict', 409);
    if (Object.hasOwn(input || {}, 'company') && fields.company && current.jid) {
      // Reuse the company selected in the extension for subsequent tasks of this chat.
      // A typed label is not a verified HubSpot identity.
      await this.col('memory').updateOne({ ...scope, jid: current.jid }, {
        $set: { company: fields.company, companyId: fields.companyId || '', source: 'extension', updatedAt: this.now() },
        $unset: { verifiedAt: '' },
      }, { upsert: true });
    }
    return { id, revision: revision + 1, state, remoteWrite: false };
  }
}
module.exports = { SupportService };
