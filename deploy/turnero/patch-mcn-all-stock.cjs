// Asisto | MCN all stock policy, preserving installed runtime | 2026-12-04
const fs = require('node:fs'), path = require('node:path');
const root = fs.realpathSync(process.argv[2]);
const file = path.join(root, 'qr_product_web.js');
let source = fs.readFileSync(file, 'utf8');
const edits = [
  ["if (isManagerSql(cfg.apiUrl) && error?.message === 'product_not_found') throw unavailableProductError();", "if (isManagerSql(cfg.apiUrl) && !cfg.includeOutOfStock && error?.message === 'product_not_found') throw unavailableProductError();"],
  ["    enabled: boolValue(doc.qr_enabled, false),", "    // MCN displays existing articles regardless of quantity; availability stays truthful.\n    includeOutOfStock: safeTenant(tenant) === 'MCN',\n    enabled: boolValue(doc.qr_enabled, false),"],
  ["if (isManagerSql(cfg.apiUrl) && parseStock(stockRaw) !== true) throw unavailableProductError();", "if (isManagerSql(cfg.apiUrl) && !cfg.includeOutOfStock && parseStock(stockRaw) !== true) throw unavailableProductError();"],
];
for (const [before, after] of edits) {
  if (source.includes(after)) continue;
  if (source.split(before).length !== 2) throw new Error('Unexpected runtime: patch anchor missing or ambiguous');
  source = source.replace(before, after);
}
fs.writeFileSync(file, source);
console.log('MCN stock policy patched');
