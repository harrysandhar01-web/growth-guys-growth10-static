import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

test('checkout receives the same image selected by the validated hosted route', () => {
  const workflow = fs.readFileSync(new URL('../.github/workflows/automated-checkout-accept.yml', import.meta.url), 'utf8');
  const capture = workflow.split('\n  capture-and-accept:\n')[1];
  assert.ok(capture.includes('    runs-on: ${{ fromJSON(needs.timing.outputs.runs_on) }}\n'));
  const step = capture.split('\n      - ').find(block =>
    block.includes('run: node tools/independent-runner/scripts/execute-checkout-with-recovery.mjs'));
  assert.ok(step, 'checkout step missing');
  assert.ok(step.includes("          APPROVED_RUNNER_IMAGE: ${{ needs.timing.outputs.access_ready == 'true' && runner.environment == 'github-hosted' && fromJSON(needs.timing.outputs.runs_on)[0] || '' }}\n"),
    'pass the selected label only for an authorized GitHub-hosted job');
  const hostGuard = capture.split('\n      - ').find(block => block.includes('manual-live-identity.mjs verify-host'));
  assert.equal(workflow.match(/APPROVED_RUNNER_IMAGE:/g)?.length, hostGuard ? 2 : 1);
  if (hostGuard) {
    assert.ok(hostGuard.includes("          APPROVED_RUNNER_IMAGE: ${{ needs.timing.outputs.access_ready == 'true' && runner.environment == 'github-hosted' && fromJSON(needs.timing.outputs.runs_on)[0] || '' }}\n"));
    assert.ok(capture.indexOf('manual-live-identity.mjs verify-host') < capture.indexOf('      - name: Install independently hosted anonymous browser'));
  }
});

if (process.env.GITHUB_ACTIONS === 'true') {
  test('GitHub supplies the actual host fields used by the checkout policy', () => {
    assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
    assert.equal(process.env.RUNNER_OS, 'Linux');
    assert.equal(process.env.RUNNER_ARCH, 'X64');
    assert.ok(process.env.RUNNER_NAME);
  });
}

import {runInventoryCheckedPair} from './paired-owner-inventory.mjs';

for (const scenario of ['clear','pending','accepted','newer','partial','unavailable','growth claimed','denial']) {
  test('paired owner inventory: ' + scenario, async () => {
    const reservations = [], reads = [];
    const file = data => ({type:'file',encoding:'base64',content:Buffer.from(JSON.stringify(data)).toString('base64')});
    const old = '2026-12-27T04:02:00.000Z', fresh = '2026-12-27T05:02:00.000Z';
    const current = site => ({code:site.toUpperCase(),record_reference:site+'-original',status:'Verified at checkout',
      observed_at:scenario==='newer' && site==='growth10' ? fresh : old,
      published_at:old,evidence_url:'/evidence/original.png'});
    const report = await runInventoryCheckedPair({
      scheduledAt:'2026-12-27T04:01:00Z',clock:()=>fresh,
      checkLane:(site,dateKey)=>({site,dateKey,pending:false,accepted:false,accessReady:true,hostVerified:true,
        accessDenied:scenario==='denial' && site==='vip10'}),
      tokenFor:site=>site,
      fetchPublic:async (url,options)=>{
        assert.equal(options.redirect,'error');
        const site = new URL(url).hostname === 'growthguysvip10.ca' ? 'vip10' : 'growth10';
        return {url,status:200,json:async()=>current(site)};
      },
      apiFor:site=>async (endpoint,options)=>{
        assert.equal(options,undefined);
        assert.ok(endpoint.startsWith('repos/harrysandhar01-web/growth-guys-'+site+'-static/'));
        reads.push(site);
        if (site==='growth10' && scenario==='unavailable') throw Error('private upstream detail');
        if (endpoint.includes('/actions/runs?')) {
          const pending = (scenario==='pending' && site==='growth10') ||
            (scenario==='growth claimed' && site==='growth10' && reservations.length);
          const workflow_runs = pending && endpoint.endsWith('status=queued') ?
            [{id:99,event:'schedule',path:'.github/workflows/automated-checkout-accept.yml'}] : [];
          return {workflow_runs,total_count:scenario==='partial' && site==='growth10'?101:workflow_runs.length};
        }
        if (endpoint.includes('/contents/public/')) return file(current(site));
        assert.ok(endpoint.endsWith('/operations/accepted-checkout.json?ref=main'));
        return file({profile:site,code:site.toUpperCase(),status:'authoritative_acceptance',
          observed_at:site==='growth10' && scenario==='accepted'?fresh:old});
      },
      reserveLane(site,{dateKey}) {
        assert.ok(reads.includes('vip10'));
        reservations.push(site);
        return {site,dateKey,allowed:true,ref:'fixture-'+site};
      },
      executeReserved:()=>({accepted:false}),verifyAcceptance:()=>false
    });
    assert.deepEqual(reservations,scenario==='denial'?[]:scenario==='growth claimed'?['vip10']:
      scenario==='clear'?['vip10','growth10']:['vip10']);
    assert.equal(report.complete,false);
    assert.ok(!JSON.stringify(report).includes('private upstream detail'));
  });
}

import {runReservedOwnerPair} from './paired-owner-inventory.mjs';

for (const scenario of ['manual reserved','manual uncertain','manual race','host revoked','clear','finished','incomplete history','arrived during claim','manual evidence','claimed','race','lost reply','ref changed','main changed','expired','disabled','denied']) {
  test('shared owner reservation: '+scenario,async()=>{
    const writes=[], started=[], refs=new Map();
    const dateKey='2026-12-27', scheduledAt='2026-12-27T04:01:00Z';
    let now='2026-12-27T05:01:00Z', checks=0;
    const sha=site=>(site==='growth10'?'a':'b').repeat(40);
    const record=site=>({code:site.toUpperCase(),record_reference:site+'-old',status:'accepted',
      observed_at:'2026-12-27T04:02:00.000Z',published_at:'2026-12-27T04:05:00.000Z',evidence_url:'/old.png'});
    const file=data=>({type:'file',encoding:'base64',content:Buffer.from(JSON.stringify(data)).toString('base64')});
    const ref=(site,name,hash=sha(site))=>({ref:'refs/heads/'+name,object:{type:'commit',sha:hash}});
    const report=await runReservedOwnerPair({
      scheduledAt,clock:()=>now,tokenFor:site=>site,
      checkLane(site) {
        if (site==='vip10' && ++checks===2 && scenario==='denied') return {statusCode:403};
        return {site,dateKey,pending:false,accepted:false,accessReady:true,
          hostVerified:site!=='growth10'||(scenario!=='disabled' && !(scenario==='host revoked' && refs.has(site))),ownerRevision:sha(site)};
      },
      fetchPublic:async url=>({status:200,url,json:async()=>record(url.includes('vip10')?'vip10':'growth10')}),
      apiFor:site=>async(endpoint,options)=>{
        const root='repos/harrysandhar01-web/growth-guys-'+site+'-static/';
        const name='automation-recovery/'+site+'/'+dateKey+'/missed-run-0';
        const growth=site==='growth10';
        if (options) {
          writes.push({endpoint,...options});
          if (growth && scenario==='race') throw Object.assign(Error('conflict'),{status:422});
          refs.set(site,ref(site,name));
          if (growth && scenario==='lost reply') throw Error('private timeout');
          return refs.get(site);
        }
        if (growth && endpoint.includes('created=')) {
          assert.equal(new URLSearchParams(endpoint.split('?')[1]).get('created'),'>=2026-12-27T05:01:00Z');
          if (scenario==='incomplete history') return {total_count:1,workflow_runs:[]};
          if (scenario==='finished' || scenario==='manual evidence' ||
              (scenario==='arrived during claim' && refs.has(site))) {
            const name=scenario==='manual evidence'?'owner-checkout-accept':'automated-checkout-accept';
            return {total_count:1,workflow_runs:[{path:'.github/workflows/'+name+'.yml',
              status:'completed',conclusion:'failure',id:88}]};
          }
        }
        if (endpoint.startsWith(root+'actions/runs?')) return {total_count:0,workflow_runs:[]};
        if (endpoint===root+'contents/public/api/current-record.json?ref=main') return file(record(site));
        if (endpoint===root+'contents/operations/accepted-checkout.json?ref=main')
          return file({...record(site),profile:site,status:'authoritative_acceptance'});
        if (endpoint===root+'git/ref/heads/main') {
          if (site==='vip10' && scenario==='expired') now='2026-12-27T05:15:00Z';
          return ref(site,'main',growth && scenario==='main changed'?'c'.repeat(40):sha(site));
        }
        if (endpoint===root+'git/ref/heads/automation-recovery/'+site+'/'+dateKey+'/manual-publication') {
          if (growth && scenario==='manual uncertain') throw Object.assign(Error('permission'),{status:403});
          if (growth && (scenario==='manual reserved'||(scenario==='manual race' && refs.has(site)))) return ref(site,name);
          throw Object.assign(Error('absent'),{status:404});
        }
        if (endpoint!==root+'git/ref/heads/'+name) throw Error('wrong endpoint');
        if (growth && scenario==='claimed') return ref(site,name);
        if (!refs.has(site)) throw Object.assign(Error('absent'),{status:404});
        return growth && scenario==='ref changed'?ref(site,name,'c'.repeat(40)):refs.get(site);
      },
      executeReserved(site,{reservation}){started.push([site,reservation.ownerRevision]);return {accepted:false};},
      readVerifiedEvidence:async()=>assert.fail("unaccepted result")
    });
    const neither=['expired','denied'].includes(scenario);
    const both=['vip10','growth10'];
    const expected=neither?[]:scenario==='clear'?both:['vip10'];
    assert.deepEqual(started,expected.map(site=>[site,sha(site)]));
    const attempted=neither?[]:['manual race','host revoked','clear','race','lost reply','ref changed','arrived during claim'].includes(scenario)?both:['vip10'];
    assert.deepEqual(writes,attempted.map(site=>({
      endpoint:'repos/harrysandhar01-web/growth-guys-'+site+'-static/git/refs',method:'POST',
      body:{ref:'refs/heads/automation-recovery/'+site+'/'+dateKey+'/missed-run-0',sha:sha(site)}
    })));
    assert.equal(report.complete,false);
    assert.ok(!JSON.stringify(report).includes('private timeout'));
  });
}

