import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicRoot = path.join(repoRoot, 'public');
// A failed or retried readback must not leave an earlier success receipt usable.
fs.rmSync(path.join(repoRoot, 'deployment-readback-receipt.json'), { force: true });
const expected = JSON.parse(fs.readFileSync(path.join(publicRoot, 'api/current-record.json'), 'utf8'));
const origin = process.env.SITE_ORIGIN;
const code = process.env.SITE_CODE;
const slug = String(code || '').toLowerCase();
assertConfiguration();
assert(expected.code === code && expected.record_reference && expected.record_url, 'source identity missing');

// Build an isolated sanitized projection. This avoids exposing private source fields
// in comparisons and does not modify public/, .pages-deploy, or the working tree.
const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'growth10-live-readback-'));
const sourceRoot = path.join(temporaryRoot, 'source');
const projectionRoot = path.join(temporaryRoot, 'pages');
try {
  fs.cpSync(publicRoot, sourceRoot, { recursive: true });
  try {
    execFileSync(process.execPath, [path.join(repoRoot, 'scripts/build-public-record-indexes.mjs'), sourceRoot], { stdio: 'ignore' });
  } catch (error) {
    console.warn(JSON.stringify({ stage: 'optional_index_projection', status: 'unavailable', error: String(error.message).slice(0, 300) }));
  }
  execFileSync(process.execPath, [path.join(repoRoot, 'scripts/prepare-pages-tree.mjs'), sourceRoot, projectionRoot], { stdio: 'ignore' });
  const recordDir = expected.record_url.endsWith('/') ? expected.record_url : expected.record_url + '/';
  const failures = [];
  const results = [];
  const responseBodies = new Map();
  const runId = process.env.GITHUB_RUN_ID || 'manual';
  const addFailure = (route, variant, error) => failures.push({ route, variant, error: String(error).slice(0, 500) });

  const pageTargets = discoverDirectoryPages(projectionRoot);
  const assetTargets = discoverJsonXmlAssets(projectionRoot);
  const aliasRoutes = [
    '/api/current-record.json', '/api/current-record', '/api/current-record/', '/current-record.json',
    '/api/variants', '/api/variants/', '/owner-records/current.json',
    '/verification-feed.json', '/api/verification-feed.json', '/feed.xml', '/sitemap.xml'
  ];
  for (const route of aliasRoutes) {
    const local = resolveProjectionFile(route);
    if (!local) addFailure(route, 'alias-source', 'local sanitized alias source is missing');
    else if (!assetTargets.has(route)) assetTargets.set(route, local);
  }

  const jobs = [];
  for (const [route, file] of assetTargets) {
    for (const cacheBusted of [false, true]) jobs.push({ type: 'asset', route, file, cacheBusted });
  }
  for (const route of pageTargets) {
    const file = resolveProjectionFile(route === '/' ? '/index.html' : `${route}index.html`);
    if (!file) {
      addFailure(route, 'local-source', 'local sanitized HTML page is missing');
      continue;
    }
    const variants = route === '/' ? ['/', '/index.html'] : [route, route.slice(0, -1), `${route}index.html`];
    for (const variant of variants) {
      for (const cacheBusted of [false, true]) jobs.push({ type: 'html', route, variant, file, cacheBusted });
    }
  }

  let cursor = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (cursor < jobs.length) await performJob(jobs[cursor++]);
  }));

  runSemanticChecks(responseBodies, recordDir, expected, origin, failures);
  if (expected.evidence_url) {
    try {
      const evidenceURL = new URL(expected.evidence_url, origin);
      if (evidenceURL.origin === origin) {
        const response = await fetchSameOrigin(evidenceURL.href, false, runId);
        if (expected.evidence_sha256 && createHash('sha256').update(response.body).digest('hex') !== expected.evidence_sha256) {
          addFailure(evidenceURL.pathname, 'evidence-hash', 'evidence hash mismatch');
        }
        results.push({ route: evidenceURL.pathname, type: 'evidence', status: 'match', finalUrl: response.finalUrl });
      } else {
        results.push({ route: evidenceURL.href, type: 'evidence', status: 'external_reference_not_fetched' });
      }
    } catch (error) {
      addFailure(new URL(expected.evidence_url, origin).pathname, 'evidence', error.message);
    }
  }

  console.log(JSON.stringify({
    stage: 'exhaustive_live_readback', code,
    status: failures.length ? 'failed' : 'match',
    sanitizedJsonXmlAssets: assetTargets.size,
    directoryHtmlPages: pageTargets.size,
    attemptedReadbacks: results.length,
    failureCount: failures.length,
    failures
  }));

  if (!failures.length) {
    const baseSurfaces = ['/', `/${slug}/`, '/verification-archive/', recordDir + 'record.json', ...aliasRoutes];
    const aliasReadbacks = results.filter(result => result.type === 'asset' && aliasRoutes.includes(result.route)).map(result => ({
      url: new URL(result.route, origin).href,
      cache_busted: result.cache_busted,
      status: result.status,
      record_reference: expected.record_reference,
      observed_at: expected.observed_at
    }));
    const declaredVariants = pageTargets.map(route => ({
      route,
      status: 'match',
      variants: results.filter(result => result.type === 'html' && result.route === route).map(result => ({
        path: result.variant,
        cache_busted: result.cache_busted,
        final: result.finalUrl,
        status: result.status
      }))
    }));
    const receipt = {
      schema_version: 1,
      site: code,
      canonical_origin: origin,
      publication_status: 'live_publication_confirmed',
      latest_checkout_status: fs.existsSync(path.join(publicRoot, 'checkout-status.json')) ? JSON.parse(fs.readFileSync(path.join(publicRoot, 'checkout-status.json'))) : null,
      current_record_reference: expected.record_reference,
      observed_at: expected.observed_at,
      published_at: expected.published_at || null,
      confirmed_at: new Date().toISOString(),
      source_commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim(),
      workflow_run_id: process.env.GITHUB_RUN_ID || null,
      workflow_run_attempt: process.env.GITHUB_RUN_ATTEMPT || '1',
      deployment_url: process.env.PAGES_DEPLOY_URL || null,
      workflow_run_url: process.env.GITHUB_RUN_ID
        ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : null,
      primary_surface_checklist: baseSurfaces.map(route => ({ url: new URL(route, origin).href, record_reference: expected.record_reference, observed_at: expected.observed_at, status: 'match' })),
      api_alias_cache_readbacks: aliasReadbacks,
      declared_route_variant_readbacks: declaredVariants,
      exhaustive_readback: {
        sanitized_json_xml_asset_count: assetTargets.size,
        directory_html_page_count: pageTargets.size,
        readback_count: results.length,
        results
      },
      evidence_readback: expected.evidence_url
        ? { url: new URL(expected.evidence_url, origin).href, status: new URL(expected.evidence_url, origin).origin === origin ? 'match' : 'external_reference_not_fetched', record_reference: expected.record_reference, observed_at: expected.observed_at }
        : { url: null, status: 'not_provided', record_reference: expected.record_reference, observed_at: expected.observed_at }
    };
    fs.writeFileSync(path.join(repoRoot, 'deployment-readback-receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
    console.log(JSON.stringify({ status: 'published_and_live_confirmed', code, record_reference: expected.record_reference, observed_at: expected.observed_at, run_id: process.env.GITHUB_RUN_ID || null, confirmed_at: receipt.confirmed_at }));
  } else {
    process.exitCode = 1;
  }

  async function performJob(job) {
    const label = job.type === 'asset' ? 'asset' : job.variant;
    let lastError = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const response = await fetchSameOrigin(job.type === 'asset' ? job.route : job.variant, job.cacheBusted, `${runId}-${attempt}`);
        const local = fs.readFileSync(job.file);
        const equal = job.type === 'asset'
          ? substantiveAssetMatch(job.route, local, response.body)
          : response.body.equals(local);
        if (!equal) throw new Error(job.type === 'asset' ? 'sanitized asset content mismatch' : 'HTML content mismatch');
        results.push({ route: job.route, variant: label, type: job.type, cache_busted: job.cacheBusted, status: 'match', finalUrl: response.finalUrl });
        if (!job.cacheBusted && !responseBodies.has(job.route)) responseBodies.set(job.route, response.body);
        lastError = null;
        break;
      } catch (error) {
        lastError = error;
        if (attempt < 3) await new Promise(resolve => setTimeout(resolve, attempt * 500));
      }
    }
    if (lastError) {
      const detail = `${lastError.message}${lastError.status ? ` (HTTP ${lastError.status})` : ''}`;
      addFailure(job.route, `${label}${job.cacheBusted ? '?cache-busted' : ''}`, detail);
      results.push({ route: job.route, variant: label, type: job.type, cache_busted: job.cacheBusted, status: 'failed', error: detail });
    }
  }
} finally {
  fs.rmSync(temporaryRoot, { recursive: true, force: true });
}

