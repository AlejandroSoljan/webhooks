// Asisto | Version: 5.00.377 | Fecha: 2026-12-15
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const html = fs.readFileSync(require.resolve('../extensions/whatsapp-support/panel.html'), 'utf8').replace('<script src="panel.js"></script>', '');
const source = fs.readFileSync(require.resolve('../extensions/whatsapp-support/panel.js'), 'utf8');
const pause = () => new Promise(resolve => setTimeout(resolve, 35));
test('the WhatsApp installation page links to the matching current desktop and extension packages', () => {
  const version = JSON.parse(fs.readFileSync(require.resolve('../ASISTO_VERSION.json'), 'utf8')).version;
  const extensionVersion = JSON.parse(fs.readFileSync(require.resolve('../extensions/whatsapp-support/manifest.json'), 'utf8')).version;
  const page = fs.readFileSync(require.resolve('../src/support/panel.html'), 'utf8');
  assert.match(page, new RegExp(`/static/downloads/AsistoTareas-${version}\\.zip`));
  assert.match(page, new RegExp(`/static/downloads/AsistoChrome-${extensionVersion}\\.zip`));
});
const verifiedContext = (name, overrides = {}) => ({
  jid: '111@lid', owner: 'ALSO:also', name, contextEpoch: 1000, refreshAt: 1, ...overrides,
});
function panelIndex(context, count = 1) {
  const [tenantId, userId] = context.owner.split(':');
  return { data: {
    session: { tenantId, userId, username: 'Operador', choices: {} },
    index: { owner: context.owner, chats: [{ jid: context.jid, name: context.name, count }] },
  } };
}

test('gear groups settings, opens locally and closes without replacing task edits or saved configuration',async()=>{
 const dom=new JSDOM(html,{url:'chrome-extension://test/panel.html',runScripts:'outside-only'}),w=dom.window,calls=[];
 w.chrome={tabs:{query:async()=>[]},storage:{session:{get:async()=>({})},onChanged:{addListener(){}}},runtime:{sendMessage:async message=>{
   calls.push(message.action);
   if(message.action==='SESSION')return{data:{tenantId:'ALSO',userId:'one',choices:{}}};
   if(message.action==='INDEX')return{data:{owner:'ALSO:one',chats:[]}};
   if(message.action==='COMPANY_PROFILE')return{data:{company:null}};
   throw Error(message.action);
 }}};
 try{
   w.eval(source+'\nglobalThis.setSettingsTestTask=value=>{current=value;renderFields();};');await pause();
   w.setSettingsTestTask({id:'task',fields:{subject:'No perder edición'},source:{}});
   const panel=w.document.querySelector('#settingsPanel'),gear=w.document.querySelector('#settingsToggle');
   assert.equal(panel.hidden,true);assert.equal(w.document.querySelector('#mailSettings').closest('section'),panel);assert.equal(w.document.querySelector('#contactControl').closest('section'),panel);
   const count=calls.length;gear.click();assert.equal(panel.hidden,false);assert.equal(gear.getAttribute('aria-expanded'),'true');
   w.document.querySelector('#smtpHost').value='smtp.example.com';w.document.querySelector('#smtpPassword').value='NOT-STORED';
   panel.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
   assert.equal(panel.hidden,true);assert.equal(gear.getAttribute('aria-expanded'),'false');assert.equal(w.document.activeElement,gear);
   assert.equal(w.document.querySelector('#smtpPassword').value,'');assert.equal(w.document.querySelector('#smtpHost').value,'smtp.example.com');
   assert.equal(w.document.querySelector('#field-subject').value,'No perder edición');assert.equal(calls.length,count);
 }finally{w.close();}
});

