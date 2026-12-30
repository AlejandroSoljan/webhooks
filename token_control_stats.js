// Asisto | Version: 5.00.262 | Fecha: 2026-09-26
// token_control_stats.js
// Panel y API para control de tokens por dominio, conversación y pedido completado.
 
const { ObjectId } = require("mongodb");

const { getDb } = require("./db");
const { listMonetizationTenants } = require('./monetization_config');
const { textModelPrice } = require('./openai_model_pricing');
const { costExpression, costGroupFields } = require('./provider_cost');

// Tarifas reales por defecto para Ayuda cuando usa gpt-5.6-luna.
// Se expresan por 1K tokens para mantener el mismo esquema del panel.
// Se pueden sobreescribir por dominio con token_cost_help_*_per_1k.
const DEFAULT_HELP_COST_INPUT_PER_1K = toPositiveNumber(process.env.TOKEN_COST_HELP_INPUT_PER_1K) || 0.0002;
const DEFAULT_HELP_COST_OUTPUT_PER_1K = toPositiveNumber(process.env.TOKEN_COST_HELP_OUTPUT_PER_1K) || 0.0012;
// Internal USD costs for ALSO's WhatsApp ticket analysis, per 1K tokens.
const TASKS_WS_COST_MODEL = String(process.env.TOKEN_COST_TASKS_WS_MODEL || 'gpt-5.4').trim().toLowerCase();
const TASKS_WS_MODEL_PATTERN = new RegExp(`^${TASKS_WS_COST_MODEL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:-\\d{4}|$)`);
const TASKS_WS_COST_INPUT_PER_1K = toPositiveNumber(process.env.TOKEN_COST_TASKS_WS_INPUT_PER_1K) || 0.0025;
const TASKS_WS_COST_OUTPUT_PER_1K = toPositiveNumber(process.env.TOKEN_COST_TASKS_WS_OUTPUT_PER_1K) || 0.015;
const TASKS_WS_LUNA_INPUT_PER_1K = toPositiveNumber(process.env.TOKEN_COST_TASKS_WS_LUNA_INPUT_PER_1K) || 0.0002;
const TASKS_WS_LUNA_OUTPUT_PER_1K = toPositiveNumber(process.env.TOKEN_COST_TASKS_WS_LUNA_OUTPUT_PER_1K) || 0.0012;
const OFFICIAL_USD_RATE_CACHE_MS = 30 * 60 * 1000;
let officialUsdRateCache = null;


