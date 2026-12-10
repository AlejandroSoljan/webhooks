const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

test('GET de playlist MSM con detalle usa el catálogo y el formato público de Ayuda', async t => {
  process.env.HELP_API_KEY = 'test-detail';
  const id = '00000000-0000-4000-8000-000000000001';
  const ids = ['300', '100', '300', '999'];
  const source = 'https://example.invalid/catalog.csv';
  const agents = [
    { tenantId: 'MSM', help_agent: 'MANAGER', help_enabled: true },
    { tenantId: 'OTHER', help_agent: 'OTHER', help_enabled: true }
  ];
  let loads = 0, unavailable = true;
  const db = {
    collection(name) {
      if (name === 'tenant_config') return { find: () => ({ toArray: async () => agents }) };
      if (name === 'settings') return { async findOne(query) {
        assert.equal(query._id, 'help:MANAGER');
        return { source_url: source };
      } };
      assert.equal(name, 'help_playlists');
      return { async findOne(query) {
        if (query._id !== id) return null;
        assert.ok(agents.some(a => a.tenantId === query.tenantId && a.help_agent === query.agente));
        return { ...query, nombre: 'Demo', descripcion: 'Prueba', vimeo_ids: ids };
      } };
    }
  };
  t.mock.method(require('../db'), 'getDb', async () => db);
  const request = global.fetch;
  t.mock.method(global, 'fetch', async url => {
    assert.equal(url, source);
    loads++;
    if (unavailable) return new Response('upstream error', { status: 503 });
    return new Response([
      'Titulo,Tipo,Caratula,ID Vimeo,Ventana que aplica,Version Desde,Version Hasta,Importancia,Tags,Descripcion,Transcripcion',
      'Uno,Curso,uno.png,100,,,,1,,Primero,Privado',
      'Anterior,Guía,ant.jpg,300,,,4.9,3,,Antiguo,Privado',
      'Tres,Guía,tres.jpg,300,,5.0,,2,,Tercero,Privado',
      'Distinto,Guía,otro.jpg,9990,,,,2,,Otro,Privado'
    ].join('\n'));
  });
  const app = express();
  require('../help_tool').mountHelpTool(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/ext/';
  const item = 'ayuda/playlists/' + id;
  const headers = { 'X-API-Key': 'test-detail', 'Content-Type': 'application/json' };
  async function get(path, status = 200) {
    const res = await request(base + path, { headers });
    assert.equal(res.status, status);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return res.json();
  }
  const detail = '?detalle_videos=true';
  const plain = await get(item);
  assert.deepEqual(plain.vimeo_ids, ids);
  assert.deepEqual(await get(item + '?incluir_detalle=true'), plain);
  for (const param of ['', 'false', '1', 'TRUE', 'otro', 'true&detalle_videos=true']) {
    assert.deepEqual(await get(item + '?detalle_videos=' + param), plain);
  }
  assert.deepEqual(await get(item + '?detalle_videos[x]=true'), plain);
  assert.equal((await request(base + item + detail)).status, 401);
  await get(item.slice(0, -1) + '2' + detail, 404);
  assert.deepEqual((await get(item + detail + '&agente=OTHER&dominio=MSM')).vimeo_ids, ids);
  assert.equal(loads, 0);
  assert.deepEqual(await get(item + detail, 500), { ok: false, error: 'playlist_internal_error' });
  assert.deepEqual(await get(item), plain);
  unavailable = false;
  const first = await get(item + detail);
  assert.equal(first.vimeo_ids[0].titulo, 'Anterior');
  const expanded = await get('help/playlists/' + id + detail + '&agente=manager&version=5.09');
  const video = { vimeo_id: '300', tipo: 'Guía', titulo: 'Tres', caratula: 'tres.jpg', importancia: 2, descripcion: 'Tercero' };
  assert.deepEqual(expanded, { ...plain, vimeo_ids: [
    video, { vimeo_id: '100', tipo: 'Curso', titulo: 'Uno', caratula: 'uno.png', importancia: 1, descripcion: 'Primero' },
    video, { vimeo_id: '999' }
  ] });
  const post = await request(base + 'ayuda', {
    method: 'POST', headers,
    body: JSON.stringify({ dominio: 'MSM', version: '5.09', usuario: 'test', vimeo_id: '300' })
  });
  assert.equal(post.status, 200);
  assert.deepEqual((await post.json()).vimeo_ids, [expanded.vimeo_ids[0]]);
  assert.deepEqual(await get(item), plain);
  assert.equal(loads, 2); // Un fallo y una lectura exitosa, luego se reutiliza la caché.
});