test('task email requires preview and explicit confirmation, preserves task edits and never stores SMTP password',async()=>{
 const dom=new JSDOM(html,{url:'chrome-extension://test/panel.html',runScripts:'outside-only'}),w=dom.window,calls=[],stored={};let finish;
 const context=verifiedContext('Contacto prueba',{owner:'ALSO:one'});
 const task={id:'task',fields:{subject:'Título editado',description:'Texto editado',company:'Empresa prueba',contact:'Contacto prueba',messageDate:'2026-10-16T15:30:00Z'},source:{},state:'pending'};
 stored['selection-7']=context;
 w.crypto.randomUUID=()=> '12345678-1234-1234-1234-123456789012';
 w.chrome={tabs:{query:async()=>[{id:7}]},storage:{session:{get:async()=>stored,set:async values=>Object.assign(stored,values)},onChanged:{addListener(){}}},runtime:{sendMessage:async message=>{
   calls.push(message);
   if(message.action==='PANEL_INDEX')return panelIndex(context);
   if(message.action==='DRAFTS')return{data:[{id:task.id,subject:task.fields.subject,status:'pending'}]};
   if(message.action==='DETAIL')return{data:task};
   if(message.action==='COMPANY_PROFILE')return{data:{company:null}};
   if(message.action==='HUBSPOT_SEARCH')return{data:{results:[]}};
   if(message.action==='MAIL_HISTORY')return{data:[]};
   if(message.action==='MAIL_CONTACTS')return{data:{contacts:[{name:'Soporte',email:'soporte@managersistemas.com'}]}};
   if(message.action==='MAIL_SETTINGS')return{data:{configured:false}};
   if(message.action==='MAIL_SAVE')return{data:{configured:true}};
   if(message.action==='MAIL_SEND')return new Promise(resolve=>{finish=resolve;});
   throw Error(message.action);
 }}};
 try{
   w.eval(source);await pause();
   w.document.querySelector('#emailTask').click();await pause();
   assert.equal(w.document.querySelector('#mailSubject').value,'Título editado');assert.equal(calls.filter(x=>x.action==='MAIL_SEND').length,0);
   assert.match(w.document.querySelector('#mailBody').value,/Empresa: Empresa prueba\nContacto: Contacto prueba/);
   assert.match(w.document.querySelector('#mailBody').value,/16\/10\/2026.*12:30:00/);
   assert.equal(w.document.querySelector('#mailTo').value,'');
   const directory=w.document.querySelector('#mailCompanyContacts');directory.value='soporte@managersistemas.com';directory.dispatchEvent(new w.Event('change'));
   assert.equal(w.document.querySelector('#mailTo').value,'soporte@managersistemas.com');
   w.document.querySelector('#mailTo').value='client@example.com';
   w.document.querySelector('#mailForm').dispatchEvent(new w.Event('submit',{cancelable:true}));
   assert.equal(w.document.querySelector('#mailPreview').hidden,false);assert.equal(calls.filter(x=>x.action==='MAIL_SEND').length,0);
   w.document.querySelector('#mailConfirm').click();w.document.querySelector('#mailConfirm').click();await pause();assert.equal(calls.filter(x=>x.action==='MAIL_SEND').length,1);
   const sent=calls.find(x=>x.action==='MAIL_SEND');assert.equal(sent.jid,context.jid);assert.equal(sent.contextEpoch,context.contextEpoch);assert.equal(sent.tabId,7);
   finish({data:{state:'accepted'}});await pause();assert.match(w.document.querySelector('#mailState').textContent,/Aceptado/);
   assert.equal(w.document.querySelector('#field-subject').value,'Título editado');assert.equal(calls.filter(x=>x.action==='SAVE'||x.action==='PUBLISH').length,0);
   w.document.querySelector('#smtpPassword').value='VERY-SECRET';w.document.querySelector('#smtpForm').dispatchEvent(new w.Event('submit',{cancelable:true}));await pause();
   assert.equal(w.document.querySelector('#smtpPassword').value,'');assert.ok(!JSON.stringify(stored).includes('VERY-SECRET'));
 }finally{w.close();}
});

test('manual contact picker is absent from the visible panel while active chat context is retained', () => {
 const dom = new JSDOM(html);
 try {
   const select = dom.window.document.querySelector('#contacts');
   assert.ok(select, 'internal context remains available to existing task flows');
   assert.equal(select.closest('label').hidden, true);
 } finally { dom.window.close(); }
});

