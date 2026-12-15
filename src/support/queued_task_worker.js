// Asisto | Version: 5.00.366 | Fecha: 2026-12-15
const { ObjectId } = require('mongodb');
const { fail, scopeOf, scopedId } = require('./core');
const { deviceLeaseId } = require('./devices');

const RECENT_MS = 48 * 60 * 60 * 1000;
const DESKTOP_WORK_GRACE_MS = 90000;
const RECOVERABLE_AUDIO_ERRORS = ['local_transcription_pending', 'transcription_provider_required'];
const LIVE_JOB = { dates: null, generatedRepairOnly: { $ne: true }, reviewMessageIds: { $exists: false }, desktopAudioReplay: { $ne: true } };
const VALID_CHAT = /^(?:\d+@(s\.whatsapp\.net|lid)|\d+(?:-\d+)?@g\.us)$/;

async function approvedOwner(service, scope, deviceId) {
  if (!scope.tenantId || !ObjectId.isValid(scope.userId)) return null;
  const [user, device] = await Promise.all([
    service.db.collection('users').findOne({
      _id: new ObjectId(scope.userId), tenantId: scope.tenantId, isLocked: { $ne: true },
    }),
    service.col('devices').findOne({
      ...scope, state: 'approved', expiresAt: { $gt: service.now() }, ...(deviceId ? { _id: deviceId } : {}),
    }, { projection: { _id: 1 } }),
  ]);
  if (!user || !device) return null;
  try {
    const effective = scopeOf({ ...user, uid: scope.userId });
    return effective.tenantId === scope.tenantId && effective.userId === scope.userId ? device : null;
  } catch {
    return null;
  }
}

async function hasRecentEvidence(service, scope, jid, since, now) {
  const [session, config, rows] = await Promise.all([
    service.col('sessions').findOne(scope, { projection: { historyResumeAt: 1 } }),
    service.config(scope),
    service.col('messages').find({
      ...scope, jid, taskExcluded: { $ne: true }, contentTooLarge: { $ne: true },
      at: { $gte: since, $lte: new Date(+now + 5 * 60000) }, receivedAt: { $gte: since, $lte: now },
      $or: [{ historical: false }, { catchup: true }],
    }, { projection: { jid: 1, name: 1, payload: 1, at: 1, receivedAt: 1, historical: 1, catchup: 1, historyResumeAt: 1 } })
      .sort({ at: -1 }).limit(40).toArray(),
  ]);
  for (const row of rows) {
    if (!service.liveEvidence(scope, row, session?.historyResumeAt) || await service.excludedChat(scope, row, config)) continue;
    if (String(service.vault.open(row.payload, row._id).text || '').trim()) return true;
  }
  return false;
}

function createQueuedTaskWorker({ getService, scanLimit = 40, workLimit = 2 }) {
  let running = false;
  // Continue across ticks, including scopes with a working desktop or revoked
  // access, so the first page cannot keep other owners waiting indefinitely.
  let after = null;
  async function tick() {
    if (running) return 0;
    running = true;
    try {
      const service = await getService();
      const now = service.now(), since = new Date(+now - RECENT_MS);
      const filter = {
        ...LIVE_JOB, dueAt: { $gte: since, $lte: now },
        $and: [{ $or: [
          { state: 'pending' },
          { state: 'processing', leaseUntil: { $lte: now } },
          { state: 'failed', error: { $in: RECOVERABLE_AUDIO_ERRORS }, offlineRecoveryAt: { $exists: false } },
        ] }],
      };
      if (after) filter.$and.push({ $or: [{ dueAt: { $gt: after.dueAt } }, { dueAt: after.dueAt, _id: { $gt: after._id } }] });
      const candidates = await service.col('jobs').find(filter, {
        projection: { tenantId: 1, userId: 1, jid: 1, dueAt: 1, generation: 1, state: 1, error: 1 },
      }).sort({ dueAt: 1, _id: 1 }).limit(scanLimit).toArray();
      let processed = 0, scanned = 0;
      for (const job of candidates) {
        if (processed >= workLimit) break;
        after = job;
        scanned++;
        const scope = { tenantId: job.tenantId, userId: job.userId };
        if (!VALID_CHAT.test(job.jid || '') || job._id !== scopedId(scope, 'job', job.jid, 'live')) continue;
        const leaseId = deviceLeaseId(scope);
        const canTakeJob = async () => {
          const checkedAt = service.now();
          const overdue = +job.dueAt <= +checkedAt - DESKTOP_WORK_GRACE_MS;
          if (!overdue && await service.col('leases').findOne({
            _id: leaseId, ...scope, source: 'desktop', until: { $gt: checkedAt },
          }, { projection: { _id: 1 } })) return false;
          // A fresh heartbeat does not prove /work is progressing. An actual,
          // unexpired task claim is evidence that work for this owner is active.
          return !await service.col('jobs').findOne({
            ...scope, state: 'processing', leaseUntil: { $gt: checkedAt },
          }, { projection: { _id: 1 } });
        };
        if (!await canTakeJob()) continue;
        const device = await approvedOwner(service, scope);
        if (!device || !await hasRecentEvidence(service, scope, job.jid, since, now)) continue;
        if (!await canTakeJob() || !await approvedOwner(service, scope, device._id)) continue;
        const assertOwner = async () => {
          if (!await approvedOwner(service, scope, device._id)) fail('access_revoked', 403);
        };
        if (job.state === 'failed') {
          const retryAt = service.now();
          const rescued = await service.col('jobs').updateOne({
            ...scope, ...LIVE_JOB, _id: job._id, generation: job.generation, state: 'failed', error: job.error,
            dueAt: job.dueAt, offlineRecoveryAt: { $exists: false },
          }, {
            $set: { state: 'pending', attempts: 0, dueAt: retryAt, offlineRecoveryAt: retryAt },
            $inc: { generation: 1 },
            $unset: { claim: '', leaseUntil: '', error: '', completedAt: '' },
          });
          if (!rescued.modifiedCount) continue;
        }
        if (await service.runOne(assertOwner, { ...scope, ...LIVE_JOB, _id: job._id, dueAt: { $gte: since, $lte: service.now() } })) processed++;
      }
      if (scanned === candidates.length && candidates.length < scanLimit) after = null;
      return processed;
    } finally {
      running = false;
    }
  }
  return { tick };
}

function startQueuedTaskWorker({ getService, intervalMs = 20000 }) {
  const { tick } = createQueuedTaskWorker({ getService });
  const timer = setInterval(() => {
    tick().catch(error => {
      // Don't include job contents, IDs, credentials or an external response.
      console.error('Asisto queued task worker:', error?.name || 'Error');
    });
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

module.exports = { createQueuedTaskWorker, startQueuedTaskWorker };
