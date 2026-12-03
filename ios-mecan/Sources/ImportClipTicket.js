// WKWebView runs this function body in an isolated content world on the ticket page.
// ticket and clipOwner arrive as structured callAsyncJavaScript arguments.
if (location.origin !== 'https://asisto.com.ar' || location.pathname !== '/customer-app/MCN') return 'defer';
const webOwner = localStorage.getItem('asistoInstallId');
if (!webOwner) throw new Error('Missing installation');
const endpoint = '/api/customer-app/MCN/tickets/' + encodeURIComponent(ticket);
const options = { cache: 'no-store', credentials: 'same-origin' };
const post = (path, body) => fetch(endpoint + path, {
    ...options, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
});
let response = await fetch(endpoint + '?installId=' + encodeURIComponent(webOwner), options);
if (response.status === 404) {
    const grant = await post('/handoff', { installId: clipOwner, purpose: 'install' });
    if (grant.status === 410) return 'finished';
    if (!grant.ok) throw new Error('Transfer unavailable');
    const { code } = await grant.json();
    response = await post('/claim', { installId: webOwner, code });
}
if (response.status === 410) return 'finished';
if (!response.ok) throw new Error('Ticket unavailable');
const saved = await response.json();
if (saved.id !== ticket) throw new Error('Unexpected ticket');
if (!['WAITING', 'CALLED'].includes(saved.status)) return 'finished';
let ids = JSON.parse(localStorage.getItem('asistoTicketIds') || '[]');
if (!Array.isArray(ids)) throw new Error('Invalid ticket list');
const previous = localStorage.getItem('asistoTicketId');
ids = [...new Set([...ids, ...(previous ? [previous] : []), ticket])];
localStorage.setItem('asistoTicketIds', JSON.stringify(ids));
localStorage.setItem('asistoTicketId', ticket);
return 'imported';
