import {boundedOwnerRead} from './paired-read.mjs';
import {isDeepStrictEqual} from 'node:util';
import {retainedCaptureVerifier} from './paired-evidence-reader.mjs';
import {inspectOriginalPng} from '../tools/independent-runner/lib/screenshot-image.mjs';
import fs from 'node:fs';
import path from 'node:path';
// Only consume a trusted, already-staged owner submission. No evidence creation,
// timestamp conversion, automated acceptance or inference of owner confirmation.
import {createHash,randomUUID} from 'node:crypto';
import {SITES,OWNER} from '../tools/independent-runner/lib/github-watchdog.mjs';
import {ownerLaneBlocker} from '../tools/independent-runner/lib/github-site-recovery.mjs';
import {businessDate} from '../tools/independent-runner/lib/supervisor-window.mjs';

export function manualHandoff({ownerWorkspaces,retentionDirectory,readManualSubmission, tokenFor, apiFor, fetchPublic=fetch, clock}) {
  const verifyRetainedCapture=ownerWorkspaces ? retainedCaptureVerifier(ownerWorkspaces) : null;
  return async (site, reservation) => {
    let claimed=false;
    try {
      const {repository,origin,code}=SITES[site];
      const readStaged=()=>boundedOwnerRead(readManualSubmission(site,{...reservation}));
      const item=structuredClone(await readStaged());
      const retained=retentionDirectory && stagedSubmissionReader(retentionDirectory);
      const unchanged=async()=>isDeepStrictEqual(item,await readStaged()) &&
        (!retained || isDeepStrictEqual(item,retained(site,reservation)));
      if (item?.site!==site || item.dateKey!==reservation.dateKey || item.reservationRef!==reservation.ref ||
          item.owner_confirmed!==true || typeof item.owner_reason!=='string' ||
          !item.owner_reason.trim() || item.owner_reason.length>700 ||
          !/^operations\/manual-checkout\/[A-Za-z0-9_-]+\/observation\.json$/.test(item.evidence_package) ||
          !/^[a-f0-9]{64}$/.test(item.observationSha256)) return 'submission_unconfirmed';
      // GROWTH10 publishes this fact verbatim. Never let the workflow
      // default an unknown observation to "no payment method changed".
      const payment = {};
      if (site==='growth10') {
        if (typeof item.paymentMethodChanged!=='boolean') return 'payment_change_fact_required';
        payment.payment_method_changed=item.paymentMethodChanged;
      }
      const request=apiFor(await boundedOwnerRead(tokenFor(site)));
      // Never retry a claim or dispatch after a read has timed out.
      const api=(endpoint, options)=>{
        if (options?.method && options.method !== 'GET') throw Error('expected_owner_read');
        return boundedOwnerRead(request(endpoint, options));
      };
      if ((await api('user')).login!==OWNER) return 'owner_identity_unconfirmed';
      const root='repos/'+repository;
      const main=async()=> {
        const r=await api(root+'/git/ref/heads/main');
        if(r.ref!=='refs/heads/main'||r.object?.type!=='commit'||!/^[a-f0-9]{40}$/.test(r.object.sha)) throw Error();
        return r.object.sha;
      };
      const sha=await main();
      if (sha!==item.stagedRevision) return 'owner_revision_changed';
      const file=await api(root+'/contents/'+item.evidence_package+'?ref='+sha);
      if(file.type!=='file'||file.encoding!=='base64') return 'submission_unconfirmed';
      const bytes=decodeContent(file.content);
      if (file.path!==item.evidence_package || bytes.length!==file.size ||
          bytes.length>1048576 || !bytes.length) return 'submission_unconfirmed';
      if(createHash('sha256').update(bytes).digest('hex')!==item.observationSha256) return 'submission_changed';
      const data=readEvidenceJson(bytes);
      if(site==='growth10' && Object.hasOwn(data,'payment_method_changed') &&
          data.payment_method_changed!==item.paymentMethodChanged) return 'evidence_unconfirmed';
      if(data.code!==code || data.checkout_code_applied!==true || data.public_safe_image!==true ||
          !['automated','manual','checkout'].includes(item.runType) ||
          (data.run_type??'manual')!==item.runType || !/^[A-Za-z0-9_-]+\.(png|jpe?g|webp)$/i.test(data.image))
        return 'evidence_unconfirmed';
      // Match the owner's exact manual reader. Rounding to the notification
      // minute can hide a newer observation or credit the wrong Toronto day.
      const stamp=data.observed_at;
      const automated=data.run_type==='automated';
      if(!automated && data.run_type!=='manual') return 'wrong_observation_window';
      const minute=Date.parse(data.notification_minute);
      const observed=Date.parse(stamp);
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/.test(data.notification_minute) ||
          !Number.isFinite(observed) || new Date(observed).toISOString()!==stamp ||
          !(observed>=minute && observed-minute<60000) ||
          data.date_convention!=='America/Toronto' || data.verification_date!==reservation.dateKey ||
          data.source_image_sha256!==item.imageSha256) return 'wrong_observation_window';
      if (automated && data.public_safe_provenance===true &&
          (data.notification_minute!==stamp.slice(0,16)+'Z' ||
           data.public_date_convention!=='America/Toronto' ||
           data.public_verification_date!==reservation.dateKey)) return 'wrong_observation_window';
      if(typeof stamp!=='string'||!/(Z|[+-]\d{2}:\d{2})$/.test(stamp) ||
          !Number.isFinite(Date.parse(stamp)) || businessDate(stamp)!==reservation.dateKey ||
          !(Date.parse(stamp)<=new Date(clock()).getTime())) return 'wrong_observation_window';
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
      // A matching descriptor digest alone cannot establish that the bytes
      // contain an image. Check the original without rewriting its contents.
      const extension=path.extname(data.image).toLowerCase();
      if(extension==='.png'){
        try { inspectOriginalPng(screenshot); }
        catch (error) {
          // The browser decoder covers RGB/RGBA. Preserve other manual PNG
          // variants for the owner reader only when the file has an end chunk.
          if(automated || error.message!=='screenshot_format_unsupported' ||
              screenshot.subarray(-12).toString('hex')!=='0000000049454e44ae426082') return 'image_unconfirmed';
        }
      } else if(extension==='.webp'){
        if(screenshot.length<20 || screenshot.toString('latin1',0,4)!=='RIFF' ||
            screenshot.readUInt32LE(4)!==screenshot.length-8 ||
            screenshot.toString('latin1',8,15)!=='WEBPVP8') return 'image_unconfirmed';
      } else if(screenshot.length<5 || screenshot.subarray(0,3).toString('hex')!=='ffd8ff' ||
          screenshot.subarray(-2).toString('hex')!=='ffd9') return 'image_unconfirmed';
      if(automated){
        try { verifyRetainedCapture(site,reservation,item,stamp,screenshot); }
        catch { return 'original_capture_unconfirmed'; }
      }
      // The read-only service remains authoritative even after a restart.
      // Stage only after checking the pinned GitHub files and original capture.
      if(retained) {
        if(!isDeepStrictEqual(item,await readStaged()))
          return 'submission_unconfirmed';
        retainDescriptor(retentionDirectory,site,reservation,item);
      }
      async function readCurrent(phase) {
        const url=new URL('/api/current-record.json',origin);
        url.searchParams.set('manual',Date.now()+'-'+phase);
        const response=await fetchPublic(url.href,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)});
        if(response.status!==200||response.url!==url.href) return null;
        return boundedOwnerRead(response.json());
      }
      const current=await readCurrent('initial');
      if(!current) return 'public_unconfirmed';
      if(current.code!==code || !(Date.parse(current.observed_at)<Date.parse(stamp)) ||
          current.evidence_sha256===digest)
        return 'existing_or_newer_record';
      const blocker=await ownerLaneBlocker(api,site,current,null);
      if(blocker) return blocker;
      if(await main()!==sha) return 'owner_revision_changed';
      // One launch per site/date, shared by retries. Never clear an uncertain claim.
      const ref='refs/heads/automation-recovery/'+site+'/'+reservation.dateKey+'/manual-publication';
      const owns=async (name,revision)=>{
        const result=await api(root+'/git/ref/'+name.slice('refs/'.length));
        return result?.ref===name && result.object?.type==='commit' && result.object.sha===revision;
      };
      if(!await owns(reservation.ref,reservation.ownerRevision)) return 'claim_unconfirmed';
      if(!await manualClaimAbsent(api,site,reservation.dateKey)) return 'claim_or_dispatch_uncertain_no_retry';
      if (!await unchanged()) return 'submission_changed';
      claimed=true;
      const receipt=await request(root+'/git/refs',{method:'POST',body:{ref,sha}});
      if(receipt?.ref!==ref||receipt.object?.sha!==sha||await main()!==sha) return 'claim_unconfirmed';
      // The supervisor can race the date reservation. Both paths must win
      // the same atomic screenshot claim before sending the workflow request.
      const shared=ref+'-'+digest;
      const proof=await request(root+'/git/refs',{method:'POST',body:{ref:shared,sha}});
      if(proof?.ref!==shared||proof.object?.sha!==sha) return 'claim_unconfirmed';
      const latest=await readCurrent('reserved');
      const fields=['code','record_reference','observed_at','published_at','evidence_url','evidence_sha256','status'];
      if(!latest||fields.some(key=>latest[key]!==current[key])) return 'reserved_record_changed_no_dispatch';
      const conflict=await ownerLaneBlocker(api,site,latest,null);
      if(conflict) return 'reserved_'+conflict+'_no_dispatch';
      if(await main()!==sha) return 'owner_revision_changed';
      if (!await owns(reservation.ref,reservation.ownerRevision) || !await owns(ref,sha) ||
          !await owns(shared,sha) || await main()!==sha || !await unchanged())
        return 'claim_or_dispatch_uncertain_no_retry';
      await request(root+'/actions/workflows/owner-manual-publish.yml/dispatches',{method:'POST',body:{
        ref:'main',inputs:{...payment,mode:'new',observation_scope:'checkout-payment-screen',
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

function retainDescriptor(directory,site,reservation,item) {
  const {dateKey}=reservation;
  const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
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
