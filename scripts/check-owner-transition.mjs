import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectExistingPublication } from './select-existing-publication.mjs';

const read = file => JSON.parse(fs.readFileSync('public/' + file, 'utf8'));

// Compare against the checkout before projection, independently of generated pointers.
export function checkTransition(before, after, mode, previousKey) {
  assert.ok(['correction', 'republish', 'new'].includes(mode), 'unknown_publication_transition');
  const key = before.evidence_event_key || previousKey;
  if (mode === 'new') {
    assert.ok(!key || after.evidence_event_key !== key, 'duplicate_owner_event');
    assert.ok(Date.parse(after.observed_at) > Date.parse(before.observed_at), 'observation_must_advance');
    return;
  }
  assert.equal(after.observed_at, before.observed_at, 'observation_time_changed');
  if (key || mode === 'republish') {
    assert.equal(after.evidence_event_key, key, 'accepted_event_changed');
    for (const field of ['record_reference','record_url','published_at','evidence_url','evidence_sha256','source_record_reference']) {
      assert.equal(after[field], before[field], 'accepted_identity_changed:' + field);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const committed = file => JSON.parse(execFileSync('git',['show','HEAD:public/'+file],{encoding:'utf8'}));
  const current = read('api/current-record.json');
  checkTransition(committed('api/current-record.json'), current, process.env.PUBLICATION_MODE,
    committed('owner-publication-state.json').evidenceEventKey);
  selectExistingPublication('public');
  const key = current.evidence_event_key;
  if (key) {
    assert.equal(read('owner-publication-state.json').evidenceEventKey, key, 'state_event_mismatch');
    const owners = fs.readdirSync('public/owner-records',{withFileTypes:true})
      .filter(dir => dir.isDirectory() && fs.existsSync('public/owner-records/'+dir.name+'/record.json'))
      .filter(dir => read('owner-records/'+dir.name+'/record.json').evidence_event_key === key);
    assert.deepEqual(owners.map(dir => dir.name), [current.record_reference], 'duplicate_accepted_event');
  }
  for (const file of ['verification-feed.json','api/verification-feed.json']) {
    const entries = read(file).items.filter(item => item.id === current.record_reference);
    assert.equal(entries.length, 1, 'current_feed_entry_count');
    assert.equal(entries[0].date_published, current.published_at, 'feed_publication_time');
    assert.equal(entries[0]._observed_at, current.observed_at, 'feed_observation_time');
  }
  console.log('Verified publication transition for ' + current.record_reference);
}