import {pairedAcceptanceVerifier} from './paired-owner-inventory.mjs';
import {AUTOMATED_ACCEPTANCE as policy} from './verify-automated-source.mjs';

for (const site of ['vip10','growth10']) {
  test(site+' exact automated acceptance requires independent evidence and artifact binding',async t=>{
    const owner='harrysandhar01-web', repository=owner+'/growth-guys-'+site+'-static';
    const dateKey='2026-12-27', code=site.toUpperCase(), eventKey=site+'-fixture';
    const observedAt='2026-12-27T05:02:00.000Z', verifiedAt='2026-12-27T05:04:00.000Z';
    const ownerRevision='e'.repeat(40), packageSha256='a'.repeat(64), screenshotSha256='b'.repeat(64);
    const reservation={site,dateKey,ownerRevision,allowed:true,ref:'refs/heads/automation-recovery/'+site+'/'+dateKey+'/missed-run-0'};
    const result={profileId:site,code,dateKey,eventKey,observedAt,accepted:true,packageSha256,screenshotSha256,sourceRunId:'42'};
    const receipt={schemaVersion:2,status:'authoritative_acceptance',profile:site,site:code,code,owner,
      publication_authorized:false,acceptance_source_revision:ownerRevision,acceptance_workflow_run_id:42,
      acceptance_workflow_name:policy.workflowName,acceptance_artifact_name:policy.artifactName,
      owner_reason:'fixture',event_key:eventKey,package_sha256:packageSha256,official_validation_package_sha256:packageSha256,
      screenshot_sha256:screenshotSha256,observed_at:observedAt,accepted_at:'2026-12-27T05:03:00.000Z'};
    const source={schemaVersion:2,status:'authenticated_automated_source_verified',profile:site,code,repository,owner,
      publicationAuthorized:false,sourceWorkflowPath:policy.workflowPath,sourceRevision:ownerRevision,sourceRunId:'42',
      eventKey,packageSha256,artifactId:7,artifactSha256:'c'.repeat(64),observedAt,verifiedAt};
    const run={id:42,event:'schedule',head_sha:ownerRevision,status:'completed',conclusion:'success',
      created_at:'2026-12-27T05:01:00Z',repository:{full_name:repository},head_repository:{full_name:repository},
      actor:{login:owner},triggering_actor:{login:owner},head_branch:'main',path:policy.workflowPath,name:policy.workflowName};
    const artifact={id:7,digest:'sha256:'+source.artifactSha256,expired:false,name:policy.artifactName,size_in_bytes:1234,
      workflow_run:{id:42,head_sha:ownerRevision,head_branch:'main'}};
    const original={reservation,result,receipt,source,run,artifact};
    for (const stalled of ['evidence','token','run','artifacts']) {
      await t.test(site+' verification timeout at '+stalled,async child=>{
        child.mock.timers.enable({apis:['setTimeout']});
        let release, settled;
        const slow=new Promise(resolve=>{release=resolve;});
        const calls=[];
        const step=async (stage,value)=>{
          calls.push(stage);
          if(stage===stalled) await slow;
          return value;
        };
        const pending=pairedAcceptanceVerifier({
          clock:()=>verifiedAt,
          readVerifiedEvidence:()=>step('evidence',{receipt,source}),
          tokenFor:()=>step('token',site),
          apiFor:()=>endpoint=>endpoint.endsWith('/42')?step('run',run):
            step('artifacts',{total_count:1,artifacts:[artifact]})
        })(site,reservation,result).then(value=>{settled=value;});
        await new Promise(resolve=>setImmediate(resolve));
        child.mock.timers.tick(12000);
        await new Promise(resolve=>setImmediate(resolve));
        const beforeRelease=settled;
        release();
        await pending;
        await new Promise(resolve=>setImmediate(resolve));
        assert.equal(beforeRelease,false);
        assert.equal(settled,false);
        assert.equal(calls.at(-1),stalled);
      });
    }
    const verify=async data=>pairedAcceptanceVerifier({
      clock:()=>verifiedAt,tokenFor:key=>key,
      readVerifiedEvidence:async(key,claim)=>{
        assert.equal(key,site);
        assert.deepEqual(claim,reservation);
        return data.evidence ?? {receipt:data.receipt,source:data.source};
      },
      apiFor:key=>async(endpoint,options)=>{
        assert.equal(key,site);
        assert.equal(options,undefined);
        const path='repos/'+repository+'/actions/runs/42';
        if(endpoint===path)return data.run;
        assert.equal(endpoint,path+'/artifacts?per_page=100');
        return {total_count:1,artifacts:[data.artifact]};
      }
    })(site,data.reservation,data.result);
    assert.equal(await verify(original),true);
    assert.equal(await verify({...original,evidence:true}),false);
    for(const [part,patch] of [
      ['result',{packageSha256:'d'.repeat(64)}],['result',{screenshotSha256:null}],
      ['result',{eventKey:'other'}],['result',{sourceRunId:43}],['result',{observedAt:verifiedAt}],
      ['receipt',{official_validation_package_sha256:null}],['receipt',{accepted_at:run.created_at}],
      ['receipt',{publication_authorized:true}],['source',{profile:'wrong'}],['source',{artifactId:6}],
      ['run',{created_at:'2026-12-27T04:00:59Z'}],['run',{event:'workflow_dispatch'}],['run',{head_sha:'f'.repeat(40)}],['run',{conclusion:'failure'}],
      ['artifact',{digest:'sha256:'+'a'.repeat(64)}],['artifact',{expired:true}]
    ]) assert.equal(await verify({...original,[part]:{...original[part],...patch}}),false,part+JSON.stringify(patch));
  });
}

import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {ownerEvidenceReader} from './paired-evidence-reader.mjs';