test('company profile shows non-subscriber in red, isolates slow results and never replaces edits', async () => {
 const dom = new JSDOM(html, { url: 'chrome-extension://test/panel.html', runScripts: 'outside-only' });
 const w = dom.window; let resolveOld; let profileCalls = 0;
 w.chrome = { tabs: { query: async () => [] }, storage: { session: { get: async () => ({}) }, onChanged: { addListener() {} } }, runtime: { sendMessage: async message => {
   if (message.action === 'SESSION') return { data: { tenantId: 'ALSO', userId: 'also', choices: {} } };
   if (message.action === 'INDEX') return { data: { owner: 'ALSO:also', chats: [] } };
   if (message.action === 'COMPANY_PROFILE') {
     ++profileCalls;
     if (message.companyId === '1') return new Promise(resolve => { resolveOld = resolve; });
     return { data: { portalId: '123', company: { id: '2', name: '<img src=x>', customerType: 'No Abonado', status: 'non_subscriber', phone: '123' } } };
   }
   throw Error(message.action);
 } } };
 try {
   w.eval(source + '\nglobalThis.setTestCurrent = value => { current = value; renderFields(); };'); await pause();
   w.setTestCurrent({id: 'draft', fields: {subject: 'Mi edición', companyId: '2'}, source: {}}); await pause();
   const input = w.document.querySelector('#field-subject'); input.value = 'Todavía editando';
   const old = w.eval(`loadCompanyProfile('1')`);
   await w.eval(`loadCompanyProfile('2')`);
   assert.equal(w.document.querySelector('.company-badge').textContent, 'No Abonado');
   assert.ok(w.document.querySelector('.company-badge').classList.contains('non-subscriber'));
   assert.equal(w.document.querySelector('#companyProfile img'), null);
   assert.match(w.document.querySelector('#companyProfile').textContent, /<img src=x>/);
   resolveOld({ data: { company: { id: '1', name: 'OLD' } } }); await old;
   assert.doesNotMatch(w.document.querySelector('#companyProfile').textContent, /OLD/);
   assert.equal(input.value, 'Todavía editando');
   assert.equal(profileCalls, 2, 'same company uses bounded short-lived cache');
   w.eval('clearCompanyProfile()'); assert.equal(w.document.querySelector('#companyProfile').hidden, true);
 } finally { w.close(); }
});

test('typing a missing company shows live HubSpot matches and binds its exact company id', async () => {
 const dom=new JSDOM(html,{url:'chrome-extension://test/panel.html',runScripts:'outside-only'}),w=dom.window,calls=[];
 w.chrome={tabs:{query:async()=>[{id:7}]},storage:{session:{get:async()=>({}),set:async()=>({})},onChanged:{addListener(){}}},runtime:{sendMessage:async message=>{
   calls.push(message);
   if(message.action==='PANEL_INDEX')return{data:{session:{tenantId:'ALSO',userId:'also',choices:{}},index:{owner:'ALSO:also',chats:[]}}};
   if(message.action==='HUBSPOT')return{data:{configured:true,portalId:'123'}};
   if(message.action==='HUBSPOT_SEARCH')return{data:{results:[{id:'42001',properties:{name:'Ferretería del Centro',domain:'ferreteria.example'}}]}};
   if(message.action==='COMPANY_PROFILE')return{data:{company:{id:'42001',name:'Ferretería del Centro',status:'unknown'}}};
   throw Error(message.action);
 }}};
 try{
   w.eval(source+'\nglobalThis.setTestCurrent=value=>{current=value;renderFields();};');await pause();
   w.setTestCurrent({id:'draft',revision:1,fields:{subject:'Solicitud',company:'',companyId:''},source:{}});await pause();
   const input=w.document.querySelector('#field-company');input.value='Ferretería';input.dispatchEvent(new w.Event('input',{bubbles:true}));
   await new Promise(resolve=>setTimeout(resolve,450));
   const search=calls.find(message=>message.action==='HUBSPOT_SEARCH');
   assert.equal(search?.type,'companies');assert.equal(search?.query,'Ferretería');
   const suggestion=w.document.querySelector('#hubspot-company-options .company-suggestion');
   assert.equal(suggestion?.textContent,'Ferretería del Centro · ferreteria.example');
   suggestion.click();
   assert.equal(input.value,'Ferretería del Centro');assert.equal(w.document.querySelector('#field-companyId').value,'42001');
   assert.equal(w.document.querySelector('#hubspot-company-options').hidden,true);
 }finally{w.close();}
});

