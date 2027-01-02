import {normalizeSubmission} from './date-intake.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export function publishOwnerAttestedCheckout(root, inputs, context) {
  if (context.actions !== 'true' || context.actor !== 'harrysandhar01-web' || context.ref !== 'refs/heads/main'
      || context.repository !== 'harrysandhar01-web/growth-guys-growth10-static') throw Error('authenticated_owner_main_required');
  if (!inputs || Object.keys(inputs).sort().join(',') !== 'checkout_confirmed,code,verification_date'
      || inputs.code !== 'GROWTH10' || inputs.checkout_confirmed !== true) throw Error('same_code_success_confirmation_required');
  const date = inputs.verification_date;
  const submission = normalizeSubmission({code:inputs.code, checkoutConfirmed:true,
    verificationDate:date, datePrecision:'date', dateConvention:context.dateConvention ?? 'UTC',
    ownerAuthorizationRef:context.actor}, {receivedAt:new Date(context.now ?? Date.now()).toISOString()});
  if (submission.disposition !== 'accepted') throw Error('valid_nonfuture_date_required');
  const publicRoot = path.resolve(root, 'public');
  if (fs.readFileSync(path.join(publicRoot, 'CNAME'), 'utf8').trim() !== 'growthguysgrowth10.ca') throw Error('same_site_required');
  const reference = 'growth10-checkout-date-' + date.replaceAll('-', '');
  const record = { code: 'GROWTH10', status: 'Verified at Checkout', verification_date: date,
    timestamp_precision: 'date', record_reference: reference,
    record_url: '/owner-records/' + reference + '/', observation_type: 'checkout' };
  const currentFile = path.join(publicRoot, 'checkout-status.json');
  const archive = path.join(publicRoot, record.record_url, 'record.json');
  if (fs.existsSync(archive)) {
    if (JSON.stringify(JSON.parse(fs.readFileSync(archive))) !== JSON.stringify(record)) throw Error('same_date_conflict');
  }
  const previous = fs.existsSync(currentFile) ? JSON.parse(fs.readFileSync(currentFile)) : null;
  if (previous?.verification_date > date) throw Error('older_date_cannot_replace_current');
  if (previous?.verification_date === date) {
    if (JSON.stringify(previous) !== JSON.stringify(record)) throw Error('same_date_conflict');
    return { record, changed: false };
  }
  // No image, product, amount, payment state, owner message or admin receipt is synthesized.
  fs.mkdirSync(path.dirname(archive), { recursive: true });
  fs.writeFileSync(archive, JSON.stringify(record, null, 2) + '\n');
  fs.writeFileSync(currentFile, JSON.stringify(record, null, 2) + '\n');
  return { record, changed: true };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = publishOwnerAttestedCheckout(process.cwd(), {
    code: process.env.CHECKOUT_CODE,
    verification_date: process.env.VERIFICATION_DATE,
    checkout_confirmed: process.env.CHECKOUT_CONFIRMED === 'true'
  }, { actions: process.env.GITHUB_ACTIONS, actor: process.env.GITHUB_ACTOR, ref: process.env.GITHUB_REF,
    dateConvention:process.env.DATE_CONVENTION, repository: process.env.GITHUB_REPOSITORY });
  console.log(JSON.stringify({ changed: result.changed, record_reference: result.record.record_reference }));
}
