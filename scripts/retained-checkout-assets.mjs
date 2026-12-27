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
  const folder = path.dirname(input);
  const assets = new Map();
  for (const dir of ['evidence', folder, 'public', 'public/evidence', 'public/' + folder]) {
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw Error('unsafe_evidence_directory');
  }
  const mirror = 'public/' + input;
  const existing = fs.lstatSync(mirror, { throwIfNoEntry: false });
  if (existing && (!existing.isFile() || !fs.readFileSync(mirror).equals(fs.readFileSync(input)))) {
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
