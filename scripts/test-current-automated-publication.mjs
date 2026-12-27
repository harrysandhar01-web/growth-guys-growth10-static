import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import {execFileSync} from 'node:child_process';
import {readManualCheckout} from './read-manual-checkout.mjs';
const root=path.resolve(process.argv[2]||'../growth10-final-utc-preview/public');
const sanitized=path.resolve(process.argv[3]||'../growth10-final-utc-sanitized');
const j=(dir,file)=>JSON.parse(fs.readFileSync(path.join(dir,file)));
const expectedHash='e2ed8cce6e75055c63ec5236642adea1df980fc13fc48f7606db1159731484ff';
const previous=j('public','api/current-record.json');
const relative='operations/manual-checkout/growth10-20261219-0404/observation.json';
const request=JSON.parse(fs.readFileSync(relative));
const evidence=fs.readFileSync(path.join(path.dirname(relative),request.image));
const now=new Date('2026-12-19T04:05:00.000Z');
// The repository's live current record advances over time. This reader test
// intentionally models the historical Dec 18 prior state so its Dec 19
// candidate remains deterministic and does not depend on the current site.
const priorForCandidate={...previous,observed_at:'2026-12-18T23:59:59.999Z',verification_date:'2026-12-18'};
assert.equal(request.public_safe_provenance,true);
assert.equal(request.source_image_sha256,expectedHash);
assert.equal(createHash('sha256').update(evidence).digest('hex'),expectedHash);
const candidate=readManualCheckout(relative,'GROWTH10',priorForCandidate,now);
assert.equal(candidate.observed_at,'2026-12-19T04:04:01.950Z');
assert.equal(candidate.verification_date,'2026-12-19');
assert.equal(candidate.public_verification_date,'2026-12-19');
assert.equal(candidate.public_date_convention,'UTC');
assert.equal(candidate.observed_timezone,'UTC');
assert.equal(candidate.run_type,'automated');
assert.equal(candidate.timestamp_precision,'milliseconds');
assert.equal(candidate.original_screenshot.sha256,expectedHash);
assert.deepEqual(candidate.original_screenshot.bytes,evidence);
for(const key of ['browser_route','time_source','source_task']) assert.equal(Object.hasOwn(candidate,key),false,key);
assert.doesNotMatch(candidate.timestamp_uncertainty,/My Browser|Vancouver/i);