test('the current task status takes precedence over the previously saved HubSpot stage', async () => {
  const dom = new JSDOM(html, { url: 'chrome-extension://test/panel.html', runScripts: 'outside-only' });
  const w = dom.window;
  w.chrome = {
    tabs: { query: async () => [{ id: 7 }] },
    storage: { session: { get: async () => ({}) }, onChanged: { addListener() {} } },
    runtime: { sendMessage: async message => {
      if (message.action === 'SESSION') return { data: { tenantId: 'ALSO', userId: 'also', choices: {} } };
      if (message.action === 'INDEX') return { data: { owner: 'ALSO:also', chats: [], knownChats: [] } };
      throw Error(message.action);
    } },
  };
  try {
    w.eval(source); await pause();
    const selected = w.eval(`preferredStage([
      { id: 'new', label: 'Nuevo' },
      { id: 'done', label: 'Cerrado RESUELTO' }
    ], 'Nuevo', 'done')`);
    assert.equal(selected, 'new');
  } finally { dom.window.close(); }
});

test('switching chats clears the old task even when the new contact has no resolved jid', async () => {
  const dom = new JSDOM(html, { url: 'chrome-extension://test/panel.html', runScripts: 'outside-only' });
  const w = dom.window;
  let listener, selected = verifiedContext('Tra Fiordano');
  const calls = [];
  w.chrome = {
    tabs: { query: async () => [{ id: 7 }] },
    storage: { session: { get: async () => ({ 'selection-7': selected }) }, onChanged: { addListener: fn => { listener = fn; } } },
    runtime: { sendMessage: async message => {
      calls.push(message);
      if (message.action === 'PANEL_INDEX') return panelIndex(verifiedContext('Tra Fiordano'));
      if (message.action === 'DRAFTS') return { data: [{ id: 'old', subject: 'Tarea anterior', status: 'pending' }] };
      if (message.action === 'DETAIL') return { data: { id: 'old', fields: { subject: 'Tarea anterior' }, source: {}, state: 'pending' } };
      throw Error(message.action);
    } },
  };
  try {
    w.eval(source); await pause();
    assert.equal(w.document.querySelector('#field-subject').value, 'Tarea anterior');
    selected = verifiedContext('CONFORMA SRL Romina', { jid: '', contextEpoch: 1001, refreshAt: 2 });
    listener({ 'selection-7': { newValue: selected } }, 'session');
    await pause();
    assert.equal(w.document.querySelector('#contacts').value, '');
    assert.equal(w.document.querySelector('#tasks').children.length, 0);
    assert.equal(w.document.querySelector('#editor').hidden, true);
    assert.equal(w.document.querySelector('#headerContact').textContent, 'CONFORMA SRL Romina');
    assert.match(w.document.querySelector('#notice').textContent, /confirme la conversación/);
    assert.equal(calls.filter(call => call.action === 'DRAFTS').length, 1);
  } finally { dom.window.close(); }
});

