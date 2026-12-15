// Asisto | Version: 5.00.366 | Fecha: 2026-12-15
const express = require('express');
const crypto = require('node:crypto');
const { ObjectId } = require('mongodb');
const { scopeOf, scopedId, hash, text, excluded, fail, SupportError, TASK_CHOICES } = require('./core');
const { HubSpotContract } = require('./hubspot');
const { hubspotCredential, tenantSuffix } = require('./hubspot_config');
const { SupportMail } = require('./mail');

const personalJid = /^\d+@(lid|s\.whatsapp\.net)$/;
async function contactDirectory(service, scope, jids) {
  const names = new Map(), links = new Map();
  const rowsFor = ids => service.col('contacts').find({ ...scope, $or: [{ jid: { $in: ids } }, { aliases: { $in: ids } }] }, { projection: { jid: 1, name: 1, aliases: 1 } }).toArray();
  const link = (jid, alias) => {
    if (!links.has(jid)) links.set(jid, new Set());
    links.get(jid).add(alias);
  };
  const addRows = rows => {
    for (const row of rows) {
      if (row.name && !names.has(row.jid)) names.set(row.jid, row.name);
      const kind = personalJid.exec(row.jid)?.[1];
      if (!kind) continue;
      for (const alias of Array.isArray(row.aliases) ? row.aliases : []) {
        const aliasKind = personalJid.exec(alias)?.[1];
        if (!aliasKind || aliasKind === kind) continue;
        link(row.jid, alias);
        link(alias, row.jid);
      }
    }
  };
  if (jids.length) addRows(await rowsFor(jids));
  // A record keyed by the opposite WhatsApp ID may name this contact or
  // reveal a conflicting pair. Do not merge ambiguous identities transitively.
  const requested = new Set(jids);
  const counterparts = [...links.keys()].filter(jid => !requested.has(jid));
  if (counterparts.length) addRows(await rowsFor(counterparts));
  return jid => {
    const possible = links.get(jid);
    const alias = possible?.size === 1 ? possible.values().next().value : '';
    const aliases = alias && links.get(alias)?.size === 1 ? [jid, alias] : [jid];
    const labels = aliases.map(id => names.get(id) || '');
    return { aliases, labels, name: labels.find(Boolean) || '' };
  };
}

const contactExcluded = (contact, config) => contact.aliases.some((jid, index) => excluded({ jid, name: contact.labels[index] || contact.name }, config));

