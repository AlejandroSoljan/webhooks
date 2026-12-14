// Asisto | Version: 5.00.365 | Fecha: 2026-12-14
const crypto = require('node:crypto');
const { fail, text, scopedId } = require('./core');
async function mode(service, scope) { return (await service.col('settings').findOne(scope))?.transcriptionMode === 'local' ? 'local' : 'api'; }
async function requireLocal(service, scope, row) {
  if (await mode(service, scope) !== 'local') return false;
  const job = await service.col('local_transcriptions').findOneAndUpdate({ _id: row._id, ...scope },
    { $setOnInsert: { ...scope, jid: row.jid, state: 'pending', createdAt: service.now() } },
    { upsert: true, returnDocument: 'after', projection: { state: 1 } });
  if (job?.state === 'failed') fail('local_transcription_unavailable', 422);
  fail('local_transcription_pending', 409);
}
async function settings(service, scope, body) {
  if (body.mode !== undefined) {
    if (!['local', 'api'].includes(body.mode)) fail('invalid_transcription_mode');
    await service.col('settings').updateOne(scope, { $set: { transcriptionMode: body.mode, updatedAt: service.now() } }, { upsert: true });
    await service.audit(scope, 'transcription_mode_changed', body.mode);
    // Resume work that was waiting for an explicitly selected provider.
    await service.col('jobs').updateMany({ ...scope, error: { $in: ['local_transcription_pending', 'transcription_provider_required', 'transcription_failed'] } }, { $set: { state: 'pending', attempts: 0, dueAt: service.now() }, $unset: { error: '' } });
  }
  if (body.retry === true) await service.col('local_transcriptions').updateMany({ ...scope, state: 'failed' }, { $set: { state: 'pending' }, $unset: { error: '', claim: '', leaseUntil: '' } });
  const counts = await service.col('local_transcriptions').aggregate([{ $match: scope }, { $group: { _id: '$state', count: { $sum: 1 } } }]).toArray();
  const last = await service.col('local_transcriptions').findOne({ ...scope, state: 'failed' }, { sort: { updatedAt: -1 }, projection: { error: 1 } });
  return { mode: await mode(service, scope), language: 'es', counts, lastError: last?.error || null };
}
async function next(service, scope) {
  if (await mode(service, scope) !== 'local') return { job: null };
  const claim = crypto.randomUUID();
  const job = await service.col('local_transcriptions').findOneAndUpdate({ ...scope, $or: [{ state: 'pending' }, { state: 'processing', leaseUntil: { $lt: service.now() } }] }, { $set: { state: 'processing', claim, leaseUntil: new Date(+service.now() + 20 * 60000), updatedAt: service.now() } }, { sort: { createdAt: 1 }, returnDocument: 'after' });
  if (!job) return { job: null };
  const row = await service.col('messages').findOne({ _id: job._id, ...scope });
  if (!row || await service.excludedChat(scope, row)) {
    await service.col('local_transcriptions').updateOne({ _id: job._id, ...scope, claim }, { $set: { state: 'skipped' } }); return { job: null };
  }
  const payload = service.vault.open(row.payload, row._id);
  if (payload.transcribed) {
    await service.col('local_transcriptions').updateOne({ _id: job._id, ...scope, claim }, { $set: { state: 'done' } }); return { job: null };
  }
  return { job: { id: row._id, claim, raw: payload.raw, audio: row.audio } };
}
async function complete(service, scope, body) {
  if (await mode(service, scope) !== 'local') fail('local_transcription_disabled', 409);
  const job = await service.col('local_transcriptions').findOne({ _id: text(body.id, 64), ...scope, claim: body.claim, state: 'processing', leaseUntil: { $gt: service.now() } });
  if (!job) fail('local_transcription_claim_lost', 409);
  if (body.error) {
    const failed = await service.col('local_transcriptions').updateOne({ _id: job._id, ...scope, claim: body.claim, state: 'processing' },
      { $set: { state: 'failed', error: text(body.error, 160), updatedAt: service.now() }, $unset: { claim: '', leaseUntil: '' } });
    if (!failed.matchedCount) fail('local_transcription_claim_lost', 409);
    await service.enqueue(scope, job.jid, 0);
    return { saved: false };
  }
  const transcript = text(body.text, 50000);
  if (!transcript.trim()) fail('local_transcription_empty');
  const row = await service.col('messages').findOne({ _id: job._id, ...scope });
  if (!row) fail('not_found', 404);
  const payload = service.vault.open(row.payload, row._id);
  if (!payload.transcribed) {
    payload.text = transcript; payload.transcribed = true; payload.transcriptionProvider = 'local';
    await service.col('messages').updateOne({ _id: row._id, ...scope }, { $set: { payload: service.vault.seal(payload, row._id) } });
    const fingerprint = service.audioFingerprint(row, payload);
    if (fingerprint) { const id = scopedId(scope, 'transcript', fingerprint); await service.col('transcripts').updateOne({ _id: id, ...scope }, { $set: { fingerprint, state: 'done', model: 'faster-whisper-small-int8-es', payload: service.vault.seal({ text: transcript }, id), updatedAt: service.now() } }, { upsert: true }); }
    await service.col('usage').updateOne({ _id: 'local:' + row._id, ...scope }, { $setOnInsert: { kind: 'transcription', model: 'faster-whisper-small-int8-es', provider: 'local', result: 'ok', costUsd: 0, inputTokens: 0, outputTokens: 0, audioSeconds: row.audio?.seconds || 0, at: service.now() } }, { upsert: true });
  }
  await service.col('local_transcriptions').updateOne({ _id: job._id, ...scope, claim: body.claim }, { $set: { state: 'done', updatedAt: service.now() }, $unset: { raw: '', error: '' } });
  await service.enqueue(scope, row.jid, 0);
  return { saved: true };
}
module.exports = { mode, requireLocal, settings, next, complete };
