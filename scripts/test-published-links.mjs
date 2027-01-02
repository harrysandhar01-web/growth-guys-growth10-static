import assert from 'node:assert/strict';
import fs from 'node:fs';
import { linkPublishedPages } from './link-published-pages.mjs';
const root = '.pages-deploy';
const read = path => fs.readFileSync(root + path, 'utf8');
const origin = 'https://' + read('/CNAME').trim();
const routes = [...read('/sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1].slice(origin.length));
const archive = read('/verification-archive/index.html');
assert.equal(archive.split('id="dated-record-links"').length, 2);
for (const route of routes.filter(s => /^\/(owner-records|verification-archive)\/.+/.test(s))) {
  assert.ok(archive.includes('href="' + route + '"'), route);
  const html = read(route + 'index.html');
  assert.doesNotMatch(html, /href="\/records\/2026-10-2[79]\/"/);
}
const initialHome = read('/index.html');
assert.ok(initialHome.includes('href="/verification-archive/#check-2760001"'));
linkPublishedPages(root);
assert.equal(read('/index.html'), initialHome);
assert.equal(read('/verification-archive/index.html'), archive);

const home = read('/index.html');
assert.doesNotMatch(home, /href="\/verification-archive\/\d+"/);
const captures = [...home.matchAll(/href="([^"]+)">View record screenshot</g)];
assert.equal(captures.length, 5);
for (const [, image] of captures) assert.ok(fs.statSync(root + image).isFile());

for (const hub of ["/guides/", "/editorials/"]) {
  const html = read(hub + 'index.html');
  for (const [, href] of html.matchAll(/<a\b[^>]*\shref="(\/[a-z0-9_/-]+)"/gi)) {
    assert.ok(href.endsWith('/'), hub + ' → ' + href);
    assert.ok((read(href + 'index.html').match(/<link[^>]*canonical[^>]*>/g) || []).some(tag => tag.includes('href="' + origin + href + '"')), href);
  }
}
assert.ok(archive.indexOf('id="dated-record-links"') < archive.indexOf('id="root"'));
assert.equal(new Set([...archive.matchAll(/id="check-(\d+)"/g)].map(m => m[1])).size, 24);
assert.equal(archive.match(/>View screenshot<\/a><\/li>/g).length, 23);
for (const [, route] of home.matchAll(/href="(\/verification-archive\/[^"#]+)"/g)) {
  const target = route.endsWith('/') ? route + 'index.html' : route;
  assert.ok(fs.statSync(root + target).isFile(), route);
  if (target.endsWith('/record.json')) {
    const data = JSON.parse(read(target));
    assert.equal(data.code, 'GROWTH10');
    assert.equal(target, '/verification-archive/' + data.record_reference + '/record.json');
  }
}
assert.ok(archive.includes('id="check-2760001"'));

if (routes.includes('/owner-updates/')) {
  assert.ok(read('/about/index.html').includes('href="/owner-updates/"'));
  const about = read('/about/index.html');
  assert.match(about, /#owner-archive-link\{padding-bottom:calc\(8rem \+ env\(safe-area-inset-bottom/);
  assert.equal(about.split('id="owner-archive-link"').length, 2);
  linkPublishedPages(root);
  assert.equal(read('/about/index.html'), about);
  for (const route of routes.filter(s => /^\/owner-updates\/owner-\d+\/$/.test(s)))
    assert.ok(read('/owner-updates/index.html').includes('href="' + route + '"'));
}
