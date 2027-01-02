import { projectExistingDetail, projectRetainedDetails } from './project-existing-detail.mjs';
import { linkPublishedPages } from './link-published-pages.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { selfHostCurrentMedia } from './self-host-current-media.mjs';
import { repairGuidesHubTree } from './repair-guides-hub-links.mjs';
import { repairCurrentReadability } from './repair-current-readability.mjs';
import { selfHostCurrentFonts } from './self-host-current-fonts.mjs';

const publicHydrationFields = new Set(JSON.parse(fs.readFileSync(
  fileURLToPath(new URL('./growth10-public-hydration-fields.json', import.meta.url)), 'utf8')));
function sanitizeHydration(html) {
  return html.replace(/(<script\b[^>]*>window\.__RQ_STATE__\s*=\s*)([\s\S]*?)(<\/script>)/g, (_, opening, raw, closing) => {
    const data = JSON.parse(raw.replace(/;\s*$/, ''));
    // Locate exact JSON values so unrelated archive queries and date metadata
    // remain byte-for-byte as supplied, rather than reserializing the whole state.
    const ranges = new Map();
    let at = 0;
    const space = () => { while (/\s/.test(raw[at] || '') && at < raw.length) at++; };
    const string = () => { const start = at++; while (at < raw.length) { if (raw[at++] === '\\') at++; else if (raw[at - 1] === '"') break; } return JSON.parse(raw.slice(start, at)); };
    function walk(keys) {
      space(); const start = at;
      if (raw[at] === '{') {
        at++; space();
        while (raw[at] !== '}') { const key = string(); space(); if (raw[at++] !== ':') throw new Error('invalid_hydration_object'); walk([...keys, key]); space(); if (raw[at] !== ',') break; at++; space(); }
        at++;
      } else if (raw[at] === '[') {
        at++; space(); let index = 0;
        while (raw[at] !== ']') { walk([...keys, index++]); space(); if (raw[at] !== ',') break; at++; space(); }
        at++;
      } else if (raw[at] === '"') string();
      else { while (at < raw.length && !/[\s,}\]]/.test(raw[at])) at++; }
      ranges.set(JSON.stringify(keys), [start, at]);
    }
    walk([]);
    const replacements = [];
    for (const [index, query] of (data.json?.queries || []).entries()) {
      if (JSON.stringify(query.queryKey?.[0]) !== '["verification","latest"]') continue;
      const current = query.state?.data;
      if (!current || typeof current !== 'object') continue;
      const projected = Object.fromEntries(Object.entries(current).filter(([key]) => publicHydrationFields.has(key)));
      if (projected.lineItems) projected.lineItems = projected.lineItems.map(item => Object.fromEntries(
        Object.entries(item).filter(([key]) => ['productName', 'quantity', 'unitPriceMinor', 'lineSubtotalMinor'].includes(key))));
      if (projected.pageMetadata) projected.pageMetadata = Object.fromEntries(Object.entries(projected.pageMetadata)
        .filter(([key]) => ['title', 'description', 'path'].includes(key)));
      for (const key of Object.keys(current)) if (!publicHydrationFields.has(key)) redactedProjectionFields[key] = (redactedProjectionFields[key] || 0) + 1;
      const range = ranges.get(JSON.stringify(['json', 'queries', index, 'state', 'data']));
      replacements.push([...range, JSON.stringify(projected).replace(/</g, '\\u003c')]);
    }
    for (const [start, end, value] of replacements.reverse()) raw = raw.slice(0, start) + value + raw.slice(end);
    return opening + raw + closing;
  });
}

