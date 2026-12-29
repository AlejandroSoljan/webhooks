// Asisto | Version: 5.00.364 | Fecha: 2026-12-14
const { fields: restaurantFields, validateRestaurantConfig } = require('./restaurant_config');
// auth_ui.js
// Login + sesiones firmadas + menú (/app) + administración de usuarios (/admin/users)
// Requiere MongoDB (getDb) y la colección "users".
//
// Documento esperado en "users":
// { username, role: 'admin'|'user'|'superadmin', tenantId, password: { salt, hash }, createdAt, allowedPages?, defaultPage? }
//
// allowedPages:
//   - undefined / no existe el campo => acceso completo (compatibilidad)
//   - [] => sin acceso
//   - ["admin","inbox",...] => acceso restringido a esas keys

const crypto = require("crypto");
const express = require("express");
const { ObjectId } = require("mongodb");
const { getDb } = require("./db");
const { normalizeTenantAliases } = require("./tenant_aliases");
const { recordWebAccessLogin } = require("./web_access_stats");
const { queueLeadWhatsAppAlert } = require("./lead_notification");
const { CONFIG_SECTIONS, configurationState, navigationGroups, icon: menuIcon } = require("./admin_navigation");
const { dashboardHtml, mountOperationsDashboard } = require('./operations_dashboard');
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || "https://www.asistobot.com.ar"; // ej: https://tudominio.com
const { PUBLIC_SEO_ORIGIN, publicSeoUrl } = require('./public_seo');


const COOKIE_NAME = process.env.AUTH_COOKIE_NAME || "asisto_sess";
const COOKIE_SECRET = process.env.AUTH_COOKIE_SECRET || "dev-unsafe-secret-change-me";

// ===== Body parsers (para endpoints JSON del panel) =====
// Nota: muchos endpoints del panel (/api/wweb/*) usan JSON.
// Si el app principal no tiene express.json(), req.body llega vacío y se rompe (ej: lockId inválido).
function ensureBodyParsers(app) {
  if (app.__asistoBodyParsersMounted) return;
  app.__asistoBodyParsersMounted = true;
  try {
    app.use(express.urlencoded({ extended: true }));
  } catch {}
  try {
    app.use(express.json({ limit: "25mb" }));
  } catch {}
}

// ===== Accesos por usuario (pantallas/endpoints) =====
const ACCESS_PAGES = [
  { key: "support", title: "Extensión de tareas WhatsApp" },
  { key: "admin", title: "Conversaciones" },
  { key: "followup", title: "Seguimiento" },
  { key: "bot_test", title: "Pruebas Bot" },
  { key: "inbox", title: "WhatsApp" },
  { key: "fleteros", title: "Viajes Fleteros" },
  { key: "productos", title: "Productos" },
  { key: "resto", title: "Restaurante" },
  { key: "horarios", title: "Horarios" },
  { key: "comportamiento", title: "Comportamiento" },
  { key: "leads", title: "Leads" },
  { key: "wweb", title: "Sesiones WhatsApp Web" },
  { key: "canales", title: "Canales" },
  { key: "client_access", title: "Clientes habilitados" },
  { key: "telegram", title: "Sesiones Telegram" },
  { key: "users", title: "Usuarios" },
  { key: "tenant_config", title: "Dominio Config" },
  { key: "order_config", title: "Reglas de Pedidos" },
  { key: "web_access", title: "Ingresos Web" },
  { key: "token_control", title: "Control de Tokens" },
  { key: "help_stats", title: "Estadísticas de Ayuda" },
  { key: "monetization", title: "Monetización" },
  { key: "notifications", title: "Notificaciones App" },
  { key: "queue_kiosk", title: "Emisión de turnos" },
  { key: "queue_attention", title: "Atención del turnero" },
  { key: "queue_display", title: "Pantalla de llamados" },
  { key: "queue_stats", title: "Estadísticas del turnero" },
];

function normalizeAllowedPages(value) {
  if (!value) return [];
  const arr = Array.isArray(value) ? value : [value];
  const clean = arr.map((v) => String(v || "").trim()).filter(Boolean);
  const allowedKeys = new Set(ACCESS_PAGES.map((p) => p.key));
  return clean.filter((k) => allowedKeys.has(k));
}

function hasAccess(user, ...keys) {
  const role = String(user?.role || "").toLowerCase();
  if (role === "superadmin") return true;

  // compat: si el campo no existe => acceso completo
  const hasField = user && Object.prototype.hasOwnProperty.call(user, "allowedPages");
  if (!hasField) return true;

  // si existe pero no es array => compat: acceso completo
  if (!Array.isArray(user.allowedPages)) return true;

  const pages = user.allowedPages;
  if (pages.length === 0) return false;
  return keys.some((k) => pages.includes(k));
}

// Devuelve qué "keys" de acceso requiere una ruta
function requiredAccessForPath(p) {
  const path = String(p || "");
  if (path.startsWith("/admin/help-stats") || path.startsWith("/api/help-stats") || path === "/ui/help_stats") return ["help_stats"];
  if (path.startsWith("/admin/support") || path.startsWith("/api/support")) return ["support"];
  if (path.startsWith("/admin/resto") || path.startsWith("/api/resto")) return ["resto"];
  if (path === "/app") return [];

  // Admin de usuarios
  if (path.startsWith("/admin/users")) return ["users"];
  // Tenant Config
  if (path.startsWith("/admin/tenant-config") || path.startsWith("/api/tenant-config")) return ["tenant_config"];
  // Seguimiento de conversaciones conversacionales
  if (path.startsWith("/admin/followup") || path.startsWith("/api/conversation-followup")) return ["followup"];
  // Simulador interno del bot
  if (path.startsWith("/admin/bot-test") || path.startsWith("/api/bot-test")) return ["bot_test"];
  if (path.startsWith("/ui/notificaciones-app") || path.startsWith("/api/customer-notifications")) return ["notifications"];
  // Leads (contacto)
  if (path.startsWith("/admin/leads")) return ["leads"];
  // Reglas/validaciones de pedidos por dominio
  if (path.startsWith("/admin/order-config") || path.startsWith("/api/order-config")) return ["order_config"];
  // Panel de carga de viajes de fleteros
  if (path.startsWith("/admin/fleteros") || path.startsWith("/api/fleteros")) return ["fleteros"];
  // Sesiones WhatsApp Web (whatsapp-web.js)
  if (path === "/admin/wweb") return ["wweb", "support"];
  if (path.startsWith("/admin/wweb") || path.startsWith("/api/wweb")) return ["wweb"];
  // Canales WhatsApp/API
  if (path === "/canales" || path.startsWith("/api/tenant-channels")) return ["canales"];
  // Filtro global de clientes habilitados
  if (path.startsWith("/admin/client-phone-access") || path.startsWith("/api/client-phone-access")) return ["client_access"];
  // Sesiones Telegram
  if (path.startsWith("/admin/telegram") || path.startsWith("/api/tg")) return ["telegram"];
  // Ingresos web
  if (path.startsWith("/admin/web-access") || path.startsWith("/api/web-access")) return ["web_access"];
  // Control de tokens
  if (path.startsWith("/admin/token-control") || path.startsWith("/api/token-control")) return ["token_control"];
  if (path.startsWith("/admin/monetization") || path.startsWith("/api/monetization")) return ["monetization"];
  // Operación y estadísticas privadas del turnero. Emisión y pantalla son públicas
  // para que funcionen en kioscos/TV sin iniciar sesión.
  if (path.startsWith("/ui/turnero/")) {
    return path.split("?")[0].endsWith("/estadisticas") ? ["queue_stats"] : ["queue_attention"];
  }
 

  // UI wrapper
  if (path.startsWith("/ui/")) {
    const seg = path.split("/")[2] || "";
    if (["support", "admin", "followup", "bot_test", "inbox", "productos", "resto", "horarios", "comportamiento", "tenant_config", "order_config", "canales", "client_access", "telegram", "web_access", "token_control", "monetization"].includes(seg)) return [seg];
  }

  // Pantallas directas
  if (path === "/admin" || path.startsWith("/admin/conversation") || path.startsWith("/admin/ticket")) return ["admin"];
  if (path.startsWith("/admin/inbox")) return ["inbox"];
   if (path.startsWith("/api/leads")) return ["leads"];
  if (path === "/productos" || path.startsWith("/api/products")) return ["productos"];
  if (path === "/horarios" || path.startsWith("/api/hours")) return ["horarios"];
  if (path === "/comportamiento" || path.startsWith("/api/behavior")) return ["comportamiento"];

  // Logs
  if (path.startsWith("/api/logs/conversations") || path.startsWith("/api/logs/pedido")) return ["admin"];
  if (path.startsWith("/api/logs/messages")) return ["inbox"];
  if (path.startsWith("/api/media")) return ["inbox", "followup"];


  // Leads / contacto desde /login
  if (path.startsWith("/api/leads")) return ["admin"];

  // Acciones admin (entrega, enviar mensaje, etc.)
  if (path.startsWith("/api/admin/")) return ["admin", "inbox"];

  return [];
}

// ===== utils cookie signing =====
function base64urlEncode(buf) {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function base64urlDecode(str) {
  const s = String(str || "").replace(/-/g, "+").replace(/_/g, "/");
  const pad = s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "";
  return Buffer.from(s + pad, "base64");
}
function sign(value) {
  const mac = crypto.createHmac("sha256", COOKIE_SECRET).update(value).digest();
  return base64urlEncode(mac);
}
function timingSafeEq(a, b) {
  try {
    const ab = Buffer.from(String(a));
    const bb = Buffer.from(String(b));
    if (ab.length !== bb.length) return false;
    return crypto.timingSafeEqual(ab, bb);
  } catch {
    return false;
  }
}
function parseCookies(req) {
  const header = req.headers?.cookie || "";
  const out = {};
  header.split(";").forEach((part) => {
    const idx = part.indexOf("=");
    if (idx === -1) return;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (!k) return;
    out[k] = decodeURIComponent(v);
  });
  return out;
}

// ===== session =====
function makeSessionPayload(user) {
  return {
    uid: String(user._id),
    username: String(user.username),
    role: String(user.role || "user"),
    tenantId: String(user.tenantId || "default"),
    allowedPages: Array.isArray(user.allowedPages) ? user.allowedPages : undefined,
    defaultPage: String(user?.defaultPage || "/app"),
    iat: Date.now(),
  };
}

function setSessionCookie(res, payload) {
  const json = JSON.stringify(payload);
  const token = base64urlEncode(json) + "." + sign(json);
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 1000 * 60 * 60 * 24 * 7, // 7 días
  });
}
function clearSessionCookie(res) {
  res.clearCookie(COOKIE_NAME, { path: "/" });
}
function readSession(req) {
  const cookies = parseCookies(req);
  const token = cookies[COOKIE_NAME];
  if (!token) return null;
  const [b64, sig] = token.split(".");
  if (!b64 || !sig) return null;

  let json;
  try {
    json = base64urlDecode(b64).toString("utf8");
  } catch {
    return null;
  }
  const expected = sign(json);
  if (!timingSafeEq(sig, expected)) return null;

  try {
    const payload = JSON.parse(json);
    if (!payload?.uid) return null;
    return payload;
  } catch {
    return null;
  }
}