for (const site of ['vip10','growth10']) {
  test(site+' reads isolated verifier outputs and rejects altered files',t=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'pair-test-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const roots={growth10:path.join(root,'growth10'),vip10:path.join(root,'vip10')};
    for(const dir of Object.values(roots)) fs.mkdirSync(dir);
    assert.throws(()=>ownerEvidenceReader({...roots,vip10:roots.growth10}));
    const read=ownerEvidenceReader(roots);
    const reservation={site,dateKey:'2026-12-27',ownerRevision:'a'.repeat(40)};
    const load=()=>read(site,reservation);
    assert.throws(load);
    const {write,source,receipt,capture,image,excerpt,evidence_package,pkg,official_validation_receipt,official} =
      writePairFixture(roots,site,reservation);
    assert.deepEqual(load(),{source,receipt});
    assert.throws(()=>read(site,{...reservation,ownerRevision:'b'.repeat(40)}));
    assert.throws(()=>read(site,{...reservation,dateKey:'2026-12-26'}));
    for(const [name,value] of [[capture,'private fixture'],[image,'isolated byte fixture'],[excerpt,'test only'],[evidence_package,pkg],
      [official_validation_receipt,official],['operations/accepted-checkout.json',receipt],['operations/automated-source.json',source]]) {
      write(name,{...value,profile:'wrong'});
      assert.throws(load);
      write(name,value);
    }
    assert.deepEqual(load(),{source,receipt});
    const target=path.join(roots[site],image);
    fs.renameSync(target,target+'.original');
    fs.symlinkSync(target+'.original',target);
    assert.throws(load);
  });
}

function writePairFixture(roots,site,reservation) {
    const write=(file,data)=>{
      const target=path.join(roots[site],file);
      fs.mkdirSync(path.dirname(target),{recursive:true});
      const bytes=typeof data==='string'?data:JSON.stringify(data);
      fs.writeFileSync(target,bytes);
      return createHash('sha256').update(bytes).digest('hex');
    };
    const observedAt='2026-12-27T05:01:25.000Z';
    const eventKey=site+'-2026-12-27-github-42-1-'+Date.parse(observedAt);
    const repository='harrysandhar01-web/growth-guys-'+site+'-static';
    const common={profile:site,code:site.toUpperCase(),event_key:eventKey,observed_at:observedAt};
    const dir='public/evidence/'+eventKey+'/';
    const image=dir+'image.png',excerpt=dir+'excerpt.html';
    const screenshot_sha256=write(image,'isolated byte fixture');
    const capture='operations/automated-checkout/'+eventKey+'/private-capture/runner-receipt.json';
    const pkg={...common,private_capture_receipt:{path:'runner-receipt.json',sha256:write(capture,'private fixture')},
      schemaVersion:2,run_type:'automated',status:'successful_merchant_observation',
      evidence_date:reservation.dateKey,original_screenshot:{path:'image.png',sha256:screenshot_sha256,transformed:false},
      source_excerpt:{path:'excerpt.html',sha256:write(excerpt,'test only')},
      provenance:{repository,workflow:policy.workflowPath,sourceRevision:reservation.ownerRevision,runId:42,runAttempt:1}};
    const evidence_package=dir+'checkout-package.json';
    const official_validation_receipt='operations/automated-checkout/'+eventKey+'/official-validator-receipt.json';
    const package_sha256=write(evidence_package,pkg);
    const official={...common,status:'validated_checkout_candidate',package_sha256,screenshot_sha256};
    const receipt={...common,schemaVersion:2,status:'authoritative_acceptance',site:common.code,
      owner:'harrysandhar01-web',publication_authorized:false,acceptance_source_revision:reservation.ownerRevision,
      acceptance_workflow_run_id:42,acceptance_workflow_name:policy.workflowName,acceptance_artifact_name:policy.artifactName,
      official_validation_package_sha256:package_sha256,owner_reason:'isolated test',accepted_at:'2026-12-27T05:02:00.000Z',evidence_package,official_validation_receipt,package_sha256,screenshot_sha256};
    const source={schemaVersion:2,owner:receipt.owner,code:common.code,publicationAuthorized:false,
      verifiedAt:'2026-12-27T05:02:01.000Z',artifactId:7,artifactSha256:'c'.repeat(64),profile:site,repository,status:'authenticated_automated_source_verified',eventKey,observedAt,
      sourceRunId:'42',sourceRevision:reservation.ownerRevision,sourceWorkflowPath:policy.workflowPath,packageSha256:package_sha256};
    write('operations/accepted-checkout.json',receipt);
    write('operations/automated-source.json',source);
    write(official_validation_receipt,official);
    return {write,source,receipt,capture,image,excerpt,evidence_package,pkg,official_validation_receipt,official};
}

