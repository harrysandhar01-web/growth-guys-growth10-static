import {boundedOwnerRead} from './paired-read.mjs';
import fs from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import path from 'node:path';
// Only consume a trusted, already-staged owner submission. No evidence creation,
// timestamp conversion, automated acceptance or inference of owner confirmation.
import {createHash,randomUUID} from 'node:crypto';
import {SITES,OWNER} from '../tools/independent-runner/lib/github-watchdog.mjs';
import {ownerLaneBlocker} from '../tools/independent-runner/lib/github-site-recovery.mjs';
import {vancouverDateKey,vancouverScheduledAt} from '../tools/independent-runner/lib/supervisor-window.mjs';

// Match the owner readers before reserving a publication. The original
// notification is a minute with an offset, not the nominal schedule date.
export function browserObservationMatches(data, imageSha256) {
  const stamp=data.observed_at, minute=data.notification_minute;
  if (typeof stamp!=='string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(stamp) ||
      !Number.isFinite(Date.parse(stamp)) || new Date(stamp).toISOString()!==stamp ||
      typeof minute!=='string' || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?:Z|[+-]\d\d:\d\d)$/.test(minute))
    return false;
  const local=vancouverDateKey(stamp);
  return data.date_convention==='America/Vancouver' && data.verification_date===local &&
    minute.slice(0,10)===local && Date.parse(minute)===Math.floor(Date.parse(stamp)/60000)*60000 &&
    data.source_image_sha256===imageSha256 &&
    ['time_source','browser_route'].every(key=>typeof data[key]==='string' && data[key].includes('My Browser')) &&
    typeof data.source_task==='string' && data.source_task.trim().length>0;
}

// A staged observation can belong to the preceding evening's reservation
// only until the next nominal tick. Never move the claim or edit the evidence.
export function observationWindow(item, stamp, now) {
  const actual=vancouverDateKey(stamp);
  const time=Date.parse(stamp), current=new Date(now).getTime();
  if (!(time<=current) || (Object.hasOwn(item,'observationDateKey') && item.observationDateKey!==actual)) return null;
  if (actual===item.dateKey) return {actual,delayed:false};
  if (item.observationDateKey!==actual) return null;
  const prior=new Date(actual+'T00:00:00Z');
  prior.setUTCDate(prior.getUTCDate()-1);
  if (prior.toISOString().slice(0,10)!==item.dateKey || current>=Date.parse(vancouverScheduledAt(actual))) return null;
  return {actual,delayed:true};
}

// A publication reservation can outlive a lost dispatch reply or a missing
// checkout reservation. Only an explicit GitHub 404 permits a new claim.
// Treat even a different commit as occupied. Never clear or reuse the ref.
export async function manualClaimAbsent(api, site, dateKey) {
  const route='repos/'+SITES[site].repository+'/git/ref/heads/automation-recovery/'+site+'/'+dateKey+'/manual-publication';
  try {
    await boundedOwnerRead(api(route));
    return false;
  } catch (error) {
    if (error?.status===404) return true;
    throw error;
  }
}

