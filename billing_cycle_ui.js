// Asisto | Mis consumos y listado administrativo, 5.00.385 | 2026-12-30
'use strict';
const css = require('node:fs').readFileSync(require.resolve('./static/billing_cycle_customer.css'), 'utf8');
const icons = {
  calendar:'M3 5h18v16H3z M3 10h18 M7 3v4m10-4v4',
  down:'m6 9 6 6 6-6',
  detalle:'M8 6h13M8 12h13M8 18h13M3 6h.1M3 12h.1M3 18h.1',
  comparar:'M5 20v-7M12 20V4M19 20V9',
  exportar:'M12 3v12m-5-5 5 5 5-5M3 15v5h18v-5',
  inicio:'M20 12H4m7-7-7 7 7 7'
};
const icon = k => `<svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[k]}"/></svg>`;
const downloads = '<button data-file="pdf">PDF</button><button data-file="xlsx">Excel</button>';
const period = '<select id="period" aria-label="Período de facturación" disabled><option value="">Cargando…</option></select>';
function page(title,style,content,admin,preview,externalOwner='',scopedProof='') {
  const args = JSON.stringify([admin,preview,externalOwner,scopedProof]).replaceAll('<','\\u003c');
  return `<!doctype html><html lang="es-AR"><head><meta charset="utf-8"><title>${title} · Asisto</title>
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{margin:0}button,select{cursor:pointer}button:disabled,select:disabled{cursor:wait;opacity:.65}[hidden]{display:none!important}
    button:focus-visible,select:focus-visible,a:focus-visible{outline:3px solid #48b1eb;outline-offset:2px}
    ${style}</style></head><body>${content}
    <script>(${client.toString()})(...${args})</script></body></html>`;
}
function renderAccessError() {
  return `<!doctype html><html lang="es-AR"><head><meta charset="utf-8">
    <title>Mis consumos · Asisto</title><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{margin:0;background:#010e22;color:#f4f8fd;font:16px/1.5 system-ui,sans-serif;min-height:100vh;display:grid;place-items:center}
    main{max-width:32rem;border:1px solid #284259;border-radius:18px;background:#071d33;margin:16px;padding:24px}
    b{color:#5de3bf}h1{font-size:23px;margin:10px 0}p{margin:0;color:#d2e0ed}</style></head>
    <body><main><b>Asisto · Mis consumos</b><h1>No pudimos validar el acceso</h1>
    <p>Verificá el dominio y la clave de la aplicación. Si el problema continúa, pedile al administrador que revise el acceso a consumos.</p>
    </main></body></html>`;
}
function renderCustomer(preview = false, externalOwner = '', scopedProof = '') {
  return page('Mis consumos', css + `
    body{background:#010e22} #asisto-ciclo{min-height:100vh;display:grid;align-items:center}
    #asisto-ciclo .caja{width:100%;min-width:0} #asisto-ciclo h2 span{overflow-wrap:anywhere}
    #asisto-ciclo .medio{min-width:0} #asisto-ciclo .salida{justify-content:center}
    #asisto-ciclo .numeros strong{overflow-wrap:anywhere}
    #asisto-ciclo .estado{flex:none} #asisto-ciclo .fechas{min-width:0}
    #asisto-ciclo .cab{min-width:0} #asisto-ciclo #notice{color:#e7f4fa}
    @container(max-width:600px){#asisto-ciclo h2{padding-right:102px}#asisto-ciclo header{align-items:start}#asisto-ciclo h2 span{min-width:0}#asisto-ciclo .marca{top:0}}
    @container(max-width:330px){#asisto-ciclo h2{padding-right:42px}}
    @container(max-width:456px){#asisto-ciclo .salida .opciones{flex-direction:row}#asisto-ciclo .diferencias td{white-space:normal;overflow-wrap:anywhere}}
    @container(max-width:388px){#asisto-ciclo .diferencias :is(td,th):last-child{display:none}}
  `,`
    <main id="asisto-ciclo"><div class="caja">
      <header>
        <div class="cab"><h2>Mis consumos <span id="owner"></span></h2>
          <div class="fila"><label class="fechas">${icon('calendar')}${period}${icon('down')}</label><span class="estado" id="status" hidden></span></div>
        </div>
        <div class="marca"><span><svg aria-hidden="true" viewBox="0 0 55 37" fill="currentColor"><path d="M1 34Q0 14 18 5Q20 4 21 6L23 11Q42 5 53 21Q43 14 27 20Q25 21 24 19L21 13Q6 18 1 34Z"/><circle cx="13" cy="29" r="4.2"/><circle cx="40" cy="26" r="4.4"/></svg></span>Asisto</div>
      </header>
      <div class="medio" aria-live="polite">
        <div id="notice">Consultando consumos…</div>
        <div id="inicio" class="numeros" hidden>
          <div><span id="amountTitle"></span><strong id="total"></strong><small id="info"></small></div>
          <div><span>Mensajes enviados</span><strong id="messages"></strong><small id="windows"></small></div>
        </div>
        <div id="detalle" hidden><table aria-label="Detalle en pesos"><tbody id="items"></tbody></table></div>
        <div id="comparar" hidden><table class="diferencias" aria-label="Comparación"><thead id="titles"></thead><tbody id="changes"></tbody></table></div>
        <div id="exportar" class="salida" hidden><div><b>Descargar resumen y comparación</b><div class="opciones" style="margin-top:12px">${downloads}</div><div id="downloadError" role="alert"></div></div></div>
      </div>
      <footer>
        ${Object.entries({inicio:'Volver',detalle:'Ver detalle',comparar:'Comparar',exportar:'Exportar'}).map(([mode,title]) => `<button data-mode="${mode}" hidden>${icon(mode)}${title}</button>`).join('')}
        <button id="retry" hidden>Reintentar</button>
      </footer>
    </div></main>`,false,preview,externalOwner,scopedProof);
}

