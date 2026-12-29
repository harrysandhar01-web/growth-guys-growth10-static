// Offline child process. Only files inside the test's private directory
// survive a simulated interruption. No GitHub client or browser is used.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {manualHandoff,stagedSubmissionReader,stageOwnerSubmission} from '../paired-manual-publication.mjs';

const [directory,site,phase]=process.argv.slice(2);
const owner='harrysandhar01-web', repository=owner+'/growth-guys-'+site+'-static';
const dateKey='2026-12-27', ownerRevision='a'.repeat(40), stagedRevision='b'.repeat(40);
const base='refs/heads/automation-recovery/'+site+'/'+dateKey+'/';
const reservation={allowed:true,site,dateKey,ownerRevision,ref:base+'missed-run-0'};
const filename=name=>path.join(directory,site+'-'+name);
const save=(name,obj)=>fs.writeFileSync(filename(name),JSON.stringify(obj),{flag:'wx',mode:0o600});
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const contract=phase==='contract';
if(phase.startsWith('midnight') || (contract && process.argv[5]==='late'))save('late',true);
const late=fs.existsSync(filename('late'));
if(phase==='largeBlob')save('large',true);
const large=fs.existsSync(filename('large'));
const image=large?Buffer.alloc(2*1024*1024,97):contract?fs.readFileSync(filename('proof.png')):Buffer.from('offline image fixture '+site);
const code=site.toUpperCase();
let observation=contract?fs.readFileSync(filename('observation.json')):Buffer.from(JSON.stringify({code,checkout_code_applied:true,public_safe_image:true,
  notification_minute:late?'2026-12-28T00:02-07:00':'2026-12-27T21:02-07:00',image:'proof.png'}));
if(phase==='duplicateKey')observation=Buffer.from('{"co\\u0064e":"OTHER",'+observation.toString().slice(1));
if(phase==='invalidUtf8')observation=Buffer.concat([Buffer.from('{"note":"'),Buffer.from([255]),Buffer.from('",'),observation.subarray(1)]);
const folder='operations/manual-checkout/restart/';
const clock=()=>late?'2026-12-28T07:03:00Z':'2026-12-28T04:03:00Z';
if(phase==='linkCrash' || (contract && process.argv[7]==='linkCrash')) {
  const link=fs.linkSync;
  fs.linkSync=(from,to)=>{link(from,to);process.exit(73);};
}
if(['midnight','linkCrash','restage','changedSource'].includes(phase) || (contract && process.argv[6]==='stage')) {
  stageOwnerSubmission(directory,site,reservation,{repository,ownerRevision,stagedRevision,
    reservationRef:reservation.ref,runType:JSON.parse(observation).run_type??'manual',
    owner_confirmed:true,owner_reason:'offline test',evidence_package:folder+'observation.json',
    observation,image:phase==='changedSource'?Buffer.from('different offline bytes'):image},clock());
} else if(!['resume','beforeRestage'].includes(phase)) {
  save(dateKey+'.json',{site,dateKey,...(late && phase!=='midnightMissing'?{observationDateKey:'2026-12-28'}:{}),repository,ownerRevision,stagedRevision,reservationRef:reservation.ref,
    fixture:[{code,note:'nested "code": { }'},{code}],
    runType:JSON.parse(observation).run_type??'manual',owner_confirmed:true,owner_reason:'offline test',evidence_package:folder+'observation.json',
    observationSha256:digest(observation),imageSha256:digest(image)});
}
if(phase==='duplicateDescriptor'){
  const descriptor=filename(dateKey+'.json');
  fs.writeFileSync(descriptor,'{"owner_confirmed":false,'+fs.readFileSync(descriptor,'utf8').slice(1));
}
const record={code,record_reference:'prior',observed_at:'2026-12-27T04:02:00Z',
  published_at:'2026-12-27T04:04:00Z',status:'accepted',evidence_url:'/prior.png',evidence_sha256:'f'.repeat(64)};
