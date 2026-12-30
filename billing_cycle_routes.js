// Asisto | Rutas protegidas de facturación, 5.00.385 | 2026-12-30
'use strict';

const { report, setMinimum, canonical, fail } = require('./billing_cycles');
const { renderCustomer, renderAdmin } = require('./billing_cycle_ui');
const { sheets, pdf, workbook } = require('./billing_cycle_exports');

function mountCycleRoutes(app, auth, access, database, rates) {
  const guard = [auth.requireAuth, access];
  const isSuper = req => req.user?.role === 'superadmin';
  const adminOnly = (req,res,next) => isSuper(req) ? next() : res.status(403).json({ error:'Acceso denegado.' });
  const route = fn => async (req,res) => {
    res.set('Cache-Control','private, no-store');
    res.set('Referrer-Policy','no-referrer');
    try { await fn(req,res); }
    catch (e) {
      if (!e.publicMessage) console.error('[billing-cycle]', e.name, e.code || 'internal');
      res.status(e.publicMessage ? e.status : 500).json({ ok:false, error:e.publicMessage || 'No se pudo generar el listado. Volvé a intentar.' });
    }
  };
  app.get('/admin/token-control/billing', ...guard, adminOnly, route(async (_,res) => res.type('html').send(renderAdmin())));
  app.get('/admin/token-control/mine', ...guard, route(async (req,res) => res.type('html').send(renderCustomer(isSuper(req)))));
  app.put('/api/token-control/billing/minimum/:owner', ...guard, adminOnly, route(async (req,res) => {
    if (!req.is('application/json') || req.get('X-Asisto-Billing') !== '1' ||
        (req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site') !== 'same-origin')) fail(403,'Solicitud no permitida.');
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
    const format = req.query.format;
    if (format !== undefined && !['pdf','xlsx'].includes(format)) fail(400,'Formato inválido.');
    const data = await report(await database(), { owner, admin, key:req.query.period, compare:req.query.compare === '1' },rates);
    if (!format) return res.json(data);
    const tabs = sheets(data,admin);
    const content = format === 'pdf' ? await pdf(tabs) : await workbook(tabs);
    res.attachment('Asisto-' + (owner || 'facturacion') + '-' + data.period.key + '.' + format);
    res.send(content);
  }));
}

module.exports = { mountCycleRoutes };
