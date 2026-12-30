// Asisto | Rutas protegidas de facturación, 5.00.385 | 2026-12-30
'use strict';

const { report, setMinimum, canonical, fail } = require('./billing_cycles');
const { renderCustomer, renderAdmin, renderAccessError } = require('./billing_cycle_ui');
const { sheets, pdf, workbook } = require('./billing_cycle_exports');
const { webRequest, verifyLink, manageLink, address } = require('./billing_web_links');

function mountCycleRoutes(app, auth, access, database, rates) {
  const guard = [auth.requireAuth, access];
  const isSuper = req => req.user?.role === 'superadmin';
  const adminOnly = (req,res,next) => isSuper(req) ? next() : res.status(403).json({ error:'Acceso denegado.' });
  const route = (fn, externalPage=false) => async (req,res) => {
    res.set('Cache-Control','private, no-store');
    res.set('Referrer-Policy','no-referrer');
    res.set('X-Robots-Tag','noindex, nofollow, noarchive');
    try { await fn(req,res); }
    catch (e) {
      if (externalPage && e.status===403) return res.status(403).type('html').send(renderAccessError());
      if (!e.publicMessage) console.error('[billing-cycle]', e.name, e.code || 'internal');
      res.status(e.publicMessage ? e.status : 500).json({ ok:false, error:e.publicMessage || 'No se pudo generar el listado. Volvé a intentar.' });
    }
  };
  app.get('/admin/token-control/billing', ...guard, adminOnly, route(async (_,res) => res.type('html').send(renderAdmin())));
  app.get('/admin/token-control/mine', ...guard, route(async (req,res) => res.type('html').send(renderCustomer(isSuper(req)))));
  const checkWrite = req => {
    if (!req.is('application/json') || req.get('X-Asisto-Billing') !== '1' ||
        (req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site') !== 'same-origin')) fail(403,'Solicitud no permitida.');
  };
  app.post('/api/token-control/billing/link/:owner', ...guard, adminOnly, route(async (req,res) => {
    checkWrite(req);
    res.json(await manageLink(await database(), req.params.owner, req.body, req.user));
  }));
  app.put('/api/token-control/billing/minimum/:owner', ...guard, adminOnly, route(async (req,res) => {
    checkWrite(req);
    res.json(await setMinimum(await database(), req.params.owner, req.body, req.user));
  }));
  app.get('/api/token-control/billing', ...guard, route(async (req,res) => {
    const admin = req.query.view === 'admin';
    if (admin && !isSuper(req)) fail(403,'Acceso denegado.');
    const requested = req.query.owner;
    if (!isSuper(req) && (requested !== undefined || req.query.tenantId !== undefined ||
        req.query.tenant !== undefined || req.query.dominio !== undefined || req.get('x-tenant-id'))) {
      fail(403,'Acceso restringido al dominio de la sesión.');
    }
    const owner = isSuper(req) && requested ? requested : admin ? '' : canonical(req.user.tenantId);
    if ((!owner && !admin) || (owner && (typeof owner !== 'string' || !/^[A-Z0-9][A-Z0-9_-]{0,59}$/.test(owner)))) {
      fail(403,'Dominio no autorizado.');
    }
    return sendReport(req,res,await database(),owner,admin);
  }));

  // La aplicación externa nunca hereda el alcance ni el rol de una sesión abierta.
  app.get('/mis-consumos', route(async (req,res) => {
    const { owner, key, viaHeader } = webRequest(req,true);
    if (key !== undefined) {
      const proof = await verifyLink(await database(),owner,key);
      const path = address(owner,proof);
      // La aplicación puede pedir el enlace por cabecera sin incluir su clave en la URL.
      if (viaHeader) return res.json({ok:true,path});
      return res.redirect(303,path);
    }
    // El fragmento del enlace sólo lo recibe el navegador. Este HTML no contiene consumos.
    res.set('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'");
    res.type('html').send(renderCustomer(false,owner));
  }, true));
  app.get('/mis-consumos/datos', route(async (req,res) => {
    const { owner, key } = webRequest(req,false);
    const db = await database();
    await verifyLink(db,owner,key);
    return sendReport(req,res,db,owner,false);
  }));

  async function sendReport(req,res,db,owner,admin) {
    const format = req.query.format;
    if (format !== undefined && !['pdf','xlsx'].includes(format)) fail(400,'Formato inválido.');
    const data = await report(db, { owner, admin, key:req.query.period, compare:req.query.compare === '1' },rates);
    if (!format) return res.json(data);
    const tabs = sheets(data,admin);
    const content = format === 'pdf' ? await pdf(tabs) : await workbook(tabs);
    res.attachment('Asisto-' + (owner || 'facturacion') + '-' + data.period.key + '.' + format);
    res.send(content);
  }
}

module.exports = { mountCycleRoutes };
