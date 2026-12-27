import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { checkPublicationHealth, requirePublicationStages, requireLiveReceipt, vancouverDate, ORIGIN } from './check-publication-health.mjs';

const source = JSON.parse(fs.readFileSync('public/api/current-record.json'));
const evidence = fs.readFileSync('public' + source.evidence_url);
const stages = { acceptance: 'success', projection: 'success', deployment: 'success', live_readback: 'success' };
const identity = { runId: '42', runAttempt: '1', sourceCommit: 'a'.repeat(40) };
const receipt = { site: 'GROWTH10', canonical_origin: ORIGIN, publication_status: 'live_publication_confirmed',
  current_record_reference: source.record_reference, observed_at: source.observed_at, published_at: source.published_at,
  workflow_run_id: '42', workflow_run_attempt: '1', source_commit: identity.sourceCommit,
  primary_surface_checklist: [{ status: 'match' }], exhaustive_readback: { results: [{ status: 'match' }] },
  evidence_readback: { status: 'match', url: ORIGIN + source.evidence_url } };
function variants(record) {
  const current = { ...record, status: 'Verified at Checkout' };
  return { canonical: '/api/current-record.json', site: 'GROWTH10', code: 'GROWTH10',
    aliases: ['/api/current-record', '/api/current-record/', '/current-record.json', '/api/variants', '/api/variants/'],
    record_reference: current.record_reference, observed_at: current.observed_at, status: current.status, record: current };
}
function mockFetch(record = source, changes = new Map()) {
  const page = route => '<html><head><link rel="canonical" href="' + ORIGIN + route + '"><meta name="verification:record-reference" content="' + record.record_reference + '"></head><body>' + [record.record_reference, record.product_name, record.total_cad, record.record_url].join(' ') + '</body></html>';
  return async (url, options) => {
    assert.equal(new URL(url).origin, ORIGIN, 'never contact merchant or another site');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers['Cache-Control'], 'no-cache, no-store');
    const route = new URL(url).pathname;
    if (changes.has(route)) {
      const value = changes.get(route);
      if (value instanceof Response) return value;
      return new Response(value);
    }
    const body = ['/api/variants', '/api/variants/'].includes(route) ? JSON.stringify(variants(record)) :
      route === record.evidence_url ? evidence : route === '/' || route === '/growth10/' ? page(route) :
      route === '/verification-archive/' ? record.record_reference :
      route === '/verification-feed.json' ? JSON.stringify({ items: [{ id: record.record_reference, date_published: record.observed_at }] }) :
      route === '/sitemap.xml' ? '<urlset><url><loc>' + ORIGIN + record.record_url + '</loc></url></urlset>' : JSON.stringify({ ...record, status: 'Verified at Checkout' });
    return new Response(body);
  };
}
const check = overrides => checkPublicationHealth({ source, stages, receipt, ...identity, fetchImpl: mockFetch(), now: new Date(Date.parse(source.observed_at) + 86400000), ...overrides });