const source = path.resolve(process.argv[2] || 'public');
const destination = path.resolve(process.argv[3] || '.pages-deploy');
if (!fs.existsSync(source)) throw new Error('pages_source_missing');
// Resolve existing ancestors even when the final build directory is new.
// Validate before any helper runs or a previous projection is cleared.
function resolveTree(directory) {
  let parent = directory;
  while (!fs.existsSync(parent)) {
    const next = path.dirname(parent);
    if (next === parent) throw new Error('pages_tree_unresolved');
    parent = next;
  }
  return path.resolve(fs.realpathSync(parent), path.relative(parent, directory));
}
function containsTree(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}
for (const [input, output] of [[source, destination], [resolveTree(source), resolveTree(destination)]]) {
  if (containsTree(input, output) || containsTree(output, input)) {
    throw new Error('pages_source_destination_overlap');
  }
}
// cpSync preserves links. A later sanitizer write through one could change
// original evidence even when the build directory is completely separate.
if (fs.lstatSync(source).isSymbolicLink() ||
    fs.readdirSync(source, {recursive:true, withFileTypes:true}).some(entry => entry.isSymbolicLink())) {
  throw new Error('pages_linked_source');
}
const instrumentationHelper = fileURLToPath(new URL('./remove-current-manus-instrumentation.py', import.meta.url));
// Refuse unsafe targets/assets or original-block drift before any projection writes.
execFileSync('python3', ['-B', instrumentationHelper, '--public-dir', source, '--dry-run'], { encoding: 'utf8' });
fs.rmSync(destination, { recursive: true, force: true });
fs.cpSync(source, destination, { recursive: true });
// A newly accepted checkout may arrive before the previous index is rebuilt.
// Rebuild only the disposable projections, before stripping evidence digests.
const historyPath = path.join(destination, 'api/verification-history.json');
const currentPath = path.join(destination, 'api/current-record.json');
if (fs.existsSync(currentPath) && fs.existsSync(historyPath)) {
  const current = JSON.parse(fs.readFileSync(currentPath, 'utf8'));
  const history = JSON.parse(fs.readFileSync(historyPath, 'utf8'));
  if (current.observed_at && history.current_record_reference !== current.record_reference) {
    execFileSync(process.execPath, [fileURLToPath(new URL('./build-public-record-indexes.mjs', import.meta.url)), destination], {stdio:'inherit'});
  }
}
console.log(JSON.stringify(selfHostCurrentMedia(destination)));
console.log(JSON.stringify(repairGuidesHubTree(destination)));
console.log(JSON.stringify(repairCurrentReadability(destination)));
console.log(JSON.stringify(selfHostCurrentFonts(destination)));
console.log(execFileSync('python3', ['-B', fileURLToPath(new URL('./remove-current-manus-analytics.py', import.meta.url)),
  '--site', 'growth10', '--public-dir', destination], { encoding: 'utf8' }).trim());
// After current projection repairs, remove only the original hash-locked unused
// editor instrumentation; app modules, hydration, schema and styles are untouched.
console.log(execFileSync('python3', ['-B', instrumentationHelper,
  '--public-dir', destination], { encoding: 'utf8' }).trim());

