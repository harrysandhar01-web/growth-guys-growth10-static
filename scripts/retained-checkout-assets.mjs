import { isDeepStrictEqual } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const retainedPackage = /^evidence\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\/checkout-package\.json$/;

// Only the validated screenshot and excerpt may cross from the retained tree.
export function retainedAssets(input, candidate, validation) {
  if (!retainedPackage.test(input) || validation?.status !== 'validated_checkout_candidate' ||
      validation.profile !== 'growth10' || candidate.schemaVersion !== 1 ||
      candidate.original_screenshot.path !== 'cart-totals.webp' ||
      candidate.source_excerpt.path !== 'checkout-excerpt.html') throw Error('unsupported_retained_checkout');
  checkPaths(input);
  const raw = fs.readFileSync(input);
  if (createHash('sha256').update(raw).digest('hex') !== validation.package_sha256 ||
      !isDeepStrictEqual(JSON.parse(raw), candidate) ||
      validation.screenshot_sha256 !== candidate.original_screenshot.sha256) {
    throw Error('retained_package_changed');
  }
  return compareAssets(input, candidate, raw);
}

function compareAssets(input, candidate, raw) {
  const folder = path.dirname(input);
  const assets = new Map();
  const mirror = 'public/' + input;
  const existing = fs.lstatSync(mirror, { throwIfNoEntry: false });
  if (existing && (!existing.isFile() || !fs.readFileSync(mirror).equals(raw))) {
    throw Error('public_package_collision');
  }
  for (const asset of [candidate.original_screenshot, candidate.source_excerpt]) {
    const file = path.join(folder, asset.path);
    if (!fs.lstatSync(file).isFile()) throw Error('unsafe_evidence_source');
    const bytes = fs.readFileSync(file);
    if (createHash('sha256').update(bytes).digest('hex') !== asset.sha256) throw Error('retained_evidence_changed');
    const target = path.join('public', file);
    try {
      if (!fs.lstatSync(target).isFile() || !bytes.equals(fs.readFileSync(target))) throw Error('public_evidence_collision');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      assets.set(file, bytes);
    }
  }
  return assets;
}

// For an already published event the ledger pins the public path. Resolve it
// only when all three retained files match. The normal validator still checks
// that exact path, authoritative lineage and evidence before reuse.
export function currentMirror(input, current) {
  if (!retainedPackage.test(input) || !current) return input;
  checkPaths(input);
  const mirror = 'public/' + input;
  const raw = fs.readFileSync(input);
  const candidate = JSON.parse(raw);
  if (candidate.event_key !== current || candidate.schemaVersion !== 1 ||
      !fs.lstatSync(mirror, { throwIfNoEntry: false })) return input;
  if (candidate.original_screenshot?.path !== 'cart-totals.webp' ||
      candidate.source_excerpt?.path !== 'checkout-excerpt.html') return input;
  return compareAssets(input, candidate, raw).size ? input : mirror;
}

function checkPaths(input) {
  const folder = path.dirname(input);
  for (const dir of ['evidence', folder, 'public', 'public/evidence', 'public/' + folder]) {
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw Error('unsafe_evidence_directory');
  }
  if (!fs.lstatSync(input).isFile()) throw Error('unsafe_retained_package');
}

// Both publication routes consume only the exact package that produced the receipt.
export function readValidatedCandidate(file, receipt) {
  const raw = fs.readFileSync(file);
  if (createHash('sha256').update(raw).digest('hex') !== receipt.package_sha256)
    throw Error('candidate_binding_mismatch');
  const candidate = JSON.parse(raw);
  const fields = ['code','event_key','observed_at','subtotal','discount','shipping','currency_fee_discount','total'];
  if (fields.some(key => typeof candidate[key] !== 'string' || candidate[key] !== receipt[key]) ||
      !candidate.original_screenshot?.sha256 || candidate.original_screenshot.sha256 !== receipt.screenshot_sha256)
    throw Error('candidate_binding_mismatch');
  return candidate;
}
