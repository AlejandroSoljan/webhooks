'use strict';

const { ObjectId } = require('mongodb');
const { createHash } = require('node:crypto');
const { MSM_TENANT, ALERT, msmChannel, action, readyActions } = require('./msm_wweb');
const { normalizeRecipient } = require('./mecan_whatsapp_verification');

const YEAR = 365 * 86400000;
const scope = numero => ({ tenantId: MSM_TENANT, numero });
const enabled = () => process.env.ASISTO_MSM_INBOX_ENABLED === 'true';
const key = (...parts) => new ObjectId(createHash('sha256').update(JSON.stringify(parts)).digest().subarray(0, 12));
const isId = value => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);

function recipients(input) {
  const raw = String(input || '').split(/[,;\n]/).map(x => x.trim()).filter(Boolean);
  const phones = [...new Set(raw.map(normalizeRecipient))];
  if (!phones.length || phones.includes('')) throw Error('invalid_msm_admin_phones');
  return phones;
}

function createInbox({ getDb, getRuntimeByTenantId, isClientPhoneAllowed, now = () => new Date(),
  isEnabled = enabled, getRecipients = () => process.env.ASISTO_MSM_ADMIN_PHONES }) {
  let indexes;
  async function ready(db) {
    if (!indexes) indexes = Promise.all([
      db.collection('msm_inbox_threads').createIndex({ tenantId: 1, numero: 1, contact: 1 }, { unique: true }),
      db.collection('msm_inbox_threads').createIndex({ tenantId: 1, numero: 1, updatedAt: -1 }),
      db.collection('msm_inbox_threads').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      db.collection('wa_wweb_message_log').createIndex({ tenantId: 1, numero: 1, msmChat: 1, at: -1 }, { partialFilterExpression: { msmChat: { $exists: true } } }),
      readyActions(db),
    ]).catch(error => { indexes = null; throw error; });
    await indexes;
  }

  // Se llama sólo después de una inserción del agente autenticado. Nunca desde
  // las rutas públicas de consultas ni al reproducir el historial de WhatsApp.
  async function onLogInsert(db, tenantId, numero, insertedId) {
    if (!isEnabled() || tenantId !== MSM_TENANT || !insertedId) return;
    const logs = db.collection('wa_wweb_message_log');
    const filter = { ...scope(numero), _id: insertedId, direction: 'in', asistoOrigin: 'customer',
      eventSource: { $in: ['message', 'message_create_fallback'] } };
    const row = await logs.findOne(filter, { projection: { contact: 1, messageId: 1, at: 1 } });
    if (!row || typeof row.contact !== 'string' || !/^[1-9]\d{9,14}$/.test(row.contact) || row.contact === numero) return;
    const at = now();
    const channel = await msmChannel(db, getRuntimeByTenantId, at);
    if (channel.numero !== numero || !(await isClientPhoneAllowed(MSM_TENANT, row.contact)).allowed) return;
    await ready(db);
    const threads = db.collection('msm_inbox_threads');
    const identity = { ...scope(numero), contact: row.contact };
    const chat = await threads.findOneAndUpdate(identity, {
      $max: { updatedAt: at, lastIncoming: at, expiresAt: new Date(+at + YEAR) },
      $setOnInsert: { createdAt: at },
    }, { upsert: true, returnDocument: 'after' });
    const linked = await logs.updateOne({ ...filter, contact: row.contact }, { $set: { msmChat: chat._id } });
    if (!linked.matchedCount || !channel.online) return;
    const numbers = recipients(getRecipients());
    if (numbers.includes(numero)) throw Error('msm_self_alert');
    const actions = await readyActions(db);
    const text = ALERT + chat._id.toHexString();
    const bucket = Math.floor(+at / 60000);
    const results = await Promise.allSettled(numbers.map(async to => {
      const _id = key('msm-incoming', numero, chat._id, to, bucket);
      const match = { _id, ...scope(numero), to, requestedBy: 'asisto_msm_alert' };
      try {
        await actions.updateOne(match, { $setOnInsert:
          action(channel, to, text, 'asisto_msm_alert', at, 3600000) }, { upsert: true });
      } catch (error) {
        // Dos mensajes simultáneos pueden competir por el mismo aviso.
        if (error.code !== 11000 || !await actions.findOne(match, { projection: { _id: 1 } })) throw error;
      }
    }));
    const failed = results.find(r => r.status === 'rejected');
    if (failed) throw Error('msm_incomplete_alerts', { cause: failed.reason });
  }

  function mount(app, auth) {
    const access = [auth.requireAuth, auth.requireAdmin, (req, res, next) => {
      res.set({ 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' });
      if (!auth.hasAccess(req.user, 'inbox') ||
        (req.user.role !== 'superadmin' && req.user.tenantId !== MSM_TENANT) ||
        [req.query.tenant, req.headers['x-tenant-id'], req.body?.tenantId].some(t => t != null && t !== MSM_TENANT)) {
        return res.status(403).json({ error: 'No tenés acceso a esta bandeja.' });
      }
      if (!isEnabled()) return res.sendStatus(404);
      next();
    }];
    const route = fn => async (req, res) => {
      try {
        const db = await getDb();
        const channel = await msmChannel(db, getRuntimeByTenantId, now());
        await ready(db);
        let chat;
        if (req.params.id) {
          chat = isId(req.params.id) && await db.collection('msm_inbox_threads').findOne({
            ...scope(channel.numero), _id: new ObjectId(req.params.id), expiresAt: { $gt: now() },
          });
          if (!chat) return res.status(404).json({ error: 'Conversación no disponible.' });
        }
        return await fn(req, res, db, channel, chat);
      } catch {
        return res.status(503).json({ error: 'No pudimos conectar con WhatsApp. Volvé a intentar.' });
      }
    };
    app.get('/admin/inbox/asisto', ...access, (_req, res) =>
      res.sendFile(require('node:path').join(__dirname, 'src', 'web', 'msm_conversations.html')));

    app.get('/api/admin/asisto-inbox', ...access, route(async (_req, res, db, channel) => {
      const rows = await db.collection('msm_inbox_threads').aggregate([
        { $match: { ...scope(channel.numero), expiresAt: { $gt: now() } } },
        { $sort: { updatedAt: -1 } }, { $limit: 200 },
        { $lookup: {
          from: 'wa_wweb_actions', localField: 'lastAction', foreignField: '_id',
          pipeline: [{ $match: { ...scope(channel.numero), msmKind: 'reply' } }, { $project: { result: 1 } }],
          as: 'attempt',
        } },
        { $project: { contact: 1, updatedAt: 1, lastIncoming: 1, lastReply: 1, operator: 1,
          sent: { $eq: [{ $first: '$attempt.result' }, 'message_sent'] } } },
      ]).toArray();
      res.json({ items: rows, online: channel.online });
    }));

    app.get('/api/admin/asisto-inbox/:id', ...access, route(async (_req, res, db, channel, chat) => {
      const filter = { ...scope(channel.numero), msmChat: chat._id };
      const [incoming, outgoing] = await Promise.all([
        db.collection('wa_wweb_message_log').find({ ...filter, contact: chat.contact, direction: 'in', asistoOrigin: 'customer' },
          { projection: { body: 1, messageType: 1, at: 1, hasMedia: 1 } }).sort({ at: -1, _id: -1 }).limit(200).toArray(),
        db.collection('wa_wweb_actions').find({ ...filter, to: chat.contact, msmKind: 'reply', msmExpiresAt: { $gt: now() } },
          { projection: { text: 1, requestedBy: 1, requestedAt: 1, result: 1, doneAt: 1 } }).sort({ requestedAt: -1, _id: -1 }).limit(200).toArray(),
      ]);
      const messages = [
        ...incoming.map(m => ({ id: m._id, at: m.at, text: m.body || '', attachment: m.hasMedia ? m.messageType || 'archivo' : null })),
        ...outgoing.map(m => ({ id: m._id, at: m.requestedAt, text: m.text, operator: m.requestedBy,
          status: m.result === 'message_sent' ? 'Enviado' : m.result ? 'Falló el envío' : m.doneAt ? 'En proceso' : 'En cola' })),
      ].sort((a,b) => a.at - b.at || String(a.id).localeCompare(String(b.id))).slice(-200);
      res.json({ contact: chat.contact, messages, online: channel.online });
    }));

    app.post('/api/admin/asisto-inbox/:id/reply', ...access, route(async (req, res, db, channel, chat) => {
      const { text, requestId } = req.body || {};
      if (req.get('X-Asisto-Inbox') !== '1' || !req.is('application/json') ||
          (req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site') !== 'same-origin')) return res.sendStatus(403);
      if (typeof text !== 'string' || !text.trim() || text.length > 4096 ||
          typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(requestId)) {
        return res.status(400).json({ error: 'Revisá la respuesta.' });
      }
      const at = now();
      const operator = String(req.user.username || req.user.uid).slice(0,120);
      const _id = key('msm-reply', channel.numero, chat._id, req.user.uid, requestId);
      const actions = await readyActions(db);
      const match = { ...scope(channel.numero), _id, msmChat: chat._id, msmKind: 'reply' };
      if (!channel.online || !(await isClientPhoneAllowed(MSM_TENANT, chat.contact)).allowed) {
        return res.status(409).json({ error: 'Envío no disponible. Conservamos tu borrador.' });
      }
      const doc = await actions.findOneAndUpdate(match, { $setOnInsert: {
        ...action(channel, chat.contact, text.trim(), operator, at, YEAR),
        msmChat: chat._id, msmKind: 'reply', operatorId: req.user.uid,
      } }, { upsert: true, returnDocument: 'after' });
      if (doc.text !== text.trim()) return res.status(409).json({ error: 'Este envío ya tiene otro contenido.' });
      await db.collection('msm_inbox_threads').updateOne({
        ...scope(channel.numero), _id: chat._id, $or: [{ lastReply: { $lt: doc.requestedAt } }, { lastReply: { $exists: false } }],
      }, { $max: { updatedAt: doc.requestedAt, expiresAt: new Date(+doc.requestedAt + YEAR) },
        $set: { operator, lastReply: doc.requestedAt, lastAction: doc._id } });
      res.status(202).json({ id: doc._id });
    }));
  }
  return { mount, onLogInsert };
}

module.exports = { createInbox, recipients, enabled };