test('refreshing the same contact preserves unsaved ticket fields and the selected task', async () => {
  const dom = new JSDOM(html, { url: 'chrome-extension://test/panel.html', runScripts: 'outside-only' });
  const w = dom.window;
  let listener, selected = verifiedContext('Cliente');
  let detailCalls = 0, listCalls = 0, newTask = false;
  w.chrome = {
    tabs: { query: async () => [{ id: 7 }] },
    storage: { session: { get: async () => ({ 'selection-7': selected }) }, onChanged: { addListener: fn => { listener = fn; } } },
    runtime: { sendMessage: async message => {
      if (message.action === 'PANEL_INDEX') return panelIndex(selected, 2);
      if (message.action === 'DRAFTS') {
        listCalls++;
        const data = [{ id: 'first', subject: 'Primera', status: 'pending' }, { id: 'second', subject: 'Segunda', status: 'pending' }];
        if (newTask) data.push({ id: 'third', subject: 'Nueva tarea automática', status: 'pending' });
        return { data };
      }
      if (message.action === 'DETAIL') { detailCalls += 1; return { data: { id: message.id, revision: detailCalls + 1, fields: { subject: message.id === 'first' ? 'Primera del servidor' : 'Segunda del servidor' }, source: {}, state: 'pending' } }; }
      throw Error(message.action);
    } },
  };
  try {
    w.eval(source); await pause();
    const second = [...w.document.querySelectorAll('#tasks button')].find(button => button.dataset.id === 'second');
    second.click(); await pause();
    const subject = w.document.querySelector('#field-subject');
    subject.value = 'Cambio todavía no guardado';
    subject.dispatchEvent(new w.Event('input', { bubbles: true }));
    selected = { ...selected, refreshAt: 2 };
    listener({ 'selection-7': { newValue: selected } }, 'session');
    assert.equal(w.document.querySelector('#editor').hidden, false, 'refresh keeps the current editor visible while loading');
    assert.equal(w.document.querySelector('#field-subject').value, 'Cambio todavía no guardado');
    await pause();
    assert.equal(w.document.querySelector('#field-subject').value, 'Cambio todavía no guardado');
    assert.equal(w.document.querySelector('#tasks button.selected').dataset.id, 'second');
    assert.equal(detailCalls, 2, 'a soft refresh does not reload the dirty editor from the server');
    assert.match(w.document.querySelector('#notice').textContent, /no reemplazó tu edición/);

    const before = listCalls;
    await listener({ 'task-update-7': { newValue: { ...selected, jid: '222@lid' } }, 'task-update-8': { newValue: selected } }, 'session');
    await listener({ 'task-update-7': { newValue: { ...selected, contextEpoch: selected.contextEpoch - 1 } } }, 'session');
    assert.equal(listCalls, before, 'updates from an old chat or a background tab are ignored');
    newTask = true;
    await listener({ 'task-update-7': { newValue: selected } }, 'session');
    await pause();
    assert.equal(listCalls, before + 1);
    assert.equal(w.document.querySelector('#field-subject').value, 'Cambio todavía no guardado');
    assert.equal(w.document.querySelector('#tasks button.selected').dataset.id, 'second');
    assert.ok(w.document.querySelector('#tasks button[data-id="third"]'));
    assert.equal(detailCalls, 2);
  } finally { dom.window.close(); }
});
test('a revision conflict reloads only the revision and retries the users fields', async () => {
  const dom = new JSDOM(html, { url: 'chrome-extension://test/panel.html', runScripts: 'outside-only' });
  const w = dom.window; const saves = [], context = verifiedContext('Cliente');
  w.chrome = {
    tabs: { query: async () => [{ id: 7 }] },
    storage: { session: { get: async () => ({ 'selection-7': context }), set: async () => {}, remove: async () => {} }, onChanged: { addListener() {} } },
    runtime: { sendMessage: async message => {
      if (message.action === 'PANEL_INDEX') return panelIndex(context);
      if (message.action === 'DRAFTS') return { data: [{ id: 'first', subject: 'Original', status: 'pending' }] };
      if (message.action === 'DETAIL') return { data: { id: 'first', revision: saves.length ? 2 : 1, fields: { subject: 'Original del servidor' }, source: {}, state: 'pending', sourceChanged: saves.length > 0 } };
      if (message.action === 'SAVE') { saves.push(message); return { error: 'revision_conflict' }; }
      if (message.action === 'RECONCILE') { saves.push(message); return { data: { revision: 3, fields: message.fields } }; }
      throw Error(message.action);
    } },
  };
  try {
    w.eval(source); await pause();
    const subject = w.document.querySelector('#field-subject');
    subject.value = 'Mi cambio'; subject.dispatchEvent(new w.Event('input', { bubbles: true }));
    await w.eval('save()');
    assert.equal(saves.length, 2);
    assert.equal(saves[0].fields.subject, 'Mi cambio');
    assert.equal(saves[1].action, 'RECONCILE');
    assert.equal(saves[1].revision, 2);
    assert.equal(saves[1].fields.subject, 'Mi cambio');
    assert.equal(subject.value, 'Mi cambio');
    assert.match(w.document.querySelector('#saveState').textContent, /Guardado/);
  } finally { dom.window.close(); }
});

