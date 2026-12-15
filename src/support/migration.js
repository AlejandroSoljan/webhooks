// Asisto | Version: 5.00.363 | Fecha: 2026-12-14
// Additive, repeatable migration. No writes to existing Asisto collections.
const indexes = {
  support_devices: [{ key: { code: 1 }, unique: true, name: 'pairing_code' }, { key: { tenantId: 1, userId: 1 }, unique: true, partialFilterExpression: { state: 'approved' }, name: 'active_owner' }, { key: { expiresAt: 1 }, expireAfterSeconds: 0, name: 'expiry' }],
  support_sessions: [{ key: { tenantId: 1, userId: 1 }, unique: true, name: 'owner' }],
  support_auth: [{ key: { tenantId: 1, userId: 1 }, name: 'owner' }],
  support_settings: [{ key: { tenantId: 1, userId: 1 }, unique: true, name: 'owner' }],
  support_messages: [
    { key: { tenantId: 1, userId: 1, jid: 1, at: 1 }, name: 'conversation_range' },
    { key: { tenantId: 1, userId: 1, id: 1, fromMe: 1 }, name: 'message_origin' },
  ],
  support_contacts: [
    { key: { tenantId: 1, userId: 1, jid: 1 }, name: 'contact_address' },
    { key: { tenantId: 1, userId: 1, verifiedAlias: 1 }, name: 'verified_counterpart' },
  ],
  support_jobs: [{ key: { state: 1, dueAt: 1 }, name: 'queue' }, { key: { tenantId: 1, userId: 1 }, name: 'owner' }],
  support_history_requests: [{ key: { tenantId: 1, userId: 1, 'dates.start': 1, 'dates.end': 1 }, name: 'owner_range' }, { key: { expiresAt: 1 }, expireAfterSeconds: 0, name: 'expiry' }],
  support_drafts: [{ key: { tenantId: 1, userId: 1, updatedAt: -1 }, name: 'inbox' }],
  support_memory: [{ key: { tenantId: 1, userId: 1, jid: 1 }, unique: true, name: 'identity' }],
  support_usage: [{ key: { tenantId: 1, userId: 1, at: -1 }, name: 'owner_usage' }],
  support_transcripts: [{ key: { tenantId: 1, userId: 1, updatedAt: -1 }, name: 'owner_updated' }],
  support_audit: [{ key: { tenantId: 1, userId: 1, at: -1 }, name: 'owner_audit' }],
  support_integrations: [{ key: { tenantId: 1 }, unique: true, name: 'tenant' }],
  support_mail_settings: [{ key: { tenantId: 1, userId: 1 }, unique: true, name: 'owner' }],
  support_mail_attempts: [{ key: { tenantId: 1, userId: 1, at: -1 }, name: 'owner_recent' }, { key: { tenantId: 1, userId: 1, draftId: 1, at: -1 }, name: 'task_history' }],
  support_local_transcriptions: [{ key: { tenantId: 1, userId: 1, state: 1, createdAt: 1 }, name: 'owner_queue' }],
  support_leases: [],
};
async function migrate(db) {
  for (const [name, specs] of Object.entries(indexes)) {
    if (specs.length) await db.collection(name).createIndexes(specs);
  }
  await db.collection('support_migrations').updateOne({ _id: '001' }, { $setOnInsert: { appliedAt: new Date(), description: 'Isolated support intake' } }, { upsert: true });
}
module.exports = { migrate, indexes };
