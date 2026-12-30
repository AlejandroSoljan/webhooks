// Asisto | Panel real del centro de aplicaciones | 2026-10-30
(()=>{'use strict';const root=document.getElementById('asisto-centro'),q=id=>root.querySelector('#ac-'+id),esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),date=v=>v?new Date(v).toLocaleString('es-AR',{timeZone:'America/Argentina/Buenos_Aires',hour12:false}):'Sin datos',days=v=>v?(Date.now()-+new Date(v))/86400000:Infinity;
let data={devices:[],events:[],history:[]},generation=0,detailGeneration=0,requestId=null,sending=false,loading=true,historyDevice='';const endpoint=()=>'/api/customer-notifications/'+encodeURIComponent(q('app').value)+'/center';
async function api(path='',options={}){const r=await fetch(endpoint()+path,{credentials:'same-origin',...options});if(!r.ok){let x=await r.json().catch(()=>({}));throw Error(x.error||'No se pudo cargar. Revisá tu sesión e intentá nuevamente.');}return r.json();}
const err=e=>{let box=q('error');if(!box){box=document.createElement('div');box.id='ac-error';box.setAttribute('role','alert');box.className='notice';root.querySelector('main').prepend(box);}box.textContent=e.message||e;};
const kind=h=>h.notificationType==='automatic_queue'?'Turno':h.purpose==='promotion'?'Promoción':'Aviso del servicio';
const eventLabel=e=>({app_open:'Abrió la app',notification_open:'Abrió una notificación',screen_home:'Visitó Inicio',screen_turns:'Consultó turnos',screen_ticket:'Consultó su turno',scan_started:'Abrió el escáner',ticket_requested:'Solicitó un turno',ticket_cancelled:'Canceló un turno',product_view:'Consultó productos'}[e.type]||'Actividad de la app');const name=d=>d.label||d.deviceName||'Dispositivo sin identificar';const normal=()=>data.devices.filter(d=>d.channel==='app'&&!d.archived);
function tab(t){if(t==='users'){if(!isMecan())return;loadUsers();}else{clearTimeout(userTimer);closeUser();}['summary','users','devices','send','history'].forEach(x=>{q(x).hidden=x!==t;root.querySelector('[data-tab="'+x+'"]').setAttribute('aria-selected',String(x===t));});}
async function load(){const g=++generation;loading=true;data={devices:[],events:[],history:[],configured:false};render();q('app').disabled=sending||userBusy;try{const selected=historyDevice;const x=await api(selected?'?device='+encodeURIComponent(selected):'');if(g!==generation)return;data=x;loading=false;q('error')?.remove();render();}catch(e){if(g===generation)err(e);}}
function render(){const ds=normal();q('metrics').innerHTML=[['Instalaciones',ds.length,'Registros de app agrupados'],['Activas · 7 días',ds.filter(d=>days(d.lastActivityAt)<=7).length,'Con actividad medida'],['Sesiones · 7 días',ds.reduce((n,d)=>n+d.sessions7,0),'Desde el inicio de la medición'],['Con token disponible',ds.filter(d=>d.pushAvailable).length,'Permiso del sistema: sin medición']].map(([l,v,c])=>'<div class="panel metric"><p class="muted">'+l+'</p><strong>'+v+'</strong><span>'+c+'</span></div>').join('');
q('events').innerHTML=data.events.slice(0,8).map(e=>{const d=data.devices.find(d=>d.installId===e.installId);return '<div class="activity"><div><strong>'+eventLabel(e)+'</strong><p class="muted">'+esc(d?name(d):'Instalación …'+e.installId.slice(-8))+'</p></div><time>'+date(e.at)+'</time></div>';}).join('')||'<p class="empty">Todavía no hay actividad registrada. Se medirá al usar la app actualizada desde la web.</p>';
q('usage').innerHTML='<div class="barrow row between"><span>Sesiones · 7 días</span><strong>'+ds.reduce((n,d)=>n+d.sessions7,0)+'</strong></div><div class="barrow row between"><span>Aperturas de notificaciones · 7 días</span><strong>'+ds.reduce((n,d)=>n+d.notificationOpens7,0)+'</strong></div><p class="muted" style="margin-top:20px">Los eventos registrados se muestran en la ficha de cada celular. La versión y los permisos se muestran cuando la app los informa.</p>';
const extra=ds.reduce((n,d)=>n+d.recordCount-1,0);q('duplicate-notice').hidden=!extra;q('duplicate-notice').querySelector('p').textContent=extra+' registros redundantes agrupados. Los registros originales se conservan.';q('one').innerHTML=ds.map(d=>'<option value="'+esc(d.installId)+'">'+esc(name(d))+' · …'+esc(d.shortId)+'</option>').join('');q('detail').hidden=true;q('history-detail').hidden=true;const selectedDevice=historyDevice;q('history-device').innerHTML='<option value="">Todos los dispositivos</option>'+data.devices.map(d=>'<option value="'+esc(d.installId)+'">'+esc(name(d))+' · …'+esc(d.shortId)+'</option>').join('');q('history-device').value=selectedDevice;renderDevices();renderHistory();preview();}
function renderDevices(){const search=q('search').value.toLowerCase(),filter=q('filter').value;const rows=data.devices.filter(d=>(name(d)+' '+d.installId).toLowerCase().includes(search)&&(filter==='web'?d.channel==='web':filter==='archived'?d.archived:d.channel==='app'&&!d.archived)&&(filter==='active'?days(d.lastActivityAt)<=7:filter==='old'?days(d.lastSeenAt)>30:filter==='permission'?!d.pushAvailable:filter==='grouped'?d.recordCount>1:true));q('device-rows').innerHTML=rows.map(d=>'<tr><td><button class="textbutton" data-device="'+esc(d.installId)+'"><span><strong>'+esc(name(d))+'</strong><small>…'+esc(d.shortId)+' · '+(d.channel==='web'?'Navegador':d.recordCount>1?d.recordCount+' registros agrupados':'App')+'</small></span></button></td><td>'+date(d.lastActivityAt)+'<br><small>Registro: '+date(d.lastSeenAt)+'</small></td><td>'+esc(d.version||'Sin datos')+'</td><td><span class="badge '+(d.pushAvailable?'':'neutral')+'">'+(d.pushAvailable?'Token disponible':'No disponible')+'</span></td><td>'+d.sessions7+'</td></tr>').join('')||'<tr><td colspan="5" class="empty">No hay registros para este filtro.</td></tr>';q('device-count').textContent=rows.length+' fichas · No se agrupan por nombre de modelo.';}
async function detail(id){const g=generation,n=++detailGeneration;try{const x=await api('/devices/'+encodeURIComponent(id)),d=x.device;if(g!==generation||n!==detailGeneration)return;q('detail').hidden=false;q('detail').innerHTML='<div class="row between"><div><h2>'+esc(name(d))+'</h2><p class="muted">Instalación …'+esc(d.shortId)+' · '+d.recordCount+' registro(s)</p></div><button data-close-detail>Cerrar ficha</button></div><div class="columns"><div><div class="key"><div><span>Primera conexión</span>'+date(d.createdAt)+'</div><div><span>Última actividad medida</span>'+date(d.lastActivityAt)+'</div><div><span>Versión</span>'+esc(d.version||'Sin datos')+'</div><div><span>Permiso de notificaciones</span>'+(d.pushPermission===null?'Sin medición':d.pushPermission?'Permitido':'Desactivado')+'</div></div><label style="margin-top:15px">Nombre para identificarlo<input id="ac-alias" maxlength="100" value="'+esc(d.label)+'"></label><button data-alias="'+esc(id)+'" class="controls">Guardar nombre</button><button data-archive="'+esc(id)+'" data-archived="'+d.archived+'" class="controls">'+(d.archived?'Restaurar en el panel':'Archivar en el panel')+'</button><p class="muted">Archivar lo excluye de los envíos manuales. No cancela turnos ni sus avisos.</p></div><div><h3>Historial de uso</h3>'+x.events.map(e=>'<div class="activity">'+eventLabel(e)+'<time>'+date(e.at)+'</time></div>').join('')+(x.events.length?'':'<p class="empty">Sin actividad medida todavía.</p>')+'</div></div>'+(d.pushAvailable&&!d.archived?'<button class="primary controls" data-send-one="'+esc(id)+'">Preparar notificación</button>':'');q('detail').scrollIntoView({behavior:'smooth',block:'start'});}catch(e){err(e);}}
function targets(){if(loading)return [];return normal().filter(d=>d.pushAvailable&&(q('audience').value==='all'||q('audience').value==='active'&&days(d.lastActivityAt)<=7||q('audience').value==='old'&&days(d.lastSeenAt)>30||q('audience').value==='one'&&q('one').value===d.installId));}
function preview(){q('one-wrap').hidden=q('audience').value!=='one';q('preview-app').textContent=q('app').selectedOptions[0]?.textContent+' · ahora';q('preview-title').textContent=q('title').value;q('preview-body').textContent=q('body').value;q('recipients').textContent=targets().length+' instalaciones con token disponible. El permiso del teléfono no está confirmado.';q('form').querySelector('[type=submit]').disabled=sending||!data.configured||!targets().length;if(!data.configured)q('send-result').textContent='Firebase no está configurado.';}
function renderHistory(){const rows=data.history.filter(h=>q('history-filter').value==='all'||kind(h)===q('history-filter').value);q('history-rows').innerHTML=rows.map(h=>'<tr><td><button class="textbutton" data-campaign="'+esc(h.id)+'"><span><strong>'+esc(h.title||'Sin título')+'</strong><small>'+date(h.createdAt)+' · '+esc(h.status)+'</small></span></button></td><td>'+kind(h)+'</td><td>'+Number(h.successCount||0)+'</td><td>'+(h.openedCount===null?'Sin medición':h.openedCount)+'</td><td>'+Number(h.failureCount||0)+'</td></tr>').join('')||'<tr><td colspan="5" class="empty">No hay envíos registrados.</td></tr>';}
root.addEventListener('click',async e=>{const b=e.target.closest('button');if(!b)return;try{if(b.dataset.tab)tab(b.dataset.tab);if(b.dataset.go)tab(b.dataset.go);if(b.dataset.device)await detail(b.dataset.device);if(b.hasAttribute('data-close-detail'))q('detail').hidden=true;if(b.dataset.sendOne){tab('send');q('audience').value='one';q('one').value=b.dataset.sendOne;preview();}if(b.dataset.alias){await api('/devices/'+encodeURIComponent(b.dataset.alias),{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({label:q('alias').value})});await load();}if(b.dataset.archive){await api('/devices/'+encodeURIComponent(b.dataset.archive),{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({archived:b.dataset.archived!=='true'})});await load();}if(b.dataset.campaign){const h=data.history.find(h=>h.id===b.dataset.campaign);q('history-detail').hidden=false;q('history-detail').innerHTML='<h3>'+esc(h.title)+'</h3><p>'+esc(h.body)+'</p><p class="muted">'+Number(h.targetCount||0)+' destinatarios · Aceptada por Firebase no confirma recepción.</p>'+((h.recipients||[]).length?'<div class="tablewrap"><table><thead><tr><th>Dispositivo</th><th>Resultado</th><th>Apertura</th></tr></thead><tbody>'+h.recipients.map(r=>'<tr><td>'+esc(name(r))+'<br><small>…'+esc(r.shortId)+'</small></td><td>'+({accepted:'Aceptada por Firebase',failed:'Error de envío',pending:'Sin resultado confirmado',unknown:'Sin resultado individual'}[r.status]||'Sin resultado individual')+'</td><td>'+(r.openedAt?date(r.openedAt):h.trackingEnabled?'Sin apertura registrada':'Sin medición')+'</td></tr>').join('')+'</tbody></table></div>':'')+(!h.recipientsComplete?'<p class="notice">Este envío antiguo no tiene un detalle completo de destinatarios. Se muestran únicamente los registros verificables.</p>':'');q('history-detail').scrollIntoView({behavior:'smooth',block:'nearest'});}}catch(e){err(e);}});
q('app').onchange=()=>{resetUsers();historyDevice='';q('history-device').value='';requestId=null;q('send-result').textContent='';load();};q('search').oninput=renderDevices;q('filter').onchange=renderDevices;q('review').onclick=()=>{q('filter').value='grouped';renderDevices();};q('history-filter').onchange=renderHistory;q('history-device').onchange=()=>{historyDevice=q('history-device').value;load();};['title','body','kind','audience','one','destination'].forEach(id=>q(id).addEventListener('input',()=>{requestId=null;preview();}));
q('form').onsubmit=async e=>{e.preventDefault();if(sending||!targets().length)return;const ids=targets().map(d=>d.installId),t=q('app').value;if(!confirm('¿Enviar esta notificación real a '+ids.length+' instalación(es) de '+t+'?'))return;requestId||=crypto.randomUUID();const url=new URL('https://asistobot.com.ar/customer-app/'+t);if(q('destination').value==='Mi turno')url.searchParams.set('view','ticket');if(q('destination').value==='Consulta de precios')url.pathname='/qr/'+t;sending=true;q('app').disabled=true;preview();try{const x=await api('/send',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({requestId,title:q('title').value,body:q('body').value,purpose:q('kind').value==='Promoción'?'promotion':'service',url:url.href,installIds:ids})});q('send-result').className='message';q('send-result').textContent=x.status==='sending'?'El envío ya está en curso; no se duplicó.':x.successCount+' aceptadas por Firebase · '+x.failureCount+' errores.';await load();}catch(e){err(e);}finally{sending=false;q('app').disabled=false;preview();}};
// Usuarios pertenece exclusivamente al dominio MCN. Un cambio de aplicación descarta fichas y solicitudes pendientes.
const userTab=root.querySelector('[data-tab="users"]'),dialog=q('user-dialog');
let userSeq=0,userPage=1,userTimer,userBusy=false;
const isMecan=()=>q('app').value==='MCN';
const userMetrics=[
 ['all','Registrados','Cuentas existentes'],
 ['session','Con sesión','Acceso vigente'],
 ['recent','Nuevos','Últimos 7 días'],
 ['returning','Recurrentes','2 días o más en 30 días'],
 ['inactive','Inactivos','30 días sin acceso']
];
function closeUser(){
 if(userBusy)return;
 ++userSeq;
 if(dialog.open)dialog.close();
 q('user-info').replaceChildren();
}
function resetUsers(){
 clearTimeout(userTimer);
 closeUser();
 userTab.hidden=!isMecan();
 q('user-rows').replaceChildren();
 q('user-metrics').replaceChildren();
 q('user-count').textContent='';
 q('user-pages').hidden=true;
 q('user-search').value='';
 q('user-filter').value='all';
 userPage=1;
 if(!q('users').hidden)tab(isMecan()?'users':'summary');
}
function initials(u){return String(u.name||'').trim().split(/\s+/).slice(0,2).map(w=>w[0]||'').join('').toUpperCase()||'·';}
function person(u){
 return '<span class="ac-person"><b aria-hidden="true">'+esc(initials(u))+'</b><span><strong>'+esc(u.name||'Sin nombre')+'</strong><small>'+esc(u.email)+'</small></span></span>';
}
const tag=(msg,on=true)=>'<span class="badge'+(on?'':' neutral')+'">'+esc(msg)+'</span>';
const nLabel=(n,one,many)=>n+' '+(n===1?one:many);
async function loadUsers(page=1){
 if(!isMecan()||userBusy)return;
 clearTimeout(userTimer);
 closeUser();
 const g=++userSeq,filter=q('user-filter').value;
 const search=q('user-search').value.trim();
 q('user-count').textContent='Cargando usuarios…';
 q('user-rows').replaceChildren();
 q('user-pages').hidden=true;
 try{
  const path='/users'+(search?'/search':'')+'?filter='+encodeURIComponent(filter)+'&page='+page;
  const data=await api(path,search?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({search})}:{});
  if(g!==userSeq||!isMecan())return;
  userPage=data.page;
  q('user-count').textContent=nLabel(data.total,'usuario','usuarios')+' · Último acceso a Mi cuenta, del más reciente al más antiguo';
  q('user-metrics').innerHTML=userMetrics.map(([key,label,caption])=>'<button class="metric" data-user-filter="'+key+'" aria-pressed="'+(filter===key)+'">'+label+'<strong>'+data.counts[key]+'</strong><span>'+caption+'</span></button>').join('');
  q('user-rows').innerHTML=data.rows.map(u=>'<tr><td><button type="button" class="textbutton" data-user="'+esc(u.id)+'">'+person(u)+'</button></td>'+
   '<td>'+esc(u.phone)+'<br>'+tag(u.phoneVerified?'Verificado':'Sin verificar',u.phoneVerified)+'</td>'+
   '<td>'+date(u.createdAt)+'</td><td>'+date(u.lastAccessAt)+'</td>'+
   '<td>'+tag(u.sessionCount?nLabel(u.sessionCount,'vigente','vigentes'):'Sin sesión',!!u.sessionCount)+'</td>'+
   '<td>'+nLabel(u.deviceCount,'vinculado','vinculados')+'</td><td><button type="button" class="textbutton" data-user="'+esc(u.id)+'">Ver ficha</button>'+
   (u.reachable?' <button type="button" data-notify-user="'+esc(u.id)+'">Notificar</button>':'')+'</td></tr>').join('')||
   '<tr><td colspan="7" class="empty">No se encontraron usuarios con esos filtros.</td></tr>';
  q('user-pages').hidden=data.total<=25;
  q('user-page').textContent=userPage+' de '+Math.ceil(data.total/25);
  q('user-prev').disabled=userPage===1;q('user-next').disabled=userPage*25>=data.total;
 }catch(e){if(g===userSeq){q('user-metrics').replaceChildren();q('user-count').textContent=e.message;}}
}
const accountLabel=e=>({register:'Creó la cuenta',login:'Inició sesión',resume:'Retomó la sesión',profile:'Consultó Mi cuenta',logout:'Cerró sesión'}[e.type]||'Acceso a la cuenta');
function userHistory(x){
 const events=x.events.map(e=>'<div class="activity"><div><strong>'+esc(accountLabel(e))+'</strong><p class="muted">'+esc(e.platform)+'</p></div><time>'+date(e.at)+'</time></div>').join('');
 const usage=x.activity.map(e=>'<div class="activity"><div><strong>'+esc(eventLabel(e))+'</strong><p class="muted">Instalación …'+esc(String(e.installId).slice(-8))+'</p></div><time>'+date(e.at)+'</time></div>').join('');
 return '<h3>Accesos a la cuenta</h3><p class="muted">Hasta 100 eventos desde que se activó el registro.</p>'+(events||'<p class="empty">Todavía no hay accesos detallados.</p>')+
  '<h3>Actividad de los dispositivos</h3><p class="muted">Últimos 100 eventos desde la vinculación. Pueden incluir uso como invitado.</p>'+(usage||'<p class="empty">Sin actividad posterior a la vinculación.</p>');
}
function userDevices(u){
 return '<h3>Dispositivos vinculados</h3>'+(u.devices.map(d=>'<div class="activity"><div><strong>'+esc(d.name||d.platform)+'</strong><p class="muted">'+esc(d.platform)+' · …'+esc(d.shortId)+' · Vinculado el '+date(d.linkedAt)+'</p><p class="muted">Última actividad del celular · '+date(d.lastActivityAt)+'</p></div>'+tag(d.canSend?'Admite avisos':'Sin envío habilitado',d.canSend)+'</div>').join('')||'<p class="empty">No hay celulares vinculados para notificaciones.</p>')+
  '<h3>Sesiones vigentes</h3><p class="muted">Incluyen accesos desde navegadores y dispositivos sin notificaciones.</p>'+
  (u.sessions.map(s=>'<div class="activity"><div><strong>'+esc(s.platform)+'</strong><p class="muted">'+(s.startedAt?'Inicio · '+date(s.startedAt):'Inicio sin fecha registrada')+'</p></div><time>Vence el '+date(s.expiresAt)+'</time></div>').join('')||'<p class="empty">Sin sesiones vigentes.</p>');
}
function userForm(u){
 if(!u.reachable)return '<p class="empty">No hay un celular con sesión vigente y notificaciones disponibles para esta cuenta.</p>';
 if(!data.configured)return '<p class="empty">No se pudo confirmar la configuración de Firebase. Actualizá el panel antes de enviar.</p>';
 return '<form id="ac-personal-send" class="form">'+
  '<label>Enviar a '+esc(u.name)+'<select name="device">'+(u.reachable>1?'<option value="">Todos sus dispositivos habilitados ('+u.reachable+')</option>':'')+
  u.devices.filter(d=>d.canSend).map(d=>'<option value="'+esc(d.installId)+'">'+esc(d.name)+' · …'+esc(d.shortId)+'</option>').join('')+'</select></label>'+
  '<label>Finalidad<select name="purpose"><option value="service">Aviso del servicio</option><option value="promotion">Promoción</option></select></label>'+
  '<label>Título<input name="title" maxlength="80" required></label><label>Mensaje<textarea name="body" maxlength="500" required></textarea></label>'+
  '<label>Al tocar la notificación<select name="destination"><option value="">Inicio</option><option value="ticket">Mi turno</option><option value="prices">Consulta de precios</option></select></label>'+
  '<p class="muted">El mensaje puede aparecer en la pantalla bloqueada. Evitá incluir datos personales.</p>'+
  '<button type="submit" class="primary">Enviar notificación</button><div role="status" id="ac-personal-result"></div></form>';
}
function bindPersonalSend(u){
 const form=q('personal-send');
 if(!form)return;
 let id;
 form.oninput=()=>{id=null;q('personal-result').textContent='';};
 form.onsubmit=async e=>{
  e.preventDefault();
  if(userBusy||!isMecan())return;
  const f=form.elements,selected=u.devices.filter(d=>d.canSend&&(!f.device.value||d.installId===f.device.value));
  if(!selected.length||!f.title.value.trim()||!f.body.value.trim())return;
  if(!confirm('¿Enviar «'+f.title.value+'» a '+u.name+' en '+nLabel(selected.length,'dispositivo','dispositivos')+' de Mecan?'))return;
  id||=crypto.randomUUID();
  const url=new URL('https://asistobot.com.ar/customer-app/MCN');
  if(f.destination.value)url.searchParams.set('view',f.destination.value);
  const body={accountId:u.id,installIds:selected.map(d=>d.installId),requestId:id,title:f.title.value,body:f.body.value,purpose:f.purpose.value,url:url.href};
  userBusy=true;
  const controls=[...f,...dialog.querySelectorAll('button'),q('app')];
  controls.forEach(c=>c.disabled=true);
  const status=q('personal-result');status.textContent='Enviando…';
  try{
   const result=await api('/send',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
   status.className='message';
   status.textContent=result.status==='sending'?'El envío está en curso. Revisá el historial.':result.successCount+' aceptadas por Firebase · '+result.failureCount+' errores.';
   form.reset();id=null;
   await load();
  }catch(e){status.textContent=e.message;}
  finally{userBusy=false;controls.forEach(c=>c.disabled=false);}
 };
}
async function openUser(id,notify=false){
 if(!isMecan()||userBusy)return;
 clearTimeout(userTimer);
 const g=++userSeq;
 q('user-info').textContent='Cargando ficha…';
 if(!dialog.open)dialog.showModal();
 dialog.scrollTop=0;
 try{
  const x=await api('/users/'+encodeURIComponent(id)),u=x.user;
  if(g!==userSeq||!isMecan())return;
  q('user-info').innerHTML=person(u)+'<div class="key"><div><span>Teléfono</span>'+esc(u.phone)+' '+tag(u.phoneVerified?'Verificado':'Sin verificar',u.phoneVerified)+'</div>'+
   '<div><span>Correo</span>'+tag(u.emailVerified?'Verificado':'Sin verificar',u.emailVerified)+'</div>'+
   '<div><span>Fecha de registro</span>'+date(u.createdAt)+'</div><div><span>Último acceso a Mi cuenta</span>'+date(u.lastAccessAt)+'</div></div>'+
   '<div class="ac-user-tabs"><button data-pane="devices">Dispositivos y sesiones</button><button data-pane="activity">Historial de uso</button><button data-pane="notify">Notificar</button></div>'+
   '<div data-content="devices">'+userDevices(u)+'</div><div data-content="activity">'+userHistory(x)+'</div><div data-content="notify">'+userForm(u)+'</div>';
  const select=key=>{
   dialog.querySelectorAll('[data-content]').forEach(el=>el.hidden=el.dataset.content!==key);
   dialog.querySelectorAll('[data-pane]').forEach(el=>el.setAttribute('aria-pressed',String(el.dataset.pane===key)));
  };
  dialog.querySelectorAll('[data-pane]').forEach(el=>el.onclick=()=>select(el.dataset.pane));
  select(notify?'notify':'devices');bindPersonalSend(u);
 }catch(e){if(g===userSeq)q('user-info').textContent=e.message;}
}
q('user-close').onclick=closeUser;
dialog.oncancel=e=>{e.preventDefault();closeUser();};
q('user-filter').onchange=()=>loadUsers();
q('user-search').oninput=()=>{
 ++userSeq;clearTimeout(userTimer);
 q('user-rows').replaceChildren();
 userTimer=setTimeout(()=>loadUsers(),280);
};
q('user-reload').onclick=()=>loadUsers(userPage);
q('user-prev').onclick=()=>loadUsers(userPage-1);
q('user-next').onclick=()=>loadUsers(userPage+1);
q('users').addEventListener('click',e=>{
 const b=e.target.closest('button');if(!b)return;
 if(b.dataset.userFilter){q('user-filter').value=b.dataset.userFilter;loadUsers();}
 if(b.dataset.user)openUser(b.dataset.user);
 if(b.dataset.notifyUser)openUser(b.dataset.notifyUser,true);
});
resetUsers();
load();
try{
 const params=new URLSearchParams(window.parent.location.search);
 if(isMecan()&&params.get('tab')==='users')tab('users');
}catch{}
})();
