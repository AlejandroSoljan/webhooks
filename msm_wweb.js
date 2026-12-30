'use strict';

const { effectiveSessionState } = require('./wweb_phone_access');

const MSM_TENANT = 'MSM';
const OTP_PREFIX = 'Mecan: tu código para verificar el teléfono es ';
const RESET_URL = 'https://asistobot.com.ar/recuperar-mecan#';
const PAGE = '/admin/inbox/asisto';
const ALERT = 'Asisto · Nuevo mensaje de WhatsApp\nAbrí la conversación privada:\nhttps://asistobot.com.ar' + PAGE + '?chat=';
const indexes = new WeakMap();

function senderNumber(runtime) {
  const source = String(runtime?.displayPhoneNumber || runtime?.phoneNumberId || '').trim();
  const value = source.replace(/^wweb:MSM:/i, '');
  if (!/^\+?[\d ()-]+$/.test(value)) return '';
  const digits = value.replace(/\D/g, '');
  return /^[1-9]\d{9,14}$/.test(digits) ? digits : '';
}

async function msmChannel(db, getRuntimeByTenantId, now = new Date()) {
  const rt = await getRuntimeByTenantId(MSM_TENANT);
  if (rt != null && (rt.tenantId !== MSM_TENANT || rt.channelType !== 'whatsapp' || rt.whatsappTransport !== 'wweb')) {
    throw Error('mecan_msm_wweb_unavailable');
  }
  // El agente dedicado puede estar vinculado directamente a tenant_config.
  // Nunca sustituir un canal explícito ni tomar el primer lock disponible.
  let numero = senderNumber(rt);
  if (rt == null) {
    const cfg = await db.collection('tenant_config').findOne({ _id: MSM_TENANT }, { projection: { numero: 1 } });
    numero = senderNumber({ displayPhoneNumber: cfg?.numero });
  }
  if (!numero) throw Error('mecan_msm_wweb_number_unavailable');
  const lockId = MSM_TENANT + ':' + numero;
  const [lock, policy] = await Promise.all([
    db.collection('wa_locks').findOne({ _id: lockId }, { projection: { state: 1, lastSeenAt: 1, updatedAt: 1, tenantId: 1, numero: 1, activeWwebEngine: 1 } }),
    db.collection('wa_wweb_policies').findOne({ _id: lockId }),
  ]);
  if (rt == null && (lock?.tenantId !== MSM_TENANT || String(lock.numero) !== numero ||
    lock.activeWwebEngine !== 'baileys')) throw Error('mecan_msm_wweb_unavailable');
  const state = effectiveSessionState(lock, policy, +now);
  return { tenantId: MSM_TENANT, numero, lockId, online: state === 'online' || state === 'active' };
}

// TTL limitado a las acciones creadas por este servicio, sin tocar otros envíos.
async function readyActions(db) {
  const actions = db.collection('wa_wweb_actions');
  if (!indexes.has(db)) {
    indexes.set(db, Promise.all([
      actions.createIndex({ msmExpiresAt: 1 }, { expireAfterSeconds: 0 }),
      actions.createIndex({ tenantId: 1, numero: 1, msmChat: 1, requestedAt: -1 }, { partialFilterExpression: { msmChat: { $exists: true } } }),
    ]).catch(error => { indexes.delete(db); throw error; }));
  }
  await indexes.get(db);
  return actions;
}

function action(channel, to, text, requestedBy, now, lifetime) {
  const { lockId, numero } = channel;
  return {
    lockId, tenantId: MSM_TENANT, numero, action: 'send_message', to, text,
    requestedBy, requestedAt: now, at: now, msmExpiresAt: new Date(+now + lifetime),
  };
}

function isPrivateNotice(text) {
  return typeof text === 'string' && (text.startsWith(OTP_PREFIX) || text.startsWith(ALERT) || text.includes('/recuperar-mecan#'));
}

// El agente registra también sus envíos automáticos. Omitir el código y el enlace
// antes de guardar el historial de actividad, incluso en el eco de message_create.
function protectAgentLog(tenantId, args) {
  if (tenantId !== MSM_TENANT) return;
  for (const row of [args.document, args.update?.$setOnInsert, args.update?.$set]) {
    if (row && isPrivateNotice(row.body)) {
      row.body = '[Aviso privado de Asisto]';
      row.bodyLength = row.body.length;
    }
  }
}

async function claimAction(actions, numero, query, update, options) {
  const now = new Date();
  const filter = { $and: [query, { lockId: MSM_TENANT + ':' + numero }, { $or: [
    { msmExpiresAt: { $exists: false } }, { msmExpiresAt: { $gt: now } },
  ] }] };
  const result = await actions.findOneAndUpdate(filter, update, { ...options, upsert: false });
  if (['mecan_account_phone_verification', 'mecan_account_password_reset'].includes(result?.requestedBy)) {
    await actions.updateOne({ _id: result._id, tenantId: MSM_TENANT, lockId: MSM_TENANT + ':' + numero },
      { $unset: { text: '', payload: '' } });
  }
  return result;
}

module.exports = { MSM_TENANT, OTP_PREFIX, RESET_URL, PAGE, ALERT, senderNumber, msmChannel, readyActions, action, isPrivateNotice, protectAgentLog, claimAction };