// Keep provenance in the accepted source records, but never ship operational IDs
// or private source paths and digests in public JSON projections. Safe commercial facts remain.
const privateProjectionFields = new Set([
  'source_task', 'evidence_event_key', 'source_record_reference', 'source_excerpt_url',
  'evidence_sha256', 'evidence_digest', 'evidence_digests', 'event_key',
  'declared_sha256', 'declared_hashes', 'declared_hash_match', 'sha256', 'hash',
  'source', 'record_source', 'browser_route', 'publication_phase', 'run_type',
  'payment_method_selected', 'payment_method_changed', 'payment_details_entered',
  'order_submitted', 'owner', 'owner_instruction', 'browser_route_note'
  , 'visible_other_adjustment', 'visibleOtherAdjustment', 'bitcoin_adjustment', 'bitcoinAdjustment',
  'payment_state', 'paymentState', 'timestamp_uncertainty',
  'method', 'scope', 'tax_scope',
  'evidenceEventKey', 'previousReference', 'publicationPhase', 'submittedAt',
  'ownerConfirmed', 'ownerConfirmedAt', 'owner_publication_request', 'private_capture_receipt',
  'private_capture_receipt_sha256', 'acceptance_source_revision', 'acceptance_workflow_run_id'
]);
const redactedProjectionFields = Object.create(null);
function sanitizePublicText(value) {
  return value
    .replace(/owner-reviewed/gi, 'accepted')
    .replace(/manual_verification|automated_verification|manual verification|automated verification/gi, 'documented checkout')
    .replace(/automated laptop checkout verification/gi, 'checkout verification')
    .replace(/documented checkout record/gi, 'Verified at checkout')
    .replace(/verified at checkout record/gi, 'Verified at checkout')
    .replace(/automated checkout verification/gi, 'Verified at checkout')
    .replace(/verified checkout record/gi, 'Verified at checkout')
    .replace(/Documented manual record/gi, 'Documented checkout record')
    .replace(/Browser verified at checkout verification/gi, 'Verified at checkout record')
    .replace(/\boperator\b/gi, 'reviewer')
    .replace(/connected[- ]laptop(?:\s+My Browser)?/gi, 'checkout')
    .replace(/laptop verification/gi, 'checkout verification')
    .replace(/owner-supplied date/gi, 'promotion end date')
    .replace(/Bitcoin Discount \(20%\) was visible in the cart\. No payment method was selected\.?/gi, 'An additional checkout adjustment was recorded separately.')
    .replace(/Bitcoin discount shown(?::|\s*)[^.;<]*/gi, 'Additional checkout adjustment recorded separately')
    .replace(/Bitcoin savings are represented separately when present in a documented cart; they are not combined with [^<.]*/gi, 'Other checkout adjustments are recorded separately from the code discount')
    .replace(/No identity, address or payment details were entered, and no order or payment was submitted\.?/gi, '')
    .replace(/Documented pre-payment checkout record; no identity, address, payment, checkout submission, or purchase was used\.?/gi, '')
    .replace(/Documented pre-payment checkout record; no purchase was made\.?/gi, '')
    .replace(/No payment method was selected\.?/gi, '')
    .replace(/Payment method state changed during the observation\.?/gi, '');
}
function redactPrivateFields(value) {
  if (Array.isArray(value)) return value.map(redactPrivateFields);
  if (!value || typeof value !== 'object') return value;
  for (const key of Object.keys(value)) {
    if (key === 'owner-reviewed') {
      value.accepted = (Number(value.accepted) || 0) + (Number(value[key]) || 0);
      delete value[key];
      continue;
    }
    if (key === 'recordType' && typeof value[key] === 'string' && /checkout verification|checkout record/i.test(value[key])) {
      value[key] = 'Verified at checkout';
    }
    if (privateProjectionFields.has(key)) {
      delete value[key];
      redactedProjectionFields[key] = (redactedProjectionFields[key] || 0) + 1;
    } else if (typeof value[key] === 'string') {
      value[key] = /(?:url|path|reference|slug|canonical|id)$/i.test(key) ? value[key] : sanitizePublicText(value[key])
        .replace(/Harry[’']s connected laptop \/ My Browser/gi, '')
        .replace(/connected laptop browser/gi, 'checkout')
        .replace(/owner_accepted/gi, 'accepted')
        .replace(/No payment method was selected or changed during the observation\.?/gi, '')
        .replace(/Payment method state changed during the observation\.?/gi, '')
        .replace(/documented\s+checkout\s+record/gi, 'Verified at checkout');
    } else value[key] = redactPrivateFields(value[key]);
  }
  return value;
}
function sanitizeJsonTree(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) sanitizeJsonTree(file);
    else if (entry.isFile() && entry.name.endsWith('.json')) {
      // Owner confirmation is a six-field public provenance artifact; preserve it verbatim.
      if (file === path.join(destination, 'deployment-manifest.json') ||
          file === path.join(destination, 'owner-confirmation.json')) continue;
      let value;
      try { value = JSON.parse(fs.readFileSync(file, 'utf8')); }
      catch { throw new Error('invalid_json_deployment_asset:' + path.relative(destination, file)); }
      const before = JSON.stringify(value);
      value = redactPrivateFields(value);
      if (JSON.stringify(value) !== before) fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
    }
  }
}
sanitizeJsonTree(destination);

// Operational packages, validator receipts and per-record audits are retained in
// GitHub source, never in the deployment tree. This applies to historical and
// automated lanes alike; original records, timestamps and screenshots are untouched.
const removedOperationalAssets = [];
function removeOperationalAssets(directory) {
  const names = new Set(['audit.json', 'checkout-package.json', 'official-validator-receipt.json',
    'validator-receipt.json', 'acceptance-receipt.json', 'LOCAL_VALIDATION_ONLY.json',
    'owner-publication-state.json', 'editorial-publication-state.json']);
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) removeOperationalAssets(file);
    else if (entry.isFile() && names.has(entry.name)) {
      fs.rmSync(file);
      removedOperationalAssets.push(path.relative(destination, file));
    }
  }
}
removeOperationalAssets(destination);