// Validate syntax first, then inspect every object key before relying on
// JSON.parse's last value. Escaped and literal spellings are the same key.
function readEvidenceJson(bytes) {
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  const value=JSON.parse(text);
  const scopes=[];
  for(const [token] of text.matchAll(/"[^"\\]*(?:\\.[^"\\]*)*"\s*:?|[{}]/g)){
    if(token==='{') scopes.push(new Set());
    else if(token==='}') scopes.pop();
    else if(token.endsWith(':')){
      const keys=scopes.at(-1);
      const key=JSON.parse(token.slice(0,-1));
      if(keys.has(key)) throw Error('ambiguous_evidence_field');
      keys.add(key);
    }
  }
  return value;
}

// GitHub line-wraps Base64. Buffer.from alone silently discards corrupt
// characters or padding, which can hide a malformed evidence response.
function decodeContent(content) {
  if(typeof content!=='string') throw Error('invalid_evidence_encoding');
  const compact=content.replace(/[ \t\r\n]/g,'');
  const bytes=Buffer.from(compact,'base64');
  if(bytes.toString('base64')!==compact) throw Error('invalid_evidence_encoding');
  return bytes;
}

function checkObservation(data,item,code) {
  if(data.code!==code || data.checkout_code_applied!==true || data.public_safe_image!==true ||
      !['automated','manual','checkout'].includes(item.runType) ||
      (Object.hasOwn(data,'run_type')?data.run_type:'manual')!==item.runType || typeof data.image!=='string' || !/^[A-Za-z0-9_-]+\.(png|jpe?g|webp)$/i.test(data.image))
    return 'evidence_unconfirmed';
  // Both owner publishers reject mixed provenance. Detect it before
  // consuming the shared claim, without rewriting the original observation.
  const automated=data.run_type==='automated';
  const privateFields=['browser_route','time_source','source_task'];
  const hasField=key=>Object.hasOwn(data,key);
  if (!automated && ['observed_at','verification_date','date_convention','public_verification_date','public_date_convention',...privateFields].some(hasField))
    return 'evidence_unconfirmed';
  if (hasField('public_safe_provenance') &&
      (!automated || data.public_safe_provenance!==true || privateFields.some(hasField)))
    return 'evidence_unconfirmed';
  if (automated && !hasField('public_safe_provenance') && !browserObservationMatches(data,item.imageSha256))
    return 'evidence_unconfirmed';
  const minuteOnly=automated && !hasField('observed_at');
  if (minuteOnly && data.public_safe_provenance!==true) return 'evidence_unconfirmed';
  if (data.public_safe_provenance===true && (
      typeof data.notification_minute!=='string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\dZ$/.test(data.notification_minute) ||
      data.date_convention!=='UTC' || data.public_date_convention!=='UTC' ||
      data.verification_date!==data.notification_minute.slice(0,10) ||
      data.public_verification_date!==data.verification_date ||
      data.source_image_sha256!==item.imageSha256)) return 'evidence_unconfirmed';
  // Never reinterpret a conflicting exact observation as minute-only.
  if (automated && !minuteOnly && data.public_safe_provenance===true &&
      (typeof data.observed_at!=='string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(data.observed_at) ||
       data.notification_minute!==data.observed_at.slice(0,16)+'Z' ||
       !Number.isFinite(Date.parse(data.observed_at)) || new Date(data.observed_at).toISOString()!==data.observed_at))
    return 'evidence_unconfirmed';
  const stamp=automated&&!minuteOnly?data.observed_at:data.notification_minute;
  if(typeof stamp!=='string'||!/(Z|[+-]\d{2}:\d{2})$/.test(stamp) ||
      !Number.isFinite(Date.parse(stamp))) return 'wrong_observation_window';
  return {stamp};
}

function syncDirectory(directory) {
  const parent=fs.openSync(directory,'r');
  try {fs.fsyncSync(parent);} finally {fs.closeSync(parent);}
}

// A crash after link but before unlink leaves the completed descriptor with
// two names. Only the writer with the same trusted input can finish the link.
// Normal readers must continue rejecting every multiply linked descriptor.
function reconcileStageLink(directory,destination,prefix,bytes) {
  const fd=fs.openSync(destination,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try {
    const info=fs.fstatSync(fd,{bigint:true});
    if(info.nlink!==2n) return;
    if(!info.isFile() || info.uid!==BigInt(process.getuid()) || (info.mode & 0o077n)!==0n ||
        info.size!==BigInt(bytes.length)) throw Error('staged_submission_conflict');
    const retained=Buffer.alloc(bytes.length);
    if(fs.readSync(fd,retained)!==bytes.length || !retained.equals(bytes)) throw Error('staged_submission_conflict');
    const sameFile=filename=>{
      const stat=fs.lstatSync(filename,{bigint:true,throwIfNoEntry:false});
      return stat?.isFile() && stat.dev===info.dev && stat.ino===info.ino && stat.nlink===2n;
    };
    for(const name of fs.readdirSync(directory)) {
      if(!name.startsWith(prefix) || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(name.slice(prefix.length))) continue;
      const alias=path.join(directory,name);
      if(!sameFile(alias) || !sameFile(destination)) continue;
      syncDirectory(directory);
      fs.unlinkSync(alias);
      return;
    }
  } finally {fs.closeSync(fd);}
}

// Called exclusively by the trusted owner adapter. Neither checkout output
// nor the checkout workspace supplies the confirmation, directory or bytes.
export function stageOwnerSubmission(directory,site,reservation,source,now) {
  const {dateKey,ownerRevision,ref}=reservation;
  if(!Object.hasOwn(SITES,site) || reservation.site!==site || reservation.allowed!==true ||
      !/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || !/^[a-f0-9]{40}$/.test(ownerRevision) ||
      ref!=='refs/heads/automation-recovery/'+site+'/'+dateKey+'/missed-run-0' ||
      source.repository!==SITES[site].repository || source.ownerRevision!==ownerRevision ||
      source.reservationRef!==ref || !/^[a-f0-9]{40}$/.test(source.stagedRevision) ||
      source.owner_confirmed!==true || typeof source.owner_reason!=='string' ||
      !source.owner_reason.trim() || source.owner_reason.length>700 ||
      typeof source.evidence_package!=='string' ||
      !/^operations\/manual-checkout\/[A-Za-z0-9_-]+\/observation\.json$/.test(source.evidence_package) ||
      !Buffer.isBuffer(source.observation) || !source.observation.length || source.observation.length>1048576 ||
      !Buffer.isBuffer(source.image) || !source.image.length || source.image.length>10485760)
    throw Error('invalid_owner_package');
  const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
  const data=readEvidenceJson(source.observation);
  const item={site,dateKey,ownerRevision,reservationRef:ref,repository:source.repository,
    stagedRevision:source.stagedRevision,owner_confirmed:source.owner_confirmed,owner_reason:source.owner_reason,
    evidence_package:source.evidence_package,runType:source.runType,
    observationSha256:digest(source.observation),imageSha256:digest(source.image)};
  const checked=checkObservation(data,item,SITES[site].code);
  if(typeof checked==='string' || (data.source_image_sha256!==undefined && data.source_image_sha256!==item.imageSha256))
    throw Error('invalid_owner_observation');
  item.observationDateKey=vancouverDateKey(checked.stamp);
  if(!observationWindow(item,checked.stamp,now)) throw Error('wrong_observation_window');
  if(!path.isAbsolute(directory) || fs.realpathSync(directory)!==directory) throw Error('invalid_staging_directory');
  const stat=fs.statSync(directory);
  if(!stat.isDirectory() || stat.uid!==process.getuid() || (stat.mode & 0o077)!==0)
    throw Error('invalid_staging_directory');
  const destination=path.join(directory,site+'-'+dateKey+'.json');
  const bytes=Buffer.from(JSON.stringify(item)+'\n');
  const prefix='.stage-'+digest(bytes)+'-';
  const temporary=path.join(directory,prefix+randomUUID());
  const fd=fs.openSync(temporary,'wx',0o600);
  try {
    try {
      fs.writeFileSync(fd,bytes);
      fs.fsyncSync(fd);
    } finally {fs.closeSync(fd);}
    // Atomic no-replace. A competing writer can only supply the identical item.
    try {fs.linkSync(temporary,destination);}
    catch(error) {
      if(error.code!=='EEXIST') throw error;
      reconcileStageLink(directory,destination,prefix,bytes);
    }
    syncDirectory(directory);
  } finally {
    // An identical concurrent writer may have completed the unlink.
    try {fs.unlinkSync(temporary);} catch(error) {if(error.code!=='ENOENT') throw error;}
  }
  syncDirectory(directory);
  if(!isDeepStrictEqual(stagedSubmissionReader(directory)(site,reservation),item))
    throw Error('staged_submission_conflict');
  return item;
}

export function manualHandoff({readManualSubmission, tokenFor, apiFor, fetchPublic=fetch, clock}) {
  return async (site, reservation) => {
    let claimed=false;
    try {
      const {repository,origin,code}=SITES[site];
      const parentRef='refs/heads/automation-recovery/'+site+'/'+reservation.dateKey+'/missed-run-0';
      if (reservation.site!==site || reservation.allowed!==true || reservation.ref!==parentRef ||
          !/^\d{4}-\d{2}-\d{2}$/.test(reservation.dateKey) ||
          !/^[a-f0-9]{40}$/.test(reservation.ownerRevision)) return 'submission_unconfirmed';
      // Snapshot the trusted handoff, including when an injected reader reuses
      // its object. A changed or withdrawn submission cannot authorize a write.
      const readStaged=()=>boundedOwnerRead(readManualSubmission(site,{...reservation}));
      const item=structuredClone(await readStaged());
      const unchanged=async()=>isDeepStrictEqual(item,await readStaged());
      if (item?.site!==site || item.dateKey!==reservation.dateKey || item.reservationRef!==reservation.ref ||
          item.repository!==repository || item.ownerRevision!==reservation.ownerRevision ||
          item.owner_confirmed!==true || typeof item.owner_reason!=='string' ||
          !item.owner_reason.trim() || item.owner_reason.length>700 ||
          !/^operations\/manual-checkout\/[A-Za-z0-9_-]+\/observation\.json$/.test(item.evidence_package) ||
          !/^[a-f0-9]{64}$/.test(item.observationSha256)) return 'submission_unconfirmed';
      const request=apiFor(await boundedOwnerRead(tokenFor(site)));
      // A late read must never resume this handoff. Keep both POSTs outside
      // the read deadline so their outcome cannot be mistaken for a safe retry.
      const api=(endpoint,options)=>{
        if(options?.method && options.method!=='GET') throw Error('expected_owner_read');
        return boundedOwnerRead(request(endpoint,options));
      };
      if ((await api('user')).login!==OWNER) return 'owner_identity_unconfirmed';
      const root='repos/'+repository;
      // Only the paired adapter uses this parent reservation. The owner can
      // publish directly without a runner reservation or automated acceptance.
      const parentMatches=async()=>{
        const parent=await api(root+'/git/ref/'+parentRef.slice('refs/'.length));
        return parent?.ref===parentRef && parent.object?.type==='commit' &&
          parent.object.sha===reservation.ownerRevision;
      };
      const main=async()=> {
        const r=await api(root+'/git/ref/heads/main');
        if(r.ref!=='refs/heads/main'||r.object?.type!=='commit'||!/^[a-f0-9]{40}$/.test(r.object.sha)) throw Error();
        return r.object.sha;
      };
      const sha=await main();
      if (sha!==item.stagedRevision) return 'owner_revision_changed';
      const file=await api(root+'/contents/'+item.evidence_package+'?ref='+sha);
      if(file.type!=='file'||file.path!==item.evidence_package||file.encoding!=='base64'||
          !Number.isSafeInteger(file.size)||file.size<1||typeof file.content!=='string') return 'submission_unconfirmed';
      const bytes=decodeContent(file.content);
      if(bytes.length!==file.size || createHash('sha256').update(bytes).digest('hex')!==item.observationSha256) return 'submission_changed';
      const data=readEvidenceJson(bytes);
      const checked=checkObservation(data,item,code);
      if (typeof checked==='string') return checked;
      const {stamp}=checked;
      const window=observationWindow(item,stamp,clock());
      if (!window) return 'wrong_observation_window';
      const delayedClear=async()=>{
        if (!window.delayed) return true;
        const day=site+'/'+window.actual;
        for(const ref of ['automation-recovery/'+day+'/missed-run-0',
            'automation-recovery/'+day+'/manual-publication','automation-manual-live/'+day]) {
          try { await api(root+'/git/ref/heads/'+ref); return false; }
          catch(error) { if(error?.status!==404) throw error; }
        }
        return !!observationWindow(item,stamp,clock());
      };
      const imagePath=item.evidence_package.replace(/observation[.]json$/,data.image);
      const image=await api(root+'/contents/'+imagePath+'?ref='+sha);
      if (image.type!=='file' || image.path!==imagePath || image.size<1 || image.size>10485760 ||
          !/^[a-f0-9]{40}$/.test(image.sha)) return 'image_unconfirmed';
      // GitHub contents omits inline data above 1 MiB. Fetch the pinned blob.
      const blob=image.encoding==='none'
        ? readEvidenceJson(await api(root+'/git/blobs/'+image.sha,{raw:true})) : image;
      if (blob.encoding!=='base64' || blob.sha!==image.sha) return 'image_unconfirmed';
      const screenshot=decodeContent(blob.content);
      const digest=createHash('sha256').update(screenshot).digest('hex');
      if (screenshot.length!==image.size || digest!==item.imageSha256 ||
          (data.source_image_sha256!==undefined && data.source_image_sha256!==digest)) return 'image_changed';
      const checkOwner = async phase => {
        const url=new URL('/api/current-record.json',origin);
        url.searchParams.set('manual',phase+'-'+Date.now());
        const response=await boundedOwnerRead(fetchPublic(url.href,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)}));
        if(response.status!==200||response.url!==url.href) return 'public_unconfirmed';
        const current=await boundedOwnerRead(response.json());
        // Date.parse alone can assume the host time zone or roll an
        // impossible date into the next month. Require a real zoned instant
        // on both reads before deciding the existing record is older.
        if (typeof current?.observed_at!=='string') return 'public_unconfirmed';
        try { vancouverDateKey(current.observed_at); }
        catch { return 'public_unconfirmed'; }
        if(current.code!==code || !(Date.parse(current.observed_at)<Date.parse(stamp)) ||
            current.evidence_sha256===digest) return 'existing_or_newer_record';
        return ownerLaneBlocker(api,site,current,null,digest);
      };
      const blocker=await checkOwner('before');
      if(blocker) return blocker;
      const [currentRevision,parentPresent]=await Promise.all([main(),parentMatches()]);
      if(currentRevision!==sha) return 'owner_revision_changed';
      if(!parentPresent) return 'claim_unconfirmed';
      // One launch per site/date, shared by retries. Never clear an uncertain claim.
      const ref='refs/heads/automation-recovery/'+site+'/'+reservation.dateKey+'/manual-publication';
      if (!await manualClaimAbsent(request,site,reservation.dateKey))
        return 'claim_or_dispatch_uncertain_no_retry';
      if (!await delayedClear()) return 'claim_or_dispatch_uncertain_no_retry';
      if (!await unchanged()) return 'submission_changed';
      if (window.delayed && !observationWindow(item,stamp,clock())) return 'claim_or_dispatch_uncertain_no_retry';
      claimed=true;
      const receipt=await request(root+'/git/refs',{method:'POST',body:{ref,sha}});
      const exactClaim = value => value?.ref===ref && value.object?.type==='commit' && value.object.sha===sha;
      if(!exactClaim(receipt)) return 'claim_unconfirmed';
      // A direct owner job can start without using this recovery ref. Keep
      // the claim on any conflict or uncertain read. Never retry dispatch.
      const conflict=await checkOwner('after');
      if(conflict) return conflict;
      const [latest,parentIntact,claim]=await Promise.all([main(),parentMatches(),api(root+'/git/ref/'+ref.slice('refs/'.length))]);
      if(latest!==sha || !parentIntact || !exactClaim(claim)) return 'claim_unconfirmed';
      if (!await delayedClear()) return 'claim_or_dispatch_uncertain_no_retry';
      if (!await unchanged()) return 'claim_or_dispatch_uncertain_no_retry';
      if (window.delayed && !observationWindow(item,stamp,clock())) return 'claim_or_dispatch_uncertain_no_retry';
      await request(root+'/actions/workflows/owner-manual-publish.yml/dispatches',{method:'POST',body:{
        ref:'main',inputs:{mode:'new',observation_scope:'checkout-payment-screen',
          evidence_package:item.evidence_package,owner_reason:item.owner_reason,owner_confirmed:item.owner_confirmed}
      }});
      return 'dispatch_requested_publication_unconfirmed';
    } catch {
      return claimed?'claim_or_dispatch_uncertain_no_retry':'submission_unconfirmed';
    }
  };
}

