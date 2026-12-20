import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { ROUTES, LOCAL, MANIFEST_SHA256, sha256, validateFontAssets, replaceFontLinks, selfHostCurrentFonts } from './self-host-current-fonts.mjs';
const repo = fileURLToPath(new URL('../', import.meta.url));
const publicRoot = path.join(repo, 'public');
const manifest = JSON.parse(fs.readFileSync(path.join(repo, 'assets/growth10-fonts/manifest.json')));
const originalUrl = manifest.originalCss.requestedUrl;
const links = `<link rel="preconnect" href="https://fonts.googleapis.com" /><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin /><link rel="stylesheet" href="${originalUrl}" />`;
const fontUrls = manifest.fonts.map(font => font.url);
function hashes(root) {
  const result = {};
  function visit(dir) {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, item.name);
      if (item.isDirectory()) visit(file);
      else if (item.isFile()) result[path.relative(root, file)] = sha256(fs.readFileSync(file));
    }
  }
  visit(root); return result;
}
function preparedHashes(root, { startedAt, finishedAt }) {
  const result = hashes(root);
  const manifestFile = path.join(root, 'deployment-manifest.json');
  const raw = fs.readFileSync(manifestFile, 'utf8'), manifest = JSON.parse(raw);
  const built = manifest.generatedAt, instant = Date.parse(built);
  assert.match(built, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3,6}Z$/);
  assert(instant >= startedAt && instant <= finishedAt, 'build time must belong to this preparation');
  assert.equal(manifest.canonicalSnapshot.generatedAt, built);
  let count = 0;
  const normalized = raw.replace(/("generatedAt"\s*:\s*)"([^"]+)"/g, (_, key, value) => {
    assert.equal(value, built); count++; return key + '"BUILD_TIME"';
  });
  assert.equal(count, 2, 'only the root and snapshot generation fields are variable');
  result['deployment-manifest.json'] = sha256(normalized);
  const feed = fs.readFileSync(path.join(root, 'feed.xml'), 'utf8');
  const dates = [...feed.matchAll(/<lastBuildDate>([^<]+)<\/lastBuildDate>/g)];
  assert.equal(dates.length, 1);
  assert.equal(Date.parse(dates[0][1]), Math.floor(instant / 1000) * 1000);
  // Preserve all historical RSS items and every other source byte. Neither
  // accepted observation dates nor page-modification metadata are normalized.
  result['feed.xml'] = sha256(feed.replace(dates[0][0], '<lastBuildDate>BUILD_TIME</lastBuildDate>'));
  return result;
}
function fixture(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-font-fixture-'));
  try {
    fs.cpSync(path.join(publicRoot, 'fonts'), path.join(root, 'fonts'), { recursive: true });
    for (const relative of [...ROUTES, 'archive/2026/index.html', 'evidence/original.html', 'owner-records/original/record.json', 'api/current-record.json', 'guides/index.html']) {
      const file = path.join(root, relative); fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `<!doctype html>\r\n<head>${links}</head>\r\n<p>Unchanged GROWTH10; CAD 214.40; December 16, 2026; é Ω Ж</p>\r\n`);
    }
    fn(root);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('pinned original CSS, all declared families/weights/subsets and byte-equivalent binaries/license copies', () => {
  assert.equal(sha256(fs.readFileSync(path.join(repo, 'assets/growth10-fonts/manifest.json'))), MANIFEST_SHA256);
  const checked = validateFontAssets(publicRoot);
  assert.equal(checked.fontFaceCount, 82); assert.equal(checked.uniqueFontCount, 17); assert.equal(checked.fontBytes, 374940);
  assert.equal(new Set(fontUrls).size, 17);
  assert.deepEqual([...new Set(checked.faces.map(face => face['font-family']))].sort(), ["'Inter'", "'JetBrains Mono'", "'Playfair Display'"]);
  for (const [family, weights, count] of [['Inter', ['300','400','500','600','700','800'], 42], ['JetBrains Mono', ['500','600','700','800'], 24], ['Playfair Display', ['600','700','800','900'], 16]]) {
    const faces = checked.faces.filter(face => face['font-family'] === `'${family}'`);
    assert.equal(faces.length, count);
    assert.deepEqual([...new Set(faces.map(face => face['font-weight']))].sort(), weights);
    assert(faces.every(face => face['font-style'] === 'normal' && face['font-display'] === 'swap' && face['unicode-range']));
  }
});

test('exact four-route-only tag replacement preserves every other byte; dry check and second application are idempotent', () => fixture(root => {
  const before = hashes(root);
  const dry = selfHostCurrentFonts(root, { checkOnly: true });
  assert.equal(dry.tagsRemoved, 12); assert.deepEqual(hashes(root), before);
  const result = selfHostCurrentFonts(root); assert.equal(result.tagsRemoved, 12);
  const after = hashes(root);
  assert.deepEqual(Object.keys(before).filter(name => before[name] !== after[name]).sort(), [...ROUTES].sort());
  for (const route of ROUTES) {
    assert.equal(fs.readFileSync(path.join(root, route), 'utf8'), `<!doctype html>\r\n<head><link rel="stylesheet" href="${LOCAL}" /></head>\r\n<p>Unchanged GROWTH10; CAD 214.40; December 16, 2026; é Ω Ж</p>\r\n`);
  }
  assert.equal(selfHostCurrentFonts(root).tagsRemoved, 0); assert.deepEqual(hashes(root), after);
}));

test('only actual exact link tags change; comments/scripts/styles and unrelated metadata remain intact', () => {
  const retained = `<!-- ${links} --><script>const retained=${JSON.stringify(links)};</script><style>/* ${links} */</style><meta content="${originalUrl}"><link rel="stylesheet" href="/other.css">`;
  assert.equal(replaceFontLinks(retained + links, originalUrl, fontUrls).html, retained + `<link rel="stylesheet" href="${LOCAL}" />`);
  const preload = `<link rel="preload" as="font" href="${fontUrls[0]}" crossorigin>`;
  assert.equal(replaceFontLinks(links + preload, originalUrl, fontUrls).tagsRemoved, 4);
});

test('unknown Google dependencies, duplicate/mixed stylesheet links and incomplete four-route coverage fail closed', () => {
  for (const bad of [links + `<link rel="stylesheet" href="${originalUrl}">`, links + `<link rel="stylesheet" href="${LOCAL}">`, links + '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Other">', links + `<link rel="stylesheet" href="${originalUrl}" href="/other.css">`]) assert.throws(() => replaceFontLinks(bad, originalUrl, fontUrls), /font_/);
  fixture(root => { fs.unlinkSync(path.join(root, ROUTES[3])); const before = hashes(root); assert.throws(() => selfHostCurrentFonts(root), /four_current_routes/); assert.deepEqual(hashes(root), before); });
});

test('missing, corrupt or symlink font/CSS/license assets fail before any route writes', () => {
  for (const relative of ['fonts/growth10/fonts.css', 'fonts/growth10/' + manifest.fonts[0].filename, 'fonts/growth10/inter-OFL.txt']) {
    for (const mode of ['missing', 'corrupt', 'symlink']) fixture(root => {
      const file = path.join(root, relative);
      if (mode === 'corrupt') fs.writeFileSync(file, 'corrupt');
      else { fs.unlinkSync(file); if (mode === 'symlink') fs.symlinkSync(path.join(publicRoot, relative), file); }
      const before = hashes(root); assert.throws(() => selfHostCurrentFonts(root), /ENOENT|integrity|symlink/); assert.deepEqual(hashes(root), before);
    });
  }
});

test('symlink route, route-directory, fonts-directory and selected public-root fail closed', () => {
  for (const mode of ['route', 'route-directory', 'fonts-directory', 'public-root']) fixture(root => {
    if (mode === 'public-root') {
      const alias = root + '-link'; fs.symlinkSync(root, alias);
      try { assert.throws(() => selfHostCurrentFonts(alias), /symlink/); } finally { fs.unlinkSync(alias); }
      return;
    }
    const relative = mode === 'route' ? ROUTES[3] : mode === 'route-directory' ? 'about' : 'fonts';
    const target = path.join(root, relative); fs.rmSync(target, { recursive: true }); fs.symlinkSync(path.join(publicRoot, relative), target);
    const before = hashes(root); assert.throws(() => selfHostCurrentFonts(root), /symlink/); assert.deepEqual(hashes(root), before);
  });
});

test('current source has exactly one local font stylesheet each and no current Google font dependency', () => {
  const result = selfHostCurrentFonts(publicRoot, { checkOnly: true }); assert.equal(result.tagsRemoved, 0);
  for (const route of ROUTES) {
    const html = fs.readFileSync(path.join(publicRoot, route), 'utf8');
    assert(!/fonts\.(?:googleapis|gstatic)\.com/.test(html));
    assert.equal(html.split(`href="${LOCAL}"`).length - 1, 1);
  }
});

test('fresh Pages preparation reapplies font cleanup and preserves source, prepared archives/evidence/accepted records versus control', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-font-preparation-'));
  try {
    const source = path.join(root, 'source'); fs.cpSync(publicRoot, source, { recursive: true });
    const prepare = (src, out) => {
      const startedAt = Date.now();
      execFileSync(process.execPath, [path.join(repo, 'scripts/prepare-pages-tree.mjs'), src, out], { cwd: repo, stdio: 'pipe' });
      return preparedHashes(out, { startedAt, finishedAt: Date.now() });
    };
    const control = prepare(source, path.join(root, 'control'));
    for (const relative of ROUTES) {
      const file = path.join(source, relative); fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(`<link rel="stylesheet" href="${LOCAL}" />`, links));
    }
    const before = hashes(source), prepared = prepare(source, path.join(root, 'prepared'));
    assert.deepEqual(hashes(source), before); assert.deepEqual(prepared, control);
    assert.equal(selfHostCurrentFonts(path.join(root, 'prepared'), { checkOnly: true }).tagsRemoved, 0);
    assert.deepEqual(prepare(source, path.join(root, 'prepared-again')), prepared);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('cross-build comparison permits only validated build times, never record dates, feed items or other manifest fields', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-font-build-clock-'));
  try {
    const write = (built, observed = '1999-12-31', title = 'original') => {
      fs.writeFileSync(path.join(root, 'deployment-manifest.json'), JSON.stringify({
        generatedAt: built, canonicalSnapshot: { generatedAt: built }, observed_at: observed }));
      fs.writeFileSync(path.join(root, 'feed.xml'), '<rss><channel><lastBuildDate>'
        + new Date(built).toUTCString() + '</lastBuildDate><item><title>' + title
        + '</title><pubDate>Fri, 31 Dec 1999 00:00:00 GMT</pubDate></item></channel></rss>');
    };
    const bounds = { startedAt: Date.parse('2000-01-01T00:00:00Z'), finishedAt: Date.parse('2000-01-01T00:00:02Z') };
    write('2000-01-01T00:00:00.123456Z'); const before = preparedHashes(root, bounds);
    write('2000-01-01T00:00:01.654321Z'); assert.deepEqual(preparedHashes(root, bounds), before);
    write('2000-01-01T00:00:01.654321Z', '1999-12-30'); assert.notDeepEqual(preparedHashes(root, bounds), before);
    write('2000-01-01T00:00:01.654321Z', '1999-12-31', 'changed'); assert.notDeepEqual(preparedHashes(root, bounds), before);
    write('2000-01-01T00:00:03.000000Z'); assert.throws(() => preparedHashes(root, bounds), /build time/);
    write('2000-01-01T00:00:01.654321Z');
    const file = path.join(root, 'deployment-manifest.json'), manifest = JSON.parse(fs.readFileSync(file));
    manifest.canonicalSnapshot.generatedAt = '2000-01-01T00:00:00.123456Z'; fs.writeFileSync(file, JSON.stringify(manifest));
    assert.throws(() => preparedHashes(root, bounds));
    write('2000-01-01T00:00:01.654321Z');
    const feed = path.join(root, 'feed.xml'); fs.writeFileSync(feed, fs.readFileSync(feed, 'utf8').replace('00:00:01', '00:00:00'));
    assert.throws(() => preparedHashes(root, bounds));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// No Playwright install is needed in the static gate for receipt-shape coverage.
test('additive browser evidence waits for fonts and records actual statuses/local resources without requiring unused faces', async () => {
  const { collectCurrentFontEvidence } = await import('./current-font-browser-evidence.mjs');
  const { runInNewContext } = await import('node:vm');
  let readyRead = false;
  const faces = [
    { family: 'Inter', style: 'normal', weight: '400', display: 'swap', unicodeRange: 'U+0000-00FF', status: 'loaded' },
    { family: 'Playfair Display', style: 'normal', weight: '600', display: 'swap', unicodeRange: 'U+0400-045F', status: 'unloaded' },
    { family: 'Other', status: 'loaded' }
  ];
  const fontSet = { status: 'loaded', get ready() { readyRead = true; return Promise.resolve(); }, [Symbol.iterator]: () => faces[Symbol.iterator]() };
  const resources = ['http://127.0.0.1:8123/fonts/growth10/fonts.css', 'http://127.0.0.1:8123/fonts/growth10/original.woff2', 'http://127.0.0.1:8123/other.css', 'https://other.invalid/fonts/growth10/other.woff2'].map(name => ({ name, initiatorType: 'css', duration: 1, transferSize: 20, encodedBodySize: 10, decodedBodySize: 10 }));
  const page = { evaluate: (fn, arg) => runInNewContext(`(${fn.toString()})(origin)`, { origin: arg, document: { fonts: fontSet }, performance: { getEntriesByType: () => resources }, URL, location: { href: 'http://127.0.0.1:8123/' } }) };
  const evidence = await collectCurrentFontEvidence(page, 'http://127.0.0.1:8123', [{ url: 'https://merchant.invalid/' }]);
  assert(readyRead); assert.equal(evidence.faces.length, 2); assert.equal(evidence.loadedFaces, 1);
  assert.equal(evidence.faces[1].status, 'unloaded'); assert.equal(evidence.localResources.length, 2);
  assert.equal(evidence.googleResourceEntries.length, 0); assert.equal(evidence.googleRequestsBlockedBeforeNetwork.length, 0);
  assert.equal(evidence.unusedSubsetFacesNeedNotLoad, true);
  const blocked = await collectCurrentFontEvidence(page, 'http://127.0.0.1:8123', [{ url: originalUrl }]);
  assert.equal(blocked.googleRequestsBlockedBeforeNetwork.length, 1);
});

test('font evidence is additive to all eight legacy checks and unchanged safety/detector boundaries', () => {
  const checker = fs.readFileSync(path.join(repo, 'scripts/verify-production-browser.mjs'), 'utf8');
  assert(checker.includes("['/', '/growth10/', '/how-we-verify/', '/about/']"));
  assert(checker.includes("['mobile', { width: 390, height: 844 }], ['desktop', { width: 1440, height: 1000 }]"));
  assert(checker.includes('extended, fontEvidence }'));
  for (const boundary of ['owner_main_public_site_browser_required', 'exact_public_or_isolated_loopback_origin_required', 'public_browser_metadata_failed', 'public_browser_horizontal_overflow', 'public_browser_current_fact_missing', 'public_browser_copy_code_mismatch', 'extended_public_browser_checks_failed', "return route.abort('blockedbyclient')"]) assert(checker.includes(boundary));
  const isolated = fs.readFileSync(path.join(repo, 'scripts/test-production-browser-isolated.mjs'), 'utf8');
  assert(isolated.includes('assertions: 14')); assert(isolated.includes('trial: true')); assert(!isolated.includes('force: true'));
});