function assertConfiguration() {
  if (!['VIP10', 'GROWTH10'].includes(code) || origin !== `https://growthguys${slug}.ca`) throw new Error('site configuration mismatch');
}

async function fetchSameOrigin(pathOrUrl, cacheBusted, token) {
  let current = new URL(pathOrUrl, origin);
  if (current.origin !== origin) throw new Error('unexpected destination origin');
  if (cacheBusted) current.searchParams.set('readback', token);
  for (let redirects = 0; redirects <= 8; redirects++) {
    const response = await fetch(current, {
      redirect: 'manual',
      headers: cacheBusted ? { 'Cache-Control': 'no-cache, no-store', Pragma: 'no-cache' } : {},
      signal: AbortSignal.timeout(15000)
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) throw Object.assign(new Error(`redirect without Location (HTTP ${response.status})`), { status: response.status });
      const next = new URL(location, current);
      if (next.origin !== origin) throw new Error('redirect left canonical origin');
      current = next;
      continue;
    }
    if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
    if (new URL(response.url).origin !== origin) throw new Error('final response left canonical origin');
    return { body: Buffer.from(await response.arrayBuffer()), finalUrl: response.url, status: response.status };
  }
  throw new Error('redirect limit exceeded');
}

function discoverDirectoryPages(root) {
  const targets = new Set(['/']);
  const walk = (directory, relative = '') => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const child = path.join(directory, entry.name);
      const rel = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(child, rel);
      else if (entry.isFile() && entry.name === 'index.html' && relative) targets.add(`/${relative.split('/').map(encodeURIComponent).join('/')}/`);
    }
  };
  walk(root);
  return [...targets].sort();
}

