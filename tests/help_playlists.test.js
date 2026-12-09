const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { mountHelpPlaylists } = require('../help_playlists');

test('HTTP playlists: persistencia, orden, validaciones y aislamiento', async t => {
  const rows = new Map();
  let enabled = true, fail = false, reads = 0;
  const app = express();
  const dependencies = {
    json: express.json({ limit: '128kb' }),
    requireAccess(req, res, next) {
      if (req.headers['x-api-key'] !== 'synthetic-key') return res.sendStatus(401);
      next();
    },
    async resolveOwner(agent) {
      return { domain: agent === 'OTHER' ? 'OTHER_TENANT' : 'MSM_TEST', enabled };
    },
    async getDb() {
      reads++;
      if (fail) throw new Error('private database error');
      return { collection(name) {
        assert.equal(name, 'help_playlists');
        return {
          async createIndex() {},
          find(query) {
            let result = [...rows.values()].filter(row => row.tenantId === query.tenantId && row.agente === query.agente);
            return {
              sort() { result.sort((a, b) => b.creada_en.localeCompare(a.creada_en) || b._id.localeCompare(a._id)); return this; },
              skip(n) { result = result.slice(n); return this; },
              limit(n) { result = result.slice(0, n); return this; },
              async toArray() { return result; }
            };
          },
          async insertOne(doc) { rows.set(doc._id, structuredClone(doc)); },
          async findOne(query) {
            const row = rows.get(query._id);
            return row && row.tenantId === query.tenantId && row.agente === query.agente ? row : null;
          },
          async findOneAndUpdate(query, update) {
            const row = await this.findOne(query);
            return row ? Object.assign(row, update.$set) : null;
          },
          async deleteOne(query) {
            const row = await this.findOne(query);
            return { deletedCount: row && rows.delete(query._id) ? 1 : 0 };
          }
        };
      } };
    }
  };
  mountHelpPlaylists(app, dependencies);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(path, body, key = 'synthetic-key', method = body === undefined ? 'GET' : 'POST') {
    const response = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-API-Key': key },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const text = await response.text();
    return { status: response.status, text, body: text.startsWith('{') ? JSON.parse(text) : null };
  }
  const path = '/api/ext/ayuda/playlists';
  const data = { nombre: 'Introducción', descripcion: 'Ejemplo sintético', vimeo_ids: ['300', '100', '300'] };
  assert.equal((await call(path, data, '')).status, 401);
  assert.equal(reads, 0);
  const created = await call(path, data);
  assert.equal(created.status, 201);
  assert.match(created.body.id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(created.body.vimeo_ids, data.vimeo_ids);
  assert.equal(rows.size, 1);
  const url = `${path}/${created.body.id}`;
  assert.deepEqual((await call(url)).body, created.body);
  assert.deepEqual((await call(`/api/ext/help/playlists/${created.body.id}`)).body, created.body);
  assert.equal((await call(url, undefined, 'wrong')).status, 401);
  assert.equal((await call(`${url}?agente=OTHER`)).status, 404);
  assert.equal((await call(`${url}?agente=SAME_TENANT_OTHER_AGENT`)).status, 404);
  assert.equal((await call(`${path}/00000000-0000-4000-8000-000000000000`)).status, 404);
  assert.equal((await call(`${path}/invalid`)).status, 400);
  for (const patch of [
    { nombre: '' }, { nombre: {} }, { nombre: 'a'.repeat(201) },
    { descripcion: null }, { descripcion: ' ' }, { descripcion: 'a'.repeat(4001) },
    { vimeo_ids: [] }, { vimeo_ids: ['0'] }, { vimeo_ids: [123] },
    { vimeo_ids: [{ $ne: null }] }, { vimeo_ids: ['12/34'] },
    { vimeo_ids: Array(501).fill('1') }, { agente: {} }
  ]) assert.equal((await call(path, { ...data, ...patch })).status, 400, JSON.stringify(patch).slice(0, 100));
  enabled = false;
  assert.equal((await call(path, data)).status, 403);
  assert.equal((await call(url)).status, 403);
  enabled = true;
  fail = true;
  const failed = await call(path, data);
  assert.equal(failed.status, 500);
  assert.equal(failed.text.includes('private'), false);
  fail = false;
  const second = await call('/api/ext/help/playlists', data);
  assert.equal(second.status, 201);
  assert.notEqual(second.body.id, created.body.id);
  const list = await call(`${path}?limit=1`);
  const defaultList = await call(path);
  assert.equal(defaultList.status, 200);
  assert.equal(defaultList.body.limit, 100);
  assert.deepEqual((await call(path + '?incluir_detalle=true')).body, defaultList.body);
  assert.equal(list.status, 200);
  assert.equal(list.body.playlists.length, 1);
  assert.equal(list.body.has_more, true);
  const next = await call(`${path}?limit=1&offset=1`);
  assert.equal(next.body.has_more, false);
  assert.notEqual(next.body.playlists[0].id, list.body.playlists[0].id);
  assert.deepEqual((await call(`${path}?agente=OTHER`)).body.playlists, []);
  assert.deepEqual((await call(`${path}?agente=SAME_TENANT_OTHER_AGENT`)).body.playlists, []);
  assert.equal((await call('/api/ext/help/playlists')).body.playlists.length, 2);
  assert.deepEqual((await call(`${path}?offset=2`)).body.playlists, []);
  for (const query of ['limit=0', 'limit=101', 'offset=-1', 'offset=10001', 'limit[x]=1']) {
    assert.equal((await call(`${path}?${query}`)).status, 400);
  }
  assert.equal((await call(path, undefined, '')).status, 401);
  const item = path + '/' + created.body.id;
  assert.equal((await call(item, { agente: 'OTHER', nombre: 'Ajena' }, undefined, 'PATCH')).status, 404);
  assert.equal((await call(item + '?agente=OTHER', undefined, undefined, 'DELETE')).status, 404);
  assert.equal((await call(item, { nombre: 'Editada' }, '', 'PATCH')).status, 401);
  assert.equal((await call(item, undefined, '', 'DELETE')).status, 401);
  assert.equal((await call(item, {}, undefined, 'PATCH')).status, 400);
  assert.equal((await call(item, { vimeo_ids: [] }, undefined, 'PATCH')).status, 400);
  const changed = await call(item, { nombre: 'Editada', vimeo_ids: ['100', '300'] }, undefined, 'PATCH');
  assert.equal(changed.status, 200);
  assert.equal(changed.body.descripcion, data.descripcion);
  assert.equal(changed.body.creada_en, created.body.creada_en);
  assert.deepEqual(changed.body.vimeo_ids, ['100', '300']);
  assert.deepEqual((await call(item)).body, changed.body);
  assert.equal((await call(item, undefined, undefined, 'DELETE')).status, 204);
  assert.equal((await call(item)).status, 404);
  assert.equal((await call(item, undefined, undefined, 'DELETE')).status, 404);
  enabled = false;
  assert.equal((await call(path)).status, 403);
});

test('montaje real de Ayuda exige su credencial antes de acceder a datos', async t => {
  process.env.HELP_API_KEY = 'synthetic-integration-key';
  const { mountHelpTool } = require('../help_tool');
  const app = express();
  mountHelpTool(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const helpHeaders = { 'X-API-Key': 'synthetic-integration-key', 'Content-Type': 'application/json' };
  const getById = await fetch(base + '/api/ext/ayuda?vimeo_id=123', { headers: helpHeaders });
  assert.equal(getById.status, 400);
  assert.equal((await getById.json()).error, 'ventana_required');
  const postWithQueryId = await fetch(base + '/api/ext/ayuda?vimeo_id=123', {
    method: 'POST', headers: helpHeaders, body: '{}'
  });
  assert.equal((await postWithQueryId.json()).error, 'ventana_required');
  const postWithBodyId = await fetch(base + '/api/ext/ayuda', {
    method: 'POST', headers: helpHeaders, body: JSON.stringify({ vimeo_id: '123' })
  });
  assert.equal((await postWithBodyId.json()).error, 'version_required');
  for (const prefix of ['ayuda', 'help']) {
    for (const method of ['GET', 'POST']) {
      const url = `${base}/api/ext/${prefix}/playlists${method === 'GET' ? '/00000000-0000-4000-8000-000000000000' : ''}`;
      assert.equal((await fetch(url, { method })).status, 401);
      // Invalid input with a valid key reaches validation, without database access.
      const response = await fetch(method === 'GET' ? url.replace(/00000000.*$/, 'invalid') : url, {
        method, headers: { 'X-API-Key': 'synthetic-integration-key' }
      });
      assert.equal(response.status, 400);
    }
  }
});
