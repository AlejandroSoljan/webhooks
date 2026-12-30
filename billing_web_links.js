// Asisto | Enlaces de lectura para aplicaciones externas · 5.00.386
'use strict';
const { randomBytes, createHash, timingSafeEqual } = require('node:crypto');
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
  if (page && !keys.length) return { owner };
  const key = page ? q[keys[0]] : req.get('x-api-key');
  if (typeof key !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(key)) denied();
  return { owner, key };
}

async function verifyLink(db, owner, key) {
  const record = await db.collection('billing_web_links').findOne({ _id:owner }, { projection:{ hash:1 } });
  if (!/^[0-9a-f]{64}$/.test(record?.hash) || !timingSafeEqual(digest(key),Buffer.from(record.hash,'hex'))) denied();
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
    return { ok:true, active:!!current?.hash, revision:current?.revision || 0 };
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
