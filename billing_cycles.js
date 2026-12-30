// Asisto | Facturación por titular, 5.00.385 | 2026-12-30
'use strict';

const { groupsFor } = require('./billing_subscriptions');
const { buildMonetizationSummary } = require('./monetization_engine');
const START = '2026-12';
const DEFAULT_MINIMUM = 10000;
const iso = d => new Date(d).toISOString().slice(0, 10);
const monthAt = (date, offset) => {
  const [y, m] = date.split('-').map(Number);
  return iso(Date.UTC(y, m - 1 + offset, 1)).slice(0, 7);
};

function fail(status, message) {
  throw Object.assign(new Error(message), { status, publicMessage: message });
}

// La clave YYYY-MM identifica el mes en que comienza el ciclo, en Argentina.
function periods(key, now = new Date()) {
  const today = iso(now.getTime() - 3 * 3600000);
  const current = monthAt(today, Number(today.slice(8)) < 20 ? -1 : 0);
  const choices = Array.from({ length: 24 }, (_, i) => monthAt(current, -i));
  if (key === undefined || key === '') key = current;
  if (!choices.includes(key)) fail(400, 'Período inválido o fuera del historial.');
  const range = k => {
    const from = k + '-20', to = monthAt(k, 1) + '-19';
    return { key: k, from, to, cut: to < today ? to : today, open: k === current };
  };
  const active = range(key), previous = range(monthAt(key, -1));
  if (active.open) {
    const matched = iso(Date.parse(previous.from) + Date.parse(active.cut) - Date.parse(active.from));
    if (matched < previous.to) previous.cut = matched;
  }
  return { active, previous, choices: choices.map(range) };
}

function minimumFor(doc, key) {
  const revision = (doc?.history || []).filter(item => item.since <= key).at(-1);
  return revision?.amount ?? (key >= START ? DEFAULT_MINIMUM : 0);
}

async function setMinimum(db, owner, input, user, now = new Date()) {
  const { amount, revision, period } = input || {};
  const { active } = periods(period, now);
  if (!period || !active.open) fail(409, 'El período ya cerró. Actualizá el listado.');
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || amount > 999999999 ||
      Number(amount.toFixed(2)) !== amount || !Number.isSafeInteger(revision) || revision < 0) {
    fail(400, 'Ingresá un importe válido en pesos con hasta dos decimales.');
  }
  if (!(await groupsFor(db)).some(g => g.owner === owner)) fail(404, 'Titular inexistente.');
  const entry = { since: period, amount, at: now, by: String(user.uid || user.username) };
  try {
    const result = await db.collection('billing_minimums').updateOne(
      { _id: owner, revision }, { $push: { history: entry }, $inc: { revision: 1 } }, { upsert: revision === 0 });
    if (result.matchedCount || result.upsertedCount) return { ok: true, amount, revision: revision + 1 };
  } catch (err) {
    if (err.code !== 11000) throw err;
  }
  fail(409, 'Otra persona modificó el mínimo. Actualizá el listado.');
}

const cents = value => Math.round((value + Number.EPSILON) * 100);
const pesos = value => value / 100;
const canonical = id => String(id || '').trim().toUpperCase();

