// Asisto | Indicadores por dominio y período del Centro de aplicaciones
'use strict';

const HOUR = 3600000;
const DAY = 24 * HOUR;
const ZONE = 'America/Argentina/Buenos_Aires';

function range(from, to) {
  const today = new Date().toLocaleDateString('en-CA', {timeZone: ZONE});
  from = from || today.slice(0, 8) + '01';
  to = to || today;
  function midnight(day) {
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw Error('range');
    const at = new Date(day + 'T00:00:00-03:00');
    if (!Number.isFinite(+at) || at.toISOString().slice(0, 10) !== day) throw Error('range');
    return at;
  }
  const start = midnight(from), end = new Date(+midnight(to) + DAY);
  if (end <= start || end - start > 366 * DAY) throw Error('range');
  return {start, end, hour: from === to};
}

function buildSummary({start, end, hour}, devices, buckets, activeRows, notices) {
  const activeIds = new Set(activeRows.map(row => row._id));
  const step = hour ? HOUR : DAY;
  const series = [];
  const byKey = new Map();
  for (let time = +start; time < +end; time += step) {
    const iso = new Date(time - 3 * HOUR).toISOString();
    const at = hour ? iso.slice(0, 13).replace('T', ' ') + ':00' : iso.slice(0, 10);
    const point = {at, registered: 0, accepted: 0, failed: 0, counts: {}};
    series.push(point);
    byKey.set(at, point);
  }
  const summary = {registered: 0, active: 0, sessions: 0, opened: 0, accepted: 0, failed: 0};
  const registrations = [];
  for (const device of devices) {
    if (device.channel !== 'app') continue;
    if (device.installIds.some(id => activeIds.has(id))) summary.active++;
    // The oldest known registration in a verified group survives token changes.
    let first = Infinity;
    for (const member of device.members) {
      if (!member.createdAt) continue;
      const time = +new Date(member.createdAt);
      if (Number.isFinite(time)) first = Math.min(first, time);
    }
    if (first >= +start && first < +end) {
      series[Math.floor((first - start) / step)].registered++;
      summary.registered++;
      registrations.push({installId: device.installId, name: device.label || device.deviceName, at: new Date(first)});
    }
  }
  for (const {_id, count} of buckets) {
    byKey.get(_id.bucket).counts[_id.type] = count;
    if (_id.type === 'app_open') summary.sessions += count;
    if (_id.type === 'notification_open') summary.opened += count;
  }
  for (const {_id, accepted, failed} of notices) {
    Object.assign(byKey.get(_id), {accepted, failed});
    summary.accepted += accepted;
    summary.failed += failed;
  }
  registrations.sort((a, b) => b.at - a.at || a.installId.localeCompare(b.installId));
  return {series, hour, summary, latestRegistrations: registrations.slice(0, 5)};
}

function mountActivitySummary(app, {guard, access, wrap, getDb, list}) {
  app.get('/static/app-activity-chart.js', guard, (_req, res) =>
    res.type('js').sendFile(require('path').join(__dirname, 'app_activity_chart.js')));
  app.get('/api/customer-notifications/:tenant/center/summary', guard, access, wrap(async (req, res) => {
    let period;
    try { period = range(req.query.from, req.query.to); }
    catch { return res.status(400).json({error: 'Elegí un rango válido de hasta 366 días.'}); }
    const db = await getDb(), tenantId = req.centerTenant;
    const bounds = {$gte: period.start, $lt: period.end};
    const match = {$match: {tenantId, at: bounds}};
    const bucket = date => ({$dateToString: {
      date, format: period.hour ? '%Y-%m-%d %H:00' : '%Y-%m-%d', timezone: ZONE
    }});
    const activity = db.collection('customer_app_activity');
    const [devices, buckets, activeRows, notices] = await Promise.all([
      list(db, tenantId),
      activity.aggregate([match, {$group: {
        _id: {bucket: bucket('$at'), type: '$type'}, count: {$sum: 1}
      }}]).toArray(),
      activity.aggregate([match, {$group: {_id: '$installId'}}]).toArray(),
      db.collection('customer_app_notifications').aggregate([
        {$match: {tenantId, createdAt: bounds}},
        {$group: {_id: bucket('$createdAt'), accepted: {$sum: '$successCount'}, failed: {$sum: '$failureCount'}}}
      ]).toArray()
    ]);
    res.set('Cache-Control', 'no-store').json(buildSummary(period, devices, buckets, activeRows, notices));
  }));
}

module.exports = {range, buildSummary, mountActivitySummary};
