// Asisto | Version: 5.00.380 | Fecha: 2026-12-16
const path = require('node:path');

let workerPromise;

async function getWorker() {
  if (!workerPromise) workerPromise = (async () => {
    const { createWorker } = require('tesseract.js');
    const dataPackage = path.dirname(require.resolve('@tesseract.js-data/spa/package.json'));
    return createWorker('spa', 1, {
      langPath: path.join(dataPackage, '4.0.0'),
      cacheMethod: 'none',
      logger: () => {},
    });
  })().catch(error => { workerPromise = null; throw error; });
  return workerPromise;
}

function safeText(value) {
  const text = String(value || '').normalize('NFKC').replace(/\0/g, '').replace(/\r/g, '').trim();
  if (!text || !/[\p{L}]{3}/u.test(text)) return '';
  // Never pass a screenshot containing likely remote-access or account secrets
  // to Asisto's cloud analyzer. Drop its OCR text as a whole to avoid leaking
  // a credential printed near otherwise useful task evidence.
  if (/\b(?:teamviewer|anydesk|rustdesk|password|passcode|contrase(?:n|ñ)a|clave de acceso|c[oó]digo de acceso|verification code|security code|one[- ]time password|otp|pin code|partner id|remote id|id de socio)\b/i.test(text)) return '';
  if (/(?:\d[\s-]?){13,19}/.test(text)) return '';
  return text.slice(0, 8000);
}

async function recognizeImage(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > 8 * 1024 * 1024) return '';
  const worker = await getWorker();
  const result = await worker.recognize(buffer);
  return safeText(result?.data?.text);
}

async function close() {
  const current = workerPromise;
  workerPromise = null;
  if (!current) return;
  try { await (await current).terminate(); } catch {}
}

module.exports = { recognizeImage, safeText, close };
