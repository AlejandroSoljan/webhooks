// Injected at document start, main frame only. The secret is never part of this script.
(function prepare(installID, migrate) {
  'use strict';
  const trusted = () => window === window.top &&
    ['https://asisto.com.ar', 'https://asistobot.com.ar'].includes(location.origin) &&
    ['/customer-app/MCN', '/customer-app/MCN/account', '/qr/MCN'].includes(location.pathname);
  if (!trusted()) return;
  const account = location.pathname === '/customer-app/MCN/account';
  if (!account) {
    const existing = localStorage.asistoInstallId || '';
    if (migrate && location.origin === 'https://asisto.com.ar' && /^[A-Za-z0-9._-]{8,120}$/.test(existing)) {
      installID = existing;
    }
    localStorage.asistoInstallId = installID;
  }
  const bridge = Object.freeze({
    getInstallId: () => installID,
    registered(id, token) {
      if (!trusted() || id !== installID) return;
      if (!token) {
        delete window.AsistoNativePushToken;
        localStorage.removeItem('asistoPushToken');
        return;
      }
      window.AsistoNativePushToken = token;
      localStorage.asistoPushToken = token;
      if (account) {
        window.dispatchEvent(new CustomEvent('asisto-push-token', {detail:token}));
      } else {
        // Native code registered this device already. Avoid a second, concurrent upsert.
        document.dispatchEvent(new CustomEvent('asisto-activity', {detail:'app_open'}));
      }
    }
  });
  Object.defineProperty(window, 'AsistoNative', {value:bridge});
  window.webkit.messageHandlers.mecanInstallation.postMessage(installID);
})