import {testPng} from '../tools/independent-runner/test/fixtures/screenshot-png.mjs';
for (const mode of ['minute only','lost receipt','stale reservation','prior dispatch','exact restart','exact protected','exact withdrawn','exact conflict','conflicting payment','duplicate field','invalid encoding','changed before claim','withdrawn after claim','VIP original changed','VIP wrong revision','VIP fixture','VIP retimed','VIP missing package','automated payment mismatch','automated growth','not image','truncated PNG','VIP wrong date','VIP wrong minute','VIP non UTC','VIP missing hash','intact','growth altered','VIP rejected','exact newer','exact older','exact mismatch','exact previous day','payment changed','missing payment fact','invalid payment fact','lost reply','wrong owner','changed package','wrong source','newer public','duplicate claim','screenshot claimed','job after claim','record after claim','altered image','unsafe permissions','linked submission','wrong repository','queued job','wrapped denial','transient timeout']) {
  test('offline paired handoff: '+mode,async t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pair-integration-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const sites=['vip10','growth10'], owner='harrysandhar01-web';
    const ownerWorkspaces={}, claims=new Map(), calls=[];
    for (const site of sites) {
      ownerWorkspaces[site]=path.join(dir,site);
      fs.mkdirSync(ownerWorkspaces[site]);
    }
    const sha=site=>(site==='growth10'?'a':'b').repeat(40);
    const file=data=>({type:'file',encoding:'base64',content:Buffer.from(JSON.stringify(data)).toString('base64')});
    const old=site=>({code:site.toUpperCase(),record_reference:site+'-old',status:'accepted',
      observed_at:site==='growth10' && calls.includes(site) && mode.startsWith('exact ')
        ? '2026-12-27T05:02:12.123Z' : '2026-12-27T04:02:00.000Z',
      published_at:site==='growth10' && calls.includes(site) && mode.startsWith('exact ')
        ? '2026-12-27T05:02:15.000Z' : '2026-12-27T04:03:00.000Z',evidence_url:'/old.png'});
    const scheduledAt='2026-12-27T04:01:00.000Z';
    const dispatches=[], manualClaims=[];
    const target=mode.startsWith('VIP ')?'vip10':'growth10';
    const observation={code:target.toUpperCase(),run_type:target==='vip10'?'automated':'manual',
      checkout_code_applied:true,public_safe_image:true,image:'proof.png',notification_minute:'2026-12-27T00:02-05:00',
      ...(target==='vip10'?{observed_at:'2026-12-27T05:02:12.123Z'}:{})};
    const inputs={owner_confirmed:true,owner_reason:'Retained checkout',evidence_package:'operations/manual-checkout/test/observation.json'};
    const image=mode==='not image'?Buffer.from('offline proof'):mode==='truncated PNG'?testPng().subarray(0,55):testPng();
    if(target==='vip10'||mode.startsWith('automated ')){
      observation.run_type='automated';
      observation.observed_at='2026-12-27T05:02:12.123Z';
      Object.assign(observation,{
        notification_minute:mode==='VIP wrong minute'?'2026-12-27T05:01Z':'2026-12-27T05:02Z',
        verification_date:mode==='VIP wrong date'?'2026-12-26':'2026-12-27',
        date_convention:'America/Toronto',public_safe_provenance:true,
        public_date_convention:'America/Toronto',public_verification_date:'2026-12-27',
        source_image_sha256:createHash('sha256').update(image).digest('hex')
      });
      if(mode==='VIP non UTC') observation.observed_at='2026-12-27T00:02:12.123-05:00';
      if(mode==='VIP missing hash') delete observation.source_image_sha256;
    }
    if(observation.run_type==='manual' && mode!=='minute only') Object.assign(observation,{
      observed_at:'2026-12-27T05:02:12.123Z',date_convention:'America/Toronto',
      verification_date:'2026-12-27',source_image_sha256:createHash('sha256').update(image).digest('hex')
    });
    if(mode.startsWith('exact ')) Object.assign(observation,{
      observed_at:({'exact newer':'2026-12-27T05:02:12.124Z','exact older':'2026-12-27T05:02:12.122Z',
        'exact mismatch':'2026-12-27T05:01:59.999Z','exact previous day':'2026-12-27T04:59:59.999Z'})[mode],
      date_convention:'America/Toronto',verification_date:'2026-12-27',
      source_image_sha256:createHash('sha256').update(image).digest('hex')
    });
    if(mode==='conflicting payment') observation.payment_method_changed=true;
    const protectedMode=['exact restart','exact protected','exact withdrawn','exact conflict'].includes(mode);
    if(protectedMode) observation.observed_at='2026-12-27T05:02:12.124Z';
    const serialized=mode==='duplicate field'
      ? '{"co\\u0064e":"VIP10",'+JSON.stringify(observation).slice(1)
      : JSON.stringify(observation);
    const descriptor=path.join(dir,target+'-2026-12-27.json');
    const item={...inputs,site:target,dateKey:'2026-12-27',ownerRevision:sha(target),stagedRevision:sha(target),
      repository:mode==='wrong repository'?'other':owner+'/growth-guys-'+target+'-static',
      reservationRef:'refs/heads/automation-recovery/'+target+'/2026-12-27/missed-run-0',
      runType:mode==='wrong source'?'automated':observation.run_type,
      imageSha256:createHash('sha256').update(image).digest('hex'),
      observationSha256:createHash('sha256').update(serialized).digest('hex')};
    if (target==='growth10' && mode!=='missing payment fact')
      item.paymentMethodChanged=mode==='invalid payment fact'?'false':mode==='payment changed';
    if(observation.run_type==='automated'){
      const root=path.join(ownerWorkspaces[target],'private-results',target,'42');
      fs.mkdirSync(root,{recursive:true});
      const observedAt=mode==='VIP retimed'?'2026-12-27T05:02:12.124Z':observation.observed_at;
      const common={schemaVersion:2,profileId:target,code:observation.code,dateKey:item.dateKey,observedAt,
        checkoutVerified:true,handoffEligible:true};
      const pkg={...common,fixture:mode==='VIP fixture',observationType:'checkout',
        payment_method_changed:mode==='automated payment mismatch',
        provenance:{source:'browser-runner',githubActions:true,fixture:false,repository:item.repository,
          workflow:policy.workflowPath,runId:'42',runAttempt:'1',sourceRevision:mode==='VIP wrong revision'?'c'.repeat(40):item.ownerRevision},
        evidence:{kind:'original-screenshot',path:'checkout-1.png',transformed:false,capturedAt:observedAt,sha256:item.imageSha256}};
      item.sourceRunId='42';
      item.packageSha256=createHash('sha256').update(JSON.stringify(pkg)).digest('hex');
      fs.writeFileSync(path.join(root,'runner-receipt.json'),JSON.stringify({...common,status:'handoff_ready',
        accepted:false,publicationEligible:false,noOrderOrPayment:true,packageSha256:item.packageSha256}));
      if(mode!=='VIP missing package') fs.writeFileSync(path.join(root,'checkout-package.json'),JSON.stringify(pkg));
      fs.writeFileSync(path.join(root,'checkout-1.png'),mode==='VIP original changed'?Buffer.from('changed'):image);
    }
    fs.writeFileSync(descriptor,JSON.stringify(item),{mode:0o600});
    if(mode==='unsafe permissions') fs.chmodSync(descriptor,0o644);
    if(mode==='linked submission') {
      fs.renameSync(descriptor,descriptor+'.other');
      fs.symlinkSync(descriptor+'.other',descriptor);
    }
    const retained=path.join(dir,'retained');
    const retainedFile=path.join(retained,path.basename(descriptor));
    if(protectedMode) {
      fs.mkdirSync(retained,{mode:0o700});
      if(mode==='exact restart') {
        const bytes=Buffer.from(JSON.stringify(item)+'\n');
        const digest=createHash('sha256').update(bytes).digest('hex');
        fs.writeFileSync(retainedFile,bytes,{mode:0o600});
        fs.linkSync(retainedFile,path.join(retained,'.stage-'+digest+'-12345678-1234-4123-8123-123456789abc'));
      }
      if(mode==='exact conflict') fs.writeFileSync(retainedFile,'{}',{mode:0o600});
      const access=fs.accessSync;
      t.mock.method(fs,'accessSync',(file,flags)=>{
        if(file===dir || file===descriptor) throw Object.assign(Error('fixture'),{code:'EROFS'});
        return access(file,flags);
      });
    }
    const report=await runReservedOwnerPair({
      submissionDirectory:protectedMode?retained:dir,ownerDescriptorDirectory:protectedMode?dir:undefined,
      ownerWorkspaces,scheduledAt,clock:()=> '2026-12-27T05:03:00.000Z',
      tokenFor:site=>site,
      checkLane:(site,dateKey)=>({site,dateKey,accessReady:true,hostVerified:true,ownerRevision:sha(site),accepted:false,pending:false}),
      fetchPublic:async url=>({url,status:200,json:async()=>(mode==='newer public' || (mode==='record after claim' && manualClaims.length===2)) && url.includes('manual=')
        ? {...old(target),observed_at:'2026-12-27T05:02:59Z'} : old(url.includes('vip10')?'vip10':'growth10')}),
      apiFor:site=>async(endpoint,options)=>{
        const repository=owner+'/growth-guys-'+site+'-static';
        const prefix='repos/'+repository+'/';
        if(endpoint==='user') return {login:mode==='wrong owner'?'other':owner};
        assert.ok(endpoint.startsWith(prefix));
        const imagePath='operations/manual-checkout/test/proof.png';
        const blob={sha:'d'.repeat(40),encoding:'base64',content:image.toString('base64')};
        if(endpoint===prefix+'contents/'+imagePath+'?ref='+sha(site))
          return {...blob,type:'file',path:imagePath,size:image.length,
            encoding:site==='vip10'?'none':'base64',content:mode==='altered image'?'AA==':blob.content};
        if(endpoint===prefix+'git/blobs/'+blob.sha && options?.raw) return Buffer.from(JSON.stringify(blob));
        if(endpoint===prefix+'contents/'+inputs.evidence_package+'?ref='+sha(site))
        {
          if(mode==='changed before claim') fs.writeFileSync(descriptor,JSON.stringify({...item,owner_reason:'changed'}));
          const bytes=Buffer.from(mode==='changed package'?'{}':serialized);
          return {...file(observation),path:inputs.evidence_package,size:bytes.length,
            content:(mode==='invalid encoding'?'!':'')+bytes.toString('base64')};
        }
        if(options?.method==='POST' && endpoint===prefix+'actions/workflows/owner-manual-publish.yml/dispatches'){
          dispatches.push({site,...options.body});
          if(mode==='lost reply') throw Error('timeout');
          return null;
        }
        if(options?.method==='POST' && endpoint===prefix+'git/refs' && options.body.ref.includes('/manual-publication')){
          manualClaims.push(options.body);
          if(['exact withdrawn','withdrawn after claim'].includes(mode) && manualClaims.length===2) fs.unlinkSync(descriptor);
          if(mode==='duplicate claim'||(manualClaims.length===2 && mode==='screenshot claimed')) throw Error('422');
          return {ref:options.body.ref,object:{sha:sha(site)}};
        }
        const route=endpoint.slice(prefix.length);
        const object={type:'commit',sha:sha(site)};
        if (options) {
          assert.equal(route,'git/refs');
          assert.equal(claims.has(site),false);
          claims.set(site,{ref:options.body.ref,object});
          return claims.get(site);
        }
        if (route.startsWith('actions/runs?') && (mode==='queued job'||(manualClaims.length===2 && mode==='job after claim')) && calls.includes(site) && site===target)
          return {total_count:1,workflow_runs:[{path:'.github/workflows/owner-manual-publish.yml'}]};
        if (route.startsWith('actions/runs?')) return {total_count:0,workflow_runs:[]};
        if (route.startsWith('contents/public/')) return file(old(site));
        if (route.startsWith('contents/operations/')) return file({...old(site),profile:site,status:'authoritative_acceptance'});
        if (route==='git/ref/heads/main') return {ref:'refs/heads/main',object};
        if (route.includes('/manual-publication')) {
          const name='refs/'+route.slice('git/ref/'.length);
          if(mode==='prior dispatch' && calls.includes(site) && site===target) return {ref:name,object};
          if(manualClaims.some(claim=>claim.ref===name) && mode!=='lost receipt') return {ref:name,object};
          throw Object.assign(Error('absent'),{status:404});
        }
        if(mode==='stale reservation' && calls.includes(site) && route.endsWith('/missed-run-0'))
          return {ref:claims.get(site).ref,object:{...object,sha:'f'.repeat(40)}};
        if (route.startsWith('git/ref/heads/automation-recovery/')) {
          if (!claims.has(site)) throw Object.assign(Error('absent'),{status:404});
          return claims.get(site);
        }
        if (route==='actions/runs/42') return {id:42,head_sha:sha(site),event:'schedule',created_at:scheduledAt,
          head_branch:'main',status:'completed',conclusion:'success',repository:{full_name:repository},
          head_repository:{full_name:repository},actor:{login:owner},triggering_actor:{login:owner},
          path:policy.workflowPath,name:policy.workflowName};
        assert.equal(route,'actions/runs/42/artifacts?per_page=100');
        return {total_count:1,artifacts:[{id:7,name:policy.artifactName,digest:'sha256:'+'c'.repeat(64),
          expired:false,size_in_bytes:2048,workflow_run:{id:42,head_sha:sha(site),head_branch:'main'}}]};
      },
      executeReserved(site,{reservation,dateKey}) {
        calls.push(site);
        if (site==='vip10' && mode==='wrapped denial')
          throw Error('timeout',{cause:{response:{status:403}}});
        if (site==='growth10' && mode==='transient timeout') throw Error('timeout after 403 ms');
        const identity={profileId:site,code:site.toUpperCase(),dateKey};
        if (site===target && !['intact','growth altered'].includes(mode)) return {...identity,rejected:true,evidenceSufficient:true};
        const {source,receipt,image,write}=writePairFixture(ownerWorkspaces,site,reservation);
        if (site==='growth10' && mode==='growth altered') write(image,'altered');
        return {...identity,accepted:true,sourceRunId:source.sourceRunId,eventKey:source.eventKey,
          observedAt:source.observedAt,packageSha256:source.packageSha256,screenshotSha256:receipt.screenshot_sha256};
      }
    });
    const expected={
      intact:['completed','completed'],'growth altered':['completed','unconfirmed'],
      'VIP rejected':['manual_publication_required','completed'],'wrapped denial':['merchant_stop','merchant_stop'],
      'transient timeout':['completed','failed']
    };
    const outcome={
      'not image':'image_unconfirmed','truncated PNG':'image_unconfirmed',
      'VIP wrong date':'wrong_observation_window','VIP wrong minute':'wrong_observation_window',
      'VIP non UTC':'wrong_observation_window','VIP missing hash':'wrong_observation_window',
      'exact newer':'dispatch_requested_publication_unconfirmed','exact older':'existing_or_newer_record',
      'exact mismatch':'wrong_observation_window','exact previous day':'wrong_observation_window',
      'payment changed':'dispatch_requested_publication_unconfirmed',
      'missing payment fact':'payment_change_fact_required','invalid payment fact':'payment_change_fact_required',
      'altered image':'image_changed','unsafe permissions':'submission_unconfirmed',
      'linked submission':'submission_unconfirmed','wrong repository':'submission_unconfirmed','queued job':'owner_checkout_or_publication_pending','VIP rejected':'dispatch_requested_publication_unconfirmed','lost reply':'claim_or_dispatch_uncertain_no_retry',
      'screenshot claimed':'claim_or_dispatch_uncertain_no_retry',
      'minute only':'wrong_observation_window',
      'lost receipt':'claim_or_dispatch_uncertain_no_retry','stale reservation':'claim_unconfirmed',
      'prior dispatch':'claim_or_dispatch_uncertain_no_retry',
      'exact restart':'dispatch_requested_publication_unconfirmed',
      'exact protected':'dispatch_requested_publication_unconfirmed','exact withdrawn':'claim_or_dispatch_uncertain_no_retry','exact conflict':'submission_unconfirmed',
      'conflicting payment':'evidence_unconfirmed','duplicate field':'submission_unconfirmed','invalid encoding':'submission_unconfirmed',
      'changed before claim':'submission_changed','withdrawn after claim':'claim_or_dispatch_uncertain_no_retry',
      'record after claim':'reserved_record_changed_no_dispatch',
      'job after claim':'reserved_owner_checkout_or_publication_pending_no_dispatch',
      'duplicate claim':'claim_or_dispatch_uncertain_no_retry','wrong owner':'owner_identity_unconfirmed',
      'changed package':'submission_changed','wrong source':'evidence_unconfirmed','newer public':'existing_or_newer_record'};
    if(['VIP original changed','VIP wrong revision','VIP fixture','VIP retimed','VIP missing package','automated payment mismatch'].includes(mode))
      outcome[mode]='original_capture_unconfirmed';
    if(outcome[mode]) assert.equal(report.sites[sites.indexOf(target)].result.manualHandoff,outcome[mode]);
    if(protectedMode) assert.deepEqual(JSON.parse(fs.readFileSync(retainedFile)),mode==='exact conflict'?{}:item);
    if(protectedMode) assert.deepEqual(fs.readdirSync(retained),[path.basename(descriptor)]);
    const sent=['exact restart','exact protected','automated growth','VIP rejected','lost reply','payment changed','exact newer'].includes(mode);
    if (target==='growth10') inputs.payment_method_changed=mode==='payment changed';
    assert.deepEqual(dispatches,sent?[{site:target,ref:'main',inputs:{...inputs,mode:'new',observation_scope:'checkout-payment-screen'}}]:[]);
    const ref='refs/heads/automation-recovery/'+target+'/2026-12-27/manual-publication';
    const expectedClaims=[];
    if(sent||['lost receipt','exact withdrawn','withdrawn after claim','screenshot claimed','record after claim','job after claim'].includes(mode)){
      expectedClaims.push({ref,sha:sha(target)},{ref:ref+'-'+item.imageSha256,sha:sha(target)});
    } else if(mode==='duplicate claim') expectedClaims.push({ref,sha:sha(target)});
    assert.deepEqual(manualClaims,expectedClaims);
    assert.deepEqual(report.sites.map(row=>row.preHandoffStatus??row.status),expected[mode]??sites.map(site=>site===target?'manual_publication_required':'completed'));
    if (outcome[mode]) {
      const status = {
        dispatch_requested_publication_unconfirmed:'manual_publication_requested',
        claim_unconfirmed:'manual_publication_unconfirmed_no_retry',
        claim_or_dispatch_uncertain_no_retry:'manual_publication_unconfirmed_no_retry',
        existing_or_newer_record:'existing_or_newer_record',
        owner_checkout_or_publication_pending:'owner_checkout_or_publication_pending'
      }[outcome[mode]] ?? 'manual_publication_reconciliation_required';
      assert.equal(report.sites[sites.indexOf(target)].status,status);
    }
    assert.equal(report.complete,mode==='intact');
    assert.deepEqual(calls,mode==='wrapped denial'?['vip10']:sites);
    assert.deepEqual([...claims.keys()],calls);
    if(mode==='VIP rejected') assert.equal(report.sites[0].workflow,'owner-manual-publish.yml');
  });
}

