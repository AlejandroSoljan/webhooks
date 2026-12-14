(() => {
  if (window.asistoDomainPairingInstalled) return;
  window.asistoDomainPairingInstalled = true;
  const connectionPage = new URLSearchParams(location.search).get('view') === 'connection';
  const endpoint = '/api/support';
  let busy = false;
  async function api(route, body) {
    const response = await fetch(endpoint + route, {
      credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(20000),
      ...(body ? {method:'POST',headers:{'X-Asisto-Support':'1','Content-Type':'application/json'},body:JSON.stringify(body)} : {})
    });
    if (!response.ok) throw new Error('Asisto respondió con el código ' + response.status + '.');
    return response.json();
  }
  async function pairing(identity) {
    const tenantId = String(identity.tenantId || '').trim().toUpperCase();
    if (!tenantId || !identity.userId) throw new Error('Ingresá en Asisto con la cuenta de este número.');
    const headers = {'X-Asisto-Local':'1','X-Asisto-Pairing-Tenant':encodeURIComponent(tenantId),'X-Asisto-Pairing-User':encodeURIComponent(identity.userId)};
    const response = await fetch('http://127.0.0.1:17658/pairing',{headers,credentials:'omit',cache:'no-store',targetAddressSpace:'loopback',signal:AbortSignal.timeout(15000)});
    if (!response.ok) throw new Error('El agente local respondió con el código ' + response.status + '.');
    const pc = await response.json();
    if (pc.expectedTenant && pc.expectedTenant !== tenantId) throw new Error('El instalador está configurado para ' + pc.expectedTenant + '. Ingresaste a ' + tenantId + '. Cambiá de cuenta y volvé a vincular.');
    return pc;
  }
  function allowQr(ok) {
    if (connectionPage && document.documentElement) document.documentElement.dataset.asistoBinding = ok ? 'verified' : 'pending';
  }
  async function verifyView() {
    allowQr(false);
    const state = document.getElementById('sessionState');
    if (!connectionPage || !state) return;
    let label = document.getElementById('asistoBindingStatus');
    if (!label) { label = document.createElement('p'); label.id = 'asistoBindingStatus'; label.setAttribute('role','status'); state.before(label); }
    try {
      const identity = await api('/capabilities');
      const pc = await pairing(identity);
      if (pc.state === 'approved' && (pc.userId !== identity.userId || pc.tenantId !== identity.tenantId)) throw new Error('Ingresá con el usuario que autorizó esta PC.');
      allowQr(pc.state === 'approved');
      label.textContent = pc.expectedTenant ? 'Dominio ' + pc.expectedTenant + ' · WhatsApp terminado en ' + pc.phoneSuffix : '';
      if (pc.state === 'pending') label.textContent += ' · Autorizá esta PC con Vincular / reconectar.';
    } catch (error) { label.textContent = error instanceof TypeError ? 'Comprobá la conexión del agente y permití el acceso local de Chrome.' : error.message; }
  }
  if (connectionPage) {
    allowQr(false);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', verifyView, {once:true});
    else void verifyView();
    window.addEventListener('focus', verifyView);
  }
  document.addEventListener('click', async event => {
    const button = event.target.closest?.('#connect');
    if (!button) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (busy) return;
    busy = true; button.disabled = true;
    const notice = document.getElementById('notice');
    try {
      const identity = await api('/capabilities');
      const pc = await pairing(identity);
      if (pc.state === 'pending') {
        if (!/^[A-F0-9]{12}$/.test(pc.code || '')) throw new Error('Ingresá con el usuario de Asisto que autorizó este agente.');
        const confirmIdentity = await api('/capabilities');
        if (confirmIdentity.tenantId !== identity.tenantId || confirmIdentity.userId !== identity.userId) throw new Error('Cambió la cuenta abierta. Volvé a vincular el dispositivo.');
        await api('/device/approve',{code:pc.code});
      } else if (pc.state === 'approved') {
        if (pc.tenantId !== identity.tenantId || pc.userId !== identity.userId) throw new Error('Ingresá con la cuenta que autorizó este agente.');
        const session = await api('/session');
        if (session.desired !== 'connected' || ['disconnected','logged_out','number_mismatch'].includes(session.state)) await api('/session',{desired:'connected'});
      } else throw new Error('El agente está iniciando. Esperá unos segundos y volvé a vincular.');
      allowQr(true);
      if (pc.state === 'pending') setTimeout(verifyView, 4500);
      notice.textContent = 'Dominio ' + identity.tenantId + '. Esperando a WhatsApp. Si hace falta vincular el teléfono, el QR aparece aquí.';
    } catch (error) {
      allowQr(false);
      notice.textContent = error instanceof TypeError ? 'No se pudo consultar la cuenta o el agente local. Revisá la sesión de Asisto y el permiso de red local de Chrome.' : error.message;
    } finally {busy = false; button.disabled = false;}
  }, true);
})();