test('publication confirms retained older checkout without falsely claiming a fresh daily observation', async () => {
  const result = await check();
  assert.equal(result.status, 'publication_health_passed');
  assert.equal(result.daily_checkout_acceptance_claimed, false);
  assert.equal(result.observed_at, source.observed_at);
});
test('all required stages fail closed on missing, skipped, failure or cancelled outcomes', () => {
  assert.throws(() => requirePublicationStages(null), /required_stage_outcomes_missing/);
  for (const key of Object.keys(stages)) for (const value of [undefined, 'skipped', 'failure', 'cancelled']) {
    assert.throws(() => requirePublicationStages({ ...stages, [key]: value }), new RegExp('required_stage_' + key));
  }
});
test('success cannot use a missing, stale, failed, partial or cross-run readback receipt', () => {
  for (const value of [null, { ...receipt, publication_status: 'failed' }, { ...receipt, workflow_run_id: '41' },
    { ...receipt, workflow_run_attempt: '0' }, { ...receipt, source_commit: 'b'.repeat(40) },
    { ...receipt, observed_at: '2026-12-17T07:00:00Z' }, { ...receipt, published_at: '2026-12-18T07:00:00Z' },
    { ...receipt, primary_surface_checklist: [] }, { ...receipt, exhaustive_readback: { results: [{ status: 'failed' }] } },
    { ...receipt, evidence_readback: { status: 'not_provided' } }]) {
    assert.throws(() => requireLiveReceipt(value, source, identity), /publication_health_failed/);
  }
});
test('daily freshness uses permanent Vancouver UTC−07 and ignores newer cart/owner-confirmation dates', async () => {
  assert.equal(vancouverDate('2026-12-18T06:59:59Z'), '2026-12-17');
  assert.equal(vancouverDate('2026-12-18T07:00:00Z'), '2026-12-18');
  await assert.rejects(check({ mode: 'daily', receipt: null }), /daily_checkout_stale/);
  const fresh = { ...source, observed_at: new Date(Date.parse(source.observed_at) + 86400000).toISOString() };
  const result = await check({ mode: 'daily', source: fresh, fetchImpl: mockFetch(fresh), receipt: null });
  assert.equal(result.daily_checkout_acceptance_claimed, true);
});
test('cart-only, fixture, wrong-site and incomplete sources cannot claim checkout publication', async () => {
  for (const values of [{ observation_type: 'cart' }, { status: 'Cart observation' }, { code: 'VIP10' },
    { publication_phase: 'local_validation_only' }, { evidence_sha256: null }, { observed_at: null }]) {
    await assert.rejects(check({ source: { ...source, ...values } }), /accepted_checkout_source_missing/);
  }
});
test('independent live readback rejects stale alias, amount, homepage, feed, sitemap and original evidence', async () => {
  for (const [route, body, expected] of [
    ['/api/current-record/', JSON.stringify({ ...source, status: 'Verified at Checkout', total_cad: '0.00' }), /mismatch_total_cad/],
    ['/current-record.json', JSON.stringify({ ...source, status: 'Verified at Checkout', observed_at: '2026-12-17T08:00:00Z' }), /mismatch_observed_at/],
    ['/', '<html><head></head><body>stale</body></html>', /live_metadata_stale/],
    ['/verification-feed.json', '{"items":[]}', /live_feed_stale/],
    ['/verification-archive/', 'stale', /live_archive_stale/],
    ['/sitemap.xml', '<urlset/>', /live_sitemap_stale/],
    [source.evidence_url, 'changed image', /live_original_evidence_hash_mismatch/],
  ]) await assert.rejects(check({ fetchImpl: mockFetch(source, new Map([[route, body]])) }), expected);
});
test('missing HTTP stages or merchant redirects fail without following a non-site destination', async () => {
  await assert.rejects(check({ fetchImpl: mockFetch(source, new Map([['/', new Response('missing', { status: 404 })]])) }), /live_HTTP_404/);
  await assert.rejects(check({ fetchImpl: mockFetch(source, new Map([['/', new Response(null, { status: 302, headers: { Location: 'https://growthguys.com/checkout/' } })]])) }), /redirect_left_site/);
});
test('historical cart verification preserves original date-only metadata and does not replace checkout', async () => {
  const cart = JSON.parse(fs.readFileSync('public/owner-records/growth10-cart-bf475901928cba74a7f8b227/record.json'));
  const cartImage = fs.readFileSync('public' + cart.evidence_url);
  const changes = new Map([
    [cart.record_url + 'record.json', JSON.stringify(cart)], [cart.evidence_url, cartImage],
    ['/verification-archive/', source.record_reference + ' ' + cart.record_url],
  ]);
  const result = await check({ historicalRecord: cart, fetchImpl: mockFetch(source, changes) });
  assert.equal(result.historical_cart_reference, cart.record_reference);
  assert.equal(result.observed_at, source.observed_at);
  assert.equal(result.daily_checkout_acceptance_claimed, false);
  changes.set(cart.record_url + 'record.json', JSON.stringify({ ...cart, observed_at: cart.published_at }));
  await assert.rejects(check({ historicalRecord: cart, fetchImpl: mockFetch(source, changes) }), /historical_cart_mismatch_observed_at/);
});