// ===== Password hashing (scrypt) =====
function hashPassword(plain) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(plain), salt, 64);
  return { salt: salt.toString("hex"), hash: hash.toString("hex") };
}
function verifyPassword(plain, passwordDoc) {
  try {
    if (!passwordDoc?.salt || !passwordDoc?.hash) return false;
    const salt = Buffer.from(passwordDoc.salt, "hex");
    const expected = Buffer.from(passwordDoc.hash, "hex");
    const actual = crypto.scryptSync(String(plain), salt, expected.length);
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

// ===== Middleware =====
async function attachUser(req, res, next) {
  try {
    const sess = readSession(req);
    if (!sess) {
      req.user = null;
      return next();
    }

    // refresca desde DB para cambios inmediatos
    const db = await getDb();
    let userDoc = null;

    const uid = String(sess.uid || "").trim();
    if (ObjectId.isValid(uid)) {
      userDoc = await db.collection("users").findOne(
        { _id: new ObjectId(uid) },
        { projection: { username: 1, role: 1, tenantId: 1, allowedPages: 1, defaultPage: 1, isLocked: 1 } }
      );
    }

    // fallback por username
    if (!userDoc && sess.username) {
      userDoc = await db.collection("users").findOne(
        { username: String(sess.username) },
        { projection: { username: 1, role: 1, tenantId: 1, allowedPages: 1, defaultPage: 1, isLocked: 1 } }
      );
    }

    if (!userDoc || userDoc.isLocked) {
      req.user = null;
      try {
        clearSessionCookie(res);
      } catch {}
      return next();
    }

    req.user = makeSessionPayload(userDoc);
    return next();
  } catch {
    req.user = null;
    return next();
  }
}

function requireAuth(req, res, next) {
  if (req.user?.uid) return next();
  const to = encodeURIComponent(req.originalUrl || "/app");
  return res.redirect(`/login?to=${to}`);
}

function requireAdmin(req, res, next) {
  const role = String(req.user?.role || "");
  if (role === "admin" || role === "superadmin") return next();
  return res.status(403).send("403 - No autorizado");
}


// Permite abrir la ventana de Sesiones WhatsApp Web también a usuarios con rol "user"
// cuando tengan acceso a la pantalla wweb. No exige rol admin.
function requireWwebAccess(req, res, next) {
  if (hasAccess(req.user, "wweb")) return next();
  if (String(req.path || "").startsWith("/api/")) {
    return res.status(403).json({ error: "forbidden" });
  }
  return res.status(403).send("403 - No autorizado");
}

async function resolveWwebTenantScope(db, user) {
  if (String(user?.role || '').toLowerCase() === 'superadmin') return null;
  const primary = String(user?.tenantId || 'default').trim();
  const config = await db.collection('tenant_config').findOne(
    { _id: primary },
    { projection: { wweb_domains: 1, consumption_domains: 1 } }
  );
  const linked = Array.isArray(config?.wweb_domains)
    ? config.wweb_domains
    : (Array.isArray(config?.consumption_domains) ? config.consumption_domains : []);
  return [...new Set([primary, ...linked].map((value) => String(value || '').trim()).filter(Boolean))];
}

function wwebTenantFilter(scope) {
  if (scope === null) return {};
  return scope.length > 1 ? { tenantId: { $in: scope } } : { tenantId: scope[0] || 'default' };
}

function wwebTenantAllowed(scope, tenantId) {
  return scope === null || scope.includes(String(tenantId || '').trim());
}

// ===== Tenant resolver =====
function resolveTenantId(req, { defaultTenantId = "default", envTenantId = "" } = {}) {
  // Si el usuario NO es superadmin -> el tenant del usuario manda.
  const role = String(req.user?.role || "");
  const userTenant = (req.user?.tenantId || "").toString().trim();

  const pick = req.query?.tenant || req.headers?.["x-tenant-id"] || envTenantId || defaultTenantId;
  const picked = (pick || defaultTenantId).toString().trim();

  if (role === "superadmin") return picked;
  if (userTenant) return userTenant;
  return picked;
}

// ===== HTML helpers =====
function htmlEscape(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function absUrl(baseUrl, path) {
  const b = String(baseUrl || "").trim();
  const p = String(path || "/").startsWith("/") ? String(path || "/") : `/${path}`;
  if (b) return b.replace(/\/+$/g, "") + p;
  return p; // fallback relativo
}

function pageShell({ title, user, body, head = "", robots = "", showSidebarToggle = false, home = false }) {
  const shell = !!user && showSidebarToggle;
  const u = user ? `${htmlEscape(user.username)} · ${htmlEscape(user.tenantId)} · ${htmlEscape(user.role)}` : "";
  // Importante para SEO:
  // - si hay user => pantalla privada => noindex
  // - si NO hay user => por defecto index (a menos que se pase robots explícito)
  const robotsMeta =
    robots
      ? `<meta name="robots" content="${htmlEscape(robots)}"/>`
      : (user ? `<meta name="robots" content="noindex,nofollow"/>` : `<meta name="robots" content="index,follow"/>`);

  
  
  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <title>${htmlEscape(title || "Asisto")}</title>
   ${robotsMeta}
  ${head || ""}
 
  <style>
    :root{
      --bg:#0f2741;
      --bg2:#0b1f35;
      --card:#ffffff;
      --muted:#7b8794;
      --text:#0b1726;
      --primary:#0e6b66;
      --primary2:#0a5a56;
      --border:#e6eaef;
      --shadow: 0 12px 32px rgba(0,0,0,.18);
      --radius: 18px;
    }
    *{box-sizing:border-box}
    body{
      margin:0;
      font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Arial;
      background: radial-gradient(1200px 700px at 20% 10%, rgba(33,140,255,.12), transparent 60%),
                  radial-gradient(900px 500px at 70% 80%, rgba(0,210,160,.10), transparent 55%),
                  linear-gradient(180deg, var(--bg), var(--bg2));
      min-height:100vh;
      color:#fff;
    }
    a{color:inherit}
    .wrap{min-height:100vh; display:flex; align-items:center; justify-content:center; padding:28px;}
    .grid{
      width:min(1100px, 100%);
      display:grid;
      grid-template-columns: 1.1fr .9fr;
      gap:26px;
      align-items:stretch;
    }
    @media (max-width: 900px){
      .grid{grid-template-columns: 1fr; }
    }
    .brand{
      border-radius: var(--radius);
      padding:0;
      position:relative;
      overflow:hidden;
      background: rgba(255,255,255,.04);
      border:1px solid rgba(255,255,255,.06);
      display:flex;
      align-items:center;
      justify-content:center;
    }
    .brand .brandHero{
      width:100%;
      height:100%;
      object-fit:contain;
      padding:18px;
      filter: drop-shadow(0 8px 16px rgba(0,0,0,.25));
    }
    .card{
      background: var(--card);
      color: var(--text);
      border-radius: var(--radius);
      box-shadow: var(--shadow);
      padding: 26px;
      border:1px solid rgba(16,24,40,.06);
    }
    .card h2{margin:0 0 14px; font-size:28px}
    .row{display:flex; gap:12px}
    .field{margin:14px 0}
    label{display:block; font-size:13px; color: #475467; margin-bottom:7px}
    input, select{
      width:100%;
      border:1px solid var(--border);
      border-radius: 12px;
      padding: 12px 12px;
      font-size: 15px;
      outline:none;
    }
    input:focus, select:focus{border-color: rgba(14,107,102,.6); box-shadow: 0 0 0 4px rgba(14,107,102,.14)}
    .btn{
      display:inline-flex; align-items:center; justify-content:center;
      width:100%;
      border:0;
      background: var(--primary);
      color:#fff;
      padding: 12px 14px;
      border-radius: 12px;
      font-weight:700;
      cursor:pointer;
    }
    .btn:hover{background: var(--primary2)}
    .link{color:#475467; font-size:13px; text-decoration:none}
    .topbar{
      position:fixed; left:0; right:0; top:0;
      display:flex; align-items:center; justify-content:space-between;
      gap:12px;
      padding: 16px 18px;
      background: rgba(8,16,28,.20);
      backdrop-filter: blur(10px);
      border-bottom: 1px solid rgba(255,255,255,.06);
    }
    .topbarLeft,.topbarRight{display:flex;align-items:center;gap:10px;min-width:0;}
    .topbarRight{margin-left:auto;}
    .pill{display:inline-flex; gap:10px; align-items:center; color:rgba(255,255,255,.86); font-size:13px; min-width:0}
    .pill strong{color:#fff}
    .content{padding-top:74px;}
    .app{
      width:min(1100px, 100%);
      margin: 0 auto;
      padding: 22px;
    }
    .cards{
      display:grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 14px;
    }
    @media (max-width: 700px){
      .cards{grid-template-columns: 1fr;}
    }
    .tile{
      background:#fff;
      color:#0b1726;
      border:1px solid rgba(16,24,40,.08);
      border-radius: 16px;
      padding:16px;
      text-decoration:none;
      display:flex;
      align-items:center;
      justify-content:space-between;
      gap:12px;
    }
    .tile:hover{transform: translateY(-1px); box-shadow: 0 10px 26px rgba(0,0,0,.14)}
    .tile h3{margin:0; font-size:16px}
    .tile p{margin:6px 0 0; color:#667085; font-size:13px}
    .badge{
      font-size:12px;
      padding: 6px 10px;
      border-radius: 999px;
      background: rgba(14,107,102,.10);
      color: var(--primary);
      border: 1px solid rgba(14,107,102,.18);
      white-space:nowrap;
    }
    .msg{
      background: rgba(14,107,102,.08);
      border: 1px solid rgba(14,107,102,.18);
      color: #0b1726;
      padding: 10px 12px;
      border-radius: 12px;
      margin: 12px 0;
      font-size: 14px;
    }
    .err{
      background: rgba(240,68,56,.10);
      border: 1px solid rgba(240,68,56,.25);
    }
    table{
      width:100%;
      border-collapse: collapse;
      font-size: 14px;
    }
    th, td{
      padding: 10px;
      border-bottom: 1px solid var(--border);
      text-align:left;
      vertical-align: top;
    }
    th{color:#475467; font-weight:700}
    .actions form{display:block}
    .btn2{
      border:1px solid rgba(16,24,40,.12);
      background:#fff;
      border-radius: 10px;
      padding: 8px 10px;
      cursor:pointer;
      font-weight: 650;
      margin-right: 6px;
    }
.actionsWrap{
      display:flex;
      flex-wrap:wrap;
      gap:6px;
      justify-content:flex-end;
    }
    .btnDanger{border-color: rgba(240,68,56,.32); color:#b42318}
    .btnOk{border-color: rgba(14,107,102,.28); color: var(--primary)}
    .small{font-size:12px; color:#667085}

    /* ===== App layout (sidebar) ===== */
    .layout{
      width:min(1400px, 100%);
      margin: 0 auto;
      padding: 22px;
      display:flex;
      gap: 18px;
      align-items: stretch;
      transition: gap .18s ease;
    }
    .layout > .sidebar{
      flex:0 0 260px;
      transition: flex-basis .18s ease, width .18s ease, opacity .18s ease, padding .18s ease, margin .18s ease, border-color .18s ease;
    }
    body.sidebarCollapsed .layout{gap:0;}
    body.sidebarCollapsed .layout > .sidebar{
      flex-basis:0;
      width:0;
      min-width:0;
      padding:0;
      margin:0;
      border-color:transparent;
      opacity:0;
      overflow:hidden;
      pointer-events:none;
    }
    
    /* ===== Mobile drawer ===== */
    .menuBtn{
      display:none;
      border:1px solid rgba(255,255,255,.18);
      background: rgba(255,255,255,.08);
      color:#fff;
      border-radius: 12px;
      padding: 8px 10px;
      font-size:18px;
      cursor:pointer;
    }
    .sidebarToggleBtn{
      display:inline-flex;
      align-items:center;
      justify-content:center;
      gap:8px;
      border:1px solid rgba(255,255,255,.18);
      background: rgba(255,255,255,.08);
      color:#fff;
      border-radius: 12px;
      padding: 8px 12px;
      font-size:13px;
      font-weight:700;
      cursor:pointer;
      white-space:nowrap;
    }
    .sidebarToggleBtn .icon{font-size:16px; line-height:1;}
    body.sidebarCollapsed .sidebarToggleBtn .when-open{display:none;}
    body:not(.sidebarCollapsed) .sidebarToggleBtn .when-closed{display:none;}

    .drawerBackdrop{
      position:fixed;
      inset:0;
      background: rgba(0,0,0,.45);
      display:none;
      z-index:2000;
    }
    .drawer{
      position:fixed;
      top:0; bottom:0; left:0;
      width: min(320px, 86vw);
      transform: translateX(-110%);
      transition: transform .18s ease;
      z-index:2001;
      padding: 14px;
    }
    /* el aside real está dentro, lo dejamos ocupar */
    .sidebar--drawer{
      width:100%;
      position:static;
      top:auto;
      height: auto;
      max-height: calc(100vh - 28px);
    }

    body.drawerOpen{ overflow:hidden; }
    body.drawerOpen .drawerBackdrop{ display:block; }
    body.drawerOpen .drawer{ transform: translateX(0); }

    @media (max-width: 980px){
      .menuBtn{ display:inline-flex; align-items:center; justify-content:center; }
      .sidebarToggleBtn{ display:none; }
      .layout{ padding: 14px; }
      /* ocultamos el sidebar “fijo” del layout en mobile */
      .layout > .sidebar{ display:none; }
      /* el drawer sí se usa */
      .drawer{ display:block; }
    }

    @media (min-width: 981px){
      /* en desktop no necesitamos drawer */
      .drawerBackdrop, .drawer{ display:none; }
    }
    .sidebar{
      width: 260px;
      border-radius: var(--radius);
      background: rgba(255,255,255,.06);
      border:1px solid rgba(255,255,255,.10);
      backdrop-filter: blur(10px);
      padding: 14px;
      position: sticky;
      top: 88px;
      height: calc(100vh - 110px);
      overflow:auto;
    }
    .sideBrand{
      display:flex;
      align-items:center;
      gap:10px;
      padding: 8px 8px 12px;
      border-bottom: 1px solid rgba(255,255,255,.10);
      margin-bottom: 12px;
    }
    .sideBrand img{width:auto;height:34px;max-width:60px;object-fit:contain; filter: drop-shadow(0 6px 12px rgba(0,0,0,.25));}
    .sideTitle{font-weight:800; letter-spacing:.2px;}
    .sideSub{font-size:12px; color: rgba(255,255,255,.70); margin-top:2px;}
    .nav{display:flex; flex-direction:column; gap:6px; padding: 4px 0;}
    .navItem{
      display:flex;
      align-items:center;
      gap:10px;
      padding: 10px 10px;
      border-radius: 12px;
      text-decoration:none;
      color: rgba(255,255,255,.86);
      border:1px solid transparent;
    }
    .navItem:hover{background: rgba(255,255,255,.08)}
    .navItem.active{
      background: rgba(255,255,255,.12);
      border-color: rgba(255,255,255,.14);
      color:#fff;
    }
    .navDot{
      width: 10px; height: 10px; border-radius: 999px;
      background: rgba(255,255,255,.26);
      border: 1px solid rgba(255,255,255,.18);
      flex:0 0 auto;
    }
    .navItem.active .navDot{background: rgba(0,210,160,.75); border-color: rgba(0,210,160,.65);}
    .sidebar.sidebar--drawer{background:#102e4a;width:100%;position:static;height:calc(100dvh - 28px);max-height:calc(100dvh - 28px)}
    .nav > .navItem{font-size:13px;font-weight:650}
    .topbar .pill > span:last-child{min-width:0;overflow-wrap:anywhere}
    .topbarRight{flex-shrink:0}
    .menuIcon{width:20px;height:20px;flex:0 0 20px;vertical-align:middle}
    .navGroup{border-bottom:1px solid rgba(255,255,255,.08);padding-bottom:4px}
    .navGroup summary{cursor:pointer;list-style:none;font-size:13px;font-weight:650}
    .navGroup summary::-webkit-details-marker{display:none}
    .navGroup summary:after{content:'›';margin-left:auto;transition:transform .15s}
    .navGroup[open] summary:after{transform:rotate(90deg)}
    .navChildren{padding:2px 0 5px 20px}
    .navChildren .navItem{font-size:13px;padding:8px 10px;border-left:2px solid rgba(255,255,255,.12);border-radius:0 8px 8px 0}
    .navChildren .navItem.active{border-left-color:#00d2a0}
    .navItem:focus-visible,.configTab:focus-visible,.workspaceCard a:focus-visible{outline:2px solid #00bb96;outline-offset:3px}
    .workspaceHead{padding:24px;background:#fff;border-radius:18px;color:#102c49;margin-bottom:18px}
    .workspaceHead h1{font-size:28px;margin:8px 0}
    .workspaceHead p{color:#64748b;margin:6px 0;line-height:1.5}
    .workspaceGrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:16px}
    .workspaceCard{background:#fff;border:1px solid #dce7ed;border-radius:18px;padding:20px;color:#102c49;min-width:0}
    .workspaceCard h2{font-size:17px;display:flex;gap:10px;align-items:center;margin:0 0 10px}
    .workspaceCard h2 .menuIcon{color:#008e7b}
    .workspaceCard p{font-size:13px;color:#64748b;line-height:1.5;margin:0 0 14px}
    .workspaceCard a{display:flex;align-items:center;justify-content:space-between;text-decoration:none;color:#123c60;padding:10px 0;border-top:1px solid #eef2f6;font-size:14px}
    .workspaceCard a:hover{color:#008675}
    .workspaceTools{margin-top:18px;background:#fff;border-radius:14px;padding:16px;color:#102c49}
    .workspaceTools summary{cursor:pointer;font-weight:600}
    .workspaceTools a{display:inline-block;margin:12px 20px 0 0;color:#14587a}
    .opsPanel{padding:22px;border-radius:18px;background:#f4f8fa;color:#102c49;margin-bottom:22px}
    .opsHeading{display:flex;gap:16px;align-items:center;justify-content:space-between;flex-wrap:wrap}
    .opsHeading h2{margin:0 0 7px;font-size:24px}.opsHeading p,#opsStatus{font-size:13px;color:#52677b;margin:6px 0 16px}
    .opsControls{display:flex;align-items:end;gap:10px;flex-wrap:wrap}.opsControls label{font-size:12px;display:grid;gap:5px}.opsControls select{max-width:320px;width:100%;padding:9px;border:1px solid #b9cbd7;border-radius:9px;background:white;color:#102c49}.opsControls button{background:#0c675e;color:white}
    .opsMetrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px}
    .opsMetric{display:flex;flex-direction:column;gap:9px;background:white;border:1px solid #dce7ed;border-radius:14px;padding:17px;text-decoration:none;color:#102c49;font-size:14px}
    .opsMetric:hover{border-color:#119a87}.opsMetric strong{font-size:30px}.opsMetric small{font-size:11px;line-height:1.5;color:#52677b}.opsMissing strong{font-size:18px;color:#a13c21}
    .opsAlert{padding:12px 14px;background:#fff4dc;border-left:3px solid #ce9427;border-radius:8px;font-size:13px;line-height:1.5}.opsAlerts:empty{display:none}
    .opsTableWrap{overflow-x:auto;border:1px solid #dce7ed;border-radius:12px;background:white}.opsTable{border-collapse:collapse;width:100%;font-size:12px}.opsTable th,.opsTable td{text-align:left;padding:12px;border-bottom:1px solid #edf1f4;white-space:nowrap}.opsTable th{background:#eaf2f5;color:#254763}
    .opsState{display:inline-block;background:#fff0d5;color:#784d05;border-radius:20px;padding:5px 9px}.opsOnline{background:#ddf6ec;color:#056a52}.opsFootnote{font-size:12px;color:#52677b}
    @media(max-width:600px){.opsPanel{padding:15px}.opsMetrics{grid-template-columns:1fr}.opsControls{width:100%}.opsControls label{flex:1;min-width:0}.opsHeading h2{font-size:21px}.topbar .pill > span{display:none}.topbar{gap:8px;padding:14px}.topbarLeft{gap:8px}.workspaceHead{padding:16px}.workspaceHead .homeEyebrow{margin-bottom:4px}}
    .configTabs{display:flex;flex-wrap:wrap;gap:7px;padding:12px 18px;background:#fff;border-bottom:1px solid #dce7ed}
    .configTab{padding:9px 12px;text-decoration:none;border-radius:9px;background:#f1f5f9;color:#334b62;font-size:13px}
    .configTab.active{background:#0c675e;color:#fff;font-weight:650}
    .configFrame{height:calc(100vh - 266px);min-height:460px}
    @media(max-width:600px){.workspaceHead{padding:18px}.workspaceHead h1{font-size:23px}.workspaceGrid{grid-template-columns:1fr}.configTabs{padding:10px;gap:6px}.configTab{padding:9px;font-size:12px}.configFrame{height:calc(100dvh - 300px)}}
    .main{flex:1; min-width:0;}
    .frameWrap{
      background: rgba(255,255,255,.94);
      border: 1px solid rgba(16,24,40,.10);
      border-radius: var(--radius);
      box-shadow: var(--shadow);
      overflow:hidden;
    }
    .frameHead{
      display:flex;
      align-items:center;
      justify-content:space-between;
      gap:12px;
      padding: 16px 18px;
      background: rgba(255,255,255,.88);
      border-bottom:1px solid rgba(16,24,40,.08);
      color:#0b1726;
    }
    .frameHead h2{
      margin:0;
      font-size:20px;
      line-height:1.1;
    }
    .frameHead p{
      margin:4px 0 0;
      font-size:13px;
      color:#667085;
    }
    .frameHead .badge{
      background: rgba(14,107,102,.10);
      color: var(--primary);
      border-color: rgba(14,107,102,.18);
    }
    .frame{
      width:100%;
      height: calc(100vh - 206px);
      border:0;
      background:#fff;
      display:block;
    }

    .restoFrame > .frameHead{display:none}
    .restoFrame > .frame{height:calc(100dvh - 130px);min-height:480px}
    .homeShell{
      min-height: calc(100vh - 150px);
      display:flex;
      align-items:center;
      justify-content:center;
      padding: 10px 0;
    }
    .homeCard{
      width:min(860px, 100%);
      background: rgba(255,255,255,.92);
      color:#0b1726;
      border-radius: 26px;
      border:1px solid rgba(16,24,40,.10);
      box-shadow: var(--shadow);
      padding: 34px 28px;
      text-align:center;
      position:relative;
      overflow:hidden;
    }
    .homeCard::before{
      content:"";
      position:absolute;
      inset:-120px auto auto -120px;
      width:280px;
      height:280px;
      border-radius:999px;
      background: radial-gradient(circle, rgba(14,107,102,.14), transparent 68%);
      pointer-events:none;
    }
    .homeCard::after{
      content:"";
      position:absolute;
      inset:auto -120px -120px auto;
      width:260px;
      height:260px;
      border-radius:999px;
      background: radial-gradient(circle, rgba(33,140,255,.12), transparent 70%);
      pointer-events:none;
    }
    .homeLogoWrap{
      position:relative;
      z-index:1;
      display:flex;
      justify-content:center;
      margin-bottom: 18px;
    }
    .homeLogoHalo{
      width: 190px;
      height: 190px;
      border-radius: 999px;
      background: linear-gradient(180deg, rgba(14,107,102,.12), rgba(33,140,255,.10));
      display:flex;
      align-items:center;
      justify-content:center;
      box-shadow: inset 0 1px 0 rgba(255,255,255,.7);
    }
    .homeLogo{
      width:auto;
      height:90px;
      max-width:160px;
      object-fit:contain;
      filter: drop-shadow(0 10px 18px rgba(0,0,0,.18));
    }
    .homeEyebrow{
      position:relative;
      z-index:1;
      display:inline-flex;
      align-items:center;
      gap:8px;
      padding: 7px 12px;
      border-radius: 999px;
      background: rgba(14,107,102,.08);
      color: var(--primary);
      border:1px solid rgba(14,107,102,.14);
      font-size: 12px;
      font-weight: 700;
      letter-spacing: .02em;
      margin-bottom: 12px;
    }
    .homeTitle{
      position:relative;
      z-index:1;
      margin:0;
      font-size: clamp(28px, 4vw, 42px);
      line-height: 1.04;
      color:#0b1726;
    }
    .homeLead{
      position:relative;
      z-index:1;
      max-width: 620px;
      margin: 12px auto 0;
      color:#52606d;
      font-size: 15px;
      line-height: 1.6;
    }
    .homeHint{
      position:relative;
      z-index:1;
      margin: 20px auto 0;
      max-width: 680px;
      background: rgba(11,23,38,.04);
      border:1px solid rgba(16,24,40,.08);
      border-radius: 18px;
      padding: 16px 18px;
    }
    .homeHintTitle{
      margin:0 0 8px;
      font-size: 14px;
      font-weight: 800;
      color:#0f2741;
    }
    .homeHintText{
      margin:0;
      font-size: 14px;
      color:#52606d;
      line-height:1.55;
    }
    .homeAccess{
      position:relative;
      z-index:1;
      display:flex;
      flex-wrap:wrap;
      gap:10px;
      justify-content:center;
      margin-top: 20px;
    }
    .homeAccess .badge{
      font-size: 12px;
      padding: 8px 12px;
      background: rgba(14,107,102,.08);
      color: var(--primary);
      border:1px solid rgba(14,107,102,.14);
    }
    .homeMeta{
      position:relative;
      z-index:1;
      margin-top: 18px;
      display:flex;
      flex-wrap:wrap;
      gap:10px;
      justify-content:center;
    }
    .homeMetaItem{
      font-size: 12px;
      color:#667085;
      background:#fff;
      border:1px solid rgba(16,24,40,.08);
      border-radius:999px;
      padding:7px 11px;
    }

    @media (max-width: 980px){
      .homeShell{ min-height: auto; padding: 4px 0 10px; }
      .homeCard{ padding: 26px 18px; border-radius: 22px; }
      .frame{ height: calc(100vh - 240px); }
      .frameHead{
        padding: 14px 16px;
        align-items:flex-start;
        flex-direction:column;
      }
    }


      .msg.ok{border-color: rgba(70, 200, 140, .35); background: rgba(70, 200, 140, .10)}

      /* ===== /login (landing premium Asisto) ===== */
      .lp{
        min-height:100vh;
        position:relative;
        overflow:hidden;
        padding:42px 34px 18px;
        isolation:isolate;
      }
      .lp::before{
        content:"";
        position:fixed;
        inset:0;
        z-index:-2;
        pointer-events:none;
        background:
          linear-gradient(90deg, rgba(2,18,42,.22), rgba(1,13,34,.10)),
          url("/static/wa-session-bg.png") center center / cover no-repeat,
          radial-gradient(900px 620px at 14% 18%, rgba(0,132,221,.20), transparent 62%),
          linear-gradient(145deg, #061a37 0%, #03142e 58%, #061c3d 100%);
      }
      .lp::after{
        content:"";
        position:fixed;
        inset:0;
        z-index:-1;
        pointer-events:none;
        background:linear-gradient(90deg, rgba(2,16,38,.10) 0%, rgba(2,16,38,.05) 48%, rgba(0,9,25,.18) 100%);
      }
      .lpTop{display:none}

      .lpMain{
        width:min(1420px, 100%);
        margin:0 auto;
        display:grid;
        grid-template-columns:minmax(0, 1.08fr) minmax(480px, .92fr);
        gap:58px;
        align-items:start;
      }
      .lpLeft{
        min-height:820px;
        display:flex;
        flex-direction:column;
        justify-content:flex-start;
        padding:54px 0 24px 26px;
      }
      .lpBrandLockup{
        display:flex;
        align-items:center;
        gap:18px;
        margin-bottom:34px;
      }
      
      .lpLogo{
        width:auto;
        height:72px;
        max-width:110px;
        object-fit:contain;
        filter:drop-shadow(0 12px 26px rgba(0,0,0,.28));
      }
      
      .lpBrandName{
        margin:0;
        color:#fff;
        font-size:clamp(58px, 5.1vw, 82px);
        line-height:.92;
        font-weight:750;
        letter-spacing:-3px;
        text-shadow:0 8px 24px rgba(0,0,0,.26);
      }
      .lpHeroTitle{
        margin:0 0 16px;
        color:#fff;
        font-size:clamp(31px, 2.7vw, 45px);
        line-height:1.08;
        letter-spacing:-1px;
     }
      .lpHeroLead{
        max-width:650px;
        margin:0;
        color:rgba(235,243,255,.80);
        font-size:clamp(17px, 1.35vw, 22px);
        line-height:1.55;
      }
      .lpFeatures{
        display:grid;
        gap:27px;
        margin-top:46px;
        max-width:660px;
      }
      .lpFeature{
        display:grid;
        grid-template-columns:82px 1fr;
        gap:18px;
        align-items:center;
      }
      .lpFeatureIcon{
        width:82px;
        height:82px;
        border:1px solid rgba(78,184,255,.22);
        border-radius:20px;
        display:flex;
        align-items:center;
        justify-content:center;
        background:linear-gradient(145deg, rgba(11,46,85,.86), rgba(4,31,66,.72));
        box-shadow:inset 0 1px 0 rgba(255,255,255,.06), 0 15px 30px rgba(0,0,0,.16);
      }
      .lpFeatureIcon svg{width:41px;height:41px;stroke:#0ad4ac;fill:none;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
      .lpFeatureIcon .fillAccent{fill:#0ad4ac;stroke:none}
      .lpFeatureTitle{margin:0 0 5px;color:#fff;font-size:21px;font-weight:750}
      .lpFeatureText{margin:0;color:rgba(229,238,250,.72);font-size:17px;line-height:1.45}

      .lpRight{
        display:flex;
        flex-direction:column;
        gap:22px;
      }
      

      .lpPanel{
        border-radius:22px;
        border:1px solid rgba(102,182,244,.30);
        background:linear-gradient(155deg, rgba(9,37,76,.76), rgba(4,27,60,.72));
        box-shadow:0 24px 54px rgba(0,0,0,.24), inset 0 1px 0 rgba(255,255,255,.05);
        backdrop-filter:blur(13px);
        -webkit-backdrop-filter:blur(13px);
        padding:30px 32px;
      }
      .lpPanel h2{margin:0 0 22px;color:#fff;font-size:30px;line-height:1.1}
      .lpLoginPanel{padding-top:34px;padding-bottom:27px}
      .lpLoginPanel .field{margin:0 0 19px}
      .lpPanel label{
        display:block;
        color:rgba(235,243,255,.86);
        font-size:14px;
        margin:0 0 9px;
      }
      .lpInputWrap{position:relative}
      .lpInputIcon{
        position:absolute;
        left:15px;
        top:50%;
        transform:translateY(-50%);
        width:21px;
        height:21px;
        color:rgba(222,236,251,.74);
        pointer-events:none;
      }
      .lpInputIcon svg{width:100%;height:100%;stroke:currentColor;fill:none;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
      .lpPanel input,
      .lpPanel textarea,
      .lpSection input,
      .lpSection textarea{
       width:100%;
        color:#fff;
        background:rgba(12,44,82,.64);
        border:1px solid rgba(111,172,229,.28);
        border-radius:12px;
        outline:none;
        transition:border-color .15s ease, box-shadow .15s ease, background .15s ease;
      }
      .lpPanel input,
      .lpSection input{height:50px;padding:0 44px 0 48px;font-size:15px}
     .lpPanel textarea,
      .lpSection textarea{min-height:96px;padding:14px 15px 14px 48px;font-size:14px;line-height:1.45;resize:vertical}
      .lpPanel input::placeholder,
      .lpPanel textarea::placeholder,
      .lpSection input::placeholder,
      .lpSection textarea::placeholder{color:rgba(219,231,246,.62)}
      .lpPanel input:focus,
     .lpPanel textarea:focus,
      .lpSection input:focus,
      .lpSection textarea:focus{
        background:rgba(13,49,91,.78);
        border-color:rgba(11,211,172,.68);
        box-shadow:0 0 0 3px rgba(11,211,172,.10);
      }
      .lpPasswordToggle{
        position:absolute;
        right:12px;
        top:50%;
        transform:translateY(-50%);
        width:34px;
        height:34px;
        border:0;
        background:transparent;
        color:rgba(222,236,251,.70);
        padding:7px;
        cursor:pointer;
      }
      .lpPasswordToggle svg{width:100%;height:100%;stroke:currentColor;fill:none;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
      .lp .btn{
        min-height:48px;
        border-radius:10px;
        background:linear-gradient(90deg, #0fc8a5 0%, #08a98f 52%, #079f89 100%);
        color:#fff;
        box-shadow:0 10px 22px rgba(0,177,148,.12);
        font-size:15px;
        font-weight:800;
        transition:transform .14s ease, filter .14s ease;
      }
      .lp .btn:hover{background:linear-gradient(90deg, #12d4ae, #09b899);filter:brightness(1.04);transform:translateY(-1px)}
      .lpLoginHelp{margin-top:15px;text-align:center;color:rgba(226,236,249,.72);font-size:13px}
      .lp .msg{color:#fff;border-color:rgba(255,255,255,.15);background:rgba(255,255,255,.08)}
      .lp .msg.err{border-color:rgba(255,114,114,.35);background:rgba(176,30,50,.18)}
      .lp .msg.ok{border-color:rgba(70,220,170,.34);background:rgba(20,137,106,.17)}

      .lpSection{
        width:auto;
        margin:0;
        padding:29px 32px 31px;
        border-radius:22px;
        border:1px solid rgba(102,182,244,.30);
        background:linear-gradient(155deg, rgba(9,37,76,.76), rgba(4,27,60,.72));
        box-shadow:0 24px 54px rgba(0,0,0,.24), inset 0 1px 0 rgba(255,255,255,.05);
        backdrop-filter:blur(13px);
        -webkit-backdrop-filter:blur(13px);
      }
      .lpSection h2{margin:0 0 6px;color:#fff;font-size:26px}
      .lpLeadSmall{margin:0 0 20px;color:rgba(228,238,251,.72);font-size:14px}
      .lpContact{display:block}
      .lpForm .field{margin:0}
      .lpRow{display:grid;grid-template-columns:1fr 1fr;gap:13px;margin-bottom:13px}
      .lpMessageField{position:relative;margin:0 0 15px}
      .lpMessageField .lpInputIcon{top:24px;transform:none}
      .lpFooter{
        width:min(1420px, 100%);
        margin:13px auto 0;
        padding:8px 0 0;
        color:rgba(231,240,252,.55);
        font-size:12px;
        text-align:center;
      }

      @media (max-width: 1180px){
        .lp{padding:28px 24px 16px}
        .lpMain{grid-template-columns:minmax(0,1fr) minmax(430px,.95fr);gap:34px}
        .lpLeft{padding-left:8px}
        .lpBrandName{font-size:64px}
        .lpLogo{width:auto;height:64px;max-width:100px}
        .lpFeatureText{font-size:15px}
      }
      @media (max-width: 900px){
        .lp{overflow:visible;padding:24px 16px 18px}
        .lp::before{background-position:40% center}
        .lpMain{grid-template-columns:1fr;gap:24px}
        .lpLeft{min-height:auto;padding:12px 4px 8px}
        .lpBrandLockup{justify-content:center;margin-bottom:24px}
        .lpBrandName{font-size:58px}
        .lpHeroTitle{text-align:center;font-size:32px}
        .lpHeroLead{text-align:center;margin:0 auto;font-size:17px}
        .lpFeatures{max-width:690px;margin:32px auto 0;width:100%}
        .lpFeature{grid-template-columns:68px 1fr}
        .lpFeatureIcon{width:68px;height:68px;border-radius:17px}
        .lpFeatureIcon svg{width:34px;height:34px}
        .lpRight{width:min(690px,100%);margin:0 auto}
      }
      @media (max-width: 560px){
        .lp{padding:18px 12px 14px}
        .lpBrandLockup{gap:10px}
        .lpLogo{width:auto;height:54px;max-width:84px}
        .lpBrandName{font-size:48px;letter-spacing:-2px}
        .lpHeroTitle{font-size:28px}
        .lpFeatures{gap:20px}
        .lpFeature{grid-template-columns:58px 1fr;gap:14px}
        .lpFeatureIcon{width:58px;height:58px;border-radius:15px}
        .lpFeatureTitle{font-size:18px}
        .lpFeatureText{font-size:14px}
        .lpPanel,.lpSection{padding:24px 18px;border-radius:18px}
        .lpPanel h2{font-size:26px}
        .lpRow{grid-template-columns:1fr}
        
      }
  
        .wa-actions-cell{position:relative; overflow:visible}
        .wa-actions-wrap{position:relative; display:inline-block}
        .wa-actions-menu{
          position:absolute;
          top:calc(100% + 6px);
          right:0;
          min-width:180px;
          z-index:2500;
          background:#fff;
          border:1px solid rgba(148,163,184,.28);
          border-radius:14px;
          box-shadow:0 18px 40px rgba(15,23,42,.18);
          padding:8px;
        }
        .wa-actions-menu.up{
          top:auto;
          bottom:calc(100% + 6px);
        }
        .wa-actions-menu[hidden]{display:none !important}
        .wa-actions-menu button{
          width:100%;
          text-align:left;
          justify-content:flex-start;
        }
        body.dark .wa-actions-menu{
          background:#111827;
          border-color:rgba(148,163,184,.22);
          box-shadow:0 18px 40px rgba(0,0,0,.35);
        }

</style>
${shell ? '<link rel="stylesheet" href="/static/admin_shell.css?v=5.00.174">' : ''}
</head>
<body${shell ? ` class="asistoShell ${home ? 'asistoHome' : 'asistoSection'}"` : ''}>
  ${user ? `
  <div class="topbar">
    <div class="topbarLeft">
      <button type="button" class="menuBtn" id="menuBtn" aria-label="Abrir menú">☰</button>
      ${showSidebarToggle ? `<button type="button" class="sidebarToggleBtn" id="sidebarToggleBtn" aria-label="Ocultar menú lateral" title="Ocultar menú lateral"><span class="icon">☰</span><span class="when-open">Ocultar menú</span><span class="when-closed">Mostrar menú</span></button>` : ``}
      ${shell ? `<span class="opsBreadcrumb">${home ? 'Panel general' : htmlEscape(String(title || 'Asisto').replace(/ · Asisto$/, ''))}</span>` : ''}
      <div class="pill" ${shell ? 'hidden' : ''}>
        <img src="/static/logo-asisto-transparent.png?v=5.00.010" alt="Asisto" style="width:auto;height:28px;max-width:50px;object-fit:contain"/>
        <strong>Asisto</strong>
        <span>·</span>
        <span>${u}</span>
      </div>
    </div>
    <div class="topbarRight">
      ${shell ? `<div class="opsUser"><span class="opsAvatar" aria-hidden="true">${menuIcon('shield')}</span><div><strong>${htmlEscape(user.username)}</strong><small>${htmlEscape(user.role)} · ${htmlEscape(user.tenantId)}</small></div></div>` : ''}
      <form method="POST" action="/logout" style="margin:0">
        <button class="btn2" type="submit">Cerrar sesión</button>
      </form>
    </div>
  </div>` : ``}
  <div class="${user ? "content" : ""}">
    ${body}
  </div>
  ${user ? `
  <script>
  (function () {
    const btn = document.getElementById("menuBtn");
    const backdrop = document.getElementById("drawerBackdrop");
    const drawer = document.getElementById("drawer");
    const sidebarToggleBtn = document.getElementById("sidebarToggleBtn");
    const SIDEBAR_STATE_KEY = "asisto.sidebarCollapsed";

    function openDrawer(){ document.body.classList.add("drawerOpen"); }
    function closeDrawer(){ document.body.classList.remove("drawerOpen"); }
    function toggleDrawer(){
      if (document.body.classList.contains("drawerOpen")) closeDrawer();
      else openDrawer();
    }

    function syncSidebarToggle(){
      if (!sidebarToggleBtn) return;
      const collapsed = document.body.classList.contains("sidebarCollapsed");
      sidebarToggleBtn.setAttribute("aria-label", collapsed ? "Mostrar menú lateral" : "Ocultar menú lateral");
      sidebarToggleBtn.setAttribute("title", collapsed ? "Mostrar menú lateral" : "Ocultar menú lateral");
      sidebarToggleBtn.setAttribute("aria-expanded", collapsed ? "false" : "true");
    }

    function applySavedSidebarState(){
      if (!sidebarToggleBtn) return;
      try {
        const saved = localStorage.getItem(SIDEBAR_STATE_KEY);
        if (saved === "1") document.body.classList.add("sidebarCollapsed");
        else document.body.classList.remove("sidebarCollapsed");
      } catch (_) {}
      syncSidebarToggle();
    }

    function toggleSidebar(){
      if (!sidebarToggleBtn) return;
      if (window.matchMedia("(max-width: 980px)").matches) {
        toggleDrawer();
        return;
      }
      document.body.classList.toggle("sidebarCollapsed");
      try {
        localStorage.setItem(SIDEBAR_STATE_KEY, document.body.classList.contains("sidebarCollapsed") ? "1" : "0");
      } catch (_) {}
      syncSidebarToggle();
    }

    applySavedSidebarState();

    if (btn && backdrop && drawer) {
      btn.addEventListener("click", toggleDrawer);
      backdrop.addEventListener("click", closeDrawer);
      drawer.addEventListener("click", (e) => { if (e.target.closest("a")) closeDrawer(); });
    }

    if (sidebarToggleBtn) {
      sidebarToggleBtn.addEventListener("click", toggleSidebar);
    }

    document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeDrawer(); });
    window.addEventListener("resize", syncSidebarToggle);
  })();
  </script>` : ``}

</body>
</html>`;
}

// ===== App layout (sidebar + content) =====
function getNavItemsForUser(user, { includeHidden = false } = {}) {
  const isAdmin = user && (user.role === "admin" || user.role === "superadmin");
  const items = [{ key: "home", title: "Inicio", href: "/app" }];
  if (hasAccess(user, "help_stats")) items.push({ key: "help_stats", title: "Estadísticas de Ayuda", href: "/ui/help_stats" });

  if (hasAccess(user, "admin")) items.push({ key: "admin", title: "Conversaciones", href: "/ui/admin" });
  if (hasAccess(user, "followup")) items.push({ key: "followup", title: "Seguimiento", href: "/ui/followup" });
  if (hasAccess(user, "bot_test")) items.push({ key: "bot_test", title: "Pruebas Bot", href: "/ui/bot_test" });
  if (hasAccess(user, "inbox")) items.push({ key: "inbox", title: "WhatsApp", href: "/admin/inbox" });
  if (isAdmin && hasAccess(user, 'inbox') && (user.role === 'superadmin' || user.tenantId === 'MSM') &&
      process.env.ASISTO_MSM_INBOX_ENABLED === 'true') {
    items.push({ key: 'msm_inbox', title: 'WhatsApp de Asisto', href: '/admin/inbox/asisto' });
  }
  if (hasAccess(user, "fleteros")) items.push({ key: "fleteros", title: "Viajes Fleteros", href: "/admin/fleteros/viajes" });
  if (hasAccess(user, "productos")) items.push({ key: "productos", title: "Productos", href: "/ui/productos" });
  if (hasAccess(user, "resto")) items.push({ key: "resto", title: "Restaurante", href: "/ui/resto" });
  if (hasAccess(user, "horarios")) items.push({ key: "horarios", title: "Horarios", href: "/ui/horarios" });
  if (hasAccess(user, "comportamiento")) items.push({ key: "comportamiento", title: "Comportamiento", href: "/ui/comportamiento" });
  if (hasAccess(user, "notifications")) items.push({ key: "notifications", title: "Notificaciones App", href: "/ui/notificaciones-app" });
  const queueTenant = encodeURIComponent(String(user?.tenantId || "").trim());
  if (queueTenant && hasAccess(user, "queue_kiosk")) items.push({ key: "queue_kiosk", title: "Emisión de turnos", href: `/customer-app/${queueTenant}/kiosk` });
  if (queueTenant && hasAccess(user, "queue_attention")) items.push({ key: "queue_attention", title: "Atención", href: `/ui/turnero/${queueTenant}` });
  if (queueTenant && hasAccess(user, "queue_display")) items.push({ key: "queue_display", title: "Pantalla de llamados", href: `/customer-app/${queueTenant}/display` });
  if (queueTenant && hasAccess(user, "queue_stats")) items.push({ key: "queue_stats", title: "Estadísticas", href: `/ui/turnero/${queueTenant}/estadisticas` });

  if (isAdmin && hasAccess(user, "leads")) items.push({ key: "leads", title: "Leads", href: "/admin/leads" });
  if (hasAccess(user, "wweb", "support")) items.push({ key: "wweb", title: "Sesiones WhatsApp Web", href: "/admin/wweb" });
   if (isAdmin && hasAccess(user, "canales")) items.push({ key: "canales", title: "Canales", href: "/ui/canales" });
  if (isAdmin && hasAccess(user, "client_access")) items.push({ key: "client_access", title: "Clientes habilitados", href: "/ui/client_access" });
  if (isAdmin && hasAccess(user, "telegram")) items.push({ key: "telegram", title: "Sesiones Telegram", href: "/ui/telegram" });
  if (isAdmin && hasAccess(user, "users")) items.push({ key: "users", title: "Usuarios", href: "/admin/users" });
  if (isAdmin && hasAccess(user, "tenant_config")) items.push({ key: "tenant_config", title: "Dominio Config", href: "/ui/tenant_config" });
  if (isAdmin && hasAccess(user, "order_config")) items.push({ key: "order_config", title: "Reglas de Pedidos", href: "/ui/order_config" });
  if (isAdmin && hasAccess(user, "web_access")) items.push({ key: "web_access", title: "Ingresos Web", href: "/ui/web_access" });
  if (hasAccess(user, "token_control")) items.push({ key: "token_control", title: "Control de Tokens", href: "/ui/token_control" });
  if (String(user?.role || '').toLowerCase() === 'superadmin') items.push({ key: "monetization", title: "Monetización", href: "/ui/monetization" });

  if (!includeHidden && user?.role === 'superadmin' && Array.isArray(user.allowedPages)) {
    return items.filter(it => it.key === 'home' || user.allowedPages.includes(it.key) || (it.key === 'msm_inbox' && user.allowedPages.includes('inbox')) || (it.key === 'wweb' && user.allowedPages.includes('support')));
  }
  return items;
}

function getLandingItemsForUser(user) {
  return getNavItemsForUser(user).filter((it) => it && it.href && it.title);
}

function normalizeDefaultPage(userLike, desiredHref) {
  const items = getLandingItemsForUser(userLike);
  if (!items.length) return "/app";
  const desired = String(desiredHref || "").trim();
  if (!desired) return "/app";
  const match = items.find((it) => it.href === desired);
  return match ? match.href : "/app";
}

function getDefaultPageChoices(userLike) {
  return getLandingItemsForUser(userLike).map((it) => ({
    ...it,
    title: it.key === "users" ? "Sesiones de usuarios" : it.title,
  }));
}

function getDefaultPageTitle(userLike, href) {
  const safeHref = normalizeDefaultPage(userLike, href);
  const items = getDefaultPageChoices(userLike);
  const match = items.find((it) => it.href === safeHref);
  return match ? match.title : "Inicio";
}

function defaultPageOptionsHtml(userLike, selectedHref) {
  const items = getDefaultPageChoices(userLike);
  const safeSelected = normalizeDefaultPage(userLike, selectedHref || "/app");
  return items
    .map((it) => `<option value="${htmlEscape(it.href)}" ${it.href === safeSelected ? "selected" : ""}>${htmlEscape(it.title)}</option>`)
    .join("");
}

function sidebarHtml(user, activeKey) {
  const groups = navigationGroups(getNavItemsForUser(user));
  const link = (item, icon = '') => `<a class="navItem ${item.key === activeKey ? 'active' : ''}" ${item.key === activeKey ? 'aria-current="page"' : ''} href="${htmlEscape(item.href)}">${icon}<span>${htmlEscape(item.title)}</span></a>`;
  const items = link({ key: 'home', title: 'Inicio', href: '/app' }, menuIcon('home')) + groups.map(group => {
    const active = group.items.some(item => item.key === activeKey);
    if (group.key === 'configuration') {
      return `<a class="navItem ${active ? 'active' : ''}" ${active ? 'aria-current="location"' : ''} href="${htmlEscape(group.items[0].href)}">${menuIcon(group.icon)}<span>${htmlEscape(group.title)}</span></a>`;
    }
    return `<details class="navGroup" ${active ? 'open' : ''}><summary class="navItem">${menuIcon(group.icon)}<span>${htmlEscape(group.title)}</span></summary><div class="navChildren">${group.items.map(item => link(item)).join('')}</div></details>`;
  }).join('');

  return `
    <aside class="sidebar">
      <div class="sideBrand">
        <img src="/static/logo-asisto-transparent.png?v=5.00.010" alt="Asisto"/>
        <div>
          <div class="sideTitle">Asisto</div>
          <div class="sideSub">${htmlEscape(user.tenantId)} · ${htmlEscape(user.role)}</div>
        </div>
      </div>
      <nav class="nav" aria-label="Menú principal">${items}</nav>
      <p class="opsSlogan">Tu negocio,<br>siempre más cerca.</p>
    </aside>
  `;
}

function appShell({ title, user, active, main }) {
  return pageShell({
    title,
    user,
    showSidebarToggle: true,
    home: active === 'home',
    body: `
    <div class="drawerBackdrop" id="drawerBackdrop"></div>
      <aside class="drawer" id="drawer">
        ${sidebarHtml(user, active).replace('class="sidebar"', 'class="sidebar sidebar--drawer"')}
      </aside>
      <div class="layout">
        ${sidebarHtml(user, active)}
        <main class="main">${main || ""}</main>
      </div>
    `,
  });
}

function loginSeoHead({ baseUrl }) {
  const canonical = publicSeoUrl('/');
  const ogImage = publicSeoUrl('/static/logo-asisto-transparent.png');
  // Ajustá el texto si querés apuntar a un nicho (heladería/rotisería/super, etc.)
  const desc = "Asisto: inteligencia artificial y automatización para tu negocio. Conversaciones por WhatsApp, tareas, turnos e integración con tu sistema de gestión. Venado Tuerto, Santa Fe, Argentina.";
  return `
  <link rel="canonical" href="${htmlEscape(canonical)}"/>
  <meta name="google-site-verification" content="G2MfNayP-53-_FRAnnBsjuPuudrOHs-jATJRpBOeBak"/>
  <meta name="description" content="${htmlEscape(desc)}"/>
  <meta property="og:type" content="website"/>
 <meta property="og:title" content="Asisto | Inteligencia artificial y automatización para tu negocio"/>
  <meta property="og:site_name" content="Asisto"/>
  <meta property="og:description" content="${htmlEscape(desc)}"/>
  <meta property="og:url" content="${htmlEscape(canonical)}"/>
  <meta property="og:image" content="${htmlEscape(ogImage)}"/>
  <meta name="twitter:card" content="summary_large_image"/>
  <script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite","name":"Asisto","url":"https://asisto.com.ar/"}</script>
  <script type="application/ld+json">
 {
    "@context":"https://schema.org",
    "@type":"SoftwareApplication",
    "name":"Asisto",
    "url":"https://asisto.com.ar/",
    "applicationCategory":"BusinessApplication",
   "operatingSystem":"Web",
    "description":"${desc.replace(/"/g, '\\"')}"
  }
  </script>
  `;
}

function loginPage({ error, msg, to, baseUrl }) {
  const err = error ? `<div class="msg err">${htmlEscape(error)}</div>` : "";
  const ok = msg ? `<div class="msg ok">${htmlEscape(msg)}</div>` : "";

  

    return pageShell({
    title: "Asisto | Inteligencia artificial y automatización para tu negocio",
    user: null,
    // /login es tu página pública principal => indexable
    robots: "index,follow",
    head: loginSeoHead({ baseUrl }),
    body: `
    <div class="lp">
 

      <main class="lpMain">
        <section class="lpLeft" aria-label="Asisto">
          <div class="lpBrandLockup">
            <img class="lpLogo" src="/static/logo-asisto-transparent.png?v=5.00.010" alt="Asisto"/>
            <div class="lpBrandName">Asisto</div>
          </div>

          <h1 class="lpHeroTitle">Automatizá. Conectá. Crecé.</h1>
          <p class="lpHeroLead">
            Asisto es la plataforma que centraliza tus comunicaciones con clientes,
            automatiza procesos y potencia tu negocio.
          </p>

          <div class="lpFeatures" aria-label="Funciones principales">
            <div class="lpFeature">
              <div class="lpFeatureIcon" aria-hidden="true">
                <svg viewBox="0 0 48 48"><path d="M9 10h30a4 4 0 0 1 4 4v18a4 4 0 0 1-4 4H23l-9 7v-7H9a4 4 0 0 1-4-4V14a4 4 0 0 1 4-4Z"/><path d="M14 19h20M14 27h13"/></svg>
              </div>
              <div>
                <h3 class="lpFeatureTitle">Comunicación inteligente</h3>
                <p class="lpFeatureText">Gestioná WhatsApp y otros canales desde un solo lugar.</p>
              </div>
            </div>

            <div class="lpFeature">
              <div class="lpFeatureIcon" aria-hidden="true">
                <svg viewBox="0 0 48 48"><rect x="10" y="15" width="28" height="22" rx="7"/><path d="M24 9v6M18 27h.01M30 27h.01M18 33h12"/><circle class="fillAccent" cx="18" cy="27" r="2.1"/><circle class="fillAccent" cx="30" cy="27" r="2.1"/></svg>
              </div>
              <div>
                <h3 class="lpFeatureTitle">Automatización avanzada</h3>
                <p class="lpFeatureText">Reducí tiempos, errores y optimizá tus procesos.</p>
              </div>
            </div>

            <div class="lpFeature">
              <div class="lpFeatureIcon" aria-hidden="true">
                <svg viewBox="0 0 48 48"><path d="M9 39V26h7v13M21 39V18h7v21M33 39V10h7v29"/></svg>
              </div>
              <div>
                <h3 class="lpFeatureTitle">Control y estadísticas</h3>
                <p class="lpFeatureText">Tomá mejores decisiones con datos en tiempo real.</p>
              </div>
            </div>
         </div>
        </section>

        <div class="lpRight">
          <aside class="lpPanel lpLoginPanel" aria-label="Ingreso">
            <h2>Iniciar sesión</h2>
            ${ok}
            ${err}
            <form method="POST" action="/login">
              <input type="hidden" name="to" value="${htmlEscape(to || "/app")}"/>
              <div class="field">
                <label>Usuario</label>
                <div class="lpInputWrap">
                  <span class="lpInputIcon" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4.5 21a7.5 7.5 0 0 1 15 0"/></svg></span>
                  <input name="username" autocomplete="username" placeholder="usuario" required/>
                </div>
              </div>
              <div class="field">
                <label>Contraseña</label>
                <div class="lpInputWrap">
                  <span class="lpInputIcon" aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg></span>
                  <input id="lpPassword" name="password" type="password" autocomplete="current-password" placeholder="••••••••" required/>
                  <button class="lpPasswordToggle" type="button" aria-label="Mostrar u ocultar contraseña" onclick="var p=document.getElementById('lpPassword');p.type=p.type==='password'?'text':'password';">
                    <svg viewBox="0 0 24 24"><path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6S2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.5"/><path d="M4 4l16 16"/></svg>
                  </button>
                </div>
              </div>
              <button class="btn" type="submit">Iniciar sesión</button>
            </form>
            <div class="lpLoginHelp">Si no tenés usuario, pedile acceso al administrador.</div>
          </aside>

       

          <section class="lpSection" id="contacto">
            <h2>Contacto</h2>
            <p class="lpLeadSmall">Contanos qué querés mejorar en la gestión de tu empresa. Te ayudamos a encontrar la solución adecuada.</p>
            <div class="lpContact">
              <form class="lpForm" method="POST" action="/contact">
                <div class="lpRow">
                  <div class="field">
                    <div class="lpInputWrap">
                      <span class="lpInputIcon" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4.5 21a7.5 7.5 0 0 1 15 0"/></svg></span>
                      <input name="name" placeholder="Tu nombre" aria-label="Nombre" required/>
                    </div>
                  </div>
                  <div class="field">
                    <div class="lpInputWrap">
                      <span class="lpInputIcon" aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/></svg></span>
                      <input name="email" type="email" placeholder="tu@email.com" aria-label="Email" required/>
                    </div>
                  </div>
                </div>

                <div class="lpRow">
                  <div class="field">
                    <div class="lpInputWrap">
                      <span class="lpInputIcon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 21h16V7H4v14Z"/><path d="M8 7V4h8v3M8 12h8"/></svg></span>
                      <input name="company" placeholder="Tu empresa (opcional)" aria-label="Empresa"/>
                    </div>
                  </div>
                  <div class="field">
                    <div class="lpInputWrap">
                      <span class="lpInputIcon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M7 3h4l2 5-3 2a15 15 0 0 0 4 4l2-3 5 2v4c0 2-2 4-4 4C9 21 3 15 3 7c0-2 2-4 4-4Z"/></svg></span>
                      <input name="phone" placeholder="+54 ... (opcional)" aria-label="Teléfono"/>
                    </div>
                  </div>
                </div>

                <div class="lpMessageField">
                  <span class="lpInputIcon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 4h16v13H9l-5 4V4Z"/><path d="M8 9h8M8 13h5"/></svg></span>
                  <textarea name="message" rows="4" placeholder="Quiero simplificar la atención, automatizar procesos y tener más control de mi empresa..." aria-label="Mensaje" required></textarea>
                </div>
                <button class="btn" type="submit">✈&nbsp;&nbsp; Enviar</button>
              </form>
             </div>
  </section>
         </div>
     </main>
 
       <footer class="lpFooter">
        <div>© ${new Date().getFullYear()} Asisto — Lo hace por vos...</div>
       </footer>
     </div>
     `,
   
  });
}

function appMenuPage({ user, routes }) {
  const groups = navigationGroups(getNavItemsForUser(user));
  const advanced = (routes || []).filter(route => route.href?.startsWith('/api/'));

  return appShell({
    title: "Inicio · Asisto",
    user,
    active: "home",
    main: `
    ${dashboardHtml(user)}
    <details class="opsAllTools"><summary>Todas las herramientas</summary>
    <div class="workspaceGrid">${groups.map(group => `<section class="workspaceCard">
      <h2>${menuIcon(group.icon)}${htmlEscape(group.title)}</h2>
      <p>${htmlEscape(group.description)}</p>
      ${group.items.map(item => `<a href="${htmlEscape(item.href)}"><span>${htmlEscape(item.title)}</span><span aria-hidden="true">›</span></a>`).join('')}
    </section>`).join('')}</div>
    ${!groups.length ? '<section class="workspaceCard"><p>No tenés herramientas habilitadas. Consultá con tu administrador.</p></section>' : ''}
    </details>
    ${advanced.length ? `<details class="workspaceTools"><summary>Herramientas avanzadas · API</summary>${advanced.map(route => `<a href="${htmlEscape(route.href)}">${htmlEscape(route.title)}</a>`).join('')}</details>` : ''}
    `,
  });
}

function configurationPage({ user, requestedSection, rawQuery }) {
  const state = configurationState(getNavItemsForUser(user, { includeHidden: user?.role === 'superadmin' }), user, requestedSection, rawQuery);
  if (!state) return null;
  const { section, sections, src, query } = state;
  return appShell({
    title: section.title + ' · Configuración · Asisto', user, active: section.key,
    main: `<div class="frameWrap">
      <div class="frameHead"><div><h2>Configuración del negocio</h2><p>${htmlEscape(section.description)}</p></div></div>
      <nav class="configTabs" aria-label="Secciones de configuración">${sections.map(item => `<a class="configTab ${item.key === section.key ? 'active' : ''}" ${item.key === section.key ? 'aria-current="page"' : ''} href="${htmlEscape('/ui/configuracion?seccion=' + item.key + (query ? '&' + query : ''))}">${htmlEscape(item.title)}</a>`).join('')}</nav>
      <iframe class="frame configFrame" title="${htmlEscape(section.title)}" src="${htmlEscape(src)}"></iframe>
    </div>`,
  });
}

function usersAdminPage({ user, users, msg, err }) {
  const isSuper = String(user?.role || "").toLowerCase() === "superadmin";
  const myTenant = String(user?.tenantId || "default");
  const createEditablePages = ACCESS_PAGES.filter((p) => (isSuper ? true : p.key !== "users"));
  const defaultCreatePages = createEditablePages.filter((p) => p.key !== "users").map((p) => p.key);

  const createTenantField = isSuper
    ? `<input name="tenantId" required placeholder="default"/>`
    : `<input name="tenantId" required value="${htmlEscape(myTenant)}" readonly/>`;

  const createAccessCheckboxes = createEditablePages
    .map((p) => `<label class="small usersPermTag">
      <input type="checkbox" name="allowedPages" value="${p.key}" ${defaultCreatePages.includes(p.key) ? "checked" : ""}/>
      <span>${htmlEscape(p.title)}</span>
    </label>`)
    .join("");

  const defaultCreateUserLike = {
    role: "user",
    tenantId: myTenant,
    allowedPages: defaultCreatePages,
    defaultPage: "/app",
  };

  const safeUsers = Array.isArray(users) ? users : [];
  const userItems = safeUsers.map((u) => {
    const id = String(u?._id || "");
    const username = String(u?.username || "");
    const tenantId = String(u?.tenantId || "");
    const role = String(u?.role || "user");
    const locked = !!u?.isLocked;
    const isSelf = String(user?.uid || "") === id;
    const hasAllowedPagesField = Object.prototype.hasOwnProperty.call(u || {}, "allowedPages");
    const currentPages = Array.isArray(u?.allowedPages)
      ? u.allowedPages
      : hasAllowedPagesField
        ? []
        : ACCESS_PAGES.map((p) => p.key);
    const accessLabel = !hasAllowedPagesField
      ? "Completo (legacy)"
      : currentPages.length
        ? currentPages.map((k) => {
            const def = ACCESS_PAGES.find((p) => p.key === k);
            return def ? (def.key === "users" ? "Sesiones de usuarios" : def.title) : k;
          }).join(", ")
        : "Sin acceso";

    const targetUserLike = {
      role,
      tenantId,
      allowedPages: currentPages,
      defaultPage: String(u?.defaultPage || "/app"),
    };

    return {
      id,
      username,
      tenantId,
      role,
      locked,
      isSelf,
      canEditTenant: isSuper,
      canEditRole: isSuper,
      canEditLock: !isSelf,
      createdAt: u?.createdAt || null,
      updatedAt: u?.updatedAt || null,
      currentPages,
      accessLabel,
      defaultPage: String(u?.defaultPage || "/app"),
      defaultPageTitle: getDefaultPageTitle(targetUserLike, String(u?.defaultPage || "/app")),
    };
  });

  const rows = userItems.map((u) => `
    <tr>
      <td>
        <div style="font-weight:700">${htmlEscape(u.username)}</div>
        <div class="small">${htmlEscape(u.id)}</div>
      </td>
      <td>${htmlEscape(u.tenantId || "-")}</td>
      <td>${htmlEscape(u.role)}</td>
      <td><div class="small" style="color:#111827">${htmlEscape(u.accessLabel)}</div></td>
      <td>${htmlEscape(u.defaultPageTitle)}</td>
      <td>${u.locked ? "Bloqueado" : "Activo"}</td>
      <td class="small">${htmlEscape(String(u.updatedAt || u.createdAt || ""))}</td>
      <td class="actions"><button class="btn2 btnOk" type="button" data-user-edit="${htmlEscape(u.id)}">Editar</button></td>
    </tr>
  `).join("");

  const message = msg ? `<div class="msg ok">${htmlEscape(msg)}</div>` : "";
  const error = err ? `<div class="msg err">${htmlEscape(err)}</div>` : "";

  return appShell({
    title: "Usuarios · Asisto",
    user,
    active: "users",
    main: `
    <style>
      .usersShell{display:flex; flex-direction:column; gap:14px;}
      .usersToolbar{display:flex; align-items:flex-end; justify-content:space-between; gap:12px; flex-wrap:wrap;}
      .usersToolbarActions{display:flex; gap:8px; flex-wrap:wrap; align-items:center;}
      .usersTableWrap{overflow:auto;}
      .usersPermGrid{display:flex; flex-wrap:wrap; gap:10px;}
      .usersPermTag{display:inline-flex;align-items:center;gap:8px;padding:8px 10px;border-radius:999px;background:#f8fafc;border:1px solid rgba(148,163,184,.28);color:#0f172a;}
      .usersPermTag input{width:auto; margin:0;}
      .usersInfoGrid{display:grid;grid-template-columns:repeat(2, minmax(0, 1fr));gap:12px;}
      .usersFieldRow{display:flex;flex-direction:column;gap:6px;}
      .usersFieldRow label{font-size:13px;color:#475467;margin:0;}
      .usersFieldRow input,.usersFieldRow select{width:100%;}
      .usersRoles{display:flex;flex-wrap:wrap;gap:8px;border:0;padding:0;margin:0;min-width:0}
      .usersRoles label{display:flex;align-items:center;gap:8px;padding:10px;border:1px solid #cbd5e1;border-radius:10px;cursor:pointer}
      .usersRoles input{width:auto;margin:0}
      .usersRoles label:has(input:checked){background:#e3f5ef;border-color:#167c69}
      .usersHint{margin-top:6px;padding:10px 12px;border-radius:12px;background:#f8fafc;border:1px solid rgba(148,163,184,.2);}
      .usersModal{position:fixed; inset:0; z-index:3000; isolation:isolate; display:flex; align-items:center; justify-content:center; padding:16px;}
      .usersModal[hidden]{display:none !important;}
      .usersModalBackdrop{position:absolute; inset:0; z-index:-1; background:rgba(0,0,0,.55);}
      .usersModalCard{position:relative;width:min(820px, 96vw);max-height:calc(100vh - 32px);overflow:auto;background:#fff;color:#0b1726;border-radius:18px;padding:18px;box-shadow:0 20px 60px rgba(0,0,0,.35);}
      .usersModalHeader{display:flex;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:14px;}
      .usersModalTitle{margin:0; font-size:22px;}
      .usersModalFooter{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-top:18px;flex-wrap:wrap;}
      .usersDangerZone{margin-top:14px;padding-top:14px;border-top:1px solid rgba(148,163,184,.24);display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;justify-content:space-between;}
      body.usersModalOpen{overflow:hidden;}
      @media (max-width: 820px){
        .usersInfoGrid{grid-template-columns:1fr;}
        .usersModalCard{padding:14px;}
        .usersModalFooter{flex-direction:column-reverse; align-items:stretch;}
      }
    </style>

    <div class="app appWide usersShell">
      <div class="usersToolbar">
        <div>
          <h2 style="margin:0 0 6px">Usuarios</h2>
          <div class="small">Listado de usuarios del panel. Editá cada cuenta desde un modal y creá nuevas sin salir de esta pantalla.</div>
          <div class="small">Reglas: <strong>admin</strong> gestiona sólo su dominio; <strong>superadmin</strong> puede gestionar todos.</div>
        </div>
        <div class="usersToolbarActions">
          <button class="btn2 btnOk" type="button" id="usersBtnCreate">Nuevo usuario</button>
          <a class="btn2" href="/app" style="text-decoration:none">Volver</a>
        </div>
      </div>

      ${message}
      ${error}

      <div class="card">
        <h2 style="font-size:18px; margin:0 0 12px">Listado</h2>
        <div class="usersTableWrap">
          <table>
            <thead>
              <tr>
                <th>Usuario</th>
                <th>Dominio</th>
                <th>Rol</th>
                <th>Acceso</th>
                <th>Inicio</th>
                <th>Estado</th>
                <th>Actualizado</th>
                <th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              ${rows || `<tr><td colspan="8" class="small">No hay usuarios cargados.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="usersModal" id="userCreateModal" hidden>
      <div class="usersModalBackdrop" data-users-close="create"></div>
      <div class="usersModalCard" role="dialog" aria-modal="true" aria-label="Crear usuario">
        <div class="usersModalHeader">
          <div>
            <h3 class="usersModalTitle">Nuevo usuario</h3>
            <div class="small">Creá una nueva cuenta y definí qué pantallas puede abrir al iniciar sesión.</div>
          </div>
          <button class="btn2" type="button" data-users-close="create">Cerrar</button>
        </div>

        <form method="POST" action="/admin/users/create" id="userCreateForm">
          <div class="usersInfoGrid">
            <div class="usersFieldRow">
              <label>Usuario</label>
              <input name="username" required placeholder="ej: juan" />
            </div>
            <div class="usersFieldRow">
              <label>Contraseña</label>
              <input name="password" type="password" required placeholder="••••••••" />
            </div>
            <div class="usersFieldRow">
              <label>Dominio</label>
              ${createTenantField}
            </div>
            <div class="usersFieldRow">
              <label>Rol</label>
              <fieldset class="usersRoles" aria-label="Rol">${(isSuper ? ['user', 'admin', 'superadmin'] : ['user', 'admin']).map(role => `<label><input type="radio" name="role" value="${role}" ${role === 'user' ? 'checked' : ''}>${role}</label>`).join('')}</fieldset>
            </div>
          </div>

          <div class="usersFieldRow" style="margin-top:12px">
            <label style="display:flex; align-items:center; gap:10px">
              <input type="checkbox" name="isLocked" value="1" style="width:auto" />
              <span>Crear como bloqueado</span>
            </label>
          </div>

          <div class="usersFieldRow" style="margin-top:12px">
            <label>Acceso a pantallas</label>
            <div class="usersPermGrid" data-permissions-grid="create">
              ${createAccessCheckboxes}
            </div>
          </div>

          <div class="usersFieldRow" style="margin-top:12px">
            <label>Ventana de inicio</label>
            <select name="defaultPage" data-default-page="create">${defaultPageOptionsHtml(defaultCreateUserLike, "/app")}</select>
            <div class="small">Incluye la opción <strong>Sesiones de usuarios</strong> cuando la cuenta tiene acceso a Usuarios.</div>
          </div>

          <div class="usersHint small">
            El inicio disponible depende de las pantallas marcadas arriba. Si quitás un acceso, la ventana de inicio se ajusta automáticamente.
          </div>

          <div class="usersModalFooter">
            <button class="btn2" type="button" data-users-close="create">Cancelar</button>
            <button class="btn" type="submit">Crear usuario</button>
          </div>
        </form>
      </div>
    </div>

    <div class="usersModal" id="userEditModal" hidden>
      <div class="usersModalBackdrop" data-users-close="edit"></div>
      <div class="usersModalCard" role="dialog" aria-modal="true" aria-label="Editar usuario">
        <div class="usersModalHeader">
          <div>
            <h3 class="usersModalTitle" id="userEditTitle">Editar usuario</h3>
            <div class="small" id="userEditMeta"></div>
          </div>
          <button class="btn2" type="button" data-users-close="edit">Cerrar</button>
        </div>

        <form method="POST" action="/admin/users/update" id="userEditForm">
          <input type="hidden" name="userId" value="" />
          <div class="usersInfoGrid">
            <div class="usersFieldRow">
              <label>Usuario</label>
              <input value="" data-user-edit-username readonly />
            </div>
            <div class="usersFieldRow">
              <label>Dominio</label>
              <input name="tenantId" value="" />
            </div>
            <div class="usersFieldRow">
              <label>Rol</label>
              <fieldset class="usersRoles" aria-label="Rol" data-edit-roles></fieldset>
            </div>
            <div class="usersFieldRow">
              <label>Ventana de inicio</label>
              <select name="defaultPage" data-default-page="edit"></select>
            </div>
          </div>

          <div class="usersFieldRow" style="margin-top:12px">
            <label style="display:flex; align-items:center; gap:10px">
              <input type="checkbox" name="isLocked" value="1" style="width:auto" />
              <span>Usuario bloqueado</span>
            </label>
          </div>

          <div class="usersFieldRow" style="margin-top:12px">
            <label>Acceso a pantallas</label>
            <div class="usersPermGrid" data-permissions-grid="edit"></div>
          </div>

          <div class="usersHint small" id="userEditHint"></div>

          <div class="usersModalFooter">
            <button class="btn2" type="button" data-users-close="edit">Cancelar</button>
            <button class="btn" type="submit" id="userEditSubmit">Guardar cambios</button>
          </div>
        </form>

        <div class="usersDangerZone">
          <form method="POST" action="/admin/users/reset-password" id="userResetForm" style="display:flex; flex-wrap:wrap; gap:8px; align-items:flex-end; margin:0">
            <input type="hidden" name="userId" value="" />
            <div class="usersFieldRow" style="min-width:220px">
              <label>Nueva contraseña</label>
              <input name="newPassword" placeholder="••••••••" minlength="4" required />
            </div>
            <button class="btn2 btnOk" type="submit">Resetear contraseña</button>
          </form>

          <form method="POST" action="/admin/users/delete" id="userDeleteForm" style="margin:0" onsubmit="return confirm('¿Eliminar este usuario?')">
            <input type="hidden" name="userId" value="" />
            <button class="btn2 btnDanger" type="submit" id="userDeleteBtn">Eliminar usuario</button>
          </form>
        </div>
      </div>
    </div>

    <script>
    (function(){
      const ACCESS_PAGES = [
        { key: "support", title: "Extensión de tareas WhatsApp" },
        { key: "admin", title: "Conversaciones" },
         { key: "followup", title: "Seguimiento" },
          { key: "bot_test", title: "Pruebas Bot" },
        { key: "inbox", title: "WhatsApp" },
         { key: "fleteros", title: "Viajes Fleteros" },
        { key: "productos", title: "Productos" },
        { key: "resto", title: "Restaurante" },
        { key: "horarios", title: "Horarios" },
        { key: "comportamiento", title: "Comportamiento" },
        { key: "leads", title: "Leads" },
        { key: "wweb", title: "Sesiones WhatsApp Web" },
        { key: "canales", title: "Canales" },
        { key: "client_access", title: "Clientes habilitados" },
        { key: "telegram", title: "Sesiones Telegram" },
        { key: "users", title: "Sesiones de usuarios" },
        { key: "tenant_config", title: "Dominio Config" },
        { key: "order_config", title: "Reglas de Pedidos" },
         { key: "web_access", title: "Ingresos Web" },
          { key: "token_control", title: "Control de Tokens" },
  { key: "help_stats", title: "Estadísticas de Ayuda" },
        { key: "notifications", title: "Notificaciones App" },
        { key: "queue_kiosk", title: "Emisión de turnos" },
        { key: "queue_attention", title: "Atención del turnero" },
        { key: "queue_display", title: "Pantalla de llamados" },
        { key: "queue_stats", title: "Estadísticas del turnero" },
      ];
      const IS_SUPER = ${isSuper ? "true" : "false"};
      ACCESS_PAGES.push({ key: 'monetization', title: 'Monetización' });
      const USERS = ${JSON.stringify(userItems).replace(/</g, '\\u003c')};
      const ROLE_OPTIONS_SUPER = ["user", "admin", "superadmin"];
      const ROLE_OPTIONS_ADMIN = ["user", "admin"];

      const createModal = document.getElementById("userCreateModal");
      const editModal = document.getElementById("userEditModal");
      const createForm = document.getElementById("userCreateForm");
      const editForm = document.getElementById("userEditForm");
      const resetForm = document.getElementById("userResetForm");
      const deleteForm = document.getElementById("userDeleteForm");
      const createBtn = document.getElementById("usersBtnCreate");
      const editTitle = document.getElementById("userEditTitle");
      const editMeta = document.getElementById("userEditMeta");
      const editHint = document.getElementById("userEditHint");
      const editUsername = editForm.querySelector("[data-user-edit-username]");
      const editTenantInput = editForm.querySelector('input[name="tenantId"]');
      const editRoleSelect = editForm.querySelector('[data-edit-roles]');
      const editLockInput = editForm.querySelector('input[name="isLocked"]');
      const editDefaultPage = editForm.querySelector('[data-default-page="edit"]');
      const editPermGrid = editForm.querySelector('[data-permissions-grid="edit"]');
      const editSubmit = document.getElementById("userEditSubmit");
      const deleteBtn = document.getElementById("userDeleteBtn");

      function esc(str){
        return String(str == null ? "" : str)
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;")
          .replace(/'/g, "&#039;");
      }

      function openModal(which){
        const modal = which === "edit" ? editModal : createModal;
        if (!modal) return;
        // Keep the dialog outside layout stacking contexts and above navigation.
        document.body.appendChild(modal);
        document.body.classList.remove("drawerOpen");
        modal.hidden = false;
        document.body.classList.add("usersModalOpen");
        const firstInput = modal.querySelector('input:not([type="hidden"]):not([disabled])');
        if (firstInput) firstInput.focus();
      }

      function closeModal(which){
        const modal = which === "edit" ? editModal : createModal;
        if (!modal) return;
        modal.hidden = true;
        if ((createModal && !createModal.hidden) || (editModal && !editModal.hidden)) return;
        document.body.classList.remove("usersModalOpen");
      }

      function installCloseHandlers(modalName){
        document.querySelectorAll('[data-users-close="' + modalName + '"]').forEach((el) => {
          el.addEventListener("click", () => closeModal(modalName));
        });
      }

      function getRoleOptions(){
        return IS_SUPER ? ROLE_OPTIONS_SUPER : ROLE_OPTIONS_ADMIN;
      }

      function getEditablePages(){
        return ACCESS_PAGES.filter((page) => IS_SUPER ? true : page.key !== "users");
      }

      function buildDefaultPageOptions(allowedKeys, selectedHref, tenantId){
        const items = [{ key: "home", title: "Inicio", href: "/app" }];
        if (allowedKeys.includes("admin")) items.push({ key: "admin", title: "Conversaciones", href: "/ui/admin" });
        if (allowedKeys.includes("followup")) items.push({ key: "followup", title: "Seguimiento", href: "/ui/followup" });
        if (allowedKeys.includes("bot_test")) items.push({ key: "bot_test", title: "Pruebas Bot", href: "/ui/bot_test" });
        if (allowedKeys.includes("fleteros")) items.push({ key: "fleteros", title: "Viajes Fleteros", href: "/admin/fleteros/viajes" });
        if (allowedKeys.includes("productos")) items.push({ key: "productos", title: "Productos", href: "/ui/productos" });
        if (allowedKeys.includes("resto")) items.push({ key: "resto", title: "Restaurante", href: "/ui/resto" });
        if (allowedKeys.includes("horarios")) items.push({ key: "horarios", title: "Horarios", href: "/ui/horarios" });
        if (allowedKeys.includes("comportamiento")) items.push({ key: "comportamiento", title: "Comportamiento", href: "/ui/comportamiento" });
        if (allowedKeys.includes("leads")) items.push({ key: "leads", title: "Leads", href: "/admin/leads" });
        if (allowedKeys.includes("wweb") || allowedKeys.includes("support")) items.push({ key: "wweb", title: "Sesiones WhatsApp Web", href: "/admin/wweb" });
        if (allowedKeys.includes("canales")) items.push({ key: "canales", title: "Canales", href: "/ui/canales" });
        if (allowedKeys.includes("client_access")) items.push({ key: "client_access", title: "Clientes habilitados", href: "/ui/client_access" });
        if (allowedKeys.includes("telegram")) items.push({ key: "telegram", title: "Sesiones Telegram", href: "/ui/telegram" });
        if (allowedKeys.includes("users")) items.push({ key: "users", title: "Sesiones de usuarios", href: "/admin/users" });
        if (allowedKeys.includes("tenant_config")) items.push({ key: "tenant_config", title: "Dominio Config", href: "/ui/tenant_config" });
        if (allowedKeys.includes("order_config")) items.push({ key: "order_config", title: "Reglas de Pedidos", href: "/ui/order_config" });
        if (allowedKeys.includes("web_access")) items.push({ key: "web_access", title: "Ingresos Web", href: "/ui/web_access" });
        if (allowedKeys.includes("token_control")) items.push({ key: "token_control", title: "Control de Tokens", href: "/ui/token_control" });
        if (allowedKeys.includes("help_stats")) items.push({ key: "help_stats", title: "Estadísticas de Ayuda", href: "/ui/help_stats" });
        if (allowedKeys.includes("notifications")) items.push({ key: "notifications", title: "Notificaciones App", href: "/ui/notificaciones-app" });
        const queueTenant = encodeURIComponent(String(tenantId || "").trim());
        if (queueTenant && allowedKeys.includes("queue_kiosk")) items.push({ key: "queue_kiosk", title: "Emisión de turnos", href: "/customer-app/" + queueTenant + "/kiosk" });
        if (queueTenant && allowedKeys.includes("queue_attention")) items.push({ key: "queue_attention", title: "Atención", href: "/ui/turnero/" + queueTenant });
        if (queueTenant && allowedKeys.includes("queue_display")) items.push({ key: "queue_display", title: "Pantalla de llamados", href: "/customer-app/" + queueTenant + "/display" });
        if (queueTenant && allowedKeys.includes("queue_stats")) items.push({ key: "queue_stats", title: "Estadísticas", href: "/ui/turnero/" + queueTenant + "/estadisticas" });

        const desired = items.some((it) => it.href === selectedHref) ? selectedHref : "/app";
        return {
          selected: desired,
          html: items.map((it) => '<option value="' + esc(it.href) + '"' + (it.href === desired ? ' selected' : '') + '>' + esc(it.title) + '</option>').join("")
        };
      }

      function getCheckedValues(scope){
        return Array.from(scope.querySelectorAll('input[name="allowedPages"]:checked')).map((el) => String(el.value || ""));
      }

      function syncDefaultPageSelect(scope, selectedHref){
        const select = scope.querySelector('[data-default-page]');
        if (!select) return;
        const allowed = getCheckedValues(scope);
        const tenantInput = scope.querySelector('[name="tenantId"]');
        const built = buildDefaultPageOptions(allowed, selectedHref || select.value || "/app", tenantInput ? tenantInput.value : "");
        select.innerHTML = built.html;
        select.value = built.selected;
      }

      function installPermissionSync(scope){
        scope.querySelectorAll('input[name="allowedPages"]').forEach((el) => {
          el.addEventListener("change", () => syncDefaultPageSelect(scope));
        });
      }

      function buildPermissionCheckboxes(gridEl, values, disabled){
        const checkedSet = new Set(Array.isArray(values) ? values : []);
        gridEl.innerHTML = getEditablePages().map((page) => {
          const checked = checkedSet.has(page.key) ? 'checked' : '';
          const dis = disabled ? 'disabled' : '';
          return '<label class="small usersPermTag">' +
            '<input type="checkbox" name="allowedPages" value="' + esc(page.key) + '" ' + checked + ' ' + dis + '/>' +
            '<span>' + esc(page.key === "users" ? "Usuarios" : page.title) + '</span>' +
          '</label>';
        }).join("");
      }

      function setupCreateModal(){
        installPermissionSync(createForm);
        const tenantInput = createForm.querySelector('[name="tenantId"]');
        tenantInput && tenantInput.addEventListener('input', () => syncDefaultPageSelect(createForm));
        syncDefaultPageSelect(createForm, "/app");
      }

      function fillEditRoleOptions(roleValue){
        editRoleSelect.innerHTML = getRoleOptions().map((role) => '<label><input type="radio" name="role" value="' + esc(role) + '"' + (role === roleValue ? ' checked' : '') + '>' + esc(role) + '</label>').join("");
      }

      function populateEditModal(userData){
        if (!userData) return;
        editForm.querySelector('input[name="userId"]').value = userData.id;
        resetForm.querySelector('input[name="userId"]').value = userData.id;
        deleteForm.querySelector('input[name="userId"]').value = userData.id;
        editTitle.textContent = 'Editar usuario: ' + (userData.username || '');
        editMeta.textContent = 'Dominio: ' + (userData.tenantId || '-') + ' · Rol: ' + (userData.role || '-') + (userData.updatedAt ? ' · Actualizado: ' + userData.updatedAt : '');
        editUsername.value = userData.username || '';
        editTenantInput.value = userData.tenantId || '';
        editTenantInput.oninput = () => syncDefaultPageSelect(editForm);
        fillEditRoleOptions(userData.role || 'user');

        const selfLocked = !!userData.isSelf;
        buildPermissionCheckboxes(editPermGrid, userData.currentPages || [], selfLocked && !IS_SUPER);
        installPermissionSync(editForm);
        syncDefaultPageSelect(editForm, userData.defaultPage || '/app');

        if (editLockInput) {
          editLockInput.checked = !!userData.locked;
          editLockInput.disabled = !userData.canEditLock;
        }
        editTenantInput.readOnly = selfLocked || !userData.canEditTenant;
        editRoleSelect.disabled = selfLocked || !userData.canEditRole;
        editSubmit.disabled = selfLocked && !IS_SUPER;
        deleteBtn.disabled = selfLocked;
        resetForm.querySelector('input[name="newPassword"]').value = '';

        if (selfLocked) {
          editHint.textContent = IS_SUPER
            ? 'Elegí las pantallas visibles en tu menú. Esto no quita permisos de superadmin: las pantallas ocultas siguen accesibles por URL. Inicio siempre queda visible; podés volver a /admin/users para cambiar esta selección. Tu rol, dominio y bloqueo no se modifican.'
            : 'No se permite cambiar tu propio rol, dominio, bloqueo ni accesos desde esta pantalla. Podés resetear tu contraseña abajo.';
        } else {
          editHint.innerHTML = 'Elegí las pantallas y la ventana de inicio. Para superadmin, las casillas sólo ocultan opciones del menú; no restringen permisos ni acceso por URL.';
        }
      }

      createBtn && createBtn.addEventListener('click', () => openModal('create'));
      document.querySelectorAll('[data-user-edit]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = String(btn.getAttribute('data-user-edit') || '');
          const userData = USERS.find((u) => String(u.id) === id);
          populateEditModal(userData || null);
          openModal('edit');
        });
      });

      installCloseHandlers('create');
      installCloseHandlers('edit');
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          closeModal('create');
          closeModal('edit');
        }
      });
      setupCreateModal();
    })();
    </script>
    `,
  });
}


function wwebSessionsAdminPage({ user, deviceCode = '' }) {
  const code = /^[A-F0-9]{12}$/.test(String(deviceCode)) ? String(deviceCode) : '';
  const personal = hasAccess(user, 'support') ? `
    <button class="btn2" type="button" id="personalQrOpen">Escanear mi QR</button>
    <dialog id="personalQrDialog" aria-label="QR de mi usuario" style="width:min(900px,90vw);max-height:90vh;padding:18px;border:1px solid #cbd5e1;border-radius:12px;background:#fff;color:#19344b">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:16px">
        <strong>WhatsApp de ${htmlEscape(user.username || '')}</strong>
        <button class="btn2" type="button" id="personalQrClose" autofocus>Cerrar</button>
      </div>
      <iframe id="personalQrFrame" title="Vincular mi PC y WhatsApp" data-src="/admin/support?embed=1&amp;view=connection${code ? '&amp;device=' + code : ''}" style="display:block;width:100%;height:70vh;border:0;margin-top:12px"></iframe>
    </dialog>
    <script>
      (function(){
        var dialog = document.getElementById('personalQrDialog');
        var frame = document.getElementById('personalQrFrame');
        function openPersonalQr(){ frame.src = frame.getAttribute('data-src'); dialog.showModal(); }
        document.getElementById('personalQrOpen').onclick = openPersonalQr;
        document.getElementById('personalQrClose').onclick = function(){ dialog.close(); };
        dialog.addEventListener('close', function(){ frame.removeAttribute('src'); });
      })();
    </script>` : '';
  if (!hasAccess(user, 'wweb')) return appShell({ title: 'Sesiones WhatsApp Web · Asisto', user, active: 'wweb', main: '<h2>Sesiones WhatsApp Web</h2>' + personal });
  const role = String(user?.role || "").toLowerCase();
  const isSuper = role === "superadmin";
  const canViewStats = role === "admin" || role === "superadmin";
  return appShell({
    title: "Sesiones WhatsApp Web · Asisto",
    user,
    active: "wweb",
    main: `
    <div class="app appWide">
      <div class="toolbar">
        <div>
          <h2 style="margin:0 0 6px">Sesiones WhatsApp Web</h2>
                  <div class="small">Acciones: <strong>Reiniciar</strong> reinicia app_asisto_ws completo en la PC dueña y todas sus sesiones WhatsApp. <strong>Pausar/Reanudar</strong> afecta sólo esa sesión y no cierra WhatsApp. <strong>Borrar autenticación</strong> fuerza pedir QR nuevamente.</div>
       <div class="toolbarActions">
          <button class="btn2" type="button" onclick="window.__wwebReload && window.__wwebReload()">Actualizar</button>
          ${personal}
          <span id="wwebStatus" class="small" style="opacity:.85"></span>
          <a class="btn2" href="/app" style="text-decoration:none">Volver</a>
        </div>
      </div>

      <div class="wwebFilters">
        <div class="wwebFilterItem wwebFilterItem--search">
          <label class="small" for="wwebSearch">Buscar sesión</label>
          <input class="inp" id="wwebSearch" type="search" placeholder="Dominio, número, host o holder"/>
        </div>
        <div class="wwebFilterItem">
          <label class="small" for="wwebStateFilter">Estado</label>
          <select class="inp" id="wwebStateFilter">
            <option value="all">Todos</option>
            <option value="active">Activas</option>
            <option value="inactive">Inactivas</option>
            <option value="starting">starting</option>
            <option value="qr">qr</option>
            <option value="authenticated">authenticated</option>
            <option value="online">online</option>
            <option value="disconnected">disconnected</option>
            <option value="offline">offline</option>
            <option value="auth_failure">auth_failure</option>
            <option value="disabled">disabled</option>
          </select>
        </div>
      </div>

      <div id="wwebMsg" class="small" style="margin-top:10px"></div>

      <div class="card" style="margin-top:14px">
        <div class="tableWrap" id="wwebTableWrap">
          <table class="table wwebTable">
            <thead>
              <tr>
                <th>Sesión</th>
                <th>Estado</th>
                <th>Dueño</th>
                <th>Tiempos</th>
                <th>Política</th>
                <th>${isSuper ? 'Permisos' : 'Métricas'}</th>
                <th style="width:230px">Acciones</th>
              </tr>
            </thead>
            <tbody id="wwebBody">
              <tr><td colspan="9" class="small">Cargando…</td></tr>
            </tbody>
          </table>
        </div>
      </div>
      <!-- Modal QR (se actualiza solo mientras está abierto) -->
      <div class="modal" id="qrModal" hidden>
       <div class="modalBackdrop" data-close="1"></div>
        <div class="modalCard" role="dialog" aria-modal="true" aria-label="QR WhatsApp">
          <div class="modalHeader">
            <div>
              <div id="qrTitle" style="font-weight:800">QR</div>
              <div id="qrSub" class="small" style="opacity:.85"></div>
            </div>
            <button id="qrClose" class="btn2" type="button">Cerrar</button>
          </div>
          <div id="qrMeta" class="small" style="margin:10px 0"></div>
          <div class="qrWrap">
            <div id="qrEmpty" class="small" style="padding:12px; opacity:.85">Esperando QR…</div>
            <img id="qrImg" alt="QR WhatsApp" />
          </div>
          <div class="small" style="margin-top:10px; opacity:.85">
            Tip: si el QR vence, este panel lo actualiza automáticamente.
          </div>
        </div>
      </div>

      <div class="modal" id="statsModal" hidden>
        <div class="modalBackdrop" data-stats-close="1"></div>
        <div class="modalCard statsModalCard" role="dialog" aria-modal="true" aria-label="Estadísticas WhatsApp">
          <div class="modalHeader">
            <div>
              <div id="statsTitle" style="font-weight:800">Estadísticas</div>
              <div id="statsSub" class="small" style="opacity:.85"></div>
            </div>
            <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap">
              <label class="small">Desde <input type="date" id="statsFrom"/></label>
              <label class="small">Hasta <input type="date" id="statsTo"/></label>
              <button id="statsApply" class="btn2" type="button">Ver</button>
              <button id="statsClose" class="btn2" type="button">Cerrar</button>
            </div>
          </div>
          <div id="statsMeta" class="small" style="margin:10px 0"></div>
          <div id="statsCards" class="statsCards"></div>
          <div class="card" style="margin-top:12px; padding:10px 12px">
            <div class="statsSectionHeader">
              <div>
                <div class="cellMain">Contactos del rango</div>
                <div class="small" id="statsContactsCount">0 contactos con envíos por API</div>
              </div>
              <div class="statsTableTools">
                <input class="inp statsSearch" id="statsContactsSearch" type="search" placeholder="Buscar teléfono" />
                <select class="inp statsPageSize" id="statsContactsPageSize" aria-label="Filas por página">
                  <option value="25">25 filas</option><option value="50">50 filas</option><option value="100">100 filas</option>
                </select>
              </div>
            </div>
            <div class="tableWrap statsTableWrap">
              <table class="table statsTable">
                <thead>
                  <tr>
                    <th>Teléfono</th>
                    ${isSuper ? `<th>Entrada</th>` : ``}
                    <th>Enviados por Asisto</th>
                    ${isSuper ? `<th>Salida manual</th><th>Sin identificar</th><th>Total</th>` : ``}
                    <th>Último envío Asisto</th>
                  </tr>
                </thead>
                <tbody id="statsContactsBody">
                  <tr><td colspan="${isSuper ? 7 : 3}" class="small">Sin datos.</td></tr>
                </tbody>
              </table>
            </div>
            <div class="statsPager"><button class="btn2" id="statsContactsPrev" type="button">Anterior</button><span class="small" id="statsContactsPage"></span><button class="btn2" id="statsContactsNext" type="button">Siguiente</button></div>
          </div>
          <div class="card" style="margin-top:12px; padding:10px 12px" ${isSuper ? '' : 'hidden'}>
            <div class="statsSectionHeader">
              <div>
                <div class="cellMain">Permisos y exclusiones del rango</div>
                <div class="small" id="statsPermissionsCount">0 registros</div>
              </div>
              <div class="statsTableTools">
                <input class="inp statsSearch" id="statsPermissionsSearch" type="search" placeholder="Buscar teléfono, estado o motivo" />
                <select class="inp statsPageSize" id="statsPermissionsPageSize" aria-label="Filas por página">
                  <option value="25">25 filas</option><option value="50">50 filas</option><option value="100">100 filas</option>
                </select>
              </div>
            </div>
            <div class="tableWrap statsTableWrap">
              <table class="table statsTable">
                <thead><tr><th>Teléfono</th><th>Estado</th><th>Motivo</th><th>Solicitud</th><th>Respuesta</th></tr></thead>
                <tbody id="statsPermissionsBody"><tr><td colspan="5" class="small">Sin datos.</td></tr></tbody>
              </table>
            </div>
            <div class="statsPager"><button class="btn2" id="statsPermissionsPrev" type="button">Anterior</button><span class="small" id="statsPermissionsPage"></span><button class="btn2" id="statsPermissionsNext" type="button">Siguiente</button></div>
          </div>
        </div>
      </div>

    </div>



    <script>
    (function(){
      var IS_SUPER = ${isSuper ? "true" : "false"};
      var CAN_VIEW_STATS = ${canViewStats ? "true" : "false"};
      var body = document.getElementById('wwebBody');
      var msg = document.getElementById('wwebMsg');
      var statusEl = document.getElementById('wwebStatus');
      var tableWrap = document.getElementById('wwebTableWrap');
      var searchEl = document.getElementById('wwebSearch');
      var stateFilterEl = document.getElementById('wwebStateFilter');
      var inflight = false;
      var lastHtml = null;
      var lastLocksData = [];
      var lastNowMs = Date.now();


      // ===== Modal QR =====
      var qrModal = document.getElementById('qrModal');
      var qrTitle = document.getElementById('qrTitle');
      var qrSub = document.getElementById('qrSub');
      var qrMeta = document.getElementById('qrMeta');
      var qrImg = document.getElementById('qrImg');
      var qrEmpty = document.getElementById('qrEmpty');
      var qrClose = document.getElementById('qrClose');
      var qrLockId = null;
      var qrTimer = null;
      var lastQrSrc = null;

      function qrSetOpen(open){
        if(!qrModal) return;
        if(open){ qrModal.hidden = false; document.body.classList.add('modalOpen'); }
        else { qrModal.hidden = true; document.body.classList.remove('modalOpen'); }
      }

      function closeQr(){
       qrLockId = null;
        lastQrSrc = null;
        if(qrTimer){ try { clearInterval(qrTimer); } catch(e) {} qrTimer = null; }
        if(qrImg){ try { qrImg.removeAttribute('src'); qrImg.style.display = 'none'; } catch(e) {} }
        if(qrEmpty){ qrEmpty.style.display = 'block'; qrEmpty.textContent = 'Esperando QR…'; }
        qrSetOpen(false);
      }

      function renderQrMeta(lock){
        var parts = [];
        if(lock.state) parts.push('estado: ' + lock.state);
        if(lock.host) parts.push('host: ' + lock.host);
        if(lock.holderId) parts.push('holder: ' + lock.holderId);
        if(lock.lastSeenAt) parts.push('heartbeat: ' + fmtDate(lock.lastSeenAt));
        if(lock.lastQrAt) parts.push('qrAt: ' + lock.lastQrAt);
       return parts.join(' · ');
      }

      function fetchQrOnce(){
        if(!qrLockId) return;
        return api('/api/wweb/qr?lockId=' + encodeURIComponent(qrLockId), { method:'GET' })
          .then(function(data){
            var lock = data && data.lock ? data.lock : null;
            if(!lock) return;
            if(qrMeta) qrMeta.textContent = renderQrMeta(lock);

            var src = lock.lastQrDataUrl;
            if(src && src !== lastQrSrc){
              lastQrSrc = src;
              if(qrImg){ qrImg.src = src; qrImg.style.display = 'block'; }
              if(qrEmpty){ qrEmpty.style.display = 'none'; }
            }
            if(!src){
              if(qrImg) qrImg.style.display = 'none';
              if(qrEmpty){
                qrEmpty.style.display = 'block';
                qrEmpty.textContent = (String(lock.state||'') === 'qr')
                  ? 'Esperando QR…'
                  : 'La sesión no está en modo QR (o todavía no generó QR).';
              }
            }
          })
          .catch(function(e){
            if(qrImg) qrImg.style.display = 'none';
            if(qrEmpty){
              qrEmpty.style.display = 'block';
              qrEmpty.textContent = 'Error leyendo QR: ' + (e.message || e);
            }
          });
      }

      function openQr(lockId, tenantId, numero){
        closeAllMenus();
        qrLockId = String(lockId || '');
        lastQrSrc = null;
        if(qrTitle) qrTitle.textContent = 'QR · ' + (numero || '-');
        if(qrSub) qrSub.textContent = 'dominio: ' + (tenantId || '-') + ' · lock: ' + qrLockId;
        if(qrMeta) qrMeta.textContent = '';
        if(qrImg){ qrImg.removeAttribute('src'); qrImg.style.display = 'none'; }
        if(qrEmpty){ qrEmpty.style.display = 'block'; qrEmpty.textContent = 'Esperando QR…'; }

        qrSetOpen(true);
        fetchQrOnce();
        if(qrTimer){ try { clearInterval(qrTimer); } catch(e) {} }
        qrTimer = setInterval(fetchQrOnce, 1200);
      }

      if(qrClose) qrClose.addEventListener('click', closeQr);
      if(qrModal) qrModal.addEventListener('click', function(ev){
        var t = ev && ev.target;
        if(t && t.getAttribute && t.getAttribute('data-close')) closeQr();
      });
      document.addEventListener('keydown', function(ev){
        if(ev && ev.key === 'Escape') closeQr();
      });
 



      // ===== Modal Estadísticas =====
      var statsModal = document.getElementById('statsModal');
      var statsTitle = document.getElementById('statsTitle');
      var statsSub = document.getElementById('statsSub');
      var statsMeta = document.getElementById('statsMeta');
      var statsCards = document.getElementById('statsCards');
      var statsFrom = document.getElementById('statsFrom');
      var statsTo = document.getElementById('statsTo');
      var statsApply = document.getElementById('statsApply');
      var statsClose = document.getElementById('statsClose');
      var statsContactsBody = document.getElementById('statsContactsBody');
      var statsPermissionsBody = document.getElementById('statsPermissionsBody');
      var statsContactsSearch = document.getElementById('statsContactsSearch');
      var statsPermissionsSearch = document.getElementById('statsPermissionsSearch');
      var statsContactsPageSize = document.getElementById('statsContactsPageSize');
      var statsPermissionsPageSize = document.getElementById('statsPermissionsPageSize');
      var statsContactsCount = document.getElementById('statsContactsCount');
      var statsPermissionsCount = document.getElementById('statsPermissionsCount');
      var statsContactsPageLabel = document.getElementById('statsContactsPage');
      var statsPermissionsPageLabel = document.getElementById('statsPermissionsPage');
      var statsContactsPrev = document.getElementById('statsContactsPrev');
      var statsContactsNext = document.getElementById('statsContactsNext');
      var statsPermissionsPrev = document.getElementById('statsPermissionsPrev');
      var statsPermissionsNext = document.getElementById('statsPermissionsNext');
      var statsTenant = '';
      var statsNumero = '';
      var statsContactsRows = [];
      var statsPermissionsRows = [];
      var statsContactsPageIndex = 1;
      var statsPermissionsPageIndex = 1;

      function statsSetOpen(open){
        if(!statsModal) return;
        if(open){ statsModal.hidden = false; document.body.classList.add('modalOpen'); }
        else { statsModal.hidden = true; document.body.classList.remove('modalOpen'); }
      }
      function closeStats(){ statsSetOpen(false); }
      function toYmd(d){
        try {
          var y = d.getFullYear();
          var m = String(d.getMonth()+1).padStart(2,'0');
          var day = String(d.getDate()).padStart(2,'0');
          return y + '-' + m + '-' + day;
        } catch(e){ return ''; }
      }
      function fmtDurationMs(ms){
        var n = Number(ms);
        if(!isFinite(n) || n < 0) return '-';
        var mins = Math.floor(n/60000);
        var d = Math.floor(mins/1440);
        var h = Math.floor((mins%1440)/60);
        var m = mins%60;
        var parts = [];
        if(d) parts.push(d + 'd');
        if(h || d) parts.push(h + 'h');
        parts.push(m + 'm');
        return parts.join(' ');
      }
      function statsCard(label, value, sub){
        return '<div class="statsMiniCard">'
          + '<div class="small" style="opacity:.8; color:#475467">' + escapeHtml(label) + '</div>'
          + '<div class="cellMain" style="font-size:22px; margin-top:4px; color:#0f172a; font-weight:800">' + escapeHtml(value) + '</div>'
          + (sub ? ('<div class="small" style="margin-top:4px; color:#475467">' + escapeHtml(sub) + '</div>') : '')
          + '</div>';
      }
      function statsContains(value, query){
        return String(value == null ? '' : value).toLowerCase().indexOf(query) >= 0;
      }
      function statsPage(rows, query, size, page){
        var q = String(query || '').trim().toLowerCase();
        var filtered = !q ? rows : rows.filter(function(row){
          return Object.keys(row || {}).some(function(key){ return statsContains(row[key], q); });
        });
        var pageSize = Math.max(1, Number(size) || 25);
        var pages = Math.max(1, Math.ceil(filtered.length / pageSize));
        var current = Math.max(1, Math.min(Number(page) || 1, pages));
        return { rows:filtered.slice((current-1)*pageSize, current*pageSize), total:filtered.length, pages:pages, page:current };
      }
      function renderStatsContacts(){
        var result = statsPage(statsContactsRows, statsContactsSearch && statsContactsSearch.value, statsContactsPageSize && statsContactsPageSize.value, statsContactsPageIndex);
        statsContactsPageIndex = result.page;
        if(statsContactsCount) statsContactsCount.textContent = result.total + ' contacto' + (result.total === 1 ? '' : 's') + ' con envíos por API';
        if(statsContactsPageLabel) statsContactsPageLabel.textContent = 'Página ' + result.page + ' de ' + result.pages;
        if(statsContactsPrev) statsContactsPrev.disabled = result.page <= 1;
        if(statsContactsNext) statsContactsNext.disabled = result.page >= result.pages;
        statsContactsBody.innerHTML = result.rows.length ? result.rows.map(function(c){
          if(!IS_SUPER) return '<tr><td class="mono">' + escapeHtml(c.contact || '-') + '</td><td>' + escapeHtml(String(c.outgoingAsisto || 0)) + '</td><td>' + escapeHtml(c.lastAsistoAt ? fmtDate(c.lastAsistoAt) : '-') + '</td></tr>';
          return '<tr>'
            + '<td class="mono">' + escapeHtml(c.contact || '-') + '</td>'
            + '<td>' + escapeHtml(String(c.incoming || 0)) + '</td>'
            + '<td>' + escapeHtml(String(c.outgoingAsisto || 0)) + '</td>'
            + '<td>' + escapeHtml(String(c.outgoingManual || 0)) + '</td>'
            + '<td>' + escapeHtml(String(c.outgoingUnknown || 0)) + '</td>'
            + '<td>' + escapeHtml(String(c.total || 0)) + '</td>'
            + '<td>' + escapeHtml(c.lastAsistoAt ? fmtDate(c.lastAsistoAt) : '-') + '</td>'
            + '</tr>';
        }).join('') : '<tr><td colspan="' + (IS_SUPER ? '7' : '3') + '" class="small">No hay contactos para este filtro.</td></tr>';
      }
      function renderStatsPermissions(){
        var result = statsPage(statsPermissionsRows, statsPermissionsSearch && statsPermissionsSearch.value, statsPermissionsPageSize && statsPermissionsPageSize.value, statsPermissionsPageIndex);
        statsPermissionsPageIndex = result.page;
        if(statsPermissionsCount) statsPermissionsCount.textContent = result.total + ' registro' + (result.total === 1 ? '' : 's');
        if(statsPermissionsPageLabel) statsPermissionsPageLabel.textContent = 'Página ' + result.page + ' de ' + result.pages;
        if(statsPermissionsPrev) statsPermissionsPrev.disabled = result.page <= 1;
        if(statsPermissionsNext) statsPermissionsNext.disabled = result.page >= result.pages;
        statsPermissionsBody.innerHTML = result.rows.length ? result.rows.map(function(p){
          return '<tr><td class="mono">'+escapeHtml(p.numero||'-')+'</td><td>'+escapeHtml(p.estado||'-')+'</td><td>'+escapeHtml(p.motivo||'-')+'</td><td>'+escapeHtml(p.pedidoAt?fmtDate(p.pedidoAt):'-')+'</td><td>'+escapeHtml(p.respuestaAt?fmtDate(p.respuestaAt):'-')+'</td></tr>';
        }).join('') : '<tr><td colspan="5" class="small">No hay permisos para este filtro.</td></tr>';
      }
      function renderStats(data){
        var summary = data && data.summary ? data.summary : {};
        var overall = data && data.overall ? data.overall : {};
        var contacts = Array.isArray(data && data.contacts) ? data.contacts : [];
        var permissionSummary = data && data.permissionSummary ? data.permissionSummary : {};
        var permissions = Array.isArray(data && data.permissions) ? data.permissions : [];
        statsMeta.textContent = 'Rango: ' + (data.from || '-') + ' a ' + (data.to || '-')
          + (IS_SUPER ? (' · Último mensaje global: ' + (overall.lastMessageAt ? fmtDate(overall.lastMessageAt) : '-')) : '');
        statsCards.innerHTML = IS_SUPER ? (''
          + statsCard('Mensajes entrada', String(summary.incoming || 0))
          + statsCard('Enviados por Asisto', String(summary.outgoingAsisto || 0), 'Confirmados por el registro de envíos de Asisto')
          + statsCard('Enviados manualmente', String(summary.outgoingManual || 0), 'Escritos desde WhatsApp por una persona')
          + statsCard('Sin identificar', String(summary.outgoingUnknown || 0), 'Historial sin evidencia suficiente del origen')
          + statsCard('Mensajes salida', String(summary.outgoing || 0), 'Total de salidas')
          + statsCard('Mensajes totales', String(summary.total || 0))
          + statsCard('Contactos', String(summary.contacts || 0))
          + statsCard('Último mensaje del rango', summary.lastAt ? fmtDate(summary.lastAt) : '-')
          + statsCard('Inactividad actual', overall.inactivityLabel || fmtDurationMs(overall.inactivityMs || 0)))
          : statsCard('Enviados por Asisto', String(summary.outgoingAsisto || 0), 'Envíos generados por API o funciones de Asisto');
        if(IS_SUPER) statsCards.innerHTML += ''
          + statsCard('Permisos solicitados', String(permissionSummary.solicitados || 0))
          + statsCard('OK', String(permissionSummary.ok || 0))
          + statsCard('BAJA', String(permissionSummary.baja || 0))
          + statsCard('Ignorados', String(permissionSummary.ignorados || 0))
          + statsCard('Fallos', String(permissionSummary.fallos || 0))
          + statsCard('Bloqueados/excluidos', String(permissionSummary.bloqueados || 0));

        // La tabla es operativa: muestra sólo destinatarios con envíos
        // confirmados por la API de Asisto. El backend conserva contacts
        // completo y summary.contacts continúa contando todas las personas
        // que interactuaron para no perder información estadística.
        statsContactsRows = contacts.filter(function(contact){
          return Number(contact && contact.outgoingAsisto || 0) > 0;
        }).sort(function(a,b){ return Date.parse(b && b.lastAsistoAt || 0) - Date.parse(a && a.lastAsistoAt || 0); });
        statsPermissionsRows = permissions;
        statsContactsPageIndex = 1;
        statsPermissionsPageIndex = 1;
        renderStatsContacts();
        renderStatsPermissions();
      }
      function loadStats(){
        if(!statsTenant || !statsNumero) return;
        statsMeta.textContent = 'Cargando…';
        statsCards.innerHTML = '';
        statsContactsBody.innerHTML = '<tr><td colspan="' + (IS_SUPER ? '7' : '3') + '" class="small">Cargando…</td></tr>';
        statsPermissionsBody.innerHTML = '<tr><td colspan="5" class="small">Cargando…</td></tr>';
        return api('/api/wweb/stats?tenantId=' + encodeURIComponent(statsTenant) + '&numero=' + encodeURIComponent(statsNumero)
          + '&from=' + encodeURIComponent(statsFrom.value || '') + '&to=' + encodeURIComponent(statsTo.value || ''), { method:'GET' })
          .then(renderStats)
          .catch(function(e){
            statsMeta.textContent = 'Error: ' + (e.message || e);
            statsContactsBody.innerHTML = '<tr><td colspan="' + (IS_SUPER ? '7' : '3') + '" class="small">Error cargando estadísticas.</td></tr>';
          });
      }
      function openStats(tenant, numero){
        closeAllMenus();
        statsTenant = String(tenant || '');
        statsNumero = String(numero || '');
        var today = toYmd(new Date());
        if(statsTitle) statsTitle.textContent = 'Estadísticas · ' + statsNumero;
        if(statsSub) statsSub.textContent = 'dominio: ' + statsTenant;
        if(statsFrom && !statsFrom.value) statsFrom.value = today;
        if(statsTo && !statsTo.value) statsTo.value = today;
        if(statsFrom && !statsFrom.value) statsFrom.value = today;
        if(statsTo && !statsTo.value) statsTo.value = statsFrom.value || today;
        statsSetOpen(true);
        loadStats();
      }
      if(statsApply) statsApply.addEventListener('click', loadStats);
      if(statsClose) statsClose.addEventListener('click', closeStats);
      if(statsContactsSearch) statsContactsSearch.addEventListener('input', function(){ statsContactsPageIndex = 1; renderStatsContacts(); });
      if(statsPermissionsSearch) statsPermissionsSearch.addEventListener('input', function(){ statsPermissionsPageIndex = 1; renderStatsPermissions(); });
      if(statsContactsPageSize) statsContactsPageSize.addEventListener('change', function(){ statsContactsPageIndex = 1; renderStatsContacts(); });
      if(statsPermissionsPageSize) statsPermissionsPageSize.addEventListener('change', function(){ statsPermissionsPageIndex = 1; renderStatsPermissions(); });
      if(statsContactsPrev) statsContactsPrev.addEventListener('click', function(){ statsContactsPageIndex = Math.max(1, statsContactsPageIndex-1); renderStatsContacts(); });
      if(statsContactsNext) statsContactsNext.addEventListener('click', function(){ statsContactsPageIndex++; renderStatsContacts(); });
      if(statsPermissionsPrev) statsPermissionsPrev.addEventListener('click', function(){ statsPermissionsPageIndex = Math.max(1, statsPermissionsPageIndex-1); renderStatsPermissions(); });
      if(statsPermissionsNext) statsPermissionsNext.addEventListener('click', function(){ statsPermissionsPageIndex++; renderStatsPermissions(); });
      if(statsModal) statsModal.addEventListener('click', function(ev){
        var t = ev && ev.target;
        if(t && t.getAttribute && t.getAttribute('data-stats-close')) closeStats();
      });

      function fmtDate(v){
        if(!v) return "";
        try { return new Date(v).toLocaleString(); } catch (e) { return String(v); }
      }

      function escapeHtml(s){
        return String(s == null ? "" : s)
          .replace(/&/g,"&amp;")
          .replace(/</g,"&lt;")
          .replace(/>/g,"&gt;")
          .replace(/"/g,"&quot;")
          .replace(/'/g,"&#39;");
      }

      function api(path, opts){
        opts = opts || {};
        opts.headers = Object.assign({ "Content-Type":"application/json" }, (opts.headers||{}));
        return fetch(path, opts).then(function(r){
          return r.text().then(function(t){
            var data = null;
            try { data = t ? JSON.parse(t) : null; } catch(e) {}
            if(!r.ok){
              var err = (data && (data.error || data.message)) ? (data.error || data.message) : ("HTTP " + r.status);
              throw new Error(err);
            }
            return data || {};
          });
        });
      }

      function renderRow(lock, nowMs){
        var last = lock.lastSeenAt ? new Date(lock.lastSeenAt).getTime() : 0;
        var ageSec = last ? Math.round((nowMs - last)/1000) : null;
        var active = last && (nowMs - last) <= 30000; // 30s

        var stateBadge = active
          ? '<span class="badge badgeOk">Activa</span>'
          : '<span class="badge badgeWarn">Inactiva</span>';

          var st = String(lock.state || "").trim();
        var isDesktopSupport = String(lock.source || '') === 'support-desktop';

        var tenantId = String(lock.tenantId || "");
        var numero = String(lock.numero || lock.number || "");
        var host = String(lock.host || lock.hostname || "");

        var pol = lock.policy || {};
        var mode = String(pol.mode || "any");
        var pinnedHost = String(pol.pinnedHost || "");
        var blockedHosts = Array.isArray(pol.blockedHosts) ? pol.blockedHosts.map(function(x){ return String(x); }) : [];
        var isHostBlocked = host && blockedHosts.indexOf(host) >= 0;
        var isDisabled = !!pol.disabled;
        var isPaused = !!(pol.paused || pol.pausado || pol.blocked || pol.messagesBlocked || pol.mensajes_bloqueados || pol.bloqueado);
        var isPausedForUi = isPaused || isDisabled;

        var policyHtml = '';
        policyHtml += isDisabled
          ? '<div><span class="badge badgeWarn">Bloqueada</span></div>'
          : (isPaused
            ? '<div><span class="badge badgeWarn">Pausada</span></div>'
            : '<div><span class="badge badgeOk">Habilitada</span></div>');
        policyHtml += (mode === "pinned")
          ? ('<div class="small"><b>Solo:</b> ' + escapeHtml(pinnedHost || '-') + '</div>')
          : '<div class="small">Cualquiera</div>';
        if (blockedHosts.length) policyHtml += '<div class="small">Hosts bloqueados: ' + blockedHosts.length + '</div>';
        if (isPaused) policyHtml += '<div class="small">Mensajes pausados</div>';


        var actions = '';
        var menuId = 'm_' + String(lock._id || '').replace(/[^a-zA-Z0-9_-]/g,'') + '_' + Math.floor(Math.random()*1e6);
        var canQr = (st === 'qr') || !!lock.hasQr;

        // Dropdown + QR separado (QR queda "como está", pero más compacto)
        actions += ''
          + '<div class="menuWrap">'
          +   '<button class="btn2 btnMenu" type="button" data-action="menu" data-menu="' + escapeHtml(menuId) + '" aria-haspopup="true" aria-expanded="false" title="Acciones">Acciones <span class="caret">▾</span></button>'
          +   '<div class="menu wa-actions-menu" id="' + escapeHtml(menuId) + '" role="menu" aria-hidden="true">'
          +     '<button class="menuItem" type="button" role="menuitem" data-action="restart" data-id="' + escapeHtml(lock._id) + '">Reiniciar</button>'
          +     '<button class="menuItem" type="button" role="menuitem" data-action="pause_toggle" data-tenant="' + escapeHtml(tenantId) + '" data-numero="' + escapeHtml(numero) + '" data-paused="' + (isPausedForUi ? '1' : '0') + '">' + (isPausedForUi ? 'Reanudar' : 'Pausar') + '</button>'
          +     '<div class="menuSep"></div>'
          +     '<button class="menuItem" type="button" role="menuitem" data-action="clear_auth" data-id="' + escapeHtml(lock._id) + '">Borrar autenticación</button>'
          +     (CAN_VIEW_STATS ? ('<button class="menuItem" type="button" role="menuitem" data-action="stats" data-id="' + escapeHtml(lock._id) + '" data-tenant="' + escapeHtml(tenantId) + '" data-numero="' + escapeHtml(numero) + '">Estadísticas</button>') : '')
          +     (IS_SUPER ? ('<div class="menuSep"></div><button class="menuItem menuItemDanger" type="button" role="menuitem" data-action="delete_session" data-id="' + escapeHtml(lock._id) + '">Borrar sesión</button>') : '')
          +   '</div>'
          + '</div>'
          + '<button class="btn2 btnQr" type="button" data-action="qr" data-id="' + escapeHtml(lock._id) + '" data-tenant="' + escapeHtml(tenantId) + '" data-numero="' + escapeHtml(numero) + '"' + (canQr ? '' : ' disabled') + ' title="QR">QR</button>';

        if(isDesktopSupport){
          actions = '<span class="badge">Baileys PC</span>'
            + '<button class="btn2 btnQr" type="button" data-action="qr" data-id="' + escapeHtml(lock._id) + '" data-tenant="' + escapeHtml(tenantId) + '" data-numero="' + escapeHtml(numero) + '"' + (canQr ? '' : ' disabled') + ' title="QR">QR</button>';
        }

        var ageHtml = (ageSec !== null) ? ('<div class="small">hace ' + ageSec + 's</div>') : '';

        var stHtml = st ? ('<div class="small" style="margin-top:4px; opacity:.9">estado: ' + escapeHtml(st) + '</div>') : '';
        var qrAgeHtml = lock.lastQrAt ? ('<div class="small" style="margin-top:4px; opacity:.85">QR: ' + escapeHtml(String(lock.lastQrAt)) + '</div>') : '';

        var versionLabel = String(lock.runtimeVersion || '').trim();
        var desiredTagLabel = String(lock.desiredTag || '').trim();
        var sessionHtml = ''
          + '<div class="cellMain">' + escapeHtml(tenantId) + '</div>'
          + '<div class="cellSub">' + escapeHtml(numero) + '</div>'
          + (isDesktopSupport ? '<div class="cellSub"><b>Motor:</b> Baileys en PC</div>' : '')
          + '<div class="cellSub"><b>Versión:</b> ' + escapeHtml(versionLabel || '-') + '</div>'
          + '<div class="cellSub"><b>TAG deseado:</b> ' + escapeHtml(desiredTagLabel || '-') + '</div>';

        var ownerHtml = ''
          + '<div class="cellMain">' + escapeHtml(host || '-') + '</div>'
          + '<div class="cellSub mono" title="' + escapeHtml(String(lock.holderId || lock.instanceId || "")) + '">'
          + escapeHtml(String(lock.holderId || lock.instanceId || "-"))
          + '</div>';

        var statsToday = lock.statsToday || { incoming:0, outgoing:0, contacts:0 };
        var permissionToday = lock.permissionToday || { solicitados:0, ok:0, baja:0, ignorados:0, fallos:0, bloqueados:0 };
        var permissionHtml = IS_SUPER ? ('<div class="cellSub"><b>Sol/OK:</b> '+escapeHtml(String(permissionToday.solicitados||0))+' / '+escapeHtml(String(permissionToday.ok||0))+'</div>'
          + '<div class="cellSub"><b>Baja/Ign.:</b> '+escapeHtml(String(permissionToday.baja||0))+' / '+escapeHtml(String(permissionToday.ignorados||0))+'</div>'
          + '<div class="cellSub"><b>Fallos/Bloq.:</b> '+escapeHtml(String(permissionToday.fallos||0))+' / '+escapeHtml(String(permissionToday.bloqueados||0))+'</div>'
          + (CAN_VIEW_STATS ? '<button class="btn2" style="margin-top:6px" type="button" data-action="stats" data-tenant="'+escapeHtml(tenantId)+'" data-numero="'+escapeHtml(numero)+'">Métricas</button>' : ''))
          : (CAN_VIEW_STATS ? '<button class="btn2" type="button" data-action="stats" data-tenant="'+escapeHtml(tenantId)+'" data-numero="'+escapeHtml(numero)+'">Ver envíos de Asisto</button>' : '');
        var timesHtml = ''
          + '<div class="cellSub"><b>Inicio:</b> ' + escapeHtml(fmtDate(lock.startedAt) || '-') + '</div>'
          + '<div class="cellSub"><b>Heartbeat:</b> ' + escapeHtml(fmtDate(lock.lastSeenAt) || '-') + '</div>'
          + (IS_SUPER ? ('<div class="cellSub"><b>Hoy E/S:</b> ' + escapeHtml(String(statsToday.incoming || 0)) + ' / ' + escapeHtml(String(statsToday.outgoing || 0)) + '</div>'
          + '<div class="cellSub"><b>Contactos hoy:</b> ' + escapeHtml(String(statsToday.contacts || 0)) + '</div>'
          + '<div class="cellSub"><b>Últ. msg:</b> ' + escapeHtml(fmtDate(lock.lastMessageAt) || '-') + '</div>'
          + '<div class="cellSub"><b>Inactividad:</b> ' + escapeHtml(lock.inactivityLabel || '-') + '</div>') : '');



        return ''
          + '<tr class="wwebRow">'
          + '<td>' + sessionHtml + '</td>'
          + '<td>' + stateBadge + ageHtml + stHtml + qrAgeHtml + '</td>'
          + '<td>' + ownerHtml + '</td>'
          + '<td>' + timesHtml + '</td>'
          + '<td>' + policyHtml + '</td>'
          + '<td>' + permissionHtml + '</td>'
          + '<td class="wa-actions-cell"><div class="actionBar">' + actions + '</div></td>'

          + '</tr>';
      }

      function setLoading(on){
        if(!tableWrap) return;
        if(on) tableWrap.setAttribute('data-loading','1');
        else tableWrap.removeAttribute('data-loading');
      }

      function normalizedState(lock, nowMs){
        var st = String((lock && lock.state) || '').trim().toLowerCase();
        var last = lock && lock.lastSeenAt ? new Date(lock.lastSeenAt).getTime() : 0;
        var active = !!(last && (nowMs - last) <= 30000);
        if (lock && lock.policy && (lock.policy.paused || lock.policy.pausado || lock.policy.blocked || lock.policy.messagesBlocked || lock.policy.mensajes_bloqueados || lock.policy.bloqueado)) return 'paused';
        if (sfMap[st]) return sfMap[st];
        if (st) return st;
        return active ? 'active' : 'inactive';
      }

      function lockSearchText(lock){
        return [
          lock && lock.tenantId || '',
          lock && (lock.numero || lock.number || lock.phone) || '',
          lock && lock.host || '',
          lock && (lock.holderId || lock.instanceId) || '',
          lock && lock.runtimeVersion || '',
          lock && lock.desiredTag || ''
        ].join(' ').toLowerCase();
      }

      function applyFiltersAndSort(locks, nowMs){
        var items = Array.isArray(locks) ? locks.slice() : [];
        var q = searchEl ? String(searchEl.value || '').trim().toLowerCase() : '';
        var sf = stateFilterEl ? String(stateFilterEl.value || 'all').trim().toLowerCase() : 'all';

        items.sort(function(a, b){
          var ta = String(a && a.tenantId || '').toLowerCase();
          var tb = String(b && b.tenantId || '').toLowerCase();
          if (ta !== tb) return ta.localeCompare(tb, 'es', { sensitivity: 'base' });
          var na = String(a && (a.numero || a.number || a.phone) || '').toLowerCase();
          var nb = String(b && (b.numero || b.number || b.phone) || '').toLowerCase();
          return na.localeCompare(nb, 'es', { sensitivity: 'base', numeric: true });
        });

        if (q) {
          items = items.filter(function(lock){
            return lockSearchText(lock).indexOf(q) >= 0;
          });
        }

        if (sf && sf !== 'all') {
          items = items.filter(function(lock){
            var ns = normalizedState(lock, nowMs);
            if (sf === 'active') return ['active','online','authenticated','qr','starting'].indexOf(ns) >= 0;
            if (sf === 'inactive') return ['inactive','offline','disconnected','auth_failure'].indexOf(ns) >= 0;
            return ns === sf;
          });
        }

        return items;
      }

      function renderCurrentLocks(){
        var nowMs = lastNowMs || Date.now();
        var locks = applyFiltersAndSort(lastLocksData, nowMs);

        var html = '';
        if(!locks.length){
          html = '<tr><td colspan="6" class="small">No hay sesiones para los filtros seleccionados.</td></tr>';
        } else {
          html = locks.map(function(l){ return renderRow(l, nowMs); }).join('');
        }

        if(html !== lastHtml){
          var sx = tableWrap ? tableWrap.scrollLeft : 0;
          var sy = tableWrap ? tableWrap.scrollTop : 0;
          body.innerHTML = html;
          if(tableWrap){
            tableWrap.scrollLeft = sx;
            tableWrap.scrollTop = sy;
          }
          lastHtml = html;
        }
      }

      var sfMap = { ready: 'online' };

      function load(opts){
        opts = opts || {};
        var initial = !!opts.initial;

        if(document.hidden && !opts.force) return;
        if(inflight) return;
        inflight = true;

        // Solo mostramos "Cargando…" en la primera carga real (evita parpadeo)
        if(initial && body && !body.__didInitial){
          body.innerHTML = '<tr><td colspan="6" class="small">Cargando…</td></tr>';
        body.__didInitial = true;
        }

        setLoading(true);
        return api('/api/wweb/locks', { method:'GET' })
          .then(function(data){
            lastLocksData = Array.isArray(data.locks) ? data.locks : [];
            lastNowMs = data.now ? new Date(data.now).getTime() : Date.now();

            renderCurrentLocks();

            if(statusEl){
              statusEl.textContent = 'Última actualización: ' + new Date(lastNowMs).toLocaleTimeString();
            }
            if(msg) msg.textContent = '';
          })
          .catch(function(e){
            if(statusEl){
              statusEl.textContent = 'Error actualizando: ' + (e.message || e);
            }
            // Si nunca cargó nada, mostramos error en la tabla
            if(lastHtml == null){
              body.innerHTML = '<tr><td colspan="9" class="small">Error: ' + escapeHtml(e.message || e) + '</td></tr>';
              lastHtml = body.innerHTML;
            }
          })
          .finally(function(){
            inflight = false;
            setLoading(false);
          });
      }

      function doAction(lockId, action, reason){
        return api('/api/wweb/action', {
          method:'POST',
          body: JSON.stringify({ lockId: String(lockId||''), action: String(action||''), reason: reason || 'admin_panel' })
        });
      }

      function doRestart(lockId){
        closeAllMenus();
        if(!confirm('¿Reiniciar la sesión de WhatsApp en la PC dueña?')) return;
        doAction(lockId, 'restart', 'phone_web_restart')
          .then(function(){ msg.textContent = 'Reinicio completo solicitado. Se reiniciarán todas las sesiones de esa PC.'; return load(); })
          .catch(function(e){ alert('Error: ' + (e.message || e)); });
      }

      function doPauseToggle(tenantId, numero, currentlyPaused){
        closeAllMenus();
        var nextPaused = !currentlyPaused;
        var label = nextPaused ? 'pausar' : 'reanudar';
        if(!confirm('¿' + label.toUpperCase() + ' esta sesión? ' + tenantId + ' · ' + numero)) return;
        api('/api/wweb/policy', { method:'POST', body: JSON.stringify({ tenantId: tenantId, numero: numero, paused: nextPaused }) })
          .then(function(){ msg.textContent = nextPaused ? 'Sesión pausada. No se enviarán mensajes.' : 'Sesión reanudada. Se vuelven a enviar mensajes.'; return load(); })
          .catch(function(e){ alert('Error: ' + (e.message || e)); });
      }

      function doClearAuth(lockId){
        closeAllMenus();
        if(!confirm('¿Borrar autenticación? Se cerrará la sesión actual y se pedirá QR nuevamente.')) return;
        doAction(lockId, 'clear_auth', 'phone_web_clear_auth')
          .then(function(){
            msg.textContent = 'Borrado de autenticación solicitado. Esperando nuevo QR.';
            return load();
          })
          .catch(function(e){ alert('Error: ' + (e.message || e)); });
      }

      function doDeleteSession(lockId){
        closeAllMenus();
        if(!IS_SUPER) return;
        if(!confirm('¿Borrar esta sesión? Esto eliminará lock, política, acciones pendientes y el backup remoto para forzar una sesión nueva.')) return;
       api('/api/wweb/delete-session', {
          method:'POST',
          body: JSON.stringify({ lockId: String(lockId || '') })
        })
          .then(function(){ msg.textContent = 'Sesión borrada.'; return load({ force:true }); })
          .catch(function(e){ alert('Error: ' + (e.message || e)); });
      }


      body.addEventListener('click', function(e){
        var btn = e.target && e.target.closest ? e.target.closest('button[data-action]') : null;
        if(!btn) return;
        var act = btn.getAttribute('data-action');
        var id = btn.getAttribute('data-id');

        var tenant = btn.getAttribute('data-tenant') || "";
        var numero = btn.getAttribute('data-numero') || "";
        var host = btn.getAttribute('data-host') || "";
        var pausedFlag = btn.getAttribute('data-paused');
        var currentlyPaused = (pausedFlag === '1' || pausedFlag === 'true');

        // Dropdown open/close
        if(act === 'menu'){
          var menuId = btn.getAttribute('data-menu') || '';
          if(!menuId) return;
          toggleMenu(menuId, btn);
          e.preventDefault();
          return;
        }


        if(act === 'restart') return doRestart(id);
        if(act === 'pause_toggle') return doPauseToggle(tenant, numero, currentlyPaused);
        if(act === 'clear_auth') return doClearAuth(id);
        if(act === 'stats') return openStats(tenant, numero);
        if(act === 'delete_session') return doDeleteSession(id);
        if(act === 'qr') return openQr(id, tenant, numero);

            });


      // Menú: helpers
      function closeAllMenus(){
        document.querySelectorAll('.menu[aria-hidden="false"]').forEach(function(m){
          m.setAttribute('aria-hidden','true');
          m.style.display = 'none';
        });
        document.querySelectorAll('button[data-action="menu"][aria-expanded="true"]').forEach(function(b){
          b.setAttribute('aria-expanded','false');
        });
        document.querySelectorAll('.wa-actions-cell.menuCellOpen').forEach(function(cell){
          cell.classList.remove('menuCellOpen');
        });
        document.querySelectorAll('.wwebRow.rowMenuOpen').forEach(function(row){
          row.classList.remove('rowMenuOpen');
        });
      }
      function positionWaActionsMenu(btn){
        try{
          var wrap = btn && btn.closest ? btn.closest('.menuWrap') : null;
          if(!wrap) return;
          var menu = wrap.querySelector('.menu');
          if(!menu) return;
          menu.classList.remove('up');
          var rect = menu.getBoundingClientRect();
          var vh = window.innerHeight || document.documentElement.clientHeight || 0;
          if(rect.bottom > (vh - 12)) menu.classList.add('up');
        } catch(e){}
      }

      function toggleMenu(menuId, btn){
        var m = document.getElementById(menuId);
        if(!m) return;
        var isOpen = (m.getAttribute('aria-hidden') === 'false');
        closeAllMenus();
        if(isOpen) return;
        var cell = btn && btn.closest ? btn.closest('.wa-actions-cell') : null;
        var row = btn && btn.closest ? btn.closest('.wwebRow') : null;
        if(cell) cell.classList.add('menuCellOpen');
        if(row) row.classList.add('rowMenuOpen');
        m.setAttribute('aria-hidden','false');
        m.style.display = 'block';
        btn.setAttribute('aria-expanded','true');
        positionWaActionsMenu(btn);
      }

      window.addEventListener('resize', function(){
        document.querySelectorAll('.menu[aria-hidden="false"]').forEach(function(menu){
          var wrap = menu.closest('.menuWrap');
          var btn = wrap ? wrap.querySelector('button[data-action="menu"]') : null;
          if(btn) positionWaActionsMenu(btn);
        });
      });

document.addEventListener('click', function(e){
        // click afuera -> cerrar
        var inside = e.target && e.target.closest ? e.target.closest('.menuWrap') : null;
        if(!inside) closeAllMenus();
      });
      document.addEventListener('keydown', function(e){
        if(e.key === 'Escape') closeAllMenus();
      });

      if (searchEl) {
        searchEl.addEventListener('input', function(){
          closeAllMenus();
          renderCurrentLocks();
        });
      }
      if (stateFilterEl) {
        stateFilterEl.addEventListener('change', function(){
          closeAllMenus();
          renderCurrentLocks();
        });
      }

      window.__wwebReload = function(){ return load({ force:true }); };
      load({ initial:true });
      setInterval(function(){ if(document.hidden) return; load(); }, 8000);
      document.addEventListener('visibilitychange', function(){ if(!document.hidden) load(); });
    })();
    </script>

    <style>
      /* Ajustes específicos de /admin/wweb */
      .appWide{width:100%; max-width:1240px; margin:0 auto;}
      .toolbar{display:flex; align-items:flex-end; justify-content:space-between; gap:12px; flex-wrap:wrap}
      .toolbarActions{display:flex; gap:10px; flex-wrap:wrap; align-items:center}
      .wwebFilters{
        display:grid;
        grid-template-columns:minmax(260px,1fr) 220px;
        gap:12px;
        align-items:end;
        margin-top:12px;
      }
      .wwebFilterItem{min-width:0}
      .wwebFilterItem label{display:block; margin-bottom:6px}

      .card{overflow:visible}
      .tableWrap{
        overflow:auto;
        max-width:100%;
        -webkit-overflow-scrolling:touch;
        padding-bottom:140px;
      }
      .tableWrap[data-loading="1"]{opacity:.75}

      .wwebTable{width:100%; table-layout:fixed; border-collapse:separate; border-spacing:0}
      .wwebTable thead th{position:sticky; top:0; background:#fff; z-index:2}
      .wwebTable tbody tr{position:relative; z-index:1}
      .wwebTable tbody tr:nth-child(even){background: rgba(16,24,40,.02)}
      .wwebTable tbody tr.rowMenuOpen{z-index:120}

      .wwebTable td, .wwebTable th{white-space:normal; word-break:break-word; vertical-align:top}
      .wwebTable th:nth-child(1){width:160px}
      .wwebTable th:nth-child(2){width:125px}
      .wwebTable th:nth-child(3){width:175px}
      .wwebTable th:nth-child(4){width:220px}
      .wwebTable th:nth-child(5){width:135px}
      .wwebTable th:nth-child(6){width:175px}
      .wwebTable th:nth-child(7){width:230px}

      .cellMain{font-weight:700}
      .cellSub{font-size:12px; opacity:.85; margin-top:2px}
      .mono{font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;}

      .wa-actions-cell{position:relative; z-index:1}
      .wa-actions-cell.menuCellOpen{z-index:220}
      .actionBar{
        display:flex;
        gap:10px;
        align-items:center;
        justify-content:flex-start;
        flex-wrap:wrap;
      }
      .btnMenu,.btnQr{padding:8px 12px; border-radius:12px; white-space:nowrap}
      .caret{opacity:.7; margin-left:6px}

      .menuWrap{position:relative; display:inline-block; overflow:visible; z-index:260}
      .menu{
        position:absolute;
        right:0;
        top: calc(100% + 8px);
        min-width: 200px;
        background:#fff;
        border:1px solid rgba(15,23,42,.12);
        box-shadow: 0 12px 28px rgba(2,8,23,.18);
        border-radius:14px;
        padding:8px;
        display:none;
        z-index:320;
      }
      .menu.up{
        top:auto;
        bottom: calc(100% + 8px);
      }
      .menuItem{
        width:100%;
        text-align:left;
        padding:10px 12px;
        border:0;
        background:transparent;
        border-radius:10px;
        cursor:pointer;
        font-size:14px;
      }
      .menuItem:hover{background: rgba(15,23,42,.06)}
      .menuSep{height:1px; background: rgba(15,23,42,.10); margin:8px 6px}

      @media (max-width: 960px){
        .wwebFilters{grid-template-columns:1fr}
      }

      @media (max-width: 820px){
        .appWide{max-width:100%}
        .toolbar{align-items:stretch}
        .toolbarActions{width:100%}
        .toolbarActions .btn2,
        .toolbarActions a.btn2{
          flex:1 1 auto;
          justify-content:center;
        }

        .tableWrap{
          overflow:visible;
          padding-bottom:24px;
        }
        .wwebTable,
        .wwebTable thead,
        .wwebTable tbody,
        .wwebTable th,
        .wwebTable td,
        .wwebTable tr{
          display:block;
          width:100%;
        }
        .wwebTable thead{display:none}
        .wwebTable tbody{display:grid; gap:12px}
        .wwebTable tbody tr{
          border:1px solid rgba(148,163,184,.22);
          border-radius:14px;
          padding:10px 12px;
          background:#fff !important;
          box-shadow:0 8px 18px rgba(15,23,42,.06);
          z-index:1;
        }
        .wwebTable td{
          border:0;
          padding:8px 0;
        }
        .wwebTable td + td{
          border-top:1px solid rgba(148,163,184,.14);
        }
        .actionBar{justify-content:flex-start}
        .menu{
          right:auto;
          left:0;
          min-width:min(240px, 82vw);
        }
      }

      .badge{display:inline-block; padding:2px 8px; border-radius:999px; font-size:12px; font-weight:700}
      .badgeOk{background:#1f7a3a1a; color:#1f7a3a; border:1px solid #1f7a3a55}
      .badgeWarn{background:#b453091a; color:#b45309; border:1px solid #b4530955}

      /* Modal QR */
      body.modalOpen{overflow:hidden}
      .modal{position:fixed; inset:0; z-index:60; display:flex; align-items:center; justify-content:center; padding:16px}
      .modal[hidden]{display:none !important}
      .modalBackdrop{position:absolute; inset:0; background:rgba(0,0,0,.55)}
      .modalCard{position:relative; width:min(560px, 95vw); background:#fff; border-radius:16px; padding:14px 14px 16px; box-shadow:0 20px 60px rgba(0,0,0,.35)}
      .modalHeader{display:flex; justify-content:space-between; align-items:flex-start; gap:10px}
      .qrWrap{background:rgba(16,24,40,.03); border:1px solid rgba(16,24,40,.08); border-radius:12px; overflow:hidden; display:flex; align-items:center; justify-content:center; min-height:340px}
      #qrImg{max-width:100%; height:auto; display:none}
      .statsModalCard{width:min(1180px,97vw); max-height:94vh; overflow:auto; color:#0f172a}
      .statsModalCard>.modalHeader{position:sticky; top:-14px; z-index:8; margin:-14px -14px 0; padding:14px; background:#fff; border-bottom:1px solid rgba(16,24,40,.08)}
      .statsModalCard .small,
      .statsModalCard label,
      .statsModalCard #statsMeta,
      .statsModalCard #statsSub{color:#475467}
      .statsCards{display:grid; grid-template-columns:repeat(auto-fit,minmax(135px,1fr)); gap:8px; margin-top:8px}
      .statsMiniCard{background:rgba(16,24,40,.03); border:1px solid rgba(16,24,40,.08); border-radius:10px; padding:8px 10px; color:#0f172a}
      .statsMiniCard .cellMain{color:#0f172a !important; font-weight:800}
      .statsMiniCard .small{color:#475467 !important}
      .statsSectionHeader{display:flex; align-items:flex-end; justify-content:space-between; gap:12px; margin-bottom:8px}
      .statsTableTools{display:flex; align-items:center; justify-content:flex-end; gap:8px; flex-wrap:wrap}
      .statsSearch{width:min(300px,42vw); min-width:210px}
      .statsPageSize{width:auto; min-width:105px}
      .statsPager{display:flex; justify-content:flex-end; align-items:center; gap:10px; margin-top:8px}
      .statsPager .small{min-width:100px; text-align:center}
      .statsTableWrap{max-height:360px; overflow:auto; padding-bottom:0; border:1px solid rgba(16,24,40,.08); border-radius:10px}
      .statsTable{width:100%; table-layout:fixed}
      .statsTable thead th{position:sticky; top:0; z-index:3; background:#f8fafc; box-shadow:0 1px 0 rgba(16,24,40,.1)}
      .statsTable tbody tr:nth-child(even){background:rgba(15,23,42,.025)}
      .statsTable tbody tr:hover{background:#eef6ff}
      .statsTable th:nth-child(1){width:190px}
      .statsTable th:nth-child(2), .statsTable th:nth-child(3), .statsTable th:nth-child(4){width:90px}
      .statsTable th:nth-child(5){width:180px}
      @media (max-width:720px){
        .statsModalCard{width:98vw; max-height:96vh; padding:10px}
        .statsModalCard>.modalHeader{position:static; margin:-10px -10px 0; padding:10px; flex-direction:column}
        .statsSectionHeader{align-items:stretch; flex-direction:column}
        .statsTableTools{justify-content:stretch}
        .statsSearch{width:100%; min-width:0; flex:1 1 100%}
        .statsPageSize{flex:1 1 auto}
        .statsCards{grid-template-columns:repeat(2,minmax(0,1fr))}
        .statsTableWrap{max-height:330px}
      }

    </style>
    `,
  });
}
function mountAuthRoutes(app) {
  mountOperationsDashboard(app, { requireAuth, getDb, messagePipeline: wwebRealMessagePipeline,
    getAccess: user => [...getNavItemsForUser(user).map(item => item.key), ...(hasAccess(user, 'support') ? ['support'] : [])] });
  // login
  ensureBodyParsers(app);
  app.get("/login", (req, res) => {
    const to = req.query?.to || "/app";
    const msg = String(req.query?.msg || "");
    const err = String(req.query?.err || "");
    const baseUrl =
      PUBLIC_BASE_URL ||
      `${req.protocol}://${req.get("host")}`; // si usás proxy, seteá trust proxy en tu app principal
    return res.status(200).send(loginPage({ to, baseUrl, msg, error: err || "" }));
  });


  // Lead / contacto (público)
  app.post("/contact", async (req, res) => {
   try {
      const name = String(req.body?.name || "").trim();
      const email = String(req.body?.email || "").trim();
      const company = String(req.body?.company || "").trim();
      const phone = String(req.body?.phone || "").trim();
      const message = String(req.body?.message || "").trim();

      if (!name || !email || !message) {
        return res.redirect("/login?err=" + encodeURIComponent("Completá nombre, email y mensaje.") + "#contacto");
      }
      // validación liviana
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.redirect("/login?err=" + encodeURIComponent("Email inválido.") + "#contacto");
      }

      const db = await getDb();
      const lead = {
        name, email, company, phone, message,
        createdAt: new Date(),
        ip: req.headers["x-forwarded-for"] || req.socket?.remoteAddress || null,
        ua: req.headers["user-agent"] || null,
        page: "/login"
      };
      const result = await db.collection("leads").insertOne(lead);
      try {
        const notification = await queueLeadWhatsAppAlert(db, { ...lead, _id: result.insertedId });
        await db.collection("leads").updateOne({ _id: result.insertedId }, { $set: { whatsappAlertStatus: notification.status } });
      } catch (notifyError) {
        console.error("[contact] lead guardado, aviso WhatsApp pendiente:", notifyError?.message || notifyError);
        await db.collection("leads").updateOne({ _id: result.insertedId }, { $set: { whatsappAlertStatus: "error" } }).catch(() => {});
      }
      return res.redirect("/login?msg=" + encodeURIComponent("¡Gracias! Te vamos a contactar a la brevedad.") + "#contacto");
    } catch (e) {
      console.error("[contact] error:", e);
      return res.redirect("/login?err=" + encodeURIComponent("No pudimos enviar el mensaje. Probá de nuevo.") + "#contacto");
    }
  });



  // =============================
  // Leads (mensajes del formulario de contacto en /login)
  // =============================
  app.get("/api/leads", requireAuth, requireAdmin, async (req, res) => {
    try {
      const db = await getDb();

      const limitRaw = parseInt(String(req.query?.limit || "50"), 10);
      const skipRaw = parseInt(String(req.query?.skip || "0"), 10);
      const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 200) : 50;
      const skip = Number.isFinite(skipRaw) ? Math.max(skipRaw, 0) : 0;

      const q = String(req.query?.q || "").trim();
      const filter = { page: "/login" };
      if (q) {
        const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
        filter.$or = [{ name: rx }, { email: rx }, { company: rx }, { phone: rx }, { message: rx }];
      }

      const items = await db
        .collection("leads")
        .find(filter, {
          projection: { name: 1, email: 1, company: 1, phone: 1, message: 1, createdAt: 1, ip: 1, ua: 1, page: 1 },
        })
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .toArray();

      const total = await db.collection("leads").countDocuments(filter);

      return res.json({ ok: true, total, limit, skip, items });
    } catch (e) {
      console.error("[leads] list error:", e);
      return res.status(500).json({ ok: false, error: "internal_error" });
    }
  });

  app.get("/api/leads/:id", requireAuth, requireAdmin, async (req, res) => {
    try {
      const id = String(req.params.id || "").trim();
      if (!ObjectId.isValid(id)) return res.status(400).json({ ok: false, error: "invalid_id" });

      const db = await getDb();
      const item = await db.collection("leads").findOne(
        { _id: new ObjectId(id), page: "/login" },
        { projection: { name: 1, email: 1, company: 1, phone: 1, message: 1, createdAt: 1, ip: 1, ua: 1, page: 1 } }
      );
     if (!item) return res.status(404).json({ ok: false, error: "not_found" });
     return res.json({ ok: true, item });
    } catch (e) {
      console.error("[leads] get error:", e);
      return res.status(500).json({ ok: false, error: "internal_error" });
    }
  });

  // Opcional: borrar un lead (limpieza)
  app.delete("/api/leads/:id", requireAuth, requireAdmin, async (req, res) => {
    try {
      const id = String(req.params.id || "").trim();
      if (!ObjectId.isValid(id)) return res.status(400).json({ ok: false, error: "invalid_id" });

      const db = await getDb();
      const r = await db.collection("leads").deleteOne({ _id: new ObjectId(id) });
      if (!r?.deletedCount) return res.status(404).json({ ok: false, error: "not_found" });

      return res.json({ ok: true });
    } catch (e) {
      console.error("[leads] delete error:", e);
      return res.status(500).json({ ok: false, error: "internal_error" });
    }
  });

  app.post("/login", async (req, res) => {
    try {
      const username = String(req.body?.username || "").trim();
      const password = String(req.body?.password || "");
      const to = String(req.body?.to || req.query?.to || "/app");

      const baseUrl =
        PUBLIC_BASE_URL ||
        `${req.protocol}://${req.get("host")}`;

      if (!username || !password) {
        return res.status(400).send(loginPage({ error: "Completa usuario y contraseña.", to, baseUrl }));
      }

      const db = await getDb();
      const user = await db.collection("users").findOne({ username });
      if (!user) return res.status(401).send(loginPage({ error: "Usuario o contraseña inválidos.", to, baseUrl }));
 
      if (!verifyPassword(password, user.password)) {
           return res.status(401).send(loginPage({ error: "Usuario o contraseña inválidos.", to, baseUrl }));
    }

      if (user.isLocked) {
         return res.status(403).send(loginPage({ error: "Usuario bloqueado. Contactá al administrador.", to, baseUrl }));
     }

      const payload = makeSessionPayload(user);
      setSessionCookie(res, payload);
      try { await recordWebAccessLogin({ req, user, success: true, detail: { to } }); } catch {}
      const safeTo = to.startsWith("/") ? to : "/app";
      const redirectTo = (!to || safeTo === "/app")
        ? normalizeDefaultPage(user, user?.defaultPage || "/app")
        : safeTo;
      return res.redirect(redirectTo);
    } catch (e) {
      console.error("[auth] login error:", e);
           const baseUrl =
        PUBLIC_BASE_URL ||
        `${req.protocol}://${req.get("host")}`;
      return res.status(500).send(loginPage({ error: "Error interno de login.", to: "/app", baseUrl }));

    }
  });

  // SEO: robots + sitemap
  app.get("/robots.txt", (req, res) => {
    const baseUrl =
      PUBLIC_BASE_URL ||
      `${req.protocol}://${req.get("host")}`;
    const sitemapUrl = publicSeoUrl('/sitemap.xml');
    res.set("Content-Type", "text/plain; charset=utf-8");
    return res.status(200).send(
      [
        "User-agent: *",
        "Allow: /novedades",
        "Allow: /login",
        "Allow: /static/",
        "Disallow: /app",
        "Disallow: /ui/",
        "Disallow: /admin",
        "Disallow: /api/",
        `Sitemap: ${sitemapUrl}`,
        "",
      ].join("\n")
    );
  });

  app.get("/sitemap.xml", (req, res) => {
    const baseUrl =
      PUBLIC_BASE_URL ||
      `${req.protocol}://${req.get("host")}`;
    const loginUrl = publicSeoUrl('/');
    const novedadesUrl = publicSeoUrl('/novedades');
    res.set("Content-Type", "application/xml; charset=utf-8");
    return res.status(200).send(
      `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
      `  <url><loc>${novedadesUrl}</loc><changefreq>weekly</changefreq><priority>0.8</priority></url>\n` +
      `  <url><loc>${loginUrl}</loc><changefreq>weekly</changefreq><priority>1.0</priority></url>\n` +
      `</urlset>\n`
    );
  });


  app.post("/logout", (req, res) => {
    clearSessionCookie(res);
    return res.redirect("/login");
  });

  // menú
  app.get("/app", requireAuth, (req, res) => {

    const role = String(req.user?.role || "");
    const isAdmin = (role === "admin" || role === "superadmin");
    const routes = [
      { title: "Inicio", href: "/app", badge: "", desc: "Panel principal" },
      { title: "Conversaciones", href: "/ui/admin", badge: "Admin UI", desc: "Panel de conversaciones" },
      { title: "Seguimiento", href: "/ui/followup", badge: "Operaciones", desc: "Clasificación y seguimiento de conversaciones conversacionales" },
      { title: "Pruebas Bot", href: "/ui/bot_test", badge: "Laboratorio", desc: "Probar el comportamiento del bot sin conectar un teléfono" },
      { title: "WhatsApp", href: "/admin/inbox", badge: "Admin UI", desc: "Bandeja WhatsApp " },
      { title: "Viajes Fleteros", href: "/admin/fleteros/viajes", badge: "Panel", desc: "Carga móvil de viajes de fleteros" },
      { title: "Productos", href: "/ui/productos", badge: "UI", desc: "Catálogo del dominio" },
      { title: "Horarios", href: "/ui/horarios", badge: "UI", desc: "Configuración de horarios" },
      { title: "Comportamiento", href: "/ui/comportamiento", badge: "UI", desc: "Behavior prompt/config" },
      { title: "Control de Tokens", href: "/ui/token_control", badge: "Consumo", desc: "Consumo de IA e importe a cobrar por dominio" },
      { title: "Notificaciones App", href: "/ui/notificaciones-app", badge: "App", desc: "Enviar avisos a los celulares del dominio" },
      // APIs solo para admin/superadmin:
      ...(isAdmin ? [
        { title: "Leads", href: "/admin/leads", badge: "Admin", desc: "Mensajes del formulario de contacto" },
        { title: "Sesiones WhatsApp Web", href: "/admin/wweb", badge: "Admin", desc: "Control de sesiones (wwebjs)" },
        { title: "Canales", href: "/ui/canales", badge: "Admin", desc: "Transporte API Meta / WhatsApp Web y credenciales por dominio" },
        { title: "Clientes habilitados", href: "/ui/client_access", badge: "Admin", desc: "Filtro global por número o identificador para todos los canales" },
        { title: "Usuarios", href: "/admin/users", badge: "Admin", desc: "Alta/baja y reseteo de contraseñas" },
        { title: "Dominio Config", href: "/ui/tenant_config", badge: "Admin", desc: "Configuración por dominio" },
        { title: "Reglas de Pedidos", href: "/ui/order_config", badge: "Admin", desc: "Habilitar/deshabilitar validaciones por dominio" },
        { title: "Ingresos Web", href: "/ui/web_access", badge: "Admin", desc: "Estadísticas de ingresos al panel" },
        
        { title: "Logs Conversaciones", href: "/api/logs/conversations", badge: "API", desc: "Listado de conversaciones" },
        { title: "Logs Mensajes", href: "/api/logs/messages", badge: "API", desc: "Mensajes por conversación" },
        { title: "Behavior API", href: "/api/behavior", badge: "API", desc: "Get/Set behavior" },
        { title: "Hours API", href: "/api/hours", badge: "API", desc: "Get/Set store hours" },
        { title: "Products API", href: "/api/products", badge: "API", desc: "CRUD de productos" },
      ] : []),
    ];

    const filtered = (routes || []).filter((r) => {
      const reqKeys = requiredAccessForPath(r.href);
      return reqKeys.length === 0 || hasAccess(req.user, ...reqKeys);
    });

    return res.status(200).send(appMenuPage({ user: req.user, routes: filtered }));
  });

  // One configuration entry; permissions remain those of the original screens.
  app.get('/ui/configuracion', requireAuth, (req, res) => {
    const rawQuery = String(req.originalUrl || '').split('?').slice(1).join('?');
    const html = configurationPage({ user: req.user, requestedSection: req.query?.seccion, rawQuery });
    if (!html) return res.status(403).send('403 - No autorizado');
    return res.status(200).send(html);
  });

  // wrappers UI con menú lateral (mantienen el layout al navegar endpoints)
  app.get("/ui/:page", requireAuth, (req, res) => {
    const page = String(req.params.page || "").trim();
    if (!hasAccess(req.user, page)) {
      return res.status(403).send("403 - No autorizado");
    }
     
    if (page === "inbox") {
      const original = String(req.originalUrl || "");
      const qs = original.includes("?") ? original.split("?").slice(1).join("?") : "";
      return res.redirect(302, "/admin/inbox" + (qs ? ("?" + qs) : ""));
    }
    if (page === "support") return res.redirect(302, "/admin/wweb");

    // Keep bookmarks and configured landing pages, with the new tabs around
    // the exact same forms. Their API endpoints and save behavior are untouched.
    if (Object.hasOwn(CONFIG_SECTIONS, page)) {
      const rawQuery = String(req.originalUrl || '').split('?').slice(1).join('?');
      const html = configurationPage({ user: req.user, requestedSection: page, rawQuery });
      if (!html) return res.status(403).send('403 - No autorizado');
      return res.status(200).send(html);
    }


    const map = {
      admin: { title: "Conversaciones", desc: "Panel de conversaciones y seguimiento", badge: "Admin UI", src: "/admin", active: "admin" },
      followup: { title: "Seguimiento", desc: "Clasificación, satisfacción, cotizaciones y contactos pendientes", badge: "Operaciones", src: "/admin/followup?embed=1", active: "followup" },
      bot_test: { title: "Pruebas Bot", desc: "Simulador del comportamiento del bot sin WhatsApp ni teléfono conectado", badge: "Laboratorio", src: "/admin/bot-test?embed=1", active: "bot_test" },
      inbox: { title: "WhatsApp", desc: "Bandeja WhatsApp para responder clientes y pausar el bot por conversación", badge: "Admin UI", src: "/admin/inbox", active: "inbox" },
      productos: { title: "Productos", desc: "Catálogo y mantenimiento del dominio", badge: "UI", src: "/productos", active: "productos" },
      resto: { title: "Restaurante", desc: "Mesas, pedidos y llamados", badge: "Operaciones", src: "/admin/resto", active: "resto" },
      horarios: { title: "Horarios", desc: "Configuración de disponibilidad", badge: "UI", src: "/horarios", active: "horarios" },
      comportamiento: { title: "Comportamiento", desc: "Prompt, reglas y configuración del asistente", badge: "UI", src: "/comportamiento", active: "comportamiento" },
      canales: { title: "Canales", desc: "Transporte API Meta / WhatsApp Web y credenciales por dominio", badge: "Admin", src: "/canales?embed=1", active: "canales" },
      client_access: { title: "Clientes habilitados", desc: "Filtro global por número o identificador para todos los canales y lógicas", badge: "Admin", src: "/admin/client-phone-access?embed=1", active: "client_access" },
      tenant_config: { title: "Dominio Config", desc: "Configuración general por dominio", badge: "Admin", src: "/admin/tenant-config?embed=1", active: "tenant_config" },
      order_config: { title: "Reglas de Pedidos", desc: "Habilitar/deshabilitar validaciones por dominio", badge: "Admin", src: "/admin/order-config?embed=1", active: "order_config" },
      telegram: { title: "Sesiones Telegram", desc: "Estado de bots, chats y acciones por tenant", badge: "Admin", src: "/admin/telegram?embed=1", active: "telegram" },
      web_access: { title: "Ingresos Web", desc: "Estadísticas de accesos al panel web", badge: "Admin", src: "/admin/web-access?embed=1", active: "web_access" },
      token_control: { title: "Control de Tokens", desc: "Consumo de IA e importe a cobrar por dominio", badge: "Consumo", src: "/admin/token-control?embed=1", active: "token_control" },
      monetization: { title: "Monetización", desc: "Funciones, créditos y tarifas configurables por dominio", badge: "Facturación", src: "/admin/monetization?embed=1", active: "monetization" },

    };

    map.help_stats = { title: "Estadísticas de Ayuda", desc: "Uso y calidad de las respuestas de Manager", badge: "Ayuda", src: "/admin/help-stats?embed=1", active: "help_stats" };
    const conf = map[page];
    if (!conf) return res.status(404).send("404 - No existe esa pantalla");

    // Conservamos querystring (por ej: ?tenant=xxx o convId=...)
    const original = String(req.originalUrl || "");
    const qs = original.includes("?") ? original.split("?").slice(1).join("?") : "";
    const src = conf.src + (qs ? ((conf.src.includes("?") ? "&" : "?") + qs) : "");

    return res.status(200).send(
      appShell({
        title: conf.title + " · Asisto",
        user: req.user,
        active: conf.active,
        main: `
        <div class="frameWrap ${page === 'resto' ? 'restoFrame' : ''}">
          <div class="frameHead">
            <div>
              <h2>${htmlEscape(conf.title)}</h2>
              <p>${htmlEscape(conf.desc || "")}</p>
            </div>
            <span class="badge">${htmlEscape(conf.badge || "Panel")}</span>
          </div>
          <iframe class="frame" src="${htmlEscape(src)}"></iframe>
        </div>
      `,
      })
    );
  });

  // Admin usuarios
  app.get("/admin/users", requireAuth, requireAdmin, async (req, res) => {
    try {
      const db = await getDb();

            const role = String(req.user?.role || "").toLowerCase();
     const isSuper = role === "superadmin";
      const filter = isSuper ? {} : { tenantId: String(req.user?.tenantId || "default") };

      const users = await db
        .collection("users")
        .find(filter, { projection: { username: 1, tenantId: 1, role: 1, isLocked: 1, allowedPages: 1, defaultPage: 1, createdAt: 1, updatedAt: 1 } })
        .sort({ createdAt: -1 })
        .toArray();

      const msg = req.query?.msg ? String(req.query.msg) : "";
      const err = req.query?.err ? String(req.query.err) : "";
      return res.status(200).send(usersAdminPage({ user: req.user, users, msg, err }));
    } catch (e) {
      console.error("[auth] users list error:", e);
      return res.status(500).send(usersAdminPage({ user: req.user, users: [], err: "Error leyendo usuarios." }));
    }
  });

  app.post("/admin/users/create", requireAuth, requireAdmin, async (req, res) => {
    try {
      const username = String(req.body?.username || "").trim();
      const password = String(req.body?.password || "");
      const tenantId = String(req.body?.tenantId || "").trim() || "default";

      const role = String(req.body?.role || "user").trim();
      const defaultPage = String(req.body?.defaultPage || "/app").trim();
      const isLocked = !!req.body?.isLocked;

      const actorRole = String(req.user?.role || "");
      const actorTenant = String(req.user?.tenantId || "default");

      if (!username || !password) return res.redirect("/admin/users?err=" + encodeURIComponent("Faltan datos."));
      if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username)) {
        return res.redirect("/admin/users?err=" + encodeURIComponent("Usuario inválido (3-40, letras/números ._-)."));
      }
      if (password.length < 4) return res.redirect("/admin/users?err=" + encodeURIComponent("Contraseña muy corta (mín 4)."));

      const db = await getDb();
      const exists = await db.collection("users").findOne({ username });
      if (exists) return res.redirect("/admin/users?err=" + encodeURIComponent("El usuario ya existe."));

      // Reglas:
      // - admin: sólo puede crear usuarios en su tenant y no puede crear superadmin
      // - superadmin: puede elegir tenant/rol libremente
      let finalTenantId = tenantId || "default";
      let finalRole = ["user", "admin", "superadmin"].includes(role) ? role : "user";

      if (actorRole !== "superadmin") {
        finalTenantId = actorTenant;
        if (finalRole === "superadmin") finalRole = "admin";
      }

      const passwordDoc = hashPassword(password);
      const allowedPages = normalizeAllowedPages(req.body?.allowedPages);
      const finalDefaultPage = normalizeDefaultPage({ role: finalRole, tenantId: finalTenantId, allowedPages }, defaultPage);

      await db.collection("users").insertOne({
        username,
        tenantId: finalTenantId,
        role: finalRole,
        isLocked: !!isLocked,
        allowedPages,
        defaultPage: finalDefaultPage,
        password: passwordDoc,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      return res.redirect("/admin/users?msg=" + encodeURIComponent("Usuario creado."));
    } catch (e) {
      console.error("[auth] users create error:", e);
      return res.redirect("/admin/users?err=" + encodeURIComponent("Error creando usuario."));
    }
  });

  app.post("/admin/users/update", requireAuth, requireAdmin, async (req, res) => {
    try {
      const userId = String(req.body?.userId || "").trim();
      const tenantId = String(req.body?.tenantId || "").trim();
      const role = String(req.body?.role || "").trim();
      const defaultPage = String(req.body?.defaultPage || "/app").trim();
      const isLocked = !!req.body?.isLocked;
      const allowedPages = normalizeAllowedPages(req.body?.allowedPages);

      if (!ObjectId.isValid(userId)) return res.redirect("/admin/users?err=" + encodeURIComponent("userId inválido."));
      if (String(req.user?.uid) === userId && req.user?.role !== 'superadmin') {
        return res.redirect("/admin/users?err=" + encodeURIComponent("No se permite editar tu propio rol/dominio/bloqueo."));
      }

      const db = await getDb();

      const actorRole = String(req.user?.role || "");
      const actorTenant = String(req.user?.tenantId || "default");

      if (String(req.user?.uid) === userId && actorRole === 'superadmin') {
        const finalDefaultPage = normalizeDefaultPage({ role: actorRole, tenantId: actorTenant, allowedPages }, defaultPage);
        await db.collection('users').updateOne(
          { _id: new ObjectId(userId), role: 'superadmin' },
          { $set: { allowedPages, defaultPage: finalDefaultPage, updatedAt: new Date() } }
        );
        return res.redirect('/admin/users?msg=' + encodeURIComponent('Pantallas visibles actualizadas. Tus permisos no cambiaron.'));
      }

      const target = await db.collection("users").findOne(
        { _id: new ObjectId(userId) },
        { projection: { role: 1, tenantId: 1, username: 1 } }
      );
      if (!target) return res.redirect("/admin/users?err=" + encodeURIComponent("Usuario no encontrado."));

      // Permisos
      if (actorRole !== "superadmin") {
        if (String(target.tenantId || "") !== actorTenant) {
          return res.redirect("/admin/users?err=" + encodeURIComponent("No autorizado para ese dominio."));
        }
        if (String(target.role || "") === "superadmin") {
          return res.redirect("/admin/users?err=" + encodeURIComponent("No podés modificar un superadmin."));
        }
      }

      // Normalización + restricciones
      let finalTenantId = String(target.tenantId || "default");
      let finalRole = String(target.role || "user");

      if (actorRole === "superadmin") {
        if (tenantId) finalTenantId = tenantId;
        if (["user", "admin", "superadmin"].includes(role)) finalRole = role;
      } else {
        // admin: tenant fijo y sin superadmin
        if (["user", "admin"].includes(role)) finalRole = role;
      }

      const finalDefaultPage = normalizeDefaultPage({ role: finalRole, tenantId: finalTenantId, allowedPages }, defaultPage);

      await db.collection("users").updateOne(
        { _id: new ObjectId(userId) },
        { $set: { tenantId: finalTenantId, role: finalRole, isLocked: !!isLocked, allowedPages, defaultPage: finalDefaultPage, updatedAt: new Date() } }
      );

      return res.redirect("/admin/users?msg=" + encodeURIComponent("Usuario actualizado."));
    } catch (e) {
      console.error("[auth] update user error:", e);
      return res.redirect("/admin/users?err=" + encodeURIComponent("Error actualizando usuario."));
    }
  });

  app.post("/admin/users/reset-password", requireAuth, requireAdmin, async (req, res) => {
    try {
      const userId = String(req.body?.userId || "").trim();
      const newPassword = String(req.body?.newPassword || "");
      if (!ObjectId.isValid(userId)) return res.redirect("/admin/users?err=" + encodeURIComponent("userId inválido."));
      if (newPassword.length < 4) return res.redirect("/admin/users?err=" + encodeURIComponent("Contraseña muy corta (mín 4)."));

      const db = await getDb();

      const actorRole = String(req.user?.role || "");
      const actorTenant = String(req.user?.tenantId || "default");
      const target = await db.collection("users").findOne(
        { _id: new ObjectId(userId) },
        { projection: { role: 1, tenantId: 1 } }
      );

      if (!target) return res.redirect("/admin/users?err=" + encodeURIComponent("Usuario no encontrado."));
      if (actorRole !== "superadmin") {
        if (String(target.tenantId || "") !== actorTenant) {
          return res.redirect("/admin/users?err=" + encodeURIComponent("No autorizado para ese dominio."));
        }
        if (String(target.role || "") === "superadmin") {
          return res.redirect("/admin/users?err=" + encodeURIComponent("No podés modificar un superadmin."));
        }
      }

      const passwordDoc = hashPassword(newPassword);
      await db.collection("users").updateOne(
        { _id: new ObjectId(userId) },
        { $set: { password: passwordDoc, updatedAt: new Date() } }
      );

      return res.redirect("/admin/users?msg=" + encodeURIComponent("Contraseña actualizada."));
    } catch (e) {
      console.error("[auth] reset password error:", e);
      return res.redirect("/admin/users?err=" + encodeURIComponent("Error reseteando contraseña."));
    }
  });

  app.post("/admin/users/delete", requireAuth, requireAdmin, async (req, res) => {
    try {
      const userId = String(req.body?.userId || "").trim();
      if (!ObjectId.isValid(userId)) return res.redirect("/admin/users?err=" + encodeURIComponent("userId inválido."));

      // Evitar auto-borrado
      if (String(req.user?.uid) === userId) {
        return res.redirect("/admin/users?err=" + encodeURIComponent("No podés eliminar tu propio usuario."));
      }

      const db = await getDb();

      const actorRole = String(req.user?.role || "");
      const actorTenant = String(req.user?.tenantId || "default");

      const target = await db.collection("users").findOne(
        { _id: new ObjectId(userId) },
        { projection: { role: 1, tenantId: 1, username: 1 } }
      );
      if (!target) return res.redirect("/admin/users?err=" + encodeURIComponent("Usuario no encontrado."));

      if (actorRole !== "superadmin") {
        if (String(target.tenantId || "") !== actorTenant) {
          return res.redirect("/admin/users?err=" + encodeURIComponent("No autorizado para ese dominio."));
        }
        if (String(target.role || "") === "superadmin") {
          return res.redirect("/admin/users?err=" + encodeURIComponent("No podés eliminar un superadmin."));
        }
      }

      await db.collection("users").deleteOne({ _id: new ObjectId(userId) });
      return res.redirect("/admin/users?msg=" + encodeURIComponent("Usuario eliminado."));
    } catch (e) {
      console.error("[auth] delete user error:", e);
      return res.redirect("/admin/users?err=" + encodeURIComponent("Error eliminando usuario."));
    }
  });


  // ================================
  // ======== TENANT CONFIG =========
  // ================================

  function stripTenantConfigDoc(doc) {
    if (!doc || typeof doc !== "object") return {};
    const out = {};
    for (const [k, v] of Object.entries(doc)) {
      if (k === "_id" || k === "createdAt" || k === "updatedAt") continue;
      out[k] = v;
    }
    return out;
  }

  function normalizeTenantConfigFieldName(value) {
    return String(value || "").trim().toLowerCase();
  }

  function addTenantConfigFieldNamesToSet(targetSet, value) {
    if (!targetSet) return;
    const addOne = (v) => {
      const name = String(v || "").trim();
      if (name) targetSet.add(normalizeTenantConfigFieldName(name));
    };

    if (Array.isArray(value)) {
      value.forEach(addOne);
      return;
    }

    if (value && typeof value === "object") {
      for (const [k, v] of Object.entries(value)) {
        if (v === true || String(v || "").toLowerCase() === "superadmin") addOne(k);
      }
      return;
    }

    addOne(value);
  }

  const BUILTIN_SUPERADMIN_ONLY_TENANT_FIELDS = [
    "token_cost_chat_input_per_1k",
    "token_cost_chat_output_per_1k",
    "token_cost_audio_input_per_1k",
    "token_cost_audio_output_per_1k",
    "token_cost_help_input_per_1k",
    "token_cost_help_output_per_1k"
  ];


  async function loadTenantConfigSuperadminOnlyFields(db) {
    const fields = new Set(BUILTIN_SUPERADMIN_ONLY_TENANT_FIELDS);

    const readFieldsFromDoc = (doc) => {
      if (!doc || typeof doc !== "object") return;
      addTenantConfigFieldNamesToSet(fields, doc.fields);
      addTenantConfigFieldNamesToSet(fields, doc.superadminOnlyFields);
      addTenantConfigFieldNamesToSet(fields, doc.superadmin_only_fields);
      addTenantConfigFieldNamesToSet(fields, doc.readonlyFields);
      addTenantConfigFieldNamesToSet(fields, doc.readonly_fields);

      const explicitField = doc.field || doc.key || doc.name || doc.variable || doc.varName || doc.var_name;
      if (
        explicitField &&
        (doc.superadminOnly === true ||
          doc.superadmin_only === true ||
          doc.onlySuperadmin === true ||
          doc.only_superadmin === true ||
          doc.readonlyForAdmin === true ||
          doc.readonly_for_admin === true ||
          String(doc.role || "").toLowerCase() === "superadmin")
      ) {
       addTenantConfigFieldNamesToSet(fields, explicitField);
      }

      const id = String(doc._id || "").trim();
      if (
        id &&
        !id.startsWith("__") &&
        id !== "superadmin_only_fields" &&
        (doc.superadminOnly === true ||
          doc.superadmin_only === true ||
          doc.onlySuperadmin === true ||
          doc.only_superadmin === true ||
          doc.readonlyForAdmin === true ||
          doc.readonly_for_admin === true ||
          String(doc.role || "").toLowerCase() === "superadmin")
      ) {
        addTenantConfigFieldNamesToSet(fields, id);
      }
    };


    // Documento principal administrado desde el panel Dominio Config.
    // Si existe, es la fuente de verdad para poder marcar/desmarcar sin que
    // reglas viejas por variable queden forzando campos protegidos.
    try {
      const primary = await db.collection("tenant_config_field_rules").findOne({ _id: "superadmin_only_fields" });
      if (primary && (
        Array.isArray(primary.fields) ||
        Array.isArray(primary.superadminOnlyFields) ||
        Array.isArray(primary.superadmin_only_fields)
      )) {
        readFieldsFromDoc(primary);
        return Array.from(fields).filter(Boolean).sort();
      }
    } catch (e) {
      console.warn("[tenant-config] no se pudo leer regla principal de tenant_config_field_rules:", e?.message || e);
    }


    try {
      const docs = await db.collection("tenant_config_field_rules").find({
        $or: [
          { _id: "superadmin_only_fields" },
          { superadminOnly: true },
          { superadmin_only: true },
          { onlySuperadmin: true },
          { only_superadmin: true },
          { readonlyForAdmin: true },
          { readonly_for_admin: true },
          { role: "superadmin" },
        ]
      }).limit(2000).toArray();
      docs.forEach(readFieldsFromDoc);
    } catch (e) {
      console.warn("[tenant-config] no se pudieron leer reglas de tenant_config_field_rules:", e?.message || e);
    }

    try {
      const docs = await db.collection("settings").find({
        _id: {
         $in: [
            "tenant_config_superadmin_only_fields",
            "tenant_config_field_rules",
            "tenant_config_field_permissions",
          ]
        }
      }).limit(20).toArray();
      docs.forEach(readFieldsFromDoc);
    } catch (e) {
      console.warn("[tenant-config] no se pudieron leer reglas desde settings:", e?.message || e);
    }

    return Array.from(fields).filter(Boolean).sort();
  }

  function parseTenantConfigSuperadminOnlyFieldsPayload(value) {
    let raw = value;
    if (typeof raw === "string") {
      try { raw = JSON.parse(raw); } catch { raw = raw.split(","); }
    }
    const out = new Map();
    const add = (v) => {
      const name = String(v || "").trim();
     const norm = normalizeTenantConfigFieldName(name);
      if (norm) out.set(norm, name);
    };
    if (Array.isArray(raw)) raw.forEach(add);
    else if (raw && typeof raw === "object") {
      for (const [k, v] of Object.entries(raw)) {
        if (v === true || String(v || "").toLowerCase() === "true" || String(v || "").toLowerCase() === "superadmin") add(k);
      }
    }
    return Array.from(out.values()).sort((a, b) => a.localeCompare(b, "es", { sensitivity: "base" }));
  }

  async function saveTenantConfigSuperadminOnlyFields(db, fields) {
    const clean = parseTenantConfigSuperadminOnlyFieldsPayload(fields);
    const now = new Date();
    await db.collection("tenant_config_field_rules").updateOne(
      { _id: "superadmin_only_fields" },
      {
        $setOnInsert: { createdAt: now },
        $set: { fields: clean, updatedAt: now }
      },
      { upsert: true }
    );
    return clean.map(normalizeTenantConfigFieldName).filter(Boolean).sort();
  }


 function tenantConfigIsSuperadminOnlyField(fieldName, superadminOnlyFields) {
    const key = normalizeTenantConfigFieldName(fieldName);
    if (!key) return false;
    if (key === 'api_aliases') return true;
    if ((superadminOnlyFields || []).includes('restaurant_features') && restaurantFields.some(f => f.feature && f.name === key)) return true;
    return new Set(Array.isArray(superadminOnlyFields) ? superadminOnlyFields.map(normalizeTenantConfigFieldName) : []).has(key);
  }

  function removeSuperadminOnlyFieldsFromData(data, superadminOnlyFields) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return {};
    const out = {};
    for (const [k, v] of Object.entries(data)) {
      if (tenantConfigIsSuperadminOnlyField(k, superadminOnlyFields)) continue;
      out[k] = v;
    }
    return out;
  }

  function pickSuperadminOnlyFieldsFromData(data, superadminOnlyFields) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return {};
    const out = {};
    for (const [k, v] of Object.entries(data)) {
      if (tenantConfigIsSuperadminOnlyField(k, superadminOnlyFields)) out[k] = v;
    }
    return out;
  }



  function tenantConfigAdminPage({ user, initialTenantId }) {
    const role = String(user?.role || "");
    const isSuper = role === "superadmin";
    const tenantId = String(initialTenantId || user?.tenantId || "default");

    return `
      <style>
        .small{font-size:14px;color:#64748b}
        .card{background:#fff;border:1px solid rgba(148,163,184,.22);border-radius:16px;padding:16px;box-shadow:0 10px 24px rgba(15,23,42,.06)}
        .btn,.btn2{height:40px;padding:0 14px;border-radius:12px;font-weight:700;font-size:14px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:8px}
        .btn{background:#0f3b68;color:#fff;border:1px solid #0f3b68}
        .btn:hover{filter:brightness(.98)}
        .btn2{background:#fff;color:#0f172a;border:1px solid rgba(148,163,184,.45)}
        .btnDanger{border-color:#fecaca;color:#b91c1c;background:#fff}
        .inp{width:100%;height:40px;border-radius:12px;border:1px solid rgba(148,163,184,.45);padding:0 12px;font-size:14px;box-sizing:border-box;background:#fff;color:#0f172a}
        .tbl{width:100%;border-collapse:separate;border-spacing:0}
        .tbl th,.tbl td{padding:12px 10px;border-bottom:1px solid rgba(148,163,184,.22);text-align:left;vertical-align:middle}
        .tbl thead th{font-size:13px;color:#0f172a;background:#f8fafc;position:sticky;top:0}
        .tbl tbody tr:last-child td{border-bottom:none}
        .msg{padding:10px 12px;border-radius:12px;font-size:14px}
        .msg.ok{background:#ecfdf5;color:#166534;border:1px solid #bbf7d0}
        .msg.err{background:#fef2f2;color:#991b1b;border:1px solid #fecaca}
        .actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
        .tc-toolbar{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px}
        .tc-listwrap{overflow:auto;border:1px solid rgba(148,163,184,.35);border-radius:12px;margin-top:10px}
        .tc-modal-backdrop{position:fixed;inset:0;background:rgba(15,23,42,.55);display:none;align-items:center;justify-content:center;padding:20px;z-index:2000}
        .tc-modal-backdrop.open{display:flex}
        .tc-modal{width:min(960px,100%);max-height:min(88vh,900px);overflow:auto;background:#fff;border-radius:16px;box-shadow:0 20px 60px rgba(15,23,42,.32);border:1px solid rgba(148,163,184,.28)}
        .tc-modal-head{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:16px 18px;border-bottom:1px solid rgba(148,163,184,.22);position:sticky;top:0;background:#fff;z-index:1}
        .tc-modal-body{padding:16px 18px 18px}
        .tc-close{height:40px;border:1px solid rgba(148,163,184,.35);background:#fff;border-radius:12px;padding:0 12px;cursor:pointer;font-weight:700}
        .tc-meta{margin-top:10px;color:#64748b;font-size:12px}
        .tc-protected td{background:#f8fafc;color:#64748b}
        .tc-protected .inp{background:#eef2f7;color:#64748b;border-color:#cbd5e1}
        .tc-protected button[data-rm]{opacity:.45;cursor:not-allowed}
        .tc-rule-cell{white-space:nowrap}
        .tc-rule-label{display:inline-flex;align-items:center;gap:8px;font-size:12px;color:#475569;font-weight:800}
        .tc-rule-label input{width:auto;height:auto;margin:0}
        .tc-row-actions{display:flex;align-items:center;gap:6px;white-space:nowrap}
        .tc-help-btn{width:34px;height:34px;padding:0;border-radius:50%;font-size:16px;color:#0f3b68;border-color:#93c5fd;background:#eff6ff}
        .tc-help-modal{width:min(560px,100%);background:#fff;border-radius:16px;box-shadow:0 20px 60px rgba(15,23,42,.36);border:1px solid rgba(148,163,184,.28)}
        .tc-help-text{white-space:pre-line;line-height:1.5;color:#334155}
        body.dark .card{background:#0f172a;border-color:rgba(148,163,184,.18)}
        body.dark .btn2, body.dark .inp, body.dark .tc-close{background:#111827;color:#e5e7eb;border-color:rgba(148,163,184,.28)}
        body.dark .tbl thead th{background:#111827;color:#e5e7eb}
        body.dark .tbl th, body.dark .tbl td{border-bottom-color:rgba(148,163,184,.16)}
        body.dark .tc-modal{background:#0f172a;border-color:rgba(148,163,184,.22)}
        body.dark .tc-modal-head{background:#0f172a;border-bottom-color:rgba(148,163,184,.18)}
        body.dark .tc-help-modal{background:#0f172a;color:#e5e7eb;border-color:rgba(148,163,184,.22)}
      </style>

      <div class="tc-toolbar">
           <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <button class="btn2" type="button" id="tc_btnReload">Actualizar</button>
          ${isSuper ? `<button class="btn" type="button" id="tc_btnNew">Nuevo dominio</button>` : ``}
          <div class="small">${isSuper ? "Superadmin" : "Admin"} · dominio: <b>${htmlEscape(tenantId)}</b></div>
       </div>
      </div>

      <div id="tc_msg" style="margin:10px 0"></div>

      <div class="card">
        <h3 style="margin:0 0 8px">Dominios</h3>
        <div class="small">Se listan al ingresar. Usá “Editar” para abrir la configuración en un modal.</div>
        <div class="tc-listwrap">
          <table class="tbl" style="margin:0">
            <thead>
              <tr>
                <th>Dominio</th>
                <th>Dominios secundarios</th>
                <th>Empresa</th>
                <th>Número</th>
                <th>TAG deseado</th>
                <th>Updated</th>
                <th style="width:1%"></th>
              </tr>
            </thead>
            <tbody id="tc_list">
              <tr><td colspan="7" class="small">Cargando...</td></tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="tc-modal-backdrop" id="tc_modalBackdrop" aria-hidden="true">
        <div class="tc-modal" role="dialog" aria-modal="true" aria-labelledby="tc_modalTitle">
          <div class="tc-modal-head">
            <div>
               <div id="tc_modalTitle" style="font-weight:700;font-size:18px">Editar dominio</div>
              <div class="small">Modificá campos libres y guardá la configuración.</div>
            </div>
            <button class="tc-close" type="button" id="tc_btnCloseModal">Cerrar</button>
          </div>
          <div class="tc-modal-body">
            <form id="tc_form">
              <label class="small">Dominio</label>
              <input class="inp" id="tc_tenant" name="tenantId" value="${htmlEscape(tenantId)}" ${isSuper ? "" : "readonly"} placeholder="default"/>
              <label class="small" for="tc_aliases" style="display:block;margin-top:10px">Dominios secundarios</label>
              <input class="inp" id="tc_aliases" name="apiAliases" ${isSuper ? "" : "readonly"} placeholder="Ej.: NEA1, NEA2" autocomplete="off"/>
              <div class="small" style="margin-top:5px">Se separan con comas. Consultar cualquiera de estos dominios devuelve la información del dominio principal. Sólo el superadmin puede cambiarlos.</div>
              ${isSuper ? `
              <div id="tc_copyWrap" style="margin-top:10px">
                <label class="small">Copiar configuración desde</label>
                <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap">
                  <select class="inp" id="tc_copyFrom" style="flex:1 1 280px">
                    <option value="">Seleccionar dominio…</option>
                  </select>
                  <button class="btn2" type="button" id="tc_btnCopy">Copiar</button>
                </div>
                <div class="small" style="margin-top:6px">Carga los campos del dominio seleccionado para crear uno nuevo o reutilizarlos en el actual.</div>
              </div>` : ``}

              <div class="small" style="margin-top:10px; color:#64748b">Campos</div>
              <div style="overflow:auto; border:1px solid rgba(148,163,184,.35); border-radius:12px">
                <table class="tbl" style="margin:0">
                  <thead>
                    <tr>
                      <th style="width:34%">Campo</th>
                      <th>Valor</th>
                      ${isSuper ? `<th style="width:150px">Permiso</th>` : ``}
                      <th style="width:1%"></th>
                    </tr>
                  </thead>
                  <tbody id="tc_fields"></tbody>
                </table>
              </div>

              <div class="actions" style="margin-top:12px">
                <button class="btn" type="submit" id="tc_btnSave">Guardar</button>
                <button class="btn2" type="button" id="tc_btnAdd">Agregar campo</button><button class="btn2" type="button" id="tc_btnRestaurant">Variables restaurante y logo</button><datalist id="tc_restaurantFields">${restaurantFields.map(f => `<option value="${f.name}">${f.help}</option>`).join('')}</datalist>
                <button class="btn2" type="button" id="tc_btnAddTag">Agregar TAG versión</button>
                <button class="btn2" type="button" id="tc_btnAddTokenCosts">Agregar tarifas tokens</button>
                <button class="btn2" type="button" id="tc_btnQueueCounter" title="Configura si la numeración del turnero vuelve a 001 cada día o continúa entre días.">Numeración del turnero</button>
                <button class="btn2" type="button" id="tc_btnAddWwebRetention" title="Agrega wweb_message_log_retention_days. 0 o campo ausente = no borrar; 30 = conservar 30 días.">Retención historial WWeb</button>
                <button class="btn2" type="button" id="tc_btnAddApiMessageWindows" title="Configura minutos y valor por ventana para mensajes enviados por ConsultaApiMensajes.">Ventanas API Mensajes</button>
                <button class="btn2" type="button" id="tc_btnAddApiDailyLimit" title="Máximo de mensajes salientes automáticos por día. 0 significa sin límite.">Límite diario API</button>
                <button class="btn2" type="button" id="tc_btnAddApiRiskFilters" title="Agrega el límite para números sin contacto o historial y el requisito de seguridad.">Filtros de riesgo API</button>
                <button class="btn2" type="button" id="tc_btnAddApiCircuit" title="Configura el corte automático por falta de respuesta y fallos consecutivos.">Circuit breaker API</button>
                <button class="btn2" type="button" id="tc_btnClear">Limpiar</button>
                ${isSuper ? `<button class="btn2 btnDanger" type="button" id="tc_btnDelete">Eliminar</button>` : ``}
              </div>

              <div class="tc-meta" id="tc_meta"></div>
              <div class="card" id="tc_apiMetrics" style="margin-top:12px"><b>Métricas de permisos (hoy)</b><div class="small" id="tc_apiMetricsBody" style="margin-top:6px">Seleccioná un dominio.</div></div>
            </form>
          </div>
        </div>
      </div>

      <div class="tc-modal-backdrop" id="tc_helpBackdrop" aria-hidden="true">
        <div class="tc-help-modal" role="dialog" aria-modal="true" aria-labelledby="tc_helpTitle">
          <div class="tc-modal-head">
            <div id="tc_helpTitle" style="font-weight:700;font-size:18px">Ayuda del campo</div>
            <button class="tc-close" type="button" id="tc_btnCloseHelp">Cerrar</button>
          </div>
          <div class="tc-modal-body">
            <div class="small" id="tc_helpField" style="font-weight:800;margin-bottom:8px"></div>
            <div class="tc-help-text" id="tc_helpText"></div>
          </div>
        </div>
      </div>

      <script>
      (function(){
        const isSuper = ${isSuper ? "true" : "false"};
        const msgEl = document.getElementById('tc_msg');
        const form = document.getElementById('tc_form');
        const tenantEl = document.getElementById('tc_tenant');
        const aliasesEl = document.getElementById('tc_aliases');
        const fieldsEl = document.getElementById('tc_fields');
        const listEl = document.getElementById('tc_list');
        const metaEl = document.getElementById('tc_meta');
        const btnAdd = document.getElementById('tc_btnAdd');
        const btnAddTag = document.getElementById('tc_btnAddTag');
        const btnAddTokenCosts = document.getElementById('tc_btnAddTokenCosts');
        const btnQueueCounter = document.getElementById('tc_btnQueueCounter');
        const btnAddWwebRetention = document.getElementById('tc_btnAddWwebRetention');
        const btnAddApiMessageWindows = document.getElementById('tc_btnAddApiMessageWindows');
        const btnAddApiDailyLimit = document.getElementById('tc_btnAddApiDailyLimit');
        const btnAddApiRiskFilters = document.getElementById('tc_btnAddApiRiskFilters');
        const btnAddApiCircuit = document.getElementById('tc_btnAddApiCircuit');
        const apiMetricsBody = document.getElementById('tc_apiMetricsBody');
        const btnClear = document.getElementById('tc_btnClear');
        const btnReload = document.getElementById('tc_btnReload');
        const btnNew = document.getElementById('tc_btnNew');
        const btnDelete = document.getElementById('tc_btnDelete');
        const copyFromEl = document.getElementById('tc_copyFrom');
        const btnCopy = document.getElementById('tc_btnCopy');
        const modalBackdrop = document.getElementById('tc_modalBackdrop');
        const btnCloseModal = document.getElementById('tc_btnCloseModal');
        const modalTitle = document.getElementById('tc_modalTitle');
        const helpBackdrop = document.getElementById('tc_helpBackdrop');
        const btnCloseHelp = document.getElementById('tc_btnCloseHelp');
        const helpField = document.getElementById('tc_helpField');
        const helpText = document.getElementById('tc_helpText');

        const restaurantDefs = ${JSON.stringify(restaurantFields)};
        const fieldHelp = {
          ...Object.fromEntries(restaurantDefs.map(f => [f.name, f.help])),
          nom_emp:'Nombre de la empresa que se muestra en paneles y mensajes.', numero:'Número de WhatsApp asociado al dominio, con código de país.', release_tag:'Versión del script cliente que debe instalar automáticamente este dominio.', queue_counter_reset_daily:'Controla la numeración del turnero. true: cada sección vuelve a 001 al comenzar un nuevo día. false: la numeración continúa desde el último número utilizado, aunque cambie la fecha.', version:'Versión informativa reportada por la instalación.', script:'Nombre del script principal del cliente.', puerto:'Puerto HTTP local utilizado por el agente.', direccion:'Dirección o ubicación informativa de la empresa.', dsn:'Nombre del origen ODBC usado para conectar con Manager.', headless:'Define si el navegador de WhatsApp Web se ejecuta sin ventana visible.', wweb_engine:'Motor de WhatsApp Web. Valores habituales: wwebjs o baileys.', habilitar_bot:'Activa o desactiva el procesamiento automático de mensajes entrantes.', habilitar_consulta_mensajes:'Activa la consulta y envío de mensajes pendientes desde la API.', habilitar_mensajes_info:'Activa el procesamiento del origen local es_mensajes.', habilitar_odbc_manager:'Habilita la conexión ODBC con la base de Manager.',
          api:'URL del API principal que procesa mensajes entrantes.', api2:'URL del API que consulta mensajes salientes pendientes.', api3:'URL del API que actualiza el estado de los destinatarios.', actualiza:'URL alternativa o histórica usada para actualizar estados.', key:'Clave utilizada para autenticar las APIs de mensajes.', api_mensajes_alta:'URL que registra nuevos mensajes en Api_Mensajes/Alta.', api_mensajes_alta_key:'Clave de autenticación específica del API de Alta.', api_mensajes_alta_nro_tel_from:'Número emisor utilizado al registrar mensajes mediante Alta.', compra_mensajes_usar_api_alta:'Si es true, las notificaciones de compra se registran en el API de Alta; si es false, se envían directamente por WhatsApp.', entrega_mensajes_usar_api_alta:'Si es true, las notificaciones de entrega se registran en el API de Alta; si es false, se envían directamente por WhatsApp.', es_mensajes_usar_api_alta:'Si es true, los registros de es_mensajes se envían mediante el API de Alta; si es false, el script los envía directamente por WhatsApp, incluyendo el adjunto con el texto como descripción.',
          api_mensajes_confirmacion_habilitada:'Activa la solicitud de permiso antes de enviar mensajes automáticos.', api_mensajes_confirmacion_prioridades:'Lista de prioridades que requieren confirmación. Ejemplo: [3]. Si no existe, se confirman todas.', api_mensajes_confirmacion_mensaje:'Texto principal utilizado para solicitar autorización al cliente.', api_mensajes_confirmacion_mensajes:'Lista de variantes del mensaje de autorización; el cliente elige una para evitar repeticiones.', api_mensajes_confirmacion_respuestas_ok:'Respuestas que se consideran autorización, por ejemplo OK, SI o SÍ.', api_mensajes_confirmacion_reenviar_ms:'Tiempo en milisegundos antes de permitir otra solicitud de autorización.', api_mensajes_confirmacion_validez_ms:'Duración en milisegundos de una autorización concedida.', api_mensajes_respuestas_baja:'Palabras que solicitan exclusión permanente; se evalúan según las reglas de BAJA.',
          api_mensajes_limite_diario:'Máximo diario de mensajes automáticos. 0 significa sin límite.', api_mensajes_limite_no_contactos:'Máximo diario de solicitudes a números sin contacto ni historial.', api_mensajes_requerir_contacto_o_historial:'Exige contacto agendado o conversación previa cuando no se usa confirmación.', api_mensajes_historial_whatsapp_limite:'Cantidad máxima de mensajes del chat que se revisan para buscar historial u OK.', api_mensajes_circuit_min_muestra:'Cantidad mínima de solicitudes evaluadas antes de activar el circuit breaker.', api_mensajes_circuit_sin_respuesta_ratio:'Proporción de solicitudes sin respuesta que detiene el lote. Rango: 0 a 1.', api_mensajes_circuit_antiguedad_ms:'Antigüedad mínima, en milisegundos, para considerar una solicitud sin respuesta.', api_mensajes_circuit_fallos_consecutivos:'Cantidad de fallos consecutivos que detiene temporalmente el lote.',
          api_mensajes_window_minutes:'Duración en minutos de la ventana usada para métricas o facturación.', api_mensajes_window_value:'Valor monetario asignado a cada ventana de mensajes.', api_mensajes_window_currency:'Moneda usada para valorar las ventanas, por ejemplo ARS o USD.', consulta_mensajes_respetar_horarios:'Si es true, la consulta de mensajes respeta los horarios configurados.', seg_desde:'Extremo del rango de espera entre envíos al mismo número, en milisegundos.', seg_hasta:'Otro extremo del rango de espera entre envíos al mismo número, en milisegundos.', seg_desde2:'Extremo del rango de espera entre clientes diferentes, en milisegundos.', seg_hasta2:'Otro extremo del rango de espera entre clientes diferentes, en milisegundos.', seg_msg:'Espera general o última espera calculada entre mensajes, en milisegundos.', seg_tele:'Pausa base del ciclo de telemarketing o consultas, en milisegundos.',
          heartbeat_ms:'Frecuencia en milisegundos con que el cliente informa que sigue activo.', lease_ms:'Duración del permiso de ejecución exclusivo antes de considerarlo vencido.', panel_restart_mode:'Modo utilizado por el panel para reiniciar el agente.', control_api_enabled:'Habilita la API remota de control del cliente.', control_api_url:'Dirección de la API remota de control.', control_api_token:'Token secreto de acceso a la API de control.', wweb_message_log_retention_days:'Días que se conserva el historial técnico de WhatsApp Web. 0 significa no eliminar.',
          OPENAI_MAX_TOKENS:'Máximo de tokens que puede generar el modelo en una respuesta.', OPENAI_TEMPERATURE:'Nivel de variación de las respuestas del modelo.', CHAT_MODEL:'Modelo utilizado para conversaciones de texto.', VISION_MODEL:'Modelo utilizado para analizar imágenes.', OPENAI_TRANSCRIBE_MODEL:'Modelo utilizado para transcribir audios.', help_enabled:'Activa las herramientas internas de ayuda basadas en IA.',
          telegram_bot_token:'Token secreto del bot de Telegram.', telegram_bot_username:'Nombre público del bot de Telegram.', email_err:'Correo que recibe avisos de error.', cant_lim:'Cantidad límite utilizada por procesos históricos del cliente.', time_cad:'Tiempo de caducidad de esperas conversacionales, en milisegundos.', msg_inicio:'Mensaje mostrado al iniciar una interacción.', msg_fin:'Mensaje utilizado al finalizar una interacción.', msg_can:'Mensaje de cancelación.', msg_cad:'Mensaje enviado cuando una interacción caduca.', msg_lim:'Mensaje mostrado al alcanzar un límite.', tl_activo:'Activa el componente histórico de Telegram.', ws_activo:'Activa el componente histórico de WhatsApp.'
        };

        function fieldHelpDescription(name){
          const raw = String(name || '').trim();
          if (raw === 'api_mensajes_limite_unidad') return 'clientes: cuenta destinatarios distintos por día y emisor (agente 4.05.17 o superior). mensajes: cuenta cada envío automático.';
          if (raw === 'api_mensajes_limite_diario') return 'Máximo diario según api_mensajes_limite_unidad. Con clientes, los envíos repetidos al mismo destinatario no consumen nuevos cupos. 0: sin límite.';
          if (!raw) return 'Ingresá el nombre del campo para consultar su función.';
          if (fieldHelp[raw]) return fieldHelp[raw];
          const lower = raw.toLowerCase();
          const exact = Object.keys(fieldHelp).find(k => k.toLowerCase() === lower);
          if (exact) return fieldHelp[exact];
          if (lower.startsWith('token_cost_')) return 'Costo real por cada 1.000 tokens para esta modalidad; se usa en métricas internas.';
          if (lower.startsWith('token_charge_')) return 'Importe a cobrar por cada 1.000 tokens para esta modalidad.';
          if (lower.includes('api_key') || lower.endsWith('_key') || lower.endsWith('_token')) return 'Credencial secreta utilizada para autenticar el servicio indicado por el nombre del campo.';
          if (lower.includes('api_url') || lower.endsWith('_url') || lower === 'api') return 'URL del servicio externo indicado por el nombre del campo.';
          if (lower.endsWith('_ms')) return 'Tiempo expresado en milisegundos que controla la función indicada por el nombre del campo.';
          if (lower.startsWith('fleteros_')) return 'Configuración de la integración con el sistema de fleteros.';
          if (lower.startsWith('tl_')) return 'Configuración histórica del componente Telegram local.';
          return 'Campo personalizado del dominio. Su valor se entrega al cliente y su función depende del módulo que lo consume.';
        }

        function openFieldHelp(name){
          const field = String(name || '').trim();
          helpField.textContent = field || 'Campo sin nombre';
          helpText.textContent = fieldHelpDescription(field);
          helpBackdrop.classList.add('open');
          helpBackdrop.setAttribute('aria-hidden','false');
        }
        function closeFieldHelp(){ helpBackdrop.classList.remove('open'); helpBackdrop.setAttribute('aria-hidden','true'); }

        let currentId = null;
        let currentDocMeta = null;
        let tenantListCache = [];
        let superadminOnlyFields = new Set();

        function esc(s){
          return String(s||'').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
        }
        function setMsg(type, text){
          if(!text){ msgEl.innerHTML=''; return; }
          msgEl.innerHTML = '<div class="msg '+(type==='ok'?'ok':'err')+'">'+esc(text)+'</div>';
        }

        function normalizeValueForInput(v){
          if (v === null || v === undefined) return '';
          if (typeof v === 'string') return v;
          try { return JSON.stringify(v); } catch { return String(v); }
        }

        function parseValue(raw){
          const s = String(raw ?? '').trim();
          if (s === '') return '';
          if (/^(true|false)$/i.test(s)) return /^true$/i.test(s);
          if (/^-?\\d+(\\.\\d+)?$/.test(s)) return Number(s);
          if ((s.startsWith('{') && s.endsWith('}')) || (s.startsWith('[') && s.endsWith(']')) || (s.startsWith('"') && s.endsWith('"'))) {
            try { return JSON.parse(s); } catch (e) {}
          }
          return s;
        }

        function openModal(title){
          modalTitle.textContent = title || 'Editar dominio';
          modalBackdrop.classList.add('open');
          modalBackdrop.setAttribute('aria-hidden', 'false');
          setTimeout(() => { try { tenantEl.focus(); } catch (e) {} }, 30);
        }
        function closeModal(){
          modalBackdrop.classList.remove('open');
          modalBackdrop.setAttribute('aria-hidden', 'true');
        }

        function normalizeFieldName(name){
          return String(name || '').trim().toLowerCase();
        }

        function syncSuperadminOnlyFields(fields){
          superadminOnlyFields = new Set((Array.isArray(fields) ? fields : []).map(normalizeFieldName).filter(Boolean));
          refreshProtectedRows();
        }

        function isFieldMarkedSuperadminOnly(name){
          const key = normalizeFieldName(name);
          return !!key && (superadminOnlyFields.has(key) || (superadminOnlyFields.has('restaurant_features') && restaurantDefs.some(f => f.feature && f.name === key)));
         }

        function isSuperadminOnlyField(name){
          return !isSuper && isFieldMarkedSuperadminOnly(name);
        }

        function applyRowProtection(tr){
          if (!tr) return;
          const keyInput = tr.querySelector('[data-k]');
          const valInput = tr.querySelector('[data-v]');
          const rmBtn = tr.querySelector('[data-rm]');
          const ruleCheck = tr.querySelector('[data-superonly]');
          const fieldName = String(keyInput && keyInput.value || '').trim();
          const locked = isSuperadminOnlyField(fieldName);

          if (ruleCheck) {
            if (ruleCheck.getAttribute('data-user-touched') !== '1') {
              ruleCheck.checked = isFieldMarkedSuperadminOnly(fieldName);
            }
            ruleCheck.disabled = !isSuper || !fieldName;
          }


          tr.classList.toggle('tc-protected', locked);
          tr.setAttribute('data-protected', locked ? '1' : '0');
          if (keyInput) keyInput.readOnly = locked;
          if (valInput) valInput.readOnly = locked;
          if (rmBtn) {
            rmBtn.disabled = locked;
            rmBtn.title = locked ? 'Campo solo modificable por superadmin' : '';
          }

              }
        function refreshProtectedRows(){
          Array.from(fieldsEl.querySelectorAll('tr')).forEach(applyRowProtection);
        }

        function addRow(key='', value=''){
          const tr = document.createElement('tr');
          tr.innerHTML =
            '<td><input class="inp" data-k list="tc_restaurantFields" value="' + esc(key) + '" placeholder="campo"/></td>' +
            '<td><input class="inp" data-v value="' + esc(value) + '" placeholder="valor"/></td>' +
            (isSuper ? '<td class="tc-rule-cell"><label class="tc-rule-label" title="Permiso restringido"><input type="checkbox" data-superonly aria-label="Permiso restringido"/></label></td>' : '') +
            '<td><div class="tc-row-actions"><button class="btn2 tc-help-btn" type="button" data-help aria-label="Ayuda del campo" title="Ayuda">?</button><button class="btn2" type="button" data-rm>✕</button></div></td>';
          
          tr.querySelector('[data-rm]').addEventListener('click', ()=> { if (tr.getAttribute('data-protected') !== '1') tr.remove(); });
          const keyInput = tr.querySelector('[data-k]');
          tr.querySelector('[data-help]').addEventListener('click', ()=> openFieldHelp(keyInput && keyInput.value));
          const valInput = tr.querySelector('[data-v]');
          const ruleCheck = tr.querySelector('[data-superonly]');
          if (String(key || '').trim().toLowerCase() === 'api_mensajes_limite_diario' && valInput) {
            valInput.type = 'number';
            valInput.min = '0';
            valInput.step = '1';
            valInput.title = 'Máximo diario de mensajes salientes automáticos. 0 = sin límite.';
          }
          if (String(key || '').trim().toLowerCase() === 'api_mensajes_limite_no_contactos' && valInput) {
            valInput.type = 'number';
            valInput.min = '0';
            valInput.step = '1';
            valInput.title = 'Máximo diario de solicitudes de permiso a números no agendados y sin conversación entrante previa. 0 = sin límite específico.';
          }
          if (String(key || '').trim().toLowerCase() === 'api_mensajes_requerir_contacto_o_historial' && valInput) {
            valInput.title = 'true obliga a tener contacto o historial cuando la confirmación previa está deshabilitada.';
          }
          if (String(key || '').trim().toLowerCase() === 'api_mensajes_historial_whatsapp_limite' && valInput) {
            valInput.type = 'number';
            valInput.min = '1';
            valInput.max = '500';
            valInput.step = '1';
            valInput.title = 'Cantidad máxima de mensajes recientes a revisar en el historial del chat (1 a 500).';
          }
          if (keyInput) {
            keyInput.addEventListener('input', ()=> applyRowProtection(tr));
            keyInput.addEventListener('blur', ()=> applyRowProtection(tr));
          }
          if (ruleCheck) {
            ruleCheck.addEventListener('change', ()=> ruleCheck.setAttribute('data-user-touched', '1'));
          }
          fieldsEl.appendChild(tr);
          applyRowProtection(tr);
          return tr;
        }

        function findFieldRow(fieldName){
          const want = String(fieldName || '').trim().toLowerCase();
          return Array.from(fieldsEl.querySelectorAll('tr')).find(tr => {
            const k = String(tr.querySelector('[data-k]')?.value || '').trim().toLowerCase();
            return k === want;
          }) || null;
        }

        function ensureFieldRow(fieldName, value){
          let row = findFieldRow(fieldName);
          if (!row) row = addRow(fieldName, value);
          const keyInput = row.querySelector('[data-k]');
          const valInput = row.querySelector('[data-v]');
          if (keyInput) keyInput.value = fieldName;
          if (valInput && (valInput.value === '' || String(valInput.value).trim() === '')) valInput.value = value || '';
          try { valInput && valInput.focus(); } catch (e) {}
          return row;
        }

        function addTokenCostFields(){
          const defs = [
            ...(isSuper ? [
              ['token_cost_chat_input_per_1k', '0'],
              ['token_cost_chat_output_per_1k', '0'],
              ['token_cost_audio_input_per_1k', '0'],
              ['token_cost_audio_output_per_1k', '0'],
              ['token_cost_help_input_per_1k', '0.0002'],
              ['token_cost_help_output_per_1k', '0.0012']
            ] : []),
            ['token_charge_chat_input_per_1k', '0'],
            ['token_charge_chat_output_per_1k', '0'],
            ['token_charge_audio_input_per_1k', '0'],
            ['token_charge_audio_output_per_1k', '0'],
            ['token_charge_help_input_per_1k', '0'],
            ['token_charge_help_output_per_1k', '0']
          ];
          defs.forEach(([field, value]) => ensureFieldRow(field, value));
        }

        function setFieldsFromDoc(doc){
          fieldsEl.innerHTML = '';
          aliasesEl.value = Array.isArray(doc?.api_aliases) ? doc.api_aliases.join(', ') : '';
          const entries = Object.entries(doc || {}).filter(([key]) => key !== 'api_aliases');
          if (!entries.length) addRow('', '');
          for (const [k,v] of entries) addRow(k, normalizeValueForInput(v));
          refreshProtectedRows();
        }

        function renderCopyOptions(items){
          if (!copyFromEl) return;
          const currentTenant = String(tenantEl && tenantEl.value || '').trim();
          const opts = ['<option value="">Seleccionar dominio…</option>']
            .concat((Array.isArray(items) ? items : []).map(function(it){
              const id = String(it && it._id || '').trim();
              if (!id) return '';
              const disabled = (currentTenant && id === currentTenant) ? ' disabled' : '';
              const company = String(it && it.nom_emp || '').trim();
              const label = company ? (id + ' · ' + company) : id;
              return '<option value="' + esc(id) + '"' + disabled + '>' + esc(label) + '</option>';
            }).filter(Boolean));
          copyFromEl.innerHTML = opts.join('');
        }

        async function copyFromTenant(sourceTenantId){
          const sourceId = String(sourceTenantId || '').trim();
          if (!sourceId) throw new Error('Seleccioná un dominio para copiar.');
          const j = await apiGet(sourceId);
          const doc = j && j.item ? j.item : null;
          if (!doc) throw new Error('No existe configuración para el dominio origen.');
          setFieldsFromDoc(doc.data || {});
          aliasesEl.value = '';
          renderMeta({ createdAt: doc.createdAt, updatedAt: doc.updatedAt });
          return doc;
        }

        function collectDoc(){
          const doc = {};
          const keys = new Set();
          const rows = Array.from(fieldsEl.querySelectorAll('tr'));
          for (const r of rows) {
            const k = String(r.querySelector('[data-k]')?.value || '').trim();
            const vRaw = r.querySelector('[data-v]')?.value;
            if (!k) continue;
            if (isSuperadminOnlyField(k)) continue;
            if (keys.has(k)) throw new Error('Campo duplicado: ' + k);
            keys.add(k);
            const parsed = parseValue(vRaw);
            if (k.toLowerCase() === 'api_mensajes_limite_diario') {
              if (!Number.isInteger(parsed) || parsed < 0) {
                throw new Error('api_mensajes_limite_diario debe ser un número entero mayor o igual a 0.');
              }
            }
            if (k.toLowerCase() === 'api_mensajes_limite_no_contactos') {
              if (!Number.isInteger(parsed) || parsed < 0) {
                throw new Error('api_mensajes_limite_no_contactos debe ser un número entero mayor o igual a 0.');
              }
            }
            if (k.toLowerCase() === 'api_mensajes_requerir_contacto_o_historial' && typeof parsed !== 'boolean') {
              throw new Error('api_mensajes_requerir_contacto_o_historial debe ser true o false.');
            }
            if (k.toLowerCase() === 'api_mensajes_historial_whatsapp_limite') {
              if (!Number.isInteger(parsed) || parsed < 1 || parsed > 500) {
                throw new Error('api_mensajes_historial_whatsapp_limite debe ser un entero entre 1 y 500.');
              }
            }
            if (k.toLowerCase() === 'api_mensajes_circuit_sin_respuesta_ratio') {
              if (parsed === '') {
                // Vacío: quitar la personalización y usar el valor por defecto del cliente.
                continue;
              }
              if (typeof parsed !== 'number' || parsed < 0 || parsed > 1) throw new Error('api_mensajes_circuit_sin_respuesta_ratio debe estar entre 0 y 1.');
            }
            doc[k] = parsed;
          }
          if (isSuper) {
            const aliases = [...new Set(String(aliasesEl.value || '').split(/[\\s,;]+/).map(v => v.trim().toUpperCase()).filter(Boolean))];
            if (aliases.length > 50 || aliases.some(v => !/^[A-Z0-9_-]{2,80}$/.test(v) || v === String(tenantEl.value || '').trim().toUpperCase())) {
              throw new Error('Revisá los dominios secundarios: deben ser únicos, válidos y distintos del dominio principal.');
            }
            doc.api_aliases = aliases;
          }
          return doc;
        }

        function collectSuperadminOnlyFields(){
         if (!isSuper) return null;
          const out = [];
          const seen = new Set();
          Array.from(fieldsEl.querySelectorAll('tr')).forEach((r) => {
            const k = String(r.querySelector('[data-k]')?.value || '').trim();
            const checked = !!r.querySelector('[data-superonly]')?.checked;
            const norm = normalizeFieldName(k);
            if (k && checked && !seen.has(norm)) {
              seen.add(norm);
              out.push(k);
            }
          });
          return out;
        }


        async function apiList(){
          const r = await fetch('/api/tenant-config', { headers: { 'Accept':'application/json' }, credentials: 'same-origin' });
          const j = await r.json().catch(()=>null);
          if(!r.ok) throw new Error((j && (j.error||j.message)) || ('HTTP '+r.status));
          if (j && j.superadminOnlyFields) syncSuperadminOnlyFields(j.superadminOnlyFields);
          return j;
        }

        async function apiGet(tenantId){
          const r = await fetch('/api/tenant-config?tenantId='+encodeURIComponent(tenantId), { headers: { 'Accept':'application/json' }, credentials: 'same-origin' });
          const j = await r.json().catch(()=>null);
          if(!r.ok) throw new Error((j && (j.error||j.message)) || ('HTTP '+r.status));
          return j;
        }

        async function loadApiMetrics(tenantId){
          if (!apiMetricsBody) return;
          apiMetricsBody.textContent = 'Cargando…';
          try {
            const r = await fetch('/api/tenant-config/whatsapp-metrics?tenantId='+encodeURIComponent(tenantId), { headers:{'Accept':'application/json'}, credentials:'same-origin' });
            const j = await r.json().catch(()=>null);
            if (!r.ok) throw new Error((j && (j.error||j.message)) || ('HTTP '+r.status));
            const m = j.metrics || {};
            const exclusions = Array.isArray(j.exclusiones) ? j.exclusiones : [];
            apiMetricsBody.innerHTML = '<div>Solicitados: '+(m.solicitados||0)+' · OK: '+(m.ok||0)+' · BAJA: '+(m.baja||0)+' · Ignorados: '+(m.ignorados||0)+' · Fallos: '+(m.fallos||0)+' · Bloqueados/excluidos: '+(m.bloqueados||0)+'</div>'+
              '<div style="margin-top:6px"><b>Exclusión permanente:</b> '+(exclusions.length ? exclusions.map(x => esc(x.nroTel||'')+' ('+esc(x.motivo||'')+')').join(', ') : 'sin registros')+'</div>';
          } catch(e) { apiMetricsBody.textContent = 'No se pudieron cargar las métricas.'; }
        }

        async function apiSave(tenantId, doc, ruleFields){
          const body = new URLSearchParams();
          body.set('tenantId', tenantId);
          body.set('data', JSON.stringify(doc||{}));
          if (isSuper && Array.isArray(ruleFields)) {
            body.set('superadminOnlyFields', JSON.stringify(ruleFields));
          }
          const r = await fetch('/api/tenant-config', {
            method: 'POST',
            headers: { 'Content-Type':'application/x-www-form-urlencoded', 'Accept':'application/json' },
            credentials: 'same-origin',
            body
          });
          const j = await r.json().catch(()=>null);
          if(!r.ok || !j || j.ok !== true) {
            throw new Error((j && (j.error||j.message)) || ('HTTP '+r.status));
          }
          if (j && j.superadminOnlyFields) syncSuperadminOnlyFields(j.superadminOnlyFields);
          return j;
        }

        async function apiDelete(tenantId){
          const body = new URLSearchParams();
          body.set('tenantId', tenantId);
          const r = await fetch('/api/tenant-config', {
            method: 'DELETE',
            headers: { 'Content-Type':'application/x-www-form-urlencoded', 'Accept':'application/json' },
            credentials: 'same-origin',
            body
          });
          const j = await r.json().catch(()=>null);
          if(!r.ok) throw new Error((j && (j.error||j.message)) || ('HTTP '+r.status));
          return j;
        }

        function renderMeta(meta){
          currentDocMeta = meta || null;
          if (!meta) { metaEl.textContent = ''; return; }
          const parts = [];
          if (meta.createdAt) parts.push('createdAt: ' + meta.createdAt);
          if (meta.updatedAt) parts.push('updatedAt: ' + meta.updatedAt);
          metaEl.textContent = parts.join(' · ');
        }

        async function loadList(){
          try {
            const j = await apiList();
            const items = Array.isArray(j.items)
              ? j.items
              : (j && j.item && j.item._id
                  ? [{
                      _id: j.item._id,
                      nom_emp: (j.item.data && j.item.data.nom_emp) || '',
                      numero: (j.item.data && j.item.data.numero) || '',
                      release_tag: (j.item.data && (j.item.data.release_tag || j.item.data.version_tag || j.item.data.target_tag || '')) || '',
                      createdAt: j.item.createdAt || null,
                      updatedAt: j.item.updatedAt || null
                    }]
                  : []);
            tenantListCache = Array.isArray(items) ? items.slice() : [];
            renderCopyOptions(tenantListCache);
            if (!items.length) {
              listEl.innerHTML = '<tr><td colspan="7" class="small">No hay registros.</td></tr>';
              return;
            }
            listEl.innerHTML = items.map(it => {
              return '<tr>'+
                '<td><span class="pill">'+esc(it._id||'')+'</span></td>'+
                '<td>'+esc([...new Set([...(Array.isArray(it.api_aliases) ? it.api_aliases : []), ...(Array.isArray(it.wweb_domains) ? it.wweb_domains : [])])].join(', '))+'</td>'+
                '<td>'+esc(it.nom_emp||'')+'</td>'+
                '<td>'+esc(it.numero||'')+'</td>'+
                '<td><span class="pill">'+esc(it.release_tag || it.version_tag || it.target_tag || '-')+'</span></td>'+
                '<td class="small">'+esc(it.updatedAt||it.createdAt||'')+'</td>'+
                '<td><button class="btn2" type="button" data-edit="'+esc(it._id||'')+'">Editar</button></td>'+
              '</tr>';
            }).join('');

            listEl.querySelectorAll('button[data-edit]').forEach(btn=>{
              btn.addEventListener('click', async ()=>{
                const tid = btn.getAttribute('data-edit');
                if(!tid) return;
                tenantEl.value = tid;
                await loadCurrent(true);
              });
            });
          } catch (e) {
            console.error('[tenant_config] list error:', e);
            listEl.innerHTML = '<tr><td colspan="7" class="small">Error: '+esc(e?.message||String(e))+'</td></tr>';
          }
        }

        async function loadCurrent(openAfterLoad){
          setMsg('', '');
          const tid = String(tenantEl.value||'').trim();
          if (!tid) {
            currentId = null;
            renderMeta(null);
            setFieldsFromDoc({});
            if (openAfterLoad) openModal('Nuevo tenant');
            return;
          }
          try {
            const j = await apiGet(tid);
            currentId = j?.item?._id || tid;
            const doc = j?.item || null;
            if (!doc) {
              renderMeta(null);
              setFieldsFromDoc({});
              renderCopyOptions(tenantListCache);
              if (openAfterLoad) openModal('Nuevo tenant');
              setMsg('err', 'No existe configuración para ese tenant. Podés crearla con Guardar.');
              return;
            }
            renderMeta({ createdAt: doc.createdAt, updatedAt: doc.updatedAt });
            setFieldsFromDoc(doc.data || {});
            loadApiMetrics(tid);
            renderCopyOptions(tenantListCache);
            if (openAfterLoad) openModal('Editar dominio · ' + tid);
          } catch (e) {
            console.error('[tenant_config] get error:', e);
            setMsg('err', e?.message || String(e));
            setFieldsFromDoc({});
            renderMeta(null);
            renderCopyOptions(tenantListCache);
            if (openAfterLoad) openModal('Nuevo tenant');
          }
        }

        document.getElementById('tc_btnRestaurant').addEventListener('click', () => {
          const legacyRow = findFieldRow('restaurant_features');
          const legacy = legacyRow ? parseValue(legacyRow.querySelector('[data-v]').value) : {};
          restaurantDefs.forEach(def => {
            if (!isSuperadminOnlyField(def.name) && !findFieldRow(def.name)) {
              const value = def.feature && def.feature !== 'guestOrders' && typeof legacy?.[def.feature] === 'boolean' ? legacy[def.feature] : def.value;
              addRow(def.name, normalizeValueForInput(value));
            }
          });
          setMsg('ok','Variables de restaurante disponibles. Revisá los valores y guardá el dominio.');
        });
        btnAdd.addEventListener('click', ()=> addRow('', ''));
        if (btnAddTag) btnAddTag.addEventListener('click', ()=> ensureFieldRow('release_tag', 'v4.00.16'));
        if (btnAddTokenCosts) btnAddTokenCosts.addEventListener('click', ()=> addTokenCostFields());
        if (btnQueueCounter) btnQueueCounter.addEventListener('click', ()=> {
          const row = ensureFieldRow('queue_counter_reset_daily', 'true');
          const valInput = row && row.querySelector('[data-v]');
          if (valInput) valInput.title = 'true = reinicia cada día; false = continúa entre días.';
          setMsg('ok','Configuración de numeración agregada. Usá true para reinicio diario o false para numeración continua y guardá el dominio.');
        });
        if (btnAddWwebRetention) btnAddWwebRetention.addEventListener('click', ()=> {
          const row = ensureFieldRow('wweb_message_log_retention_days', '30');
          const valInput = row && row.querySelector('[data-v]');
          if (valInput) {
            valInput.title = 'Cantidad de días a conservar en wa_wweb_message_log. 0 o campo ausente = no borrar.';
          }
        });
        if (btnAddApiMessageWindows) btnAddApiMessageWindows.addEventListener('click', ()=> {
          const r1 = ensureFieldRow('api_mensajes_window_minutes', '20');
          const r2 = ensureFieldRow('api_mensajes_window_value', '0');
          const r3 = ensureFieldRow('api_mensajes_window_currency', 'ARS');
         const i1 = r1 && r1.querySelector('[data-v]');
          const i2 = r2 && r2.querySelector('[data-v]');
          const i3 = r3 && r3.querySelector('[data-v]');
          if (i1) i1.title = 'Minutos de la ventana. Mensajes al mismo número dentro de este período cuentan como una sola ventana.';
          if (i2) i2.title = 'Importe a valorizar por cada ventana nueva.';
          if (i3) i3.title = 'Moneda de la valorización, por ejemplo ARS o USD.';
        });
        if (btnAddApiDailyLimit) btnAddApiDailyLimit.addEventListener('click', ()=> {
          const row = ensureFieldRow('api_mensajes_limite_diario', '70');
          const valInput = row && row.querySelector('[data-v]');
          if (valInput) {
            valInput.type = 'number';
            valInput.min = '0';
            valInput.step = '1';
            valInput.title = 'Máximo diario de mensajes salientes automáticos. 0 = sin límite.';
          }
        });
        if (btnAddApiRiskFilters) btnAddApiRiskFilters.addEventListener('click', ()=> {
          const r1 = ensureFieldRow('api_mensajes_limite_no_contactos', '20');
          const r2 = ensureFieldRow('api_mensajes_requerir_contacto_o_historial', 'true');
          const r3 = ensureFieldRow('api_mensajes_historial_whatsapp_limite', '100');
          const r4 = ensureFieldRow('api_mensajes_confirmacion_prioridades', '[3]');
          const i1 = r1 && r1.querySelector('[data-v]');
          const i2 = r2 && r2.querySelector('[data-v]');
          const i3 = r3 && r3.querySelector('[data-v]');
          const i4 = r4 && r4.querySelector('[data-v]');
          if (i1) {
            i1.type = 'number';
            i1.min = '0';
            i1.step = '1';
            i1.title = 'Máximo diario de solicitudes de permiso a números no agendados y sin conversación entrante previa. 0 = sin límite específico.';
          }
          if (i2) i2.title = 'true obliga a tener contacto o historial cuando la confirmación previa está deshabilitada.';
          if (i3) {
            i3.type = 'number';
            i3.min = '1';
            i3.max = '500';
            i3.step = '1';
            i3.title = 'Cantidad máxima de mensajes recientes a revisar en el historial del chat (1 a 500).';
          }
          if (i4) i4.title = 'Lista de prioridades que requieren confirmación. Ejemplo: [3].';
        });
        if (btnAddApiCircuit) btnAddApiCircuit.addEventListener('click', ()=> {
          [
            ['api_mensajes_circuit_min_muestra','10'],
            ['api_mensajes_circuit_sin_respuesta_ratio','0.8'],
            ['api_mensajes_circuit_antiguedad_ms','7200000'],
            ['api_mensajes_circuit_fallos_consecutivos','3'],
            ['api_mensajes_respuestas_baja','BAJA']
          ].forEach(([k,v]) => ensureFieldRow(k,v));
        });
        if (btnCopy && copyFromEl) {
          btnCopy.addEventListener('click', async ()=> {
            try {
              setMsg('', '');
              const sourceId = String(copyFromEl.value || '').trim();
              if (!sourceId) throw new Error('Seleccioná un dominio para copiar.');
              await copyFromTenant(sourceId);
              setMsg('ok', 'Configuración copiada desde ' + sourceId + '.');
            } catch (e) {
              setMsg('err', e?.message || String(e));
            }
          });
        }
        btnClear.addEventListener('click', ()=> { setMsg('', ''); renderMeta(null); setFieldsFromDoc({}); currentId = null; renderCopyOptions(tenantListCache); });
        btnReload.addEventListener('click', async ()=> { await loadList(); });
        if (btnNew) btnNew.addEventListener('click', ()=> {
          setMsg('', '');
          renderMeta(null);
          currentId = null;
          if(isSuper) tenantEl.value = '';
          else tenantEl.value = ${JSON.stringify(tenantId)};
          setFieldsFromDoc({});
          renderCopyOptions(tenantListCache);
          openModal('Nuevo tenant');
        });

        if (btnDelete) {
          btnDelete.addEventListener('click', async ()=>{
            try {
              const tid = String(tenantEl.value||'').trim();
              if (!tid) return;
              if (!confirm('¿Eliminar la config del dominio '+tid+'?')) return;
              await apiDelete(tid);
              setMsg('ok', 'Eliminado ✅');
              currentId = null;
              renderMeta(null);
              setFieldsFromDoc({});
              closeModal();
              await loadList();
            } catch (e) {
              setMsg('err', e?.message || String(e));
            }
          });
        }

        form.addEventListener('submit', async (e)=>{
          e.preventDefault();
          setMsg('', '');
          try {
            const tid = String(tenantEl.value||'').trim();
            if (!tid) throw new Error('tenantId requerido');
            const doc = collectDoc();
            const ruleFields = collectSuperadminOnlyFields();
            await apiSave(tid, doc, ruleFields);
            setMsg('ok', 'Guardado ✅');
            currentId = tid;
            closeModal();
            await loadList();
          } catch (e) {
            setMsg('err', e?.message || String(e));
          }
        });

        btnCloseModal.addEventListener('click', closeModal);
        if (btnCloseHelp) btnCloseHelp.addEventListener('click', closeFieldHelp);
        if (helpBackdrop) helpBackdrop.addEventListener('click', (e)=> { if (e.target === helpBackdrop) closeFieldHelp(); });
        modalBackdrop.addEventListener('click', (e)=>{
          if(e.target === modalBackdrop) closeModal();
        });
        document.addEventListener('keydown', (e)=>{ if(e.key === 'Escape' && modalBackdrop.classList.contains('open')) closeModal(); });

        loadList();
      })();
      </script>
    `;
  }

  // UI
  app.get("/admin/tenant-config", requireAuth, requireAdmin, async (req, res) => {
    try {
      const role = String(req.user?.role || "");
      const isSuper = role === "superadmin";
      const initialTenantId = String(req.query?.tenantId || req.query?.tenant || "").trim() || String(req.user?.tenantId || "default");

      const embed = String(req.query?.embed || "") === "1";

      const inner = tenantConfigAdminPage({
        user: req.user,
        initialTenantId: isSuper ? initialTenantId : String(req.user?.tenantId || "default"),
      });


      if (embed) {
        // Embed liviano: evita shells anidados dentro del iframe
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        return res.status(200).send(`<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <title>Dominio Config · Asisto</title>
  <style>
    html,body{margin:0;padding:0;background:transparent;font-family:ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif}
    .embedWrap{padding:16px}
  </style>
</head>
<body>
  <div class="embedWrap">
    ${inner}
  </div>
</body>
</html>`);
      }

      return res.status(200).send(
        appShell({
          title: "Dominio Config · Asisto",
          user: req.user,
          active: "tenant_config",
          main: inner,
        })
      );
     
    } catch (e) {
      console.error("[tenant-config] page error:", e);
      return res.status(500).send("Error");
    }
  });

  // API
  app.get("/api/tenant-config/whatsapp-metrics", requireAuth, requireAdmin, async (req, res) => {
    try {
      if (!hasAccess(req.user, "tenant_config")) return res.status(403).json({ ok:false, error:"forbidden" });
      const role = String(req.user?.role || "").toLowerCase();
      const requested = String(req.query?.tenantId || "").trim();
      const tenantId = requested || String(req.user?.tenantId || "default");
      if (role !== "superadmin" && tenantId !== String(req.user?.tenantId || "default")) return res.status(403).json({ ok:false, error:"forbidden_tenant" });
      const db = await getDb();
      const tenantConfig = await db.collection('tenant_config').findOne({ _id: tenantId }) || {};
      const matureMs = Math.max(60000, Number(tenantConfig.api_mensajes_circuit_antiguedad_ms || 7200000));
      const matureCutoff = Date.now() - matureMs;
      const parts = new Intl.DateTimeFormat('sv-SE', { timeZone:'America/Argentina/Buenos_Aires', year:'numeric', month:'2-digit', day:'2-digit' }).formatToParts(new Date());
      const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
      const dayKey = `${map.year}-${map.month}-${map.day}`;
      const docs = await db.collection('wa_api_mensajes_confirmaciones').find({ tenantId: tenantId.toUpperCase(), solicitudDayKey: dayKey }).limit(5000).toArray();
      const normales = docs.filter(d => d.tipoDocumento !== 'metrica');
      const metrics = { solicitados:normales.length, ok:0, baja:0, ignorados:0, fallos:0, bloqueados:0 };
      for (const d of docs) {
        if (d.tipoDocumento === 'metrica') {
          metrics.fallos += Number(d.contadores?.fallos || 0);
          metrics.bloqueados += Number(d.contadores?.bloqueos || 0);
          continue;
        }
        if (d.estado === 'aceptado') metrics.ok++;
        if (d.exclusionMotivo === 'baja_cliente') metrics.baja++;
        if (d.motivoCancelacion === 'sin_respuesta_timeout' || (d.estado === 'pendiente' && new Date(d.pedidoAt || 0).getTime() <= matureCutoff)) metrics.ignorados++;
        if (String(d.motivoCancelacion || '').includes('error')) metrics.fallos++;
        if (d.exclusionPermanente === true) metrics.bloqueados++;
      }
      const exclusions = await db.collection('wa_api_mensajes_confirmaciones').find({ tenantId:tenantId.toUpperCase(), exclusionPermanente:true }, { projection:{ nroTel:1, exclusionMotivo:1, exclusionAt:1 } }).sort({ exclusionAt:-1 }).limit(100).toArray();
      return res.json({ ok:true, tenantId, dayKey, metrics, exclusiones:exclusions.map(d => ({ nroTel:d.nroTel||'', motivo:d.exclusionMotivo||'', at:d.exclusionAt||null })) });
    } catch (e) {
      return res.status(500).json({ ok:false, error:String(e?.message || e) });
    }
  });

  app.get("/api/tenant-config", requireAuth, requireAdmin, async (req, res) => {
    try {
      if (!hasAccess(req.user, "tenant_config")) return res.status(403).json({ ok:false, error:"forbidden" });
      const db = await getDb();
      const role = String(req.user?.role || "").toLowerCase();
      const isSuper = role === "superadmin";
      const requested = String(req.query?.tenantId || "").trim();
      const tenantId = requested || (isSuper ? "" : String(req.user?.tenantId || "default"));
      const col = db.collection("tenant_config");
      const superadminOnlyFields = await loadTenantConfigSuperadminOnlyFields(db);

      if (tenantId) {
        const doc = await col.findOne({ _id: tenantId });
           if (!doc) return res.json({ ok:true, item: null, superadminOnlyFields });
           const rawData = stripTenantConfigDoc(doc);
           const visibleData = isSuper
             ? rawData
             : removeSuperadminOnlyFieldsFromData(rawData, superadminOnlyFields);
           return res.json({ ok:true, item: { _id: doc._id, createdAt: doc.createdAt || null, updatedAt: doc.updatedAt || null, data: visibleData }, superadminOnlyFields });

    }

      // listado (superadmin)
      const items = await col
        .find({}, { projection: { _id: 1, api_aliases: 1, wweb_domains: 1, nom_emp: 1, numero: 1, release_tag: 1, version_tag: 1, target_tag: 1, createdAt: 1, updatedAt: 1 } })
        .sort({ _id: 1 })
        .limit(500)
        .toArray();
      return res.json({ ok:true, items, superadminOnlyFields });
    } catch (e) {
      return res.status(500).json({ ok:false, error: String(e?.message || e) });
    }
  });

  app.post("/api/tenant-config", requireAuth, requireAdmin, async (req, res) => {
    try {
      if (!hasAccess(req.user, "tenant_config")) return res.status(403).json({ ok:false, error:"forbidden" });
      const role = String(req.user?.role || "").toLowerCase();
      const isSuper = role === "superadmin";
      const tenantIdRaw = String(req.body?.tenantId || "").trim();
      const tenantId = tenantIdRaw || (isSuper ? "" : String(req.user?.tenantId || "default"));
      if (!tenantId) return res.status(400).json({ ok:false, error:"tenantId_required" });
      if (!isSuper && tenantId !== String(req.user?.tenantId || "default")) return res.status(403).json({ ok:false, error:"forbidden_tenant" });

      let data = req.body?.data;
      if (typeof data === "string") {
        try { data = JSON.parse(data); } catch { data = {}; }
      }
      if (!data || typeof data !== "object" || Array.isArray(data)) data = {};

      const db = await getDb();
      const col = db.collection("tenant_config");
      const now = new Date();

     let superadminOnlyFields = await loadTenantConfigSuperadminOnlyFields(db);
      if (isSuper && req.body?.superadminOnlyFields !== undefined) {
        superadminOnlyFields = await saveTenantConfigSuperadminOnlyFields(db, req.body.superadminOnlyFields);
      }

      const existing = await col.findOne({ _id: tenantId });
      if (!existing) {
        const claimedId = await col.findOne({ api_aliases: tenantId.toUpperCase() }, { projection: { _id: 1 } });
        if (claimedId) return res.status(409).json({ ok:false, error:`domain_is_alias:${claimedId._id}` });
      }
      const existingData = stripTenantConfigDoc(existing);
      const safeData = isSuper
        ? data
        : removeSuperadminOnlyFieldsFromData(data, superadminOnlyFields);
      const protectedExistingData = isSuper
        ? {}
        : pickSuperadminOnlyFieldsFromData(existingData, superadminOnlyFields);
      const finalData = isSuper
        ? safeData
        : { ...protectedExistingData, ...safeData };

      try { validateRestaurantConfig(finalData); } catch (error) { return res.status(400).json({ ok:false, error:error.message }); }

      // Los alias son sólo de consulta: no crean otro tenant ni otra sesión.
      // Evitamos colisiones con dominios reales y con otros propietarios.
      if (isSuper && Object.prototype.hasOwnProperty.call(finalData, 'api_aliases')) {
        try {
          finalData.api_aliases = normalizeTenantAliases(finalData.api_aliases, tenantId);
        } catch (error) {
          return res.status(400).json({ ok:false, error:error.message });
        }
        if (finalData.api_aliases.length) {
          const [realDomain, otherOwner] = await Promise.all([
            col.findOne({ _id: { $in: finalData.api_aliases } }, { projection: { _id: 1 } }),
            col.findOne({ _id: { $ne: tenantId }, api_aliases: { $in: finalData.api_aliases } }, { projection: { _id: 1 } }),
          ]);
          if (realDomain) return res.status(409).json({ ok:false, error:`alias_is_domain:${realDomain._id}` });
          if (otherOwner) return res.status(409).json({ ok:false, error:`alias_already_used:${otherOwner._id}` });
        }
      } else if (isSuper && existing?.api_aliases) {
        // Clientes antiguos del panel no deben borrar alias al guardar otros campos.
        finalData.api_aliases = existing.api_aliases;
      }
 

      const replacement = {
        _id: tenantId,
        ...finalData,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
      };

      await col.replaceOne(
        { _id: tenantId },
        replacement,
        { upsert: true }
      );

      const protectedFieldsIgnored = isSuper
        ? []
        : Object.keys(data || {}).filter((k) => tenantConfigIsSuperadminOnlyField(k, superadminOnlyFields));

      return res.json({ ok:true, protectedFieldsIgnored, superadminOnlyFields });
    } catch (e) {
      return res.status(500).json({ ok:false, error: String(e?.message || e) });
    }
  });

  app.delete("/api/tenant-config", requireAuth, requireAdmin, async (req, res) => {
    try {
      if (!hasAccess(req.user, "tenant_config")) return res.status(403).json({ ok:false, error:"forbidden" });
      const role = String(req.user?.role || "").toLowerCase();
      const isSuper = role === "superadmin";
      if (!isSuper) return res.status(403).json({ ok:false, error:"superadmin_only" });
      const tenantId = String(req.body?.tenantId || req.query?.tenantId || "").trim();
      if (!tenantId) return res.status(400).json({ ok:false, error:"tenantId_required" });
      const db = await getDb();
      await db.collection("tenant_config").deleteOne({ _id: tenantId });
      return res.json({ ok:true });
    } catch (e) {
      return res.status(500).json({ ok:false, error: String(e?.message || e) });
    }
  });


  // ============================
  // ========== LEADS ===========
  // ============================

  function leadRowHtml(lead) {
    const id = String(lead?._id || "");
    const createdAt = lead?.createdAt ? new Date(lead.createdAt) : null;
    const createdLabel = createdAt ? createdAt.toISOString().replace("T", " ").slice(0, 16) : "-";

    const name = htmlEscape(String(lead?.name || ""));
    const email = htmlEscape(String(lead?.email || ""));
    const company = htmlEscape(String(lead?.company || ""));
    const phone = htmlEscape(String(lead?.phone || ""));
    const message = htmlEscape(String(lead?.message || ""));
    const lastMessage = htmlEscape(String(lead?.lastMessage || ""));
    const ua = htmlEscape(String(lead?.ua || ""));
    const ip = htmlEscape(String(lead?.ip || ""));
    const page = htmlEscape(String(lead?.page || ""));
    const tenantId = htmlEscape(String(lead?.tenantId || ""));
    const source = htmlEscape(String(lead?.source || (lead?.page ? "formulario" : "")));
    const whatsappAlertStatus = htmlEscape(String(lead?.whatsappAlertStatus || ""));
    const leadType = htmlEscape(String(lead?.leadType || ""));
    const channelType = htmlEscape(String(lead?.channelType || ""));
    const quoteReady = lead?.quoteReady === true;

    const qOrigin = htmlEscape(String(lead?.quote?.origin || ""));
    const qDestination = htmlEscape(String(lead?.quote?.destination || ""));
    const qCargo = htmlEscape(String(lead?.quote?.cargo || ""));
    const qPackages = htmlEscape(String(lead?.quote?.packages || ""));
    const qWeight = htmlEscape(String(lead?.quote?.weight || ""));
    const qDimensions = htmlEscape(String(lead?.quote?.dimensions || ""));
    const qNotes = htmlEscape(String(lead?.quote?.notes || ""));

    const meta = [company, phone].filter(Boolean).join(" · ");
    const quoteRows = [
      qOrigin ? `<div><b>Origen:</b> ${qOrigin}</div>` : "",
      qDestination ? `<div><b>Destino:</b> ${qDestination}</div>` : "",
      qCargo ? `<div><b>Carga:</b> ${qCargo}</div>` : "",
      qPackages ? `<div><b>Bultos:</b> ${qPackages}</div>` : "",
      qWeight ? `<div><b>Peso:</b> ${qWeight}</div>` : "",
      qDimensions ? `<div><b>Medidas:</b> ${qDimensions}</div>` : "",
      qNotes ? `<div><b>Notas:</b> ${qNotes}</div>` : ""
    ].filter(Boolean).join("");

    return `
      <tr>
        <td>
          <div style="font-weight:600">${name || "-"}</div>
          <div class="small">${email || "-"}</div>
          ${meta ? `<div class="small">${meta}</div>` : ``}
        </td>
        <td>
          <div style="font-weight:600">${tenantId || "-"}</div>
          <div class="small">${leadType || "contacto"}${channelType ? ` · ${channelType}` : ""}</div>
          <div class="small">${source || "-"}</div>
          ${whatsappAlertStatus ? `<div class="small">Aviso WhatsApp: ${whatsappAlertStatus}</div>` : ``}
          ${leadType === "cotizacion" ? `<div class="small" style="margin-top:4px;font-weight:700">${quoteReady ? "Datos suficientes" : "Recolectando datos"}</div>` : ``}
        </td>
        <td style="white-space:nowrap">${createdLabel}</td>
        <td style="max-width:560px">
          <div style="white-space:pre-wrap">${message || lastMessage || "-"}</div>
          ${quoteRows ? `<div class="small" style="margin-top:8px;line-height:1.55">${quoteRows}</div>` : ``}
          ${lastMessage && lastMessage !== message ? `<div class="small" style="margin-top:8px"><b>Último mensaje:</b> ${lastMessage}</div>` : ``}

          <div class="small" style="margin-top:8px">page: ${page || "-"} · ip: ${ip || "-"} · ua: ${ua || "-"}</div>
        </td>
        <td class="actions" style="white-space:nowrap">
          <form method="POST" action="/admin/leads/delete" style="margin:0" onsubmit="return confirm('¿Eliminar este lead?')">
            <input type="hidden" name="leadId" value="${htmlEscape(id)}"/>
            <button class="btn2 btnDanger" type="submit">Eliminar</button>
          </form>
        </td>
      </tr>
    `;
  }

  // UI: listado de leads (mensajes del formulario /login#contacto)
  app.get("/admin/leads", requireAuth, requireAdmin, async (req, res) => {
    try {
      const db = await getDb();

      const q = String(req.query?.q || "").trim();
      const limit = Math.max(1, Math.min(200, parseInt(String(req.query?.limit || "50"), 10) || 50));

      const filter = q
        ? {
            page: "/login",
            $or: [
              { name: { $regex: q, $options: "i" } },
              { email: { $regex: q, $options: "i" } },
              { company: { $regex: q, $options: "i" } },
              { phone: { $regex: q, $options: "i" } },
              { message: { $regex: q, $options: "i" } },
              { lastMessage: { $regex: q, $options: "i" } },
              { tenantId: { $regex: q, $options: "i" } },
              { leadType: { $regex: q, $options: "i" } },
              { "quote.origin": { $regex: q, $options: "i" } },
              { "quote.destination": { $regex: q, $options: "i" } },
              { "quote.cargo": { $regex: q, $options: "i" } },
            ],
          }
        : { page: "/login" };

      const leads = await db.collection("leads").find(filter).sort({ createdAt: -1 }).limit(limit).toArray();

      const rows = (leads || []).map(leadRowHtml).join("");
      const empty = `<tr><td colspan="5" class="small">No hay leads todavía.</td></tr>`;

      const msg = String(req.query?.msg || "").trim();
      const err = String(req.query?.err || "").trim();
      const message = msg ? `<div class="msg ok">${htmlEscape(msg)}</div>` : "";
      const error = err ? `<div class="msg err">${htmlEscape(err)}</div>` : "";

      return res.status(200).send(
        appShell({
          title: "Leads · Asisto",
          user: req.user,
          active: "leads",
          main: `
            <div class="app">
              <div style="display:flex; align-items:flex-end; justify-content:space-between; gap:10px; flex-wrap:wrap">
                <div>
                  <h2 style="margin:0 0 6px">Leads</h2>
                  <div class="small">Contactos recibidos desde el formulario de la página de inicio.</div>
                </div>
                <div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap">
                  <form method="GET" action="/admin/leads" style="display:flex; gap:8px; align-items:center; margin:0">
                    <input name="q" value="${htmlEscape(q)}" placeholder="buscar..." style="width:220px"/>
                    <input name="limit" value="${htmlEscape(String(limit))}" style="width:90px" title="límite" />
                    <button class="btn2" type="submit">Buscar</button>
                    ${q ? `<a class="btn2" href="/admin/leads" style="text-decoration:none">Limpiar</a>` : ``}
                  </form>
                  <a class="btn2" href="/app" style="text-decoration:none">Volver</a>
                </div>
              </div>

              ${message}
              ${error}

              <div class="card" style="margin-top:14px">
                <h2 style="font-size:18px; margin:0 0 10px">Listado</h2>
                <table>
                  <thead>
                    <tr>
                      <th>Contacto</th>
                      <th>Dominio / Tipo</th>
                      <th>Fecha</th>
                      <th>Consulta / Datos</th>
                      <th>Acciones</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${rows || empty}
                  </tbody>
                </table>
              </div>
            </div>
          `,
        })
      );
    } catch (e) {
      console.error("[auth] leads ui error:", e);
      return res.status(500).send("Error cargando leads.");
    }
  });

  // UI: borrar lead
  app.post("/admin/leads/delete", requireAuth, requireAdmin, async (req, res) => {
    try {
      const leadId = String(req.body?.leadId || "").trim();
      if (!ObjectId.isValid(leadId)) return res.redirect("/admin/leads?err=" + encodeURIComponent("leadId inválido."));

      const db = await getDb();
      await db.collection("leads").deleteOne({ _id: new ObjectId(leadId) });
      return res.redirect("/admin/leads?msg=" + encodeURIComponent("Lead eliminado."));
    } catch (e) {
      console.error("[auth] leads delete error:", e);
      return res.redirect("/admin/leads?err=" + encodeURIComponent("Error eliminando lead."));
    }
  });

  // API: listar leads (JSON)
  app.get("/api/leads", requireAuth, requireAdmin, async (req, res) => {
    try {
      const db = await getDb();
      const limit = Math.max(1, Math.min(500, parseInt(String(req.query?.limit || "100"), 10) || 100));
      const leads = await db.collection("leads").find({}).sort({ createdAt: -1 }).limit(limit).toArray();
      return res.json({ ok: true, items: leads });
    } catch (e) {
      console.error("[api] leads list error:", e);
      return res.status(500).json({ ok: false, error: "Error listando leads" });
    }
  });

  // API: obtener lead
  app.get("/api/leads/:id", requireAuth, requireAdmin, async (req, res) => {
   try {
      const id = String(req.params.id || "").trim();
      if (!ObjectId.isValid(id)) return res.status(400).json({ ok: false, error: "id inválido" });

      const db = await getDb();
      const lead = await db.collection("leads").findOne({ _id: new ObjectId(id) });
      if (!lead) return res.status(404).json({ ok: false, error: "No encontrado" });
      return res.json({ ok: true, item: lead });
    } catch (e) {
      console.error("[api] lead get error:", e);
      return res.status(500).json({ ok: false, error: "Error obteniendo lead" });
    }
  });

  // API: borrar lead
  app.delete("/api/leads/:id", requireAuth, requireAdmin, async (req, res) => {
    try {
      const id = String(req.params.id || "").trim();
      if (!ObjectId.isValid(id)) return res.status(400).json({ ok: false, error: "id inválido" });

      const db = await getDb();
      const r = await db.collection("leads").deleteOne({ _id: new ObjectId(id) });
      return res.json({ ok: true, deletedCount: r?.deletedCount || 0 });
    } catch (e) {
      console.error("[api] lead delete error:", e);
      return res.status(500).json({ ok: false, error: "Error eliminando lead" });
    }
  });

  // =============================
  // Admin: Sesiones WhatsApp Web (whatsapp-web.js)
  // =============================
  app.get("/admin/wweb", requireAuth, (req, res, next) => hasAccess(req.user, 'wweb', 'support') ? next() : res.status(403).send('403 - No autorizado'), async (req, res) => {
    try {
      return res.status(200).send(wwebSessionsAdminPage({ user: req.user, deviceCode: req.query.device }));
    } catch (e) {
      console.error("[wweb] page error:", e);
      return res.status(500).send("Error cargando la pantalla de sesiones.");
    }
  });

  function wwebArYmd(date = new Date()) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Argentina/Cordoba',
        year: 'numeric', month: '2-digit', day: '2-digit'
      }).formatToParts(date);
      const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
      return `${map.year}-${map.month}-${map.day}`;
    } catch {
      const d = new Date(date);
      return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
    }
  }

  function wwebArDateRange(fromYmd, toYmd) {
    const from = String(fromYmd || '').trim();
    const to = String(toYmd || fromYmd || '').trim();
    const start = new Date(`${from}T00:00:00-03:00`);
    const endBase = new Date(`${to}T00:00:00-03:00`);
    const end = new Date(endBase.getTime() + 24*60*60*1000);
    return { start, end };
  }

  function wwebHumanizeMs(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n < 0) return '';
    const totalMinutes = Math.floor(n / 60000);
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const mins = totalMinutes % 60;
    const parts = [];
    if (days) parts.push(`${days}d`);
    if (hours || days) parts.push(`${hours}h`);
    parts.push(`${mins}m`);
    return parts.join(' ');
  }

  function wwebRealMessagePipeline(match) {
    return [
        { $match: match },
      { $set: {
            // Un envío puede estar registrado una vez por el agente (con
            // messageId) y otra por el wrapper legado (sin messageId). Esta
            // identidad común evita contarlo dos veces en Sesiones.
            __dedupeKey: { $concat: [
              'message:', '$tenantId', ':', '$numero', ':', '$direction', ':',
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
  }

  const wwebDashboardStatsCache = new Map();
  const WWEB_DASHBOARD_STATS_CACHE_MS = 15000;

  function wwebComparableMessageText(value) {
    return String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function wwebMessageOriginHint(doc) {
    const hint = [doc?.source, doc?.origin, doc?.sentBy, doc?.meta?.from, doc?.meta?.source]
      .map(value => String(value || '').trim().toLowerCase())
      .filter(Boolean)
      .join(' ');
    if (/wweb_phone_operator|phone_operator|whatsapp_operator|manual|human/.test(hint)) return 'manual';
    if (/asisto|automation|automatic|bot|api|campaign|template/.test(hint)) return 'asisto';
    return '';
  }

  async function wwebClassifyOutgoingOrigins(db, { tenantId, numero, start, end }) {
    const outgoingDocs = await db.collection('wa_wweb_message_log').aggregate([
      ...wwebRealMessagePipeline({ tenantId, numero, direction: 'out', at: { $gte: start, $lt: end } }),
      { $project: { contact: 1, body: 1, text: 1, messageId: 1, at: 1, source: 1, origin: 1, sentBy: 1, meta: 1 } },
      { $sort: { at: 1 } }
    ], { allowDiskUse: true }).toArray();

    const windows = await db.collection('wa_api_message_windows').find({
      tenantId: String(tenantId || '').toUpperCase(),
      numeroFrom: String(numero || ''),
      $or: [
        { windowStartedAt: { $lt: end }, windowEndsAt: { $gte: start } },
        { lastMessageAt: { $gte: start, $lt: end } },
        { 'messages.at': { $gte: start, $lt: end } }
      ]
    }, { projection: { contact: 1, messages: 1, windowStartedAt: 1, lastMessageAt: 1 } })
      .sort({ windowStartedAt: 1 })
      .toArray();

    const apiEntries = [];
    for (const windowDoc of windows) {
      for (const entry of (Array.isArray(windowDoc?.messages) ? windowDoc.messages : [])) {
        const at = entry?.at || windowDoc?.lastMessageAt || windowDoc?.windowStartedAt || null;
        const atMs = Date.parse(at || 0);
        if (!Number.isFinite(atMs) || atMs < start.getTime() || atMs >= end.getTime()) continue;
        apiEntries.push({
          contact: String(entry?.contact || windowDoc?.contact || '').trim(),
          text: wwebComparableMessageText(entry?.text || entry?.body || ''),
          messageId: String(entry?.waMessageId || entry?.messageId || '').trim(),
          atMs
        });
      }
    }

    const usedApiEntries = new Set();
    const totals = { asisto: 0, manual: 0, unknown: 0 };
    const contacts = new Map();
    const bump = (contact, origin, at) => {
      totals[origin]++;
      const key = String(contact || '');
      const row = contacts.get(key) || { asisto: 0, manual: 0, unknown: 0 };
      row[origin]++;
      if (origin === 'asisto') {
        const value = at ? new Date(at) : null;
        if (value && Number.isFinite(value.getTime()) && (!row.lastAsistoAt || value > new Date(row.lastAsistoAt))) row.lastAsistoAt = value;
      }
      contacts.set(key, row);
    };

    for (const doc of outgoingDocs) {
      const explicitOrigin = wwebMessageOriginHint(doc);
      if (explicitOrigin) {
        bump(doc?.contact, explicitOrigin, doc?.at);
        continue;
      }

      const messageId = String(doc?.messageId || '').trim();
      const contact = String(doc?.contact || '').trim();
      const text = wwebComparableMessageText(doc?.body || doc?.text || '');
      const atMs = Date.parse(doc?.at || 0);
      let bestIndex = -1;
      let bestDistance = Infinity;
      for (let index = 0; index < apiEntries.length; index++) {
        if (usedApiEntries.has(index)) continue;
        const api = apiEntries[index];
        const idMatches = messageId && api.messageId && messageId === api.messageId;
        const contentMatches = contact === api.contact && text && text === api.text;
        if (!idMatches && !contentMatches) continue;
        const distance = Number.isFinite(atMs) ? Math.abs(atMs - api.atMs) : Infinity;
        if (!idMatches && distance > 10 * 60 * 1000) continue;
        if (idMatches || distance < bestDistance) {
          bestIndex = index;
          bestDistance = distance;
          if (idMatches) break;
        }
      }
      if (bestIndex >= 0) {
        usedApiEntries.add(bestIndex);
        bump(contact, 'asisto', doc?.at);
      } else if (contact && Number.isFinite(atMs)) {
        // El agente observa todos los mensajes salientes del WhatsApp vinculado.
        // Si no existe un envío canónico de Asisto que lo respalde, fue emitido
        // directamente por una persona desde WhatsApp/Web/Desktop.
        bump(contact, 'manual', doc?.at);
      } else {
        bump(contact, 'unknown', doc?.at);
      }
    }

    return { totals, contacts };
  }

  async function wwebBuildStatsMap(db, baseFilter, start, end) {
    const coll = db.collection('wa_wweb_message_log');
    const todayRows = await coll.aggregate([
      ...wwebRealMessagePipeline({ ...baseFilter, at: { $gte: start, $lt: end } }),
      { $group: {
          _id: { tenantId: '$tenantId', numero: '$numero' },
          incoming: { $sum: { $cond: [{ $eq: ['$direction', 'in'] }, 1, 0] } },
          outgoing: { $sum: { $cond: [{ $eq: ['$direction', 'out'] }, 1, 0] } },
          contactsSet: { $addToSet: '$contact' },
          lastMessageAt: { $max: '$at' }
      } }
    ], { allowDiskUse: true }).toArray();

    const map = new Map();
    for (const row of (todayRows || [])) {
      const key = `${row?._id?.tenantId || ''}::${row?._id?.numero || ''}`;
      map.set(key, {
        incoming: Number(row?.incoming || 0),
        outgoing: Number(row?.outgoing || 0),
        contacts: Array.isArray(row?.contactsSet) ? row.contactsSet.filter(Boolean).length : 0,
        lastMessageAt: row?.lastMessageAt || null
      });
    }
    return map;
  }

  async function wwebDashboardStats(db, filter, todayYmd, todayStart, todayEnd) {
    const cacheKey = filter?.tenantId ? `tenant:${JSON.stringify(filter.tenantId)}` : 'superadmin:all';
    const cached = wwebDashboardStatsCache.get(cacheKey);
    if (cached && cached.day === todayYmd && Date.now() - cached.at < WWEB_DASHBOARD_STATS_CACHE_MS) return cached.value;
    const value = await Promise.all([
      wwebBuildStatsMap(db, filter, todayStart, todayEnd),
      wwebPermissionStatsMap(db, filter, todayYmd, todayYmd)
    ]);
    wwebDashboardStatsCache.set(cacheKey, { day: todayYmd, at: Date.now(), value });
    return value;
  }

  async function wwebPermissionStatsMap(db, tenantFilter, fromYmd, toYmd) {
    const query = { solicitudDayKey: { $gte: fromYmd, $lte: toYmd } };
    if (tenantFilter?.tenantId?.$in) query.tenantId = { $in: tenantFilter.tenantId.$in.map((id) => String(id).toUpperCase()) };
    else if (tenantFilter?.tenantId) query.tenantId = String(tenantFilter.tenantId).toUpperCase();
    const docs = await db.collection('wa_api_mensajes_confirmaciones').find(query).limit(10000).toArray();
    const map = new Map();
    for (const d of docs) {
      const key = String(d.tenantId || '') + '::' + String(d.numeroFrom || '');
      const m = map.get(key) || { solicitados:0, ok:0, baja:0, ignorados:0, fallos:0, bloqueados:0 };
      if (d.tipoDocumento === 'metrica') {
        m.fallos += Number(d.contadores?.fallos || 0);
        m.bloqueados += Number(d.contadores?.bloqueos || 0);
      } else {
        m.solicitados++;
        if (d.estado === 'aceptado') m.ok++;
        if (d.exclusionPermanente === true) m.baja++;
        if (d.motivoCancelacion === 'sin_respuesta_timeout' || (d.estado === 'pendiente' && new Date(d.pedidoAt || 0).getTime() <= Date.now() - 7200000)) m.ignorados++;
        if (String(d.motivoCancelacion || '').includes('error')) m.fallos++;
        if (d.exclusionPermanente === true) m.bloqueados++;
      }
      map.set(key, m);
    }
    return map;
  }

  // Listado de locks activos/inactivos (colección: wa_locks)
  app.get("/api/wweb/locks", requireAuth, requireWwebAccess, async (req, res) => {
    try {
      const db = await getDb();
      const isSuper = String(req.user?.role || "").toLowerCase() === "superadmin";
      const scope = await resolveWwebTenantScope(db, req.user);
      const filter = wwebTenantFilter(scope);

      const todayYmd = wwebArYmd(new Date());
      const { start: todayStart, end: todayEnd } = wwebArDateRange(todayYmd, todayYmd);
      const [locks, policies, dashboardStats] = await Promise.all([
        db.collection("wa_locks").find(filter).sort({ lastSeenAt: -1 }).limit(500).toArray(),
        db.collection("wa_wweb_policies").find(filter).limit(2000).toArray(),
        wwebDashboardStats(db, filter, todayYmd, todayStart, todayEnd)
      ]);
      const [statsMap, permissionStatsMap] = dashboardStats;

      const polMap = new Map();
      for (const p of (policies || [])) {
        const tid = String(p.tenantId || "");
        const num = String(p.numero || "");
        polMap.set(tid + "::" + num, {
          mode: p.mode || "any",
          pinnedHost: p.pinnedHost || "",
          blockedHosts: Array.isArray(p.blockedHosts) ? p.blockedHosts : [],
          disabled: !!p.disabled,
          paused: !!p.paused,
          pausado: !!p.pausado,
          blocked: !!p.blocked,
          bloqueado: !!p.bloqueado,
          messagesBlocked: !!p.messagesBlocked,
          mensajes_bloqueados: !!p.mensajes_bloqueados,
          blockMode: p.blockMode || '',
          updatedAt: p.updatedAt || p.createdAt || null,
          updatedBy: p.updatedBy || null,
        });
      }

      const now = new Date();
      const out = locks.map((l) => {
        const tid = String(l.tenantId || "");
        const num = String(l.numero || l.number || l.phone || "");
        const key = tid + "::" + num;
        const policy = polMap.get(key) || { mode: "any", pinnedHost: "", blockedHosts: [], disabled: false, paused: false, blocked: false, messagesBlocked: false, blockMode: "" };
        const stats = statsMap.get(key) || { incoming: 0, outgoing: 0, contacts: 0, lastMessageAt: null };
        const permissionToday = permissionStatsMap.get(key) || { solicitados:0, ok:0, baja:0, ignorados:0, fallos:0, bloqueados:0 };
        const inactivityMs = stats.lastMessageAt ? Math.max(0, now.getTime() - new Date(stats.lastMessageAt).getTime()) : null;
        const item = {
          _id: String(l._id),
          source: String(l.source || ''),
          tenantId: tid,
          numero: num,
          state: l.state || null,
          holderId: l.holderId || l.instanceId,
          host: l.host || l.hostname,
          startedAt: l.startedAt || l.createdAt,
          lastSeenAt: l.lastSeenAt || l.updatedAt,
          lastQrAt: l.lastQrAt || null,
          hasQr: !!l.lastQrDataUrl,
          policy,
          runtimeVersion: l.runtimeVersion || l.currentVersion || '',
          desiredTag: l.desiredTag || l.targetTag || '',
          autoUpdateSource: l.autoUpdateSource || '',
        };
        if (isSuper) {
          item.permissionToday = permissionToday;
          item.statsToday = {
            incoming: Number(stats.incoming || 0),
            outgoing: Number(stats.outgoing || 0),
            contacts: Number(stats.contacts || 0),
          };
          item.lastMessageAt = stats.lastMessageAt || null;
          item.inactivityMs = inactivityMs;
          item.inactivityLabel = inactivityMs == null ? '' : wwebHumanizeMs(inactivityMs);
        }
        return item;
      }).sort((a, b) => {
        const ta = String(a?.tenantId || '').toLowerCase();
        const tb = String(b?.tenantId || '').toLowerCase();
        if (ta !== tb) return ta.localeCompare(tb, 'es', { sensitivity: 'base' });
        const na = String(a?.numero || '').toLowerCase();
        const nb = String(b?.numero || '').toLowerCase();
        return na.localeCompare(nb, 'es', { sensitivity: 'base', numeric: true });
      });

      return res.status(200).json({ now: new Date(), todayYmd, locks: out });
    } catch (e) {
      console.error("api/wweb/locks error:", e);
      return res.status(500).json({ ok: false, error: "Error leyendo locks." });
    }
  });



  // Devuelve el QR (dataUrl) más reciente para una sesión/lock
  // Se usa desde /admin/wweb para ver el QR actualizado sin bajar el listado completo.
  app.get("/api/wweb/qr", requireAuth, requireWwebAccess, async (req, res) => {
    try {
      const lockId = String(req.query?.lockId || "").trim();
      if (!lockId) return res.status(400).json({ ok: false, error: "lockId requerido" });

      const db = await getDb();
      const scope = await resolveWwebTenantScope(db, req.user);
      const tenantFilter = wwebTenantFilter(scope);

      const lock = await db.collection("wa_locks").findOne(
        { _id: lockId, ...tenantFilter },
        { projection: { tenantId: 1, numero: 1, number: 1, phone: 1, state: 1, host: 1, hostname: 1, startedAt: 1, createdAt: 1, lastSeenAt: 1, updatedAt: 1, holderId: 1, instanceId: 1, lastQrAt: 1, lastQrDataUrl: 1 } }
      );
      if (!lock) return res.status(404).json({ ok: false, error: "Lock no encontrado (o no autorizado)." });

      // No cachear: el QR cambia
      try { res.set("Cache-Control", "no-store"); } catch {}

      return res.status(200).json({
        ok: true,
        now: new Date(),
        lock: {
          _id: String(lock._id),
          tenantId: String(lock.tenantId || ""),
          numero: String(lock.numero || lock.number || lock.phone || ""),
          state: lock.state || null,
          holderId: lock.holderId || lock.instanceId || null,
          host: lock.host || lock.hostname || null,
          startedAt: lock.startedAt || lock.createdAt || null,
          lastSeenAt: lock.lastSeenAt || lock.updatedAt || null,
          lastQrAt: lock.lastQrAt || null,
          lastQrDataUrl: lock.lastQrDataUrl || null,
        },
      });
    } catch (e) {
      console.error("api/wweb/qr error:", e);
      return res.status(500).json({ ok: false, error: "Error leyendo QR." });
    }
  });


  // Libera un lock (enviando una acción al owner).
  // Si resetAuth=true, además borra el backup remoto de LocalAuth (GridFS bucket: wa_localauth) para forzar QR.
  // IMPORTANTE: el worker usa _id string: "<tenantId>:<numero>" (no ObjectId).
  app.post("/api/wweb/release", requireAuth, requireWwebAccess, async (req, res) => {
    try {
      const lockId = String(req.body?.lockId || "").trim();
      const resetAuth = !!req.body?.resetAuth;
      const reason = String(req.body?.reason || "admin_panel").trim();

      if (!lockId) return res.status(400).json({ error: "lockId inválido." });

      const db = await getDb();
      const role = String(req.user?.role || "").toLowerCase();
      const isSuper = role === "superadmin";
      const scope = await resolveWwebTenantScope(db, req.user);
      const tenantFilter = wwebTenantFilter(scope);
      if (resetAuth && !isSuper) return res.status(403).json({ error: "forbidden" });

      const _id = lockId;
      const lock = await db.collection("wa_locks").findOne({ _id, ...tenantFilter });
      if (!lock) return res.status(404).json({ error: "Lock no encontrado (o no autorizado)." });

      // Marcar estado en el lock para que el panel muestre que se envió la acción.
      try {
        await db.collection("wa_locks").updateOne(
          { _id, ...tenantFilter },
          { $set: { state: resetAuth ? "reset_auth_requested" : "release_requested", lastAdminAt: new Date() } }
        );
      } catch {}
      // Encolar acción para el owner (el proceso que tenga el lock).
      const action = resetAuth ? "resetauth" : "release";
      try {
        await db.collection("wa_wweb_actions").insertOne({
          lockId: _id,
          action,
          reason,
          requestedBy: String(req.user?.email || req.user?.user || req.user?.username || ""),
          requestedAt: new Date(),
        });
      } catch (e) {
        return res.status(500).json({ error: "No se pudo encolar la acción." });
      }

      // Reset Auth: borrar el backup remoto mínimo (LocalAuth zip en GridFS wa_localauth)
      const dropped = [];
      if (resetAuth) {
        const tenantId = String(lock.tenantId || "");
        const numero = String(lock.numero || lock.number || lock.phone || "");
        const clientId = `asisto_${tenantId}_${numero}`;
        const filename = `LocalAuth-${clientId}.zip`;

        // GridFS native (bucketName: wa_localauth)
        // Collections: wa_localauth.files / wa_localauth.chunks
        try {
          const filesColl = db.collection("wa_localauth.files");
          const chunksColl = db.collection("wa_localauth.chunks");
          const files = await filesColl.find({ filename }).toArray();
          for (const f of files) {
            try { await chunksColl.deleteMany({ files_id: f._id }); } catch {}
            try { await filesColl.deleteOne({ _id: f._id }); } catch {}
          }
          if (files?.length) dropped.push(`wa_localauth:${filename}`);
        } catch (e) {
          // no es fatal: la acción igual se envió
        }
      }

      return res.status(200).json({ ok: true, enqueued: true, action, resetAuth, dropped });
    } catch (e) {
      console.error("[wweb] release error:", e);
      return res.status(500).json({ error: "Error liberando sesión." });
    }
  });

 
  app.post("/api/wweb/delete-session", requireAuth, requireAdmin, async (req, res) => {
    try {
      const role = String(req.user?.role || "").toLowerCase();
      if (role !== "superadmin") return res.status(403).json({ error: "forbidden" });

      const lockId = String(req.body?.lockId || "").trim();
      if (!lockId) return res.status(400).json({ error: "lockId inválido." });

      const db = await getDb();
      const lock = await db.collection("wa_locks").findOne({ _id: lockId });
      if (!lock) return res.status(404).json({ error: "Lock no encontrado." });

      const tenantId = String(lock.tenantId || "").trim();
      const numero = String(lock.numero || lock.number || lock.phone || "").trim();
      const now = new Date();
      const by = String(req.user?.email || req.user?.user || req.user?.username || "");

      await db.collection("wa_locks").deleteOne({ _id: lockId });
      await db.collection("wa_wweb_policies").deleteMany({ tenantId, numero });
      await db.collection("wa_wweb_actions").deleteMany({ lockId });

      const filesColl = db.collection("wa_localauth.files");
      const chunksColl = db.collection("wa_localauth.chunks");
      const filenames = [
        `LocalAuth-asisto_${tenantId}_${numero}.zip`,
        `LocalAuth-super_${tenantId}_${numero}.zip`
      ];
      for (const filename of filenames) {
        const files = await filesColl.find({ filename }).toArray();
        for (const f of (files || [])) {
          try { await chunksColl.deleteMany({ files_id: f._id }); } catch {}
          try { await filesColl.deleteOne({ _id: f._id }); } catch {}
        }
      }

      await db.collection("wa_wweb_history").insertOne({
        tenantId,
        numero,
        event: "session_deleted",
        host: lock.host || lock.hostname || "",
        by,
        at: now,
      });

      return res.status(200).json({ ok: true, deleted: true, lockId, tenantId, numero });
    } catch (e) {
      console.error("[wweb] delete-session error:", e);
      return res.status(500).json({ error: "Error borrando sesión." });
    }
  });


  // Configuración de política de sesión (permitir cualquiera / fijar host / bloquear hosts)
  app.post("/api/wweb/policy", requireAuth, requireWwebAccess, async (req, res) => {
    try {
      const db = await getDb();
      const role = String(req.user?.role || "").toLowerCase();
      const isSuper = role === "superadmin";
      const scope = await resolveWwebTenantScope(db, req.user);

      const tenantId = String(req.body?.tenantId || (scope?.[0] || "")).trim();
      const numero = String(req.body?.numero || "").trim();
      if (!tenantId || !numero) return res.status(400).json({ error: "tenantId y numero requeridos" });
      if (!wwebTenantAllowed(scope, tenantId)) return res.status(403).json({ error: "forbidden" });
      const lockId = `${tenantId}:${numero}`;

      const mode = String(req.body?.mode || "").trim(); // 'any' | 'pinned'
      const pinnedHost = String(req.body?.pinnedHost || "").trim();
      const blockHost = String(req.body?.blockHost || "").trim();
      const unblockHost = String(req.body?.unblockHost || "").trim();
      const disabledRaw = req.body?.disabled;
      const disabled = (disabledRaw === true || disabledRaw === false)
        ? !!disabledRaw
        : (String(disabledRaw || "").trim()
          ? (String(disabledRaw).trim().toLowerCase() === "true" || String(disabledRaw).trim() === "1")
          : null);

      const pausedRaw = req.body?.paused ?? req.body?.pause;
      const paused = (pausedRaw === true || pausedRaw === false)
        ? !!pausedRaw
        : (String(pausedRaw || "").trim()
          ? (String(pausedRaw).trim().toLowerCase() === "true" || String(pausedRaw).trim() === "1")
          : null);

      const now = new Date();
      const by = String(req.user?.email || req.user?.user || req.user?.username || "");
      const update = { $setOnInsert: { _id: lockId, tenantId, numero, createdAt: now }, $set: { tenantId, numero, updatedAt: now, updatedBy: by } };

      if (mode === "any") {
        update.$set.mode = "any";
        update.$set.pinnedHost = "";
      } else if (mode === "pinned") {
        update.$set.mode = "pinned";
        update.$set.pinnedHost = pinnedHost || "";
      }

      if (blockHost) update.$addToSet = { blockedHosts: blockHost };
      if (unblockHost) update.$pull = { blockedHosts: unblockHost };
      if (disabled !== null) update.$set.disabled = !!disabled;
      if (paused !== null) {
        if (paused) {
          update.$set.blocked = true;
          update.$set.messagesBlocked = true;
          update.$set.paused = true;
          update.$set.disabled = false;
          update.$set.blockMode = "messages";
        } else {
          update.$set.blocked = false;
          update.$set.messagesBlocked = false;
          update.$set.mensajes_bloqueados = false;
          update.$set.bloqueado = false;
          update.$set.paused = false;
          update.$set.pausado = false;
          update.$set.disabled = false;
          update.$unset = { ...(update.$unset || {}), blockMode: "" };
        }
      }

      await db.collection("wa_wweb_policies").updateOne({ $or: [{ _id: lockId }, { tenantId, numero }] }, update, { upsert: true });

      if (paused !== null) {
        try {
          await db.collection("wa_wweb_actions").insertOne({
            lockId,
            tenantId,
            numero,
            action: paused ? "pause" : "resume",
            reason: paused ? "phone_web_pause_messages" : "phone_web_resume_messages",
            requestedBy: by,
            requestedAt: now,
          });
        } catch {}
      }


     // Historial
    const historyEvent = paused !== null
        ? (paused ? "phone_web_pause_messages" : "phone_web_resume_messages")
        : "policy_update";
      await db.collection("wa_wweb_history").insertOne({
        lockId,
        tenantId, numero,
        event: historyEvent,
        mode: mode || null,
        pinnedHost: (mode === "pinned") ? (pinnedHost || null) : null,
        blockHost: blockHost || null,
        unblockHost: unblockHost || null,
        disabled: (disabled !== null) ? !!disabled : null,
        paused: (paused !== null) ? !!paused : null,
        by,
        detail: paused !== null
          ? (paused
            ? { paused: true, blocked: true, disabled: false, blockMode: "messages" }
            : { paused: false, blocked: false, messagesBlocked: false, disabled: false })
          : null,
        at: now,
      });

      return res.status(200).json({ ok: true });
    } catch (e) {
      console.error("api/wweb/policy error:", e);
      return res.status(500).json({ ok: false, error: "Error guardando política." });
    }
  });

  // Estadísticas de mensajes por sesión y rango de fechas
  app.get("/api/wweb/stats", requireAuth, requireAdmin, async (req, res) => {
    try {
      const db = await getDb();
      const role = String(req.user?.role || "").toLowerCase();
      const isSuper = role === "superadmin";
      const scope = await resolveWwebTenantScope(db, req.user);
      const tenantId = String(req.query?.tenantId || (scope?.[0] || "")).trim();
      const numero = String(req.query?.numero || "").trim();
      if (!tenantId || !numero) return res.status(400).json({ ok:false, error: "tenantId y numero requeridos" });
      if (!wwebTenantAllowed(scope, tenantId)) return res.status(403).json({ ok:false, error: "forbidden" });

      const from = String(req.query?.from || wwebArYmd(new Date())).trim();
      const to = String(req.query?.to || from).trim();
      const { start, end } = wwebArDateRange(from, to);
      const coll = db.collection("wa_wweb_message_log");
      const baseMatch = { tenantId, numero };
      const rangeMatch = { ...baseMatch, at: { $gte: start, $lt: end } };

      const [summaryRows, contactRows, overallLast, outgoingOrigins] = await Promise.all([
        coll.aggregate([
          ...wwebRealMessagePipeline(rangeMatch),
          { $group: {
              _id: null,
              incoming: { $sum: { $cond: [{ $eq: ['$direction', 'in'] }, 1, 0] } },
              outgoing: { $sum: { $cond: [{ $eq: ['$direction', 'out'] }, 1, 0] } },
              total: { $sum: 1 },
              contactsSet: { $addToSet: '$contact' },
              firstAt: { $min: '$at' },
              lastAt: { $max: '$at' }
          } }
        ], { allowDiskUse: true }).toArray(),
        coll.aggregate([
          ...wwebRealMessagePipeline(rangeMatch),
          { $group: {
              _id: '$contact',
              incoming: { $sum: { $cond: [{ $eq: ['$direction', 'in'] }, 1, 0] } },
              outgoing: { $sum: { $cond: [{ $eq: ['$direction', 'out'] }, 1, 0] } },
              total: { $sum: 1 },
              firstAt: { $min: '$at' },
              lastAt: { $max: '$at' }
          } },
          { $sort: { total: -1, lastAt: -1 } },
          { $limit: 1000 }
        ], { allowDiskUse: true }).toArray(),
        coll.find(baseMatch).sort({ at: -1 }).limit(1).toArray(),
        wwebClassifyOutgoingOrigins(db, { tenantId, numero, start, end }),
      ]);

      const summary = summaryRows[0] || { incoming: 0, outgoing: 0, total: 0, contactsSet: [], firstAt: null, lastAt: null };
      const lastOverall = overallLast[0] || null;
      const inactivityMs = lastOverall?.at ? Math.max(0, Date.now() - new Date(lastOverall.at).getTime()) : null;
      const permissionDocs = await db.collection('wa_api_mensajes_confirmaciones').find({
        tenantId: tenantId.toUpperCase(), numeroFrom: numero,
        solicitudDayKey: { $gte: from, $lte: to }
      }).sort({ pedidoAt:-1, updatedAt:-1 }).limit(5000).toArray();
      const permissionSummary = { solicitados:0, ok:0, baja:0, ignorados:0, fallos:0, bloqueados:0 };
      const permissions = [];
      for (const d of permissionDocs) {
        if (d.tipoDocumento === 'metrica') {
          permissionSummary.fallos += Number(d.contadores?.fallos || 0);
          permissionSummary.bloqueados += Number(d.contadores?.bloqueos || 0);
          continue;
        }
        permissionSummary.solicitados++;
        if (d.estado === 'aceptado') permissionSummary.ok++;
        if (d.exclusionPermanente === true) permissionSummary.baja++;
        if (d.motivoCancelacion === 'sin_respuesta_timeout' || (d.estado === 'pendiente' && new Date(d.pedidoAt || 0).getTime() <= Date.now() - 7200000)) permissionSummary.ignorados++;
        if (String(d.motivoCancelacion || '').includes('error')) permissionSummary.fallos++;
        if (d.exclusionPermanente === true) permissionSummary.bloqueados++;
        permissions.push({
          numero:String(d.nroTel || ''), estado:String(d.estado || ''),
          motivo:String(d.exclusionMotivo || d.motivoCancelacion || ''),
          pedidoAt:d.pedidoAt || null, respuestaAt:d.aceptadoAt || d.canceladoAt || d.updatedAt || null
        });
      }

      const publicContacts = (contactRows || []).map((r) => {
        const contact = String(r._id || '');
        const origins = outgoingOrigins?.contacts?.get(contact) || {};
        if (!isSuper) return { contact, outgoingAsisto: Number(origins.asisto || 0), lastAsistoAt: origins.lastAsistoAt || null };
        return {
          contact,
          incoming: Number(r.incoming || 0),
          outgoing: Number(r.outgoing || 0),
          outgoingAsisto: Number(origins.asisto || 0),
          outgoingManual: Number(origins.manual || 0),
          outgoingUnknown: Number(origins.unknown || 0),
          lastAsistoAt: origins.lastAsistoAt || null,
          total: Number(r.total || 0),
          firstAt: r.firstAt || null,
          lastAt: r.lastAt || null,
        };
      }).filter((r) => isSuper || r.outgoingAsisto > 0)
        .sort((a, b) => new Date(b.lastAsistoAt || 0).getTime() - new Date(a.lastAsistoAt || 0).getTime());
      const publicSummary = isSuper ? {
        incoming: Number(summary.incoming || 0),
        outgoing: Number(summary.outgoing || 0),
        outgoingAsisto: Number(outgoingOrigins?.totals?.asisto || 0),
        outgoingManual: Number(outgoingOrigins?.totals?.manual || 0),
        outgoingUnknown: Number(outgoingOrigins?.totals?.unknown || 0),
        total: Number(summary.total || 0),
        contacts: Array.isArray(summary.contactsSet) ? summary.contactsSet.filter(Boolean).length : 0,
        firstAt: summary.firstAt || null,
        lastAt: summary.lastAt || null,
      } : { outgoingAsisto: Number(outgoingOrigins?.totals?.asisto || 0) };

      return res.status(200).json({
        ok: true,
        tenantId,
        numero,
        from,
        to,
        range: { start, end },
        summary: publicSummary,
        overall: isSuper ? {
          lastMessageAt: lastOverall?.at || null,
          inactivityMs,
          inactivityLabel: inactivityMs == null ? '' : wwebHumanizeMs(inactivityMs),
        } : {},
        permissionSummary: isSuper ? permissionSummary : {},
        permissions: isSuper ? permissions : [],
        contacts: publicContacts,
      });
    } catch (e) {
      console.error("api/wweb/stats error:", e);
      return res.status(500).json({ ok:false, error: "Error leyendo estadísticas." });
    }
  });

  // Historial de eventos (admin actions)
  app.get("/api/wweb/history", requireAuth, requireWwebAccess, async (req, res) => {
    try {
      const db = await getDb();
       const role = String(req.user?.role || "").toLowerCase();
      const isSuper = role === "superadmin";
      const scope = await resolveWwebTenantScope(db, req.user);

      const tenantId = String(req.query?.tenantId || "").trim();
      const numero = String(req.query?.numero || "").trim();
      if (!tenantId || !numero) return res.status(400).json({ error: "tenantId y numero requeridos" });
      if (!wwebTenantAllowed(scope, tenantId)) return res.status(403).json({ error: "forbidden" });

      const items = await db.collection("wa_wweb_history")
        .find({ tenantId, numero })
        .sort({ at: -1 })
        .limit(100)
        .toArray();

      const out = (items || []).map((x) => ({
        at: x.at || x.createdAt || null,
        event: x.event || "",
        host: x.host || "",
        by: x.by || "",
      }));

      return res.status(200).json(out);
    } catch (e) {
      console.error("api/wweb/history error:", e);
      return res.status(500).json({ ok: false, error: "Error leyendo historial." });
    }
  });

  // Encola una acción para que el script de whatsapp-web.js la tome (si lo tenés polling)
  app.post("/api/wweb/action", requireAuth, requireWwebAccess, async (req, res) => {
    try {
      const lockId = String(req.body?.lockId || "").trim();
      const rawAction = String(req.body?.action || "").trim().toLowerCase();
      let action = rawAction; // 'restart' | 'clear_auth' | 'release'
      let reason = String(req.body?.reason || "").trim();
      if (!lockId) return res.status(400).json({ error: "lockId requerido." });
      if (!action) return res.status(400).json({ error: "action requerida." });

      if (action === "reiniciar") action = "restart";
      if (["resetauth", "reset_auth", "delete_auth", "borrar_auth", "borrar_autenticacion", "nuevo_qr"].includes(action)) action = "clear_auth";
      if (action === "restart" && !reason) reason = "phone_web_restart";
      if (action === "clear_auth" && !reason) reason = "phone_web_clear_auth";

      const db = await getDb();
      const scope = await resolveWwebTenantScope(db, req.user);
      const tenantFilter = wwebTenantFilter(scope);

      const lock = await db.collection("wa_locks").findOne({ _id: lockId, ...tenantFilter });
      if (!lock) return res.status(404).json({ error: "Lock no encontrado (o no autorizado)." });

      const now = new Date();
      const by = String(req.user?.email || req.user?.user || req.user?.username || "");
      const tenantId = String(lock.tenantId || "").trim();
      const numero = String(lock.numero || lock.number || lock.phone || "").trim();
      await db.collection("wa_wweb_actions").insertOne({
        lockId: String(lockId),
        tenantId,
        numero,
        action,
        reason,
        requestedBy: by,
        requestedAt: now,
      });

      const historyEvent = action === "restart"
        ? "phone_web_restart"
        : (action === "clear_auth" ? "phone_web_clear_auth" : ("action_" + action));
      await db.collection("wa_wweb_history").insertOne({
        lockId: String(lockId),
        tenantId,
        numero,
        event: historyEvent,
        host: lock.host || lock.hostname || "",
        by,
        detail: action === "clear_auth" ? { requested: true, action: "clear_auth" } : null,
        at: now,
      });

      return res.status(200).json({ ok: true });
    } catch (e) {
      return res.status(200).json({ ok: true, action, reason });
      return res.status(500).json({ ok: false, error: "Error creando acción." });
    }
  });

}

// Middleware protector por prefijo + permisos
function protectRoutes(app) {
  app.use((req, res, next) => {
    const p = req.path || "";
    // The extension router authenticates either the current Asisto session or
    // the approved Baileys device token. Let it receive bearer requests before
    // the browser-only login middleware can turn them into an HTML redirect.
    if (p.startsWith('/api/support/extension/')) return next();
    // These desktop endpoints authenticate their own device token (start is
    // limited pairing). Browser approval/revocation still require login here.
    if (req.method === 'POST' && /^\/api\/support\/device\/(?:start|poll|heartbeat|session|messages|contacts|work|transcription\/(?:settings|next|complete))$/.test(p)) return next();

    // públicas
    if (
      p === "/" ||
      p === "/novedades" ||
      p === "/healthz" ||
      p === "/robots.txt" ||
      p === "/sitemap.xml" ||
      p === "/login" ||
      p === "/contact" ||
      p === "/logout" ||
      p.startsWith("/static/") ||
      p.startsWith("/webhook") ||
      p.startsWith("/cache/") ||
      p.startsWith("/qr/") ||
      p.startsWith("/customer-app/") ||
      p.startsWith("/api/customer-app/") ||
      p.startsWith("/api/mecan-account/") ||
      p.startsWith("/resto/") ||
      p.startsWith("/api/public/resto/") ||
      p.startsWith("/api/ext/qr/") ||
      p.startsWith("/api/ext/wweb/") ||
      p.startsWith("/api/ext/domain-status") ||
      p.startsWith("/api/ext/help") ||
      p.startsWith("/api/ext/ayuda")
    ) return next();

// =============================
// LEGACY DUPLICATES (renamed)
// (evita que pisen las versiones SEO + drawer)
// =============================

    // requiere login
    const protectedPrefixes = ["/admin", "/api", "/ui"];
    const protectedExact = ["/app", "/productos", "/horarios", "/comportamiento", "/canales"];

    if (protectedExact.includes(p) || protectedPrefixes.some((pref) => p.startsWith(pref))) {
      return requireAuth(req, res, () => {
         // defensa extra: aunque alguien tenga sesión, no queremos indexar pantallas privadas
        try { res.set("X-Robots-Tag", "noindex, nofollow"); } catch {}
        const required = requiredAccessForPath(p);
        if (required.length && !hasAccess(req.user, ...required)) {
          if (p.startsWith("/api")) return res.status(403).json({ error: "forbidden" });
          return res.status(403).send("403 - No autorizado");
        }
        return next();
      });
    }

    return next();
  });
}

module.exports = {
  publicLandingPage: options => loginPage({ ...options, baseUrl: PUBLIC_SEO_ORIGIN }),
  attachUser,
  hasAccess,
  requireAuth,
  requireAdmin,
  requireWwebAccess,
  mountAuthRoutes,
  protectRoutes,
  appShell,
  resolveTenantId,
  resolveWwebTenantScope,
  wwebTenantFilter,
  wwebTenantAllowed,
  hashPassword,
  verifyPassword,
  getNavItemsForUser,
};