test('editing while a slow save is in flight never loses the newer value', async () => {
  const dom = new JSDOM(html, { url: 'chrome-extension://test/panel.html', runScripts: 'outside-only' });
  const w = dom.window, context = verifiedContext('Cliente'); let releaseSave;
  const heldSave = new Promise(resolve => { releaseSave = resolve; });
  w.chrome = {
    tabs: { query: async () => [{ id: 7 }] },
    storage: { session: { get: async () => ({ 'selection-7': context }) }, onChanged: { addListener() {} } },
    runtime: { sendMessage: async message => {
      if (message.action === 'PANEL_INDEX') return panelIndex(context);
      if (message.action === 'DRAFTS') return { data: [{ id: 'first', subject: 'Primera', status: 'pending' }] };
      if (message.action === 'DETAIL') return { data: { id: 'first', revision: 1, fields: { subject: 'Primera' }, source: {}, state: 'pending' } };
      if (message.action === 'SAVE') { await heldSave; return { data: { revision: 2, fields: message.fields } }; }
      throw Error(message.action);
    } },
  };
  try {
    w.eval(source); await pause();
    const subject = w.document.querySelector('#field-subject');
    subject.value = 'Primer cambio'; subject.dispatchEvent(new w.Event('input', { bubbles: true }));
    const savePromise = w.eval('save()');
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.match(w.document.querySelector('#saveState').textContent, /Guardando/);
    subject.value = 'Cambio hecho mientras guardaba'; subject.dispatchEvent(new w.Event('input', { bubbles: true }));
    releaseSave(); await savePromise;
    assert.equal(subject.value, 'Cambio hecho mientras guardaba');
    assert.match(w.document.querySelector('#saveState').textContent, /sin guardar/i);
  } finally { dom.window.close(); }
});

test('the editor exposes one primary HubSpot action and no local-only save action', () => {
  const dom = new JSDOM(html);
  try {
    const logo = dom.window.document.querySelector('.brand img');
    assert.equal(logo.getAttribute('src'), 'manager-logo.png');
    assert.equal(logo.getAttribute('alt'), 'Manager');
    const primary = dom.window.document.querySelector('#save');
    assert.equal(primary.type, 'submit');
    assert.match(primary.textContent, /HubSpot/);
    assert.equal(dom.window.document.querySelector('#setup'), null);
    assert.doesNotMatch(dom.window.document.body.textContent, /Guardar cambios/);
  } finally { dom.window.close(); }
});

test('the primary action saves the edited short name and then publishes it to HubSpot', async () => {
  const dom = new JSDOM(html, { url: 'chrome-extension://test/panel.html', runScripts: 'outside-only' });
  const w = dom.window; const calls = [], context = verifiedContext('Cliente');
  const mapping = { ownerId: '12', pipelineId: 'support', stageId: 'new', fields: {
    category: { property: 'category', value: 'remote' }, errorType: { property: 'error_type', value: 'update' }, channel: { property: 'channel', value: 'whatsapp' },
  } };
  const enumeration = (name, label, value, optionLabel) => ({ name, label, type: 'enumeration', modificationMetadata: {}, options: [{ value, label: optionLabel }] });
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.chrome = {
    tabs: { query: async () => [{ id: 7 }] },
    storage: {
      session: { get: async () => ({ 'selection-7': context }), set: async () => {}, remove: async () => {} },
      local: { get: async () => ({ 'mapping:ALSO:also:7009289': mapping }), set: async () => {} },
      onChanged: { addListener() {} },
    },
    runtime: { sendMessage: async message => {
      calls.push(message);
      if (message.action === 'PANEL_INDEX') return panelIndex(context);
      if (message.action === 'DRAFTS') return { data: [{ id: 'first', subject: 'Original', status: 'pending' }] };
      if (message.action === 'DETAIL') return { data: { id: 'first', revision: 1, fields: { subject: 'Original', company: 'Empresa', companyId: '44', category: 'Soporte Remoto', errorType: 'Actualización', channel: 'WhatsApp' }, source: {}, state: 'pending', hubspot: {} } };
      if (message.action === 'SAVE') return { data: { revision: 2, fields: message.fields } };
      if (message.action === 'HUBSPOT') return { data: { configured: true, portalId: '7009289', preferredOwnerId: '12', metadata: { owners: [{ id: '12', firstName: 'Alejandro' }], pipelines: [{ id: 'support', label: 'Pipeline de asistencia', stages: [{ id: 'new', label: 'Nuevo' }] }], properties: [enumeration('category', 'Categoría', 'remote', 'Soporte Remoto'), enumeration('error_type', 'Error tipo', 'update', 'Actualización'), enumeration('channel', 'Vía de contacto', 'whatsapp', 'WhatsApp')] } } };
      if (message.action === 'PUBLISH') return { data: { revision: 3, ticketId: '99', portalId: '7009289' } };
      throw Error(message.action);
    } },
  };
  try {
    w.eval(source); await pause();
    const subject = w.document.querySelector('#field-subject');
    subject.value = 'Nombre breve corregido'; subject.dispatchEvent(new w.Event('input', { bubbles: true }));
    w.document.querySelector('#editor').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
    await pause();
    const saveCall = calls.find(call => call.action === 'SAVE');
    const publishCall = calls.find(call => call.action === 'PUBLISH');
    assert.equal(saveCall.fields.subject, 'Nombre breve corregido');
    assert.equal(saveCall.jid, context.jid);
    assert.equal(publishCall.contextEpoch, context.contextEpoch);
    assert.equal(publishCall.revision, 2);
    assert.match(w.document.querySelector('#saveState').textContent, /Guardado en HubSpot/);
  } finally { dom.window.close(); }
});

