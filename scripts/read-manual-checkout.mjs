import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const requestPath = /^operations\/manual-checkout\/[A-Za-z0-9_-]+\/observation\.json$/;
const imageName = /^[A-Za-z0-9_-]+\.(?:png|jpe?g|webp)$/i;
const checkoutMinute = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})([+-]\d{2}:\d{2}|Z)$/;
const money = /^\d{1,9}\.\d{2}$/;
const zone = 'America/Toronto';
const toronto = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year:'numeric', month:'2-digit', day:'2-digit' });
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function readRegularFile(filename) {
  if (!fs.lstatSync(filename).isFile() || fs.realpathSync(filename) !== path.resolve(filename)) {
    throw new Error('manual_evidence_must_be_a_regular_repository_file');
  }
  return fs.readFileSync(filename);
}

const laptopPath = /^evidence\/[a-zA-Z0-9_-]+\/growth10-candidate-package\.json$/;
export const isLaptopCandidate = filename => laptopPath.test(filename);

const workflowRoot = 'harrysandhar01-web/growth-guys-growth10-static/.github/workflows/';
const standardOwner = workflowRoot + 'owner-manual-publish.yml@refs/heads/main';
const exactOwner = workflowRoot + 'owner-manual-publish-exact.yml@refs/heads/main';

export function isLaptopPublication(filename, env) {
  return isLaptopCandidate(filename) && env.SITE_PROFILE === 'growth10' &&
    env.PUBLICATION_MODE === 'new' && env.OBSERVATION_SCOPE === 'checkout-payment-screen' &&
    env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env.AUTOMATED_CHECKOUT_SOURCE !== 'true' &&
    [standardOwner, exactOwner].includes(env.GITHUB_WORKFLOW_REF);
}

// The laptop package's total is after the coupon,
// whereas displayed_checkout_total includes shipping and the payment discount.
export function readLaptopCheckout(filename, inputs, previous, now = new Date()) {
  const check = ok => { if (!ok) throw Error('laptop_checkout_evidence_mismatch'); };
  check(isLaptopCandidate(filename) && /^\/evidence\/[a-zA-Z0-9_-]+\/checkout\.webp$/.test(inputs.EVIDENCE_URL));
  const p = JSON.parse(readRegularFile(filename));
  check(p.schemaVersion === 1 && p.profile === 'growth10' && p.site === 'GROWTH10' &&
    p.code === p.site && p.coupon === p.code && p.status === 'candidate_evidence_retained' &&
    p.run_type === 'automated' && p.browser_route === "Harry's connected laptop / My Browser" &&
    /^growth10-[a-z0-9-]+$/.test(p.event_key) &&
    p.merchant_url === 'https://growthguys.com/checkout/' && p.currency === 'CAD' && p.quantity === 1 &&
    p.scope?.reached_checkout_payment_screen === true &&
    ['account_or_identity_entered','address_entered','payment_entered','checkout_submitted','order_placed']
      .every(field => p.scope[field] === false));
  check(Array.isArray(p.originals) && p.originals.length === 1);
  const original = p.originals[0];
  const instant = new Date(p.observed_at);
  check(original.role === 'checkout_boundary' && original.mime_type === 'image/webp' &&
    original.captured_at === p.observed_at && /^[a-f0-9]{64}$/.test(original.sha256) &&
    Number.isFinite(+instant) && instant.toISOString() === p.observed_at &&
    p.evidence_date === toronto.format(instant));
  const local = new Intl.DateTimeFormat('sv-SE', {timeZone:zone, dateStyle:'short',timeStyle:'short'}).format(instant);
  // Standard dispatch can supply just the package, public image and payment
  // fact. Never derive the observation from the dispatch clock or override it.
  const standard = inputs.GITHUB_WORKFLOW_REF === standardOwner;
  const matches = (key, expected) => inputs[key] === expected ||
    (standard && (inputs[key] === undefined || inputs[key] === ''));
  check(matches('OBSERVED_AT',p.observed_at) && matches('OBSERVED_EASTERN',local) &&
    matches('PRODUCT_NAME',p.product) && matches('CART_SUBTOTAL',p.subtotal) &&
    matches('DISCOUNT_AMOUNT',p.discount) && matches('DISPLAYED_TOTAL',p.displayed_checkout_total) &&
    typeof p.payment_method_changed === 'boolean' && inputs.PAYMENT_METHOD_CHANGED === String(p.payment_method_changed) &&
    p.payment_method === 'Interac e-Transfer' && p.bitcoin === '0.00' && matches('BITCOIN_ADJUSTMENT',p.bitcoin) &&
    !inputs.LINE_ITEMS_JSON && !inputs.PRODUCT_URL);
  if (standard) check(matches('QUANTITY',String(p.quantity)) && matches('DISPLAYED_SHIPPING',p.shipping) &&
    matches('PAYMENT_ADJUSTMENT',p.payment_adjustment) &&
    matches('PAYMENT_ADJUSTMENT_LABEL','Interac e-Transfer discount'));
  const cents = value => {
    check(typeof value === 'string' && money.test(value));
    return Math.round(Number(value)*100);
  };
  check(cents(p.subtotal)-cents(p.discount) === cents(p.total) &&
    cents(p.total)+cents(p.shipping)-cents(p.payment_adjustment) === cents(p.displayed_checkout_total));
  const image = readRegularFile('public'+inputs.EVIDENCE_URL);
  check(image.length > 20 && image.readUInt32LE(4) === image.length-8 &&
    image.toString('latin1',8,15) === 'WEBPVP8' && hash(image) === original.sha256);
  const candidate = validateObservation({
    code:p.code, image:'checkout.webp', checkout_code_applied:true, public_safe_image:true,
    run_type:p.run_type, observed_at:p.observed_at, notification_minute:p.observed_at.slice(0,16)+'Z',
    date_convention:zone, verification_date:p.evidence_date, source_image_sha256:original.sha256,
    browser_route:p.browser_route, time_source:'My Browser capture timestamp', source_task:p.event_key,
    product:p.product, quantity:p.quantity, subtotal:p.subtotal, discount:p.discount,
    shipping:p.shipping, payment_discount:p.payment_adjustment, payment_method:p.payment_method,
    total:p.displayed_checkout_total
  }, 'GROWTH10', previous, now, () => image);
  return {...candidate, payment_method_changed:p.payment_method_changed};
}