test('all production publication workflows require the independent stage gate and preserve explicit diagnostics', () => {
  for (const name of ['automated-checkout-publish', 'deploy-pages', 'owner-checkout-publish', 'owner-content-publish', 'owner-manual-publish', 'owner-manual-publish-exact', 'owner-publish-current-growth10']) {
    const yaml = fs.readFileSync('.github/workflows/' + name + '.yml', 'utf8');
    assert.match(yaml, /Require independently verified publication stages and current-run receipt[\s\S]*?if: \$\{\{ !cancelled\(\) \}\}[\s\S]*?PUBLICATION_STAGE_OUTCOMES:[\s\S]*?node scripts\/check-publication-health\.mjs/, name);
    for (const key of Object.keys(stages)) assert.ok(yaml.includes('"' + key + '":"${{ steps.'), name + ':' + key);
    assert.match(yaml, /Record publication execution outcome[\s\S]*?if: always\(\)/, name);
    assert.doesNotMatch(yaml, /name: (?:Generate|Confirm) (?:optional|required)[^\n]*indexes\n\s*continue-on-error: true/, name);
  }
  const automated = fs.readFileSync('.github/workflows/automated-checkout-publish.yml', 'utf8');
  assert.match(automated, /test "\$CANDIDATE" = true/);
  assert.match(automated, /node scripts\/check-publication-health\.mjs --daily/);
  for (const name of ['owner-manual-publish', 'owner-content-publish', 'owner-publish-current-growth10']) {
    assert.doesNotMatch(fs.readFileSync('.github/workflows/' + name + '.yml', 'utf8'), /check-publication-health\.mjs --daily/);
  }
});
test('transient readback reset retries only the failed route and stops after three attempts', async () => {
  for (const permanent of [false, true]) {
    const fetchPage = mockFetch();
    let calls = 0;
    const fetchImpl = async (url, options) => {
      if (new URL(url).pathname === '/growth10/' && (++calls === 1 || permanent)) {
        throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
      }
      return fetchPage(url, options);
    };
    if (permanent) await assert.rejects(check({ fetchImpl }), /fetch failed/);
    else assert.equal((await check({ fetchImpl })).status, 'publication_health_passed');
    assert.equal(calls, permanent ? 3 : 2);
  }
});

test('current aliases and both variants must agree with the canonical record and dates', async () => {
  const manifest = variants(source);
  for (const [route, body] of [
    ['/api/current-record', { ...manifest.record, verification_date: '2000-01-01' }],
    ['/api/variants', { ...manifest, observed_at: null }],
    ['/api/variants/', { ...manifest, canonical: '/another.json' }],
    ['/api/variants/', { ...manifest, aliases: ['/api/current-record'] }],
    ['/api/variants', { ...manifest, record: { ...manifest.record, observed_timezone: 'UTC' } }],
  ]) await assert.rejects(check({ fetchImpl: mockFetch(source, new Map([[route, JSON.stringify(body)]])) }), /alias_mismatch/);
});

test('same-origin slash redirect preserves the health token even when Location replaces the query', async () => {
  const page = mockFetch();
  let token, redirected;
  await check({ fetchImpl: async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === '/api/current-record') {
      token = searchParams.get('publication_health');
      return new Response(null, { status: 301, headers: { Location: '/api/current-record/?slash=1' } });
    }
    if (searchParams.has('slash')) redirected = searchParams.get('publication_health');
    return page(url, init);
  } });
  assert.ok(token);
  assert.equal(redirected, token);
});
