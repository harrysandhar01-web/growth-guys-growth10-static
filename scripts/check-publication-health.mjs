import { isDeepStrictEqual } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { selectExistingPublication } from './select-existing-publication.mjs';

export const ORIGIN = 'https://growthguysgrowth10.ca';
const fail = why => { throw new Error('publication_health_failed:' + why); };
const requireThat = (ok, why) => { if (!ok) fail(why); };
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
export function vancouverDate(value) {
  const date = new Date(value);
  requireThat(Number.isFinite(+date), 'invalid_check_time');
  // B.C. remains UTC−07 after March 8, 2026, regardless of hosted ICU version.
  if (+date >= Date.parse('2026-03-08T10:00:00.000Z')) return new Date(+date - 7 * 3600000).toISOString().slice(0, 10);
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Vancouver', dateStyle: 'short' }).format(date);
}
export function requirePublicationStages(outcomes) {
  requireThat(outcomes && typeof outcomes === 'object' && !Array.isArray(outcomes), 'required_stage_outcomes_missing');
  for (const name of ['acceptance', 'projection', 'deployment', 'live_readback']) {
    requireThat(outcomes[name] === 'success', 'required_stage_' + name + '_' + (outcomes[name] || 'missing'));
  }
}
export function requireLiveReceipt(receipt, source, { runId, runAttempt, sourceCommit }) {
  requireThat(receipt?.publication_status === 'live_publication_confirmed', 'live_receipt_missing_or_unconfirmed');
  requireThat(receipt.site === 'GROWTH10' && receipt.canonical_origin === ORIGIN &&
    receipt.current_record_reference === source.record_reference && receipt.observed_at === source.observed_at &&
    receipt.published_at === source.published_at, 'live_receipt_record_binding_mismatch');
  requireThat(/^\d+$/.test(String(runId || '')) && String(receipt.workflow_run_id) === String(runId), 'live_receipt_run_binding_mismatch');
  requireThat(String(receipt.workflow_run_attempt) === String(runAttempt || '1'), 'live_receipt_attempt_binding_mismatch');
  requireThat(/^[a-f0-9]{40}$/i.test(sourceCommit || '') && receipt.source_commit === sourceCommit, 'live_receipt_commit_binding_mismatch');
  requireThat(receipt.primary_surface_checklist?.length > 0 && receipt.primary_surface_checklist.every(row => row.status === 'match'), 'live_receipt_surface_checks_missing');
  requireThat(receipt.exhaustive_readback?.results?.length > 0 && receipt.exhaustive_readback.results.every(row => row.status === 'match'), 'live_receipt_readbacks_missing_or_failed');
  requireThat(receipt.evidence_readback?.status === 'match' && receipt.evidence_readback.url === new URL(source.evidence_url, ORIGIN).href, 'live_receipt_original_evidence_missing');
}
const fields = ['code', 'status', 'record_reference', 'record_url', 'observed_at', 'published_at',
  'product_name', 'quantity', 'subtotal_cad', 'discount_cad', 'shipping_cad', 'currency_fee_discount_cad', 'total_cad', 'evidence_url'];
