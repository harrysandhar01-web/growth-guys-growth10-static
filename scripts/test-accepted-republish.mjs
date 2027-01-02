// Run in a disposable copy so the integration test cannot edit production source.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {checkPublicationHealth, ORIGIN} from './check-publication-health.mjs';

const cwd = fs.mkdtempSync(path.join(os.tmpdir(),'growth10-republish-'));
const read = file => JSON.parse(fs.readFileSync(path.join(cwd,file)));
const run = (script,args=[],env={}) => execFileSync(process.execPath,['scripts/'+script+'.mjs',...args],
  {cwd,env:{PATH:process.env.PATH,...env},stdio:['ignore','ignore','pipe']});
try {
  fs.cpSync('scripts',path.join(cwd,'scripts'),{recursive:true});
  // Restore a coherent acceptance snapshot only under the disposable test root.
  // Today's owner record may legitimately be newer than this checkout.
  const archive = path.join(cwd,'accepted.tar');
  execFileSync('git',['archive','--output='+archive,'217e12819f10062d83cb4fd16a46f0e18214ef99','operations','public','assets']);
  execFileSync('tar',['-xf',archive,'-C',cwd]);
  const accepted = read('operations/accepted-checkout.json');
  const pkg = read(accepted.evidence_package);
  const original = read('public/api/current-record.json');
  const id = original.record_reference;
  const publish = mode => run('owner-manual-publish',[],{SITE_PROFILE:'growth10',OWNER_CONFIRMED:'true',
    GITHUB_ACTOR:'harrysandhar01-web',OWNER_REASON:'isolated regression',GITHUB_RUN_ID:'42',
    OBSERVATION_SCOPE:'checkout-payment-screen',PUBLICATION_MODE:mode,EVIDENCE_PACKAGE:accepted.evidence_package,
    OBSERVED_AT:pkg.observed_at});
  assert.throws(()=>publish('new'),/duplicate_owner_publication/);
  const dirs = () => fs.readdirSync(path.join(cwd,'public/owner-records')).sort();
  const before = dirs();
  const dated = 'public'+original.record_url+'record.json';
  const incomplete = read(dated);
  for (const key of ['shipping_cad','payment_method','currency_fee_discount_cad']) delete incomplete[key];
  fs.writeFileSync(path.join(cwd,dated),JSON.stringify(incomplete));
  publish('correction');
  const source = read('public/api/current-record.json');
  publish('republish');
  assert.deepEqual(dirs(),before);
  assert.equal(source.record_reference,id);
  assert.equal(source.observed_at,pkg.observed_at);
  assert.equal(source.evidence_event_key,pkg.event_key);
  assert.equal(read('public/owner-publication-state.json').evidenceEventKey,pkg.event_key);
  for (const file of [dated,'public/api/current-record.json','public/owner-records/current.json','public/checkout-status.json','public/api/checkout-status.json'])
    assert.deepEqual({...read(file),status:source.status},source);
  assert.deepEqual([source.shipping_cad,source.payment_method,source.currency_fee_discount_cad],
    [pkg.shipping,pkg.payment_method,pkg.currency_fee_discount]);
  assert.equal(read('public/verification-feed.json').items.filter(x=>x.id===id).length,1);
  run('build-public-record-indexes');
  run('prepare-pages-tree',['public','.pages-deploy']);
  run('validate-date-only-current',['.pages-deploy']);
  const result = await checkPublicationHealth({source,mode:'daily',now:new Date(source.observed_at),
    fetchImpl:async url=>{
      assert.equal(new URL(url).origin,ORIGIN);
      let file=path.join(cwd,'.pages-deploy',new URL(url).pathname);
      if(fs.statSync(file).isDirectory()) file=path.join(file,'index.html');
      return new Response(fs.readFileSync(file));
    }});
  assert.equal(result.status,'publication_health_passed');
  console.log('Accepted correction, republish, duplicate rejection, sanitized tree and local health passed');
} finally { fs.rmSync(cwd,{recursive:true,force:true}); }
