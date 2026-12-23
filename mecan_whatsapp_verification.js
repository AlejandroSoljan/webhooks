'use strict';

const MSM_TENANT = 'MSM';
const CODE_TTL_MS = 10 * 60 * 1000;

function normalizeRecipient(value) {
  const raw = String(value || '').trim();
  if (!raw.startsWith('+')) return '';
  const digits = raw.slice(1).replace(/\D/g, '');
  return digits.length >= 10 && digits.length <= 15 && digits[0] !== '0' ? digits : '';
}

function senderNumber(runtime) {
  const source = String(runtime?.displayPhoneNumber || runtime?.phoneNumberId || '').trim();
  const wweb = /^wweb:[^:]+:(.+)$/i.exec(source);
  return (wweb ? wweb[1] : source).replace(/\D/g, '');
}

function createMecanWhatsAppSender({ getDb, getRuntimeByTenantId, now = () => new Date() }) {
  if (typeof getDb !== 'function' || typeof getRuntimeByTenantId !== 'function') throw new TypeError('mecan_whatsapp_dependencies_required');
  let indexes;
  return async function sendMecanWhatsAppCode(phone, code) {
    const to = normalizeRecipient(phone);
    if (!to || !/^\d{6}$/.test(String(code || ''))) throw new Error('mecan_whatsapp_input_invalid');
    const runtime = await getRuntimeByTenantId(MSM_TENANT);
    if (runtime?.channelType !== 'whatsapp' || runtime?.whatsappTransport !== 'wweb') throw new Error('mecan_msm_wweb_unavailable');
    const numero = senderNumber(runtime);
    if (!numero) throw new Error('mecan_msm_wweb_number_unavailable');

    const db = await getDb();
    if (db.databaseName !== 'Cluster0') throw new Error('central_database_required');
    if (!indexes) indexes = db.collection('wa_wweb_actions').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }).catch(error => { indexes = null; throw error; });
    await indexes;

    const at = now();
    const message = `Mecan: tu código para verificar el teléfono es ${code}. Vence en 10 minutos. No lo compartas. Si no solicitaste este código, ignorá este mensaje.`;
    await db.collection('wa_wweb_actions').insertOne({
      lockId: `${MSM_TENANT}:${numero}`,
      tenantId: MSM_TENANT,
      numero,
      action: 'send_message',
      to: `+${to}`,
      text: message,
      payload: { to: `+${to}`, text: message },
      requestedBy: 'mecan_account_phone_verification',
      requestedAt: at,
      at,
      expiresAt: new Date(at.getTime() + CODE_TTL_MS),
    });
    return { queued: true };
  };
}

module.exports = { MSM_TENANT, normalizeRecipient, senderNumber, createMecanWhatsAppSender };
