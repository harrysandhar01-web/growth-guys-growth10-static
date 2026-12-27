import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {SITES} from '../tools/independent-runner/lib/github-watchdog.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function requireMatch(condition) {
  if (!condition) throw Error('paired_owner_evidence_unconfirmed');
}

// Only consume private workspaces populated by retrieve-automated-acceptance.
// No paths, receipts or credentials come from the executor's result.
export function ownerEvidenceReader(workspaces) {
  const roots = Object.fromEntries(Object.keys(SITES).map(site => {
    const root = workspaces?.[site];
    requireMatch(typeof root === 'string' && path.isAbsolute(root));
    return [site,fs.realpathSync(root)];
  }));
  for (const [site,root] of Object.entries(roots)) {
    requireMatch(fs.statSync(root).isDirectory() && root !== path.parse(root).root);
    const other = roots[site === 'vip10' ? 'growth10' : 'vip10'];
    requireMatch(root !== other && !root.startsWith(other + path.sep));
  }
  return (site, reservation) => {
    requireMatch(Object.hasOwn(roots,site) && reservation.site === site);
    const root = roots[site];
    const read = (name, limit = 1024 * 1024) => {
      requireMatch(typeof name === 'string' && name.split('/').every(part =>
        /^[a-zA-Z0-9_.-]+$/.test(part) && part !== '.' && part !== '..'));
      const file = path.join(root,name);
      requireMatch(fs.realpathSync(file) === file);
      const fd = fs.openSync(file,fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      try {
        const stat = fs.fstatSync(fd);
        requireMatch(stat.isFile() && stat.size > 0 && stat.size <= limit && stat.nlink === 1);
        const bytes = fs.readFileSync(fd);
        requireMatch(bytes.length === stat.size);
        return bytes;
      } finally { fs.closeSync(fd); }
    };
    const sourceBytes = read('operations/automated-source.json');
    const source = JSON.parse(sourceBytes);
    const receipt = JSON.parse(read('operations/accepted-checkout.json'));
    const {code,repository} = SITES[site];
    const event = source.eventKey;
    requireMatch(source.status === 'authenticated_automated_source_verified' &&
      source.profile === site && source.repository === repository &&
      source.sourceRevision === reservation.ownerRevision &&
      typeof event === 'string' && /^[a-z0-9_-]+$/.test(event) && event === receipt.event_key);
    const directory = 'public/evidence/'+event+'/';
    requireMatch(receipt.evidence_package === directory+'checkout-package.json' &&
      receipt.official_validation_receipt === 'operations/automated-checkout/'+event+'/official-validator-receipt.json');
    const bytes = read(receipt.evidence_package);
    const pkg = JSON.parse(bytes);
    const official = JSON.parse(read(receipt.official_validation_receipt));
    const origin = pkg.provenance;
    requireMatch(!pkg.fixture && pkg.schemaVersion === 2 && pkg.run_type === 'automated' &&
      pkg.status === 'successful_merchant_observation' && pkg.evidence_date === reservation.dateKey &&
      hash(bytes) === source.packageSha256 && source.packageSha256 === receipt.package_sha256 &&
      origin.repository === repository && origin.workflow === source.sourceWorkflowPath &&
      origin.sourceRevision === reservation.ownerRevision && String(origin.runId) === source.sourceRunId &&
      event === [site,reservation.dateKey,'github',origin.runId,origin.runAttempt,Date.parse(source.observedAt)].join('-'));
    for (const item of [pkg,official,receipt]) {
      requireMatch(item.profile === site && item.code === code && item.event_key === event &&
        item.observed_at === source.observedAt);
    }
    requireMatch(official.status === 'validated_checkout_candidate' &&
      official.package_sha256 === source.packageSha256 && official.screenshot_sha256 === receipt.screenshot_sha256 &&
      pkg.original_screenshot.transformed === false && pkg.original_screenshot.sha256 === receipt.screenshot_sha256);
    requireMatch(pkg.private_capture_receipt.path === 'runner-receipt.json' &&
      hash(read('operations/automated-checkout/'+event+'/private-capture/runner-receipt.json')) ===
        pkg.private_capture_receipt.sha256);
    for (const item of [pkg.original_screenshot,pkg.source_excerpt]) {
      requireMatch(hash(read(directory+item.path,40*1024*1024)) === item.sha256);
    }
    requireMatch(sourceBytes.equals(read('operations/automated-source.json')));
    return {receipt,source};
  };
}