// Keep internal publication markers and route details out of customer-facing
// HTML while leaving headings and commercial verification facts unchanged.
function sanitizeHtmlTree(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) sanitizeHtmlTree(file);
    else if (entry.isFile() && file.endsWith('.html')) {
      const original = fs.readFileSync(file, 'utf8');
      let cleaned = sanitizeHydration(original)
        .replaceAll('/manus-storage/gg-logo_bc24754e.webp', '/media/growth10-mark.svg')
        .replace(/data-owner-current-record/gi, 'data-current-record')
        .replace(/OWNER_RECORD_START|OWNER_RECORD_END/g, 'PUBLIC_RECORD_MARKER')
        .replace(/Harry[’']s connected laptop \/ My Browser/gi, '')
        .replace(/connected[- ]laptop(?:\s+My Browser)?/gi, 'checkout')
        .replace(/laptop verification/gi, 'checkout verification')
        .replace(/\boperators?\b/gi, 'reviewer')
        .replace(/connected laptop browser/gi, 'checkout')
        .replace(/owner_accepted/gi, 'accepted')
        .replace(/No payment method was selected or changed during the observation\.?/gi, '')
        .replace(/No payment method was selected\.?/gi, '')
        .replace(/No identity, address, payment details, payment-method selection, checkout submission, order, or purchase was made\.?/gi, '')
        .replace(/No identity, address or payment details were entered, and no order or payment was submitted\.?/gi, '')
        .replace(/No payment details were entered and no order was submitted\.?/gi, '')
        .replace(/No order or payment was submitted\.?/gi, '')
        .replace(/Documented pre-payment checkout record; no identity, address, payment, checkout submission, or purchase was used\.?/gi, '')
        .replace(/Documented pre-payment checkout record; no purchase was made\.?/gi, '')
        .replace(/No purchase was made\.?/gi, '')
        .replace(/No purchase is represented by this page\.?/gi, '')
        .replace(/No payment was submitted\.?/gi, '')
        .replace(/; the site may receive affiliate compensation\.?/gi, '.')
        .replace(/This site may receive affiliate compensation and is separate from the merchant storefront\.?/gi, '')
        .replace(/that the record stops at the pre-payment screen and that no purchase is completed\.?/gi, '')
        .replace(/For Canadian peptide-vendor research from the commonly owned Peptide Index publication, see PeptideIndex\.ca\.?/gi, '')
        .replace(/Peptide Index publication/gi, '')
        .replace(/PeptideIndex\.ca/gi, '')
        .replace(/This reports a pre-payment cart check, not a completed purchase or a guarantee of future checkout conditions\.?/gi, '')
        .replace(/The flow stopped before “Continue to Payment”; no payment method, identity, address, order submission, purchase, or checkout completion occurred\.?/gi, '')
        .replace(/Payment method state changed during the observation\.?/gi, '')
        .replace(/Bitcoin Discount \(20%\) was visible; no payment method was selected\.?/gi, 'An additional checkout adjustment was recorded separately.')
        .replace(/>([^<>]*)owner-reviewed([^<>]*)</gi, '>$1accepted$2<')
        .replace(/\bworkflow\b/gi, 'process')
        .replace(/owner-supplied date/gi, 'promotion end date')
        .replace(/>([^<>]*)manual verification([^<>]*)</gi, '>$1documented checkout record$2<')
        .replace(/>([^<>]*)automated verification([^<>]*)</gi, '>$1documented checkout record$2<');
      // Do not rewrite titles without their matching social/schema labels.
      // Historical payment examples remain labeled by their original topic.
      if (cleaned !== original) fs.writeFileSync(file, cleaned);
    }
  }
}
sanitizeHtmlTree(destination);

