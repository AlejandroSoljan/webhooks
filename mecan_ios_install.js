'use strict';

// This function is embedded as-is into the customer web page.
function offerMecanIOSInstall(ticket) {
  if (!MECAN_IOS_APP_CLIP_ENABLED || TENANT !== 'MCN' || window.AsistoNative ||
      !/iPhone/i.test(navigator.userAgent) || !/Safari\//i.test(navigator.userAgent) ||
      /MecanIOS\//i.test(navigator.userAgent)) return;
  const container = document.getElementById('my');
  if (!container) return;
  let link = document.getElementById('mecanIosInstall');
  if (!ticket?.claimed || !['WAITING', 'CALLED'].includes(ticket.status) || !/^[0-9a-f]{24}$/i.test(ticket.id)) {
    link?.remove();
    return;
  }
  if (!link) {
    link = document.createElement('a');
    link.id = 'mecanIosInstall';
    link.className = 'action';
    link.style.cssText = 'display:block;text-align:center;margin:12px auto;padding:12px 16px;border-radius:12px;background:#d00;color:white;font-weight:700;text-decoration:none';
    link.rel = 'noreferrer';
    container.appendChild(link);
  }
  const refresh = () => {
    if (link.dataset.loading === '1') return;
    link.dataset.loading = '1';
    link.removeAttribute('href');
    link.textContent = 'Preparando la instalación…';
    prepareMecanTicketTransfer(ticket).then(transfer => {
      if (link.dataset.ticket !== ticket.id) return;
      const url = new URL('https://appclip.apple.com/id');
      url.search = new URLSearchParams({ p: 'ar.com.asisto.mecan.Clip', ticket: ticket.id, code: transfer.code });
      link.href = url.href;
      link.dataset.expiry = String(Date.parse(transfer.expiresAt));
      link.textContent = 'Instalar Mecan desde el App Store';
    }).catch(() => {
      if (link.dataset.ticket !== ticket.id) return;
      link.href = '#';
      link.dataset.expiry = '0';
      link.textContent = 'Reintentar instalación de Mecan';
    }).finally(() => { if (link.dataset.ticket === ticket.id) delete link.dataset.loading; });
  };
  if (link.dataset.ticket === ticket.id) return;
  link.dataset.ticket = ticket.id;
  delete link.dataset.loading;
  link.onclick = event => {
    if (!(Number(link.dataset.expiry) > Date.now() + 15000)) {
      event.preventDefault();
      refresh();
    }
  };
  refresh();
}

module.exports = { offerMecanIOSInstall };