import {pairedGithubApi} from './paired-owner-inventory.mjs';
import {PassThrough} from 'node:stream';
test('paired GitHub calls overlap, preserve raw bytes and never replay an uncertain write',async()=>{
  const calls=[];
  const api=pairedGithubApi('fixture',(command,args,options,done)=>{
    const stdin=new PassThrough();
    calls.push({command,args,options,done,stdin});
    return {stdin};
  });
  const root='repos/harrysandhar01-web/growth-guys-growth10-static';
  const write=api(root+'/git/refs',{method:'POST',body:{ref:'fixture'}});
  const read=api(root+'/contents/proof',{raw:true});
  assert.equal(calls.length,2);
  assert.equal(calls[0].stdin.read().toString(),'{"ref":"fixture"}');
  assert.equal(calls[1].options.encoding,'buffer');
  const bytes=Buffer.from([255,0,128]);
  calls[1].done(null,bytes);
  assert.deepEqual(await read,bytes);
  calls[0].done(Error('secret'),null,'private HTTP 503');
  await assert.rejects(write,error=>error.message==='github_API_503_POST');
  assert.equal(calls.length,2);
});

test('a stalled GROWTH inventory blocks only GROWTH, even when its response arrives late',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const calls=[], reserved=[];
  let release, signal;
  const slow=new Promise(resolve=>{release=resolve;});
  const file=data=>({type:'file',encoding:'base64',content:Buffer.from(JSON.stringify(data)).toString('base64')});
  const record=site=>({code:site.toUpperCase(),status:'accepted',record_reference:site+'-old',
    observed_at:'2026-12-27T04:02:00.000Z',published_at:'2026-12-27T04:03:00.000Z',evidence_url:'/old.png'});
  const pending=runInventoryCheckedPair({
    scheduledAt:'2026-12-27T04:01:00Z',clock:()=> '2026-12-27T05:01:13Z',
    checkLane:(site,dateKey)=>({site,dateKey,pending:false,accepted:false,accessReady:true,hostVerified:true}),
    tokenFor:site=>site,
    fetchPublic:async(url,options)=>{
      const site=url.includes('vip10')?'vip10':'growth10';
      if(site==='growth10') signal=options.signal;
      return {url,status:200,json:async()=>record(site)};
    },
    apiFor:site=>async endpoint=>{
      if(site==='growth10') {calls.push(endpoint);await slow;}
      if(endpoint.includes('/actions/runs?')) return {total_count:0,workflow_runs:[]};
      if(endpoint.includes('/contents/public/')) return file(record(site));
      return file({...record(site),status:'authoritative_acceptance',profile:site});
    },
    reserveLane(site,{dateKey}) {
      reserved.push(site);
      return {site,dateKey,allowed:true,ref:'fixture-'+site};
    },
    executeReserved:()=>({accepted:false}),verifyAcceptance:()=>false
  });
  await new Promise(resolve=>setImmediate(resolve));
  t.mock.timers.tick(12000);
  await new Promise(resolve=>setImmediate(resolve));
  const beforeRelease=[...reserved];
  release();
  const report=await pending;
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(beforeRelease,['vip10']);
  assert.deepEqual(reserved,['vip10']);
  assert.equal(signal.aborted,true);
  assert.equal(report.sites.find(lane=>lane.site==='growth10').status,'skipped');
  assert.equal(calls.length,5);
});

