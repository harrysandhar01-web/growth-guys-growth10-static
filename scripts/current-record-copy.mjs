import fs from 'node:fs';
import assert from 'node:assert/strict';
const primary = JSON.parse(fs.readFileSync(new URL('./current-record-copy-corrections.json', import.meta.url)));

/** A copy repair is not acceptance: every unlisted field remains bound to the archive. */
export function currentRecordCopy(record) {
  const correction = [primary, ...(primary.additional ?? [])].find(row => row.record_reference === record.record_reference);
  if (!correction) return record;
  for (const key of ['observed_at', 'published_at', 'evidence_sha256']) {
    // Public sanitized records intentionally omit the evidence digest.
    if (key === 'evidence_sha256' && !Object.hasOwn(record, key)) continue;
    assert.equal(record[key], correction[key], 'current_copy_binding_mismatch:' + key);
  }
  return { ...record, ...correction.fields };
}

export function assertCurrentCopyMatchesAccepted(current, accepted) {
  const expected = currentRecordCopy(accepted);
  for (const key of new Set([...Object.keys(current), ...Object.keys(accepted)])) {
    assert.deepEqual(current[key], expected[key], 'accepted_archive_current_mismatch:' + key);
  }
}
