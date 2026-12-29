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

for (const scenario of ['clear','pending','accepted','newer','partial','unavailable','vip claimed','denial']) {
  test('paired owner inventory: ' + scenario, async () => {
    const reservations = [], reads = [];
    const file = data => ({type:'file',encoding:'base64',content:Buffer.from(JSON.stringify(data)).toString('base64')});
    const old = '2026-12-27T04:02:00.000Z', fresh = '2026-12-28T04:02:00.000Z';
    const current = site => ({code:site.toUpperCase(),record_reference:site+'-original',status:'Verified at checkout',
      observed_at:scenario==='newer' && site==='growth10' ? fresh : old,
      published_at:old,evidence_url:'/evidence/original.png'});
    const report = await runInventoryCheckedPair({
      scheduledAt:'2026-12-28T04:01:00Z',clock:()=>fresh,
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
            (scenario==='vip claimed' && site==='vip10' && reservations.length);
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
    assert.deepEqual(reservations,scenario==='denial'?[]:scenario==='vip claimed'?['growth10']:
      scenario==='clear'?['growth10','vip10']:['vip10']);
    assert.equal(report.complete,false);
    assert.ok(!JSON.stringify(report).includes('private upstream detail'));
  });
}

import {runReservedOwnerPair} from './paired-owner-inventory.mjs';

const postClaimChanges = ['publication during claim','slow claimed ref','host lost','grant expired','new acceptance','new pending','changed revision','late ref change'];
const postClaimStops = ['returned denial','thrown denial'];
for (const scenario of [...postClaimChanges,...postClaimStops,'orphan publication','publication read failed','slow token','slow main','clear','finished','incomplete history','arrived during claim','manual evidence','claimed','race','lost reply','ref changed','main changed','expired','disabled','denied']) {
  test('shared owner reservation: '+scenario,async t=>{
    const delayed=scenario.startsWith('slow ');
    if (delayed) t.mock.timers.enable({apis:['setTimeout']});
    let release, tokens=0;
    const stalled=new Promise(resolve=>{release=resolve;});
    const writes=[], started=[], refs=new Map();
    const dateKey='2026-12-27', scheduledAt='2026-12-28T04:01:00Z';
    let now=scheduledAt, checks=0, inventoryAfterClaim=false;
    const sha=site=>(site==='growth10'?'a':'b').repeat(40);
    const record=site=>({code:site.toUpperCase(),record_reference:site+'-old',status:'accepted',
      observed_at:'2026-12-27T04:02:00.000Z',published_at:'2026-12-27T04:05:00.000Z',evidence_url:'/old.png'});
    const file=data=>({type:'file',encoding:'base64',content:Buffer.from(JSON.stringify(data)).toString('base64')});
    const ref=(site,name,hash=sha(site))=>({ref:'refs/heads/'+name,object:{type:'commit',sha:hash}});
    const pair=runReservedOwnerPair({
      scheduledAt,clock:()=>now,tokenFor:site=>
        site==='growth10' && ++tokens===3 && scenario==='slow token'?stalled.then(()=>site):site,
      checkLane(site) {
        if (site==='growth10' && ++checks===2 && scenario==='denied') return {statusCode:403};
        const state={site,dateKey,pending:false,accepted:false,accessReady:true,
          hostVerified:site!=='growth10'||scenario!=='disabled',ownerRevision:sha(site)};
        if (site==='growth10' && refs.has(site)) {
          if (scenario==='host lost') state.hostVerified=false;
          if (scenario==='grant expired') state.accessReady=false;
          if (scenario==='new acceptance') state.accepted=true;
          if (scenario==='new pending') state.pending=true;
          if (scenario==='changed revision') state.ownerRevision='c'.repeat(40);
          if (scenario==='returned denial') return {...state,cause:{response:{status:403}}};
          if (scenario==='thrown denial') throw Error('private timeout',{cause:{response:{status:403}}});
        }
        return state;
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
          if (refs.has(site)) inventoryAfterClaim=true;
          assert.equal(new URLSearchParams(endpoint.split('?')[1]).get('created'),'>=2026-12-28T04:01:00Z');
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
          if (growth && scenario==='slow main') await stalled;
          if (growth && scenario==='expired') now='2026-12-28T04:15:00Z';
          return ref(site,'main',growth && scenario==='main changed'?'c'.repeat(40):sha(site));
        }
        const publication=name.replace('missed-run-0','manual-publication');
        if (endpoint===root+'git/ref/heads/'+publication) {
          if (growth && scenario==='publication read failed') throw Object.assign(Error('unknown'),{status:503});
          if (growth && (scenario==='orphan publication' ||
              (scenario==='publication during claim' && refs.has(site)))) return ref(site,publication,'c'.repeat(40));
          throw Object.assign(Error('absent'),{status:404});
        }
        if (endpoint!==root+'git/ref/heads/'+name) throw Error('wrong endpoint');
        if (growth && scenario==='slow claimed ref' && refs.has(site)) await stalled;
        if (growth && scenario==='claimed') return ref(site,name);
        if (!refs.has(site)) throw Object.assign(Error('absent'),{status:404});
        return growth && (scenario==='ref changed' || (inventoryAfterClaim && scenario==='late ref change'))?ref(site,name,'c'.repeat(40)):refs.get(site);
      },
      executeReserved(site,{reservation}){started.push([site,reservation.ownerRevision]);return {accepted:false};},
      readVerifiedEvidence:async()=>assert.fail("unaccepted result")
    });
    if (delayed) {
      await new Promise(resolve=>setImmediate(resolve));
      t.mock.timers.tick(12000);
      await new Promise(resolve=>setImmediate(resolve));
      const beforeRelease=started.map(([site])=>site);
      release();
      await pair;
      assert.deepEqual(beforeRelease,['vip10']);
    }
    const report=await pair;
    const neither=['expired','denied'].includes(scenario);
    const both=['growth10','vip10'];
    if (postClaimStops.includes(scenario)) assert.deepEqual(report.sites.map(row=>row.status),['merchant_stop','merchant_stop']);
    const expected=neither||postClaimStops.includes(scenario)?[]:scenario==='clear'?both:['vip10'];
    assert.deepEqual(started,expected.map(site=>[site,sha(site)]));
    const attempted=neither?[]:postClaimStops.includes(scenario)?['growth10']:[...postClaimChanges,'clear','race','lost reply','ref changed','arrived during claim'].includes(scenario)?both:['vip10'];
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

for (const site of ['growth10','vip10']) {
  test(site+' exact automated acceptance requires independent evidence and artifact binding',async t=>{
    const owner='harrysandhar01-web', repository=owner+'/growth-guys-'+site+'-static';
    const dateKey='2026-12-27', code=site.toUpperCase();
    const observedAt='2026-12-28T04:02:00.000Z', verifiedAt='2026-12-28T04:04:00.000Z';
    const eventKey=[site,dateKey,'github',42,1,Date.parse(observedAt)].join('-');
    const ownerRevision='e'.repeat(40), packageSha256='a'.repeat(64), screenshotSha256='b'.repeat(64);
    const reservation={site,dateKey,ownerRevision,allowed:true,ref:'refs/heads/automation-recovery/'+site+'/'+dateKey+'/missed-run-0'};
    const result={profileId:site,code,dateKey,eventKey,observedAt,accepted:true,packageSha256,screenshotSha256,sourceRunId:'42'};
    const receipt={schemaVersion:2,status:'authoritative_acceptance',profile:site,site:code,code,owner,
      publication_authorized:false,acceptance_source_revision:ownerRevision,acceptance_workflow_run_id:42,
      acceptance_workflow_name:policy.workflowName,acceptance_artifact_name:policy.artifactName,
      owner_reason:'fixture',event_key:eventKey,package_sha256:packageSha256,official_validation_package_sha256:packageSha256,
      screenshot_sha256:screenshotSha256,observed_at:observedAt,accepted_at:'2026-12-28T04:03:00.000Z'};
    const source={schemaVersion:2,status:'authenticated_automated_source_verified',profile:site,code,repository,owner,
      publicationAuthorized:false,sourceWorkflowPath:policy.workflowPath,sourceRevision:ownerRevision,sourceRunId:'42',
      eventKey,packageSha256,artifactId:7,artifactSha256:'c'.repeat(64),observedAt,verifiedAt};
    const run={id:42,event:'schedule',head_sha:ownerRevision,status:'completed',conclusion:'success',
      created_at:'2026-12-28T04:01:00Z',repository:{full_name:repository},head_repository:{full_name:repository},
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
    for (const key of [eventKey.replace('12-27','12-26'),eventKey.replace('-42-','-43-'),
      eventKey.replace('-42-1-','-42-2-'),eventKey+'0']) {
      // Even a consistent set of files can belong to another scheduled event.
      assert.equal(await verify({...original,result:{...result,eventKey:key},
        receipt:{...receipt,event_key:key},source:{...source,eventKey:key}}),false,key);
    }
    assert.equal(await verify({...original,run:{...run,created_at:'2026-12-27T04:01:00Z'}}),false);
    for(const [part,patch] of [
      ['result',{packageSha256:'d'.repeat(64)}],['result',{screenshotSha256:null}],
      ['result',{eventKey:'other'}],['result',{sourceRunId:43}],['result',{observedAt:verifiedAt}],
      ['receipt',{official_validation_package_sha256:null}],['receipt',{accepted_at:run.created_at}],
      ['receipt',{publication_authorized:true}],['source',{profile:'wrong'}],['source',{artifactId:6}],
      ['run',{event:'workflow_dispatch'}],['run',{head_sha:'f'.repeat(40)}],['run',{conclusion:'failure'}],
      ['artifact',{digest:'sha256:'+'a'.repeat(64)}],['artifact',{expired:true}]
    ]) assert.equal(await verify({...original,[part]:{...original[part],...patch}}),false,part+JSON.stringify(patch));
  });
}

import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {ownerEvidenceReader} from './paired-evidence-reader.mjs';

for (const site of ['growth10','vip10']) {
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
    const observedAt='2026-12-28T04:01:25.000Z';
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
      official_validation_package_sha256:package_sha256,owner_reason:'isolated test',accepted_at:'2026-12-28T04:02:00.000Z',evidence_package,official_validation_receipt,package_sha256,screenshot_sha256};
    const source={schemaVersion:2,owner:receipt.owner,code:common.code,publicationAuthorized:false,
      verifiedAt:'2026-12-28T04:02:01.000Z',artifactId:7,artifactSha256:'c'.repeat(64),profile:site,repository,status:'authenticated_automated_source_verified',eventKey,observedAt,
      sourceRunId:'42',sourceRevision:reservation.ownerRevision,sourceWorkflowPath:policy.workflowPath,packageSha256:package_sha256};
    write('operations/accepted-checkout.json',receipt);
    write('operations/automated-source.json',source);
    write(official_validation_receipt,official);
    return {write,source,receipt,capture,image,excerpt,evidence_package,pkg,official_validation_receipt,official};
}

const ambiguousOwnerTimes={
  'public time without zone':'2026-12-27T21:03:00',
  'VIP impossible public date':'2026-11-31T21:02:00-07:00',
  'late date only':'2026-12-27',
  'VIP late missing zone':'2026-12-27T21:03:00'
};
const afterClaim=['VIP writable after claim','VIP withdrawn','late date only','VIP late missing zone','slow manual claim read','late VIP job','late owner job','late owner update','late public update','manual ref replaced','manual ref missing'];
const conflictingSources={
  'VIP browser previous cycle':{verification_date:'2026-12-26'},
  'VIP browser wrong minute':{notification_minute:'2026-12-27T21:01-07:00'},
  'VIP browser wrong offset':{notification_minute:'2026-12-27T21:02-08:00'},
  'VIP browser wrong hash':{source_image_sha256:'0'.repeat(64)},
  'VIP browser missing source':{source_task:''},
  'VIP wrong day exact':{public_verification_date:'2026-12-27'},
  'wrong digest exact':{source_image_sha256:'0'.repeat(64)},
  'wrong notification exact':{notification_minute:'2026-12-28T04:01Z'},
  'VIP missing precision exact':{observed_at:'2026-12-28T04:02:12Z'},
  'VIP null exact':{observed_at:null},
  'manual with UTC override':{public_date_convention:'UTC'},
  'VIP wrong day minute':{public_verification_date:'2026-12-27'},
  'wrong digest minute':{source_image_sha256:'0'.repeat(64)},
  'manual with browser route':{run_type:'manual',browser_route:'connected_laptop'},
  'implicit manual with source task':{run_type:undefined,source_task:'automated-checkout'},
  'VIP checkout with machine time':{run_type:'checkout'},
  'VIP public provenance with private fields':{public_safe_provenance:true,time_source:'browser'}
};
for (const mode of ['writable inbox','writable file','changed descriptor','growth exact','VIP exact','existing manual claim','VIP existing manual claim','VIP minute','growth minute','public time without zone','VIP impossible public date',...Object.keys(conflictingSources),...afterClaim,'slow manual dispatch','slow manual identity','owner duplicate image','owner digest missing','intact','growth altered','VIP rejected','lost reply','wrong owner','changed package','wrong source','newer public','duplicate claim','altered image','unsafe permissions','linked submission','wrong repository','queued job','wrapped denial','transient timeout']) {
  test('offline paired handoff: '+mode,async t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pair-integration-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const sites=['growth10','vip10'], owner='harrysandhar01-web';
    const ownerWorkspaces={}, claims=new Map(), calls=[];
    for (const site of sites) {
      ownerWorkspaces[site]=path.join(dir,site);
      fs.mkdirSync(ownerWorkspaces[site]);
    }
    const sha=site=>(site==='growth10'?'a':'b').repeat(40);
    const file=data=>({type:'file',encoding:'base64',content:Buffer.from(JSON.stringify(data)).toString('base64')});
    const old=site=>({code:site.toUpperCase(),record_reference:site+'-old',status:'accepted',
      observed_at:ambiguousOwnerTimes[mode] && site===target && calls.includes(site) &&
        (!afterClaim.includes(mode)||manualClaims.length) ? ambiguousOwnerTimes[mode] : '2026-12-27T04:02:00.000Z',
      published_at:'2026-12-27T04:03:00.000Z',evidence_url:'/old.png'});
    const scheduledAt='2026-12-28T04:01:00.000Z';
    const dispatches=[], manualClaims=[];
    const target=mode.startsWith('VIP ')||mode==='late VIP job'?'vip10':'growth10';
    const observation={code:target.toUpperCase(),run_type:target==='vip10'?'automated':'manual',
      checkout_code_applied:true,public_safe_image:true,image:'proof.png',notification_minute:'2026-12-27T21:02-07:00',
      ...(target==='vip10'?{observed_at:'2026-12-28T04:02:12.123Z'}:{})};
    const inputs={owner_confirmed:true,owner_reason:'Retained checkout',evidence_package:'operations/manual-checkout/test/observation.json'};
    const image=Buffer.from('offline proof');
    if(mode.endsWith(' minute') || mode.endsWith(' exact')) {
      delete observation.observed_at;
      Object.assign(observation,{run_type:'automated',public_safe_provenance:true,
        date_convention:'UTC',public_date_convention:'UTC',verification_date:'2026-12-28',
        public_verification_date:'2026-12-28',notification_minute:'2026-12-28T04:02Z',
        source_image_sha256:createHash('sha256').update(image).digest('hex')});
    }
    if(mode.endsWith(' exact')) observation.observed_at='2026-12-28T04:02:12.123Z';
    if(target==='vip10' && !observation.public_safe_provenance)
      Object.assign(observation,{verification_date:'2026-12-27',date_convention:'America/Vancouver',
        time_source:'My Browser offline',browser_route:'My Browser offline',source_task:'offline',
        source_image_sha256:createHash('sha256').update(image).digest('hex')});
    if(conflictingSources[mode]) Object.assign(observation,conflictingSources[mode]);
    const descriptor=path.join(dir,target+'-2026-12-27.json');
    const item={...inputs,site:target,dateKey:'2026-12-27',ownerRevision:sha(target),stagedRevision:sha(target),
      repository:mode==='wrong repository'?'other':owner+'/growth-guys-'+target+'-static',
      reservationRef:'refs/heads/automation-recovery/'+target+'/2026-12-27/missed-run-0',
      runType:mode==='wrong source'?'automated':observation.run_type??'manual',
      imageSha256:createHash('sha256').update(image).digest('hex'),
      observationSha256:createHash('sha256').update(JSON.stringify(observation)).digest('hex')};
    const originalDescriptor={...item};
    const fromDirectory=['writable inbox','writable file','VIP writable after claim','VIP withdrawn','growth exact','VIP minute'].includes(mode);
    const stage=fromDirectory||['changed descriptor','VIP withdrawn','growth exact','VIP exact','VIP minute','growth minute','VIP rejected'].includes(mode);
    const inbox=fromDirectory?fs.mkdtempSync(path.join(os.tmpdir(),'owner-input-')):null;
    const inputFile=inbox&&path.join(inbox,path.basename(descriptor));
    if(fromDirectory){
      t.after(()=>fs.rmSync(inbox,{recursive:true,force:true}));
      const access=fs.accessSync;
      // Simulate the kernel's read-only mount response without mounting anything.
      t.mock.method(fs,'accessSync',(target,flags)=>{
        if(flags===fs.constants.W_OK && [inbox,inputFile].includes(target) &&
           mode!=='writable inbox' && !(mode==='writable file' && target===inputFile) &&
           !(mode==='VIP writable after claim' && manualClaims.length))
          throw Object.assign(Error('read-only mount'),{code:'EROFS'});
        return access(target,flags);
      });
      fs.writeFileSync(inputFile,JSON.stringify(item),{mode:0o600});
    }
    if(!stage)fs.writeFileSync(descriptor,JSON.stringify(item),{mode:0o600});
    if(mode==='unsafe permissions') fs.chmodSync(descriptor,0o644);
    if(mode==='linked submission') {
      fs.renameSync(descriptor,descriptor+'.other');
      fs.symlinkSync(descriptor+'.other',descriptor);
    }
    const delayed=mode.startsWith('slow manual');
    if(delayed) t.mock.timers.enable({apis:['setTimeout']});
    let release,settled=false;
    const slow=new Promise(resolve=>{release=resolve;});
    const pair=runReservedOwnerPair({
      submissionDirectory:dir,
      ownerDescriptorDirectory:fromDirectory?inbox:undefined,
      readOwnerDescriptor:stage&&!fromDirectory?async(site,reservation)=>{
        assert.equal(site,target);
        assert.equal(reservation.ref,item.reservationRef);
        return item;
      }:undefined,
      ownerWorkspaces,scheduledAt,clock:()=> '2026-12-28T04:03:00.000Z',
      tokenFor:site=>site,
      checkLane:(site,dateKey)=>({site,dateKey,accessReady:true,hostVerified:true,ownerRevision:sha(site),accepted:false,pending:false}),
      fetchPublic:async url=>({url,status:200,json:async()=>(mode==='newer public' || (mode==='late public update' && manualClaims.length)) && url.includes('manual=')
        ? {...old(target),observed_at:'2026-12-28T04:02:59Z'} : old(url.includes('vip10')?'vip10':'growth10')}),
      apiFor:site=>async(endpoint,options)=>{
        const repository=owner+'/growth-guys-'+site+'-static';
        const prefix='repos/'+repository+'/';
        if(endpoint==='user' && mode==='changed descriptor' && fs.existsSync(descriptor))
          item.owner_reason='Changed by owner service';
        if(endpoint==='user' && mode==='slow manual identity') await slow;
        if(endpoint==='user') return {login:mode==='wrong owner'?'other':owner};
        assert.ok(endpoint.startsWith(prefix));
        const imagePath='operations/manual-checkout/test/proof.png';
        const blob={sha:'d'.repeat(40),encoding:'base64',content:image.toString('base64')};
        if(endpoint===prefix+'contents/'+imagePath+'?ref='+sha(site))
          return {...blob,type:'file',path:imagePath,size:image.length,
            encoding:site==='vip10'?'none':'base64',content:mode==='altered image'?'AA==':blob.content};
        if(endpoint===prefix+'git/blobs/'+blob.sha && options?.raw) return Buffer.from(JSON.stringify(blob));
        if(endpoint===prefix+'contents/'+inputs.evidence_package+'?ref='+sha(site)){
          const entry=file(mode==='changed package'?{}:observation);
          return {...entry,path:inputs.evidence_package,size:Buffer.from(entry.content,'base64').length};
        }
        if(options?.method==='POST' && endpoint===prefix+'actions/workflows/owner-manual-publish.yml/dispatches'){
          dispatches.push({site,...options.body});
          if(mode==='slow manual dispatch') await slow;
          if(mode==='lost reply') throw Error('timeout');
          return null;
        }
        if(options?.method==='POST' && endpoint===prefix+'git/refs' && options.body.ref.endsWith('/manual-publication')){
          manualClaims.push(options.body);
          if(mode==='VIP withdrawn') fs.unlinkSync(inputFile);
          if(mode==='duplicate claim') throw Error('422');
          return {ref:options.body.ref,object:{type:'commit',sha:sha(site)}};
        }
        const route=endpoint.slice(prefix.length);
        const object={type:'commit',sha:sha(site)};
        if (options) {
          assert.equal(route,'git/refs');
          assert.equal(claims.has(site),false);
          claims.set(site,{ref:options.body.ref,object});
          return claims.get(site);
        }
        if (route.endsWith('/manual-publication')) {
          if (site!==target || !manualClaims.length) {
            if (site===target && calls.includes(site) && mode.endsWith('existing manual claim'))
              return {ref:'refs/'+route.slice('git/ref/'.length),object};
            throw Object.assign(Error('absent'),{status:404});
          }
          if(mode==='slow manual claim read') await slow;
          if(mode==='manual ref missing') throw Object.assign(Error('absent'),{status:404});
          return {ref:manualClaims[0].ref,object:{...object,sha:mode==='manual ref replaced'?'f'.repeat(40):sha(site)}};
        }
        if (route.startsWith('actions/runs?') && (mode==='queued job' || (['late owner job','late VIP job'].includes(mode) && manualClaims.length)) && calls.includes(site) && site===target)
          return {total_count:1,workflow_runs:[{path:'.github/workflows/owner-manual-publish.yml'}]};
        if (route.startsWith('actions/runs?')) return {total_count:0,workflow_runs:[]};
        if (route.startsWith('contents/public/')) {
          const record=old(site);
          if(mode!=='owner digest missing') record.evidence_sha256=mode==='owner duplicate image'?item.imageSha256:'f'.repeat(64);
          if(mode==='late owner update' && manualClaims.length && site===target) record.record_reference='updated';
          return file(record);
        }
        if (route.startsWith('contents/operations/')) return file({...old(site),profile:site,status:'authoritative_acceptance'});
        if (route==='git/ref/heads/main') return {ref:'refs/heads/main',object};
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
        if (site==='growth10' && mode==='wrapped denial')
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
    if(delayed) {
      pair.then(()=>{settled=true;});
      await new Promise(resolve=>setImmediate(resolve));
      t.mock.timers.tick(12000);
      await new Promise(resolve=>setImmediate(resolve));
      const finished=settled;
      release();
      await pair;
      await new Promise(resolve=>setImmediate(resolve));
      assert.equal(finished,mode!=='slow manual dispatch');
    }
    const report=await pair;
    if(mode.startsWith('writable ')) assert.equal(fs.existsSync(descriptor),false);
    else if(stage)assert.deepEqual(JSON.parse(fs.readFileSync(descriptor)),{...originalDescriptor,observationDateKey:'2026-12-27'});
    const expected={
      intact:['completed','completed'],'growth altered':['unconfirmed','completed'],
      'VIP writable after claim':['completed','manual_publication_unconfirmed_no_retry'],
      'VIP withdrawn':['completed','manual_publication_unconfirmed_no_retry'],
      'late VIP job':['completed','owner_checkout_or_publication_pending'],
      'existing manual claim':['manual_publication_unconfirmed_no_retry','completed'],
      'VIP existing manual claim':['completed','manual_publication_unconfirmed_no_retry'],
      'growth exact':['manual_publication_requested','completed'],
      'VIP exact':['completed','manual_publication_requested'],
      'growth minute':['manual_publication_requested','completed'],
      'VIP minute':['completed','manual_publication_requested'],
      'VIP rejected':['completed','manual_publication_requested'],'wrapped denial':['merchant_stop','merchant_stop'],
      'transient timeout':['failed','completed']
    };
    const outcome={'writable inbox':'submission_unconfirmed','writable file':'submission_unconfirmed',
      'VIP writable after claim':'claim_or_dispatch_uncertain_no_retry','VIP withdrawn':'claim_or_dispatch_uncertain_no_retry','changed descriptor':'submission_changed','slow manual dispatch':'dispatch_requested_publication_unconfirmed','slow manual identity':'submission_unconfirmed','slow manual claim read':'claim_or_dispatch_uncertain_no_retry',
      'late VIP job':'owner_checkout_or_publication_pending','late owner job':'owner_checkout_or_publication_pending',
      'late owner update':'owner_public_record_disagreement','late public update':'existing_or_newer_record',
      'manual ref missing':'claim_or_dispatch_uncertain_no_retry','manual ref replaced':'claim_unconfirmed',
      'owner duplicate image':'existing_or_newer_record','owner digest missing':'owner_digest_unconfirmed',
      'altered image':'image_changed','unsafe permissions':'submission_unconfirmed',
      'linked submission':'submission_unconfirmed','wrong repository':'submission_unconfirmed','queued job':'owner_checkout_or_publication_pending','VIP rejected':'dispatch_requested_publication_unconfirmed','lost reply':'claim_or_dispatch_uncertain_no_retry',
      'duplicate claim':'claim_or_dispatch_uncertain_no_retry','wrong owner':'owner_identity_unconfirmed',
      'changed package':'submission_changed','wrong source':'evidence_unconfirmed','newer public':'existing_or_newer_record'};
    if(conflictingSources[mode] || ambiguousOwnerTimes[mode]) {
      outcome[mode]=ambiguousOwnerTimes[mode]?'public_unconfirmed':'evidence_unconfirmed';
      expected[mode]=sites.map(site=>site===target?'manual_publication_reconciliation_required':'completed');
    }
    if(outcome[mode]) assert.equal(report.sites[sites.indexOf(target)].result.manualHandoff,outcome[mode]);
    const sent=['growth exact','VIP exact','VIP minute','growth minute','VIP rejected','lost reply','slow manual dispatch'].includes(mode);
    assert.deepEqual(dispatches,sent?[{site:target,ref:'main',inputs:{...inputs,mode:'new',observation_scope:'checkout-payment-screen'}}]:[]);
    assert.deepEqual(manualClaims,sent||mode==='duplicate claim'||afterClaim.includes(mode)?[{ref:'refs/heads/automation-recovery/'+target+'/2026-12-27/manual-publication',sha:sha(target)}]:[]);
    const growthStatus={
      'slow manual dispatch':'manual_publication_requested',
      'slow manual claim read':'manual_publication_unconfirmed_no_retry',
      'late owner job':'owner_checkout_or_publication_pending','queued job':'owner_checkout_or_publication_pending',
      'newer public':'existing_or_newer_record','late public update':'existing_or_newer_record',
      'owner duplicate image':'existing_or_newer_record','lost reply':'manual_publication_unconfirmed_no_retry',
      'manual ref missing':'manual_publication_unconfirmed_no_retry','manual ref replaced':'manual_publication_unconfirmed_no_retry',
      'duplicate claim':'manual_publication_unconfirmed_no_retry'
    };
    assert.deepEqual(report.sites.map(row=>row.status),expected[mode]??[growthStatus[mode]??'manual_publication_reconciliation_required','completed']);
    assert.equal(report.complete,mode==='intact');
    assert.deepEqual(calls,mode==='wrapped denial'?['growth10']:sites);
    assert.deepEqual([...claims.keys()],calls);
    if(mode==='VIP rejected') assert.equal(report.sites[1].workflow,'owner-manual-publish.yml');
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
    scheduledAt:'2026-12-28T04:01:00Z',clock:()=> '2026-12-28T04:01:13Z',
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
  assert.equal(report.sites[0].status,'skipped');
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

import { retainScreenshot } from '../tools/independent-runner/lib/checkout-runner-integrity.mjs';
import { captureAttemptAllowed } from '../tools/independent-runner/lib/supervisor-policy.mjs';
import { testPng } from '../tools/independent-runner/test/fixtures/screenshot-png.mjs';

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

import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
for (const site of ['growth10','vip10']) {
  const outcomes={midnight:'dispatch_requested_publication_unconfirmed',midnightMissing:'wrong_observation_window',
    midnightBusy:'claim_or_dispatch_uncertain_no_retry',midnightRace:'claim_or_dispatch_uncertain_no_retry',
    midnightUnknown:'submission_unconfirmed',largeBlob:'dispatch_requested_publication_unconfirmed',before:'claim_unconfirmed',after:'claim_unconfirmed',
    duplicateKey:'submission_unconfirmed',duplicateDescriptor:'submission_unconfirmed',
    invalidUtf8:'submission_unconfirmed',badImageEncoding:'submission_unconfirmed',badJsonEncoding:'submission_unconfirmed',
    wrongPath:'submission_unconfirmed',wrongSize:'submission_changed',
    replaced:'submission_changed',withdrawn:'claim_or_dispatch_uncertain_no_retry'};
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
      if(!['after','withdrawn','claim','dispatch','largeBlob','midnight','midnightRace'].includes(phase))return assert.equal(fs.existsSync(writes),false);
      if(phase.startsWith('midnight'))assert.equal(JSON.parse(fs.readFileSync(path.join(root,site+'-claim'))).ref,
        'refs/heads/automation-recovery/'+site+'/2026-12-27/manual-publication');
      const expected='git/refs\n'+(['dispatch','largeBlob','midnight'].includes(phase)?'actions/workflows/owner-manual-publish.yml/dispatches\n':'');
      assert.equal(fs.readFileSync(writes,'utf8'),expected);
      if(phase==='withdrawn')fs.renameSync(path.join(root,site+'-retained'),path.join(root,site+'-2026-12-27.json'));
      const resumed=run('resume');
      assert.equal(resumed.status,0,resumed.stderr);
      assert.equal(JSON.parse(fs.readFileSync(path.join(root,site+'-resume-result'))),'claim_or_dispatch_uncertain_no_retry');
      assert.equal(fs.readFileSync(writes,'utf8'),expected);
    });
  }
}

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

import '../tools/independent-runner/test/checkout-merchant-access.test.mjs';

import {browserObservationMatches} from './paired-manual-publication.mjs';
test('browser date follows actual Vancouver midnight across a late cycle',()=>{
  const hash='b'.repeat(64);
  const data={date_convention:'America/Vancouver',verification_date:'2026-12-29',
    observed_at:'2026-12-29T07:00:00.000Z',notification_minute:'2026-12-29T00:00-07:00',
    source_image_sha256:hash,time_source:'My Browser',browser_route:'My Browser',source_task:'offline'};
  assert.equal(browserObservationMatches(data,hash),true);
  assert.equal(browserObservationMatches({...data,verification_date:'2026-12-28'},hash),false);
  assert.equal(browserObservationMatches({...data,verification_date:'2026-12-28',
    observed_at:'2026-12-29T06:59:59.999Z',notification_minute:'2026-12-28T23:59-07:00'},hash),true);
});

import {observationWindow} from './paired-manual-publication.mjs';
test('late observation cannot cross the next checkout or use the wrong reservation',()=>{
  const item={dateKey:'2026-12-31',observationDateKey:'2027-01-01'};
  const stamp='2027-01-01T07:00:00Z', now='2027-01-02T04:00:59Z';
  assert.deepEqual(observationWindow(item,stamp,now),{actual:'2027-01-01',delayed:true});
  assert.equal(observationWindow(item,stamp,'2027-01-02T04:01:00Z'),null);
  assert.equal(observationWindow({...item,dateKey:'2026-12-30'},stamp,now),null);
  assert.equal(observationWindow({...item,observationDateKey:'2026-12-31'},stamp,now),null);
  assert.equal(observationWindow(item,stamp,'2027-01-01T06:59:59Z'),null);
});

import {stageOwnerSubmission,stagedSubmissionReader} from './paired-manual-publication.mjs';
for(const site of ['growth10','vip10']) {
  test(site+' private staging preserves delayed evidence and refuses replacement',t=>{
    const directory=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'stage-owner-')));
    t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
    const dateKey='2026-12-28',ownerRevision='a'.repeat(40);
    const ref='refs/heads/automation-recovery/'+site+'/'+dateKey+'/missed-run-0';
    const reservation={site,dateKey,ownerRevision,ref,allowed:true};
    const image=Buffer.from('fixture image');
    const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
    const data={code:site.toUpperCase(),run_type:'automated',notification_minute:'2026-12-29T07:02Z',
      checkout_code_applied:true,public_safe_image:true,image:'proof.png',public_safe_provenance:true,
      verification_date:'2026-12-29',public_verification_date:'2026-12-29',date_convention:'UTC',
      public_date_convention:'UTC',source_image_sha256:digest(image)};
    const observation=Buffer.from(JSON.stringify(data,null,2)+'\n');
    const source={repository:'harrysandhar01-web/growth-guys-'+site+'-static',reservationRef:ref,ownerRevision,
      stagedRevision:'b'.repeat(40),owner_confirmed:true,owner_reason:'offline',
      evidence_package:'operations/manual-checkout/offline/observation.json',runType:'automated',observation,image};
    const stage=change=>stageOwnerSubmission(directory,site,reservation,{...source,...change},'2026-12-29T07:03Z');
    for(const change of [{owner_confirmed:false},{repository:'other'},{reservationRef:ref+'2'},
      {runType:'manual'},{image:Buffer.from('changed')},{observation:Buffer.from('{"code":"bad",'+observation.toString().slice(1))}])
      assert.throws(()=>stage(change));
    assert.deepEqual(fs.readdirSync(directory),[]);
    const item=stage({});
    const file=path.join(directory,site+'-'+dateKey+'.json');
    const original=fs.readFileSync(file);
    assert.equal(fs.statSync(file).mode & 0o077,0);
    assert.equal(item.observationDateKey,'2026-12-29');
    assert.equal(item.dateKey,dateKey);
    assert.equal(item.observationSha256,digest(observation));
    assert.equal(item.imageSha256,digest(image));
    assert.equal(item.runType,'automated');
    assert.deepEqual(stagedSubmissionReader(directory)(site,reservation),item);
    assert.deepEqual(stage({}),item);
    assert.throws(()=>stage({stagedRevision:'c'.repeat(40)}),/conflict/);
    assert.deepEqual(fs.readFileSync(file),original);
    assert.deepEqual(fs.readdirSync(directory),[path.basename(file)]);
  });
}

for(const site of ['growth10','vip10']) {
  test(site+' restages only identical trusted bytes after process death at link',t=>{
    const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'stage-link-')));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const child=fileURLToPath(new URL('./fixtures/manual-restart.mjs',import.meta.url));
    const run=phase=>spawnSync(process.execPath,[child,dir,site,phase],{env:{},encoding:'utf8',timeout:10000});
    const descriptor=path.join(dir,site+'-2026-12-27.json'), writes=path.join(dir,site+'-writes');
    assert.equal(run('linkCrash').status,73);
    const original=fs.readFileSync(descriptor), inode=fs.statSync(descriptor).ino;
    assert.equal(fs.statSync(descriptor).nlink,2);
    assert.equal(run('beforeRestage').status,0);
    assert.equal(fs.existsSync(writes),false);
    const changed=run('changedSource');
    assert.match(changed.stderr,/staged_submission_conflict/);
    assert.equal(fs.statSync(descriptor).nlink,2);
    assert.equal(fs.existsSync(writes),false);
    const alias=path.join(dir,fs.readdirSync(dir).find(name=>name.startsWith('.stage-')));
    const foreign=path.join(dir,'unrelated-link');
    fs.renameSync(alias,foreign);
    assert.match(run('restage').stderr,/staged_submission_conflict/);
    assert.equal(fs.existsSync(writes),false);
    fs.renameSync(foreign,alias);
    const recovered=run('restage');
    assert.equal(recovered.status,0,recovered.stderr);
    assert.equal(fs.statSync(descriptor).nlink,1);
    assert.equal(fs.statSync(descriptor).ino,inode);
    assert.deepEqual(fs.readFileSync(descriptor),original);
    assert.equal(fs.existsSync(alias),false);
    assert.equal(fs.readFileSync(writes,'utf8'),'git/refs\nactions/workflows/owner-manual-publish.yml/dispatches\n');
    const again=run('resume');
    assert.equal(again.status,0,again.stderr);
    assert.equal(fs.readFileSync(writes,'utf8'),'git/refs\nactions/workflows/owner-manual-publish.yml/dispatches\n');
  });
}