// The authenticated staging service supplies this private directory separately
// from the checkout workspace. Never take the directory or descriptor from a
// browser result. Missing or unreadable submissions leave direct owner use intact.
// The service owns the source, so permission bits alone cannot establish a
// read-only mount. Never probe it by creating, truncating or modifying a file.
function readOnlyMount(target) {
  try { fs.accessSync(target,fs.constants.W_OK); }
  catch(error) { return error.code==='EROFS'; }
  return false;
}

export function stagedSubmissionReader(directory,{protectedInput=false}={}) {
  return (site, reservation) => {
    if (!Object.hasOwn(SITES,site) || reservation.site!==site || reservation.allowed!==true ||
        !/^\d{4}-\d{2}-\d{2}$/.test(reservation.dateKey) ||
        reservation.ref!=='refs/heads/automation-recovery/'+site+'/'+reservation.dateKey+'/missed-run-0' ||
        !path.isAbsolute(directory) || fs.realpathSync(directory)!==directory) return null;
    const privateOwner = stat => stat.uid===process.getuid() && (stat.mode & 0o077)===0;
    const root=fs.statSync(directory);
    if (!root.isDirectory() || !privateOwner(root)) return null;
    if (protectedInput && !readOnlyMount(directory)) return null;
    const filename=path.join(directory,site+'-'+reservation.dateKey+'.json');
    const fd=fs.openSync(filename,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    try {
      const stat=fs.fstatSync(fd);
      if (!privateOwner(stat) || !stat.isFile() || stat.nlink!==1 || stat.size>16384) return null;
      if (protectedInput && !readOnlyMount(filename)) return null;
      const bytes=Buffer.alloc(stat.size);
      if (fs.readSync(fd,bytes)!==stat.size || fs.fstatSync(fd).size!==stat.size) return null;
      if (protectedInput) {
        // A bind mount over just the file can differ from its parent. Reject
        // withdrawals, replacements or remounts while the file was open.
        if (!readOnlyMount(directory) || !readOnlyMount(filename)) return null;
        const current=fs.lstatSync(filename);
        if (current.dev!==stat.dev || current.ino!==stat.ino || current.size!==stat.size ||
            current.ctimeMs!==stat.ctimeMs || current.nlink!==1) return null;
      }
      const item=readEvidenceJson(bytes);
      if (item.repository!==SITES[site].repository || item.ownerRevision!==reservation.ownerRevision ||
          !/^[a-f0-9]{64}$/.test(item.imageSha256)) return null;
      return item;
    } finally { fs.closeSync(fd); }
  };
}

// Only the protected owner service supplies the descriptor and original hashes.
// Read both files from the same immutable commit. Handoff rechecks live main.
export function githubOwnerPackageReader({readOwnerDescriptor,tokenFor,apiFor}) {
  return async (site,reservation)=>{
    const invalid=()=>{throw Error('owner_package_unconfirmed');};
    if(!Object.hasOwn(SITES,site) || reservation.site!==site || reservation.allowed!==true) invalid();
    const controller=new AbortController();
    const {signal}=controller;
    const read=async()=>{
      const item={...await readOwnerDescriptor(site,{...reservation})};
      const {repository,code}=SITES[site];
      const {stagedRevision:sha,evidence_package:file}=item;
      if(item.site!==site || item.repository!==repository || item.dateKey!==reservation.dateKey ||
         item.ownerRevision!==reservation.ownerRevision || item.reservationRef!==reservation.ref ||
         item.owner_confirmed!==true || typeof item.owner_reason!=='string' ||
         !item.owner_reason.trim() || item.owner_reason.length>700 ||
         typeof sha!=='string' || !/^[a-f0-9]{40}$/.test(sha) ||
         typeof file!=='string' || !/^operations\/manual-checkout\/[A-Za-z0-9_-]+\/observation\.json$/.test(file) ||
         ![item.imageSha256,item.observationSha256].every(v=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v))) invalid();
      signal.throwIfAborted();
      const token=await tokenFor(site);
      if(typeof token!=='string'||!token.trim()) invalid();
      const request=apiFor(token,undefined,signal);
      const get=(route,options)=>{signal.throwIfAborted();return request(route,options);};
      if((await get('user')).login!==OWNER) invalid();
      const root='repos/'+repository;
      const load=async(name,limit,digest)=>{
        const entry=await get(root+'/contents/'+name+'?ref='+sha);
        if(entry.type!=='file'||entry.path!==name||!Number.isSafeInteger(entry.size)||
           entry.size<1||entry.size>limit) invalid();
        let blob=entry;
        if(entry.encoding==='none'){
          if(typeof entry.sha!=='string'||!/^[a-f0-9]{40}$/.test(entry.sha)) invalid();
          blob=readEvidenceJson(await get(root+'/git/blobs/'+entry.sha,{raw:true}));
          if(blob.sha!==entry.sha) invalid();
        }
        if(blob.encoding!=='base64') invalid();
        const bytes=decodeContent(blob.content);
        if(bytes.length!==entry.size||createHash('sha256').update(bytes).digest('hex')!==digest) invalid();
        return bytes;
      };
      const observation=await load(file,1048576,item.observationSha256);
      const data=readEvidenceJson(observation);
      if(typeof checkObservation(data,item,code)==='string') invalid();
      const image=await load(path.posix.join(path.posix.dirname(file),data.image),10485760,item.imageSha256);
      return {...item,observation,image};
    };
    try {return await boundedOwnerRead(read());}
    finally {controller.abort();}
  };
}
