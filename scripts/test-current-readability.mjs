import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repairCurrentReadability, readabilityStyle } from './repair-current-readability.mjs';
function fixture(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'growth10-readability-'));
  try {
    const html = '<html><head><link rel="canonical" href="https://growthguysgrowth10.ca/"></head><body><main>Original text and original date</main></body></html>';
    for (const file of ['index.html', 'growth10/index.html', 'verification-archive/index.html', 'evidence/original.html']) { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), html); }
    return fn(root, html);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
test('only current two pages change by exact insertion, archives and evidence untouched', () => fixture((root, html) => {
  const result = repairCurrentReadability(root);
  assert.deepEqual(result.changed, ['index.html', 'growth10/index.html']);
  const clearance = '<style data-growth10-mobile-footer-clearance="1">@media(max-width:767px){body{padding-bottom:100px}}</style>';
  for (const file of result.changed) assert.equal(fs.readFileSync(path.join(root, file), 'utf8'), html.replace('</head>', readabilityStyle + (file === 'index.html' ? clearance : '') + '</head>'));
  for (const file of ['verification-archive/index.html', 'evidence/original.html']) assert.equal(fs.readFileSync(path.join(root, file), 'utf8'), html);
}));
test('second application is byte-identical', () => fixture(root => { repairCurrentReadability(root); const before = fs.readFileSync(path.join(root, 'index.html')); assert.deepEqual(repairCurrentReadability(root).changed, []); assert.deepEqual(fs.readFileSync(path.join(root, 'index.html')), before); }));
test('unexpected existing repair style fails closed', () => fixture(root => { const file = path.join(root, 'index.html'); fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('</head>', '<style data-growth10-current-readability="1">drift</style></head>')); assert.throws(() => repairCurrentReadability(root), /style_drift/); }));
test('unrelated small fixture is not modified', () => fixture(root => { const file = path.join(root, 'index.html'); fs.writeFileSync(file, '<html><head></head><body>unrelated</body></html>'); repairCurrentReadability(root); assert.equal(fs.readFileSync(file, 'utf8'), '<html><head></head><body>unrelated</body></html>'); }));
