// Only consume a trusted, already-staged owner submission. No evidence creation,
// timestamp conversion, automated acceptance or inference of owner confirmation.
import {createHash} from 'node:crypto';
import {SITES,OWNER} from '../tools/independent-runner/lib/github-watchdog.mjs';
import {ownerLaneBlocker} from '../tools/independent-runner/lib/github-site-recovery.mjs';
import {vancouverDateKey} from '../tools/independent-runner/lib/supervisor-window.mjs';

export function manualHandoff({readManualSubmission, tokenFor, apiFor, fetchPublic=fetch, clock}) {
  return async (site, reservation) => {
    let claimed=false;
    try {
      const {repository,origin,code}=SITES[site];
      const item=await readManualSubmission(site,{...reservation});
      if (item?.site!==site || item.dateKey!==reservation.dateKey || item.reservationRef!==reservation.ref ||
          item.owner_confirmed!==true || typeof item.owner_reason!=='string' ||
          !item.owner_reason.trim() || item.owner_reason.length>700 ||
          !/^operations\/manual-checkout\/[A-Za-z0-9_-]+\/observation\.json$/.test(item.evidence_package) ||
          !/^[a-f0-9]{64}$/.test(item.observationSha256)) return 'submission_unconfirmed';
      const api=apiFor(await tokenFor(site));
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
      const bytes=Buffer.from(file.content,'base64');
      if(createHash('sha256').update(bytes).digest('hex')!==item.observationSha256) return 'submission_changed';
      const data=JSON.parse(bytes);
      if(data.code!==code || data.checkout_code_applied!==true || data.public_safe_image!==true ||
          !['automated','manual','checkout'].includes(item.runType) ||
          (data.run_type??'manual')!==item.runType || !/^[A-Za-z0-9_-]+\.(png|jpe?g|webp)$/i.test(data.image))
        return 'evidence_unconfirmed';
      const stamp=data.run_type==='automated'?data.observed_at:data.notification_minute;
      if(typeof stamp!=='string'||!/(Z|[+-]\d{2}:\d{2})$/.test(stamp) ||
          !Number.isFinite(Date.parse(stamp)) || vancouverDateKey(stamp)!==reservation.dateKey ||
          !(Date.parse(stamp)<=new Date(clock()).getTime())) return 'wrong_observation_window';
      const url=new URL('/api/current-record.json',origin);
      url.searchParams.set('manual',String(Date.now()));
      const response=await fetchPublic(url.href,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)});
      if(response.status!==200||response.url!==url.href) return 'public_unconfirmed';
      const current=await response.json();
      if(current.code!==code || !(Date.parse(current.observed_at)<Date.parse(stamp)) ||
          (data.source_image_sha256 && current.evidence_sha256===data.source_image_sha256))
        return 'existing_or_newer_record';
      const blocker=await ownerLaneBlocker(api,site,current,null);
      if(blocker) return blocker;
      if(await main()!==sha) return 'owner_revision_changed';
      // One launch per site/date, shared by retries. Never clear an uncertain claim.
      const ref='refs/heads/automation-recovery/'+site+'/'+reservation.dateKey+'/manual-publication';
      claimed=true;
      const receipt=await api(root+'/git/refs',{method:'POST',body:{ref,sha}});
      if(receipt?.ref!==ref||receipt.object?.sha!==sha||await main()!==sha) return 'claim_unconfirmed';
      await api(root+'/actions/workflows/owner-manual-publish.yml/dispatches',{method:'POST',body:{
        ref:'main',inputs:{mode:'new',observation_scope:'checkout-payment-screen',
          evidence_package:item.evidence_package,owner_reason:item.owner_reason,owner_confirmed:item.owner_confirmed}
      }});
      return 'dispatch_requested_publication_unconfirmed';
    } catch {
      return claimed?'claim_or_dispatch_uncertain_no_retry':'submission_unconfirmed';
    }
  };
}
