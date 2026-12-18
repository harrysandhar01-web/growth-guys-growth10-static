import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { validateCurrentHTML, validateDateOnlyTree } from './validate-date-only-current.mjs';
const root = path.resolve(process.argv[2] || '.pages-deploy');
const expected = JSON.parse(fs.readFileSync(path.join(root, 'checkout-status.json')));
assert.equal(expected.code,'GROWTH10');assert.equal(expected.status,'Verified at Checkout');
assert.equal(expected.timestamp_precision,'date');assert.match(expected.verification_date,/^\d{4}-\d{2}-\d{2}$/);
for (const key of ['product_name','subtotal_cad','discount_cad','total_cad','payment_method','evidence_url','observed_at','owner','source'])assert.equal(Object.hasOwn(expected,key),false,'unconfirmed field '+key);
const routes=['/api/current-record.json','/current-record.json','/owner-records/current.json','/api/current-record/','/api/variants/','/checkout-status.json','/api/checkout-status.json',expected.record_url+'record.json','/','/growth10/','/verification-archive/',expected.record_url,'/verification-feed.json','/api/verification-feed.json','/feed.xml','/llms.txt','/sitemap.xml'];
const local=route=>path.join(root,route.endsWith('/')?route+'index.html':route);
const banned=/Owner[- ](?:Confirmed|Verified)|Manually Verified|Latest Retained Checkout Record|Internal Confirmation|Verified Daily|Verified working at checkout|Verified at Cart/i;
const validate=(route,bytes)=>{const s=bytes.toString();assert.equal(banned.test(s),false,route);for(const m of s.matchAll(/verified at checkout/gi))assert.equal(m[0],'Verified at Checkout',route);if(s.includes('name="verification:current-record"'))validateCurrentHTML(s,expected,route==='/'?'index.html':route==='/growth10/'?'growth10/index.html':route);if(route.includes('current-record')||route==='/current-record.json'||route==='/owner-records/current.json')assert.deepEqual(JSON.parse(s),expected,route);else if(route==='/api/variants/')assert.deepEqual(JSON.parse(s).record,expected,route);else assert.ok(s.includes(expected.record_reference)||s.includes(expected.record_url),route+' latest date link');};
validateDateOnlyTree(root);
for(const route of routes)validate(route,fs.readFileSync(local(route)));
if(process.argv.includes('--live')){
 const origin='https://growthguysgrowth10.ca',results=[];
 for(const route of routes){let failure;for(let attempt=1;attempt<=8;attempt++){try{const u=new URL(route,origin);u.searchParams.set('checkout_readback',crypto.randomUUID());const r=await fetch(u,{headers:{'Cache-Control':'no-cache, no-store',Pragma:'no-cache'},signal:AbortSignal.timeout(15000)});assert.ok(r.ok,route+' HTTP '+r.status);assert.equal(new URL(r.url).origin,origin);const bytes=Buffer.from(await r.arrayBuffer());validate(route,bytes);results.push({url:origin+route,status:'match',http_status:r.status});failure=null;break;}catch(error){failure=error; if(attempt<8)await new Promise(resolve=>setTimeout(resolve,5000));}}if(failure)throw failure;}
 const receipt={publication_status:'live_publication_confirmed',code:expected.code,verification_date:expected.verification_date,record_reference:expected.record_reference,workflow_run_id:process.env.GITHUB_RUN_ID||null,confirmed_at:new Date().toISOString(),results};fs.writeFileSync('owner-checkout-readback-receipt.json',JSON.stringify(receipt,null,2)+'\n');console.log(JSON.stringify(receipt));
}else console.log(JSON.stringify({status:'owner_checkout_projection_validated',record_reference:expected.record_reference,verification_date:expected.verification_date,routes_checked:routes.length}));
