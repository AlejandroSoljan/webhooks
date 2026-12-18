// Asisto | Version: 5.00.378 | Fecha: 2026-12-16
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { recognizeImage, safeText, close } = require('../desktop/support/ocr');

test('local Spanish OCR extracts task text from a synthetic image without uploading pixels', async t => {
  t.after(close);
  const image = fs.readFileSync(path.join(__dirname, 'fixtures', 'support-image-ocr.png'));
  const text = await recognizeImage(image);
  assert.match(text, /Revisar pedido 31/i);
});

test('OCR suppresses likely credentials and long card-like numbers', () => {
  assert.equal(safeText('TeamViewer Remote ID 123456789 Password: abc123'), '');
  assert.equal(safeText('Código de acceso 774411'), '');
  assert.equal(safeText('Cliente: La Casa\nPedido: revisar 3 latas'), 'Cliente: La Casa\nPedido: revisar 3 latas');
  assert.equal(safeText('Tarjeta: 4111 1111 1111 1111'), '');
});