test('a stale WhatsApp reference to a dismissed task opens the current pending task instead', async () => {
  const dom = new JSDOM(html, { url: 'chrome-extension://test/panel.html', runScripts: 'outside-only' });
  const w = dom.window; const details = [], context = verifiedContext('Cliente',{draftId:'dismissed'});
  w.chrome = {
    tabs: { query: async () => [{ id: 7 }] },
    storage: { session: { get: async () => ({ 'selection-7': context }) }, onChanged: { addListener() {} } },
    runtime: { sendMessage: async message => {
      if (message.action === 'PANEL_INDEX') return panelIndex(context);
      if (message.action === 'DRAFTS') return { data: [{ id: 'pending', subject: 'Tarea vigente', status: 'pending' }] };
      if (message.action === 'DETAIL') { details.push(message.id); return { data: { id: message.id, revision: 1, fields: { subject: 'Tarea vigente' }, source: {}, state: 'pending' } }; }
      throw Error(message.action);
    } },
  };
  try {
    w.eval(source); await pause();
    assert.deepEqual(details, ['pending']);
    assert.equal(w.document.querySelector('#tasks button.selected').dataset.id, 'pending');
    assert.equal(w.document.querySelector('#dismiss').hidden, false);
    assert.equal(w.document.querySelector('#save').hidden, false);
  } finally { dom.window.close(); }
});