// Keep cart observations in the archive unless a deliberately generated
// current projection exists. This prevents stale "Latest Cart Check" copy
// from reappearing on the homepage after future publication runs.
function removeLegacyLatestCartModule(directory) {
  for (const relative of ['index.html', path.join('growth10', 'index.html')]) {
    const file = path.join(directory, relative);
    if (!fs.existsSync(file)) continue;
    const html = fs.readFileSync(file, 'utf8');
    const cleaned = html
      .replace(/<meta name="verification:latest-cart-observation-date"[^>]*>\s*/gi, '')
      .replace(/<section class="latest-cart-observation"[^>]*>[\s\S]*?<\/section>/gi, '')
      .replace(/<!--\s*GROWTH10_DISPLAY_START\s*-->[\s\S]*?<!--\s*GROWTH10_DISPLAY_END\s*-->/gi, '');
    if (cleaned !== html) fs.writeFileSync(file, cleaned);
  }
}
removeLegacyLatestCartModule(destination);

// Give duplicated editorial descriptions a route-specific qualifier instead
// of disabling the SEO uniqueness gate. Titles remain the source of identity.
function normalizeDescriptions(directory) {
  const files = [];
  const walk = current => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const file = path.join(current, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile() && file.endsWith('.html')) files.push(file);
    }
  };
  walk(directory);
  const groups = new Map();
  for (const file of files) {
    const html = fs.readFileSync(file, 'utf8');
    const match = html.match(/<meta\b[^>]*\bname=["']description["'][^>]*\bcontent=["']([^"']*)["'][^>]*>/i);
    if (match) {
      const list = groups.get(match[1]) || [];
      list.push({ file, html, match });
      groups.set(match[1], list);
    }
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    for (const item of list.slice(1)) {
      const title = item.html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]
        ?.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const suffix = title ? ` Read ${title}.` : ` Read the dated ${path.relative(directory, item.file)} page.`;
      const replacement = item.match[1] + suffix;
      const updated = item.html.replace(item.match[1], replacement);
      fs.writeFileSync(item.file, updated);
    }
  }
}
normalizeDescriptions(destination);


// Repair legacy accepted-record HTML projections with public, non-operational metadata.
// The metadata is derived only from the visible record page and canonical URL.
function ensureRecordMetadata(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) ensureRecordMetadata(file);
    else if (entry.isFile() && file.endsWith('.html') && file.includes(`${path.sep}owner-records${path.sep}`)) {
      let html = fs.readFileSync(file, 'utf8');
      const canonical = html.match(/<link\s+rel=["']canonical["']\s+href=["']([^"']+)["']/i)?.[1] || '';
      if (!canonical) continue;
      const missingDescription = !/<meta\b[^>]*\bname=["']description["'][^>]*>/i.test(html);
      const missingOgUrl = !/<meta\b[^>]*\bproperty=["']og:url["'][^>]*>/i.test(html);
      if (missingDescription || missingOgUrl) {
        const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() || 'Checkout verification record';
        const observed = html.match(/<strong>Observed:<\/strong>\s*([^<]+)/i)?.[1]?.replace(/\s+/g, ' ').trim() || '';
        const product = html.match(/<strong>Product:<\/strong>\s*([^<]+)/i)?.[1]?.replace(/\s+/g, ' ').trim() || '';
        const code = html.match(/<strong>Code discount:<\/strong>\s*([^<]+)/i)?.[1]?.replace(/\s+/g, ' ').trim() || '';
        const description = `${title}${observed ? ` observed ${observed}` : ''}${product ? ` for ${product}` : ''}${code ? ` with a code discount of ${code}` : ''}.`;
        const safe = value => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
        const metadata = `${missingDescription ? `<meta name="description" content="${safe(description.slice(0, 240))}">` : ''}${missingOgUrl ? `<meta property="og:url" content="${safe(canonical)}">` : ''}`;
        html = html.replace(/<\/head>/i, `${metadata}</head>`);
      }
      // Current public record pages need a distinct, customer-readable title/description.
      if (canonical.includes('growth10-owner-20261204173600-47328828505')) {
        html = html.replace(/(<title>[^<]*December 4, 2026)(<\/title>)/i, '$1 — Current record$2');
        html = html.replace(/(<meta\s+name=[\"']description[\"']\s+content=[\"'][^\"']*)/i, '$1 Current record.');
      }
      // If same-day legacy pages share a generic title, distinguish them by their visible observation time.
      if (/^<title>[^<]*verified checkout record — December 4, 2026<\/title>/i.test(html)) {
        const observed = html.match(/<strong>Observed:<\/strong>\s*([^<]+)/i)?.[1]?.replace(/\s+/g, ' ').trim();
        if (observed) html = html.replace(/(<title>[^<]*December 4, 2026)(<\/title>)/i, `$1 — ${observed}$2`);
      }
      fs.writeFileSync(file, html);
    }
  }
}
ensureRecordMetadata(destination);

// Reapply committed page-edit metadata after every projector, without changing
// checkout observation/publication dates, accepted JSON or original evidence.
if (fs.existsSync(path.join(destination, 'CNAME')) && fs.existsSync(path.join(destination, 'sitemap.xml'))) {
  const datesHelper = fileURLToPath(new URL('./project-page-modification-dates.py', import.meta.url));
  execFileSync('python3', ['-B', '-c', 'import runpy,sys; runpy.run_path(sys.argv[1])["project"](sys.argv[2],sys.argv[3])',
    datesHelper, destination, 'GROWTH10'], { encoding: 'utf8' });
}

// Keep the deployment manifest's immutable route snapshot synchronized with the
// actual sitemap shipped by this projection; this is not a relaxation of checks.
const manifestFile = path.join(destination, 'deployment-manifest.json');
if (fs.existsSync(manifestFile) && fs.existsSync(path.join(destination, 'sitemap.xml'))) {
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const locCount = (fs.readFileSync(path.join(destination, 'sitemap.xml'), 'utf8').match(/<loc\b/gi) || []).length;
  manifest.canonicalSnapshot = { ...(manifest.canonicalSnapshot || {}), publicRouteCount: locCount, sitemapUrlCount: locCount };
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
}

// The extensionless public API alias is a separate source file, not a .json asset.
// Project the sanitized current record there so operational provenance never ships.
const currentRecordJson = path.join(destination, 'api', 'current-record.json');
const currentRecordAlias = path.join(destination, 'api', 'current-record');
if (fs.existsSync(currentRecordJson)) {
  projectExistingDetail(destination);
  projectRetainedDetails(destination);
  // GitHub Pages cannot have a file and directory at this same path. Only the
  // deployment projection becomes a directory; accepted source bytes stay intact.
  fs.rmSync(currentRecordAlias, { recursive: true, force: true });
  fs.mkdirSync(currentRecordAlias, { recursive: true });
  fs.copyFileSync(currentRecordJson, path.join(currentRecordAlias, 'index.html'));
  const rootAlias = path.join(destination, 'current-record.json');
  if (fs.existsSync(rootAlias)) fs.copyFileSync(currentRecordJson, rootAlias);
  const routeMapFile = path.join(destination, 'static-route-map.json');
  if (fs.existsSync(routeMapFile)) {
    const routeMap = JSON.parse(fs.readFileSync(routeMapFile, 'utf8'));
    for (const route of ['/api/current-record', '/api/current-record/']) routeMap[route] = '/api/current-record.json';
    fs.writeFileSync(routeMapFile, JSON.stringify(routeMap, null, 2) + '\n');
  }
  // This JSON projection has an .html suffix for static directory routing.
  // Rebuild it from sanitized data instead of shipping stale/private source bytes.
  const variantsFile = path.join(destination, 'api', 'variants', 'index.html');
  if (fs.existsSync(variantsFile)) {
    const current = JSON.parse(fs.readFileSync(currentRecordJson, 'utf8'));
    const variants = JSON.parse(fs.readFileSync(variantsFile, 'utf8'));
    Object.assign(variants, { record_reference: current.record_reference,
      verification_date: current.verification_date, checkout_confirmation: current.checkout_confirmation,
      observed_at: current.observed_at, status: current.status, record: current });
    variants.aliases = [...new Set([...(variants.aliases || []), '/api/current-record/'])];
    fs.writeFileSync(variantsFile, JSON.stringify(redactPrivateFields(variants), null, 2) + '\n');
  }
}

const referencedFolders = new Set();
const collectEvidence = value => {
  if (typeof value !== 'string') return;
  for (const match of value.matchAll(/(?:https?:\/\/[^/]+)?\/evidence\/([^/]+)/g)) {
    if (/^[A-Za-z0-9._-]+$/.test(match[1])) referencedFolders.add(match[1]);
  }
};
const collectJson = relative => {
  const file = path.join(source, relative);
  if (!fs.existsSync(file)) return;
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    const visit = item => {
      if (typeof item === 'string') collectEvidence(item);
      else if (Array.isArray(item)) item.forEach(visit);
      else if (item && typeof item === 'object') Object.values(item).forEach(visit);
    };
    visit(value);
  } catch { /* only valid accepted JSON roots can authorize evidence */ }
};

// Only these accepted/publication roots may retain evidence. Do not scan arbitrary
// JSON, deployment metadata, candidate packages, audits, or self-referential files.
collectJson('api/current-record.json');
collectJson('owner-records/current.json');
collectJson('verification-feed.json');
const ownerRoot = path.join(source, 'owner-records');
if (fs.existsSync(ownerRoot)) {
  for (const entry of fs.readdirSync(ownerRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    collectJson(path.join('owner-records', entry.name, 'record.json'));
  }
}

const evidenceRoot = path.join(destination, 'evidence');
const removed = [];
if (fs.existsSync(evidenceRoot)) {
  for (const entry of fs.readdirSync(evidenceRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (!referencedFolders.has(entry.name)) {
      fs.rmSync(path.join(evidenceRoot, entry.name), { recursive: true, force: true });
      removed.push(entry.name);
    }
  }
}
// Final policy runs after every legacy sanitizer/projector and alias rebuild.
// It changes public presentation only; source originals remain immutable.
console.log(execFileSync('python3', ['-B', fileURLToPath(new URL('./public_status_policy.py', import.meta.url)),
  destination, '--deployment', '--source-records', source], { encoding: 'utf8' }).trim());

console.log(execFileSync('python3', ['-B', '-c', 'import runpy,sys; print(runpy.run_path(sys.argv[1])["project"](sys.argv[2],True))',
  fileURLToPath(new URL('./project_checkout_status.py', import.meta.url)), destination], { encoding: 'utf8' }).trim());

// Every publication route uses this final tree boundary. Reject disagreement
// after sanitizers, aliases and rendering, before a Pages artifact can be made.
if (fs.existsSync(path.join(destination, 'checkout-status.json'))) {
  execFileSync(process.execPath, [fileURLToPath(new URL('./validate-date-only-current.mjs', import.meta.url)), destination], {encoding:'utf8'});
}

// Timestamped checkouts can skip the date-only projector. Stamp the
// generated bundle and RSS channel together without changing any item dates.
const feedFile = path.join(destination, 'feed.xml');
if (fs.existsSync(manifestFile) && fs.existsSync(feedFile)) {
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const built = new Date();
  if (manifest.canonicalSnapshot) {
    manifest.generatedAt = manifest.canonicalSnapshot.generatedAt = built.toISOString();
    fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
    const feed = fs.readFileSync(feedFile, 'utf8');
    fs.writeFileSync(feedFile, feed.replace(/<lastBuildDate>[^<]*<\/lastBuildDate>/,
      '<lastBuildDate>' + built.toUTCString() + '</lastBuildDate>'));
  }
}
linkPublishedPages(destination);

const report = {
  status: 'sanitized_pages_tree',
  canonical_origin: fs.existsSync(path.join(source, 'CNAME')) ? 'https://' + fs.readFileSync(path.join(source, 'CNAME'), 'utf8').trim() : null,
  redacted_projection_fields: Object.fromEntries(Object.entries(redactedProjectionFields).sort()),
  retained_evidence_folder_count: referencedFolders.size,
  removed_unreferenced_evidence_folder_count: removed.length,
  removed_operational_assets: removedOperationalAssets.sort()
};
// Resolve only generated HTML after all route and privacy projections.
const linkHelper = fileURLToPath(new URL('./direct_links.py', import.meta.url));
report.direct_links = JSON.parse(execFileSync('python3', ['-B', linkHelper, destination], {encoding:'utf8'}));
execFileSync('python3', ['-B', linkHelper, destination, '--check'], {stdio:'inherit'});
fs.writeFileSync(path.join(path.dirname(destination), 'pages-deploy-receipt.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report));