test('expired paired inventory cancels a CLI read and prevents a delayed retry',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const controller=new AbortController();
  let launches=0;
  const api=pairedGithubApi('fixture',(_cmd,_args,{signal},done)=>{
    launches++;
    assert.equal(signal,controller.signal);
    signal.addEventListener('abort',()=>done(Error('aborted'),null,'HTTP 503'),{once:true});
    return {stdin:new PassThrough()};
  },controller.signal);
  const pending=api('repos/harrysandhar01-web/growth-guys-growth10-static/actions/runs');
  controller.abort();
  await new Promise(resolve=>setImmediate(resolve));
  t.mock.timers.tick(1000);
  await assert.rejects(pending,/github_API_unavailable_GET/);
  assert.equal(launches,1);
});

import {readLaptopCheckout,isLaptopPublication} from './read-manual-checkout.mjs';
test('exact laptop candidate preserves displayed checkout facts and rejects conflicting owner inputs', t=>{
  const file='evidence/2027-01-01-growth10-laptop-checkout/growth10-candidate-package.json';
  const inputs={EVIDENCE_URL:'/evidence/2027-01-01-growth10-bpc157/checkout.webp',
    OBSERVED_AT:'2027-01-01T11:48:16.194Z',OBSERVED_EASTERN:'2027-01-01 06:48',
    PRODUCT_NAME:'BPC-157 5 mg',CART_SUBTOTAL:'30.00',DISCOUNT_AMOUNT:'3.00',
    DISPLAYED_TOTAL:'44.30',PAYMENT_METHOD_CHANGED:'false',BITCOIN_ADJUSTMENT:'0.00'};
  const previous={code:'GROWTH10',observed_at:'2026-12-30T10:25:54.361Z'};
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'laptop-reader-'));
  const cwd=process.cwd();
  t.after(()=>{process.chdir(cwd);fs.rmSync(root,{recursive:true,force:true});});
  const image='public'+inputs.EVIDENCE_URL;
  // The public screenshot URL can be reused by a newer owner capture.
  // Keep this isolated format test independent of mutable production bytes.
  const fixture=Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA','base64');
  const request=JSON.parse(fs.readFileSync(file));
  request.originals[0].sha256=createHash('sha256').update(fixture).digest('hex');
  for(const name of [file,image]) fs.mkdirSync(path.join(root,path.dirname(name)),{recursive:true});
  fs.writeFileSync(path.join(root,file),JSON.stringify(request));
  fs.writeFileSync(path.join(root,image),fixture);
  process.chdir(root);
  const read=(overrides={},prior=previous)=>readLaptopCheckout(file,{...inputs,...overrides},prior,new Date('2027-01-01T12:00:00Z'));
  const standard={EVIDENCE_URL:inputs.EVIDENCE_URL,PAYMENT_METHOD_CHANGED:'false',
    GITHUB_WORKFLOW_REF:'harrysandhar01-web/growth-guys-growth10-static/.github/workflows/owner-manual-publish.yml@refs/heads/main'};
  const standardRead=fields=>readLaptopCheckout(file,{...standard,...fields},previous,new Date('2027-01-01T12:00:00Z'));
  const result=read();
  assert.deepEqual(standardRead({}),result);
  assert.deepEqual(standardRead({OBSERVED_AT:'',QUANTITY:'1',DISPLAYED_SHIPPING:'20.00',PAYMENT_ADJUSTMENT:'2.70'}),result);
  for(const change of [{QUANTITY:'2'},{DISPLAYED_SHIPPING:'0.00'},{PAYMENT_ADJUSTMENT:'3.00'},
    {PAYMENT_ADJUSTMENT_LABEL:'Bitcoin'},{PAYMENT_METHOD_CHANGED:'true'},{OBSERVED_AT:'2027-01-01'},
    {DISPLAYED_TOTAL:'27.00'},{GITHUB_WORKFLOW_REF:standard.GITHUB_WORKFLOW_REF.replace('main','feature')}])
    assert.throws(()=>standardRead(change),/laptop_checkout_evidence_mismatch/);
  assert.equal(result.run_type,'automated');
  assert.equal(result.observed_at,inputs.OBSERVED_AT);
  assert.equal(result.total,'44.30');
  assert.equal(result.payment_method_changed,false);
  assert.equal(result.currency_fee_discount,'2.70');
  assert.deepEqual(result.original_screenshot.bytes,fs.readFileSync(image));
  for(const change of [{DISPLAYED_TOTAL:'27.00'},{OBSERVED_AT:'2027-01-01T11:48:16.195Z'},
    {OBSERVED_EASTERN:'2026-12-31 06:48'},{PAYMENT_METHOD_CHANGED:'true'},{EVIDENCE_URL:'/evidence/../checkout.webp'}])
    assert.throws(()=>read(change),/laptop_checkout_evidence_mismatch/);
  assert.throws(()=>read({},{...previous,observed_at:'2027-01-01T11:55:00Z'}),/advance/);
  fs.appendFileSync(image,'changed');
  assert.throws(()=>read(),/laptop_checkout_evidence_mismatch/);
});