function renderAdmin() {
  return page('Facturación',`
    *{box-sizing:border-box}body{font:14px/1.45 system-ui,sans-serif;background:#f1f5f9;color:#10233c;font-variant-numeric:tabular-nums}
    main{padding:clamp(12px,2vw,24px);max-width:1750px;margin:auto}
    h1,h2{margin:0;letter-spacing:-.03em}h1{font-size:25px}h2{font-size:18px}a{color:#086e69;font-weight:650;text-decoration:none}
    button,select,input,a.back{border:1px solid #cedbe8;border-radius:9px;background:white;color:#123955;font:inherit;padding:9px 13px}
    button{font-weight:600}button:hover,a.back:hover{background:#ebf7f4}
    .primary{background:#02796d;color:white;border-color:#02796d}.primary:hover{background:#075e55}
    nav,.tools,.head,.actions{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin:0 0 16px}
    .head{justify-content:space-between}nav{border-bottom:1px solid #d6e2ed;gap:24px}nav>*{padding:8px 2px}
    nav strong{color:#037b6e;border-bottom:3px solid #037b6e}nav a{color:#486075}
    #status{font-weight:650;color:#006b5c;background:#dcf5ed;border-radius:20px;padding:5px 10px}
    #stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(200px,100%),1fr));gap:12px;margin:16px 0}
    #stats>div,.panel{border:1px solid #dae3ed;background:white;padding:16px;border-radius:14px}
    #stats b{display:block;font-size:clamp(19px,2vw,25px);color:#102d47;margin:3px 0}
    #stats>div:last-child b,td:last-child{color:#006b5c;font-weight:750}
    #scroll{overflow:auto}table{width:100%;border-collapse:collapse;white-space:nowrap}td,th{padding:11px 9px;text-align:right;border-bottom:1px solid #e4eaf2}
    th{text-transform:uppercase;font-size:11px;color:#496078;background:#f4f8fc}td:first-child,th:first-child{text-align:left}
    td button{padding:5px 9px;color:#086d63}td small{display:block;max-width:280px;white-space:normal}
    small,#fx,#note,#stats>div{font-size:13px;color:#4c637b}tfoot td{font-weight:bold;background:#ecf8f5}
    .inactive td{color:#66798b}#notice,#formError{padding:12px 0;color:#8e4514}
    dialog{max-width:min(410px,95%);border:0;border-radius:16px;padding:22px;color:#10233c}
    dialog::backdrop{background:#071b3266}dialog input{display:block;width:100%;margin:5px 0}
    dialog label{display:block;margin:16px 0 8px}.actions{margin:12px 0 0}#note{margin-top:12px}
    .share{font-size:12px;margin-left:10px;padding:3px 7px}#revoke{color:#a53827}#linkError{color:#a53827;margin-top:8px}
    @media print{body{background:white;font-size:10px}main,.panel{padding:0;border:0}.head button,nav,.tools,button,select,#retry,#stats,.back{display:none!important}
    #scroll{overflow:visible}td,th{padding:6px 3px;font-size:9px}tr{break-inside:avoid}@page{size:A4 landscape}}
  `,`
    <main>
      <div class="head"><h1 id="heading">Control de Tokens</h1><button id="generate" class="primary" disabled>Generar listado</button></div>
      <nav><a href="/admin/token-control">Consumos</a><strong>Facturación</strong></nav>
      <div class="tools">${period}<span id="status" hidden></span>
        <select id="filter" aria-label="Dominio principal"><option value="">Todos los titulares</option></select>
        <button id="compare">Comparar</button><button id="reload">Actualizar</button>
      </div>
      <div id="notice" role="status"></div><button id="retry" hidden>Reintentar</button>
      <div id="content" hidden>
        <div id="stats"></div>
        <section class="panel">
          <div class="head"><h2 id="title"></h2><span id="fx"></span></div>
          <div id="scroll"><table><thead id="columns"></thead><tbody id="rows"></tbody><tfoot id="foot"></tfoot></table></div>
          <div id="note"></div>
          <div id="files" class="actions" hidden>${downloads}<button id="print">Imprimir</button></div>
        </section>
      </div>
      <dialog id="edit"><form id="editor"><h2 id="editTitle"></h2>
        <label>Mínimo facturable en pesos<input type="number" min="0" max="999999999" step="0.01" inputmode="decimal" id="amount" required></label>
        <small>Rige desde el período abierto. Con $ 0 se cobra solo el consumo. No cambia la habilitación de cobros.</small>
        <div id="formError" role="alert"></div>
        <div class="actions"><button type="button" id="cancel">Cancelar</button><button class="primary" id="save">Guardar mínimo</button></div>
      </form></dialog>
      <dialog id="webLink" aria-labelledby="linkTitle">
        <h2 id="linkTitle"></h2>
        <p>Quien tenga el enlace podrá consultar y descargar los consumos de este titular sin iniciar sesión.</p>
        <div id="linkStatus" role="status"></div>
        <label id="linkOutput" hidden>Enlace privado de la aplicación<input id="linkUrl" autocomplete="off" readonly></label>
        <div id="linkError" role="alert"></div>
        <div class="actions">
          <button id="issue" class="primary" hidden>Crear enlace</button>
          <button id="copyLink" class="primary" hidden>Copiar enlace</button>
          <button id="revoke" hidden>Revocar</button>
          <button id="closeLink">Cerrar</button>
        </div>
      </dialog>
    </main>`,true,false);
}