// Workflow inputs are strings at the process boundary. Keep an absent
// historical fact unknown and never overwrite a conflicting package fact.
export function paymentChangeFact(retained, supplied) {
  if (supplied === undefined) return retained;
  if (supplied !== 'true' && supplied !== 'false') throw Error('invalid_payment_change_fact');
  const changed = supplied === 'true';
  if (retained != null && retained !== changed) throw Error('conflicting_payment_change_fact');
  return changed;
}

export function readManualCheckout(filename, code, previous, now = new Date()) {
  if (!requestPath.test(filename)) throw new Error('invalid_manual_checkout_request_path');
  const request = JSON.parse(readRegularFile(filename));
  return validateObservation(request,code,previous,now,name=>readRegularFile(path.join(path.dirname(filename),name)));
}

function validateObservation(request,code,previous,now,readImage) {
  if (request.code !== code || previous.code !== code) throw new Error('manual_evidence_site_mismatch');
  if (request.checkout_code_applied !== true || request.public_safe_image !== true) {
    throw new Error('manual_checkout_requires_reviewed_checkout_evidence_safe_for_publication');
  }

  // Explicit automated provenance is opt-in; never infer it from a folder name.
  const automated = request.run_type === 'automated';
  if (request.run_type !== undefined && !['automated', 'manual', 'checkout'].includes(request.run_type)) throw new Error('invalid_explicit_checkout_run_type');
  const exactManual = request.run_type === 'manual' && request.observed_at !== undefined;
  const publicSafe = request.public_safe_provenance === true;
  if (Object.hasOwn(request, 'public_safe_provenance')) {
    const allowed = new Set(['code', 'checkout_code_applied', 'public_safe_image', 'public_safe_provenance', 'run_type', 'observed_at', 'notification_minute', 'verification_date', 'date_convention', 'public_date_convention', 'public_verification_date', 'source_image_sha256', 'image', 'product', 'quantity', 'subtotal', 'discount', 'total', 'shipping', 'payment_discount', 'payment_method', 'estimated_total', 'product_url', 'payment_adjustment_label', 'displayed_usd', 'charge_usd', 'observation_scope', 'merchant_provenance', 'timezone_note']);
    if (!publicSafe || !automated || Object.keys(request).some(key => !allowed.has(key))) throw new Error('invalid_public_safe_checkout_provenance');
  }
  if (!automated && ([request.time_source, request.browser_route, request.source_task].some(v => v !== undefined) ||
      (!exactManual && [request.observed_at, request.verification_date, request.date_convention].some(v => v !== undefined)))) throw new Error('explicit_browser_provenance_requires_automated_run_type');
  // Internal notes are never copied into the candidate or public record.
  if (request.observation_scope !== undefined && request.observation_scope !== 'checkout-payment-screen') throw new Error('invalid_checkout_scope');
  for (const key of ['merchant_provenance', 'timezone_note']) {
    if (key in request && (typeof request[key] !== 'string' || !request[key].trim() || request[key].length > 500 || /[<>\r\n]/.test(request[key]))) throw new Error('invalid_checkout_note');
  }
  const minute = checkoutMinute.exec(request.notification_minute || '');
  if (!minute) throw new Error('use_notification_minute_with_timezone_offset');
  let observed = new Date(minute[1] + ':00' + minute[2]);
  const notificationObserved = observed;
  if (exactManual) {
    observed = new Date(request.observed_at);
    if (!Number.isFinite(+observed) || observed.toISOString() !== request.observed_at ||
        !Number.isFinite(+notificationObserved) || observed < notificationObserved || observed - notificationObserved >= 60000 ||
        request.date_convention !== zone || request.verification_date !== toronto.format(observed) ||
        !/^[a-f0-9]{64}$/.test(request.source_image_sha256 || '')) throw new Error('invalid_exact_manual_observation');
  }
  if (publicSafe) {
    if (typeof request.observed_at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(request.observed_at) || request.date_convention !== zone || request.public_date_convention !== zone || typeof request.source_image_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(request.source_image_sha256)) throw new Error('invalid_public_safe_checkout_provenance');
    observed = new Date(request.observed_at);
    if (!Number.isFinite(observed.getTime()) || observed.toISOString() !== request.observed_at || request.notification_minute !== request.observed_at.slice(0, 16) + 'Z') throw new Error('automated_capture_timestamp_mismatch');
    if (request.verification_date !== toronto.format(new Date(request.observed_at)) || request.public_verification_date !== request.verification_date) throw new Error('automated_verification_date_mismatch');
  } else if (automated) {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(request.observed_at || '') || request.date_convention !== zone || !/^\d{4}-\d{2}-\d{2}$/.test(request.verification_date || '') || typeof request.browser_route !== 'string' || !request.browser_route.includes('My Browser') || typeof request.time_source !== 'string' || !request.time_source.includes('My Browser') || typeof request.source_task !== 'string' || !request.source_task.trim() || !/^[a-f0-9]{64}$/.test(request.source_image_sha256 || '')) throw new Error('invalid_explicit_automated_browser_provenance');
    observed = new Date(request.observed_at);
    if (!Number.isFinite(observed.getTime()) || observed.toISOString() !== request.observed_at || observed < notificationObserved || observed.getTime() - notificationObserved.getTime() >= 60000) throw new Error('automated_capture_timestamp_mismatch');
    if (toronto.format(observed) !== request.verification_date) throw new Error('automated_verification_date_mismatch');
  }
  const publicDateOverride = request.public_date_convention !== undefined || request.public_verification_date !== undefined;
  if (publicDateOverride && ((!automated && !exactManual) || request.public_date_convention !== zone || request.public_verification_date !== toronto.format(new Date(request.observed_at)))) throw new Error('invalid_public_toronto_checkout_date');
  const normalized = new Date(minute[1] + ':00Z');
  if (!Number.isFinite(observed.getTime()) || normalized.toISOString().slice(0, 16) !== minute[1] || observed > now) {
    throw new Error('invalid_manual_notification_minute');
  }

  if (!imageName.test(request.image || '')) throw new Error('choose_one_retained_checkout_image');
  const image = readImage(request.image);
  const isPng = image.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
  const isJpeg = image.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'));
  const isWebp = image.subarray(0, 4).toString() === 'RIFF' && image.subarray(8, 12).toString() === 'WEBP';
  const extension = path.extname(request.image).toLowerCase();
  if (image.length > 10 * 1024 * 1024 || !(extension === '.png' ? isPng : extension === '.webp' ? isWebp : isJpeg)) {
    throw new Error('invalid_manual_checkout_image');
  }
  const evidenceHash = hash(image);
  if (request.source_image_sha256 !== undefined && request.source_image_sha256 !== evidenceHash) {
    throw new Error('manual_original_declared_hash_mismatch');
  }
  const eventKey = 'manual-' + hash(code + ':' + evidenceHash);
  const reused = previous.evidence_event_key === eventKey;
  const prior = previous.observed_at ? Date.parse(previous.observed_at) : null;
  const day = toronto.format(observed);
  if (!reused && prior !== null && observed.getTime() > prior && day === toronto.format(new Date(prior))) {
    throw new Error('duplicate_toronto_checkout_day');
  }
  if (!reused && (prior === null ? !(day > previous.verification_date) : !(observed.getTime() > prior))) {
    throw new Error('manual_checkout_observation_must_advance_the_site_date');
  }

  if (!reused && fs.existsSync('public/owner-records')) {
    for (const entry of fs.readdirSync('public/owner-records')) {
      const archived = path.join('public/owner-records', entry, 'record.json');
      if (!fs.existsSync(archived)) continue;
      const old = JSON.parse(fs.readFileSync(archived));
      if (old.evidence_sha256 === evidenceHash || old.evidence_event_key === eventKey)
        throw new Error('archived_checkout_image_cannot_be_redated');
    }
  }

  if (typeof request.product !== 'string' || !request.product.trim() || /[\r\n<>]/.test(request.product) || request.product.length > 250 ||
      !Number.isSafeInteger(request.quantity) || request.quantity < 1) throw new Error('invalid_manual_checkout_product');
  for (const field of ['subtotal', 'discount', 'total']) {
    if (typeof request[field] !== 'string' || !money.test(request[field])) throw new Error('invalid_manual_checkout_' + field);
  }
  for (const field of ['shipping', 'payment_discount']) {
    if (request[field] != null && (typeof request[field] !== 'string' || !money.test(request[field]))) {
      throw new Error('invalid_manual_checkout_' + field);
    }
  }
  const cents = value => Math.round(Number(value) * 100);
  if (cents(request.subtotal) <= 0 || cents(request.discount) <= 0 || cents(request.discount) !== Math.round(cents(request.subtotal) / 10)) {
    throw new Error('manual_checkout_code_discount_must_match_the_10_percent_offer');
  }
  if (request.payment_method != null && !['Interac e-Transfer', 'Bitcoin', 'Card'].includes(request.payment_method)) {
    throw new Error('invalid_manual_checkout_payment_method');
  }
  if (request.product_url != null) {
    let url; try { url = new URL(request.product_url); } catch { throw new Error('invalid_manual_checkout_product_url'); }
    if (url.protocol !== 'https:' || url.hostname !== 'growthguys.com' || url.username || url.password || !url.pathname.startsWith('/shop/')) throw new Error('invalid_manual_checkout_product_url');
  }
  if (request.payment_adjustment_label != null && (typeof request.payment_adjustment_label !== 'string' || !request.payment_adjustment_label.trim() || /[\r\n<>]/.test(request.payment_adjustment_label) || request.payment_adjustment_label.length > 120)) throw new Error('invalid_manual_checkout_payment_adjustment_label');
  if (request.payment_method === 'Card' && /Interac|Bitcoin/i.test(request.payment_adjustment_label || '')) throw new Error('manual_checkout_payment_label_method_mismatch');
  if (request.payment_method === 'Interac e-Transfer' && /Currency fee|Card|Bitcoin/i.test(request.payment_adjustment_label || '')) throw new Error('manual_checkout_payment_label_method_mismatch');
  const displayedUsd = request.displayed_usd ?? request.charge_usd ?? null;
  if (displayedUsd !== null && (request.payment_method !== 'Card' || typeof displayedUsd !== 'string' || !money.test(displayedUsd))) throw new Error('invalid_manual_checkout_displayed_usd');
  if (request.displayed_usd != null && request.charge_usd != null && request.displayed_usd !== request.charge_usd) throw new Error('conflicting_manual_checkout_displayed_usd');
  if (request.estimated_total !== undefined && typeof request.estimated_total !== 'boolean') throw new Error('invalid_total_label');
  if (reused) {
    const bound = {
      observed_at: observed.toISOString(), evidence_sha256: evidenceHash,
      product_name: request.product.trim(), quantity: request.quantity,
      subtotal_cad: request.subtotal, discount_cad: request.discount, total_cad: request.total,
      shipping_cad: request.shipping ?? null,
      currency_fee_discount_cad: request.payment_method === 'Bitcoin' ? null : request.payment_discount ?? null,
      bitcoin_adjustment_cad: request.payment_method === 'Bitcoin' ? request.payment_discount ?? null : null,
      payment_method: request.payment_method ?? null, estimated_total: request.estimated_total === true,
    };
    if (previous.status !== 'Verified at checkout' || previous.observation_type !== 'checkout' ||
        !['owner_accepted', 'published'].includes(previous.publication_phase) ||
        Object.entries(bound).some(([key, value]) => previous[key] !== value)) {
      throw new Error('manual_existing_checkout_evidence_mismatch');
    }
  }
  return {
    observed_at: observed.toISOString(), verification_date: day,
    ...(exactManual ? {timestamp_precision:'milliseconds', observed_timezone:zone} : {}),
    timestamp_uncertainty: exactManual ? 'Exact supplied UTC checkout timestamp.' : publicSafe ? 'Exact supplied capture timestamp; not visibly embedded in the screenshot.' : automated ? 'Exact supplied My Browser capture/response timestamp; not visibly embedded in the screenshot.' : 'Approximate to the minute, based on the phone notification for this checkout observation.',
    ...(publicSafe ? { run_type: 'automated', observed_timezone: zone, timestamp_precision: 'milliseconds', verification_date: request.verification_date } : automated ? { run_type: 'automated', observed_timezone: request.date_convention, timestamp_precision: 'milliseconds', verification_date: request.verification_date, browser_route: request.browser_route, time_source: request.time_source, source_task: request.source_task } : {}),
    ...(publicDateOverride ? { public_date_convention: zone, public_verification_date: request.public_verification_date } : {}),
    product: request.product.trim(), product_url: request.product_url ?? null, quantity: request.quantity,
    payment_adjustment_label: request.payment_adjustment_label ?? (request.payment_method === 'Interac e-Transfer' ? 'Interac e-Transfer discount' : null),
    displayed_usd: displayedUsd, displayed_usd_is_completed_charge: false,
    subtotal: request.subtotal, discount: request.discount, total: request.total,
    shipping: request.shipping ?? null, currency_fee_discount: request.payment_method === 'Bitcoin' ? null : request.payment_discount ?? null,
    bitcoin_adjustment: request.payment_method === 'Bitcoin' ? request.payment_discount ?? null : null,
    payment_method: request.payment_method ?? null, payment_method_changed: null,
    charge_usd: displayedUsd, tax_scope: null, estimated_total: request.estimated_total === true,
    original_screenshot: { path: 'checkout' + extension, sha256: evidenceHash, bytes: image },
    event_key: eventKey, reused,
  };
}

// The historical reader also supports old notification-only records. Do not
// mint a new checkout from the minute it synthesizes for those records.
export function requireObservedCheckout(candidate) {
  const instant = new Date(candidate.observed_at);
  if (candidate.timestamp_precision !== 'milliseconds' ||
      !Number.isFinite(+instant) || instant.toISOString() !== candidate.observed_at ||
      candidate.verification_date !== toronto.format(instant)) {
    throw new Error('original_utc_checkout_observation_required');
  }
}