test('QR settings discard late responses and clear the image on close', async () => {
 const dom=new JSDOM(html,{url:'chrome-extension://test/panel.html',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;let finish;
 w.chrome={tabs:{query:async()=>[]},storage:{session:{get:async()=>({})},onChanged:{addListener(){}}},runtime:{sendMessage:async message=>{
   if(message.action==='SESSION')return{data:{tenantId:'ALSO',userId:'one',choices:{}}};
   if(message.action==='INDEX')return{data:{owner:'ALSO:one',chats:[]}};
   if(message.action==='WHATSAPP_STATUS')return new Promise(resolve=>{finish=resolve;});
   return{data:{}};
 }}};
 try {
   w.eval(source);await pause();
   w.document.querySelector('#settingsToggle').click();
   const section=w.document.querySelector('#whatsappSettings');section.open=true;await pause();
   assert.equal(typeof finish,'function');
   w.document.querySelector('#settingsClose').click();
   finish({data:{state:'qr',qr:'data:image/png;base64,AAAA',qrExpiresAt:new Date(Date.now()+45000).toISOString()}});await pause();
   assert.equal(w.document.querySelector('#whatsappQr').hidden,true);
   assert.equal(w.document.querySelector('#whatsappQr').hasAttribute('src'),false);
 } finally {dom.window.close();}
});

for (const destination of ['target', 'new']) test('followup panel requires explicit choice and preserves edits when resolving '+destination, async()=>{
 const dom=new JSDOM(html,{url:'chrome-extension://test/panel.html',runScripts:'outside-only'}),w=dom.window,calls=[];
 const context=verifiedContext('Contacto prueba',{owner:'ALSO:one'});
 let task={id:'task',revision:1,state:'pending',fields:{subject:'Consulta nueva',description:'Audio transcripto'},source:{},suggestedFollowups:[{id:'target',ticketId:'777',subject:'Instalación original'}],requiresFollowupChoice:true};
 w.chrome={tabs:{query:async()=>[{id:7}]},storage:{session:{get:async()=>({'selection-7':context}),set:async()=>{},remove:async()=>{}},onChanged:{addListener(){}}},runtime:{sendMessage:async m=>{
  calls.push(m);
  if(m.action==='PANEL_INDEX')return panelIndex(context);
  if(m.action==='DRAFTS')return{data:[{id:task.id,subject:task.fields.subject,status:'pending'}]};
  if(m.action==='COMPANY_PROFILE')return{data:{company:null}};
  if(m.action==='SAVE' && !m.fields?._followupResolution){task={...task,fields:m.fields,revision:2};return{data:{revision:2,fields:m.fields}};}
  if(m.action==='SAVE' && m.fields?._followupResolution){assert.equal(m.revision,2);task={...task,revision:3,suggestedFollowups:[],requiresFollowupChoice:false};return{data:{revision:3}};}
  if(m.action==='DETAIL')return{data:task};
  throw Error(m.action);
 }}};
 try{
  w.eval(source);await pause();
  assert.equal(w.document.querySelector('#save').hidden,false);
  const select=w.document.querySelector('#followupDestination');assert.equal(select.value,'');assert.match(select.textContent,/#777.*Instalación original/);assert.match(select.textContent,/otra tarea/);
  assert.equal(await w.eval('resolveFollowupChoice()'),false);assert.equal(calls.filter(m=>m.action==='SAVE').length,0);
  select.value=destination;w.document.querySelector('#field-description').value='Mi edición y audio';
  assert.equal(await w.eval('resolveFollowupChoice()'),true);
  const request=calls.find(m=>m.action==='SAVE' && m.fields?._followupResolution);assert.equal(request.fields._followupResolution.choice,destination==='new'?'new':'existing');assert.equal(task.fields.description,'Mi edición y audio');assert.equal(w.document.querySelector('#field-description').value,'Mi edición y audio');assert.equal(w.document.querySelector('#followupChoice').hidden,true);
 }finally{w.close();}
});

test('transcription settings show local mode and send download and explicit mode without saving a ticket',async()=>{
 const dom=new JSDOM(html,{url:'chrome-extension://test/panel.html',runScripts:'outside-only'}),w=dom.window,calls=[];
 w.chrome={tabs:{query:async()=>[]},storage:{session:{get:async()=>({})},onChanged:{addListener(){}}},runtime:{sendMessage:async m=>{
  if(m.action==='SESSION')return{data:{tenantId:'a',userId:'one',choices:{}}};if(m.action==='INDEX')return{data:{owner:'a:one',chats:[]}};
  if(m.action==='LOCAL_TRANSCRIPTION'){calls.push(m);return{data:{mode:m.operation==='mode'?m.mode:'local',phase:'not_installed',installed:false,counts:[],language:'es'}};}return{data:{}};
 }}};
 w.AbortSignal=globalThis.AbortSignal; w.fetch=async(url,options)=>{const body=JSON.parse(options.body);calls.push({action:'LOCAL_TRANSCRIPTION',operation:body.action,mode:body.mode});return{ok:true,status:200,headers:{get:()=> 'application/json'},json:async()=>({mode:body.action==='mode'?body.mode:'local',phase:'not_installed',installed:false,counts:[],language:'es'})};};
 try {w.eval(source);await pause();w.document.querySelector('#settingsToggle').click();const detail=w.document.querySelector('#transcriptionSettings');detail.open=true;await pause();
  assert.match(w.document.querySelector('#transcriptionStatus').textContent,/Modo local activo/);
  w.document.querySelector('#downloadTranscription').click();await pause();assert.ok(calls.some(m=>m.operation==='download'));
  w.document.querySelector('#transcriptionMode').value='local';w.document.querySelector('#saveTranscriptionMode').click();await pause();assert.ok(calls.some(m=>m.operation==='mode'&&m.mode==='local'));
  assert.ok(calls.every(m=>m.action==='LOCAL_TRANSCRIPTION'));
 }finally{w.close();}
});