// Never rewrite either retained intake: all mutations and legacy fixtures are temporary.
const originalCwd=process.cwd();
const temporary=fs.mkdtempSync(path.join(originalCwd,'.public-safe-checkout-test-'));
fs.chmodSync(temporary,0o700);
let negativeChecks=0;
try {
  process.chdir(temporary);
  const fixture='operations/manual-checkout/public-safe-regression/observation.json';
  fs.mkdirSync(path.dirname(fixture),{recursive:true});
  fs.writeFileSync(path.join(path.dirname(fixture),request.image),evidence);
  const read=(value,prior=priorForCandidate,at=now)=>{
    fs.writeFileSync(fixture,JSON.stringify(value));
    return readManualCheckout(fixture,'GROWTH10',prior,at);
  };
  const reject=(value,error,prior=previous,at=now)=>{
    assert.throws(()=>read(value,prior,at),error); negativeChecks++;
  };
  assert.equal(read(request).observed_at,candidate.observed_at);
  assert.equal(read({...request,observed_at:'2026-12-19T04:04:00.000Z'}).observed_at,'2026-12-19T04:04:00.000Z');
  assert.equal(read({...request,observed_at:'2026-12-19T04:04:59.999Z'}).observed_at,'2026-12-19T04:04:59.999Z');
  for(const mutation of [
    {verification_date:'2026-12-18'},{verification_date:'2026-12-20'},
    {verification_date:['2026-12-19']},{public_verification_date:'2026-12-18'},
    {date_convention:'America/Vancouver'},{public_date_convention:'America/Vancouver'},
    {notification_minute:'2026-12-19T04:03Z'},{notification_minute:'2026-12-19T04:05Z'},
    {notification_minute:'2026-12-19T04:04+00:00'},{notification_minute:'2026-12-18T21:04-07:00'},
    {observed_at:'2026-12-19T04:04:01Z'},{observed_at:'2026-12-19T04:04:01.95Z'},
    {observed_at:'2026-12-19T04:04:01.950+00:00'},{observed_at:'2026-12-19T04:04:60.000Z'},
    {observed_at:'2026-02-30T04:04:01.950Z',notification_minute:'2026-02-30T04:04Z',verification_date:'2026-02-30',public_verification_date:'2026-02-30'},
    {source_image_sha256:'0'.repeat(64)},{source_image_sha256:'a'.repeat(63)},
    {source_image_sha256:expectedHash.toUpperCase()},{source_image_sha256:[expectedHash]},
    {image:'missing.webp'},{public_safe_image:false},{checkout_code_applied:false},
    {subtotal:'0.00'},{discount:'4.51'},{quantity:0},{payment_method:'unsupported'},
    {public_safe_provenance:false},{public_safe_provenance:'true'},
    {public_safe_provenance:null},{public_safe_provenance:1},
    {run_type:'manual'},{run_type:'checkout'},{run_type:'unknown'},
  ]) reject({...request,...mutation});
  for(const key of ['public_safe_provenance','run_type','observed_at','notification_minute','verification_date','date_convention','public_date_convention','public_verification_date','source_image_sha256']) {
    const missing={...request};delete missing[key];reject(missing);
  }
  // An allowlist also rejects personal/operational fields even if empty or null.
  for(const key of ['browser_route','time_source','source_task','owner','name','email','address','location','timezone','private_url','unexpected_metadata']) {
    for(const value of ['',null,false]) reject({...request,[key]:value},/invalid_public_safe_checkout_provenance/);
  }
  reject(request,/invalid_manual_notification_minute/,previous,new Date('2026-12-19T04:04:01.949Z'));
  reject(request,/must_advance_the_site_date/,{...previous,verification_date:'2026-12-19',observed_at:null});
  // The public branch advances UTC days, not an inferred personal local day.
  assert.equal(read(request,{...previous,observed_at:'2026-12-18T23:59:59.999Z'}).verification_date,'2026-12-19');
  const changed=Buffer.from(evidence);changed[changed.length-1]^=1;
  fs.writeFileSync(path.join(path.dirname(fixture),request.image),changed);
  reject(request,/manual_original_declared_hash_mismatch/);
  fs.writeFileSync(path.join(path.dirname(fixture),request.image),evidence);

  const full={...request,notification_minute:'2026-12-18T21:04-07:00',verification_date:'2026-12-18',date_convention:'America/Vancouver',browser_route:'Synthetic My Browser fixture',time_source:'Synthetic My Browser timestamp',source_task:'synthetic-regression-only'};
  delete full.public_safe_provenance;
  assert.equal(read(full).verification_date,'2026-12-18');
  assert.equal(read(full).observed_timezone,'America/Vancouver');
  reject({...full,public_safe_provenance:true},/invalid_public_safe_checkout_provenance/);
  for(const mutation of [{verification_date:'2026-12-19'},{observed_at:'2026-12-17T04:04:01.950Z'},{source_image_sha256:'0'.repeat(64)},{image:'missing.webp'},{public_verification_date:'2026-12-18'},{public_date_convention:'America/Vancouver'},{browser_route:'unknown'},{time_source:'unknown'},{source_task:''}]) reject({...full,...mutation});
  for(const key of ['browser_route','time_source','source_task']) {
    const missing={...full};delete missing[key];reject(missing,/invalid_explicit_automated_browser_provenance/);
  }
  const legacy={...full};
  for(const key of ['public_date_convention','public_verification_date','run_type','observed_at','verification_date','date_convention','time_source','browser_route','source_task']) delete legacy[key];
  assert.equal(read(legacy).observed_at,'2026-12-19T04:04:00.000Z');
  assert.equal(Object.hasOwn(read(legacy),'run_type'),false);
  reject({...legacy,observed_at:request.observed_at},/explicit_browser_provenance_requires_automated_run_type/);
} finally {
  process.chdir(originalCwd);
  fs.rmSync(temporary,{recursive:true,force:true});
}
console.log(JSON.stringify({status:'public_safe_and_legacy_reader_passed',negativeChecks}));
for(const dir of [root,sanitized]) {
  const current=j(dir,'api/current-record.json'), status=j(dir,'checkout-status.json');
  assert.equal(current.observed_at,'2026-12-19T04:04:01.950Z');
  assert.equal(current.verification_date,'2026-12-19');
  assert.equal(current.observed_timezone,'UTC');
  for(const key of ['browser_route','source_task','time_source']) assert.equal(Object.hasOwn(current,key),false,key);
  assert.equal(status.status,'Verified at Checkout');
  assert.equal(status.record_reference,current.record_reference);
  for(const [key,value] of Object.entries({product_name:'AHK-Cu100mg - Single vial',quantity:1,subtotal_cad:'45.00',discount_cad:'4.50',shipping_cad:'20.00',bitcoin_adjustment_cad:'8.10',total_cad:'52.40',payment_method:'Bitcoin'})) assert.equal(current[key],value,key);
  if(dir===root) assert.equal(current.evidence_sha256,expectedHash);
  else assert.equal(Object.hasOwn(current,'evidence_sha256'),false);
  assert.equal(createHash('sha256').update(fs.readFileSync(path.join(dir,current.evidence_url))).digest('hex'),expectedHash);
  for(const file of ['owner-records/current.json','current-record.json']) assert.deepEqual(j(dir,file),current,file);
  assert.deepEqual(j(dir,current.record_url+'record.json'),current);
  const historical='owner-records/growth10-checkout-date-20261217/record.json';
  assert.deepEqual(fs.readFileSync(path.join(dir,historical)),fs.readFileSync(path.join('public',historical)));
  for(const file of ['verification-feed.json','api/verification-feed.json']) assert.equal(j(dir,file).items[0].id,current.record_reference);
  const history=j(dir,'api/verification-history.json');
  assert.equal(history.current_record_reference,current.record_reference);
  assert.deepEqual(history.records.filter(x=>x.current).map(x=>x.record_reference),[current.record_reference]);
  const latest=fs.readFileSync(path.join(dir,'llms.txt'),'utf8').match(/## Latest checkout status\n([\s\S]*?)(?=\n## |$)/)?.[1];
  assert.ok(latest?.includes('December 19, 2026')&&latest.includes(current.observed_at)&&!latest.includes('December 17'));
  execFileSync('node',['scripts/validate-date-only-current.mjs',dir]);
}
console.log(JSON.stringify({status:'passed',checks:'public-safe UTC intake, strict negative provenance/date/image gates, synthetic full/legacy reader, commercial amounts/payment/hash, aliases/archive/feed/history/latest text, preserved Dec17 archive',source:root,sanitized}));
const liveSource=fs.readFileSync('scripts/confirm-live-publication.mjs','utf8');
const start=liveSource.indexOf('function stableJson(');
const code=liveSource.slice(start);
const bodies=new Map();
const current=j(sanitized,'api/current-record.json'), recordDir=current.record_url;
for(const [route,file] of [['/','index.html'],['/growth10/','growth10/index.html'],['/verification-archive/','verification-archive/index.html'],[recordDir,recordDir+'index.html'],[recordDir+'record.json',recordDir+'record.json'],['/api/current-record.json','api/current-record.json'],['/checkout-status.json','checkout-status.json'],['/verification-feed.json','verification-feed.json'],['/sitemap.xml','sitemap.xml']]) bodies.set(route,fs.readFileSync(path.join(sanitized,file)));
const context={fs,path,URL,publicRoot:root,process:{env:{SITE_CODE:'GROWTH10'}},bodies,recordDir,current,failures:[]};
vm.runInNewContext(code+';runSemanticChecks(bodies,recordDir,current,"https://growthguysgrowth10.ca",failures)',context);
assert.equal(context.failures.length,0,JSON.stringify(context.failures));
console.log(JSON.stringify({status:'live_semantic_commercial_reader_passed'}));