const file=(bytes,name)=>({type:'file',encoding:'base64',size:bytes.length,path:name,
  content:bytes.toString('base64'),sha:'c'.repeat(40)});
const api=async(endpoint,options)=>{
  if(endpoint==='user')return {login:owner};
  const root='repos/'+repository+'/';
  if(!endpoint.startsWith(root))throw Error('unexpected repository');
  const route=endpoint.slice(root.length);
  if(options?.method==='POST'){
    fs.appendFileSync(filename('writes'),route+'\n');
    if(route==='git/refs'){
      const claim={ref:options.body.ref,object:{type:'commit',sha:options.body.sha}};
      save('claim',claim);
      if(phase==='withdrawn')fs.renameSync(filename(dateKey+'.json'),filename('retained'));
      if(phase==='claim')process.exit(71);
      return claim;
    }
    if(route==='actions/workflows/owner-manual-publish.yml/dispatches'){
      if(phase==='dispatch')process.exit(72);
      if(contract || late || phase==='largeBlob' || phase==='restage')return null;
    }
    throw Error('unexpected write');
  }
  if(late && route.startsWith('git/ref/heads/') && route.includes('/'+site+'/2026-12-28')){
    if(phase==='midnightBusy' && route.endsWith('/missed-run-0'))return {ref:route};
    if(phase==='midnightRace' && fs.existsSync(filename('claim')) && route.endsWith('/manual-publication'))return {ref:route};
    if(phase==='midnightUnknown')throw Object.assign(Error('unavailable'),{status:503});
    throw Object.assign(Error('absent'),{status:404});
  }
  if(route==='git/ref/heads/main')return {ref:'refs/heads/main',object:{type:'commit',sha:stagedRevision}};
  if(route==='git/ref/'+reservation.ref.slice(5)){
    const changed=phase==='before' || (phase==='after' && fs.existsSync(filename('claim')));
    return {ref:reservation.ref,object:{type:'commit',sha:changed?stagedRevision:ownerRevision}};
  }
  if(route==='git/ref/'+base.slice(5)+'manual-publication'){
    if(phase==='replaced'){
      const descriptor=filename(dateKey+'.json');
      const item=JSON.parse(fs.readFileSync(descriptor));
      fs.writeFileSync(descriptor,JSON.stringify({...item,observationSha256:'0'.repeat(64)}));
    }
    if(!fs.existsSync(filename('claim')))throw Object.assign(Error('absent'),{status:404});
    return JSON.parse(fs.readFileSync(filename('claim')));
  }
  if(large && route==='git/blobs/'+'c'.repeat(40) && options?.raw){
    const blob=file(image,folder+'proof.png');
    blob.content=blob.content.match(/.{1,60}/g).join('\n');
    return Buffer.from(JSON.stringify(blob));
  }
  if(route.startsWith('actions/runs?'))return {total_count:0,workflow_runs:[]};
  if(route==='contents/public/api/current-record.json?ref=main')return file(Buffer.from(JSON.stringify(record)));
  for(const [name,bytes] of [['observation.json',observation],['proof.png',image]])
    if(route==='contents/'+folder+name+'?ref='+stagedRevision){
      const entry=file(bytes,folder+name);
      if(name==='proof.png' && large)return {...entry,encoding:'none',content:''};
      if(name==='proof.png' && phase==='badImageEncoding')entry.content+='!';
      if(name==='observation.json' && phase==='badJsonEncoding')entry.content='!'+entry.content;
      if(name==='observation.json' && phase==='wrongPath')entry.path='operations/manual-checkout/other/'+name;
      if(name==='observation.json' && phase==='wrongSize')entry.size++;
      return entry;
    }
  throw Error('unexpected read');
};
const handoff=manualHandoff({readManualSubmission:stagedSubmissionReader(directory),
  clock,tokenFor:()=>site,apiFor:()=>api,
  fetchPublic:async url=>({url,status:200,json:async()=>record})});
save(phase+'-result',await handoff(site,reservation));
