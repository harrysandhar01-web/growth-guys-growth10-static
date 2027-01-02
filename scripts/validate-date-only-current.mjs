import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { assertCurrentCopyMatchesAccepted } from './current-record-copy.mjs';

export function validateCurrentHTML(html, expected, label = 'current page') {
  const fail = message => assert.fail(`${label}:current_date_contradiction:${message}`);
  const date = expected.verification_date;
  const display = new Intl.DateTimeFormat('en-US', {year:'numeric',month:'long',day:'numeric',timeZone:'UTC'}).format(new Date(date+'T00:00:00Z'));
  const meta = name => [...html.matchAll(/<meta\b[^>]*>/gi)].filter(m => m[0].includes(`name="${name}"`)).map(m => m[0].match(/content="([^"]*)"/)?.[1]);
  for (const [name,value] of [['verification:date',date],['verification:status','Verified at Checkout'],['verification:record-reference',expected.record_reference]]) {
    assert.deepEqual(meta(name), [value], `${label}:current_date_contradiction:${name}`);
  }
  const summary = meta('verification:current-record');
  assert.equal(summary.length,1,label); assert.ok(summary[0].includes(date)&&summary[0].includes(display),label);
  const status = html.match(/window\.__CHECKOUT_STATUS__\s*=\s*([\s\S]*?);?\s*<\/script>/);
  assert.ok(status,label+':missing_authoritative_status'); assert.deepEqual(JSON.parse(status[1].replace(/;\s*$/,'')),expected,label);
  const hydration = html.match(/window\.__RQ_STATE__\s*=\s*([\s\S]*?)<\/script>/);
  if(label==='index.html'||label==='growth10/index.html') assert.ok(hydration,label+':missing_current_hydration');
  if(hydration) {
  const state = JSON.parse(hydration[1].replace(/;\s*$/,''));
  const latest = state.json.queries.find(q => JSON.stringify(q.queryKey?.[0]) === '["verification","latest"]')?.state.data;
  assert.ok(latest,label+':missing_current_query');
  for (const [key,value] of [['verifiedAt',date],['recordReference',expected.record_reference],['recordUrl',expected.record_url],['status','Verified at Checkout'],['observationType','checkout']]) {
    if(latest[key]!==value) fail('hydration:'+key);
  }
  for(const key of ['publishedAt','productName','cartTotalMinor','discountMinor','finalTotalMinor','shippingMinor','screenshotUrl','lineItems','currencyFeeDiscountMinor','observed_at','product_name','subtotal_cad','discount_cad','total_cad','payment_method','evidence_url']) {
    if(Object.hasOwn(latest,key)) fail('date_only_carries_commercial:'+key);
  }
  for(const key of ['currentRecordAnswer','currentRecordSummary','seoDescription','publicSummary']) {
    if(!latest[key]?.includes(display)) fail('hydration_summary:'+key);
  }
  }
  for(const script of html.matchAll(/<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) {
    const walk = value => {
      if(Array.isArray(value)) return value.forEach(walk);
      if(!value||typeof value!=='object') return;
      if(value['@type']==='Claim'&&value['@id']?.endsWith('#checkout-status')) {
        if(value.temporalCoverage!==date||!value.text?.includes(display)||!value.citation?.endsWith(expected.record_url)) fail('claim');
      }
      for(const prop of value.additionalProperty||[]) if(/latest.*record|current.*record/i.test(prop.name||'')) {
        if(!String(prop.value).includes(display)) fail('schema_current_record');
        if(/subtotal CAD|total CAD|CAD \d|\$\d/.test(String(prop.value))) fail('schema_commercial_current');
      }
      if(value['@type']==='WebPage'&&!value.description?.includes(display)) fail('schema_description');
      if(value['@type']==='FAQPage') for(const q of value.mainEntity||[]) if(/current|still (?:work|active)/i.test(q.name||'')) {
        if(!q.acceptedAnswer?.text?.includes(display)) fail('schema_current_faq');
      }
      if(value['@graph']) walk(value['@graph']);
    }; walk(JSON.parse(script[1]));
  }
  // Older time elements are allowed only within explicitly historical spans.
  // Never exempt the whole current module just because it includes old evidence.
  let current = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>/gi,'')
    .replace(/<article\b[^>]*>[\s\S]*?<\/article>/gi,'')
    .replace(/<section\b[^>]*(?:historical-record-refresh|growth10-evidence-gallery|recent-cart-evidence|latest-cart-observation|growth10-reader-desk|growth10-black-friday-editorial)[^>]*>[\s\S]*?<\/section>/gi,'')
    .replace(/<div\b[^>]*data-historical-commercial="true"[^>]*>[\s\S]*?<\/div>/gi,'')
    .replace(/<div class="g10-history">[\s\S]*?<\/div>/gi,'');
  for(const m of current.matchAll(/<time\b[^>]*(?:datetime|dateTime)="([^"]+)"[^>]*>([\s\S]*?)<\/time>/g)) {
    if(m[1]!==date||m[2]!==display) fail('visible_time:'+m[1]);
  }
  for(const m of current.matchAll(/<span class="g10-fact-label">(Verification date|Published|Current dated record)<\/span><span class="g10-fact-value">([^<]*)<\/span>/g)) {
    if(m[1]==='Published'||m[2]!==display) fail('current_badge:'+m[1]);
  }
  for(const m of current.matchAll(/Last verified checkout result<\/strong>\s*([^<]+)/g)) {
    if(m[1].trim()!==display) fail('last_verified_label');
  }
  for(const m of html.matchAll(/<div\b[^>]*data-historical-commercial="true"[^>]*>([\s\S]*?)<\/div>/g)) {
    if(!m[1].includes('Earlier commercial observation; not the current verification date.')) fail('unlabeled_commercial_history');
  }
  return true;
}