function createExtensionRouter({ getService, hubspotFactory = token => new HubSpotContract(token), mailFactory = service => new SupportMail(service), env = process.env }) {
  const router = express.Router();
  router.use(express.json({ limit: '128kb' }));
  router.use(async (req, res, next) => {
    try {
      req.service = await getService();
      const deviceToken = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization || '')?.[1];
      if (deviceToken) {
        const device = await req.service.col('devices').findOne({ _id: hash(deviceToken), state: 'approved', expiresAt: { $gt: req.service.now() } });
        const user = device && ObjectId.isValid(device.userId) ? await req.service.db.collection('users').findOne({ _id: new ObjectId(device.userId), tenantId: device.tenantId, isLocked: { $ne: true } }) : null;
        if (!user) fail('device_unauthorized', 401);
        req.user = { ...user, uid: String(user._id) };
      }
      req.scope = scopeOf(req.user);
      res.set('Cache-Control', 'no-store');
      const id = req.headers['x-asisto-extension-id'];
      if (!/^[a-p]{32}$/.test(id || '')) fail('extension_required', 403);
      req.extensionOrigin = 'chrome-extension://' + id;
      if (req.headers.origin && req.headers.origin !== req.extensionOrigin) fail('csrf_rejected', 403);
      if (!['GET', 'HEAD'].includes(req.method)) {
        let grant;
        try { grant = req.service.vault.open(JSON.parse(Buffer.from(req.headers['x-asisto-extension'] || '', 'base64url').toString()), 'extension-csrf'); } catch { fail('extension_session_expired', 403); }
        if (grant.origin !== req.extensionOrigin || grant.tenantId !== req.scope.tenantId || grant.userId !== req.scope.userId || grant.expires <= Date.now()) fail('extension_session_expired', 403);
      }
      next();
    } catch (error) { next(error); }
  });
  const route = fn => async (req, res, next) => { try { res.json(await fn(req, req.service, req.scope)); } catch (error) { next(error); } };
  const rowFor = async (s, scope, id) => {
    const row = await s.col('drafts').findOne({ _id: text(id, 64), ...scope, state: { $ne: 'merged' } });
    if (!row) fail('not_found', 404);
    return row;
  };
  const clientFor = async (s, scope) => {
    const credential = await hubspotCredential(s, scope, env);
    if (!credential) fail('hubspot_not_configured', 409);
    return { connection: credential.connection, client: hubspotFactory(credential.token), source: credential.source };
  };
  const whatsappSession = async (s, scope) => {
    const row = await s.col('sessions').findOne(scope);
    const valid = row?.state === 'qr' && row.desired === 'connected' && row.qr && row.qrExpiresAt > s.now();
    return { state: row?.state || 'disconnected', qr: valid ? await require('qrcode').toDataURL(s.vault.open(row.qr, row._id + ':qr'), { width: 280, margin: 2 }) : null, qrExpiresAt: valid ? row.qrExpiresAt : null };
  };
  router.get('/whatsapp/session', route((req, s, scope) => whatsappSession(s, scope)));
  router.post('/whatsapp/session', route(async (req, s, scope) => {
    const _id = scopedId(scope, 'session');
    await s.col('sessions').updateOne({ _id, ...scope }, { $setOnInsert: { desired: 'disconnected', state: 'disconnected', updatedAt: s.now() } }, { upsert: true });
    // Repeated clicks must never reset a connected session or a QR being scanned.
    await s.col('sessions').updateOne({ _id, ...scope, desired: { $ne: 'connected' }, state: { $ne: 'connected' } }, { $set: { desired: 'connected', state: 'queued', retryAt: s.now(), updatedAt: s.now() } });
    return whatsappSession(s, scope);
  }));
  router.get('/mail/settings', route(async (req,s,scope) => mailFactory(s).view(scope)));
  router.post('/mail/settings', route(async (req,s,scope) => mailFactory(s).save(scope,req.body)));
  router.post('/mail/verify', route(async (req,s,scope) => mailFactory(s).verify(scope)));
  router.get('/drafts/:id/mail', route(async (req,s,scope) => { const row = await rowFor(s,scope,req.params.id); return mailFactory(s).history(scope,row._id); }));
  router.post('/drafts/:id/mail', route(async (req,s,scope) => { const row = await rowFor(s,scope,req.params.id); return mailFactory(s).send(scope,row,req.body); }));
  const configuredOwner = async (s, scope, client) => {
    const config = await s.db.collection('tenant_config').findOne({ _id: scope.tenantId }, { projection: { hubspotOwnerId: 1, hubspot_owner_id: 1, hubspotOwnerTicketId: 1 } });
    const saved = text(config?.hubspotOwnerId || config?.hubspot_owner_id || '', 100);
    if (saved) return saved;
    const referenceTicketId = text(config?.hubspotOwnerTicketId || env[`HUBSPOT_OWNER_TICKET_ID_${tenantSuffix(scope.tenantId)}`] || '', 100);
    if (!referenceTicketId) return '';
    const ownerId = await client.ownerFromTicket(referenceTicketId);
    await s.db.collection('tenant_config').updateOne({ _id: scope.tenantId }, { $set: { hubspotOwnerId: ownerId, hubspotOwnerResolvedAt: s.now() } });
    return ownerId;
  };
  router.get('/session', route(async (req, s, scope) => {
    const csrf = Buffer.from(JSON.stringify(s.vault.seal({ ...scope, origin: req.extensionOrigin, expires: Date.now() + 600000 }, 'extension-csrf'))).toString('base64url');
    return { ...scope, username: req.user.username || '', csrf, choices: TASK_CHOICES };
  }));
  router.get('/index', route(async (req, s, scope) => {
    const chats = await s.col('drafts').aggregate([{ $match: { ...scope, state: { $nin: ['merged', 'ignored'] }, $or: [{ 'hubspot.state': { $ne: 'saved' } }, { 'hubspot.pendingFollowup': true }, { sourceChanged: true }, { reconciliationRequired: true }] } }, { $group: { _id: '$jid', count: { $sum: 1 }, updatedAt: { $max: '$updatedAt' } } }, { $sort: { updatedAt: -1 } }, { $limit: 1001 }]).toArray();
    const known = await s.col('drafts').aggregate([{ $match: { ...scope, state: { $ne: 'merged' } } }, { $group: { _id: '$jid', count: { $sum: 1 }, updatedAt: { $max: '$updatedAt' } } }, { $sort: { updatedAt: -1 } }, { $limit: 1001 }]).toArray();
    const jids = [...new Set([...chats.slice(0, 1000), ...known.slice(0, 1000)].map(row => row._id))];
    const contactFor = await contactDirectory(s, scope, jids);
    const names = new Map(jids.map(jid => [jid, contactFor(jid)]));
    const missing = jids.filter(jid => !names.get(jid).name);
    if (missing.length) {
      const recent = await s.col('messages').aggregate([{ $match: { ...scope, jid: { $in: missing }, fromMe: false, name: { $nin: ['', null] } } }, { $sort: { at: -1 } }, { $group: { _id: '$jid', name: { $first: '$name' } } }]).toArray();
      for (const row of recent) if (row.name) names.get(row._id).name = row.name;
    }
    const config = await s.config(scope);
    const mapped = rows => rows.slice(0, 1000).filter(row => !contactExcluded(names.get(row._id), config)).map(row => {
      const { name, aliases } = names.get(row._id);
      return { jid: row._id, count: row.count, name, aliases };
    });
    return { chats: mapped(chats), knownChats: mapped(known), truncated: chats.length > 1000 || known.length > 1000 };
  }));
  router.get('/drafts', route(async (req, s, scope) => {
    const jid = text(req.query.jid, 200);
    const contactFor = await contactDirectory(s, scope, [jid]);
    const contact = contactFor(jid);
    if (contactExcluded(contact, await s.config(scope))) return [];
    const rows = await s.col('drafts').find({ ...scope, jid: { $in: contact.aliases }, state: { $nin: ['merged', 'ignored'] }, $or: [{ 'hubspot.state': { $ne: 'saved' } }, { 'hubspot.pendingFollowup': true }, { sourceChanged: true }, { reconciliationRequired: true }] }).sort({ updatedAt: -1 }).limit(100).toArray();
    return rows.map(row => { const fields = s.vault.open(row.fields, row._id); return { id: row._id, subject: fields.subject || 'Tarea para revisar', contact: fields.contact || contact?.name || '', state: row.state, taskStatus: fields.status || 'Sin clasificar', status: row.state === 'ignored' ? 'discarded' : (row.hubspot?.pendingFollowup || row.sourceChanged || row.reconciliationRequired) ? 'pending' : row.hubspot?.ticketId ? 'saved' : 'pending', hubspot: row.hubspot || null }; });
  }));
  router.get('/messages', route(async (req, s, scope) => {
    const jid = text(req.query.jid, 200);
    const contactFor = await contactDirectory(s, scope, [jid]);
    const contact = contactFor(jid);
    if (contactExcluded(contact, await s.config(scope))) return { jid, excluded: true, tasks: [], messages: [] };
    const jids = contact.aliases;
    const [rows, drafts, jobs, session] = await Promise.all([
      s.col('messages').find({ ...scope, jid: { $in: jids } }).sort({ at: -1, _id: -1 }).limit(500).toArray(),
      s.col('drafts').find({ ...scope, jid: { $in: jids }, state: { $ne: 'merged' } }).sort({ updatedAt: -1 }).limit(100).toArray(),
      s.col('jobs').find({ ...scope, _id: { $in: jids.map(id => scopedId(scope, 'job', id, 'live')) } },
        { projection: { jid: 1, state: 1, completedAt: 1 } }).toArray(),
      s.col('sessions').findOne(scope, { projection: { historyResumeAt: 1 } }),
    ]);
    const jobsByJid = new Map(jobs.map(job => [job.jid, job]));
    const audioIds = rows.filter(row => row.audio && !row.taskExcluded).map(row => row._id);
    const audioJobs = audioIds.length ? await s.col('local_transcriptions').find({ ...scope, _id: { $in: audioIds } },
      { projection: { state: 1 } }).toArray() : [];
    const audioById = new Map(audioJobs.map(job => [job._id, job.state]));
    const statusOfAudio = row => {
      if (!row.audio || row.taskExcluded) return null;
      try {
        const payload = s.vault.open(row.payload, row._id);
        if (payload.transcribed) return 'transcribed';
        if (!payload.raw) return 'missing';
        const state = audioById.get(row._id);
        return ['processing', 'failed'].includes(state) ? state : 'pending';
      } catch { return 'failed'; }
    };
    const tasks = drafts.map(row => {
      const fields = s.vault.open(row.fields, row._id);
      const status = row.state === 'ignored' ? 'discarded' : (row.hubspot?.pendingFollowup || row.sourceChanged || row.reconciliationRequired) ? 'pending' : row.hubspot?.ticketId ? 'saved' : 'pending';
      return { id: row._id, shortId: row._id.slice(0, 6), subject: fields.subject || 'Tarea para revisar', taskStatus: fields.status || 'Sin clasificar', status, ticketId: row.hubspot?.ticketId || null, messageIds: row.messageIds || [], updatedAt: row.updatedAt || row.createdAt };
    });
    const assignments = new Map();
    for (const task of tasks) for (const messageId of task.messageIds) {
      const list = assignments.get(messageId) || []; list.push({ draftId: task.id, shortId: task.shortId, subject: task.subject, status: task.status, ticketId: task.ticketId }); assignments.set(messageId, list);
    }
    const messages = rows.map(row => {
      const assigned = assignments.get(row._id) || [];
      const job = jobsByJid.get(row.jid);
      const awaitingAnalysis = job && !row.taskExcluded && !assigned.length && s.liveEvidence(scope, row, session?.historyResumeAt) &&
        (!job.completedAt || row.receivedAt > job.completedAt);
      const analysis = awaitingAnalysis && ['pending', 'processing', 'failed'].includes(job.state) ? job.state : null;
      return { waId: row.id, at: row.at, fromMe: !!row.fromMe, audio: !!row.audio, seconds: row.audio?.seconds || 0, queued: !!row.queued, analysis, audioStatus: statusOfAudio(row), assignments: assigned };
    });
    return { jid, tasks: tasks.map(({ messageIds, ...task }) => task), messages };
  }));
  router.post('/messages/visible', route(async (req, s, scope) => {
    const jid = text(req.body.jid, 200), name = text(req.body.name || '', 200);
    if (!/^(?:[^@]+@(s\.whatsapp\.net|lid)|\d+(?:-\d+)?@g\.us)$/.test(jid)) fail('invalid_jid');
    if (!Array.isArray(req.body.messages) || req.body.messages.length > 8) fail('invalid_visible_messages');
    const contact = await s.col('contacts').findOne({ ...scope, $or: [{ jid }, { aliases: jid }] });
    const canonicalJid = contact?.jid || jid;
    const contactJids = [...new Set([jid, canonicalJid, ...(contact?.aliases || [])])];
    const now = +s.now(), oldest = now - 48 * 60 * 60 * 1000, accepted = [], seen = new Set();
    for (const input of req.body.messages) {
      if (!input || typeof input !== 'object' || input.jid !== jid || typeof input.fromMe !== 'boolean') continue;
      const id = text(input.id, 200), body = text(input.text, 3000), at = new Date(input.at);
      if (!id || !body || !Number.isFinite(+at) || +at < oldest || +at > now + 300000) continue;
      const key = `${id}:${input.fromMe}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const existingIds = contactJids.map(contactJid => scopedId(scope, 'message', contactJid, id, input.fromMe));
      if (await s.col('messages').findOne({ ...scope, _id: { $in: existingIds } }, { projection: { _id: 1 } })) continue;
      const atStart = new Date(+at - 90000), atEnd = new Date(+at + 90000);
      const recentRows = await s.col('messages').find({ ...scope, jid: { $in: contactJids }, fromMe: input.fromMe, source: { $ne: 'whatsapp-web-visible' }, at: { $gte: atStart, $lte: atEnd } }).limit(20).toArray();
      let alreadyReceived = false;
      for (const row of recentRows) {
        const payload = s.vault.open(row.payload, row._id);
        const normalize = value => String(value || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
        if (payload?.text && normalize(payload.text) === normalize(body)) { alreadyReceived = true; break; }
      }
      if (alreadyReceived) continue;
      accepted.push({ id, jid: canonicalJid, at, fromMe: input.fromMe, text: body, source: 'whatsapp-web-visible' });
    }
    if (name) await s.col('contacts').updateOne(
      { _id: scopedId(scope, 'contact', canonicalJid), ...scope },
      { $set: { jid: canonicalJid, name, source: 'whatsapp-web', updatedAt: s.now() }, $addToSet: { aliases: { $each: [jid, canonicalJid] } } },
      { upsert: true }
    );
    const results = [];
    for (const message of accepted) results.push(await s.ingest(scope, message, { historical: false }));
    return { accepted: results.filter(result => !result.ignored && !result.duplicate).length, received: accepted.length };
  }));
  router.post('/messages/assign', route((req, s, scope) => s.assignMessages(scope, req.body)));
  router.get('/contact-control', route(async (req, s, scope) => {
    const q = text(req.query.q || '', 200);
    const config = await s.config(scope), tenant = await s.col('settings').findOne({ tenantId: scope.tenantId, userId: '*' });
    const pattern = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rows = await s.col('contacts').find({ ...scope, ...(q ? { $or: [{ name: { $regex: pattern, $options: 'i' } }, { jid: { $regex: pattern } }] } : {}) }).sort({ name: 1 }).limit(100).toArray();
    const { excluded, settings } = require('./core');
    return rows.map(row => { const aliases = [...new Set([row.jid, ...(row.aliases || [])])]; return { jid: row.jid, name: row.name || row.jid, excluded: aliases.some(jid => excluded({ jid, name: row.name }, config)), locked: aliases.some(jid => excluded({ jid, name: row.name }, settings(tenant?.config))) }; });
  }));
  router.post('/contact-control', route(async (req, s, scope) => {
    const jid = text(req.body.jid, 200);
    if (typeof req.body.excluded !== 'boolean') fail('invalid_exclusions');
    const contact = await s.col('contacts').findOne({ ...scope, $or: [{ jid }, { aliases: jid }] });
    if (!contact) fail('not_found', 404);
    const aliases = [...new Set([contact.jid, ...(contact.aliases || [])])];
    await s.col('settings').updateOne(scope, req.body.excluded
      ? { $addToSet: { 'config.excludedJids': { $each: aliases } }, $set: { updatedAt: s.now() } }
      : { $pull: { 'config.excludedJids': { $in: aliases }, 'config.excludedNames': contact.name || '' }, $set: { updatedAt: s.now() } }, { upsert: true });
    await s.audit(scope, req.body.excluded ? 'contact_task_control_disabled' : 'contact_task_control_enabled', contact.jid);
    return { saved: true };
  }));
  router.post('/contact', route(async (req, s, scope) => {
    const jid = text(req.body.jid, 200), name = text(req.body.name, 200);
    if (!/^(?:\d+@(s\.whatsapp\.net|lid)|\d+(?:-\d+)?@g\.us)$/.test(jid) || !name) fail('invalid_contact');
    // A visible WhatsApp label can enrich only a conversation already owned by this user.
    if (!await s.col('messages').findOne({ ...scope, jid }, { projection: { _id: 1 } }) && !await s.col('drafts').findOne({ ...scope, jid }, { projection: { _id: 1 } })) return { saved: false };
    await s.col('contacts').updateOne({ _id: scopedId(scope, 'contact', jid), ...scope }, { $set: { jid, name, source: 'whatsapp-web', updatedAt: s.now() }, $addToSet: { aliases: jid } }, { upsert: true });
    return { saved: true };
  }));
  router.post('/contacts', route(async (req, s, scope) => {
    if (!Array.isArray(req.body.contacts) || req.body.contacts.length > 50) fail('invalid_contacts');
    const known = await s.col('drafts').find({ ...scope, state: { $ne: 'merged' } }, { projection: { jid: 1 } }).toArray(), knownJids = new Set(known.map(row => row.jid));
    const writes = [];
    for (const input of req.body.contacts) {
      const jid = text(input.jid, 200), name = text(input.name, 200);
      const aliases = Array.isArray(input.aliases) ? [...new Set(input.aliases.map(value => text(value, 200)).filter(value => /^\d+@(s\.whatsapp\.net|lid)$/.test(value)))] : [];
      if (!/^\d+@(s\.whatsapp\.net|lid)$/.test(jid) || !name || aliases.length > 5 || !knownJids.has(jid)) continue;
      writes.push({ updateOne: { filter: { _id: scopedId(scope, 'contact', jid), ...scope }, update: { $set: { jid, name, aliases: [...new Set([jid, ...aliases])], source: 'whatsapp-web', updatedAt: s.now() } }, upsert: true } });
    }
    if (writes.length) await s.col('contacts').bulkWrite(writes, { ordered: false });
    return { saved: writes.length };
  }));
  router.get('/drafts/:id', route(async (req, s, scope) => {
    try { await s.refreshChangedDraft(scope, req.params.id); } catch {}
    try { await s.summarizeDraft(scope, req.params.id); } catch {}
    const row = await rowFor(s, scope, req.params.id), fields = s.vault.open(row.fields, row._id);
    const source = s.vault.open(row.source, row._id + ':source');
    if ((row.sourceChanged || row.reconciliationRequired) && source.subject) fields.subject = source.subject;
    if (!fields.company && row.jid) {
      const memory = await s.col('memory').findOne({ ...scope, jid: row.jid });
      if (memory?.company) { fields.company = memory.company; fields.companyId = memory.companyId || ''; }
    }
    if (!fields.contact) fields.contact = (await s.col('contacts').findOne({ _id: scopedId(scope, 'contact', row.jid), ...scope }))?.name || '';
    const suggestedFollowups = row.suggestedFollowupIds?.length
      ? (await s.col('drafts').find({ ...scope, jid: row.jid, _id: { $in: row.suggestedFollowupIds } }, { projection: { hubspot: 1, fields: 1 } }).toArray())
        .map(candidate => ({ id: candidate._id, ticketId: candidate.hubspot?.ticketId, portalId: candidate.hubspot?.portalId, subject: s.vault.open(candidate.fields, candidate._id).subject || 'Ticket existente' })).filter(candidate => candidate.ticketId)
      : [];
    return { id: row._id, jid: row.jid, state: row.state, revision: row.revision, fields, source, sourceChanged: !!row.sourceChanged, reconciliationRequired: !!row.reconciliationRequired, suggestedFollowups, requiresFollowupChoice: !!row.suggestedFollowupIds?.length, hubspot: row.hubspot || null, mode: row.mode };
  }));
  // Explicit resolution preserves the source draft and every message ID in one atomic update.
  async function resolveFollowup(req, s, scope) {
    const row = await rowFor(s, scope, req.params.id);
    if (row.revision !== req.body.revision) fail('revision_conflict', 409);
    if (!row.suggestedFollowupIds?.length || row.hubspot?.ticketId || ['merged', 'ignored'].includes(row.state)) fail('followup_resolution_unavailable', 409);
    if (['sending', 'uncertain'].includes(row.hubspot?.state)) fail('hubspot_delivery_unconfirmed', 409);
    const choice = req.body.choice;
    if (!['new', 'existing'].includes(choice)) fail('followup_choice_required');
    const set = { updatedAt: s.now(), followupResolution: { choice, at: s.now(), by: scope.userId, messageIds: row.messageIds || [] } };
    if (choice === 'existing') {
      if (!row.suggestedFollowupIds.includes(req.body.targetId)) fail('invalid_followup_target', 409);
      const target = await s.col('drafts').findOne({ _id: req.body.targetId, ...scope, jid: row.jid, state: { $nin: ['merged', 'ignored'] } });
      if (!target?.hubspot?.ticketId || ['sending', 'uncertain'].includes(target.hubspot.state)) fail('invalid_followup_target', 409);
      const fields = s.vault.open(row.fields, row._id), previous = s.vault.open(target.fields, target._id);
      if (fields.companyId && target.hubspot.companyId && fields.companyId !== target.hubspot.companyId) fail('hubspot_associations_changed', 409);
      for (const key of ['companyId', 'contactId']) fields[key] = target.hubspot[key] || '';
      if (previous.company) fields.company = previous.company;
      set.fields = s.vault.seal(fields, row._id);
      set.hubspot = { ticketId: target.hubspot.ticketId, portalId: target.hubspot.portalId || null, companyId: fields.companyId, contactId: fields.contactId, state: 'saved', pendingFollowup: true, followupAction: 'followup' };
      set.followupResolution.targetId = target._id;
      set.followupResolution.ticketId = target.hubspot.ticketId;
    }
    const result = await s.col('drafts').updateOne({ _id: row._id, ...scope, revision: row.revision, state: { $nin: ['merged', 'ignored'] }, 'hubspot.state': { $nin: ['sending', 'uncertain'] } }, {
      $set: set, $unset: { suggestedFollowupIds: '' }, $inc: { revision: 1 },
      $push: { events: { action: 'followup_resolved', ...set.followupResolution } }
    });
    if (!result.matchedCount) fail('revision_conflict', 409);
    return { revision: row.revision + 1, choice };
  }
  router.post('/drafts/:id/resolve-followup', route(resolveFollowup));
  router.post('/drafts/:id/save', route((req, s, scope) => {
    // SAVE is supported by older installed workers. Keep the scoped, revision-checked
    // resolution atomic and separate from ordinary editable fields.
    const resolution = req.body.fields?._followupResolution;
    if (resolution !== undefined) {
      if (!resolution || typeof resolution !== 'object' || Array.isArray(resolution) || Object.keys(req.body.fields).length !== 1) fail('invalid_draft_field');
      return resolveFollowup({ ...req, params: req.params, body: { revision: req.body.revision, choice: resolution.choice, targetId: resolution.targetId } }, s, scope);
    }
    return s.editDraft(scope, req.params.id, req.body.revision, req.body.fields);
  }));
  router.post('/drafts/:id/reconcile', route(async (req, s, scope) => {
    const row = await rowFor(s, scope, req.params.id);
    if (row.revision !== req.body.revision) fail('revision_conflict', 409);
    const source = s.vault.open(row.source, row._id + ':source');
    const reviewed = { ...(req.body.fields || {}) };
    // The latest analysis contains the new WhatsApp messages. Keep the user's
    // CRM identity/classification choices, but publish the current task summary.
    if (row.sourceChanged || row.reconciliationRequired) {
      reviewed.subject = source.subject || reviewed.subject;
      const proposedDescription = source.summaryDescription || source.description || '';
      if (!/^\d{4}-\d{2}-\d{2}T\S+\s+(?:Contacto|Operador):/m.test(proposedDescription)) reviewed.description = proposedDescription || reviewed.description;
      reviewed.messageDate = source.messageDate || reviewed.messageDate;
    }
    const saved = await s.editDraft(scope, row._id, row.revision, reviewed);
    const reconciled = await s.col('drafts').updateOne(
      { _id: row._id, ...scope, revision: saved.revision, state: { $ne: 'merged' } },
      { $set: { sourceChanged: false, reconciliationRequired: false, state: 'pending', updatedAt: s.now() }, $inc: { revision: 1 }, $push: { events: { action: 'source_reviewed_from_extension', by: scope.userId, at: s.now() } } }
    );
    if (!reconciled.matchedCount) fail('revision_conflict', 409);
    return { revision: saved.revision + 1, fields: reviewed };
  }));
  router.post('/drafts/:id/queue', route(async (req, s, scope) => {
    const row = await rowFor(s, scope, req.params.id);
    if (row.suggestedFollowupIds?.length) fail('followup_existing_ticket', 409);
    if (row.revision !== req.body.revision) fail('revision_conflict', 409);
    const result = await s.col('drafts').updateOne(
      { _id: row._id, ...scope, revision: row.revision, state: { $nin: ['merged', 'ignored'] }, 'hubspot.state': { $nin: ['sending', 'uncertain', 'saved'] } },
      { $set: { state: 'pending', 'hubspot.state': 'awaiting_configuration', 'hubspot.queuedAt': s.now(), updatedAt: s.now() }, $inc: { revision: 1 }, $push: { events: { action: 'queued_for_hubspot', by: scope.userId, at: s.now() } } }
    );
    if (!result.matchedCount) fail('revision_conflict', 409);
    await s.audit(scope, 'task_queued_for_hubspot', row._id);
    return { queued: true, revision: row.revision + 1 };
  }));
  router.post('/drafts/:id/manual-complete', route(async (req, s, scope) => {
    const row = await rowFor(s, scope, req.params.id);
    if (row.suggestedFollowupIds?.length) fail('followup_existing_ticket', 409);
    if (row.revision !== req.body.revision) fail('revision_conflict', 409);
    const hubspot = { state: 'saved', method: 'browser_extension', ticketId: text(req.body.ticketId || 'manual', 100), savedAt: s.now() };
    const result = await s.col('drafts').updateOne(
      { _id: row._id, ...scope, revision: row.revision, state: { $nin: ['merged', 'ignored'] }, 'hubspot.state': { $nin: ['sending', 'uncertain', 'saved'] } },
      { $set: { state: 'approved', hubspot, updatedAt: s.now() }, $inc: { revision: 1 }, $push: { events: { action: 'hubspot_saved_from_browser', by: scope.userId, at: s.now() } } }
    );
    if (!result.matchedCount) fail('revision_conflict', 409);
    await s.audit(scope, 'hubspot_saved_from_browser', row._id);
    return { ...hubspot, revision: row.revision + 1 };
  }));
  router.post('/drafts/:id/dismiss', route(async (req, s, scope) => {
    const row = await rowFor(s, scope, req.params.id);
    if (row.revision !== req.body.revision) fail('revision_conflict', 409);
    const result = await s.col('drafts').updateOne({ _id: row._id, ...scope, revision: row.revision, state: { $nin: ['merged', 'ignored'] }, 'hubspot.state': { $nin: ['sending', 'uncertain', 'saved'] } }, { $set: { state: 'ignored', updatedAt: s.now() }, $inc: { revision: 1 }, $push: { events: { action: 'dismissed_from_extension', by: scope.userId, at: s.now() } } });
    if (!result.matchedCount) fail('revision_conflict', 409);
    await s.audit(scope, 'task_dismissed', row._id);
    return { dismissed: true, revision: row.revision + 1 };
  }));
  router.post('/drafts/:id/discard-changes', route(async (req, s, scope) => {
    const row = await rowFor(s, scope, req.params.id);
    if (row.revision !== req.body.revision) fail('revision_conflict', 409);
    if (row.hubspot?.state !== 'saved' || !row.hubspot?.ticketId) fail('hubspot_ticket_not_saved', 409);
    if (!row.sourceChanged && !row.reconciliationRequired && !row.hubspot?.pendingFollowup) fail('no_source_changes', 409);
    const result = await s.col('drafts').updateOne(
      { _id: row._id, ...scope, revision: row.revision, state: { $nin: ['merged', 'ignored'] }, 'hubspot.state': 'saved', 'hubspot.ticketId': row.hubspot.ticketId },
      { $set: { state: 'approved', sourceChanged: false, reconciliationRequired: false, 'hubspot.pendingFollowup': false, updatedAt: s.now() }, $unset: { 'hubspot.followupAction': '' }, $inc: { revision: 1 }, $push: { events: { action: 'source_changes_discarded', by: scope.userId, at: s.now() } } }
    );
    if (!result.matchedCount) fail('revision_conflict', 409);
    await s.audit(scope, 'source_changes_discarded', row._id);
    return { discarded: true, ticketId: row.hubspot.ticketId, revision: row.revision + 1 };
  }));
  router.get('/hubspot', route(async (req, s, scope) => {
    const credential = await hubspotCredential(s, scope, env);
    if (!credential) return { configured: false };
    const client = hubspotFactory(credential.token), fixedOwnerId = await configuredOwner(s, scope, client), checked = await client.preflight(fixedOwnerId);
    const preferences = await s.col('settings').findOne(scope, { projection: { hubspotOwnerId: 1 } });
    const preferredOwnerId = checked.metadata.owners.some(row => String(row.id) === String(preferences?.hubspotOwnerId || '')) ? String(preferences.hubspotOwnerId) : '';
    return { configured: true, portalId: checked.portalId || credential.connection.portalId || null, metadata: checked.metadata, preferredOwnerId, credentialSource: credential.source };
  }));
  router.post('/hubspot/connect', route(async (req, s, scope) => {
    fail('hubspot_backend_managed', 410);
  }));
  router.get('/hubspot/mail-contacts', route(async (req, s, scope) => {
    const { client } = await clientFor(s, scope), contacts = new Map();
    let after;
    for (let page = 0; page < 10; page++) {
      const result = await client.request('/crm/v3/objects/contacts/search', {
        query: 'managersistemas.com', limit: 100, properties: ['firstname', 'lastname', 'email'], ...(after ? { after } : {})
      });
      for (const row of result.results || []) {
        const p = row.properties || {}, email = String(p.email || '').trim().toLowerCase();
        if (/^[^\s@]+@managersistemas\.com$/.test(email)) contacts.set(email, { email, name: [p.firstname, p.lastname].filter(Boolean).join(' ') });
      }
      after = result.paging?.next?.after;
      if (!after) break;
    }
    return { contacts: [...contacts.values()].sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email)), incomplete: !!after };
  }));
  router.get('/hubspot/search', route(async (req, s, scope) => {
    const type = text(req.query.type, 20), query = text(req.query.q || '', 200);
    const { client } = await clientFor(s, scope), result = await client.search(type, query, 15);
    return { results: (result.results || []).map(row => ({ id: String(row.id), properties: row.properties || {} })) };
  }));
  router.get('/hubspot/company-contacts', route(async (req, s, scope) => {
    const id = text(req.query.id || '', 100);
    if (!/^\d+$/.test(id)) fail('invalid_company_id');
    const { client } = await clientFor(s, scope);
    return client.companyContacts(id);
  }));
  router.get('/hubspot/company', route(async (req, s, scope) => {
    let companyId = text(req.query.id || '', 100);
    if (!companyId) {
      const jid = text(req.query.jid || '', 200);
      if (!/^\d+@(s\.whatsapp\.net|lid)$/.test(jid)) return { company: null };
      const contact = await s.col('contacts').findOne({ ...scope, $or: [{ jid }, { aliases: jid }] });
      const memory = await s.col('memory').find({ ...scope, jid: { $in: [...new Set([jid, contact?.jid, ...(contact?.aliases || [])].filter(Boolean))] } }).toArray();
      const ids = [...new Set(memory.map(row => row.companyId).filter(Boolean))];
      if (ids.length !== 1) return { company: null };
      companyId = ids[0];
    }
    if (!/^\d+$/.test(companyId)) fail('invalid_company_id');
    const { client, connection } = await clientFor(s, scope);
    const company = await client.companyProfile(companyId);
    return { company, portalId: connection.portalId || company.portalId || null };
  }));
  router.post('/drafts/:id/publish', route(async (req, s, scope) => {
    const row = await rowFor(s, scope, req.params.id);
    if (row.suggestedFollowupIds?.length) fail('followup_existing_ticket', 409);
    if (row.revision !== req.body.revision) fail('revision_conflict', 409);
    if (row.mode === 'suggest' || row.sourceChanged || row.reconciliationRequired) fail('source_reconciliation_required', 409);
    if (['sending', 'uncertain'].includes(row.hubspot?.state)) fail('hubspot_delivery_unconfirmed', 409);
    const fields = s.vault.open(row.fields, row._id);
    if (!fields.subject || (!fields.company && !fields.companyId) || fields.proposedAction === 'ignore') fail('approval_fields_required');
    const config = await s.config(scope);
    const sources = await s.col('messages').find({ ...scope, _id: { $in: row.messageIds } }).toArray();
    const { excluded } = require('./core');
    const contact = await s.col('contacts').findOne({ ...scope, jid: row.jid });
    if (excluded({ jid: row.jid, name: contact?.name || fields.contact }, config) || sources.some(message => excluded(message, config))) fail('conversation_excluded', 409);
    const { client, connection } = await clientFor(s, scope), fixedOwnerId = await configuredOwner(s, scope, client), checked = await client.preflight(fixedOwnerId);
    connection.portalId = checked.portalId || connection.portalId || null;
    await s.audit(scope, 'hubspot_preflight_ok', checked.portalId);
    if (row.hubspot?.ticketId && row.hubspot.portalId !== (connection.portalId || null)) fail('hubspot_portal_changed', 409);
    if (fields.companyId || fields.contactId) {
      if (!fields.companyId) fail('company_required');
      await client.identity(fields.companyId, fields.contactId);
    }
    const mapping = { ...(req.body.mapping || {}), ...(fixedOwnerId ? { ownerId: fixedOwnerId } : {}) };
    if (!mapping?.fields || ['category', 'errorType', 'channel'].some(field => !mapping.fields[field]?.property)) fail('hubspot_mapping_required');
    if (new Set(['category', 'errorType', 'channel'].map(field => mapping.fields[field].property)).size !== 3) fail('hubspot_mapping_required');
    const payload = client.prepare(fields, checked.metadata, mapping);
    // Keep the WhatsApp labels visible even when CRM associations have not been chosen.
    payload.properties.content = ['Contacto de WhatsApp: ' + (fields.contact || ''), 'Empresa: ' + (fields.company || ''), '', fields.description].join('\n');
    if (row.hubspot?.ticketId && row.hubspot?.followupAction === 'followup') {
      const previous = await client.ticket(row.hubspot.ticketId);
      if (previous?.properties?.subject) payload.properties.subject = previous.properties.subject;
      if (previous?.properties?.content) payload.properties.content = `${previous.properties.content}\n\nSeguimiento desde WhatsApp:\n${payload.properties.content}`.slice(0, 65000);
    }
    if (row.hubspot?.ticketId && (row.hubspot.companyId !== (fields.companyId || '') || row.hubspot.contactId !== (fields.contactId || ''))) fail('hubspot_associations_changed', 409);
    if (!row.hubspot?.ticketId && row.followupResolution?.choice !== 'new') {
      const existing = await client.findSimilarOpenTicket(fields, checked.metadata, fields.companyId);
      if (existing?.id) {
        const hubspot = { state: 'saved', method: 'matched_existing', matched: true, ticketId: String(existing.id), portalId: connection.portalId || null, companyId: fields.companyId || '', contactId: fields.contactId || '', savedAt: s.now() };
        const linked = await s.col('drafts').updateOne({ _id: row._id, ...scope, revision: row.revision, state: { $ne: 'merged' }, 'hubspot.ticketId': { $exists: false } }, { $set: { hubspot, state: 'approved', updatedAt: s.now() }, $inc: { revision: 1 }, $push: { events: { action: 'hubspot_existing_matched', by: scope.userId, at: s.now() } } });
        if (!linked.matchedCount) fail('revision_conflict', 409);
        await s.col('settings').updateOne(scope, { $set: { hubspotOwnerId: String(mapping.ownerId), updatedAt: s.now() } }, { upsert: true });
        await s.audit(scope, 'hubspot_existing_matched', row._id);
        return { ...hubspot, revision: row.revision + 1 };
      }
    }
    const operationId = crypto.randomUUID();
    if (!row.hubspot?.ticketId) payload.objectWriteTraceId = operationId;
    const lock = await s.col('drafts').updateOne({ _id: row._id, ...scope, revision: row.revision, sourceChanged: { $ne: true }, reconciliationRequired: { $ne: true }, 'hubspot.state': { $nin: ['sending', 'uncertain'] }, state: { $ne: 'merged' } }, { $set: { hubspot: { ...row.hubspot, state: 'sending', operationId, startedAt: s.now() } } });
    if (!lock.matchedCount) fail('revision_conflict', 409);
    let remote;
    try {
      remote = await client.save(payload, row.hubspot?.ticketId);
      if (!remote?.id) throw new Error('missing_ticket_id');
    } catch (error) {
      const rejected = error.remoteStatus >= 400 && error.remoteStatus < 500;
      await s.col('drafts').updateOne({ _id: row._id, ...scope, 'hubspot.operationId': operationId }, { $set: { 'hubspot.state': rejected ? 'failed' : 'uncertain' } });
      fail(rejected ? (error.code || 'hubspot_request_failed') : 'hubspot_delivery_unconfirmed', 502);
    }
    const hubspot = { state: 'saved', ticketId: String(remote.id), portalId: connection.portalId || null, companyId: fields.companyId || '', contactId: fields.contactId || '', savedAt: s.now() };
    await s.col('drafts').updateOne({ _id: row._id, ...scope, 'hubspot.operationId': operationId }, { $set: { hubspot, state: 'approved' }, $inc: { revision: 1 } });
    await s.col('settings').updateOne(scope, { $set: { hubspotOwnerId: String(mapping.ownerId), updatedAt: s.now() } }, { upsert: true });
    await s.audit(scope, 'hubspot_saved', row._id);
    return { ...hubspot, revision: row.revision + 1 };
  }));
  router.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    res.status(error instanceof SupportError ? error.status : 500).json({ error: error instanceof SupportError ? error.code : 'extension_request_failed' });
  });
  return router;
}
module.exports = { createExtensionRouter };