import {githubOwnerPackageReader} from './paired-manual-publication.mjs';
for(const site of ['growth10','vip10']) {
  test(site+' pinned owner reads reject changed provenance and bytes before staging',async()=>{
    const dateKey='2026-12-29',ownerRevision='a'.repeat(40),stagedRevision='b'.repeat(40);
    const ref='refs/heads/automation-recovery/'+site+'/'+dateKey+'/missed-run-0';
    const reservation={site,dateKey,ownerRevision,ref,allowed:true};
    const owner='harrysandhar01-web',repository=owner+'/growth-guys-'+site+'-static';
    const file='operations/manual-checkout/test/observation.json';
    const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
    const image=Buffer.from('offline');
    for(const [mode,count] of [['site',0],['confirmation',0],['revision',0],['identity',1],
      ['observation',2],['null source',2],['array path',2],['image',3],['valid',3]]){
      const observation=Buffer.from(JSON.stringify({code:site.toUpperCase(),checkout_code_applied:true,
        public_safe_image:true,notification_minute:'2026-12-29T21:02-07:00',
        image:mode==='array path'?['proof.png']:'proof.png',...(mode==='null source'?{run_type:null}:{})}));
      const item={site:mode==='site'?'wrong':site,dateKey,ownerRevision,reservationRef:ref,repository,
        owner_confirmed:mode!=='confirmation',owner_reason:'fixture',evidence_package:file,runType:'manual',
        stagedRevision:mode==='revision'?'main':stagedRevision,
        observationSha256:digest(observation),imageSha256:digest(image)};
      const calls=[];
      const reader=githubOwnerPackageReader({readOwnerDescriptor:()=>item,tokenFor:()=>site,
        apiFor:token=>async(route,options)=>{
          calls.push(route);
          assert.equal(token,site);
          assert.equal(options,undefined);
          if(route==='user') return {login:mode==='identity'?'other':owner};
          const name=calls.length===2?file:file.replace('observation.json','proof.png');
          assert.equal(route,'repos/'+repository+'/contents/'+name+'?ref='+stagedRevision);
          const bytes=Buffer.from(calls.length===2?observation:image);
          if(mode===(calls.length===2?'observation':'image')) bytes[0]^=1;
          return {type:'file',path:name,size:bytes.length,encoding:'base64',content:bytes.toString('base64')};
        }});
      if(mode==='valid') assert.deepEqual(await reader(site,reservation),{...item,observation,image});
      else await assert.rejects(reader(site,reservation),/owner_package_unconfirmed/);
      assert.equal(calls.length,count,mode);
    }
  });
}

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