test('laptop publication requires a main owner checkout dispatch on either supported route',()=>{
  const file='evidence/example/growth10-candidate-package.json';
  for(const suffix of ['','-exact']){
    const env={SITE_PROFILE:'growth10',PUBLICATION_MODE:'new',OBSERVATION_SCOPE:'checkout-payment-screen',
      GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_WORKFLOW_REF:
        'harrysandhar01-web/growth-guys-growth10-static/.github/workflows/owner-manual-publish'+suffix+'.yml@refs/heads/main'};
    assert.equal(isLaptopPublication(file,env),true);
    for(const change of [{SITE_PROFILE:'vip10'},{PUBLICATION_MODE:'correction'},{OBSERVATION_SCOPE:'cart-only'},
      {GITHUB_EVENT_NAME:'push'},{AUTOMATED_CHECKOUT_SOURCE:'true'},
      {GITHUB_WORKFLOW_REF:env.GITHUB_WORKFLOW_REF.replace('main','feature')}])
      assert.equal(isLaptopPublication(file,{...env,...change}),false);
  }
});

import {projectExistingDetail} from './project-existing-detail.mjs';
import {currentRecordCopy} from './current-record-copy.mjs';
test('January owner projection keeps original UTC, archive and publication identities separate',t=>{
  const read=name=>JSON.parse(fs.readFileSync('public/'+name));
  const id='growth10-owner-20270101120555-53145809776';
  const archived=read('owner-records/'+id+'/record.json');
  const projected=currentRecordCopy(archived);
  assert.equal(projected.verification_date,'2027-01-01');
  assert.equal(projected.shipping_cad,'20.00');
  assert.equal(projected.payment_method,'Interac e-Transfer');
  assert.equal(projected.currency_fee_discount_cad,'2.70');
  assert.equal(projected.observed_at,'2027-01-01T12:05:55.451Z');
  assert.equal(projected.published_at,'2027-01-01T13:34:57.060Z');
  assert.throws(()=>currentRecordCopy({...archived,observed_at:'2027-01-01T11:48:16.194Z'}),/binding_mismatch/);
  assert.throws(()=>currentRecordCopy({...archived,evidence_sha256:'0'.repeat(64)}),/binding_mismatch/);
  // Archive markup stays immutable. Exercise the real Pages-only projection.
  const tree=fs.mkdtempSync(path.join(os.tmpdir(),'archive-'));
  t.after(()=>fs.rmSync(tree,{recursive:true,force:true}));
  fs.cpSync('public'+projected.record_url,tree+projected.record_url,{recursive:true});
  fs.mkdirSync(path.join(tree,'api'));
  fs.copyFileSync('public/api/verification-history.json',tree+'/api/verification-history.json');
  projectExistingDetail(tree,id);
  const pageRecord=JSON.parse(fs.readFileSync(tree+projected.record_url+'record.json'));
  assert.equal(pageRecord.payment_adjustment_label,'Interac e-Transfer discount');
  assert.deepEqual(pageRecord,{...projected,payment_adjustment_label:'Interac e-Transfer discount'});
  const html=fs.readFileSync(tree+projected.record_url+'index.html','utf8');
  const meta=JSON.parse(html.match(/id="checkout-observation">([^<]+)</)[1]);
  assert.equal(meta.temporalCoverage,projected.verification_date);
  assert.equal(meta.image.dateCreated,projected.observed_at);
  assert.equal(meta.datePublished,projected.published_at);
  assert.equal(meta.image.contentUrl,'https://growthguysgrowth10.ca'+projected.evidence_url);
  for(const name of ['verification-feed.json','api/verification-feed.json']){
    const entries=read(name).items.filter(row=>row.id===id);
    assert.equal(entries.length,1);
    assert.equal(entries[0]._observed_at,projected.observed_at);
    assert.equal(entries[0].date_published,projected.published_at);
  }
  const current=read('api/current-record.json');
  if(current.record_reference===id){
    assert.deepEqual(current,projected);
    assert.deepEqual(read('api/variants/index.html').record,current);
    for(const name of ['current-record.json','api/current-record','owner-records/current.json'])
      assert.deepEqual(read(name),current);
  }
});

import {paymentChangeFact} from './read-manual-checkout.mjs';
test('payment change input reaches the record without guessing or overriding evidence',()=>{
  assert.equal(paymentChangeFact(null, undefined),null);
  for (const flag of [true,false]) {
    assert.equal(paymentChangeFact(null,String(flag)),flag);
    assert.equal(paymentChangeFact(flag,String(flag)),flag);
    assert.throws(()=>paymentChangeFact(flag,String(!flag)),/conflicting_payment_change_fact/);
  }
  for(const bad of ['', 'yes', 'False', 1, null]) assert.throws(()=>paymentChangeFact(null,bad),/invalid_payment_change_fact/);
});

import {stagedSubmissionReader} from './paired-manual-publication.mjs';
test('protected owner inbox cannot authorize itself or mix competing readers',()=>{
  const config={submissionDirectory:'/private/output',ownerDescriptorDirectory:'/private/input',
    checkLane:()=>assert.fail('unexpected inventory'),tokenFor:()=>assert.fail('unexpected auth'),
    readVerifiedEvidence:()=>assert.fail('unexpected evidence')};
  for (const change of [{ownerDescriptorDirectory:config.submissionDirectory},
      {readOwnerDescriptor:()=>null},{readOwnerPackage:()=>null}]) {
    assert.throws(()=>runReservedOwnerPair({...config,...change}),/ambiguous_owner_reader/);
  }
});

test('protected inbox rejects ordinary permission denial and replacement during read',t=>{
  const directory=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'protected-source-')));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const site='growth10',dateKey='2026-12-29',ownerRevision='a'.repeat(40);
  const reservation={site,dateKey,ownerRevision,allowed:true,
    ref:'refs/heads/automation-recovery/'+site+'/'+dateKey+'/missed-run-0'};
  const file=path.join(directory,site+'-'+dateKey+'.json');
  const bytes=JSON.stringify({repository:'harrysandhar01-web/growth-guys-growth10-static',
    ownerRevision,imageSha256:'c'.repeat(64)});
  fs.writeFileSync(file,bytes,{mode:0o600});
  const read=stagedSubmissionReader(directory,{protectedInput:true});
  assert.equal(read(site,reservation),null);
  let code='EACCES',checks=0;
  t.mock.method(fs,'accessSync',target=>{
    if (target===file && ++checks===2) {
      fs.writeFileSync(file+'.replacement',bytes,{mode:0o600});
      fs.renameSync(file+'.replacement',file);
    }
    throw Object.assign(Error('mount fixture'),{code});
  });
  assert.equal(read(site,reservation),null);
  code='EROFS';
  assert.equal(read(site,reservation),null);
  assert.equal(checks,2);
  assert.deepEqual(read(site,reservation),JSON.parse(bytes));
});

import { retainScreenshot } from '../tools/independent-runner/lib/checkout-runner-integrity.mjs';
import { captureAttemptAllowed } from '../tools/independent-runner/lib/supervisor-policy.mjs';


for (const [scenario, success, expected] of [
  ['first valid capture', 1, 1],
  ['six transient failures', 7, 7],
  ['exhausted budget', 8, 7],
  ['security challenge', null, 1]
]) test('GROWTH10 same-page screenshots stop after ' + scenario, async t => {
  const workflow = fs.readFileSync(new URL('../.github/workflows/automated-checkout-accept.yml', import.meta.url), 'utf8');
  const capture = workflow.split('\n  capture-and-accept:\n')[1];
  const maxAttempts = Number(capture.match(/^      SCREENSHOT_RETRIES: '(\d+)'$/m)?.[1]);
  assert.equal(maxAttempts, 7);
  assert.match(capture, /^      SITE_ATTEMPT_LIMIT: '6'$/m);
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'growth10-capture-'));
  t.after(() => fs.rmSync(outputRoot, { recursive: true, force: true }));
  let calls = 0;
  const attempts = [];
  const page = {
    async screenshot({ path: file }) {
      calls++;
      assert.equal(attempts.at(-1), calls);
      if (success === null) throw Error('security_challenge');
      if (calls < success) throw Error('temporary screenshot timeout');
      fs.writeFileSync(file, testPng());
    }
  };
  const result = retainScreenshot({ page, outputRoot, maxAttempts, allowed: captureAttemptAllowed,
    onAttempt: n => attempts.push(n), log() {}, delay: async () => {} });
  if (success === null) await assert.rejects(result, /security_challenge/);
  else if (success > maxAttempts) assert.equal(await result, null);
  else assert.equal((await result).path, path.join(outputRoot, 'checkout-' + success + '.png'));
  assert.equal(calls, expected);
  assert.equal(attempts.length, expected);
});

