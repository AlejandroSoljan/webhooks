// Asisto | Version: 5.00.380 | Fecha: 2026-12-16
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

async function downloadImage(image, baileys) {
  if (!image?.directPath?.startsWith('/') || !image.mediaKey || typeof baileys.downloadContentFromMessage !== 'function') return null;
  const expected = Number(image.fileLength || 0);
  if (Number.isFinite(expected) && expected > MAX_IMAGE_BYTES) return null;
  const stream = await baileys.downloadContentFromMessage({ directPath: image.directPath, mediaKey: image.mediaKey }, 'image', {
    options: { signal: AbortSignal.timeout(25000), redirect: 'error' },
  });
  const chunks = [];
  let bytes = 0;
  const timer = setTimeout(() => stream.destroy(new Error('image_download_timeout')), 25000);
  try {
    for await (const chunk of stream) {
      bytes += chunk.length;
      if (bytes > MAX_IMAGE_BYTES) throw new Error('image_limit_exceeded');
      chunks.push(chunk);
    }
  } finally {
    clearTimeout(timer);
    stream.destroy();
  }
  return bytes ? Buffer.concat(chunks) : null;
}

async function recognizeMessage(image, baileys) {
  const bytes = await downloadImage(image, baileys);
  if (!bytes) return '';
  return require('./ocr').recognizeImage(bytes);
}

async function close() {
  try { await require('./ocr').close(); } catch {}
}

module.exports = { MAX_IMAGE_BYTES, downloadImage, recognizeMessage, close };
