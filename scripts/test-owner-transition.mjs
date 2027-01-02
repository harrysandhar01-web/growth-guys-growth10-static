import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {checkTransition} from './check-owner-transition.mjs';

const before = JSON.parse(fs.readFileSync('public/api/current-record.json'));
for (const mode of ['correction','republish']) {
  test(mode + ' preserves the committed identity even if derived pointers agree', () => {
    checkTransition(before,{...before},mode);
    for (const field of ['record_reference','record_url','published_at','observed_at','evidence_event_key','evidence_sha256','evidence_url','source_record_reference']) {
      assert.throws(() => checkTransition(before,{...before,[field]:'replacement'},mode), /changed/);
    }
    assert.throws(() => checkTransition(before,{...before,evidence_event_key:undefined},mode), /accepted_event_changed/);
  });
}
test('new observations cannot reuse the event or original timestamp',()=>{
  assert.throws(()=>checkTransition(before,before,'new'),/duplicate_owner_event/);
  assert.throws(()=>checkTransition(before,{...before,evidence_event_key:'different'},'new'),/observation_must_advance/);
});
for (const name of ['owner-manual-publish','owner-manual-publish-exact']) {
  test(name+' checks identity and sanitizes before committing or pushing',()=>{
    const yaml=fs.readFileSync('.github/workflows/'+name+'.yml','utf8');
    const steps=['node scripts/owner-manual-publish.mjs','node scripts/check-owner-transition.mjs',
      'node scripts/build-public-record-indexes.mjs','node scripts/prepare-pages-tree.mjs','git commit','git push','actions/upload-pages-artifact'];
    let last=-1;
    for (const step of steps) {
      const index=yaml.indexOf(step);
      assert.ok(index>last,step);
      last=index;
    }
  });
}