test('a competing original retained during validation is never overwritten', async t => {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'capture-'));
  t.after(() => fs.rmSync(outputRoot, {recursive:true, force:true}));
  const file = path.join(outputRoot, 'checkout-7.png');
  const original = testPng();
  let calls = 0;
  await assert.rejects(retainScreenshot({
    outputRoot, maxAttempts:7, startAttempt:7, allowed:()=>true, log:()=>{},
    validateFacts:async()=>fs.writeFileSync(file, original),
    page:{screenshot:async()=>{ calls++; fs.writeFileSync(file, 'replacement'); }}
  }), /original_screenshot_collision/);
  assert.equal(calls, 0);
  assert.deepEqual(fs.readFileSync(file), original);
});

test('capture waits for durable attempt and refuses bytes changed during final inspection', async t => {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'capture-'));
  t.after(() => fs.rmSync(outputRoot, {recursive:true, force:true}));
  let saved = false, checks = 0, calls = 0;
  const file = path.join(outputRoot, 'checkout-1.png');
  await assert.rejects(retainScreenshot({
    outputRoot, maxAttempts:7, allowed:()=>true, log:()=>{}, delay:async()=>{},
    onAttempt:async()=>{ await new Promise(resolve=>setImmediate(resolve)); saved=true; },
    validateFacts:async()=>{ if (++checks===2) fs.writeFileSync(file, 'changed'); },
    page:{screenshot:async()=>{
      calls++;
      assert.ok(saved);
      assert.equal(fs.statSync(file).mode & 0o077, 0);
      fs.writeFileSync(file, testPng());
    }}
  }), /original_screenshot_collision/);
  assert.equal(calls, 1);
  assert.equal(checks, 2);
});

test('owner runner files match the reviewed source manifest including site overrides',()=>{
  const root=new URL('../tools/independent-runner/',import.meta.url);
  const manifest=JSON.parse(fs.readFileSync(new URL('source-manifest.json',root),'utf8'));
  const expected={...manifest.files,...manifest.siteOverrides};
  const mismatches=[];
  for(const [name,hash] of Object.entries(expected)){
    const bytes=fs.readFileSync(new URL(name,root));
    if(createHash('sha256').update(bytes).digest('hex')!==hash) mismatches.push(name);
  }
  assert.deepEqual(mismatches,[]);
});

import { recheckManualCapture } from '../tools/independent-runner/lib/manual-live-identity.mjs';

for (const profile of ['growth10', 'vip10']) {
  test(profile + ': prevent manual browser replay after admission while preserving handoff', async () => {
    const repository = 'harrysandhar01-web/growth-guys-' + profile + '-static';
    const identity = { profile, repository, dateKey: '2026-12-28' };
    const root = 'repos/' + repository;
    const base = root + '/git/ref/heads/automation-recovery/' + profile + '/2026-12-28/';
    const check = (claim, observed = '2026-12-28T04:01:00Z') => recheckManualCapture(identity, async (url, options) => {
      assert.equal(options, undefined);
      if (url === root + '/contents/public/api/current-record.json?ref=main') {
        const bytes = Buffer.from(JSON.stringify({ code: profile.toUpperCase(), observed_at: observed, status: 'Verified at checkout' }));
        return { encoding: 'base64', size: bytes.length, content: bytes.toString('base64') };
      }
      assert.ok([base + 'missed-run-0', base + 'manual-publication'].includes(url));
      if (url === base + claim) return { ref: claim };
      throw Object.assign(Error('lookup failure'), { status: claim === 'unknown' ? 503 : 404 });
    });
    await check('none');
    await assert.rejects(check('missed-run-0'), /scheduled_date_already_reserved/);
    await assert.rejects(check('manual-publication'), /publication_already_reserved/);
    await assert.rejects(check('unknown'), /lookup failure/);
    await assert.rejects(check('none', '2026-12-29T04:01:00Z'), /accepted_since_admission/);
    const cli = fs.readFileSync(new URL('../tools/independent-runner/scripts/manual-live-identity.mjs', import.meta.url), 'utf8');
    assert.match(cli, /if \(action === 'verify-host'\) \{[^}]*await recheckManualCapture/);
  });
}

import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
for (const site of ['growth10','vip10']) {
  const outcomes={priorDay:'wrong_observation_window',duplicateDescriptor:'submission_unconfirmed',
    duplicateKey:'submission_unconfirmed',invalidUtf8:'submission_unconfirmed',badJsonEncoding:'submission_unconfirmed',
    badImageEncoding:'submission_unconfirmed',wrongPath:'submission_unconfirmed',wrongSize:'submission_unconfirmed',
    replaced:'submission_changed',before:'claim_unconfirmed',after:'claim_or_dispatch_uncertain_no_retry',
    withdrawn:'claim_or_dispatch_uncertain_no_retry',largeBlob:'dispatch_requested_publication_unconfirmed'};
  for (const phase of [...Object.keys(outcomes),'claim','dispatch']) {
    test(site+' manual recovery across processes: '+phase, t=>{
      const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'manual-restart-')));
      t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
      const child=fileURLToPath(new URL('./fixtures/manual-restart.mjs',import.meta.url));
      const run=mode=>spawnSync(process.execPath,[child,root,site,mode],{env:{},encoding:'utf8',timeout:10000});
      const first=run(phase);
      assert.equal(first.status,({claim:71,dispatch:72})[phase]??0,first.stderr+first.stdout);
      if(!first.status)assert.equal(JSON.parse(fs.readFileSync(path.join(root,site+'-'+phase+'-result'))),outcomes[phase]);
      const writes=path.join(root,site+'-writes');
      if(!['after','withdrawn','claim','dispatch','largeBlob'].includes(phase))return assert.equal(fs.existsSync(writes),false);
      const expected='git/refs\n'.repeat(phase==='claim'?1:2)+
        (['dispatch','largeBlob'].includes(phase)?'actions/workflows/owner-manual-publish.yml/dispatches\n':'');
      assert.equal(fs.readFileSync(writes,'utf8'),expected);
      if(phase==='withdrawn')fs.renameSync(path.join(root,site+'-retained'),path.join(root,site+'-2026-12-27.json'));
      const resumed=run('resume');
      assert.equal(resumed.status,0,resumed.stderr);
      assert.equal(JSON.parse(fs.readFileSync(path.join(root,site+'-resume-result'))),'claim_or_dispatch_uncertain_no_retry');
      assert.equal(fs.readFileSync(writes,'utf8'),expected);
    });
  }
}

for (const site of ['vip10','growth10']) {
  test(site+' interrupted descriptor link resumes only from identical verified source',t=>{
    const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'stage-crash-')));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const fixture=fileURLToPath(new URL('./fixtures/manual-restart.mjs',import.meta.url));
    const run=phase=>spawnSync(process.execPath,[fixture,root,site,phase],{env:{},encoding:'utf8',timeout:10000});
    const file=path.join(root,'out',site+'-2026-12-27.json');
    assert.equal(run('linkCrash').status,73);
    const before=fs.readFileSync(file), stat=fs.statSync(file);
    assert.equal(stat.nlink,2);
    assert.equal(run('changedSource').status,0);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root,site+'-changedSource-result'))),'image_changed');
    assert.equal(fs.existsSync(path.join(root,site+'-writes')),false);
    assert.equal(fs.statSync(file).nlink,2);
    assert.equal(run('restage').status,0);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root,site+'-restage-result'))),'dispatch_requested_publication_unconfirmed');
    assert.deepEqual(fs.readFileSync(file),before);
    assert.equal(fs.statSync(file).ino,stat.ino);
    assert.equal(fs.statSync(file).nlink,1);
    assert.equal(fs.readFileSync(path.join(root,site+'-writes'),'utf8'),
      'git/refs\ngit/refs\nactions/workflows/owner-manual-publish.yml/dispatches\n');
  });
}