export function validateDateOnlyTree(root) {
  const read = relative => fs.readFileSync(path.join(root,relative),'utf8');
  const expected = JSON.parse(read('checkout-status.json'));
  assert.equal(expected.status,'Verified at Checkout');
  if(expected.observed_at) {
    const current=JSON.parse(read('api/current-record.json'));
    assert.deepEqual(expected,{...current,status:'Verified at Checkout'},'commercial_status_pointer_mismatch');
    assert.deepEqual(JSON.parse(read('api/checkout-status.json')),expected,'commercial_status_alias_mismatch');
    assertCurrentCopyMatchesAccepted(current, JSON.parse(read(expected.record_url.slice(1)+'record.json')));
    const llms=read('llms.txt');
    const latest=llms.match(/## Latest checkout status\n([\s\S]*?)(?=\n## |$)/)?.[1];
    assert.ok(latest?.includes(expected.record_reference)&&latest.includes(expected.observed_at),'commercial_latest_status_missing');
    return {status:'commercial_current_consistent',observed_at:expected.observed_at};
  }
  assert.equal(expected.timestamp_precision,'date');
  assert.deepEqual(JSON.parse(read(expected.record_url.slice(1)+'record.json')),expected,'accepted_date_only_archive_mismatch');
  const commercialFile = fs.existsSync(path.join(root,'api/commercial-record.json'))?'api/commercial-record.json':'api/current-record.json';
  const commercial = JSON.parse(read(commercialFile));
  if((commercial.observed_at && new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Toronto'}).format(new Date(commercial.observed_at)))>expected.verification_date) return {status:'newer_commercial_checkout',pages_checked:0};
  let count=0;
  const walk = directory => {for(const entry of fs.readdirSync(directory,{withFileTypes:true})) {
    const target=path.join(directory,entry.name),relative=path.relative(root,target);
    if(entry.isDirectory()) {if(!['api','owner-records','observations','evidence','manus-storage'].includes(relative.split(path.sep)[0])) walk(target);}
    else if(entry.isFile()&&entry.name.endsWith('.html')) {
      const html=fs.readFileSync(target,'utf8');
      if(html.includes('name="verification:current-record"')) {validateCurrentHTML(html,expected,relative);count++;}
    }
  }};walk(root); assert.ok(count>=2,'current_pages_missing');
  if(commercialFile==='api/commercial-record.json') {
    for(const file of ['api/current-record.json','api/current-record/index.html','current-record.json','owner-records/current.json','api/checkout-status.json']) assert.deepEqual(JSON.parse(read(file)),expected,file);
    const variants=JSON.parse(read('api/variants/index.html'));assert.deepEqual(variants.record,expected);assert.equal(variants.verification_date,expected.verification_date);assert.equal(Object.hasOwn(variants,'observed_at'),false);
    for(const file of ['verification-feed.json','api/verification-feed.json']) {
      const item=JSON.parse(read(file)).items[0];assert.equal(item.id,expected.record_reference,file);assert.equal(item._observed_on,expected.verification_date,file);assert.equal(Object.hasOwn(item,'date_published'),false,file);
    }
    for(const file of ['api/verification-history.json','api/evidence-index.json']) if(fs.existsSync(path.join(root,file))) {
      const data=JSON.parse(read(file));assert.equal(data.current_record_reference,expected.record_reference,file);assert.equal(data.current_observed_on,expected.verification_date,file);
      assert.equal(Object.hasOwn(data,'current_observed_at'),false,file);
      if(data.records) assert.deepEqual(data.records.filter(r=>r.current).map(r=>r.record_reference),[expected.record_reference],file);
    }
  }
  const llms=read('llms.txt');assert.equal(llms.includes('## Current accepted checkout observation'),false);assert.ok(llms.includes('## Latest checkout status'));assert.ok(llms.includes(expected.record_reference));
  return {status:'date_only_current_consistent',verification_date:expected.verification_date,pages_checked:count};
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) console.log(JSON.stringify(validateDateOnlyTree(path.resolve(process.argv[2]||'public'))));