function sameRecord(actual, source, label) {
  requireThat(actual && typeof actual === 'object', label + '_missing');
  for (const field of fields) requireThat(JSON.stringify(actual[field]) === JSON.stringify(field === 'status' ? 'Verified at Checkout' : source[field]), label + '_mismatch_' + field);
}
const transientNetworkErrors = new Set(['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT']);
async function get(route, fetchImpl, token) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await readOnce(route, fetchImpl, token);
    } catch (error) {
      const retryable = transientNetworkErrors.has(error.cause?.code ?? error.code) || error.name === 'TimeoutError';
      if (!retryable || attempt >= 2) throw error;
      await new Promise(resolve => setTimeout(resolve, 500 * (2 ** attempt)));
    }
  }
}
async function readOnce(route, fetchImpl, token) {
  let url = new URL(route, ORIGIN);
  requireThat(url.origin === ORIGIN && !url.username && !url.password, 'non_site_destination_rejected');
  for (let redirects = 0; redirects <= 8; redirects++) {
    url.searchParams.set('publication_health', token);
    const response = await fetchImpl(url.href, { redirect: 'manual', headers: { 'Cache-Control': 'no-cache, no-store', Pragma: 'no-cache' }, signal: AbortSignal.timeout(15000) });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      requireThat(location, 'redirect_without_location');
      url = new URL(location, url);
      requireThat(url.origin === ORIGIN && !url.username && !url.password, 'redirect_left_site');
      continue;
    }
    requireThat(response.ok, 'live_HTTP_' + response.status + ':' + route);
    requireThat(!response.url || new URL(response.url).origin === ORIGIN, 'response_left_site');
    return Buffer.from(await response.arrayBuffer());
  }
  fail('redirect_limit');
}
/** Read-only site checks. No merchant destination, capture, acceptance write, deployment or scheduling. */
export async function checkPublicationHealth({ source, mode = 'publication', now = new Date(), fetchImpl = fetch,
  receipt, stages, runId, runAttempt, sourceCommit, historicalRecord = null }) {
  requireThat(['publication', 'daily'].includes(mode), 'unknown_mode');
  requireThat(source?.code === 'GROWTH10' && source.status === 'Verified at checkout' && source.observation_type === 'checkout' &&
    ['owner_accepted', 'published'].includes(source.publication_phase) && Number.isFinite(Date.parse(source.observed_at)) &&
    new Date(source.observed_at) <= now && /^growth10-[a-z0-9_-]+$/i.test(source.record_reference || '') &&
    source.record_url === '/owner-records/' + source.record_reference + '/' &&
    /^\/evidence\/[a-z0-9_-]+\/[a-z0-9_.-]+$/i.test(source.evidence_url || '') && /^[a-f0-9]{64}$/.test(source.evidence_sha256 || ''), 'accepted_checkout_source_missing');
  if (mode === 'publication') {
    requirePublicationStages(stages);
    requireLiveReceipt(receipt, source, { runId, runAttempt, sourceCommit });
  }
  if (mode === 'daily') requireThat(vancouverDate(source.observed_at) === vancouverDate(now), 'daily_checkout_stale:' + vancouverDate(source.observed_at) + ':expected_' + vancouverDate(now));
  const token = `${runId || 'independent'}-${crypto.randomUUID()}`;
  const aliases = ['/api/current-record', '/api/current-record/', '/current-record.json'];
  const variants = ['/api/variants', '/api/variants/'];
  const records = ['/api/current-record.json', ...aliases, '/owner-records/current.json', source.record_url + 'record.json'];
  const routes = [...records, ...variants, '/', '/growth10/', '/verification-archive/', '/verification-feed.json', '/sitemap.xml', source.evidence_url];
  const readbacks = new Map(await Promise.all(routes.map(async route => [route, await get(route, fetchImpl, token)])));
  function readJson(route) {
    try { return JSON.parse(readbacks.get(route).toString()); } catch { fail('invalid_live_JSON:' + route); }
  }
  const current = readJson('/api/current-record.json');
  for (const route of records) {
    const record = readJson(route);
    if (record.timestamp_precision === 'date' && record.status === 'Verified at Checkout') {
      const latest = receipt?.latest_checkout_status;
      requireThat(latest && JSON.stringify(record) === JSON.stringify(latest), 'latest_attestation_receipt_mismatch');
    } else sameRecord(record, source, route);
    if (aliases.includes(route)) requireThat(isDeepStrictEqual(record, current), 'alias_mismatch:' + route);
  }
  for (const route of variants) {
    const manifest = readJson(route);
    requireThat(manifest?.canonical === '/api/current-record.json' && manifest.site === source.code &&
      manifest.code === source.code && Array.isArray(manifest.aliases) &&
      [...aliases, ...variants].every(alias => manifest.aliases.includes(alias)) &&
      ['record_reference', 'observed_at', 'status'].every(field => manifest[field] === current[field]) &&
      isDeepStrictEqual(manifest.record, current), 'alias_mismatch:' + route);
  }
  for (const route of ['/', '/growth10/']) {
    const html = readbacks.get(route).toString();
    const head = html.split('</head>')[0];
    const canonical = html.match(/<link\b[^>]*\brel=["']canonical["'][^>]*>/i)?.[0]?.match(/\bhref=["']([^"']+)["']/i)?.[1];
    requireThat(canonical === ORIGIN + route && head.includes(receipt?.latest_checkout_status?.record_reference || source.record_reference), 'live_metadata_stale:' + route);
    requireThat([source.record_reference, source.product_name, source.total_cad, source.record_url].every(value => html.includes(value)), 'live_page_stale:' + route);
  }
  requireThat(readbacks.get('/verification-archive/').toString().includes(source.record_reference), 'live_archive_stale');
  let feed;
  try { feed = JSON.parse(readbacks.get('/verification-feed.json').toString()); } catch { fail('live_feed_invalid'); }
  requireThat(Array.isArray(feed.items) && feed.items.some(row => row.id === source.record_reference && row.date_published === source.observed_at), 'live_feed_stale');
  requireThat(readbacks.get('/sitemap.xml').toString().includes(ORIGIN + source.record_url), 'live_sitemap_stale');
  requireThat(hash(readbacks.get(source.evidence_url)) === source.evidence_sha256, 'live_original_evidence_hash_mismatch');
  if (historicalRecord) {
    requireThat(historicalRecord.code === 'GROWTH10' && historicalRecord.status === 'Cart observation' && historicalRecord.observation_type === 'cart' &&
      /^growth10-cart-[a-f0-9]{24}$/.test(historicalRecord.record_reference) && historicalRecord.record_url === '/owner-records/' + historicalRecord.record_reference + '/' &&
      /^\/evidence\/[a-z0-9_-]+\/[a-z0-9_.-]+$/i.test(historicalRecord.evidence_url) && /^[a-f0-9]{64}$/.test(historicalRecord.evidence_sha256), 'historical_cart_identity_missing');
    const remote = JSON.parse((await get(historicalRecord.record_url + 'record.json', fetchImpl, token)).toString());
    for (const key of ['code', 'observation_type', 'record_reference', 'record_url', 'observed_on', 'observed_at', 'observed_timezone', 'timestamp_precision', 'published_at', 'product_name', 'quantity', 'subtotal_cad', 'discount_cad', 'total_cad', 'total_is_estimated', 'shipping_display', 'evidence_url']) {
      requireThat(JSON.stringify(remote[key]) === JSON.stringify(historicalRecord[key]), 'historical_cart_mismatch_' + key);
    }
    requireThat(readbacks.get('/verification-archive/').toString().includes(historicalRecord.record_url), 'historical_cart_archive_missing');
    requireThat(hash(await get(historicalRecord.evidence_url, fetchImpl, token)) === historicalRecord.evidence_sha256, 'historical_cart_original_hash_mismatch');
  }
  return { status: 'publication_health_passed', site: 'GROWTH10', mode, current_record_reference: source.record_reference,
    observed_at: source.observed_at, vancouver_observation_date: vancouverDate(source.observed_at), vancouver_check_date: vancouverDate(now),
    daily_checkout_acceptance_claimed: mode === 'daily', historical_cart_reference: historicalRecord?.record_reference || null,
    readback_count: routes.length + (historicalRecord ? 2 : 0), checked_at: now.toISOString(), scope: 'Read-only site health; no merchant or new observation.' };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv.includes('--daily') ? 'daily' : 'publication';
  const root = path.resolve(process.env.PUBLICATION_PUBLIC_ROOT || 'public');
  selectExistingPublication(root); // independently bind accepted source/state/archive/original bytes
  const source = JSON.parse(fs.readFileSync(path.join(root, 'api/current-record.json')));
  const receiptPath = process.env.PUBLICATION_READBACK_RECEIPT || 'deployment-readback-receipt.json';
  const historicalId = process.env.HISTORICAL_ONLY === 'true' ? process.env.RECORD : null;
  if (historicalId && !/^growth10-cart-[a-f0-9]{24}$/.test(historicalId)) fail('unsafe_historical_reference');
  const result = await checkPublicationHealth({ source, mode,
    receipt: mode === 'publication' && fs.existsSync(receiptPath) ? JSON.parse(fs.readFileSync(receiptPath)) : null,
    stages: process.env.PUBLICATION_STAGE_OUTCOMES ? JSON.parse(process.env.PUBLICATION_STAGE_OUTCOMES) : null,
    runId: process.env.GITHUB_RUN_ID, runAttempt: process.env.GITHUB_RUN_ATTEMPT,
    sourceCommit: mode === 'publication' ? execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() : null,
    historicalRecord: historicalId ? JSON.parse(fs.readFileSync(path.join(root, 'owner-records', historicalId, 'record.json'))) : null });
  console.log(JSON.stringify(result));
}