function esc(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function parseDateStart(raw) {
  const s = String(raw || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  return new Date(`${s}T00:00:00.000-03:00`);
}

function parseDateEnd(raw) {
  const s = String(raw || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  return new Date(`${s}T23:59:59.999-03:00`);
}

function parseBuenosAiresRange(from = "", to = "") {
  const validDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || "").trim());
  const start = validDate(from) ? new Date(`${String(from).trim()}T00:00:00.000-03:00`) : null;
  let end = null;
  if (validDate(to)) {
    const nextDay = new Date(`${String(to).trim()}T00:00:00.000-03:00`);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    end = nextDay;
  }
  return { start, end };
}

async function loadOfficialUsdArsRate(db) {
  const now = Date.now();
  if (officialUsdRateCache && now - officialUsdRateCache.cachedAt < OFFICIAL_USD_RATE_CACHE_MS) {
    return officialUsdRateCache.value;
  }
  try {
    const response = await fetch("https://api.bcra.gob.ar/estadisticascambiarias/v1.0/Cotizaciones", {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(6000)
    });
    if (!response.ok) throw new Error(`BCRA HTTP ${response.status}`);
    const payload = await response.json();
    const usd = (payload?.results?.detalle || []).find((item) => String(item?.codigoMoneda || "").toUpperCase() === "USD");
    const rate = Number(usd?.tipoCotizacion || 0);
    if (!Number.isFinite(rate) || rate <= 0) throw new Error("Cotización USD inválida");
    const value = {
      ok: true,
      pair: "USD/ARS",
      rate,
      quotedDate: String(payload?.results?.fecha || ""),
      source: "BCRA",
      fetchedAt: new Date().toISOString(),
      stale: false
    };
    await db.collection("exchange_rates").updateOne(
      { _id: "BCRA_USD_ARS" },
      { $set: { ...value, updatedAt: new Date() } },
      { upsert: true }
    );
    officialUsdRateCache = { cachedAt: now, value };
    return value;
  } catch (error) {
    const saved = await db.collection("exchange_rates").findOne({ _id: "BCRA_USD_ARS" });
    if (Number(saved?.rate || 0) > 0) {
      const value = {
        ok: true,
        pair: "USD/ARS",
        rate: Number(saved.rate),
        quotedDate: String(saved.quotedDate || ""),
        source: String(saved.source || "BCRA"),
        fetchedAt: saved.fetchedAt || saved.updatedAt || null,
        stale: true
      };
      officialUsdRateCache = { cachedAt: now, value };
      return value;
    }
    return { ok: false, pair: "USD/ARS", rate: 0, source: "BCRA", error: String(error?.message || error) };
  }
}

function toPositiveNumber(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function taskTokenSum(modelPattern, tokenField, channelField) {
  return { $sum: { $cond: [{ $and: [
    { $eq: ["$kind", "message"] },
    { $eq: [channelField, "whatsapp_tasks"] },
    { $regexMatch: { input: { $ifNull: ["$model", ""] }, regex: modelPattern } }
  ] }, { $ifNull: [tokenField, 0] }, 0] } };
}

function audioCostSum() {
  return { $sum: { $cond: [
    { $and: [{ $eq: ["$kind", "audio"] }, { $eq: ["$provider", "openai"] }] },
    { $ifNull: ["$costUsd", 0] }, 0
  ] } };
}

function clampInt(v, min, max, fallback = min) {
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function parseCsvFilter(raw, allowed = []) {
  const allow = new Set(allowed.map(v => String(v || "").trim().toLowerCase()).filter(Boolean));
  const values = String(raw || "")
    .split(",")
    .map(v => String(v || "").trim().toLowerCase())
    .filter(Boolean);
  return [...new Set(values.filter(v => !allow.size || allow.has(v)))];
}

function tokenTypeMatches(item, types = []) {
  if (!types.length) return true;
  const botMode = String(item?.botMode || "").trim().toLowerCase();
  const channel = String(item?.channelType || "").trim().toLowerCase();
  return types.some((type) => {
    if (type === "tareas_whatsapp") return channel === "whatsapp_tasks" || botMode === "tareas_whatsapp";
    if (type === "ayuda") return channel === "help_api" || botMode === "ayuda";
    if (type === "conversacional") return botMode === "conversacional" && channel !== "help_api";
    if (type === "pedidos") return botMode !== "conversacional" && botMode !== "tareas_whatsapp" && channel !== "help_api" && channel !== "whatsapp_tasks";
    return false;
  });
}

function tokenChannelMatches(item, channels = []) {
  if (!channels.length) return true;
  const channel = String(item?.channelType || "whatsapp").trim().toLowerCase() || "whatsapp";
  return channels.includes(channel);
}


function buildUsageMatch({ tenantId = "", tenantIds = [], from = "", to = "" } = {}) {
  const match = {};
  const safeTenant = String(tenantId || "").trim();
  const safeTenants = [...new Set((Array.isArray(tenantIds) ? tenantIds : []).map(x => String(x || '').trim()).filter(Boolean))];
  if (safeTenants.length > 1) match.tenantId = { $in: safeTenants };
  else if (safeTenants.length === 1) match.tenantId = safeTenants[0];
  else if (safeTenant) match.tenantId = safeTenant;

  const createdAt = {};
  const fromDate = parseDateStart(from);
  const toDate = parseDateEnd(to);
  if (fromDate) createdAt.$gte = fromDate;
  if (toDate) createdAt.$lte = toDate;
   if (Object.keys(createdAt).length) match.createdAt = createdAt;
  return { match, safeTenant, safeTenants: safeTenants.length ? safeTenants : (safeTenant ? [safeTenant] : []) };
}

async function resolveUsageTenantIds(db, tenantId = '') {
  const owner = String(tenantId || '').trim();
  if (!owner) return [];
  const doc = await db.collection('tenant_config').findOne({ _id: owner }, { projection: { consumption_domains: 1 } });
  const children = Array.isArray(doc?.consumption_domains) ? doc.consumption_domains : [];
  return [...new Set([owner, ...children].map(x => String(x || '').trim()).filter(Boolean))];
}

async function loadTenantCosts(db, tenantIds = []) {
  const ids = Array.from(new Set(
    (Array.isArray(tenantIds) ? tenantIds : [])
      .map((x) => String(x || "").trim())
      .filter(Boolean)
  ));

  if (!ids.length) return new Map();

  const [rows, monetizationRows] = await Promise.all([
    db.collection("tenant_config").find({ _id: { $in: ids } }, {
      projection: {
        _id: 1,
        nom_emp: 1,
        numero: 1,
        token_cost_chat_input_per_1k: 1,
        token_cost_chat_output_per_1k: 1,
        token_cost_audio_input_per_1k: 1,
        token_cost_audio_output_per_1k: 1,
        token_cost_help_input_per_1k: 1,
        token_cost_help_output_per_1k: 1,
        token_charge_chat_input_per_1k: 1,
        token_charge_chat_output_per_1k: 1,
        token_charge_audio_input_per_1k: 1,
        token_charge_audio_output_per_1k: 1,
        token_charge_help_input_per_1k: 1,
        token_charge_help_output_per_1k: 1
      }
    }).toArray(),
    db.collection("monetization_config").find({ _id: { $in: ids } }, {
      projection: { _id: 1, billingEnabled: 1, aiMarkupPercent: 1 }
    }).toArray()
  ]);

  const tenantById = new Map(rows.map((doc) => [String(doc._id || ""), doc]));
  const monetizationByTenant = new Map(monetizationRows.map((doc) => [String(doc._id || ""), doc]));
  // Un dominio puede tener consumos históricos antes de que exista su tenant_config.
  // No debe perder por eso la configuración de monetización ni quedar con cobro cero.
  return new Map(ids.map((id) => {
    const doc = tenantById.get(id) || { _id: id };
    const monetization = monetizationByTenant.get(id);
    return [id, {
      ...doc,
      monetizationConfigured: !!monetization,
      billingEnabled: monetization?.billingEnabled === true,
      aiMarkupPercent: Number(monetization?.aiMarkupPercent || 0)
    }];
  }));
}

function calculateCostWithRates(row, tenantDoc = {}, mode = "real") {
  const charge = String(mode || "").toLowerCase() === "charge";
  const messageInput = Number(row.message_input_tokens || 0);
  const messageOutput = Number(row.message_output_tokens || 0);
  const helpInput = Math.max(0, Math.min(messageInput, Number(row.help_input_tokens || 0)));
  const helpOutput = Math.max(0, Math.min(messageOutput, Number(row.help_output_tokens || 0)));
  const tasksInput = charge ? 0 : Math.max(0, Math.min(messageInput - helpInput, Number(row.tasks_ws_input_tokens || 0)));
  const tasksOutput = charge ? 0 : Math.max(0, Math.min(messageOutput - helpOutput, Number(row.tasks_ws_output_tokens || 0)));
  const lunaInput = charge ? 0 : Math.max(0, Math.min(messageInput - helpInput - tasksInput, Number(row.tasks_ws_luna_input_tokens || 0)));
  const lunaOutput = charge ? 0 : Math.max(0, Math.min(messageOutput - helpOutput - tasksOutput, Number(row.tasks_ws_luna_output_tokens || 0)));
  const regularMessageInput = Math.max(0, messageInput - helpInput - tasksInput - lunaInput);
  const regularMessageOutput = Math.max(0, messageOutput - helpOutput - tasksOutput - lunaOutput);
  const audioInput = Number(row.audio_input_tokens || 0);
  const audioOutput = Number(row.audio_output_tokens || 0);
  const audioCost = charge ? 0 : Number(row.audio_cost_usd || 0);

  const prefix = charge ? "token_charge_" : "token_cost_";
  const recordedModels = [...new Set([
    row?.model,
    ...(Array.isArray(row?.models) ? row.models : [])
  ].map(value => String(value || '').trim()).filter(Boolean))];
  const officialPrices = charge ? [] : recordedModels.map(textModelPrice).filter(Boolean);
  const fallbackInput = officialPrices.length ? Math.max(...officialPrices.map(price => Number(price.input || 0))) : DEFAULT_HELP_COST_INPUT_PER_1K;
  const fallbackOutput = officialPrices.length ? Math.max(...officialPrices.map(price => Number(price.output || 0))) : DEFAULT_HELP_COST_OUTPUT_PER_1K;
  const chatInput = toPositiveNumber(tenantDoc[prefix + "chat_input_per_1k"]) || (charge ? 0 : fallbackInput);
  const chatOutput = toPositiveNumber(tenantDoc[prefix + "chat_output_per_1k"]) || (charge ? 0 : fallbackOutput);
  const audioInputRate = toPositiveNumber(tenantDoc[prefix + "audio_input_per_1k"]);
  const audioOutputRate = toPositiveNumber(tenantDoc[prefix + "audio_output_per_1k"]);
  // Ayuda puede usar un modelo distinto al bot principal (p.ej. Luna).
  // Si no se configuró una tarifa específica, mantiene compatibilidad usando la tarifa de chat.
  const helpInputRate = toPositiveNumber(tenantDoc[prefix + "help_input_per_1k"]) ||
    (charge ? chatInput : DEFAULT_HELP_COST_INPUT_PER_1K);
  const helpOutputRate = toPositiveNumber(tenantDoc[prefix + "help_output_per_1k"]) ||
    (charge ? chatOutput : DEFAULT_HELP_COST_OUTPUT_PER_1K);
  const isAlso = String(tenantDoc._id || '').toUpperCase() === 'ALSO';
  const tasksInputRate = isAlso ? TASKS_WS_COST_INPUT_PER_1K : chatInput;
  const tasksOutputRate = isAlso ? TASKS_WS_COST_OUTPUT_PER_1K : chatOutput;
  const lunaInputRate = isAlso ? TASKS_WS_LUNA_INPUT_PER_1K : chatInput;
  const lunaOutputRate = isAlso ? TASKS_WS_LUNA_OUTPUT_PER_1K : chatOutput;

  return Number((
    (regularMessageInput / 1000) * chatInput +
    (regularMessageOutput / 1000) * chatOutput +
    (helpInput / 1000) * helpInputRate +
    (helpOutput / 1000) * helpOutputRate +
    (tasksInput / 1000) * tasksInputRate +
    (tasksOutput / 1000) * tasksOutputRate +
    (lunaInput / 1000) * lunaInputRate +
    (lunaOutput / 1000) * lunaOutputRate +
    (audioInput / 1000) * audioInputRate +
    (audioOutput / 1000) * audioOutputRate +
    audioCost
  ).toFixed(6));
}

function calculateEstimatedCost(row, tenantDoc = {}) {
  if (Number.isFinite(row.provider_cost_usd)) return Number(row.provider_cost_usd.toFixed(6));
  const models = [...new Set([row.model, ...(row.models || [])].filter(Boolean))];
  const rate = models.length === 1 ? textModelPrice(models[0]) : null;
  if (!rate) return null;
  return Number(((Number(row.message_input_tokens || 0) * rate.input + Number(row.message_output_tokens || 0) * rate.output) / 1000 + Number(row.audio_cost_usd || 0)).toFixed(6));
}

function calculateBillableCost(row, tenantDoc = {}) {
  // Cuando el dominio activó el motor de facturación, el margen configurado
  // se aplica sobre el costo real del modelo. Como el panel calcula desde los
  // eventos originales, la corrección también alcanza cualquier rango histórico.
  if (tenantDoc.monetizationConfigured && tenantDoc.billingEnabled === true) {
    const markup = Math.max(0, Number(tenantDoc.aiMarkupPercent || 0));
    return Number((calculateEstimatedCost(row, tenantDoc) * (1 + markup / 100)).toFixed(6));
  }
  return calculateCostWithRates(row, tenantDoc, "charge");
}

async function loadBillingOwners(db) {
  const docs = await db.collection('tenant_config').find(
    { consumption_domains: { $exists: true, $ne: [] } },
    { projection: { _id: 1, consumption_domains: 1 } },
  ).toArray();
  const owners = {};
  for (const doc of docs) {
    const owner = String(doc?._id || '').trim();
    if (!owner) continue;
    owners[owner] = owner;
    for (const child of (Array.isArray(doc.consumption_domains) ? doc.consumption_domains : [])) {
      const tenant = String(child || '').trim();
      if (tenant) owners[tenant] = owner;
    }
  }
  return owners;
}

function tenantChargeRatesConfigured(tenantDoc = {}) {
  if (tenantDoc.monetizationConfigured && tenantDoc.billingEnabled === true) return true;
  return [
    "token_charge_chat_input_per_1k",
    "token_charge_chat_output_per_1k",
    "token_charge_audio_input_per_1k",
    "token_charge_audio_output_per_1k",
    "token_charge_help_input_per_1k",
    "token_charge_help_output_per_1k"
  ].some((field) => toPositiveNumber(tenantDoc[field]) > 0);
}

function buildApiMessageWindowMatch({ tenantId = "", from = "", to = "" } = {}) {
  const match = {};
  const safeTenant = String(tenantId || "").trim();
  if (safeTenant) match.tenantId = safeTenant;

  const windowStartedAt = {};
  const fromDate = parseDateStart(from);
  const toDate = parseDateEnd(to);
  if (fromDate) windowStartedAt.$gte = fromDate;
  if (toDate) windowStartedAt.$lte = toDate;
  if (Object.keys(windowStartedAt).length) match.windowStartedAt = windowStartedAt;

  return { match, safeTenant };
}

function normalizeBillingCurrency(value) {
  const c = String(value || "ARS").trim().toUpperCase();
  return /^[A-Z]{3}$/.test(c) ? c : "ARS";
}

function addCurrencyAmount(target = {}, currency, amount) {
  const c = normalizeBillingCurrency(currency);
  const n = Number(amount || 0);
  if (!Number.isFinite(n)) return target;
  target[c] = Number((Number(target[c] || 0) + n).toFixed(6));
  return target;
}

async function buildApiMessageWindowBilling({
  db: database,
  scope,
  tenantId = "",
  from = "",
  to = "",
  types = "",
  channels = "",
  limit = 500,
  includeDetails = true
} = {}) {
  const db = database || await getDb();
  const { match, safeTenant } = buildApiMessageWindowMatch({ tenantId, from, to });
  if (scope) match.tenantId = { $in: scope };

  const noTypes = String(types || "").trim().toLowerCase() === "none";
  const noChannels = String(channels || "").trim().toLowerCase() === "none";
  const safeTypes = noTypes ? [] : parseCsvFilter(types, ["pedidos", "conversacional", "ayuda", "tareas_whatsapp"]);
  const safeChannels = noChannels ? [] : parseCsvFilter(channels, ["whatsapp", "qr_web", "api_messages", "help_api"]);
  const safeLimit = clampInt(limit, 1, 5000, 500);

  // "Tipo IA" no aplica a la mensajería saliente del API. Estas ventanas
  // se controlan exclusivamente con el filtro de Canal.
  const channelAllowsApiMessages = !noChannels && (!safeChannels.length || safeChannels.includes("api_messages"));
  const enabled = channelAllowsApiMessages;

  if (!enabled) {
    return {
      ok: true,
      enabled: false,
      filters: {
        tenantId: safeTenant || null,
        from: from || null,
        to: to || null,
        types: safeTypes,
        channels: safeChannels
      },
      items: [],
      byTenant: [],
      totals: { windows: 0, messages: 0, byCurrency: {}, last_at: null }
    };
  }

  const coll = db.collection("wa_api_message_windows");

  const docs = includeDetails ? await coll.find(match, {
    projection: {
      tenantId: 1,
      numeroFrom: 1,
      contact: 1,
      windowMinutes: 1,
      windowStartedAt: 1,
     windowEndsAt: 1,
      lastMessageAt: 1,
      messageCount: 1,
      messages: 1,
      unitValue: 1,
      amount: 1,
      currency: 1
    }
  }).sort({ windowStartedAt: -1 }).limit(safeLimit).toArray() : [];

  // El resumen por dominio no debe depender del límite visual del detalle.
  const groupedRows = await coll.aggregate([
    { $match: match },
    {
      $group: {
        _id: { tenantId: "$tenantId", currency: "$currency" },
        windows: { $sum: 1 },
        messages: { $sum: { $ifNull: ["$messageCount", 0] } },
        legacyCount: { $sum: { $cond: [
          { $gt: [{ $size: { $cond: [{ $isArray: "$messages" }, "$messages", []] } }, 0] },
          0, { $ifNull: ["$messageCount", 0] }
        ] } },
        amount: { $sum: { $ifNull: ["$amount", 0] } },
        last_at: { $max: { $ifNull: ["$lastMessageAt", "$windowStartedAt"] } }
      }
    }
  ], { allowDiskUse: true }).toArray();

  // messageCount puede contener la misma escritura repetida por agentes de
  // distintas generaciones. Se cuenta el contenido único dentro de 10 s para
  // que "mensajes API" sea comparable con el registro real de WhatsApp.
  // La tarifa pertenece a la apertura. Los mensajes de una ventana que cruza
  // el día 20 pertenecen a la fecha en que efectivamente se enviaron.
  const entryRange = match.windowStartedAt;
  const messageMatch = { ...match };
  if (entryRange) {
    delete messageMatch.windowStartedAt;
    messageMatch.$or = [{ windowStartedAt: entryRange }, { 'messages.at': entryRange }, { lastMessageAt: entryRange }];
  }
  const uniqueApiMessageRows = await coll.aggregate([
    { $match: messageMatch },
    { $unwind: '$messages' },
    { $set: {
        __entryAt: { $ifNull: ['$messages.at', { $ifNull: ['$lastMessageAt', '$windowStartedAt'] }] },
        __entryKey: { $concat: [
          '$tenantId', ':', { $ifNull: ['$numeroFrom', ''] }, ':',
          { $ifNull: ['$contact', ''] }, ':', { $ifNull: ['$messages.text', ''] }
        ] }
    } },
    ...(entryRange ? [{ $match: { __entryAt: entryRange } }] : []),
    { $setWindowFields: {
        partitionBy: '$__entryKey', sortBy: { __entryAt: 1 },
        output: { __previousAt: { $shift: { output: '$__entryAt', by: -1, default: null } } }
    } },
    { $match: { $expr: { $or: [
      { $eq: ['$__previousAt', null] },
      { $gt: [{ $subtract: [{ $toLong: '$__entryAt' }, { $toLong: '$__previousAt' }] }, 10000] }
    ] } } },
    { $group: { _id: '$tenantId', messages: { $sum: 1 } } }
  ], { allowDiskUse: true }).toArray();
  const uniqueApiMessagesByTenant = new Map(uniqueApiMessageRows.map(row => [String(row._id || ''), Number(row.messages || 0)]));

  // Entradas valorizadas como API Mensajes. Más abajo se cruzan contra el
  // registro canónico de WhatsApp para mostrar también los envíos que no
  // quedaron asociados a una ventana facturable.
  const apiEntries = [];
  for (const windowDoc of docs) {
    const entries = Array.isArray(windowDoc?.messages) ? windowDoc.messages : [];
    for (let index = entries.length - 1; index >= 0; index--) {
      const entry = entries[index] || {};
      const type = String(entry.type || 'text');
      apiEntries.push({
        id: String(windowDoc?._id || '') + ':' + String(index),
        tenantId: String(windowDoc?.tenantId || '').trim(),
        numeroFrom: String(windowDoc?.numeroFrom || '').trim(),
        contact: String(windowDoc?.contact || '').trim(),
        messageType: type,
        text: String(entry.text || '').slice(0, 2000),
        waMessageId: String(entry.waMessageId || '').trim(),
        at: entry.at || windowDoc?.lastMessageAt || windowDoc?.windowStartedAt || null
      });
    }
  }
  apiEntries.sort((a, b) => Date.parse(a.at || 0) - Date.parse(b.at || 0));
  const lastApiAtByKey = new Map();
  const uniqueApiEntries = apiEntries.filter(entry => {
    const atMs = Date.parse(entry.at || 0);
    const key = [entry.tenantId, entry.numeroFrom, entry.contact, String(entry.text || '').replace(/\s+/g, ' ').trim().toLowerCase()].join(':');
    const previous = lastApiAtByKey.get(key);
    if (Number.isFinite(atMs)) lastApiAtByKey.set(key, atMs);
    return !Number.isFinite(previous) || !Number.isFinite(atMs) || atMs - previous > 10000;
  }).sort((a, b) => Date.parse(b.at || 0) - Date.parse(a.at || 0));

  // Cantidad real de mensajes enviados por WhatsApp. No es lo mismo que la
  // cantidad de ventanas facturables del API. Versiones anteriores podían
  // registrar el mismo evento como "chat" y "text" con algunos segundos de
  // diferencia, por eso se deduplica por contenido dentro de 10 segundos.
  const realMatch = {
    direction: 'out',
    // Baileys puede registrar eventos salientes de sincronización como chat
    // sin cuerpo. No son mensajes visibles para el destinatario. Sí se
    // conservan los archivos sin epígrafe, porque el contenido es el medio.
    $or: [
      { body: { $regex: /\S/ } },
      { hasMedia: true },
      { messageType: { $in: ['media', 'document', 'image', 'video', 'audio', 'ptt'] } }
    ]
  };
  if (safeTenant) realMatch.tenantId = safeTenant;
  if (scope) realMatch.tenantId = { $in: scope };
  const realAt = {};
  const realFrom = parseDateStart(from);
  const realTo = parseDateEnd(to);
  if (realFrom) realAt.$gte = realFrom;
  if (realTo) realAt.$lte = realTo;
  if (Object.keys(realAt).length) realMatch.at = realAt;
  const realPipeline = [
    { $match: realMatch },
    { $set: {
        // Un mismo envío puede existir como registro moderno (con messageId)
        // y como registro legado (sin messageId). Contacto + cuerpo + segundo
        // es la identidad común disponible en las dos versiones.
        __dedupeKey: { $concat: [
          'sent:', '$tenantId', ':', '$numero', ':',
          { $ifNull: ['$contact', ''] }, ':', { $ifNull: ['$body', ''] }
        ] }
    } },
    { $setWindowFields: {
        partitionBy: '$__dedupeKey',
        sortBy: { at: 1 },
        output: { __previousAt: { $shift: { output: '$at', by: -1, default: null } } }
    } },
    { $match: { $expr: { $or: [
      { $eq: ['$__previousAt', null] },
      { $gt: [{ $subtract: [{ $toLong: '$at' }, { $toLong: '$__previousAt' }] }, 10000] }
    ] } } }
  ];
  const [realMessageRows, realDocs] = await Promise.all([
    includeDetails ? db.collection('wa_wweb_message_log').aggregate([
      ...realPipeline,
      { $group: { _id: '$tenantId', messages: { $sum: 1 }, last_at: { $max: '$at' } } }
    ], { allowDiskUse: true, maxTimeMS: 60000 }).toArray() : Promise.resolve([]),
    includeDetails ? db.collection('wa_wweb_message_log').aggregate([
      ...realPipeline,
      { $sort: { at: -1 } },
      { $limit: safeLimit }
    ], { allowDiskUse: true, maxTimeMS: 60000 }).toArray() : Promise.resolve([])
  ]);
  const realMessagesByTenant = new Map(realMessageRows.map(row => [String(row._id || ''), row]));

  const comparableText = value => String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const usedApiEntries = new Set();
  const realItems = realDocs.map((doc, realIndex) => {
    const tenantId = String(doc?.tenantId || '').trim();
    const numeroFrom = String(doc?.numero || '').trim();
    const contact = String(doc?.contact || '').trim();
    const text = String(doc?.body || '').slice(0, 2000);
    const messageId = String(doc?.messageId || '').trim();
    const at = doc?.at || null;
    const atMs = Date.parse(at || 0);
    let bestIndex = -1;
    let bestDistance = Infinity;
    for (let index = 0; index < uniqueApiEntries.length; index++) {
      if (usedApiEntries.has(index)) continue;
      const api = uniqueApiEntries[index];
      if (api.tenantId !== tenantId || api.numeroFrom !== numeroFrom || api.contact !== contact) continue;
      const idMatches = messageId && api.waMessageId && messageId === api.waMessageId;
      const textMatches = comparableText(text) === comparableText(api.text);
      if (!idMatches && !textMatches) continue;
      const apiAtMs = Date.parse(api.at || 0);
      const distance = Number.isFinite(atMs) && Number.isFinite(apiAtMs) ? Math.abs(atMs - apiAtMs) : 0;
      if (!idMatches && distance > 10 * 60 * 1000) continue;
      if (idMatches || distance < bestDistance) {
        bestIndex = index;
        bestDistance = distance;
        if (idMatches) break;
      }
    }
    if (bestIndex >= 0) usedApiEntries.add(bestIndex);
    const apiEntry = bestIndex >= 0 ? uniqueApiEntries[bestIndex] : null;
    const messageType = String(doc?.messageType || apiEntry?.messageType || 'text');
    return {
      id: messageId || String(doc?._id || realIndex), tenantId, numeroFrom, contact,
      messageType, text,
      hasMedia: /^(?:media|document|image|video|audio|ptt)$/i.test(messageType),
      mediaLogId: /^(?:image|audio|ptt)$/i.test(messageType) && doc.messageId ? String(doc._id) : null,
      at, apiMessage: !!apiEntry, apiType: apiEntry?.messageType || null
    };
  });

  const tenantIds = Array.from(new Set(
    [...groupedRows.map(r => String(r?._id?.tenantId || '').trim()), ...realMessagesByTenant.keys()].filter(Boolean)
  ));
  const cfgByTenant = await loadTenantCosts(db, tenantIds);

  const byTenantMap = new Map();
  for (const row of groupedRows) {
    const tenantKey = String(row?._id?.tenantId || "").trim();
   if (!tenantKey) continue;
    let acc = byTenantMap.get(tenantKey);
    if (!acc) {
      const cfg = cfgByTenant.get(tenantKey) || {};
      acc = {
        tenantId: tenantKey,
        company: String(cfg.nom_emp || "").trim(),
        number: String(cfg.numero || "").trim(),
        windows: 0,
        messages: 0,
        realMessages: 0,
       byCurrency: {},
        last_at: null
     };
      byTenantMap.set(tenantKey, acc);
    }
    acc.windows += Number(row.windows || 0);
    acc.legacyCount = (acc.legacyCount || 0) + Number(row.legacyCount || 0);
    acc.messages = (uniqueApiMessagesByTenant.get(tenantKey) || 0) + acc.legacyCount;
    acc.realMessages += Number(row.messages || 0);
    addCurrencyAmount(acc.byCurrency, row?._id?.currency || "ARS", row.amount || 0);
    if (!acc.last_at || Date.parse(row.last_at || 0) > Date.parse(acc.last_at || 0)) {
      acc.last_at = row.last_at || acc.last_at;
    }
  }

  for (const [tenantId, messages] of uniqueApiMessagesByTenant) {
    if (!byTenantMap.has(tenantId)) byTenantMap.set(tenantId, {
      tenantId, messages, windows: 0, realMessages: 0, byCurrency: {}, last_at: null
    });
  }
  for (const [tenantKey, realRow] of realMessagesByTenant.entries()) {
    let acc = byTenantMap.get(tenantKey);
    if (!acc) {
      const cfg = cfgByTenant.get(tenantKey) || {};
      acc = {
        tenantId: tenantKey,
        company: String(cfg.nom_emp || '').trim(),
        number: String(cfg.numero || '').trim(),
        windows: 0,
        messages: 0,
        realMessages: 0,
        byCurrency: {},
        last_at: null
      };
      byTenantMap.set(tenantKey, acc);
    }
    acc.realMessages = Number(realRow.messages || 0);
    if (!acc.last_at || Date.parse(realRow.last_at || 0) > Date.parse(acc.last_at || 0)) acc.last_at = realRow.last_at || acc.last_at;
  }

  const byTenant = [...byTenantMap.values()]
   .sort((a, b) => String(a.tenantId).localeCompare(String(b.tenantId)));

  const totals = byTenant.reduce((acc, row) => {
    acc.windows += Number(row.windows || 0);
    acc.messages += Number(row.messages || 0);
    acc.realMessages += Number(row.realMessages || 0);
    for (const [currency, amount] of Object.entries(row.byCurrency || {})) {
      addCurrencyAmount(acc.byCurrency, currency, amount);
    }
    if (!acc.last_at || Date.parse(row.last_at || 0) > Date.parse(acc.last_at || 0)) {
      acc.last_at = row.last_at || acc.last_at;
    }
    return acc;
  }, { windows: 0, messages: 0, realMessages: 0, byCurrency: {}, last_at: null });

  const items = docs.map(doc => ({
    id: doc?._id ? String(doc._id) : "",
    tenantId: String(doc?.tenantId || "").trim(),
    numeroFrom: String(doc?.numeroFrom || "").trim(),
    contact: String(doc?.contact || "").trim(),
    windowMinutes: Number(doc?.windowMinutes || 0),
    windowStartedAt: doc?.windowStartedAt || null,
    windowEndsAt: doc?.windowEndsAt || null,
    lastMessageAt: doc?.lastMessageAt || null,
    messageCount: (() => {
      const seen = new Map();
      return (Array.isArray(doc?.messages) ? doc.messages : []).filter(entry => {
        const atMs = Date.parse(entry?.at || doc?.lastMessageAt || doc?.windowStartedAt || 0);
        const key = String(entry?.text || '').replace(/\s+/g, ' ').trim().toLowerCase();
        const previous = seen.get(key);
        if (Number.isFinite(atMs)) seen.set(key, atMs);
        return !Number.isFinite(previous) || !Number.isFinite(atMs) || atMs - previous > 10000;
      }).length;
    })(),
    unitValue: Number(doc?.unitValue || 0),
    amount: Number(doc?.amount || 0),
    currency: normalizeBillingCurrency(doc?.currency || "ARS")
  }));

  return {
    ok: true,
    enabled: true,
    filters: {
      tenantId: safeTenant || null,
      from: from || null,
      to: to || null,
      types: safeTypes,
      channels: safeChannels,
      limit: safeLimit,
      includeDetails: !!includeDetails
    },
    items,
    realItems,
    byTenant,
    totals
  };
}



async function buildTokenSummary({
  db: database,
  scope,
  tenantId = "",
  from = "",
  to = "",
  types = "",
  channels = "",
  isSuper = false
  } = {}) {
  const db = database || await getDb();
  const tenantIds = scope || await resolveUsageTenantIds(db, tenantId);
  if (scope && !scope.length) throw new Error('tenant_required');
  const billingOwners = isSuper && !scope ? await loadBillingOwners(db) : {};
  const { match, safeTenant } = buildUsageMatch({ tenantId, tenantIds, from, to });
  const noTypes = String(types || "").trim().toLowerCase() === "none";
  const noChannels = String(channels || "").trim().toLowerCase() === "none";
  const safeTypes = noTypes ? [] : parseCsvFilter(types, ["pedidos", "conversacional", "ayuda", "tareas_whatsapp"]);
  const safeChannels = noChannels ? [] : parseCsvFilter(channels, ["whatsapp", "qr_web", "api_messages", "help_api"]);

  if (noTypes || noChannels) {
    return {
      ok: true,
      billingOwners,
      filters: { tenantId: safeTenant || null, tenantIds, from: from || null, to: to || null, types: [], channels: [], isSuper: !!isSuper },
      items: [],
      totals: {
        message_input_tokens: 0, message_output_tokens: 0, audio_input_tokens: 0, audio_output_tokens: 0,
        total_tokens: 0, events: 0, billed_cost: 0, real_cost: 0, gross_margin: 0, estimated_cost: 0, last_at: null
      }
    };
  }

  // Tipo y Canal dependen de la conversación asociada. Si hay filtros activos,
  // el resumen se arma desde el mismo detalle relacionado para que ambos coincidan.
  if (safeTypes.length || safeChannels.length) {
    const detail = await buildTokenConversationSummary({
      tenantId,
     from,
      to,
      types: safeTypes.join(","),
      channels: safeChannels.join(","),
      limit: 5000,
      isSuper
    });

    const grouped = new Map();
    for (const row of (Array.isArray(detail.items) ? detail.items : [])) {
      const key = String(row.tenantId || "").trim();
      if (!key) continue;
      let acc = grouped.get(key);
      if (!acc) {
        acc = {
          tenantId: key,
          company: String(row.company || "").trim(),
          number: "",
          message_input_tokens: 0,
          message_output_tokens: 0,
          audio_input_tokens: 0,
          audio_output_tokens: 0,
          total_tokens: 0,
          events: 0,
          last_at: null,
          billed_cost: 0,
          real_cost: 0,
          gross_margin: 0,
          channels: [],
          usage_types: [],
          billing_configured: row.billing_configured !== false
        };
        grouped.set(key, acc);
      }
      acc.message_input_tokens += Number(row.message_input_tokens || 0);
      acc.message_output_tokens += Number(row.message_output_tokens || 0);
      acc.audio_input_tokens += Number(row.audio_input_tokens || 0);
      acc.audio_output_tokens += Number(row.audio_output_tokens || 0);
      acc.total_tokens += Number(row.total_tokens || 0);
      acc.events += Number(row.events || 0);
      acc.channels = [...new Set([...acc.channels, String(row.channelType || '').trim()].filter(Boolean))];
      acc.usage_types = [...new Set([...acc.usage_types, String(row.botMode || '').trim()].filter(Boolean))];
      acc.billed_cost += Number(row.billed_cost || 0);
      if (isSuper) {
        acc.real_cost += Number(row.real_cost || 0);
        acc.gross_margin += Number(row.gross_margin || 0);
      }
      if (!acc.last_at || Date.parse(row.last_at || 0) > Date.parse(acc.last_at || 0)) acc.last_at = row.last_at || acc.last_at;
      if (row.billing_configured === false) acc.billing_configured = false;
    }

    const cfgByTenant = await loadTenantCosts(db, [...grouped.keys()]);
    const items = [...grouped.values()].sort((a, b) => String(a.tenantId).localeCompare(String(b.tenantId))).map(item => {
      const doc = cfgByTenant.get(item.tenantId) || {};
      item.company = String(doc.nom_emp || item.company || "").trim();
      item.number = String(doc.numero || "").trim();
      item.billed_cost = Number(item.billed_cost.toFixed(6));
      item.estimated_cost = isSuper ? Number(item.real_cost.toFixed(6)) : item.billed_cost;
      if (isSuper) {
        item.real_cost = Number(item.real_cost.toFixed(6));
        item.gross_margin = Number(item.gross_margin.toFixed(6));
      } else {
        delete item.real_cost;
        delete item.gross_margin;
      }
      return item;
    });

    const totals = items.reduce((acc, item) => {
      acc.message_input_tokens += item.message_input_tokens;
      acc.message_output_tokens += item.message_output_tokens;
      acc.audio_input_tokens += item.audio_input_tokens;
      acc.audio_output_tokens += item.audio_output_tokens;
      acc.total_tokens += item.total_tokens;
      acc.events += item.events;
      acc.billed_cost += item.billed_cost;
      if (!acc.last_at || Date.parse(item.last_at || 0) > Date.parse(acc.last_at || 0)) acc.last_at = item.last_at || acc.last_at;
      if (!acc.last_at || Date.parse(item.last_at || 0) > Date.parse(acc.last_at || 0)) acc.last_at = item.last_at || acc.last_at;
      if (isSuper) {
        acc.real_cost += Number(item.real_cost || 0);
        acc.gross_margin += Number(item.gross_margin || 0);
      }
      return acc;
    }, {
      message_input_tokens: 0,
      message_output_tokens: 0,
      audio_input_tokens: 0,
      audio_output_tokens: 0,
      total_tokens: 0,
      events: 0,
      billed_cost: 0,
      real_cost: 0,
      gross_margin: 0,
      last_at: null
    });
    totals.billed_cost = Number(totals.billed_cost.toFixed(6));
    totals.real_cost = Number(totals.real_cost.toFixed(6));
    totals.gross_margin = Number(totals.gross_margin.toFixed(6));
    totals.estimated_cost = isSuper ? totals.real_cost : totals.billed_cost;

    return {
      ok: true,
      billingOwners,
      filters: { tenantId: safeTenant || null, tenantIds, from: from || null, to: to || null, types: safeTypes, channels: safeChannels, isSuper: !!isSuper },
      items,
      totals
    };
  }

  const rows = await db.collection("ai_token_usage_log").aggregate([
    { $match: match },
    {
      $group: {
        _id: "$tenantId",
        message_input_tokens: {
          $sum: {
            $cond: [{ $eq: ["$kind", "message"] }, { $ifNull: ["$inputTokens", 0] }, 0]
          }
        },
        message_output_tokens: {
          $sum: {
            $cond: [{ $eq: ["$kind", "message"] }, { $ifNull: ["$outputTokens", 0] }, 0]
          }
        },
        help_input_tokens: {
          $sum: {
            $cond: [
              { $eq: [{ $ifNull: ["$channelType", "$meta.channelType"] }, "help_api"] },
              { $ifNull: ["$inputTokens", 0] },
              0
            ]
          }
        },
        help_output_tokens: {
          $sum: {
            $cond: [
              { $eq: [{ $ifNull: ["$channelType", "$meta.channelType"] }, "help_api"] },
              { $ifNull: ["$outputTokens", 0] },
              0
            ]
          }
        },
        tasks_ws_input_tokens: taskTokenSum(TASKS_WS_MODEL_PATTERN, "$inputTokens", { $ifNull: ["$channelType", "$meta.channelType"] }),
        tasks_ws_output_tokens: taskTokenSum(TASKS_WS_MODEL_PATTERN, "$outputTokens", { $ifNull: ["$channelType", "$meta.channelType"] }),
        tasks_ws_luna_input_tokens: taskTokenSum(/^gpt-5\.6-luna(?:-|$)/, "$inputTokens", { $ifNull: ["$channelType", "$meta.channelType"] }),
        tasks_ws_luna_output_tokens: taskTokenSum(/^gpt-5\.6-luna(?:-|$)/, "$outputTokens", { $ifNull: ["$channelType", "$meta.channelType"] }),
        audio_input_tokens: {
          $sum: {
            $cond: [{ $eq: ["$kind", "audio"] }, { $ifNull: ["$inputTokens", 0] }, 0]
          }
        },
        audio_output_tokens: {
          $sum: {
            $cond: [{ $eq: ["$kind", "audio"] }, { $ifNull: ["$outputTokens", 0] }, 0]
          }
        },
        audio_cost_usd: audioCostSum(),
        ...costGroupFields(),
        total_tokens: { $sum: { $ifNull: ["$totalTokens", 0] } },
        events: { $sum: 1 },
        last_at: { $max: "$createdAt" },
        models: { $addToSet: "$model" }
        ,channels: { $addToSet: { $ifNull: ["$channelType", "$meta.channelType"] } }
        ,usage_types: { $addToSet: { $ifNull: ["$meta.usageType", ""] } }
      }
    },
    { $sort: { _id: 1 } }
  ]).toArray();

  const cfgByTenant = await loadTenantCosts(
    db,
    rows.map((r) => String(r._id || "").trim())
  );

  
  const items = rows.map((row) => {

    const tenantKey = String(row._id || "");
    const doc = cfgByTenant.get(tenantKey) || {};
    const item = {
      cost_status: Number(row.unpriced_events || 0) ? 'incomplete' : 'estimated',
      unpriced_events: Number(row.unpriced_events || 0),
      tenantId: tenantKey,

      company: String(doc.nom_emp || "").trim(),
      number: String(doc.numero || "").trim(),
      message_input_tokens: Number(row.message_input_tokens || 0),
      message_output_tokens: Number(row.message_output_tokens || 0),
      help_input_tokens: Number(row.help_input_tokens || 0),
      help_output_tokens: Number(row.help_output_tokens || 0),
      audio_input_tokens: Number(row.audio_input_tokens || 0),
      audio_output_tokens: Number(row.audio_output_tokens || 0),
      total_tokens: Number(row.total_tokens || 0),
      events: Number(row.events || 0),
      models: (Array.isArray(row.models) ? row.models : []).filter(Boolean),
      channels: (Array.isArray(row.channels) ? row.channels : []).filter(Boolean),
      usage_types: (Array.isArray(row.usage_types) ? row.usage_types : []).filter(Boolean),
      
      last_at: row.last_at || null,
      billed_cost: calculateBillableCost(row, doc),
      billing_configured: tenantChargeRatesConfigured(doc)
    };

    // Compatibilidad: para usuarios no superadmin "estimated_cost" representa
    // el importe que Asisto le cobra al dominio, nunca el costo real interno.
    item.estimated_cost = isSuper ? calculateEstimatedCost(row, doc) : item.billed_cost;

    if (isSuper) {
      item.real_cost = calculateEstimatedCost(row, doc);
      item.gross_margin = Number((item.billed_cost - item.real_cost).toFixed(6));
      const officialPrices = item.models.map(textModelPrice).filter(Boolean);
      item.cost_chat_input_per_1k = officialPrices.length === 1 ? officialPrices[0].input : null;
      item.cost_chat_output_per_1k = officialPrices.length === 1 ? officialPrices[0].output : null;
      item.cost_audio_input_per_1k = null;
      item.cost_audio_output_per_1k = null;
      item.cost_help_input_per_1k = null;
      item.cost_help_output_per_1k = null;
    }

    return item;
  });

  const totals = items.reduce((acc, item) => {
    acc.message_input_tokens += item.message_input_tokens;
    acc.message_output_tokens += item.message_output_tokens;
    acc.audio_input_tokens += item.audio_input_tokens;
    acc.audio_output_tokens += item.audio_output_tokens;
    acc.total_tokens += item.total_tokens;
    acc.events += item.events;
    acc.billed_cost += item.billed_cost;
    if (isSuper) {
      acc.real_cost += Number(item.real_cost || 0);
      acc.gross_margin += Number(item.gross_margin || 0);
    }
    return acc;
  }, {
    message_input_tokens: 0,
    message_output_tokens: 0,
    audio_input_tokens: 0,
    audio_output_tokens: 0,
    total_tokens: 0,
    events: 0,
    billed_cost: 0,
    real_cost: 0,
    gross_margin: 0,
    last_at: null
  });

  totals.billed_cost = Number(totals.billed_cost.toFixed(6));
  totals.real_cost = Number(totals.real_cost.toFixed(6));
  totals.gross_margin = Number(totals.gross_margin.toFixed(6));
  totals.estimated_cost = isSuper ? totals.real_cost : totals.billed_cost;

  return {
    ok: true,
    billingOwners,
    filters: {
      tenantId: safeTenant || null,
      tenantIds,
      from: from || null,
      to: to || null,
      types: safeTypes,
      channels: safeChannels,
      isSuper: !!isSuper
    },
    items,
    totals
  };
}

async function buildTokenTimeline({ tenantId = "", from = "", to = "", types = "", channels = "", isSuper = false } = {}) {
  const db = await getDb();
  const tenantIds = await resolveUsageTenantIds(db, tenantId);
  const { match, safeTenant } = buildUsageMatch({ tenantId, tenantIds, from, to });
  const safeTypes = parseCsvFilter(types, ["pedidos", "conversacional", "ayuda", "tareas_whatsapp"]);
  const safeChannels = parseCsvFilter(channels, ["whatsapp", "qr_web", "api_messages", "help_api"]);
  const noTypes = String(types || "").trim().toLowerCase() === "none";
  const noChannels = String(channels || "").trim().toLowerCase() === "none";
  const hourly = /^\d{4}-\d{2}-\d{2}$/.test(String(from)) && String(from) === String(to);
  const bucketFormat = hourly ? "%Y-%m-%dT%H:00" : "%Y-%m-%d";
  const filteredTypes = safeTypes.length && safeTypes.length < 4 ? safeTypes : [];
  const filteredChannels = safeChannels.length && safeChannels.length < 4 ? safeChannels : [];
  const localRange = parseBuenosAiresRange(from, to);
  const localCreatedAt = {};
  if (localRange.start) localCreatedAt.$gte = localRange.start;
  if (localRange.end) localCreatedAt.$lt = localRange.end;
  if (Object.keys(localCreatedAt).length) match.createdAt = localCreatedAt;
  const loadMessageTimeline = async () => {
    const grouped = new Map();
    if (noChannels || (safeChannels.length && !safeChannels.includes("api_messages"))) return grouped;
    const messageMatch = {};
    if (tenantIds.length > 1) messageMatch.tenantId = { $in: tenantIds };
    else if (tenantIds.length === 1) messageMatch.tenantId = tenantIds[0];
    else if (safeTenant) messageMatch.tenantId = safeTenant;
    const entryAt = { $ifNull: ["$messages.at", { $ifNull: ["$lastMessageAt", "$windowStartedAt"] }] };
    const dateRange = {};
    if (localRange.start) dateRange.$gte = localRange.start;
    if (localRange.end) dateRange.$lt = localRange.end;
    const pipeline = [
      { $match: messageMatch },
      { $unwind: "$messages" },
      { $set: {
        __entryAt: entryAt,
        __entryKey: { $concat: ["$tenantId", ":", { $ifNull: ["$numeroFrom", ""] }, ":", { $ifNull: ["$contact", ""] }, ":", { $ifNull: ["$messages.text", ""] }] }
      } },
      ...(Object.keys(dateRange).length ? [{ $match: { __entryAt: dateRange } }] : []),
      { $setWindowFields: { partitionBy: "$__entryKey", sortBy: { __entryAt: 1 }, output: { __previousAt: { $shift: { output: "$__entryAt", by: -1, default: null } } } } },
      { $match: { $expr: { $or: [
        { $eq: ["$__previousAt", null] },
        { $gt: [{ $subtract: [{ $toLong: "$__entryAt" }, { $toLong: "$__previousAt" }] }, 10000] }
      ] } } },
      { $group: { _id: { $dateToString: { format: bucketFormat, date: "$__entryAt", timezone: "America/Argentina/Buenos_Aires" } }, messages: { $sum: 1 } } },
      { $sort: { _id: 1 } }
    ];
    const rows = await db.collection("wa_api_message_windows").aggregate(pipeline, { allowDiskUse: true }).toArray();
    rows.forEach(row => grouped.set(String(row._id || ""), Number(row.messages || 0)));
    return grouped;
  };
  const timelineResult = (grouped, messagesByDate = new Map()) => {
    for (const [date, messages] of messagesByDate.entries()) {
      const row = grouped.get(date) || { date, tokens: 0, billed: 0, messages: 0 };
      row.messages = Number(row.messages || 0) + Number(messages || 0);
      grouped.set(date, row);
    }
    if (hourly) {
      for (let hour = 0; hour < 24; hour += 1) {
        const key = `${from}T${String(hour).padStart(2, "0")}:00`;
        if (!grouped.has(key)) grouped.set(key, { date: key, tokens: 0, billed: 0, messages: 0 });
      }
    }
    return { ok: true, granularity: hourly ? "hour" : "day", filters: { tenantId: safeTenant || null, from: from || null, to: to || null }, items: [...grouped.values()].sort((a, b) => a.date.localeCompare(b.date)).map(row => ({ ...row, messages: Number(row.messages || 0), billed: Number(row.billed.toFixed(6)) })) };
  };

  if (noTypes || noChannels) {
    return timelineResult(new Map(), await loadMessageTimeline());
  }

  const usagePipeline = [
    { $match: match },
    { $set: {
      __channelType: { $toLower: { $ifNull: [{ $ifNull: ["$channelType", "$meta.channelType"] }, "whatsapp"] } },
      __conversationObjectId: { $convert: {
        input: { $ifNull: ["$conversationId", "$meta.conversationId"] },
        to: "objectId", onError: null, onNull: null
      } }
    } },
    ...(filteredTypes.length ? [
      { $lookup: {
        from: "conversations",
        localField: "__conversationObjectId",
        foreignField: "_id",
        as: "__conversation"
      } },
      { $set: {
        __botMode: { $toLower: { $ifNull: [
          { $ifNull: ["$botMode", "$meta.botMode"] },
          { $ifNull: [{ $arrayElemAt: ["$__conversation.botMode", 0] }, "pedidos"] }
        ] } }
      } },
      { $set: {
        __usageType: { $switch: {
          branches: [
            { case: { $or: [{ $eq: ["$__channelType", "whatsapp_tasks"] }, { $eq: ["$__botMode", "tareas_whatsapp"] }] }, then: "tareas_whatsapp" },
            { case: { $or: [{ $eq: ["$__channelType", "help_api"] }, { $eq: ["$__botMode", "ayuda"] }] }, then: "ayuda" },
            { case: { $and: [{ $eq: ["$__botMode", "conversacional"] }, { $ne: ["$__channelType", "help_api"] }] }, then: "conversacional" }
          ],
          default: "pedidos"
        } }
      } },
      { $match: { __usageType: { $in: filteredTypes } } }
    ] : []),
    ...(filteredChannels.length ? [
      { $set: {
        __channelGroup: { $switch: {
          branches: [
            { case: { $eq: ["$__channelType", "help_api"] }, then: "help_api" },
            { case: { $eq: ["$__channelType", "qr_web"] }, then: "qr_web" },
            { case: { $eq: ["$__channelType", "api_messages"] }, then: "api_messages" }
          ],
          default: "whatsapp"
        } }
      } },
      { $match: { __channelGroup: { $in: filteredChannels } } }
    ] : []),
    { $group: {
      _id: {
        date: { $dateToString: { format: bucketFormat, date: "$createdAt", timezone: "America/Argentina/Buenos_Aires" } },
        tenantId: "$tenantId",
        model: { $ifNull: ["$model", ""] }
      },
      message_input_tokens: { $sum: { $cond: [{ $eq: ["$kind", "message"] }, { $ifNull: ["$inputTokens", 0] }, 0] } },
      message_output_tokens: { $sum: { $cond: [{ $eq: ["$kind", "message"] }, { $ifNull: ["$outputTokens", 0] }, 0] } },
      help_input_tokens: { $sum: { $cond: [{ $eq: [{ $ifNull: ["$channelType", "$meta.channelType"] }, "help_api"] }, { $ifNull: ["$inputTokens", 0] }, 0] } },
      help_output_tokens: { $sum: { $cond: [{ $eq: [{ $ifNull: ["$channelType", "$meta.channelType"] }, "help_api"] }, { $ifNull: ["$outputTokens", 0] }, 0] } },
      tasks_ws_input_tokens: taskTokenSum(TASKS_WS_MODEL_PATTERN, "$inputTokens", { $ifNull: ["$channelType", "$meta.channelType"] }),
      tasks_ws_output_tokens: taskTokenSum(TASKS_WS_MODEL_PATTERN, "$outputTokens", { $ifNull: ["$channelType", "$meta.channelType"] }),
      tasks_ws_luna_input_tokens: taskTokenSum(/^gpt-5\.6-luna(?:-|$)/, "$inputTokens", { $ifNull: ["$channelType", "$meta.channelType"] }),
      tasks_ws_luna_output_tokens: taskTokenSum(/^gpt-5\.6-luna(?:-|$)/, "$outputTokens", { $ifNull: ["$channelType", "$meta.channelType"] }),
      audio_input_tokens: { $sum: { $cond: [{ $eq: ["$kind", "audio"] }, { $ifNull: ["$inputTokens", 0] }, 0] } },
      audio_output_tokens: { $sum: { $cond: [{ $eq: ["$kind", "audio"] }, { $ifNull: ["$outputTokens", 0] }, 0] } },
      audio_cost_usd: audioCostSum(),
      ...costGroupFields(),
      total_tokens: { $sum: { $ifNull: ["$totalTokens", 0] } }
    } },
    { $sort: { "_id.date": 1 } }
  ];
  const rows = await db.collection("ai_token_usage_log").aggregate(usagePipeline, { allowDiskUse: true }).toArray();
  const cfg = await loadTenantCosts(db, rows.map(row => String(row._id?.tenantId || '')));
  const byDate = new Map();
  for (const row of rows) {
    const date = String(row._id?.date || '');
    const tenantKey = String(row._id?.tenantId || '');
    const acc = byDate.get(date) || { date, tokens: 0, billed: 0 };
    row.model = String(row._id?.model || '');
    row.models = row.model ? [row.model] : [];
    acc.tokens += Number(row.total_tokens || 0);
    acc.billed += calculateBillableCost(row, cfg.get(tenantKey) || {});
    byDate.set(date, acc);
  }
  return timelineResult(byDate, await loadMessageTimeline());
}
function normalizeStatus(conv, order) {
  const raw = String(
    order?.estado ||
    order?.status ||
    conv?.pedidoEstado ||
    conv?.status ||
    (conv?.finalized ? "COMPLETED" : "OPEN")
  ).trim().toUpperCase();

  if (["COMPLETED", "COMPLETO", "CONFIRMADO"].includes(raw)) return "COMPLETED";
  if (["CANCELLED", "CANCELED", "CANCELADO", "CANCELADA"].includes(raw)) return "CANCELLED";
  if (raw.startsWith("PENDIENTE")) return "PENDIENTE";
  return raw || "OPEN";
}

function pedidoFromDocs(conv, order) {
  const p1 = order?.pedido;
  if (p1 && typeof p1 === "object") return p1;
  const p2 = conv?.lastPedidoSnapshot?.Pedido;
  if (p2 && typeof p2 === "object") return p2;
  return null;
}

async function buildTokenConversationSummary({
  tenantId = "",
  from = "",
  to = "",
  view = "all",
  types = "",
  channels = "",
  limit = 500,
  isSuper = false
} = {}) {
  const db = await getDb();
  const scopeTenantIds = await resolveUsageTenantIds(db, tenantId);
  const { match, safeTenant } = buildUsageMatch({ tenantId, tenantIds: scopeTenantIds, from, to });
  const rawView = String(view || "all").trim().toLowerCase();
  const safeView = ["all", "completed", "conversational"].includes(rawView) ? rawView : "all";
  const noTypes = String(types || "").trim().toLowerCase() === "none";
  const noChannels = String(channels || "").trim().toLowerCase() === "none";
  let safeTypes = noTypes ? [] : parseCsvFilter(types, ["pedidos", "conversacional", "ayuda", "tareas_whatsapp"]);
  const safeChannels = noChannels ? [] : parseCsvFilter(channels, ["whatsapp", "qr_web", "api_messages", "help_api"]);
  if (!noTypes && !safeTypes.length && safeView === "conversational") safeTypes = ["conversacional"];
  const safeLimit = clampInt(limit, 1, 5000, 500);
  const aggregateLimit = Math.min(4000, Math.max(500, safeLimit * 6));

  const facetRows = await db.collection("ai_token_usage_log").aggregate([
    { $match: match },
    {
      $addFields: {
        _conversationId: {
          $convert: {
            input: { $ifNull: ["$conversationId", "$meta.conversationId"] },
            to: "string",
            onError: "",
            onNull: ""
          }
        },
        _waId: { $ifNull: ["$waId", "$meta.waId"] },
        _channelType: { $ifNull: ["$channelType", "$meta.channelType"] }
      }
    },
    {
      $facet: {
        assigned: [
          { $match: { _conversationId: { $ne: "" } } },
          {
            $group: {
              _id: {
                tenantId: "$tenantId",
                conversationId: "$_conversationId"
              },
              waId: { $last: "$_waId" },
              channelType: { $last: "$_channelType" },
              help_query: { $max: { $ifNull: ["$meta.query", ""] } },
              help_window: { $max: { $ifNull: ["$meta.window", ""] } },
              help_version: { $max: { $ifNull: ["$meta.version", ""] } },
              help_result: { $max: { $ifNull: ["$meta.result", ""] } },
              help_request_count: {
                $sum: {
                  $cond: [{ $eq: ["$meta.usageType", "ayuda_request"] }, 1, 0]
                }
              },
              message_input_tokens: {
                $sum: {
                  $cond: [{ $eq: ["$kind", "message"] }, { $ifNull: ["$inputTokens", 0] }, 0]
                }
              },
              message_output_tokens: {
                $sum: {
                  $cond: [{ $eq: ["$kind", "message"] }, { $ifNull: ["$outputTokens", 0] }, 0]
                }
              },
              help_input_tokens: {
                $sum: {
                  $cond: [{ $eq: ["$_channelType", "help_api"] }, { $ifNull: ["$inputTokens", 0] }, 0]
                }
              },
              help_output_tokens: {
                $sum: {
                  $cond: [{ $eq: ["$_channelType", "help_api"] }, { $ifNull: ["$outputTokens", 0] }, 0]
                }
              },
              tasks_ws_input_tokens: taskTokenSum(TASKS_WS_MODEL_PATTERN, "$inputTokens", "$_channelType"),
              tasks_ws_output_tokens: taskTokenSum(TASKS_WS_MODEL_PATTERN, "$outputTokens", "$_channelType"),
              tasks_ws_luna_input_tokens: taskTokenSum(/^gpt-5\.6-luna(?:-|$)/, "$inputTokens", "$_channelType"),
              tasks_ws_luna_output_tokens: taskTokenSum(/^gpt-5\.6-luna(?:-|$)/, "$outputTokens", "$_channelType"),
              audio_input_tokens: {
                $sum: {
                  $cond: [{ $eq: ["$kind", "audio"] }, { $ifNull: ["$inputTokens", 0] }, 0]
                }
              },
              audio_output_tokens: {
                $sum: {
                  $cond: [{ $eq: ["$kind", "audio"] }, { $ifNull: ["$outputTokens", 0] }, 0]
                }
              },
              audio_cost_usd: audioCostSum(),
              ...costGroupFields(),
              total_tokens: { $sum: { $ifNull: ["$totalTokens", 0] } },
              events: { $sum: 1 },
              first_at: { $min: "$createdAt" },
              last_at: { $max: "$createdAt" },
              models: { $addToSet: "$model" }
            }
          },
          { $sort: { last_at: -1 } },
          { $limit: aggregateLimit }
        ],
        unassigned: [
          { $match: { _conversationId: "" } },
          {
            $group: {
              _id: null,
              total_tokens: { $sum: { $ifNull: ["$totalTokens", 0] } },
              events: { $sum: 1 }
            }
          }
        ]
      }
    }
  ]).toArray();

  const assignedRows = Array.isArray(facetRows?.[0]?.assigned) ? facetRows[0].assigned : [];
  const unassignedRow = facetRows?.[0]?.unassigned?.[0] || {};

  const objectIds = [];
  for (const row of assignedRows) {
    const id = String(row?._id?.conversationId || "").trim();
    if (ObjectId.isValid(id) && !objectIds.some((x) => String(x) === id)) {
      objectIds.push(new ObjectId(id));
    }
  }

  const tenantIds = Array.from(new Set(
    assignedRows.map((r) => String(r?._id?.tenantId || "").trim()).filter(Boolean)
  ));

  const [conversationDocs, orderDocs, cfgByTenant, followupSettings] = await Promise.all([
    objectIds.length
      ? db.collection("conversations").find(
          { _id: { $in: objectIds } },
          {
            projection: {
              tenantId: 1,
              waId: 1,
              contactName: 1,
              status: 1,
              pedidoEstado: 1,
              finalized: 1,
              openedAt: 1,
              createdAt: 1,
              updatedAt: 1,
              closedAt: 1,
              channelType: 1,
              botMode: 1,
              lastPedidoSnapshot: 1
            }
          }
        ).toArray()
      : [],
    objectIds.length
      ? db.collection("orders").find(
          { conversationId: { $in: objectIds } },
          {
            projection: {
              tenantId: 1,
              conversationId: 1,
              from: 1,
              pedido: 1,
              estado: 1,
              status: 1,
              createdAt: 1,
              updatedAt: 1
            }
          }
        ).sort({ updatedAt: -1, createdAt: -1 }).toArray()
      : [],
    loadTenantCosts(db, tenantIds),
    tenantIds.length
      ? db.collection("settings").find(
          { _id: { $in: tenantIds.map((id) => `conversation_followup:${id}`) } },
          { projection: { _id: 1, inactivityMinutes: 1 } }
        ).toArray()
      : []
  ]);

  const convById = new Map(conversationDocs.map((doc) => [String(doc._id || ""), doc]));
  const orderByConversation = new Map();
  for (const order of orderDocs) {
    const key = String(order.conversationId || "");
    if (key && !orderByConversation.has(key)) orderByConversation.set(key, order);
  }

  const inactivityByTenant = new Map();
  for (const id of tenantIds) inactivityByTenant.set(id, 30);
  for (const doc of followupSettings) {
    const tenant = String(doc?._id || "").replace(/^conversation_followup:/, "");
    const minutes = clampInt(doc?.inactivityMinutes, 1, 10080, 30);
    if (tenant) inactivityByTenant.set(tenant, minutes);
  }

  // Para bots conversacionales puede haber históricos donde un mismo conversationId
  // quedó abierto durante mucho tiempo. El panel los separa en sesiones usando la
  // misma inactividad configurada en Seguimiento (30 min por defecto).
  const conversationalIds = Array.from(new Set(
    assignedRows
      .map((row) => String(row?._id?.conversationId || "").trim())
      .filter((id) => String(convById.get(id)?.botMode || "").toLowerCase() === "conversacional")
  ));

  const rawUsageByConversation = new Map();
  if (conversationalIds.length) {
    const rawUsage = await db.collection("ai_token_usage_log").aggregate([
      { $match: match },
      {
        $addFields: {
          _conversationId: {
            $convert: {
              input: { $ifNull: ["$conversationId", "$meta.conversationId"] },
              to: "string",
              onError: "",
              onNull: ""
            }
          },
          _waId: { $ifNull: ["$waId", "$meta.waId"] },
          _channelType: { $ifNull: ["$channelType", "$meta.channelType"] }
        }
      },
      { $match: { _conversationId: { $in: conversationalIds } } },
      {
        $project: {
          tenantId: 1,
          _conversationId: 1,
          _waId: 1,
          _channelType: 1,
          kind: 1,
          inputTokens: 1,
          outputTokens: 1,
          totalTokens: 1,
          costUsd: 1,
          providerCost: costExpression(),
          provider: 1,
          model: 1,
          createdAt: 1
        }
     },
      { $sort: { tenantId: 1, _conversationId: 1, createdAt: 1 } },
      { $limit: 50000 }
    ]).toArray();

    for (const ev of rawUsage) {
      const key = `${String(ev.tenantId || "")}|${String(ev._conversationId || "")}`;
      if (!rawUsageByConversation.has(key)) rawUsageByConversation.set(key, []);
      rawUsageByConversation.get(key).push(ev);
    }
  }

  function aggregateSessionEvents(events) {
    const out = {
      waId: "",
      channelType: "",
      message_input_tokens: 0,
      message_output_tokens: 0,
      help_input_tokens: 0,
      help_output_tokens: 0,
      audio_input_tokens: 0,
      audio_output_tokens: 0,
      audio_cost_usd: 0,
      provider_cost_usd: 0,
      unpriced_events: 0,
      total_tokens: 0,
      events: 0,
      first_at: null,
      last_at: null,
      models: []
    };
    const modelSet = new Set();
    for (const ev of events) {
      if (Number.isFinite(ev.providerCost)) out.provider_cost_usd += ev.providerCost;
      else out.unpriced_events += 1;
      const kind = String(ev.kind || "").toLowerCase();
      const input = Number(ev.inputTokens || 0);
      const output = Number(ev.outputTokens || 0);
      if (kind === "message") {
        out.message_input_tokens += input;
        out.message_output_tokens += output;
        if (String(ev._channelType || "").toLowerCase() === "help_api") {
          out.help_input_tokens += input;
          out.help_output_tokens += output;
        }
      } else if (kind === "audio") {
        out.audio_input_tokens += input;
       out.audio_output_tokens += output;
        if (String(ev.provider || 'openai').toLowerCase() === 'openai') out.audio_cost_usd += Number(ev.costUsd || 0);
      }
      out.total_tokens += Number(ev.totalTokens || 0);
      out.events += 1;
      if (ev._waId) out.waId = String(ev._waId);
      if (ev._channelType) out.channelType = String(ev._channelType);
      if (ev.model) modelSet.add(String(ev.model));
      const at = ev.createdAt ? new Date(ev.createdAt) : null;
      if (at && !Number.isNaN(at.getTime())) {
        if (!out.first_at || at < out.first_at) out.first_at = at;
        if (!out.last_at || at > out.last_at) out.last_at = at;
      }
    }
    out.models = Array.from(modelSet);
    return out;
  }

  function splitConversationalRow(row, conv) {
    const tenantKey = String(row?._id?.tenantId || "");
    const conversationId = String(row?._id?.conversationId || "");
    const key = `${tenantKey}|${conversationId}`;
    const events = rawUsageByConversation.get(key) || [];
    if (!events.length) return [{ ...row, sessionNumber: 1, sessionCount: 1 }];

    const inactivityMinutes = inactivityByTenant.get(tenantKey) || 30;
    const gapMs = inactivityMinutes * 60 * 1000;
    const groups = [];
    let current = [];

    for (const ev of events) {
      const atMs = Date.parse(ev.createdAt || "");
      const prevMs = current.length ? Date.parse(current[current.length - 1].createdAt || "") : NaN;
      if (current.length && Number.isFinite(atMs) && Number.isFinite(prevMs) && (atMs - prevMs) > gapMs) {
        groups.push(current);
        current = [];
      }
      current.push(ev);
    }
    if (current.length) groups.push(current);

    return groups.map((group, index) => {
      const agg = aggregateSessionEvents(group);
      return {
        ...row,
        ...agg,
        waId: agg.waId || row.waId,
        channelType: agg.channelType || row.channelType,
        sessionNumber: index + 1,
        sessionCount: groups.length,
        inactivityMinutes
      };
    });
  }

  const expandedRows = [];
  for (const row of assignedRows) {
    const conversationId = String(row?._id?.conversationId || "");
    const conv = convById.get(conversationId) || null;
    if (String(conv?.botMode || "").toLowerCase() === "conversacional") {
      expandedRows.push(...splitConversationalRow(row, conv));
    } else {
      expandedRows.push({ ...row, sessionNumber: 1, sessionCount: 1 });
    }
  }

  let items = expandedRows.map((row) => {
    const tenantKey = String(row?._id?.tenantId || "");
    const conversationId = String(row?._id?.conversationId || "");
    const conv = convById.get(conversationId) || null;
    const order = orderByConversation.get(conversationId) || null;
    const pedido = pedidoFromDocs(conv, order);
    const tenantDoc = cfgByTenant.get(tenantKey) || {};
    const resolvedChannelType = String(row.channelType || conv?.channelType || "whatsapp").trim().toLowerCase();
    const botMode = resolvedChannelType === "help_api"
      ? "ayuda"
      : resolvedChannelType === "whatsapp_tasks" ? "tareas_whatsapp"
      : String(conv?.botMode || "pedidos").trim().toLowerCase();
    let status = resolvedChannelType === "help_api" ? "HELP" : normalizeStatus(conv, order);

    if (botMode === "conversacional" && Number(row.sessionCount || 1) > 1 && Number(row.sessionNumber || 1) < Number(row.sessionCount || 1)) {
      status = "CLOSED_INACTIVITY";
    }


    const contactName = String(
      pedido?.nombre_apellido ||
      conv?.contactName ||
      ""
    ).trim();
    const waId = String(
      row.waId ||
      conv?.waId ||
      order?.from ||
      ""
    ).trim();

    const item = {
      cost_status: Number(row.unpriced_events || 0) ? 'incomplete' : 'estimated',
      unpriced_events: Number(row.unpriced_events || 0),
      tenantId: tenantKey,
      company: String(tenantDoc.nom_emp || "").trim(),
      conversationId,
      sessionId: botMode === "conversacional"
        ? `${conversationId}:S${Number(row.sessionNumber || 1)}`
        : conversationId,
      sessionNumber: Number(row.sessionNumber || 1),
      sessionCount: Number(row.sessionCount || 1),
      inactivityMinutes: Number(row.inactivityMinutes || inactivityByTenant.get(tenantKey) || 30),
      orderId: order?._id ? String(order._id) : "",
      botMode,
      status,
      completed: status === "COMPLETED",
      contactName,
      waId,
      channelType: resolvedChannelType,
      helpQuery: String(row.help_query || "").trim(),
      helpWindow: String(row.help_window || "").trim(),
      helpVersion: String(row.help_version || "").trim(),
      helpResult: String(row.help_result || "").trim(),
      helpRequestCount: Number(row.help_request_count || 0),
      message_input_tokens: Number(row.message_input_tokens || 0),
      message_output_tokens: Number(row.message_output_tokens || 0),
      help_input_tokens: Number(row.help_input_tokens || 0),
      help_output_tokens: Number(row.help_output_tokens || 0),
      audio_input_tokens: Number(row.audio_input_tokens || 0),
      audio_output_tokens: Number(row.audio_output_tokens || 0),
      total_tokens: Number(row.total_tokens || 0),
      events: Number(row.events || 0),
      models: (Array.isArray(row.models) ? row.models : []).filter(Boolean),
      pedido_total: Number(pedido?.total_pedido || 0),
      pedido_fecha: String(pedido?.fecha_pedido || pedido?.Fecha || "").trim() || null,
      pedido_hora: String(pedido?.hora_pedido || pedido?.Hora || "").trim() || null,
      first_at: row.first_at || conv?.openedAt || conv?.createdAt || null,
      last_at: row.last_at || conv?.updatedAt || null,
      closed_at: conv?.closedAt || order?.updatedAt || null,
      billed_cost: calculateBillableCost(row, tenantDoc),
      billing_configured: tenantChargeRatesConfigured(tenantDoc)
    };

    item.estimated_cost = isSuper ? calculateEstimatedCost(row, tenantDoc) : item.billed_cost;
    if (isSuper) {
      item.real_cost = calculateEstimatedCost(row, tenantDoc);
      item.gross_margin = Number((item.billed_cost - item.real_cost).toFixed(6));
    }
    return item;
  });

  if (noTypes || noChannels) {
    items = [];
  }
  if (safeView === "completed") {
    items = items.filter((item) => item.completed);
  }
  if (safeTypes.length) {
    items = items.filter((item) => tokenTypeMatches(item, safeTypes));
  }
  if (safeChannels.length) {
    items = items.filter((item) => tokenChannelMatches(item, safeChannels));
  }

  items.sort((a, b) => Date.parse(b.last_at || 0) - Date.parse(a.last_at || 0));
  items = items.slice(0, safeLimit);

  const completed = items.filter((item) => item.completed);
  const totals = items.reduce((acc, item) => {
    acc.conversations += 1;
    acc.completed_orders += item.completed ? 1 : 0;
    acc.total_tokens += item.total_tokens;
    acc.events += item.events;
    acc.billed_cost += item.billed_cost;
    if (isSuper) {
      acc.real_cost += Number(item.real_cost || 0);
      acc.gross_margin += Number(item.gross_margin || 0);
    }
    return acc;
  }, {
    conversations: 0,
    completed_orders: 0,
    total_tokens: 0,
    events: 0,
    billed_cost: 0,
    real_cost: 0,
    gross_margin: 0,
    average_tokens_per_conversation: 0,
    average_tokens_per_completed_order: 0,
    average_billed_cost_per_conversation: 0,
    average_billed_cost_per_completed_order: 0,
    unassigned_tokens: Number(unassignedRow.total_tokens || 0),
    unassigned_events: Number(unassignedRow.events || 0)
  });

  if (items.length) {
    totals.average_tokens_per_conversation = Math.round(
      items.reduce((sum, item) => sum + item.total_tokens, 0) / items.length
    );
    totals.average_billed_cost_per_conversation = Number((
      items.reduce((sum, item) => sum + item.billed_cost, 0) / items.length
    ).toFixed(6));
  }


  if (completed.length) {
    totals.average_tokens_per_completed_order = Math.round(
      completed.reduce((sum, item) => sum + item.total_tokens, 0) / completed.length
    );
    totals.average_billed_cost_per_completed_order = Number((
      completed.reduce((sum, item) => sum + item.billed_cost, 0) / completed.length
    ).toFixed(6));
  }

  totals.billed_cost = Number(totals.billed_cost.toFixed(6));
  totals.real_cost = Number(totals.real_cost.toFixed(6));
  totals.gross_margin = Number(totals.gross_margin.toFixed(6));
  totals.estimated_cost = isSuper ? totals.real_cost : totals.billed_cost;

  return {
    ok: true,
    filters: {
      tenantId: safeTenant || null,
      tenantIds: scopeTenantIds,
      from: from || null,
      to: to || null,
      view: safeView,
      types: safeTypes,
      channels: safeChannels,
      limit: safeLimit,
      isSuper: !!isSuper
    },
    items,
    totals
  };
}

function renderTokenControlPage(user, tenants = []) {
  const isSuper = String(user?.role || "").toLowerCase() === "superadmin";
  const tenant = String(user?.tenantId || "").trim();
  const todayParts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date()).filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  const todayYmd = `${todayParts.year}-${todayParts.month}-${todayParts.day}`;
  const monthStartYmd = require('./billing_cycles').periods().active.from;
  const tenantOptions = [...new Set((tenants || []).map(value => String(value || '').trim().toUpperCase()).filter(Boolean))].sort();
  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <title>Control de Tokens</title>
  <style>
    :root{
      --bg:#f8fafc;
      --card:#ffffff;
      --text:#0f172a;
      --muted:#64748b;
      --border:rgba(148,163,184,.28);
      --accent:#0f3b68;
      --accent-2:#2563eb;
      --ok:#0f766e;
      --warn:#b45309;
      --danger:#b42318;
      --profit:#15803d;
    }
    *{box-sizing:border-box}
    body{margin:0;padding:22px;font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;background:var(--bg);color:var(--text)}
    .shell{display:flex;flex-direction:column;gap:16px}
    .toolbar{display:flex;justify-content:space-between;align-items:flex-end;gap:12px;flex-wrap:wrap}
    .small{font-size:13px;color:var(--muted)}
    .card{background:var(--card);border:1px solid var(--border);border-radius:16px;padding:16px;box-shadow:0 10px 24px rgba(15,23,42,.06)}
    .row{display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end}
    label{display:flex;flex-direction:column;gap:6px;font-size:13px;color:var(--muted);min-width:160px}
    input,select{height:40px;border-radius:12px;border:1px solid var(--border);padding:0 12px;font-size:14px;background:#fff;color:var(--text)}
    .btn,.btn2{height:40px;padding:0 14px;border-radius:12px;font-weight:700;font-size:14px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:8px}
    .btn{background:var(--accent);color:#fff;border:1px solid var(--accent)}
    .btn2{background:#fff;color:var(--text);border:1px solid var(--border)}
    .multiFilter{position:relative;min-width:180px}
    .multiFilter summary{list-style:none;height:40px;border-radius:12px;border:1px solid var(--border);padding:10px 34px 10px 12px;background:#fff;color:var(--text);font-size:13px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;position:relative}
    .multiFilter summary::-webkit-details-marker{display:none}.multiFilter summary:after{content:'▾';position:absolute;right:12px;top:9px;color:var(--muted)}
    .multiMenu{position:absolute;z-index:30;top:44px;left:0;right:0;min-width:210px;background:#fff;border:1px solid var(--border);border-radius:12px;padding:8px;box-shadow:0 14px 32px rgba(15,23,42,.16)}
    .multiMenu label{min-width:0;display:flex;flex-direction:row;align-items:center;gap:8px;padding:6px 7px;color:var(--text);cursor:pointer}.multiMenu input{width:auto;height:auto;margin:0}
    .multiTools{display:flex;gap:6px;padding-bottom:6px;margin-bottom:3px;border-bottom:1px solid var(--border)}.multiTools button{border:0;border-radius:7px;background:#f1f5f9;color:#475569;font-size:11px;font-weight:800;padding:5px 8px;cursor:pointer}
    .kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}

    .kpis.detail{grid-template-columns:repeat(4,minmax(0,1fr))}
    .kpi{background:#fff;border:1px solid var(--border);border-radius:14px;padding:14px}
    .kpi .t{font-size:12px;color:var(--muted);margin-bottom:6px}
    .kpi .v{font-size:25px;font-weight:800;line-height:1.1}
    .dashboardGrid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px}.chartCard{min-height:300px}.barChart{display:grid;gap:12px;margin-top:18px}.barRow{display:grid;grid-template-columns:minmax(120px,190px) minmax(120px,1fr) auto;gap:10px;align-items:center}.barLabel{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:13px;font-weight:700}.barTrack{height:12px;border-radius:99px;background:#e8eef5;overflow:hidden}.barFill{height:100%;border-radius:99px;background:linear-gradient(90deg,#10bfa9,#087d72);min-width:2px}.barValue{font-weight:800;font-variant-numeric:tabular-nums}.legend{display:flex;gap:14px;flex-wrap:wrap;color:var(--muted);font-size:12px}.legend i{width:9px;height:9px;border-radius:50%;display:inline-block;margin-right:5px}.emptyChart{display:grid;place-items:center;min-height:190px;color:var(--muted);text-align:center}.currencyTotals{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px}.currencyTotals span{background:#e9f7f5;color:#07685f;border-radius:999px;padding:6px 10px;font-weight:800}
    .healthStrip{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}.healthItem{display:flex;gap:11px;align-items:center;background:#fff;border:1px solid var(--border);border-radius:14px;padding:13px 14px}.healthIcon{width:34px;height:34px;display:grid;place-items:center;border-radius:10px;background:#e9f7f5;color:var(--ok);font-weight:900}.healthItem.warn .healthIcon{background:#fff7ed;color:var(--warn)}.healthItem.danger .healthIcon{background:#fef2f2;color:var(--danger)}.healthItem b{display:block;font-size:14px}.healthItem span{display:block;color:var(--muted);font-size:12px;margin-top:2px}
    .billingChart{display:grid;gap:14px;margin-top:15px}.billingRow{display:grid;grid-template-columns:minmax(90px,130px) 1fr auto;gap:12px;align-items:center}.billingBars{display:grid;gap:5px}.billingTrack{height:10px;border-radius:99px;background:#e8eef5;overflow:hidden}.billingFill{height:100%;min-width:2px;border-radius:99px}.billingFill.cost{background:#94a3b8}.billingFill.charge{background:linear-gradient(90deg,#10bfa9,#087d72)}.billingAmounts{text-align:right;font-size:12px;line-height:1.5;white-space:nowrap}.marginBadge{display:inline-flex;padding:3px 8px;border-radius:999px;background:#dcfce7;color:#166534;font-size:11px;font-weight:800}.marginBadge.negative{background:#fee2e2;color:#991b1b}
    .timelineChart{min-height:220px;margin-top:8px;display:grid;place-items:stretch}.timelineChart svg{width:100%;height:230px;overflow:visible}.timelineGrid{stroke:#e2e8f0;stroke-width:1}.timelineTokens,.timelineBilling,.timelineMessages{fill:none;stroke-width:3;stroke-linecap:round;stroke-linejoin:round}.timelineTokens{stroke:#2563eb}.timelineBilling{stroke:#0f9488}.timelineMessages{stroke:#f59e0b}.timelinePoint.tokens{fill:#2563eb}.timelinePoint.billing{fill:#0f9488}.timelinePoint.messages{fill:#f59e0b}.axisLabel{fill:#64748b;font-size:11px}.timelineSummary{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-top:6px;color:var(--muted);font-size:12px}.timelineSummary b{color:var(--text)}
    .tableWrap{overflow:auto;border:1px solid var(--border);border-radius:14px}
    table{width:100%;border-collapse:collapse;background:#fff;min-width:${isSuper ? '940px' : '760px'}}
    th,td{padding:12px 10px;border-bottom:1px solid var(--border);text-align:left;vertical-align:middle;font-size:14px}
    thead th{position:sticky;top:0;background:#f8fafc;color:var(--text);font-size:12px;text-transform:uppercase;letter-spacing:.04em;z-index:1}
    tbody tr:last-child td{border-bottom:none}
    .pill{display:inline-flex;align-items:center;padding:4px 10px;border-radius:999px;border:1px solid rgba(37,99,235,.18);background:rgba(37,99,235,.08);color:var(--accent-2);font-size:12px;font-weight:700}
    .status{display:inline-flex;align-items:center;padding:4px 9px;border-radius:999px;font-size:11px;font-weight:800;border:1px solid var(--border)}
    .status.completed{color:var(--ok);background:rgba(15,118,110,.08);border-color:rgba(15,118,110,.2)}
    .status.cancelled{color:var(--danger);background:rgba(180,35,24,.07);border-color:rgba(180,35,24,.18)}
    .status.pending{color:var(--warn);background:rgba(180,83,9,.08);border-color:rgba(180,83,9,.2)}
    .status.active{color:var(--ok);background:rgba(15,118,110,.08);border-color:rgba(15,118,110,.2)}
    .status.closed{color:#475569;background:#f1f5f9;border-color:#cbd5e1}
    .tenantHead,.stack{display:flex;flex-direction:column;gap:4px}
    .money{color:var(--ok);font-weight:800;white-space:nowrap}
    .profit{color:var(--profit);font-weight:800;white-space:nowrap}
    .amountStack{display:flex;flex-direction:column;gap:3px;line-height:1.15}.amountStack .main{font-weight:850}.amountStack .sub{font-size:11px;color:var(--muted);font-weight:700}
    .billingConcepts{display:grid;gap:9px;min-width:250px}.billingConcepts>.stack{padding-bottom:8px;border-bottom:1px dashed var(--border)}.billingConcepts>.stack:last-child{padding-bottom:0;border-bottom:0}
    section.billingConcepts{padding:12px 0;border-bottom:1px solid var(--border)}section.billingConcepts:first-child{padding-top:0}section.billingConcepts:last-child{border-bottom:0}
    .apiSummary{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:10px}.apiSummary .chip{border:1px solid var(--border);background:#f8fafc;border-radius:999px;padding:5px 9px;font-size:12px;color:#475569}.apiSummary .chip b{color:var(--text)}
    .sectionTitle{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:10px}
    .sectionTitle h2{margin:0;font-size:19px}
    .mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px}
    .warnBox{padding:10px 12px;border-radius:12px;background:#fffbeb;color:#92400e;border:1px solid #fde68a;font-size:13px}
    #msg{min-height:20px}
    @media (max-width:1100px){.kpis,.kpis.detail{grid-template-columns:repeat(2,minmax(0,1fr))}.dashboardGrid{grid-template-columns:1fr}}
    @media (max-width:760px){.kpis,.kpis.detail,.healthStrip{grid-template-columns:1fr}.billingRow{grid-template-columns:90px 1fr}.billingAmounts{grid-column:2;text-align:left}}
  </style>
</head>
<body>
  <div class="shell">
    <div class="toolbar">
      <div>
        <h1 style="margin:0 0 4px">Control de Consumos</h1>
        <div class="small">${isSuper ? 'Consumos sin mínimo. Para calcular el importe final usá Facturación.' : 'Consumo del dominio e importe.'}</div>
      </div>
      <div class="small">${isSuper ? 'Superadmin' : esc(String(user?.role || 'usuario'))} · dominio: <b>${esc(tenant)}</b></div>
      ${isSuper ? `<a class="btn2" href="/admin/billing">Suscripciones y cobros · preparación</a>` : ``}
    </div>
    ${isSuper ? '<nav style="display:flex;gap:12px;align-items:center;margin:10px 0 16px"><strong>Consumos</strong><a class="btn2" href="/admin/token-control/billing">Facturación · 20 al 20</a></nav>' : ''}

    <div class="card">
      <div class="row">
        ${isSuper ? `<label>Dominio<select id="fTenant"><option value="">Todos los dominios</option>${tenantOptions.map(value => `<option value="${esc(value)}">${esc(value)}</option>`).join('')}</select></label>` : `<label>Dominio<input id="fTenant" value="${esc(tenant)}" readonly/></label>`}
        <label>Desde<input id="fFrom" type="date" value="${monthStartYmd}"/></label>
        <label>Hasta<input id="fTo" type="date" value="${todayYmd}"/></label>
        
        <details class="multiFilter" id="typeFilter">
          <summary>Tipo IA: Todos</summary>
          <div class="multiMenu">
            <div class="multiTools"><button type="button" data-select-all="tokenType">Todos</button><button type="button" data-clear-all="tokenType">Ninguno</button></div>
            <label><input type="checkbox" name="tokenType" value="pedidos" checked/>Pedidos</label>
            <label><input type="checkbox" name="tokenType" value="conversacional" checked/>Conversacional</label>
            <label><input type="checkbox" name="tokenType" value="ayuda" checked/>Ayuda</label>
            <label><input type="checkbox" name="tokenType" value="tareas_whatsapp" checked/>Tareas WhatsApp</label>
          </div>
        </details>
        <details class="multiFilter" id="channelFilter">
          <summary>Canal: Todos</summary>
          <div class="multiMenu">
            <div class="multiTools"><button type="button" data-select-all="tokenChannel">Todos</button><button type="button" data-clear-all="tokenChannel">Ninguno</button></div>
            <label><input type="checkbox" name="tokenChannel" value="whatsapp" checked/>WhatsApp</label>
            <label><input type="checkbox" name="tokenChannel" value="qr_web" checked/>QR Web</label>
            <label><input type="checkbox" name="tokenChannel" value="api_messages" checked/>API Mensajes</label>
            <label><input type="checkbox" name="tokenChannel" value="help_api" checked/>Ayuda de Manager</label>
          </div>
        </details>
        <button class="btn" type="button" id="btnReload">Actualizar</button>
      </div>
      <div id="msg" class="small" style="margin-top:10px"></div>
    </div>

    <div class="kpis">
      <div class="kpi">
        <div class="t">Tokens totales</div>
        <div class="v" id="kpiTokens">0</div>
      </div>
      ${isSuper ? `
      <div class="kpi"><div class="t">Costo proveedor estimado</div><div class="v money" id="kpiRealCost">US$ 0</div></div>
      <div class="kpi"><div class="t">Consumo sin mínimo</div><div class="v money" id="kpiBilledCost">US$ 0</div></div>` : `
      <div class="kpi"><div class="t">Eventos</div><div class="v" id="kpiEvents">0</div></div>
      <div class="kpi"><div class="t">Importe</div><div class="v money" id="kpiBilledCost">US$ 0</div></div>
      <div class="kpi"><div class="t">Último uso</div><div class="v" id="kpiLastUse" style="font-size:16px">-</div></div>`}
    </div>

    <div class="healthStrip" id="billingHealth">
      <div class="healthItem"><div class="healthIcon">✓</div><div><b>Revisando configuración</b><span>Calculando el estado de facturación.</span></div></div>
    </div>

    <div class="card">
      <div class="sectionTitle"><div><h2>Consumos monetizables</h2><div class="small">Operaciones registradas con la tarifa vigente de cada dominio. Los cargos sólo se aplican cuando “Cobrar consumos” está habilitado.</div></div></div>
      <div class="kpis detail">
        <div class="kpi"><div class="t">Operaciones medidas</div><div class="v" id="kpiMonOperations">0</div></div>
        <div class="kpi"><div class="t">Créditos utilizados</div><div class="v" id="kpiMonCredits">0</div></div>
        <div class="kpi"><div class="t">Costo real registrado</div><div class="v money" id="kpiMonReal">US$ 0</div></div>
        <div class="kpi"><div class="t">Importe calculado</div><div class="v money" id="kpiMonBilled">$ 0</div><div class="currencyTotals" id="monCurrencies"></div></div>
      </div>
    </div>

    <div class="dashboardGrid">
      <div class="card chartCard"><div class="sectionTitle"><div><h2>Consumo por funcionalidad</h2><div class="small">Cantidad de operaciones del período.</div></div></div><div class="barChart" id="featureChart"><div class="emptyChart">Todavía no hay consumos medidos.</div></div></div>
      <div class="card chartCard"><div class="sectionTitle"><div><h2>Evolución del consumo</h2><div class="small">Eventos ubicados en su hora real. Cada serie usa su propia escala; pasá por un punto para ver el valor exacto.</div></div><div class="legend"><span><i style="background:#2563eb"></i>Tokens</span><span><i style="background:#0f9488"></i>Cobro IA (USD)</span><span><i style="background:#f59e0b"></i>Mensajes WhatsApp</span></div></div><div class="timelineChart" id="domainChart"><div class="emptyChart">Todavía no hay consumos para este período.</div></div></div>
    </div>

    <div class="card">
      <div class="sectionTitle">
        <div>
          <h2>Qué se cobrará por dominio</h2>
          <div class="small">${isSuper
            ? 'El total final se expresa en pesos usando la cotización oficial del BCRA. Los datos técnicos quedan dentro de “Detalle técnico”.'
            : 'Cada concepto muestra su cantidad y su importe. Los datos técnicos quedan dentro de “Detalle técnico”.'}</div>
          <div class="small" id="exchangeRateNote">Consultando cotización oficial…</div>
        </div>
      </div>
      <div class="tableWrap">
        <table>
          <thead>
            ${isSuper ? `<tr>
                <th>Cliente / dominio</th><th>Detalle por dominio</th><th>Conceptos a cobrar</th><th>Costo proveedor estimado</th><th>Consumo sin mínimo en pesos</th><th>Estado</th><th></th>
           </tr>` : `<tr>
              <th>Cliente / dominio</th><th>Detalle por dominio</th><th>Conceptos a cobrar</th><th>Total a cobrar en pesos</th><th>Estado</th><th></th>
            </tr>`}
          </thead>
          <tbody id="rows">
            <tr><td colspan="${isSuper ? 7 : 6}" class="small">Cargando…</td></tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="row" id="detailActions">
      <button class="btn2" type="button" id="btnLoadConversations">Ver detalle de consumos</button>
      ${isSuper ? `<button class="btn2" type="button" id="btnLoadMessages">Ver detalle de envíos WhatsApp</button>` : ``}
      <span class="small">Los detalles se consultan únicamente cuando los necesitás.</span>
    </div>

    ${isSuper ? `<div class="kpis detail" id="conversationKpis" hidden>
      <div class="kpi">
        <div class="t">Conversaciones / sesiones</div>
        <div class="v" id="kpiConversations">0</div>
      </div>
      <div class="kpi">
        <div class="t">Pedidos completados</div>
        <div class="v" id="kpiCompleted">0</div>
      </div>
      <div class="kpi">
        <div class="t">Promedio tokens por conversación</div>
        <div class="v" id="kpiAvgConversation">0</div>
      </div>
      <div class="kpi">
        <div class="t">Promedio a cobrar por conversación</div>
        <div class="v money" id="kpiAvgBilled">US$ 0</div>
      </div>
    </div>` : ``}

    <div class="card" id="conversationDetailCard" hidden>
      <div class="sectionTitle">
        <div>
          <h2>Detalle por conversación</h2>
          <div class="small">Pedidos: una fila por conversationId. Conversacionales: se separan por sesiones cuando corresponde. Ayuda de Manager: una fila por cada consulta realizada, incluso si se resolvió sin IA o desde cache y consumió 0 tokens.</div>
        </div>
      </div>
      <div id="detailNote" class="small" style="margin-bottom:10px"></div>
      <div class="tableWrap">
        <table>
          <thead>
            ${isSuper ? `<tr>
                 <th>Dominio / estado</th><th>Cliente</th><th>Conversación</th><th>Período</th><th>Entrada</th><th>Salida</th><th>Audios</th><th>Total tokens</th><th>Eventos</th><th>Costo proveedor estimado</th><th>A cobrar</th>
          </tr>` : `<tr>
              <th>Dominio / estado</th><th>Cliente</th><th>Período</th><th>Total tokens</th><th>Eventos</th><th>Importe</th>
            </tr>`}
          </thead>
          <tbody id="detailRows">
            <tr><td colspan="${isSuper ? 12 : 6}" class="small">Usá “Ver detalle de consumos” para consultar las conversaciones.</td></tr>
           </tbody>
          </tbody>
        </table>
      </div>
    </div>

    <div class="card" id="apiMessagesCard" hidden>
      <div class="sectionTitle">
        <div>
          <h2>Mensajes enviados por WhatsApp</h2>
          <div class="small">Detalle real registrado por el script. La columna Facturación indica cuáles quedaron incluidos en API Mensajes.</div>
        </div>
      </div>
      <div class="apiSummary" id="apiMessageSummary">
        <span class="chip">Usá “Ver detalle de envíos WhatsApp” para consultar los mensajes.</span>
      </div>
      <div class="tableWrap" style="margin-bottom:18px">
        <table style="min-width:800px">
          <thead><tr><th>Dominio</th><th>Destinatario</th><th>Fecha</th><th>Tipo</th><th>Facturación</th><th>Mensaje</th></tr></thead>
          <tbody id="realMessageRows"><tr><td colspan="6" class="small">Cargando…</td></tr></tbody>
        </table>
      </div>
      <div class="sectionTitle"><div><h2>Ventanas facturables</h2><div class="small">Una confirmación también abre una ventana. Los mensajes posteriores al mismo número se agrupan mientras esa ventana siga vigente.</div></div></div>
      <div class="tableWrap">
        <table style="min-width:900px">
          <thead>
            <tr>
              <th>Dominio</th><th>Destinatario</th><th>Período</th><th>Ventana</th><th>Mensajes en ventana</th><th>Valor ventana</th><th>Importe</th><th>Estado</th>
            </tr>
          </thead>
          <tbody id="apiMessageRows">
            <tr><td colspan="8" class="small">Cargando…</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>

<script>
(function(){
  const isSuper = ${isSuper ? 'true' : 'false'};
  const tenantEl = document.getElementById('fTenant');
  const fromEl = document.getElementById('fFrom');
  const toEl = document.getElementById('fTo');
  const rowsEl = document.getElementById('rows');
  const detailRowsEl = document.getElementById('detailRows');
  const detailNoteEl = document.getElementById('detailNote');
  const conversationDetailCard = document.getElementById('conversationDetailCard');
  const conversationKpis = document.getElementById('conversationKpis');
  const apiMessagesCard = document.getElementById('apiMessagesCard');
  const apiMessageSummary = document.getElementById('apiMessageSummary');
  const apiMessageRows = document.getElementById('apiMessageRows');
  const realMessageRows = document.getElementById('realMessageRows');
  if(realMessageRows)realMessageRows.addEventListener('click',async function(event){
    const button=event.target.closest('[data-media-log]');if(!button)return;
    const box=button.parentElement,note=box.querySelector('[role="status"]'),id=button.dataset.mediaLog;
    button.disabled=true;note.textContent=' Recuperando desde WhatsApp…';
    try{
      const started=await fetch('/api/token-control/messages/'+encodeURIComponent(id)+'/media',{method:'POST',headers:{'X-Asisto-Media':'1'},credentials:'same-origin'});
      if(!started.ok)throw Error('unavailable');
      const initial=await started.json();
      if(initial.status==='requires_update'){note.textContent=' Requiere actualizar el agente de esta sesión a 4.05.16 o superior.';button.disabled=false;return;}
      let result;
      for(let attempt=0;attempt<30;attempt++){
        if(!box.isConnected)return;
        const response=await fetch('/api/token-control/media/'+encodeURIComponent(id),{credentials:'same-origin'});
        if(!response.ok)throw Error('unavailable');result=await response.json();
        if(result.status!=='pending')break;
        await new Promise(resolve=>setTimeout(resolve,2000));
      }
      if(result?.status!=='ready')throw Error('unavailable');
      const failed=function(){box.replaceChildren(document.createTextNode('Archivo no disponible o formato no reproducible.'));};
      if(result.kind==='image'){
        const link=document.createElement('a'),img=document.createElement('img');link.href=result.url;link.target='_blank';link.rel='noopener';
        img.src=result.url;img.alt='Imagen del mensaje. Tocar para ampliar.';img.style.cssText='max-width:240px;max-height:180px;object-fit:contain;display:block';img.addEventListener('error',failed);link.append(img);box.replaceChildren(link);
      }else{const audio=document.createElement('audio');audio.controls=true;audio.preload='none';audio.src=result.url;audio.style.cssText='max-width:100%;width:280px';audio.addEventListener('error',failed);box.replaceChildren(audio);}
    }catch{note.textContent=' Archivo no disponible: puede haber vencido o la sesión necesitar actualizarse.';button.disabled=false;}
  });
  const msgEl = document.getElementById('msg');
  const kpiTokens = document.getElementById('kpiTokens');
  const kpiRealCost = document.getElementById('kpiRealCost');
  const kpiBilledCost = document.getElementById('kpiBilledCost');
  const exchangeRateNote = document.getElementById('exchangeRateNote');
  const kpiEvents = document.getElementById('kpiEvents');
  const kpiLastUse = document.getElementById('kpiLastUse');
  const kpiConversations = document.getElementById('kpiConversations');
  const kpiCompleted = document.getElementById('kpiCompleted');
  const kpiAvgConversation = document.getElementById('kpiAvgConversation');
  const kpiAvgBilled = document.getElementById('kpiAvgBilled');
  const kpiMonOperations=document.getElementById('kpiMonOperations'),kpiMonCredits=document.getElementById('kpiMonCredits'),kpiMonReal=document.getElementById('kpiMonReal'),kpiMonBilled=document.getElementById('kpiMonBilled'),monCurrencies=document.getElementById('monCurrencies'),featureChart=document.getElementById('featureChart'),domainChart=document.getElementById('domainChart'),billingHealth=document.getElementById('billingHealth');
  const btnReload = document.getElementById('btnReload');
  const btnLoadConversations = document.getElementById('btnLoadConversations');
  const btnLoadMessages = document.getElementById('btnLoadMessages');
  let loadSequence = 0;
  let lastTokenSummary = null;
  let lastApiSummary = null;
  let lastMonetizationSummary = null;
  let lastExchangeRate = null;

  function esc(s){
    return String(s||'').replace(/[&<>"']/g, function(c){ return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]); });
  }
  function num(v){
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }
  function fmtInt(v){
    return new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 }).format(num(v));
  }
  function fmtMoney(v){
    return new Intl.NumberFormat('es-AR', {
      style:'currency',
      currency:'USD',
      minimumFractionDigits:2,
      maximumFractionDigits:6
    }).format(num(v));
  }

  function fmtCurrency(v,currency){
    const c=String(currency||'ARS').toUpperCase();
    try{
      return new Intl.NumberFormat('es-AR',{
        style:'currency',
        currency:c,
        minimumFractionDigits:2,
        maximumFractionDigits:c==='USD'?6:2
      }).format(num(v));
    }catch{
      return c+' '+num(v).toFixed(2);
    }
  }
  function amountMapWithAi(aiUsd,apiMap){
    const out={};
    const ai=num(aiUsd);
    if(ai) out.USD=ai;
    Object.keys(apiMap||{}).forEach(function(c){
      const key=String(c||'ARS').toUpperCase();
      out[key]=num(out[key])+num(apiMap[c]);
    });
    return out;
  }
  function amountMapText(map){
    const keys=Object.keys(map||{}).filter(function(c){return Math.abs(num(map[c]))>0;});
    if(!keys.length)return fmtCurrency(0,'USD');
    keys.sort(function(a,b){if(a==='USD')return -1;if(b==='USD')return 1;if(a==='ARS')return -1;if(b==='ARS')return 1;return a.localeCompare(b);});
    return keys.map(function(c){return fmtCurrency(map[c],c);}).join(' / ');
  }
  function renderBars(root,items,label,value){
    if(!root)return;const rows=(items||[]).filter(function(x){return num(value(x))>0;}).sort(function(a,b){return num(value(b))-num(value(a));}).slice(0,10),max=Math.max(1,...rows.map(function(x){return num(value(x));}));
    root.innerHTML=rows.length?rows.map(function(x){const v=num(value(x));return '<div class="barRow"><div class="barLabel" title="'+esc(label(x))+'">'+esc(label(x))+'</div><div class="barTrack"><div class="barFill" style="width:'+Math.max(1,v/max*100).toFixed(1)+'%"></div></div><div class="barValue">'+fmtInt(v)+'</div></div>';}).join(''):'<div class="emptyChart">Todavía no hay consumos medidos para este período.</div>';
  }
  function renderMonetization(j){
    const totals=j&&j.totals||{};kpiMonOperations.textContent=fmtInt(totals.operations);kpiMonCredits.textContent=fmtInt(totals.credits);kpiMonReal.textContent=fmtMoney(totals.realCost);renderBars(featureChart,j&&j.byType,function(x){return x.name||x.eventKey;},function(x){return x.quantity;});
  }
  function renderBillingHealth(items){
    if(!billingHealth)return;
    const rows=Array.isArray(items)?items:[];
    const disabled=rows.filter(function(x){return num(x.total_tokens)>0&&x.billing_configured===false;}).length;
    const configured=Math.max(0,rows.length-disabled);
    const card=function(kind,icon,title,detail){return '<div class="healthItem '+kind+'"><div class="healthIcon">'+icon+'</div><div><b>'+esc(title)+'</b><span>'+esc(detail)+'</span></div></div>';};
    billingHealth.innerHTML=card(disabled?'danger':'','✓',configured+' clientes listos',disabled?'Hay '+disabled+' con tarifa pendiente.':'Configuración de cobro completa.')+card('','≡',fmtInt(rows.length)+' clientes en el reporte','El detalle técnico queda oculto hasta solicitarlo.');
  }
  function renderTimeline(j){
    if(!domainChart)return;
    const rows=(j&&Array.isArray(j.items)?j.items:[]).slice().sort(function(a,b){return String(a.date).localeCompare(String(b.date));});
    const hourly=String(j&&j.granularity||'')==='hour';
    if(!rows.length){domainChart.innerHTML='<div class="emptyChart">Todavía no hay consumos para este período.</div>';return;}
    const width=720,height=205,left=48,right=16,top=15,bottom=30,plotW=width-left-right,plotH=height-top-bottom;
    const maxTokens=Math.max(1,...rows.map(function(x){return num(x.tokens);}));
    const maxBilled=Math.max(0.000001,...rows.map(function(x){return num(x.billed);}));
    const maxMessages=Math.max(1,...rows.map(function(x){return num(x.messages);}));
    const x=function(i){return left+(rows.length===1?plotW/2:i*plotW/(rows.length-1));};
    const yToken=function(v){return top+plotH-(num(v)/maxTokens*plotH);};
    const yBill=function(v){return top+plotH-(num(v)/maxBilled*plotH);};
    const yMessage=function(v){return top+plotH-(num(v)/maxMessages*plotH);};
    const path=function(getY){return rows.map(function(row,i){return (i?'L':'M')+x(i).toFixed(1)+' '+getY(row).toFixed(1);}).join(' ');};
    const tokenPath=path(function(row){return yToken(row.tokens);}),billPath=path(function(row){return yBill(row.billed);}),messagePath=path(function(row){return yMessage(row.messages);});
    const grid=[0,.25,.5,.75,1].map(function(p){const y=top+plotH*p;return '<line class="timelineGrid" x1="'+left+'" y1="'+y+'" x2="'+(width-right)+'" y2="'+y+'"/>';}).join('');
    const step=Math.max(1,Math.ceil(rows.length/5));
    const labels=rows.map(function(row,i){if(i%step&&i!==rows.length-1)return '';const d=String(row.date||''),label=hourly?d.slice(11,16):(d.slice(8,10)+'/'+d.slice(5,7));return '<text class="axisLabel" text-anchor="middle" x="'+x(i)+'" y="'+(height-7)+'">'+esc(label)+'</text>';}).join('');
    const points=rows.map(function(row,i){const title=esc(String(row.date)+' · '+fmtInt(row.tokens)+' tokens · '+fmtMoney(row.billed)+' · '+fmtInt(row.messages)+' mensajes');return '<circle class="timelinePoint tokens" cx="'+x(i)+'" cy="'+yToken(row.tokens)+'" r="3"><title>'+title+'</title></circle><circle class="timelinePoint billing" cx="'+x(i)+'" cy="'+yBill(row.billed)+'" r="3"><title>'+title+'</title></circle><circle class="timelinePoint messages" cx="'+x(i)+'" cy="'+yMessage(row.messages)+'" r="3"><title>'+title+'</title></circle>';}).join('');
    const totalTokens=rows.reduce(function(sum,row){return sum+num(row.tokens);},0),totalBilled=rows.reduce(function(sum,row){return sum+num(row.billed);},0),totalMessages=rows.reduce(function(sum,row){return sum+num(row.messages);},0);
    const period=hourly?('Detalle horario del '+String(rows[0].date).slice(0,10)):(rows[0].date+' a '+rows[rows.length-1].date);
    domainChart.innerHTML='<svg viewBox="0 0 '+width+' '+height+'" role="img" aria-label="Evolución de tokens, cobro de IA y mensajes de WhatsApp">'+grid+'<path class="timelineTokens" d="'+tokenPath+'"/><path class="timelineBilling" d="'+billPath+'"/><path class="timelineMessages" d="'+messagePath+'"/>'+points+labels+'</svg><div class="timelineSummary"><span>Total: <b>'+fmtInt(totalTokens)+' tokens</b></span><span>Cobro IA: <b>'+fmtMoney(totalBilled)+'</b></span><span>WhatsApp: <b>'+fmtInt(totalMessages)+' mensajes</b></span><span>'+esc(period)+'</span></div>';
  }
  function amountStackHtml(aiUsd,apiMap){
    const apiKeys=Object.keys(apiMap||{}).filter(function(c){return Math.abs(num(apiMap[c]))>0;});
    const combined=amountMapWithAi(aiUsd,apiMap);
    const main='<span class="main">'+esc(amountMapText(combined))+'</span>';
    if(!apiKeys.length)return '<div class="amountStack">'+main+'</div>';
    const apiText=apiKeys.map(function(c){return fmtCurrency(apiMap[c],c);}).join(' / ');
    return '<div class="amountStack">'+main+'<span class="sub">Incluye API Mensajes: '+esc(apiText)+'</span></div>';
  }
  function newerDate(a,b){
    const ta=Date.parse(a||0),tb=Date.parse(b||0);
    if(Number.isFinite(tb)&&(!Number.isFinite(ta)||tb>ta))return b;
    return a;
  }
  function serviceLabels(it){
    const channels=(Array.isArray(it&&it.channels)?it.channels:[]).map(function(x){return String(x||'').toLowerCase();});
    const usages=(Array.isArray(it&&it.usage_types)?it.usage_types:[]).map(function(x){return String(x||'').toLowerCase();});
    const out=[];
    const add=function(label){if(label&&!out.includes(label))out.push(label);};
    if(channels.includes('help_api')||usages.some(function(x){return x.indexOf('ayuda_')===0;}))add('Ayuda de Manager');
    if(channels.includes('whatsapp_tasks')||usages.some(function(x){return x.indexOf('task')>=0;}))add('Tareas de WhatsApp');
    if(channels.includes('api_messages'))add('API Mensajes');
    if(channels.includes('qr_web'))add('Web / QR');
    if(channels.includes('whatsapp'))add('Chat de WhatsApp');
    if(num(it&&it.audio_input_tokens)+num(it&&it.audio_output_tokens)>0)add('Audio / transcripción');
    if(!out.length&&num(it&&it.total_tokens)>0)add('IA conversacional');
    if(num(it&&it.real_messages)>0||num(it&&it.api_windows)>0)add('API Mensajes');
    return out;
  }
  function servicesHtml(it){
    const labels=serviceLabels(it);
    return labels.length?'<div class="stack">'+labels.map(function(label){return '<span class="chip">'+esc(label)+'</span>';}).join('')+'</div>':'<span class="small">Sin consumo identificado</span>';
  }
  function channelLabel(it){
    const channel=String(it&&it.channelType||'').toLowerCase();
    const mode=String(it&&it.botMode||'').toLowerCase();
    if(channel==='help_api'||mode==='ayuda')return 'Ayuda de Manager';
    if(channel==='whatsapp_tasks'||mode==='tareas_whatsapp')return 'Tareas de WhatsApp';
    if(channel==='api_messages')return 'API Mensajes';
    if(channel==='qr_web')return 'Web / QR';
    if(channel==='whatsapp')return 'Chat de WhatsApp';
    return channel||'IA conversacional';
  }

  function fmtOrderMoney(v){
    return new Intl.NumberFormat('es-AR', { style:'currency', currency:'ARS', maximumFractionDigits:0 }).format(num(v));
  }
  function fmtDate(v){
    const s = String(v || '').trim();
    if (!s) return '-';
    try { return new Date(s).toLocaleString('es-AR'); } catch { return s; }
  }

  function shortId(v){
    const s = String(v || '').trim();
    if (!s) return '-';
    return s.length > 12 ? s.slice(0,6) + '…' + s.slice(-6) : s;
  }
  function statusClass(status){
    const s = String(status || '').toUpperCase();
    if (s === 'COMPLETED') return 'completed';
    if (s === 'CANCELLED' || s === 'CANCELED') return 'cancelled';
    if (s.indexOf('PENDIENTE') === 0) return 'pending';
    if (s.indexOf('CLOSED') === 0) return 'closed';
    return '';
  }

  function checkedValues(name){ return Array.from(document.querySelectorAll('input[name="' + name + '"]:checked')).map(function(x){ return x.value; }); }
  function allValues(name){ return Array.from(document.querySelectorAll('input[name="' + name + '"]')).map(function(x){ return x.value; }); }
  function updateMultiSummary(detailsId,name,prefix){
    const root=document.getElementById(detailsId); if(!root)return;
    const selected=checkedValues(name), all=allValues(name);
    root.querySelector('summary').textContent=prefix+': '+(!selected.length?'Ninguno':(selected.length===all.length?'Todos':selected.length+' seleccionados'));
  }
  function setupMulti(detailsId,name,prefix){
    const root=document.getElementById(detailsId); if(!root)return;
    const changed=function(){ updateMultiSummary(detailsId,name,prefix); load(); };
    root.querySelectorAll('input[name="'+name+'"]').forEach(function(x){x.addEventListener('change',changed);});
    root.querySelectorAll('[data-select-all]').forEach(function(b){b.addEventListener('click',function(e){e.preventDefault();root.querySelectorAll('input[name="'+name+'"]').forEach(function(x){x.checked=true;});changed();});});
    root.querySelectorAll('[data-clear-all]').forEach(function(b){b.addEventListener('click',function(e){e.preventDefault();root.querySelectorAll('input[name="'+name+'"]').forEach(function(x){x.checked=false;});changed();});});
    updateMultiSummary(detailsId,name,prefix);
  }


  function buildQuery(includeView){
    const qs = new URLSearchParams();
    const tenant = String(tenantEl.value || '').trim();
    const from = String(fromEl.value || '').trim();
    const to = String(toEl.value || '').trim();
    if (tenant) qs.set('tenantId', tenant);
    if (from) qs.set('from', from);
    if (to) qs.set('to', to);
    const types=checkedValues('tokenType'), allTypes=allValues('tokenType');
    const channels=checkedValues('tokenChannel'), allChannels=allValues('tokenChannel');
    if (types.length !== allTypes.length) qs.set('types', types.length ? types.join(',') : 'none');
    if (channels.length !== allChannels.length) qs.set('channels', channels.length ? channels.join(',') : 'none');
    if (includeView) qs.set('limit', '500');
    return qs;
  }

  async function getJson(url){
    const controller = new AbortController();
    const timeout = setTimeout(function(){ controller.abort(); }, 45000);
    try {
    const r = await fetch(url, {
      headers: { 'Accept':'application/json' },
      credentials: 'same-origin', signal: controller.signal
    });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error((j && (j.error || j.message)) || ('HTTP ' + r.status));
    if (!j || typeof j !== 'object') throw new Error('Respuesta inválida. Volvé a iniciar sesión y reintentá.');
    return j;
    } catch(error) {
      if(error && error.name === 'AbortError') throw new Error('La consulta demoró demasiado. Reintentá o elegí un rango menor.');
      throw error;
    } finally { clearTimeout(timeout); }
  }

  function mergeAmountMaps(){
    const out={};
    Array.from(arguments).forEach(function(map){Object.keys(map||{}).forEach(function(currency){const key=String(currency||'ARS').toUpperCase();out[key]=num(out[key])+num(map[currency]);});});
    return out;
  }
  function apiBillingResolution(it){
    const items=Array.isArray(it&&it.monetization_items)?it.monetization_items:[],sources=Array.isArray(it&&it.api_sources)?it.api_sources:[];
    const perMessage=[],legacyAmounts={};
    sources.forEach(function(source){
      if(num(source.windows)<=0)return; // No window evidence: retain existing metering, never erase a charge.
      const item=items.find(function(row){return String(row&&row.eventKey||'')==='whatsapp.api_sent'&&String(row.sourceTenantId||row.tenantId||'')===String(source.tenantId||'');});
      // The persisted windows are authoritative, including historical tariffs.
      // Remove the overlapping metering charge, never price every message again.
      if(item)perMessage.push({item:item,currency:String(item.currency||'ARS').toUpperCase(),amount:0});
      Object.assign(legacyAmounts,mergeAmountMaps(legacyAmounts,source.byCurrency||{}));
    });
    return {perMessage:perMessage,legacyAmounts:legacyAmounts};
  }
  function billingTotalMap(it){
    const resolution=apiBillingResolution(it);
    const monetizationMap=Object.assign({},it&&it.monetization_amounts||{});
    resolution.perMessage.forEach(function(entry){monetizationMap[entry.currency]=Math.max(0,num(monetizationMap[entry.currency])-num(entry.item.billedAmount))+num(entry.amount);});
    return mergeAmountMaps(amountMapWithAi(it&&it.billed_cost,resolution.legacyAmounts),monetizationMap);
  }
  function billingTotalArs(it,fx){
    const amounts=billingTotalMap(it),rate=num(fx&&fx.rate);
    if(Object.keys(amounts).some(function(c){return c!=='ARS'&&c!=='USD'&&num(amounts[c])!==0;}))return null;
    if(num(amounts.USD)!==0&&rate<=0)return null;
    return Math.round((num(amounts.ARS)+(num(amounts.USD)*rate))*100)/100;
  }
  function billingConceptsHtml(it){
    const domains=new Map();
    function domain(key){
      key=String(key||it.tenantId||'');
      if(!domains.has(key))domains.set(key,{tenantId:key,total_tokens:0,events:0,billed_cost:0,service_sources:[],api_sources:[],api_messages:0,api_windows:0,monetization_items:[],monetization_amounts:{}});
      return domains.get(key);
    }
    (it.service_sources||[]).forEach(function(source){const row=domain(source.tenantId);row.service_sources.push(source);row.total_tokens+=num(source.total_tokens);row.events+=num(source.events);row.billed_cost+=num(source.billed_cost);});
    (it.api_sources||[]).forEach(function(source){if(!num(source.windows)&&!num(source.messages))return;const row=domain(source.tenantId);row.api_sources.push(source);row.api_messages+=num(source.messages);row.api_windows+=num(source.windows);});
    (it.monetization_sources||[]).forEach(function(source){const row=domain(source.tenantId);row.monetization_amounts=mergeAmountMaps(row.monetization_amounts,source.billedAmount||{});});
    (it.monetization_items||[]).forEach(function(item){domain(item.sourceTenantId||item.tenantId).monetization_items.push(item);});
    if(!domains.size)return '<span class="small">Sin cargos en el período</span>';
    return Array.from(domains.values()).sort(function(a,b){if(a.tenantId===it.tenantId)return -1;if(b.tenantId===it.tenantId)return 1;return a.tenantId.localeCompare(b.tenantId);}).map(function(row){
      return '<section class="billingConcepts" data-domain="'+esc(row.tenantId)+'"><b>Dominio '+esc(row.tenantId)+'</b>'+billingDomainConceptsHtml(row)+'<div class="money">Subtotal: '+esc(amountMapText(billingTotalMap(row)))+'</div></section>';
    }).join('');
  }
  function billingDomainConceptsHtml(it){
    const lines=[];
    if(num(it.total_tokens)>0){
      const sourceLabels=(Array.isArray(it.service_sources)?it.service_sources:[]).flatMap(function(source){return (source.labels||[]).map(function(label){return label+' ('+source.tenantId+')';});});
      const labels=sourceLabels.join(', ')||serviceLabels(it).join(', ')||'IA';
      lines.push('<div class="stack"><b>IA · '+esc(labels)+'</b><span class="small">'+fmtInt(it.events)+' operaciones</span><span class="money">'+esc(fmtMoney(it.billed_cost))+'</span></div>');
    }
    const resolution=apiBillingResolution(it);
    if(Object.keys(resolution.legacyAmounts).length&&(num(it.api_windows)>0||num(it.api_messages)>0)){
      lines.push('<div class="stack"><b>API Mensajes · cobro por ventana</b><span class="small">'+fmtInt(it.api_messages)+' mensajes · '+fmtInt(it.api_windows)+' ventanas facturables</span><span class="money">'+esc(amountMapText(resolution.legacyAmounts))+'</span></div>');
    }
    (Array.isArray(it.monetization_items)?it.monetization_items:[]).filter(function(item){return String(item.group||'')!=='ai'&&String(item.eventKey||'')!=='whatsapp.api_sent';}).forEach(function(item){
      const amount=num(item.billedAmount),currency=String(item.currency||'ARS');
      const source=String(item.sourceTenantId||'');
      lines.push('<div class="stack"><b>'+esc(item.name||item.eventKey||'Consumo')+(source&&source!==String(it.tenantId||'')?' ('+esc(source)+')':'')+'</b><span class="small">'+fmtInt(item.quantity)+' '+esc(item.unit||'operaciones')+'</span><span class="money">'+(amount?esc(fmtCurrency(amount,currency)):'Sin cargo')+'</span></div>');
    });
    return lines.length?'<div class="billingConcepts">'+lines.join('')+'</div>':'<span class="small">Sin cargos en el período</span>';
  }
  function alignBillingDomainRows(){
    Array.from(rowsEl.children).filter(function(row){return !row.hidden;}).forEach(function(row){
      const cells=Array.from(row.cells);
      if(cells.length<3)return;
      const details=Array.from(cells[1].querySelectorAll('.domainDetails > .stack'));
      const sections=Array.from(cells[2].querySelectorAll('section[data-domain]'));
      if(!sections.length)return;
      const count=sections.length;
      cells.forEach(function(cell,index){if(index!==1&&index!==2)cell.rowSpan=count;});
      const anchor=row.nextSibling;
      sections.forEach(function(section,index){
        const target=index===0?row:document.createElement('tr');
        const detailCell=index===0?cells[1]:document.createElement('td');
        const conceptCell=index===0?cells[2]:document.createElement('td');
        const detail=details.find(function(node){return node.querySelector('b')?.textContent===section.dataset.domain;});
        detailCell.replaceChildren();
        if(detail)detailCell.appendChild(detail);
        else {const title=document.createElement('b');title.textContent=section.dataset.domain;detailCell.appendChild(title);}
        section.querySelector(':scope > b')?.remove();
        conceptCell.replaceChildren(section);
        detailCell.style.verticalAlign='top';conceptCell.style.verticalAlign='top';
        target.dataset.billingDomain=section.dataset.domain;
        if(index){target.append(detailCell,conceptCell);rowsEl.insertBefore(target,anchor);}
      });
    });
  }
  function domainDetailsHtml(it){
    const domains=new Map();
    function ensureDomain(tenantId){
      const key=String(tenantId||it.tenantId||'').trim();
      if(!domains.has(key))domains.set(key,{tenantId:key,labels:[],events:0,tokens:0,messages:0,windows:0,operations:0});
      return domains.get(key);
    }
    (Array.isArray(it.service_sources)?it.service_sources:[]).forEach(function(source){
      const row=ensureDomain(source.tenantId);
      row.labels=[...new Set([...(row.labels||[]),...(source.labels||[])])];
      row.events+=num(source.events);row.tokens+=num(source.total_tokens);
    });
    (Array.isArray(it.api_sources)?it.api_sources:[]).forEach(function(source){
      const row=ensureDomain(source.tenantId);row.messages+=num(source.messages);row.windows+=num(source.windows);
      if(!row.labels.includes('API Mensajes'))row.labels.push('API Mensajes');
    });
    (Array.isArray(it.monetization_items)?it.monetization_items:[]).forEach(function(item){
      const row=ensureDomain(item.sourceTenantId||item.tenantId);row.operations+=num(item.quantity);
      const label=String(item.name||item.eventKey||'Consumo');if(label&&!row.labels.includes(label))row.labels.push(label);
    });
    if(!domains.size)ensureDomain(it.tenantId);
    return '<div class="billingConcepts domainDetails">'+Array.from(domains.values()).sort(function(a,b){
      if(a.tenantId===String(it.tenantId||''))return -1;if(b.tenantId===String(it.tenantId||''))return 1;return a.tenantId.localeCompare(b.tenantId);
    }).map(function(row){
      const measures=[];
      if(row.events)measures.push(fmtInt(row.events)+' operaciones IA');
      if(row.messages)measures.push(fmtInt(row.messages)+' mensajes API');
      if(row.windows)measures.push(fmtInt(row.windows)+' ventanas');
      if(row.operations)measures.push(fmtInt(row.operations)+' consumos');
      return '<div class="stack"><b>'+esc(row.tenantId)+'</b><span class="small">'+esc(row.labels.join(' · ')||'Sin consumo identificado')+'</span>'+(measures.length?'<span class="small">'+esc(measures.join(' · '))+'</span>':'')+'</div>';
    }).join('')+'</div>';
  }
  function renderDomainSummary(j,apiJ,monJ,fxJ){
    const aiItems = Array.isArray(j.items) ? j.items : [];
    const totals = j.totals || {};

    const apiTenants = Array.isArray(apiJ&&apiJ.byTenant) ? apiJ.byTenant : [];
    const apiTotals = (apiJ&&apiJ.totals) || {};
    const monDomains=Array.isArray(monJ&&monJ.byDomain)?monJ.byDomain:[];
    const monItems=Array.isArray(monJ&&monJ.items)?monJ.items:[];
    const billingOwners=j&&j.billingOwners||{};

    const merged=new Map();
    function ownerOf(key){return String(billingOwners[key]||key);}
    function ensure(key,seed){let it=merged.get(key);if(!it){it={tenantId:key,company:seed&&seed.company||'',number:seed&&seed.number||'',message_input_tokens:0,message_output_tokens:0,audio_input_tokens:0,audio_output_tokens:0,total_tokens:0,events:0,billed_cost:0,real_cost:0,gross_margin:0,billing_configured:true,last_at:null,channels:[],usage_types:[],api_amounts:{},api_windows:0,api_messages:0,real_messages:0,api_sources:[],monetization_amounts:{},monetization_items:[],service_sources:[]};merged.set(key,it);}return it;}
    aiItems.forEach(function(source){
      const sourceKey=String(source.tenantId||''),key=ownerOf(sourceKey),it=ensure(key,sourceKey===key?source:null);
      ['message_input_tokens','message_output_tokens','audio_input_tokens','audio_output_tokens','total_tokens','events','unpriced_events','billed_cost','real_cost','gross_margin'].forEach(function(field){it[field]=num(it[field])+num(source[field]);});
      it.channels=[...new Set([...(it.channels||[]),...(source.channels||[])])];it.usage_types=[...new Set([...(it.usage_types||[]),...(source.usage_types||[])])];
      it.last_at=newerDate(it.last_at,source.last_at);if(source.billing_configured===false)it.billing_configured=false;
      if(sourceKey===key){it.company=source.company||it.company;it.number=source.number||it.number;}
      it.service_sources.push({tenantId:sourceKey,labels:serviceLabels(source),events:num(source.events),total_tokens:num(source.total_tokens),billed_cost:num(source.billed_cost)});
    });
    apiTenants.forEach(function(api){
      const sourceKey=String(api.tenantId||''),key=ownerOf(sourceKey);
      let it=ensure(key,sourceKey===key?api:null);
      if(!it.company)it.company=api.company||'';
      if(!it.number)it.number=api.number||'';
      it.api_amounts=mergeAmountMaps(it.api_amounts,api.byCurrency||{});
      it.api_windows+=num(api.windows);
      it.api_messages+=num(api.messages);
      it.real_messages+=num(api.realMessages);
      it.api_sources.push({tenantId:sourceKey,messages:num(api.messages),windows:num(api.windows),byCurrency:api.byCurrency||{}});
      it.last_at=newerDate(it.last_at,api.last_at);
    });
    monDomains.forEach(function(domain){const sourceKey=String(domain.tenantId||''),key=ownerOf(sourceKey),it=ensure(key);(it.monetization_sources||(it.monetization_sources=[])).push({tenantId:sourceKey,billedAmount:domain.billedAmount||{}});it.monetization_amounts=mergeAmountMaps(it.monetization_amounts,domain.billedAmount||{});it.monetization_operations+=num(domain.operations);it.included_credits+=num(domain.includedCreditsApplied);it.last_at=newerDate(it.last_at,domain.lastAt);});
    monItems.forEach(function(item){const sourceKey=String(item.tenantId||''),key=ownerOf(sourceKey),it=ensure(key);it.monetization_items.push(Object.assign({},item,{sourceTenantId:sourceKey,tenantId:key}));});
    const items=Array.from(merged.values()).sort(function(a,b){return String(a.tenantId||'').localeCompare(String(b.tenantId||''));});

    if(exchangeRateNote){
      exchangeRateNote.textContent=fxJ&&fxJ.ok
        ?('Cotización usada: USD 1 = '+fmtCurrency(fxJ.rate,'ARS')+' · '+String(fxJ.source||'BCRA')+' · '+String(fxJ.quotedDate||'sin fecha')+(fxJ.stale?' · último valor disponible':''))
        :'No se pudo obtener la cotización oficial. El total en pesos queda pendiente.';
    }

    renderBillingHealth(items);

    kpiTokens.textContent = fmtInt(totals.total_tokens || 0);
    const headlineMap=items.reduce(function(acc,item){return mergeAmountMaps(acc,billingTotalMap(item));},{});
    const domainArsTotals=items.map(function(item){return billingTotalArs(item,fxJ);});
    const grandTotalArs=domainArsTotals.some(function(value){return value===null;})?null:domainArsTotals.reduce(function(sum,value){return sum+Math.round(value*100);},0)/100;
    const grandTotalHtml=grandTotalArs===null?'<span class="status pending">COTIZACIÓN PENDIENTE</span>':'<b>'+esc(fmtCurrency(grandTotalArs,'ARS'))+'</b>';
    const nonAiMap=items.reduce(function(acc,item){
      const itemMap=billingTotalMap(item);
      if(num(item.billed_cost))itemMap.USD=num(itemMap.USD)-num(item.billed_cost);
      return mergeAmountMaps(acc,itemMap);
    },{});
    Object.keys(nonAiMap).forEach(function(currency){if(Math.abs(num(nonAiMap[currency]))<0.0000005)delete nonAiMap[currency];});
    kpiBilledCost.innerHTML = '<div class="amountStack"><span class="main">'+grandTotalHtml+'</span><span class="small">'+esc(amountMapText(headlineMap))+'</span></div>';
    kpiMonBilled.textContent=amountMapText(nonAiMap);
    monCurrencies.innerHTML=Object.keys(nonAiMap).map(function(currency){return '<span>'+esc(fmtCurrency(nonAiMap[currency],currency))+'</span>';}).join('');
    if (isSuper && kpiRealCost) kpiRealCost.textContent = fmtMoney(totals.real_cost || 0);
    if (!isSuper && kpiEvents) kpiEvents.textContent = fmtInt(totals.events || 0);
    if (!isSuper && kpiLastUse) kpiLastUse.textContent = fmtDate(newerDate(totals.last_at,apiTotals.last_at));

    if (!items.length) {
      rowsEl.innerHTML = '<tr><td colspan="' + (isSuper ? '7' : '6') + '" class="small">No hay consumos para los filtros seleccionados.</td></tr>';
      return;
    }

    rowsEl.innerHTML = items.map(function(it){
     const company = String(it.company || '').trim();
      const number = String(it.number || '').trim();
      const needsReview=num(it.total_tokens)>0&&it.billing_configured===false;
      const state=needsReview?'<span class="status pending">REVISAR TARIFA</span>':'<span class="status active">LISTO</span>';
      const detailId='technical-'+String(it.tenantId||'').replace(/[^a-z0-9_-]/gi,'');
      const totalMap=billingTotalMap(it);
      const totalArs=billingTotalArs(it,fxJ);
      const totalArsHtml=totalArs===null?'<span class="status pending">COTIZACIÓN PENDIENTE</span>':('<b>'+esc(fmtCurrency(totalArs,'ARS'))+'</b><span class="small">'+esc(amountMapText(totalMap))+'</span>');
      const technical='<tr id="'+detailId+'" hidden><td colspan="'+(isSuper?'7':'6')+'"><div class="kpis detail"><div class="kpi"><div class="t">Entrada texto</div><div class="v">'+fmtInt(it.message_input_tokens)+'</div></div><div class="kpi"><div class="t">Salida texto</div><div class="v">'+fmtInt(it.message_output_tokens)+'</div></div><div class="kpi"><div class="t">Audio</div><div class="v">'+fmtInt(num(it.audio_input_tokens)+num(it.audio_output_tokens))+'</div></div><div class="kpi"><div class="t">Total tokens</div><div class="v">'+fmtInt(it.total_tokens)+'</div></div><div class="kpi"><div class="t">Eventos IA</div><div class="v">'+fmtInt(it.events)+'</div></div><div class="kpi"><div class="t">Último uso</div><div class="v" style="font-size:14px">'+esc(fmtDate(it.last_at))+'</div></div></div></td></tr>';
      if (!isSuper) {
        return '<tr>' +
          '<td><div class="tenantHead"><span class="pill">' + esc(it.tenantId || '') + '</span>' +
          (company ? '<span class="small">' + esc(company) + '</span>' : '') + '</div></td>' +
          '<td>'+domainDetailsHtml(it)+'</td><td>' + billingConceptsHtml(it) + '</td><td class="money"><div class="amountStack">'+totalArsHtml+'</div></td><td>'+state+'</td><td><button class="btn2 technicalToggle" type="button" data-target="'+detailId+'">Detalle técnico</button></td></tr>'+technical;
      }
      return '<tr>' +
        '<td><div class="tenantHead"><span class="pill">' + esc(it.tenantId || '') + '</span>' +
        (company ? '<span class="small">' + esc(company) + '</span>' : '') +
        (number ? '<span class="small">' + esc(number) + '</span>' : '') + '</div></td>' +
        '<td>'+domainDetailsHtml(it)+'</td><td>' + billingConceptsHtml(it) + '</td><td class="money">' + fmtMoney(it.real_cost)+(it.unpriced_events?'<div class="small">Incompleto: '+fmtInt(it.unpriced_events)+' eventos sin tarifa</div>':'') + '</td><td class="money"><div class="amountStack">'+totalArsHtml+'</div></td>' +
        '<td>'+state+'</td><td><button class="btn2 technicalToggle" type="button" data-target="'+detailId+'">Detalle técnico</button></td></tr>'+technical;
    }).join('');
    alignBillingDomainRows();
    rowsEl.innerHTML+='<tr class="billingTotals" style="background:var(--bg);font-weight:700"><td colspan="3">TOTAL DEL PERÍODO · '+fmtInt(items.length)+' clientes</td>'+(isSuper?'<td class="money">'+fmtMoney(items.reduce(function(sum,item){return sum+num(item.real_cost);},0))+'</td>':'')+'<td class="money"><div class="amountStack">'+grandTotalHtml+'<span class="small">'+esc(amountMapText(headlineMap))+'</span></div></td><td colspan="2"></td></tr>';
  }

  function renderConversationSummary(j){
    const items = Array.isArray(j.items) ? j.items : [];
    const totals = j.totals || {};

    if (kpiConversations) kpiConversations.textContent = fmtInt(totals.conversations || 0);
    if (kpiCompleted) kpiCompleted.textContent = fmtInt(totals.completed_orders || 0);
    if (kpiAvgConversation) kpiAvgConversation.textContent = fmtInt(totals.average_tokens_per_conversation || 0);
    if (kpiAvgBilled) kpiAvgBilled.textContent = fmtMoney(totals.average_billed_cost_per_conversation || 0);

    const unassigned = num(totals.unassigned_tokens);
    detailNoteEl.innerHTML = unassigned > 0
      ? '<div class="warnBox">Hay ' + fmtInt(unassigned) + ' tokens históricos sin conversationId. Se incluyen en el total del dominio, pero no se pueden asignar a una conversación específica.</div>'
     : 'Todos los consumos del rango seleccionado tienen conversación asociada.';

    if (!items.length) {
      detailRowsEl.innerHTML = '<tr><td colspan="' + (isSuper ? '11' : '6') + '" class="small">No hay conversaciones con tokens para los filtros seleccionados.</td></tr>';
      return;
    }

    detailRowsEl.innerHTML = items.map(function(it){
      const status = String(it.status || 'OPEN').toUpperCase();
      const client = String(it.contactName || '').trim();
      const waId = String(it.waId || '').trim();
      const audio = num(it.audio_input_tokens) + num(it.audio_output_tokens);
      const isConversational = String(it.botMode || '').toLowerCase() === 'conversacional';
      const sessionInfo = isConversational
        ? '<span class="small">Sesión ' + fmtInt(it.sessionNumber || 1) + (num(it.sessionCount) > 1 ? (' de ' + fmtInt(it.sessionCount)) : '') + ' · corte ' + fmtInt(it.inactivityMinutes || 30) + ' min</span>'
        : '';
      const isHelp = String(it.botMode || '').toLowerCase() === 'ayuda';
      const helpQuery = String(it.helpQuery || '').trim();
      const helpWindow = String(it.helpWindow || '').trim();
      const helpVersion = String(it.helpVersion || '').trim();
      const helpResult = String(it.helpResult || '').trim();
      const helpInfo = isHelp
        ? '<span class="small"><b>Consulta:</b> ' + esc(helpQuery || '(sin texto; consulta por ventana)') + '</span>' +
          (helpWindow ? '<span class="small"><b>Ventana:</b> ' + esc(helpWindow) + '</span>' : '') +
          (helpVersion ? '<span class="small"><b>Versión:</b> ' + esc(helpVersion) + '</span>' : '') +
          (helpResult ? '<span class="small"><b>Resultado:</b> ' + esc(helpResult) + '</span>' : '')
        : '';
      const orderInfo = it.orderId
        ? '<span class="small">Pedido: ' + esc(shortId(it.orderId)) + '</span>'
        : (isHelp
            ? helpInfo
            : (isConversational ? '<span class="small">Conversacional</span>' : '<span class="small">Sin pedido</span>'));
      const orderTotal = num(it.pedido_total) > 0
        ? '<span class="small">Total pedido: ' + esc(fmtOrderMoney(it.pedido_total)) + '</span>'
        : '';
      if (!isSuper) {
        return '<tr>' +
          '<td><div class="stack"><span class="pill">' + esc(it.tenantId || '') + '</span><span class="status ' + statusClass(status) + '">' + esc(status) + '</span></div></td>' +
          '<td><div class="stack">' + (client ? '<b>' + esc(client) + '</b>' : '<span class="small">Sin nombre</span>') +
          (waId ? '<span class="small">' + esc(waId) + '</span>' : '') +
          '<span class="small"><b>Servicio:</b> ' + esc(channelLabel(it)) + '</span>' +
          (isHelp && helpQuery ? '<span class="small"><b>Consulta:</b> ' + esc(helpQuery) + '</span>' : '') +
          (isHelp && helpWindow ? '<span class="small"><b>Ventana:</b> ' + esc(helpWindow) + '</span>' : '') +
          '</div></td>' +
 
          '<td><div class="stack"><span>' + esc(fmtDate(it.first_at)) + '</span><span class="small">hasta ' + esc(fmtDate(it.last_at)) + '</span></div></td>' +
          '<td><b>' + fmtInt(it.total_tokens) + '</b></td><td>' + fmtInt(it.events) + '</td><td class="money">' + fmtMoney(it.billed_cost) + '</td>' +
        '</tr>';
      }
      return '<tr>' +
        '<td><div class="stack"><span class="pill">' + esc(it.tenantId || '') + '</span><span class="status ' + statusClass(status) + '">' + esc(status) + '</span></div></td>' +
        '<td><div class="stack">' + (client ? '<b>' + esc(client) + '</b>' : '<span class="small">Sin nombre</span>') +
        (waId ? '<span class="small">' + esc(waId) + '</span>' : '') + '<span class="small"><b>Servicio:</b> ' + esc(channelLabel(it)) + '</span></div></td>' +
        '<td><div class="stack"><span class="mono">' + esc(shortId(it.conversationId)) + '</span>' + sessionInfo + orderInfo + orderTotal + '</div></td>' +
        '<td><div class="stack"><span>' + esc(fmtDate(it.first_at)) + '</span><span class="small">hasta ' + esc(fmtDate(it.last_at)) + '</span></div></td>' +
        '<td>' + fmtInt(it.message_input_tokens) + '</td><td>' + fmtInt(it.message_output_tokens) + '</td><td>' + fmtInt(audio) + '</td>' +
        '<td><b>' + fmtInt(it.total_tokens) + '</b></td><td>' + fmtInt(it.events) + '</td>' +
        '<td class="money">' + fmtMoney(it.real_cost)+(it.unpriced_events?'<div class="small">Incompleto: '+fmtInt(it.unpriced_events)+' eventos sin tarifa</div>':'') + '</td><td class="money">' + fmtMoney(it.billed_cost) + '</td>' +

      '</tr>';
    }).join('');
  }


  function renderApiMessageWindows(j,showDetails){
    const enabled=!!(j&&j.enabled);
    if(apiMessagesCard)apiMessagesCard.hidden=!enabled||!showDetails;
    if(!enabled)return;

    const items=Array.isArray(j.items)?j.items:[];
    const totals=j.totals||{};
    const amounts=amountMapText(totals.byCurrency||{});
    apiMessageSummary.innerHTML=
      '<span class="chip"><b>'+fmtInt(totals.realMessages||0)+'</b> enviados por WhatsApp</span>'+
      '<span class="chip"><b>'+fmtInt(totals.messages||0)+'</b> mensajes API</span>'+
      '<span class="chip"><b>'+fmtInt(Math.max(0,num(totals.realMessages)-num(totals.messages)))+'</b> fuera de API</span>'+
      '<span class="chip"><b>'+fmtInt(totals.windows||0)+'</b> ventanas facturables</span>'+
      '<span class="chip">Importe: <b>'+esc(amounts)+'</b></span>';

    const realItems=Array.isArray(j.realItems)?j.realItems:[];
    realMessageRows.innerHTML=realItems.length?realItems.map(function(it){
      const type=it.hasMedia?'Archivo / '+String(it.messageType||'media'):String(it.messageType||'texto');
      return '<tr><td><span class="pill">'+esc(it.tenantId||'')+'</span></td>'+
        '<td><div class="stack"><b>'+esc(it.contact||'-')+'</b>'+(it.numeroFrom?'<span class="small">Desde: '+esc(it.numeroFrom)+'</span>':'')+'</div></td>'+
        '<td>'+esc(fmtDate(it.at))+'</td><td>'+esc(type)+'</td>'+
        '<td><span class="status '+(it.apiMessage?'active':'pending')+'">'+(it.apiMessage?'API MENSAJES':'FUERA DE API')+'</span></td>'+
        '<td style="white-space:pre-wrap;max-width:460px">'+esc(it.text||(['ptt','audio'].includes(it.messageType)?'Nota de voz':it.messageType==='image'?'Imagen':'(sin texto)'))+(it.mediaLogId?'<div class="messageMedia"><button type="button" class="btn2" data-media-log="'+esc(it.mediaLogId)+'">'+(it.messageType==='image'?'Ver imagen':'Escuchar audio')+'</button><span class="small" role="status"></span></div>':'')+'</td></tr>';
    }).join(''):'<tr><td colspan="6" class="small">No hay mensajes enviados para los filtros seleccionados.</td></tr>';

    if(!items.length){
      apiMessageRows.innerHTML='<tr><td colspan="8" class="small">No hay ventanas de API Mensajes para los filtros seleccionados.</td></tr>';
      return;
    }

    const now=Date.now();
    apiMessageRows.innerHTML=items.map(function(it){
      const endMs=Date.parse(it.windowEndsAt||0);
      const isOpen=Number.isFinite(endMs)&&endMs>now;
      return '<tr>'+
        '<td><span class="pill">'+esc(it.tenantId||'')+'</span></td>'+
        '<td><div class="stack"><b>'+esc(it.contact||'-')+'</b>'+(it.numeroFrom?'<span class="small">Desde: '+esc(it.numeroFrom)+'</span>':'')+'</div></td>'+
        '<td><div class="stack"><span>'+esc(fmtDate(it.windowStartedAt))+'</span><span class="small">hasta '+esc(fmtDate(it.windowEndsAt))+'</span></div></td>'+
        '<td>'+fmtInt(it.windowMinutes||0)+' min</td>'+
        '<td><b>'+fmtInt(it.messageCount||0)+'</b></td>'+
        '<td>'+esc(fmtCurrency(it.unitValue||0,it.currency||'ARS'))+'</td>'+
        '<td class="money">'+esc(fmtCurrency(it.amount||0,it.currency||'ARS'))+'</td>'+
        '<td><span class="status '+(isOpen?'pending':'closed')+'">'+(isOpen?'ABIERTA':'CERRADA')+'</span></td>'+
      '</tr>';
    }).join('');
  }



  function resetDetails(){
    if(conversationDetailCard)conversationDetailCard.hidden=true;
    if(conversationKpis)conversationKpis.hidden=true;
    if(apiMessagesCard)apiMessagesCard.hidden=true;
    if(btnLoadConversations){btnLoadConversations.disabled=false;btnLoadConversations.textContent='Ver detalle de consumos';}
    if(btnLoadMessages){btnLoadMessages.disabled=false;btnLoadMessages.textContent='Ver detalle de envíos WhatsApp';}
  }

  async function load(){
    const sequence=++loadSequence;
    msgEl.textContent = '';
    kpiTokens.textContent = 'Cargando…';
    if(kpiRealCost)kpiRealCost.textContent = 'Cargando…';
    kpiBilledCost.textContent = 'Pendiente';
    rowsEl.innerHTML = '<tr><td colspan="' + (isSuper ? '7' : '6') + '" class="small">Cargando…</td></tr>';
    resetDetails();

    try{
      const summaryUrl = '/api/token-control/summary?' + buildQuery(false).toString();
      const monetizationQuery=new URLSearchParams();const selectedTenant=String(tenantEl.value||'').trim();if(selectedTenant)monetizationQuery.set('tenantId',selectedTenant);if(fromEl.value)monetizationQuery.set('from',fromEl.value);if(toEl.value)monetizationQuery.set('to',toEl.value);
      const summaryQuery=buildQuery(false).toString();
      // El gráfico no debe bloquear los importes completos de facturación.
      getJson('/api/token-control/timeline?'+summaryQuery).then(function(timeline){
        if(sequence===loadSequence)renderTimeline(timeline);
      }).catch(function(){
        if(sequence===loadSequence)domainChart.textContent='No se pudo cargar el gráfico. Actualizá para reintentar.';
      });
      const result = await Promise.all([
        getJson(summaryUrl).then(function(summary){
          if(sequence===loadSequence){
            kpiTokens.textContent=fmtInt(summary.totals&&summary.totals.total_tokens||0);
            if(kpiRealCost)kpiRealCost.textContent=fmtMoney(summary.totals&&summary.totals.real_cost||0);
          }
          return summary;
        }),
        getJson('/api/monetization/summary?'+monetizationQuery.toString()),
        getJson('/api/token-control/api-message-windows?'+summaryQuery+'&details=0'),
        getJson('/api/token-control/exchange-rate')
      ]);
      if(sequence!==loadSequence)return;
      lastTokenSummary=result[0];
      lastMonetizationSummary=result[1];
      lastApiSummary=result[2];
      lastExchangeRate=result[3];
      renderDomainSummary(lastTokenSummary,lastApiSummary,lastMonetizationSummary,lastExchangeRate);
      renderMonetization(lastMonetizationSummary);
    } catch(e){
      if(sequence!==loadSequence)return;
      msgEl.textContent = e && e.message ? e.message : String(e);
      kpiBilledCost.textContent = 'Pendiente';
      billingHealth.textContent = 'Reporte incompleto: no usar para cobrar. Reintentá la carga.';
      rowsEl.innerHTML = '<tr><td colspan="' + (isSuper ? '7' : '6') + '" class="small">Error cargando datos.</td></tr>';
    }
  }

  async function loadConversationDetails(){
    const sequence=loadSequence;btnLoadConversations.disabled=true;btnLoadConversations.textContent='Cargando detalle…';
    detailRowsEl.innerHTML='<tr><td colspan="'+(isSuper?'11':'6')+'" class="small">Cargando…</td></tr>';
    conversationDetailCard.hidden=false;if(conversationKpis)conversationKpis.hidden=false;
    try{const j=await getJson('/api/token-control/conversations?'+buildQuery(true).toString());if(sequence!==loadSequence)return;renderConversationSummary(j);btnLoadConversations.textContent='Actualizar detalle de consumos';}
    catch(e){if(sequence!==loadSequence)return;detailRowsEl.innerHTML='<tr><td colspan="'+(isSuper?'11':'6')+'" class="small">Error cargando detalle por conversación.</td></tr>';btnLoadConversations.textContent='Reintentar detalle de consumos';}
    finally{if(sequence===loadSequence)btnLoadConversations.disabled=false;}
  }

  async function loadMessageDetails(){
    const sequence=loadSequence;btnLoadMessages.disabled=true;btnLoadMessages.textContent='Cargando envíos…';apiMessagesCard.hidden=false;
    if(apiMessageRows)apiMessageRows.innerHTML='<tr><td colspan="8" class="small">Cargando…</td></tr>';
    if(realMessageRows)realMessageRows.innerHTML='<tr><td colspan="6" class="small">Cargando…</td></tr>';
    if(apiMessageSummary)apiMessageSummary.innerHTML='<span class="chip">Cargando…</span>';
    try{const j=await getJson('/api/token-control/api-message-windows?'+buildQuery(true).toString());if(sequence!==loadSequence)return;lastApiSummary=j;renderApiMessageWindows(j,true);if(lastTokenSummary)renderDomainSummary(lastTokenSummary,lastApiSummary,lastMonetizationSummary,lastExchangeRate);btnLoadMessages.textContent='Actualizar detalle de envíos WhatsApp';}
    catch(e){if(sequence!==loadSequence)return;if(realMessageRows)realMessageRows.innerHTML='<tr><td colspan="6" class="small">Error cargando mensajes enviados.</td></tr>';if(apiMessageRows)apiMessageRows.innerHTML='<tr><td colspan="8" class="small">Error cargando ventanas API Mensajes.</td></tr>';btnLoadMessages.textContent='Reintentar detalle de envíos WhatsApp';}
    finally{if(sequence===loadSequence)btnLoadMessages.disabled=false;}
  }

  btnReload.addEventListener('click', load);
  btnLoadConversations.addEventListener('click',loadConversationDetails);
  if(btnLoadMessages) btnLoadMessages.addEventListener('click',loadMessageDetails);
  rowsEl.addEventListener('click',function(event){const button=event.target&&event.target.closest&&event.target.closest('.technicalToggle');if(!button)return;const row=document.getElementById(button.getAttribute('data-target'));if(!row)return;row.hidden=!row.hidden;button.textContent=row.hidden?'Detalle técnico':'Ocultar detalle';});
  setupMulti('typeFilter','tokenType','Tipo IA');
  setupMulti('channelFilter','tokenChannel','Canal');
  if (isSuper && tenantEl) tenantEl.addEventListener('change', load);
  load();
})();
</script>
</body>
</html>`;
}

function userCanAccessTokenControl(user) {
  const role = String(user?.role || "").toLowerCase();
  if (role === "superadmin") return true;
  if (!user || !Object.prototype.hasOwnProperty.call(user, "allowedPages")) return true;
  if (!Array.isArray(user.allowedPages)) return true;
  return user.allowedPages.includes("token_control");
}


function mountTokenControlRoutes(app, auth) {
  if (!app || app.__tokenControlRoutesMounted) return;
  app.__tokenControlRoutesMounted = true;
  require('./token_control_media').mountTokenMediaRoutes(app, auth);

  const requireAuth = auth.requireAuth;
  const requireTokenControlAccess = (req, res, next) => {
    if (userCanAccessTokenControl(req.user) && (req.user?.role === 'superadmin' || String(req.user?.tenantId || '').trim())) return next();
    if (String(req.path || "").startsWith("/api/")) {
      return res.status(403).json({ ok: false, error: "forbidden" });
    }
    return res.status(403).send("403 - No autorizado");
  };

  require('./billing_cycle_routes').mountCycleRoutes(app, auth, requireTokenControlAccess, getDb, module.exports);
  app.get("/admin/token-control", requireAuth, requireTokenControlAccess, async (req, res) => {
    try {
      
      if (typeof auth.resolveTenantId === "function") {
        req._resolvedTenantId = auth.resolveTenantId(req);
      }
      const user = req.user || {};
      const isSuper = String(user?.role || '').toLowerCase() === 'superadmin';
      if (!isSuper) return res.set('Cache-Control','no-store').type('html').send(require('./billing_cycle_ui').renderCustomer(false));
      let tenants = [];
      if (isSuper) {
        const db = await getDb();
        tenants = await listMonetizationTenants(db, user?.tenantId);
      }
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.status(200).send(renderTokenControlPage(user, tenants));
    } catch (e) {
      console.error("[token-control] page error:", e);
      return res.status(500).send("internal");
    }
  });

  app.get("/api/token-control/summary", requireAuth, requireTokenControlAccess, async (req, res) => {
    try {
      const role = String(req.user?.role || "").toLowerCase();
      const isSuper = role === "superadmin";
      const tenantId = isSuper
        ? String(req.query?.tenantId || "").trim()
        : (typeof auth.resolveTenantId === "function" ? auth.resolveTenantId(req) : String(req.user?.tenantId || "").trim());

      const data = await buildTokenSummary({
        tenantId,
        from: String(req.query?.from || "").trim(),
        to: String(req.query?.to || "").trim(),
        types: String(req.query?.types || "").trim(),
        channels: String(req.query?.channels || "").trim(),
        isSuper
      });
      return res.json(data);
    } catch (e) {
      console.error("[token-control] summary error:", e);
      return res.status(500).json({ ok: false, error: "internal" });
    }
  });

  app.get("/api/token-control/exchange-rate", requireAuth, requireTokenControlAccess, async (_req, res) => {
    try {
      const db = await getDb();
      const data = await loadOfficialUsdArsRate(db);
      return res.json(data);
    } catch (e) {
      console.error("[token-control] exchange-rate error:", e);
      return res.json({ ok: false, error: "exchange_rate_unavailable" });
    }
  });

  app.get("/api/token-control/timeline", requireAuth, requireTokenControlAccess, async (req, res) => {
    try {
      const role = String(req.user?.role || "").toLowerCase();
      const isSuper = role === "superadmin";
      const tenantId = isSuper
        ? String(req.query?.tenantId || "").trim()
        : (typeof auth.resolveTenantId === "function" ? auth.resolveTenantId(req) : String(req.user?.tenantId || "").trim());
      const data = await buildTokenTimeline({
        tenantId,
        from: String(req.query?.from || "").trim(),
        to: String(req.query?.to || "").trim(),
        types: String(req.query?.types || "").trim(),
        channels: String(req.query?.channels || "").trim(),
        isSuper
      });
      return res.json(data);
    } catch (e) {
      console.error("[token-control] timeline error:", e);
      return res.status(500).json({ ok: false, error: "internal" });
    }
  });

  app.get("/api/token-control/conversations", requireAuth, requireTokenControlAccess, async (req, res) => {
    try {
      const role = String(req.user?.role || "").toLowerCase();
      const isSuper = role === "superadmin";
      const tenantId = isSuper
        ? String(req.query?.tenantId || "").trim()
        : (typeof auth.resolveTenantId === "function" ? auth.resolveTenantId(req) : String(req.user?.tenantId || "").trim());

      const data = await buildTokenConversationSummary({
        tenantId,
        from: String(req.query?.from || "").trim(),
        to: String(req.query?.to || "").trim(),
        view: String(req.query?.view || "all").trim(),
        types: String(req.query?.types || "").trim(),
        channels: String(req.query?.channels || "").trim(),
        limit: req.query?.limit,
        isSuper
      });
      return res.json(data);
    } catch (e) {
      console.error("[token-control] conversations error:", e);
      return res.status(500).json({ ok: false, error: "internal" });
    }
  });

 app.get("/api/token-control/api-message-windows", requireAuth, requireTokenControlAccess, async (req, res) => {
    try {
      const role = String(req.user?.role || "").toLowerCase();
      const isSuper = role === "superadmin";
      const tenantId = isSuper
        ? String(req.query?.tenantId || "").trim()
        : (typeof auth.resolveTenantId === "function" ? auth.resolveTenantId(req) : String(req.user?.tenantId || "").trim());

      const data = await buildApiMessageWindowBilling({
        tenantId,
        from: String(req.query?.from || "").trim(),
        to: String(req.query?.to || "").trim(),
        types: String(req.query?.types || "").trim(),
        channels: String(req.query?.channels || "").trim(),
        limit: req.query?.limit,
        includeDetails: isSuper && String(req.query?.details ?? '1') !== '0'
      });
      return res.json(data);
    } catch (e) {
      console.error("[token-control] api-message-windows error:", e);
      return res.status(500).json({ ok: false, error: "internal" });
    }
  });

}

module.exports = {
  mountTokenControlRoutes,
  renderTokenControlPage,
  calculateEstimatedCost,
  calculateBillableCost,
  loadTenantCosts,
  loadBillingOwners,
  buildTokenSummary,
  buildTokenTimeline,
  loadOfficialUsdArsRate,
  buildTokenConversationSummary,
  buildApiMessageWindowBilling,
  buildUsageMatch,
  resolveUsageTenantIds,
};
