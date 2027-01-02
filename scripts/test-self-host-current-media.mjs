import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { ORIGINAL, LOCAL, ORIGINAL_SHA256, selfHostCurrentMedia } from './self-host-current-media.mjs';
import { createHash } from 'node:crypto';
const original = fileURLToPath(new URL('../public' + LOCAL, import.meta.url));
test('retained site media is the identical original, not a reconstructed evidence image', () => {
  assert.equal(createHash('sha256').update(fs.readFileSync(original)).digest('hex'), ORIGINAL_SHA256);
});
test('only current media references change and archives/evidence remain byte identical', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-media-fixture-'));
  try {
    fs.mkdirSync(path.join(root, 'media')); fs.copyFileSync(original, path.join(root, LOCAL));
    for (const f of ['index.html', 'how-we-verify/index.html', 'verification-archive/index.html', 'owner-records/fixture/index.html']) {
      fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), `<link rel="preload" href="${ORIGINAL}"><img src="${ORIGINAL}" alt=""><p>Original record December 16, 2026; CAD 214.40</p>`);
    }
    const historical = fs.readFileSync(path.join(root, 'verification-archive/index.html'));
    const record = fs.readFileSync(path.join(root, 'owner-records/fixture/index.html'));
    const r = selfHostCurrentMedia(root); assert.equal(r.referencesReplaced, 4); assert.equal(r.originalPixelsReencoded, false);
    assert(!fs.readFileSync(path.join(root, 'index.html'), 'utf8').includes(ORIGINAL));
    assert(fs.readFileSync(path.join(root, 'how-we-verify/index.html'), 'utf8').includes(LOCAL));
    assert.deepEqual(fs.readFileSync(path.join(root, 'verification-archive/index.html')), historical);
    assert.deepEqual(fs.readFileSync(path.join(root, 'owner-records/fixture/index.html')), record);
    assert.equal(selfHostCurrentMedia(root).referencesReplaced, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test('referenced missing or corrupt media fails closed, unrelated small fixtures stay valid', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-media-invalid-'));
  try {
    fs.writeFileSync(path.join(root, 'index.html'), '<h1>Unrelated fixture</h1>'); assert.equal(selfHostCurrentMedia(root).status, 'no_current_media_reference');
    fs.writeFileSync(path.join(root, 'index.html'), `<img src="${ORIGINAL}">`); assert.throws(() => selfHostCurrentMedia(root), /integrity_required/);
    fs.mkdirSync(path.join(root, 'media')); fs.writeFileSync(path.join(root, LOCAL), 'corrupt'); assert.throws(() => selfHostCurrentMedia(root), /integrity_required/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
