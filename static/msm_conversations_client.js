(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const root = '/api/admin/asisto-inbox';
  const drafts = new Map();
  const sending = new Set();
  const input = $('textarea');
  const messages = $('#messages');
  const warning = $('#warning');
  const chatFromUrl = () => new URLSearchParams(location.search).get('chat') || '';
  let items = [], current = '', loaded = '', revision = 0, signature = '', online = false;
  const el = (tag, text, cls) => {
    const node = document.createElement(tag);
    node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  function time(value) {
    return new Date(value).toLocaleString('es-AR', { day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit' });
  }
  async function request(path, body) {
    const options = body ? {
      method: 'POST', headers: { 'Content-Type':'application/json', 'X-Asisto-Inbox':'1' },
      body: JSON.stringify(body),
    } : {};
    const result = await fetch(root + path, { ...options, cache: 'no-store' });
    if (result.redirected) {
      location.assign('/login?to=' + encodeURIComponent(location.pathname + location.search));
      throw Error('Ingresá nuevamente a Asisto.');
    }
    const data = await result.json().catch(() => ({}));
    if (!result.ok) throw Error(data.error || 'No pudimos actualizar la conversación.');
    return data;
  }
  function controls() {
    $('#connection').textContent = online ? 'WhatsApp conectado' : 'Sin conexión';
    $('#connection').dataset.online = online;
    input.disabled = !current || current !== loaded || sending.has(current);
    $('.send').disabled = input.disabled || !online || !input.value.trim();
  }
  function list() {
    const query = $('#search').value.replace(/\D/g,'');
    const target = $('#contacts');
    target.replaceChildren();
    for (const row of items.filter(i => i.contact.includes(query))) {
      const button = el('button', '', 'contact');
      button.setAttribute('aria-current', String(row._id === current));
      const copy = el('div', '', 'copy');
      const pending = !row.sent || !row.lastReply || row.lastIncoming > row.lastReply;
      copy.append(el('strong', '+' + row.contact), el('small', pending ? 'Por responder' : 'Respondió ' + row.operator, pending ? 'pending' : ''));
      button.append(el('span', row.contact.slice(-3), 'avatar'), copy, el('time', time(row.updatedAt)));
      button.onclick = () => choose(row._id, true);
      target.append(button);
    }
    if (!target.children.length) target.append(el('p', query ? 'Sin coincidencias' : 'Todavía no hay mensajes.', 'empty'));
  }
  function render(data) {
    $('#contact').textContent = '+' + data.contact;
    $('#avatar').textContent = data.contact.slice(-3);
    const next = JSON.stringify(data.messages);
    if (signature === next) return;
    const nearEnd = !signature || messages.scrollHeight - messages.scrollTop - messages.clientHeight < 64;
    signature = next;
    messages.replaceChildren();
    for (const message of data.messages) {
      const bubble = el('div', '', 'bubble' + (message.operator ? ' out' : ''));
      if (message.operator) bubble.append(el('strong', message.operator));
      if (message.attachment) bubble.append(el('em', 'Adjunto · ' + message.attachment));
      if (message.text) bubble.append(el('p', message.text));
      const status = message.status ? message.status + ' · ' : '';
      bubble.append(el('small', status + time(message.at), message.status === 'Falló el envío' ? 'failed' : ''));
      messages.append(bubble);
    }
    if (nearEnd) messages.scrollTop = messages.scrollHeight;
  }
  async function refresh() {
    const seq = ++revision;
    try {
      const [result, detail] = await Promise.all([request(''), current ? request('/' + current) : null]);
      if (seq !== revision) return;
      online = result.online && (!detail || detail.online);
      items = result.items;
      list();
      if (detail) { render(detail); loaded = current; }
      if (warning.dataset.type === 'load') warning.textContent = '';
    } catch (err) {
      if (seq !== revision) return;
      online = false;
      warning.dataset.type = 'load';
      warning.textContent = err.message;
    } finally { if (seq === revision) controls(); }
  }
  function choose(id, navigate) {
    current = /^[a-f0-9]{24}$/.test(id) ? id : '';
    if (navigate) history.pushState(null, '', location.pathname + (current ? '?chat=' + current : ''));
    loaded = signature = '';
    warning.textContent = '';
    input.value = drafts.get(current)?.text || '';
    messages.replaceChildren();
    $('#contact').textContent = 'Cargando…';
    $('#avatar').textContent = '';
    $('main').classList.toggle('open', !!current);
    $('article').hidden = !current;
    $('#start').hidden = !!current;
    list();
    controls();
    refresh();
  }
  input.oninput = () => {
    drafts.set(current, { text: input.value, requestId: crypto.randomUUID() });
    controls();
  };
  $('form').onsubmit = async event => {
    event.preventDefault();
    const id = current, draft = drafts.get(id);
    if ($('.send').disabled || !draft?.text.trim() || sending.has(id)) return;
    sending.add(id);
    warning.textContent = '';
    controls();
    try {
      await request('/' + id + '/reply', draft);
      drafts.delete(id);
      if (id === current) input.value = '';
      await refresh();
    } catch (err) {
      warning.dataset.type = 'send';
      warning.textContent = id === current ? err.message : 'Una respuesta no se pudo enviar. Se conservó el borrador.';
    } finally { sending.delete(id); controls(); }
  };
  $('#search').oninput = list;
  $('#back').onclick = () => choose('', true);
  window.addEventListener('popstate', () => choose(chatFromUrl(), false));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  choose(chatFromUrl(), false);
  setInterval(() => { if (!document.hidden) refresh(); }, 5000);
})();
