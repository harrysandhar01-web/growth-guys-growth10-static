import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {validateCurrentHTML,validateDateOnlyTree} from './validate-date-only-current.mjs';
const root=path.resolve('public');
const expected=JSON.parse(fs.readFileSync(path.join(root,'checkout-status.json')));
const home=fs.readFileSync(path.join(root,'index.html'),'utf8');
const withLatest=change=>home.replace(/(window\.__RQ_STATE__\s*=\s*)([\s\S]*?)(<\/script>)/,(_,a,b,c)=>{const data=JSON.parse(b.replace(/;\s*$/,''));const q=data.json.queries.find(q=>JSON.stringify(q.queryKey?.[0])==='["verification","latest"]');change(q.state.data);return a+JSON.stringify(data)+';'+c;});
test('actual current source and prepared deployment tree agree while commercial date remains historical',()=>{
 assert.ok(validateDateOnlyTree(root).pages_checked>=155);
 const prepared=path.resolve('.pages-deploy');
 assert.ok(validateDateOnlyTree(prepared).pages_checked>=155);
 const commercial=JSON.parse(fs.readFileSync(path.join(prepared,'api/commercial-record.json')));
 assert.equal(commercial.observed_at,'2026-12-16T05:23:00.000Z');assert.equal(commercial.published_at,'2026-12-16T05:29:25.868Z');
 assert.equal(commercial.product_name,'hCG');assert.equal(commercial.subtotal_cad,'240.00');assert.equal(commercial.discount_cad,'24.00');assert.equal(commercial.total_cad,'214.40');
 assert.ok(home.includes('data-historical-commercial="true"'));assert.ok(home.includes(commercial.observed_at));assert.ok(home.includes(commercial.evidence_url));
});
test('current date badge and current visible timestamp contradictions reject, history on 16 remains accepted',()=>{
 assert.ok(validateCurrentHTML(home,expected,'index.html'));
 for(const broken of [home.replace('name="verification:date" content="2026-12-17"','name="verification:date" content="2026-12-16"'),home.replace('g10-fact-value">December 17, 2026','g10-fact-value">December 16, 2026'),home.replace('datetime="2026-12-17">December 17, 2026','datetime="2026-12-16T05:23:00.000Z">December 16, 2026')])assert.throws(()=>validateCurrentHTML(broken,expected,'index.html'),/current_date_contradiction/);
});
test('latest hydration may not regress to commercial 16, invented midnight or old image/money',()=>{
 for(const change of [r=>r.verifiedAt='2026-12-16T05:23:00.000Z',r=>r.verifiedAt='2026-12-17T00:00:00Z',r=>r.recordReference='growth10-checkout-20261216052300-49726806857',r=>r.screenshotUrl='/evidence/old.jpg',r=>r.total_cad='214.40',r=>r.productName='hCG',r=>r.currentRecordSummary='Current record December 16, 2026']) {
  const broken=withLatest(change);
  assert.throws(()=>validateCurrentHTML(broken,expected,'index.html'),/current_date_contradiction/);
 }
});
test('JSON-LD current record and Claim must match accepted date rather than retaining old commercial description',()=>{
 const broken=home.replace('"name":"Current GROWTH10 checkout record","value":"GROWTH10: Verified at Checkout on December 17, 2026.', '"name":"Current GROWTH10 checkout record","value":"GROWTH10: Verified at Checkout on December 16, 2026.');
 assert.notEqual(broken,home);assert.throws(()=>validateCurrentHTML(broken,expected,'index.html'),/schema_current_record/);
 assert.throws(()=>validateCurrentHTML(home.replace('"temporalCoverage":"2026-12-17"','"temporalCoverage":"2026-12-16"'),expected,'index.html'),/current_date_contradiction/);
});
test('all original commercial/evidence/font bytes and dated record JSON are unchanged from source commit',()=>{
 const files=execFileSync('git',['ls-tree','-r','--name-only','8cb946a9733072211035b74e2ca8792f12b74bbf'],{encoding:'utf8'}).trim().split('\n').filter(f=>f.startsWith('assets/')||f.startsWith('operations/')||f.startsWith('public/evidence/')||f.startsWith('public/manus-storage/')||f.startsWith('public/fonts/')||f.endsWith('.json')&&f.startsWith('public/'));
 for(const file of files)assert.deepEqual(fs.readFileSync(file),execFileSync('git',['show','8cb946a9733072211035b74e2ca8792f12b74bbf:'+file],{maxBuffer:20*1024*1024}),file);
});
test('actual current compiled provider renders a date-only Dec 17 without timezone rollover or fabricated timestamp',()=>{
 const script=home.match(/src="(\/assets\/index-current-[^"/]+\.js)"/)[1];
 const source=fs.readFileSync(path.join(root,script),'utf8');
 const provider=source.slice(source.indexOf('function FG('),source.indexOf('function Br()'));
 assert.ok(provider.includes('window.__CHECKOUT_STATUS__?.verification_date'));
 const data=JSON.parse(home.match(/window\.__RQ_STATE__\s*=\s*([\s\S]*?)<\/script>/)[1].replace(/;\s*$/,'' )).json.queries.find(q=>JSON.stringify(q.queryKey?.[0])==='["verification","latest"]').state.data;
 const render=new Function('window','sr','c','uw','g10LatestQueryOptions','zG',provider+';return FG({children:null}).value;');
 const result=render({__CHECKOUT_STATUS__:expected},{verification:{latest:{useQuery:()=>({data,isLoading:false})}}},{jsx:(_,props)=>props},{Provider:{}},()=>({}),()=>{throw Error('instant formatter must not be used for accepted date-only status')});
 assert.equal(result.verifiedIso,'2026-12-17');assert.equal(result.verifiedLabel,'December 17, 2026');assert.equal(result.productName,null);assert.equal(result.screenshotUrl,null);
 assert.equal(result.publishedIso,null);
});