// Se sirve como script de la pantalla. Los textos de Mongo sólo entran por textContent.
function client(admin, preview, externalOwner, scopedProof) {
  const id = key => document.getElementById(key);
  const all = sel => Array.from(document.querySelectorAll(sel));
  const put = (key,text) => { id(key).textContent = text; };
  const fmt = n => Number(n).toLocaleString('es-AR');
  const usd = n => n.toLocaleString('es-AR',{maximumFractionDigits:6});
  const money = n => n == null ? 'Pendiente' : n.toLocaleString('es-AR',{style:'currency',currency:'ARS'});
  const date = (v,year=true) => new Date(v+'T12:00:00Z').toLocaleDateString('es-AR',{day:'numeric',month:'short',...(year?{year:'numeric'}:{}),timeZone:'UTC'}).replace(/ de /g,' ');
  const label = p => date(p.from) + ' – ' + date(p.to);
  const short = p => p.from.slice(0,7)===p.cut.slice(0,7) ? '20–'+date(p.cut,false) : date(p.from,false)+' – '+date(p.cut,false);
  const make = (tag,text='') => { const node = document.createElement(tag); node.textContent=text; return node; };
  const api = externalOwner ? '/mis-consumos/datos' : '/api/token-control/billing';
  // Las claves de integración se usan sólo en la apertura. Para enlaces privados
  // ya limitados al titular, leer el valor validado por URL o el fragmento anterior.
  const query = new URLSearchParams(location.search);
  const apiKey = externalOwner && (scopedProof || query.get('apiKey') || query.get('apikey') ||
    query.get('api_key') || query.get('key') || new URLSearchParams(location.hash.slice(1)).get('apiKey'));
  const externalOptions = externalOwner ? { credentials:'omit', redirect:'error', headers:{'X-API-Key':apiKey || ''} } : {};
  const owner = preview ? query.get('owner') : '';
  const modes = all('[data-mode]');
  let data, serial=0, view='inicio', listing=false, comparison=false, editing;
  function line(key,values) {
    const tr = make('tr');
    for (const value of values) {
      const cell = make(id(key).tagName==='THEAD'?'th':'td');
      cell.append(value);
      tr.append(cell);
    }
    id(key).append(tr);
    return tr;
  }
  function params(exporting=false) {
    const q = new URLSearchParams();
    if (externalOwner) q.set('dominio',externalOwner);
    if (admin) q.set('view','admin');
    if (id('period').value) q.set('period',id('period').value);
    if (owner) q.set('owner',owner);
    if (admin && exporting && id('filter').value) q.set('owner',id('filter').value);
    if (admin ? comparison : exporting || view==='comparar') q.set('compare','1');
    return q;
  }
  async function json(url,options={}) {
    if (externalOwner && !apiKey) throw Error('Falta la clave. Abrí el enlace completo de Mis consumos.');
    const res = await fetch(url,{cache:'no-store',...externalOptions,...options});
    if (res.redirected) throw Error('Sesión vencida. Volvé a ingresar a Asisto.');
    const body = await res.json();
    if (!res.ok || !body.ok) throw Error(body.error || 'No se pudo cargar el período.');
    return body;
  }
  function customer(){
    const r = data.rows[0], p = data.period;
    for (const button of modes) {
      button.hidden = button.dataset.mode === view;
      id(button.dataset.mode).hidden = button.dataset.mode !== view;
    }
    put('owner',r.owner);
    put('amountTitle',p.open?'Total estimado':'Total del período');
    put('total',money(r.total));
    put('info', !r.enabled ? 'Cobro desactivado' : r.warning || (r.adjustment ? 'Mínimo mensual aplicado' : r.minimum ? 'Mínimo mensual alcanzado' : 'Sin mínimo mensual'));
    put('messages',fmt(r.messages));
    put('windows',fmt(r.windows)+' ventanas facturables');
    put('items','');
    line('items',['WhatsApp',fmt(r.windows)+' ventanas',money(r.wa)]);
    line('items',['Inteligencia artificial', 'US$ '+usd(r.aiUsd)+(r.aiUsd && data.fx.rate?' × '+money(data.fx.rate)+' BCRA '+data.fx.date:''),money(r.ai)]);
    if (r.extra) line('items',['Otros servicios','',money(r.extra)]);
    if (r.enabled) line('items',['Ajuste al mínimo','Mínimo de '+money(r.minimum),money(r.adjustment)]);
    line('items',[r.enabled?id('amountTitle').textContent:'Cobro desactivado','',money(r.total)]);
    if (view==='comparar') {
      const prev = data.previous.rows[0];
      put('titles',''); put('changes','');
      line('titles',['Concepto',short(data.previous.period),short(p),'Variación']);
      for(const [name,key] of [['Mensajes','messages'],['Consumo','usage'],['Total','total']]){
        const f=key==='messages'?fmt:money, a=r[key], b=prev[key];
        const delta=b && a!=null ? (a/b-1)*100 : null;
        line('changes',[name,f(b),f(a),delta==null?'—':(delta>0?'+':'')+delta.toFixed(1).replace('.',',')+' %']);
      }
    }
  }
  function edit(r) {
    editing = { owner:r.owner, revision:r.revision, period:data.period.key };
    put('editTitle','Mínimo de '+r.owner);
    put('formError','');
    id('amount').value=r.minimum;
    id('edit').showModal();
  }
  async function accessLink(owner,action='status',state) {
    const dialog=id('webLink');
    if (state?.active && !confirm(action==='revoke'
      ? '¿Revocar el enlace de '+owner+'? Dejará de funcionar en la aplicación.'
      : '¿Reemplazar el enlace de '+owner+'? El anterior dejará de funcionar.')) return;
    if (action==='status') {
      put('linkTitle','Mis consumos · '+owner);
      dialog.showModal();
    }
    for(const key of ['issue','copyLink','revoke','linkOutput']) id(key).hidden=true;
    id('linkUrl').value='';
    put('linkError','');put('linkStatus','Consultando acceso…');
    id('closeLink').disabled=true;
    dialog.oncancel=event=>event.preventDefault();
    try {
      const result=await json(api+'/link/'+encodeURIComponent(owner),{
        method:'POST',headers:{'Content-Type':'application/json','X-Asisto-Billing':'1'},
        body:JSON.stringify({action,revision:state?.revision})
      });
      put('linkStatus',result.domainKey?'Usa la clave configurada del dominio. Copiá este enlace para compartir solo la lectura de consumos.':
        result.path?'Copialo ahora. Por seguridad se muestra una sola vez.':
        result.active?'Ya hay un enlace activo. Reemplazalo sólo si vas a actualizar la aplicación.':
        action==='revoke'?'Enlace revocado.':'Todavía no hay un enlace activo.');
      id('issue').hidden=!!result.path;
      put('issue',result.active?'Reemplazar enlace':'Crear enlace');
      id('revoke').hidden=!result.active;
      put('revoke',result.domainKey?'Revocar enlace anterior':'Revocar');
      id('revoke').onclick=()=>accessLink(owner,'revoke',result);
      id('issue').onclick=()=>accessLink(owner,'issue',result);
      if(result.path){
        id('linkUrl').value=new URL(result.path,location.origin).href;
        id('linkOutput').hidden=id('copyLink').hidden=false;
        put('copyLink','Copiar enlace');
      }
    } catch(err) { put('linkStatus','');put('linkError',err.message); }
    finally { id('closeLink').disabled=false;dialog.oncancel=null; }
  }
  function panel(){
    if (!data) return;
    const p = data.period, f = data.fx;
    const rows = data.rows.filter(r=>!id('filter').value || r.owner===id('filter').value);
    const active=rows.filter(r=>r.enabled);
    const sum=k=>active.some(r=>r[k]==null)?null:active.reduce((s,r)=>s+Math.round(100*r[k]),0)/100;
    const prior=new Map((data.previous?.rows||[]).map(r=>[r.owner,r]));
    const selected=listing ? active : rows;
    put('generate',listing?'Volver al control':'Generar listado');
    put('heading',listing?(p.open?'Borrador de facturación':'Listado de facturación'):'Control de Tokens');
    put('compare',comparison?'Ocultar comparación':'Comparar');
    put('title',(listing?label(p):'Facturación por titular')+(p.open?' · al '+date(p.cut):' · cerrado'));
    put('fx',f.rate?'Dólar BCRA '+money(f.rate)+' · '+f.date+(f.stale?' · último disponible':''):'Cotización no disponible');
    put('stats','');
    for (const [name,val,sub] of [
      ['Consumo',money(sum('usage')),fmt(sum('messages'))+' mensajes enviados'],
      ['Ajuste al mínimo',money(sum('adjustment')),active.filter(r=>r.adjustment>0).length+' titulares con ajuste'],
      [p.open?'Total estimado':'Total del período',money(sum('total')),active.length+' titulares con cobro activo']
    ]){
      const card=make('div',name);
      card.append(make('b',val),make('small',sub));
      id('stats').append(card);
    }
    put('columns','');put('rows','');put('foot','');
    const titles=listing?['Titular','Envíos','Ventanas','WhatsApp','IA','Otros','Consumo','Mínimo','Ajuste','Total ARS']:
      ['Titular','Envíos','Ventanas','Consumo','Mínimo','Ajuste','Total ARS'];
    if(comparison) titles.splice(-1,0,'Anterior','Diferencia');
    line('columns',titles);
    for(const r of selected) {
      const name=make('div');
      if (listing) name.textContent=r.owner;
      else {
        const link=make('a',r.owner+' ↗');
        link.href='/admin/token-control/mine?owner='+encodeURIComponent(r.owner);
        link.target='_blank';link.rel='noopener';name.append(link);
        const share=make('button','Enlace del cliente');
        share.className='share';
        share.onclick=()=>accessLink(r.owner);
        name.append(share);
      }
      if(r.company!==r.owner) name.append(make('small',r.company));
      if(!listing && r.domains.length>1) name.append(make('small',r.domains.filter(d=>d!==r.owner).join(' · ')));
      if(r.warning)name.append(make('small',r.warning));
      if(!r.enabled)name.append(make('small','Cobro desactivado'));
      let min=money(r.minimum);
      if (p.open && !listing) {
        min=make('button',min+' ✎');
        min.setAttribute('aria-label','Editar mínimo de '+r.owner);
        min.onclick=()=>edit(r);
      }
      const values=[name,fmt(r.messages),fmt(r.windows)];
      if(listing)values.push(money(r.wa),money(r.ai),money(r.extra));
      values.push(money(r.usage),min,r.enabled?money(r.adjustment):'—');
      if(comparison) {
        const old=prior.get(r.owner).total;
        values.push(money(old),money(old==null||r.total==null?null:r.total-old));
      }
      values.push(r.enabled?money(r.total):'Sin cobro');
      const tr = line('rows',values);
      if(!r.enabled)tr.className='inactive';
    }
    const foot=['TOTAL · '+active.length,fmt(sum('messages')),fmt(sum('windows'))];
    if(listing)foot.push(money(sum('wa')),money(sum('ai')),money(sum('extra')));
    foot.push(money(sum('usage')),'—',money(sum('adjustment')));
    if(comparison) {
      const old=active.some(r=>prior.get(r.owner).total==null)?null:active.reduce((s,r)=>s+prior.get(r.owner).total,0);
      foot.push(money(old),money(old==null||sum('total')==null?null:sum('total')-old));
    }
    line('foot',[...foot,money(sum('total'))]);
    put('note', (sum('total')==null?'Importes pendientes de revisión. ':'')+
      (rows.length-active.length)+' titulares excluidos por cobro desactivado. Corte el día 20 a las 00:00 de Argentina.'+
      (comparison?' Comparación de '+short(data.previous.period)+' con '+short(p)+' a igual cotización.':'')+
      ' Los importes se recalculan al consultar. Este listado no genera débitos.');
    id('files').hidden=!listing;
    id('content').hidden=false;
    id('generate').disabled=false;
  }
  async function load() {
    const seq=++serial;
    data=null;
    id('retry').hidden=true; id('notice').hidden=false;
    put('notice','Consultando consumos…');
    if (admin) {
      id('content').hidden=true; id('generate').disabled=true;
    } else for(const btn of modes) {
      id(btn.dataset.mode).hidden=true;btn.hidden=true;
    }
    try {
      const result=await json(api+'?'+params());
      if(seq!==serial)return;
      data=result;
      const picker=id('period');
      picker.replaceChildren(...data.choices.map(p=>new Option(label(p),p.key)));
      picker.value=data.period.key;picker.disabled=false;
      put('status',data.period.open?'En curso':'Cerrado');
      id('status').classList.toggle('cerrado',!data.period.open);
      id('status').hidden=false;
      id('notice').hidden=true;
      if (admin){
        const filter=id('filter'),selected=filter.value;
        filter.replaceChildren(new Option('Todos los titulares',''),...data.rows.map(r=>new Option(r.owner,r.owner)));
        if (data.rows.some(r=>r.owner===selected))filter.value=selected;
        panel();
      } else customer();
    } catch (err) {
      if(seq!==serial)return;
      data=null;
      id('notice').hidden=false;
      put('notice',err.message || 'No se pudo cargar el período.');
      id('retry').hidden=false;
    }
  }
  id('period').onchange=load;
  id('retry').onclick=load;
  for(const b of all('[data-file]'))b.onclick=async()=>{
    const q=params(true); q.set('format',b.dataset.file);
    if(!externalOwner) return location.assign(api+'?'+q);
    b.disabled=true;
    put('downloadError','');
    try {
      const res=await fetch(api+'?'+q,{cache:'no-store',...externalOptions});
      if(!res.ok) throw Error((await res.json()).error);
      const a=make('a');
      a.download='Asisto-'+externalOwner+'-'+q.get('period')+'.'+b.dataset.file;
      a.href=URL.createObjectURL(await res.blob());
      document.body.append(a);a.click();a.remove();
      setTimeout(()=>URL.revokeObjectURL(a.href),60000);
    } catch(err){put('downloadError',err.message || 'No se pudo descargar.');}
    finally{b.disabled=false;}
  };
  if (admin) {
    id('compare').onclick=()=>{comparison=!comparison;load();};
    id('generate').onclick=()=>{listing=!listing;panel();};
    id('reload').onclick=load;
    id('filter').onchange=panel;
    id('print').onclick=()=>window.print();
    id('closeLink').onclick=()=>id('webLink').close();
    id('webLink').onclose=()=>{id('linkUrl').value='';};
    id('copyLink').onclick=async()=>{
      try{await navigator.clipboard.writeText(id('linkUrl').value);put('copyLink','Copiado');}
      catch{ id('linkUrl').select();put('linkStatus','Copiá el enlace seleccionado.'); }
    };
    id('cancel').onclick=()=>id('edit').close();
    id('editor').onsubmit=async event=>{
      event.preventDefault();
      id('save').disabled=true;
      try {
        await json(api+'/minimum/'+encodeURIComponent(editing.owner),{
          method:'PUT',headers:{'Content-Type':'application/json','X-Asisto-Billing':'1'},
          body:JSON.stringify({period:editing.period,revision:editing.revision,amount:id('amount').valueAsNumber})
        });
        id('edit').close();await load();
      } catch(err) { put('formError',err.message); }
      finally { id('save').disabled=false; }
    };
  } else for(const button of modes)button.onclick=()=>{
    view=button.dataset.mode;
    if (view==='comparar' && !data.previous) load(); else customer();
  };
  load();
}
module.exports = {renderCustomer,renderAdmin,renderAccessError};