function discoverJsonXmlAssets(root) {
  const assets = new Map();
  const walk = (directory, relative = '') => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const child = path.join(directory, entry.name);
      const rel = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(child, rel);
      else if (entry.isFile() && /\.(?:json|xml)$/i.test(entry.name)) assets.set(`/${rel.split('/').map(encodeURIComponent).join('/')}`, child);
    }
  };
  walk(root);
  return assets;
}

function resolveProjectionFile(route) {
  let decoded;
  try { decoded = decodeURIComponent(new URL(route, origin).pathname); } catch { return null; }
  const projectionPath = /^\/api\/current-record\/?$/.test(decoded) ? '/api/current-record.json'
    : /^\/api\/variants\/?$/.test(decoded) ? '/api/variants/index.html' : decoded;
  const normalized = path.resolve(projectionRoot, `.${projectionPath}`);
  if (!normalized.startsWith(`${projectionRoot}${path.sep}`) && normalized !== path.join(projectionRoot, 'index.html')) return null;
  return fs.existsSync(normalized) && fs.statSync(normalized).isFile() ? normalized : null;
}

function substantiveAssetMatch(route, local, remote) {
  const extension = path.extname(route.split('?')[0]).toLowerCase();
  if (extension === '.json' || /^\/api\/(?:current-record|variants)\/?$/.test(route)) {
    try { return stableJson(JSON.parse(local.toString('utf8'))) === stableJson(JSON.parse(remote.toString('utf8'))); }
    catch { return false; }
  }
  if (extension === '.xml') return normalizeXml(local.toString('utf8')) === normalizeXml(remote.toString('utf8'));
  return local.equals(remote);
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

function normalizeXml(value) { return value.replace(/^\uFEFF/, '').replace(/>\s+</g, '><').trim(); }

function runSemanticChecks(bodies, recordDir, expected, origin, failures) {
  const check = (ok, route, name) => { if (!ok) failures.push({ route, variant: 'semantic', error: name }); };
  const html = route => bodies.get(route)?.toString('utf8') || '';
  const json = route => { try { return JSON.parse(bodies.get(route)?.toString('utf8') || 'null'); } catch { return null; } };
  const attestation = fs.existsSync(path.join(publicRoot, 'checkout-status.json')) ? JSON.parse(fs.readFileSync(path.join(publicRoot, 'checkout-status.json'))) : null;
  const dateOnly = attestation?.timestamp_precision === 'date' && !attestation.observed_at;
  const current = dateOnly ? json('/api/commercial-record.json') : json('/api/current-record.json');
  if (attestation && !dateOnly) {
    const live = json('/checkout-status.json');
    check(stableJson(live) === stableJson({...current,status:'Verified at Checkout'}), '/checkout-status.json', 'commercial checkout status mismatch');
  }
  if (dateOnly) { const live = json('/api/current-record.json'); check(stableJson(live) === stableJson(attestation), '/api/current-record.json', 'latest attestation mismatch'); }
  const record = json(`${recordDir}record.json`);
  const feed = json('/verification-feed.json');
  for (const [route, value] of [['/api/current-record.json', current], [`${recordDir}record.json`, record], ['/verification-feed.json', feed]]) {
    check(Boolean(value), route, 'JSON projection missing or invalid');
  }
  const privateFields = [
    'source_task', 'evidence_event_key', 'source_record_reference', 'source_excerpt_url',
    'evidence_sha256', 'evidence_digest', 'evidence_digests', 'event_key',
    'declared_sha256', 'declared_hashes', 'declared_hash_match', 'sha256', 'hash', 'source', 'record_source'
  ];
  for (const [route, projection] of [['/api/current-record.json', current], [`${recordDir}record.json`, record]]) {
    if (!projection) continue;
    for (const field of privateFields) check(!Object.hasOwn(projection, field), route, `private projection field exposed: ${field}`);
    for (const field of ['code', 'record_reference', 'observed_at', 'observed_timezone', 'verification_date', 'product_name', 'quantity', 'subtotal_cad', 'discount_cad', 'shipping_cad', 'bitcoin_adjustment_cad', 'currency_fee_discount_cad', 'payment_method', 'total_cad', 'evidence_url']) {
      check(projection[field] === expected[field], route, `record field mismatch: ${field}`);
    }
  }
  const home = html('/');
  const archive = html('/verification-archive/');
  check(home.includes(expected.record_reference) && home.includes(expected.product_name) && home.includes(expected.total_cad), '/', 'homepage public record projection mismatch');
  check(home.split('</head>')[0]?.includes(attestation?.record_reference || expected.record_reference) && home.includes(`${origin}/`), '/', 'homepage metadata projection mismatch');
  check(archive.includes(expected.record_reference), '/verification-archive/', 'archive is missing current record reference');
  const feedRows = feed?.records || feed?.items || [];
  check(Array.isArray(feedRows) && feedRows.some(item => (item.recordReference || item.id) === expected.record_reference), '/verification-feed.json', 'feed is missing current record');
  const sitemap = bodies.get('/sitemap.xml')?.toString('utf8') || '';
  check(Boolean(sitemap) && sitemap.includes(new URL(recordDir, origin).href), '/sitemap.xml', 'sitemap is missing current record URL');

  const canonicalPage = (route, expectedUrl) => {
    const page = html(route);
    const canonical = page.match(/<link\b[^>]*\brel=["']canonical["'][^>]*>/i)?.[0] || '';
    const href = canonical.match(/\bhref=["']([^"']+)["']/i)?.[1];
    check(href === expectedUrl, route, `canonical mismatch: ${expectedUrl}`);
    check(page.includes(expected.record_reference), route, 'stale page is missing current record reference');
  };
  canonicalPage(`/${String(process.env.SITE_CODE).toLowerCase()}/`, `${origin}/${String(process.env.SITE_CODE).toLowerCase()}/`);
  canonicalPage('/verification-archive/', `${origin}/verification-archive/`);
  canonicalPage(recordDir, new URL(recordDir, origin).href);
  canonicalPage('/', `${origin}/`);
}
