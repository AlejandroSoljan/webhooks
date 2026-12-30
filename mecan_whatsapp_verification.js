'use strict';

const { MSM_TENANT, OTP_PREFIX, RESET_URL, senderNumber, msmChannel, readyActions, action } = require('./msm_wweb');
const CODE_TTL_MS = 10 * 60 * 1000;

function normalizeRecipient(value) {
  const raw = String(value || '').trim();
  if (!/^\+?[\d ()-]+$/.test(raw)) return '';
  const digits = raw.replace(/\D/g, '');
  if (!raw.startsWith('+') && /^[1-9]\d{9}$/.test(digits)) return '549' + digits;
  if (/^54[1-9]\d{9}$/.test(digits)) return '549' + digits.slice(2);
  if (digits.startsWith('54')) return /^549[1-9]\d{9}$/.test(digits) ? digits : '';
  return raw.startsWith('+') && /^[1-9]\d{9,14}$/.test(digits) ? digits : '';
}

function createMecanWhatsAppSender({ getDb, getRuntimeByTenantId, now = () => new Date() }) {
  if (typeof getDb !== 'function' || typeof getRuntimeByTenantId !== 'function') throw new TypeError('mecan_whatsapp_dependencies_required');
  return async function sendMecanWhatsApp(phone, code, purpose = 'register') {
    const to = normalizeRecipient(phone);
    const reset = purpose === 'reset';
    const valid = reset
      ? typeof code === 'string' && code.startsWith(RESET_URL) && /^[\w-]{43}$/.test(code.slice(RESET_URL.length))
      : purpose === 'register' && /^\d{6}$/.test(String(code || ''));
    if (!to || !valid) throw new Error('mecan_whatsapp_input_invalid');
    const db = await getDb();
    if (db.databaseName !== 'Cluster0') throw new Error('central_database_required');
    const at = now();
    const channel = await msmChannel(db, getRuntimeByTenantId, at);
    if (!channel.online || to === channel.numero) throw Error('mecan_msm_wweb_unavailable');
    const message = reset
      ? 'Mecan · Cambiá tu contraseña con este enlace de un solo uso. Vence en 10 minutos. No lo compartas. Si no lo pediste, ignorá el mensaje.\n\n' + code
      : OTP_PREFIX + code + '. Vence en 10 minutos. No lo compartas. Si no solicitaste este código, ignorá este mensaje.';
    const actions = await readyActions(db);
    const requestedBy = reset ? 'mecan_account_password_reset' : 'mecan_account_phone_verification';
    await actions.insertOne(action(channel, '+' + to, message, requestedBy, at, CODE_TTL_MS));
    return { queued: true };
  };
}

module.exports = { MSM_TENANT, normalizeRecipient, senderNumber, createMecanWhatsAppSender };