function summarize(groups, configs, minimums, period, fx, ai, api, other) {
  const byId = new Map();
  for (const group of groups) {
    const cfg = configs.get(group.owner);
    const min = minimums.get(group.owner);
    const row = {
      owner: group.owner, company: group.company, domains: group.domains,
      enabled: cfg?.billingEnabled === true, revision: min?.revision || 0,
      minimum: minimumFor(min, period.key), messages: 0, windows: 0, tokens: 0,
      aiUsd: 0, wa: 0, extra: 0, warning: '', unpriced: 0
    };
    for (const id of group.domains) byId.set(id, row);
  }
  function add(row, field, amounts) {
    for (const [currency, amount] of Object.entries(amounts || {})) {
      if (amount === 0) continue;
      const rate = currency === 'ARS' ? 1 : currency === 'USD' && fx.rate > 0 ? fx.rate : null;
      if (!rate || !Number.isFinite(amount)) row.warning = 'Revisar moneda o cotización';
      else row[field] += amount * rate;
    }
  }
  for (const item of ai.items) {
    const row = byId.get(canonical(item.tenantId));
    if (!row) continue;
    row.tokens += item.total_tokens;
    row.aiUsd += item.billed_cost;
    row.unpriced += item.unpriced_events;
    if (item.unpriced_events || (!item.billing_configured && item.total_tokens)) row.warning = 'Revisar tarifa de IA';
  }
  for (const item of api.byTenant) {
    const row = byId.get(canonical(item.tenantId));
    if (!row) continue;
    row.windows += item.windows;
    row.messages += item.messages;
    add(row, 'wa', item.byCurrency);
  }
  for (const item of other.byDomain) {
    const row = byId.get(canonical(item.tenantId));
    if (row) add(row, 'extra', item.billedAmount);
  }
  return groups.map(group => {
    const row = byId.get(group.owner);
    row.aiUsd = Number(row.aiUsd.toFixed(6));
    row.ai = 0;
    add(row, 'ai', { USD: row.aiUsd });
    // Cada partida se muestra en centavos y el pie suma los importes visibles.
    for (const k of ['wa','ai','extra']) row[k] = pesos(cents(row[k]));
    const used = cents(row.wa) + cents(row.ai) + cents(row.extra);
    const adjustment = row.enabled ? Math.max(0, cents(row.minimum) - used) : 0;
    row.usage = pesos(used);
    row.adjustment = pesos(adjustment);
    row.total = row.enabled ? pesos(used + adjustment) : 0;
    if (row.warning) {
      row.usage = row.wa = row.ai = row.extra = null;
      if (row.enabled) row.total = row.adjustment = null;
    }
    return row;
  });
}

const visible = row => {
  const { owner, enabled, minimum, messages, windows, wa, ai, extra, aiUsd, usage, adjustment, total, warning } = row;
  return { owner, enabled, minimum, messages, windows, wa, ai, extra, aiUsd, usage, adjustment, total, warning };
};

function totals(rows) {
  const active = rows.filter(r => r.enabled);
  const result = { count: active.length, excluded: rows.length - active.length, pending: active.filter(r => r.warning).length };
  for (const k of ['messages','windows','usage','wa','ai','extra','adjustment','total']) {
    result[k] = active.some(r => r[k] == null) ? null : pesos(active.reduce((sum, r) => sum + cents(r[k]), 0));
  }
  return result;
}

async function report(db, { owner, key, compare, admin, now }, rates) {
  const { active, previous, choices } = periods(key, now);
  const all = await groupsFor(db);
  const groups = admin && !owner ? all : all.filter(g => g.owner === owner);
  if (!groups.length) fail(403, 'El resumen está disponible para el dominio principal.');
  const owners = groups.map(g => g.owner);
  const scope = [...new Set(groups.flatMap(g => g.domains))];
  // Los IDs se normalizan en la agrupación. Conservar la grafía de los IDs históricos.
  const raw = await db.collection('tenant_config').find(
    { _id: { $in: scope } }, { projection: { _id: 1 }, collation: { locale: 'en', strength: 2 } }
  ).toArray();
  for (const { _id } of raw) if (scope.includes(canonical(_id)) && !scope.includes(_id)) scope.push(_id);
  const [settings, minimums, quote] = await Promise.all([
    db.collection('monetization_config').find({ _id: { $in: owners } }, { projection: { billingEnabled: 1 } }).toArray(),
    db.collection('billing_minimums').find({ _id: { $in: owners } }).toArray(),
    rates.loadOfficialUsdArsRate(db)
  ]);
  const fx = { rate: quote.ok ? quote.rate : 0, date: quote.quotedDate || '', stale: !!quote.stale };
  const index = docs => new Map(docs.map(d => [d._id, d]));
  async function load(period) {
    const args = { db, scope, from: period.from, to: period.cut };
    const [ai, api] = await Promise.all([
      rates.buildTokenSummary(args),
      rates.buildApiMessageWindowBilling({ ...args, includeDetails: false })
    ]);
    const windowTenants = api.byTenant.filter(r => r.windows || r.messages).map(r => r.tenantId);
    const other = await buildMonetizationSummary({ ...args, windowTenants });
    const rows = summarize(groups, index(settings), index(minimums), period, fx, ai, api, other);
    return { period, rows: admin ? rows : rows.map(visible), totals: totals(rows) };
  }
  const result = { ok: true, choices, fx, ...await load(active) };
  if (compare) result.previous = await load(previous);
  return result;
}

module.exports = { periods, minimumFor, setMinimum, report, summarize, totals, canonical, fail, DEFAULT_MINIMUM };
