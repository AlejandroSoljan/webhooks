// Asisto | Acceso de lectura con clave del titular o de la ventana QR · 5.00.388
'use strict';
const { randomBytes, createHash, createHmac, timingSafeEqual } = require('node:crypto');
const { groupsFor } = require('./billing_subscriptions');
const { canonical, fail } = require('./billing_cycles');

const digest = key => createHash('sha256').update(key).digest();
const denied = () => fail(403, 'El enlace de consumos no es válido o fue revocado.');
const owners = ['dominio','tenantId','domain'];
const keyNames = ['apiKey','apikey','api_key','key'];
function webRequest(req, page) {
  const allowed = page ? [...owners,...keyNames] : [...owners,'format','compare','period'];
  const q = req.query;
  if (req.get('x-tenant-id') || Object.keys(q).some(k => !allowed.includes(k) || typeof q[k] !== 'string')) denied();
  const ids = owners.filter(k => q[k] !== undefined);
  const keys = keyNames.filter(k => q[k] !== undefined);
  if (ids.length !== 1 || keys.length > 1) denied();
  const owner = canonical(q[ids[0]]);
  if (!/^[A-Z0-9][A-Z0-9_-]{0,59}$/.test(owner)) denied();
  const header = req.get('x-api-key');
  if (page && keys.length && header !== undefined) denied();
  if (page && !keys.length && header === undefined) return { owner };
  const key = keys.length ? q[keys[0]] : header;
  if (typeof key !== 'string' || !key.trim()) denied();
  return { owner, key, viaHeader:page && !keys.length };
}

// Mantener el formato de las firmas de 5.00.387. La integración QR tiene un
// contexto propio para invalidar sólo sus enlaces al rotar WWEB_API_KEY.
function signedAccess(owner, key, source) {
  const secret = process.env.AUTH_COOKIE_SECRET;
  const proof = secret ? 'v1.' + createHmac('sha256',secret)
    .update(JSON.stringify(['asisto:billing:'+source+':v1',owner,key])).digest('base64url') : '';
  return { key, proof };
}

// La clave se busca únicamente en el titular solicitado. Nunca buscar un dominio por clave.
async function domainAccess(db, owner) {
  const docs = await db.collection('tenant_config').find({ _id: owner }, {
    projection:{ key:1 }, collation:{ locale:'en', strength:2 }
  }).limit(2).toArray();
  if (docs.length !== 1) return null;
  const value = docs[0].key;
  const key = typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
  return key ? signedAccess(owner,key,'read') : null;
}

async function verifyLink(db, owner, key) {
  const received = digest(key);
  const matches = access => access && (timingSafeEqual(received,digest(access.key)) ||
    (access.proof && timingSafeEqual(received,digest(access.proof))));
  const qrKey = String(process.env.WWEB_API_KEY || '').trim();
  const qr = qrKey && signedAccess(owner,qrKey,'qr');
  const access = matches(qr) ? qr : await domainAccess(db,owner);
  if (matches(access)) {
    if (!(await groupsFor(db)).some(g=>g.owner===owner)) denied();
    if (!access.proof) fail(503,'No se configuró la firma de consumos en el servidor.');
    return access.proof;
  }
  // Mantener los enlaces privados de 5.00.386 sin modificar ni emitir registros.
  if (!/^[a-zA-Z0-9_-]{43}$/.test(key)) denied();
  const record = await db.collection('billing_web_links').findOne({ _id:owner }, { projection:{ hash:1 } });
  if (!/^[0-9a-f]{64}$/.test(record?.hash) || !timingSafeEqual(received,Buffer.from(record.hash,'hex'))) denied();
  return key;
}

const address = (owner,key) => '/mis-consumos?dominio=' + encodeURIComponent(owner) + '#apiKey=' + key;

async function manageLink(db, owner, input, user) {
  if (!/^[A-Z0-9][A-Z0-9_-]{0,59}$/.test(owner) || !(await groupsFor(db)).some(g=>g.owner===owner)) {
    fail(404,'Dominio principal inexistente.');
  }
  const links = db.collection('billing_web_links');
  const { action, revision } = input || {};
  if (action === 'status') {
    const current = await links.findOne({ _id:owner });
    const access = await domainAccess(db,owner);
    return { ok:true, active:!!current?.hash, revision:current?.revision || 0,
      ...(access?.proof ? { domainKey:true, path:address(owner,access.proof) } : {}) };
  }
  if (!['issue','revoke'].includes(action) || !Number.isSafeInteger(revision) || revision < 0) fail(400,'Acción inválida.');
  const key = action === 'issue' ? randomBytes(32).toString('base64url') : null;
  const change = { hash:key ? digest(key).toString('hex') : null, updatedAt:new Date(), updatedBy:user.uid };
  const conflict = () => fail(409,'El acceso cambió. Cerrá esta ventana y volvé a abrirla.');
  try {
    const result = await links.updateOne({ _id:owner, revision }, { $set:change, $inc:{ revision:1 } }, { upsert:revision === 0 });
    if (!result.matchedCount && !result.upsertedCount) conflict();
  } catch (err) {
    if (err.code === 11000) conflict();
    throw err;
  }
  return { ok:true, active:!!key, revision:revision+1, ...(key ? { path:address(owner,key) } : {}) };
}

module.exports = { webRequest, verifyLink, manageLink, address };
