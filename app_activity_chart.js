// Asisto | Tablero de actividad por dominio
(() => {
  'use strict';
  const root = document.getElementById('asisto-centro');
  const get = id => root.querySelector('#activity-' + id);
  const tenant = root.querySelector('#ac-app');
  const numbers = new Intl.NumberFormat('es-AR');
  const metrics = [
    ['registered', 'Celulares nuevos', 'Primera alta conocida'],
    ['active', 'Celulares activos', 'Con actividad registrada'],
    ['sessions', 'Sesiones', 'Aperturas de sesión en la app'],
    ['opened', 'Aperturas de avisos', 'Toques registrados en notificaciones']
  ];
  const actions = {
    screen_home: 'Inicio', screen_turns: 'Consulta de turnos', screen_ticket: 'Vista de mi turno',
    ticket_requested: 'Solicitud de turno', ticket_cancelled: 'Cancelación de turno',
    scan_started: 'Apertura del escáner', product_view: 'Consulta de productos'
  };
  let data, generation = 0, controller;

  function element(tag, value, className) {
    const node = document.createElement(tag);
    if (value !== undefined) node.textContent = value;
    if (className) node.className = className;
    return node;
  }

  function renderTotals() {
    get('stats').replaceChildren(...metrics.map(([key, label, description]) => {
      const tile = element('div', undefined, 'panel metric');
      tile.append(element('p', label), element('strong', numbers.format(data.summary[key])),
        element('span', description));
      return tile;
    }));
    const outcomes = [['accepted', 'Aceptadas por Firebase'], ['failed', 'Envíos fallidos'], ['opened', 'Aperturas en el período']];
    get('push').replaceChildren(...outcomes.map(([key, label]) => {
      const item = element('li');
      item.append(element('span', label), element('b', numbers.format(data.summary[key])));
      return item;
    }));

    const registrations = data.latestRegistrations || [];
    get('registrations').replaceChildren(...registrations.map(device => {
      const row = element('div', undefined, 'activity');
      const link = element('button', device.name || 'Dispositivo sin identificar', 'textbutton');
      link.type = 'button';
      link.dataset.go = 'devices';
      link.dataset.device = device.installId;
      const stamp = new Date(device.at);
      const time = element('time', stamp.toLocaleString('es-AR', {
        timeZone: 'America/Argentina/Buenos_Aires', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'
      }));
      time.dateTime = stamp.toISOString();
      row.append(link, time);
      return row;
    }));
    if (!registrations.length) get('registrations').append(element('p', 'Sin altas en el período.', 'empty'));

    const ranking = Object.entries(actions).map(([key, label]) => ({
      label, total: data.series.reduce((sum, point) => sum + (point.counts[key] || 0), 0)
    })).filter(row => row.total > 0).sort((a, b) => b.total - a.total);
    const usage = get('usage');
    usage.replaceChildren();
    for (const {label, total} of ranking) {
      const row = element('div', undefined, 'barrow');
      const heading = element('div', undefined, 'row between');
      heading.append(element('span', label), element('strong', numbers.format(total)));
      const track = element('div', undefined, 'track');
      const fill = element('span');
      fill.style.width = (100 * total / ranking[0].total) + '%';
      track.append(fill);
      row.append(heading, track);
      usage.append(row);
    }
    if (!ranking.length) usage.append(element('p', 'Sin acciones de uso registradas en este período.', 'empty'));
  }

  function pointValue(point, key) {
    return point[key] ?? point.counts[key] ?? 0;
  }

  function axisLabel(at) {
    return data.hour ? at.slice(11) : at.slice(8, 10) + '/' + at.slice(5, 7);
  }

  function svg(tag, attributes, value) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, attribute] of Object.entries(attributes)) node.setAttribute(key, attribute);
    if (value !== undefined) node.textContent = value;
    return node;
  }

  function renderSeries() {
    if (!data) return;
    const key = get('metric').value;
    const label = get('metric').selectedOptions[0].textContent;
    const points = data.series;
    const values = points.map(point => pointValue(point, key));
    const max = Math.max(0, ...values);
    const plot = get('plot');
    plot.replaceChildren();
    get('table-label').textContent = 'Ver valores ' + (data.hour ? 'por hora' : 'por día');
    get('table').replaceChildren();
    if (get('values').open) renderTable();
    if (!max) {
      plot.append(element('p', 'Sin registros para este indicador en el período.', 'empty'));
      return;
    }
    const chart = svg('svg', {viewBox: '0 0 640 210', class: 'dash-chart', role: 'img',
      'aria-label': label + ' ' + (data.hour ? 'por hora' : 'por día')});
    const divisions = Math.min(3, max);
    const step = Math.ceil(max / divisions);
    const y = value => 170 - 145 * value / (divisions * step);
    const x = index => 48 + 570 * index / Math.max(1, values.length - 1);
    for (let tick = 0; tick <= divisions; tick++) {
      const value = tick * step;
      chart.append(svg('line', {x1: 48, x2: 618, y1: y(value), y2: y(value)}),
        svg('text', {x: 42, y: y(value) + 4, 'text-anchor': 'end'}, numbers.format(value)));
    }
    const coordinates = values.map((value, i) => x(i) + ',' + y(value)).join(' ');
    chart.append(svg('polyline', {points: coordinates}));
    if (values.length <= 36) {
      values.forEach((value, i) => {
        const dot = svg('circle', {cx: x(i), cy: y(value), r: 3});
        dot.append(svg('title', {}, axisLabel(points[i].at) + ' · ' + numbers.format(value)));
        chart.append(dot);
      });
    }
    const ticks = new Set([0, Math.round((values.length - 1) / 2), values.length - 1]);
    for (const index of ticks) {
      chart.append(svg('text', {x: x(index), y: 198, 'text-anchor': 'middle'}, axisLabel(points[index].at)));
    }
    plot.append(chart);
  }

  function renderTable() {
    if (!data || !get('values').open) return;
    const table = element('table');
    const header = table.createTHead().insertRow();
    const metric = get('metric');
    header.append(element('th', data.hour ? 'Hora argentina' : 'Fecha'), element('th', metric.selectedOptions[0].textContent));
    const body = table.createTBody();
    for (const point of data.series) {
      const row = body.insertRow();
      row.insertCell().textContent = axisLabel(point.at);
      row.insertCell().textContent = numbers.format(pointValue(point, metric.value));
    }
    get('table').replaceChildren(table);
  }

  function preset() {
    const selection = get('preset').value;
    if (selection === 'custom') return;
    const today = new Date().toLocaleDateString('en-CA', {timeZone: 'America/Argentina/Buenos_Aires'});
    let from = today;
    if (selection === 'month') from = today.slice(0, 8) + '01';
    if (selection === 'week') from = new Date(Date.parse(today + 'T00:00:00Z') - 6 * 86400000).toISOString().slice(0, 10);
    get('from').value = from;
    get('to').value = today;
    load();
  }

  async function load() {
    const seq = ++generation;
    controller?.abort();
    controller = new AbortController();
    data = null;
    get('content').hidden = true;
    get('status').textContent = 'Cargando indicadores…';
    const params = new URLSearchParams({from: get('from').value, to: get('to').value});
    try {
      if (!params.get('from') || !params.get('to') || params.get('from') > params.get('to')) throw Error('Revisá las fechas del período.');
      const url = '/api/customer-notifications/' + encodeURIComponent(tenant.value) + '/center/summary?' + params;
      const response = await fetch(url, {credentials: 'same-origin', signal: controller.signal});
      if (!response.ok) throw Error(response.status === 400 ? 'Elegí un período de hasta 366 días.' : 'No se pudo cargar el tablero. Volvé a intentar con Actualizar.');
      const result = await response.json();
      if (seq !== generation) return;
      data = result;
      renderTotals();
      renderSeries();
      get('status').textContent = '';
      get('content').hidden = false;
    } catch (error) {
      if (seq === generation) get('status').textContent = error.message;
    }
  }

  get('filters').onsubmit = event => { event.preventDefault(); load(); };
  for (const id of ['from', 'to']) get(id).oninput = () => { get('preset').value = 'custom'; };
  get('preset').onchange = preset;
  get('metric').onchange = renderSeries;
  get('values').ontoggle = renderTable;
  tenant.addEventListener('change', load);
  preset();
})();
