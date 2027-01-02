import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {validateCurrentHTML,validateDateOnlyTree} from './validate-date-only-current.mjs';
import {publishOwnerAttestedCheckout} from './publish-owner-attested-checkout.mjs';
// Exercise the historical date-only presentation in a disposable tree.
// Live main normally contains an exact checkout and must never be rewritten.
const fixture=fs.mkdtempSync(path.join(os.tmpdir(),'growth10-date-only-'));
test.after(()=>fs.rmSync(fixture,{recursive:true,force:true}));
const root=path.join(fixture,'public');
fs.cpSync('public',root,{recursive:true});
const status=JSON.parse(fs.readFileSync(path.join(root,'checkout-status.json')));
if (status.observed_at) {
 // Retain coverage for legacy fact badges even on newer homepage layouts.
 const file=path.join(root,'index.html');
 const page=fs.readFileSync(file,'utf8');
 fs.writeFileSync(file,page.replace('</body>','<span class="g10-fact-label">Verification date</span><span class="g10-fact-value">Older date</span></body>'));
 const day=new Date(Date.parse(status.verification_date+'T12:00:00Z')+86400000).toISOString().slice(0,10);
 publishOwnerAttestedCheckout(fixture,{code:'GROWTH10',verification_date:day,checkout_confirmed:true},
   {actions:'true',actor:'harrysandhar01-web',ref:'refs/heads/main',repository:'harrysandhar01-web/growth-guys-growth10-static',now:day+'T20:00:00Z'});
 execFileSync('python3',['-B','-c','import runpy,sys;runpy.run_path("scripts/project_checkout_status.py")["project"](sys.argv[1])',root],{stdio:'pipe'});
}
const expected=JSON.parse(fs.readFileSync(path.join(root,'checkout-status.json')));
const home=fs.readFileSync(path.join(root,'index.html'),'utf8');
const display=value=>new Intl.DateTimeFormat('en-US',{year:'numeric',month:'long',day:'numeric',timeZone:'UTC'}).format(new Date(value+'T12:00:00Z'));
const oldDate=new Date(Date.parse(expected.verification_date+'T12:00:00Z')-86400000).toISOString().slice(0,10);
const commercial=JSON.parse(fs.readFileSync(path.join(root,'api/current-record.json')));
const withLatest=change=>home.replace(/(window\.__RQ_STATE__\s*=\s*)([\s\S]*?)(<\/script>)/,(_,a,b,c)=>{const data=JSON.parse(b.replace(/;\s*$/,''));const q=data.json.queries.find(q=>JSON.stringify(q.queryKey?.[0])==='["verification","latest"]');change(q.state.data);return a+JSON.stringify(data)+';'+c;});
const hashes=dir=>new Map(fs.readdirSync(dir,{recursive:true}).filter(f=>fs.statSync(path.join(dir,f)).isFile()).map(f=>[f,crypto.createHash('sha256').update(fs.readFileSync(path.join(dir,f))).digest('hex')]));

test('source and a fresh isolated deployment agree without requiring a pre-existing build',()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'growth10-current-tree-'));
 try {
  assert.ok(validateDateOnlyTree(root).pages_checked>=2);
  const source=path.join(tmp,'source'),prepared=path.join(tmp,'pages');fs.cpSync(root,source,{recursive:true});
  const original=hashes(source);
  execFileSync(process.execPath,['scripts/prepare-pages-tree.mjs',source,prepared],{stdio:'pipe'});
  assert.deepEqual(hashes(source),original);
  assert.equal(validateDateOnlyTree(prepared).pages_checked,validateDateOnlyTree(root).pages_checked);
  const retained=JSON.parse(fs.readFileSync(path.join(prepared,'api/commercial-record.json')));
  for(const key of ['observed_at','published_at','product_name','quantity','subtotal_cad','discount_cad','total_cad','evidence_url'])assert.deepEqual(retained[key],commercial[key],key);
  assert.ok(home.includes('class="checkout-history-link"'));
  assert.ok(!home.includes('class="current-projection-card"'));
  const history=JSON.parse(fs.readFileSync(path.join(root,commercial.record_url,'record.json')));
  assert.deepEqual(history,commercial);
  assert.deepEqual(fs.readFileSync(path.join(prepared,commercial.evidence_url)),fs.readFileSync(path.join(root,commercial.evidence_url)));
 } finally {fs.rmSync(tmp,{recursive:true,force:true});}
});
test('every current badge and time rejects a different date while historical evidence stays dated',()=>{
 assert.ok(validateCurrentHTML(home,expected,'index.html'));
 const mutations=[
  [ `name="verification:date" content="${expected.verification_date}"`,`name="verification:date" content="${oldDate}"`],
  [ `g10-fact-value">${display(expected.verification_date)}`,`g10-fact-value">${display(oldDate)}`],
  [ `datetime="${expected.verification_date}">${display(expected.verification_date)}`,`datetime="${oldDate}">${display(oldDate)}`]
 ];
 for(const [from,to] of mutations){const broken=home.replace(from,to);assert.notEqual(broken,home);assert.throws(()=>validateCurrentHTML(broken,expected,'index.html'),/current_date_contradiction/);}
});
test('hydration rejects an old date, invented midnight and inherited commercial values',()=>{
 for(const change of [r=>r.verifiedAt=oldDate,r=>r.verifiedAt=expected.verification_date+'T00:00:00Z',r=>r.recordReference=commercial.record_reference,r=>r.screenshotUrl=commercial.evidence_url,r=>r.total_cad=commercial.total_cad,r=>r.productName=commercial.product_name,r=>r.currentRecordSummary='Current record '+display(oldDate)]){
  assert.throws(()=>validateCurrentHTML(withLatest(change),expected,'index.html'),/current_date_contradiction/);
 }
});
test('structured current record and Claim must use the accepted calendar date',()=>{
 const from='"name":"Current GROWTH10 checkout record","value":"GROWTH10: Verified at Checkout on '+display(expected.verification_date)+'.';
 const to='"name":"Current GROWTH10 checkout record","value":"GROWTH10: Verified at Checkout on '+display(oldDate)+'.';
 const broken=home.replace(from,to);assert.notEqual(broken,home);assert.throws(()=>validateCurrentHTML(broken,expected,'index.html'),/schema_current_record/);
 const claim=home.replace('"temporalCoverage":"'+expected.verification_date+'"','"temporalCoverage":"'+oldDate+'"');assert.notEqual(claim,home);assert.throws(()=>validateCurrentHTML(claim,expected,'index.html'),/current_date_contradiction/);
});
test('original historical records, screenshots and font binaries retain their immutable baseline bytes',()=>{
 const baseline='8cb946a9733072211035b74e2ca8792f12b74bbf';
 const files=execFileSync('git',['ls-tree','-r','--name-only',baseline],{encoding:'utf8'}).trim().split('\n').filter(f=>f.startsWith('public/evidence/')||f.startsWith('public/manus-storage/')||f.startsWith('public/fonts/')||/^public\/owner-records\/[^/]+\/record\.json$/.test(f)&&!f.endsWith('/current/record.json'));
 for(const file of files)assert.deepEqual(fs.readFileSync(file),execFileSync('git',['show',baseline+':'+file],{maxBuffer:20*1024*1024}),file);
});
test('compiled provider uses the actual date-only source rather than a timezone instant formatter',()=>{
 const script=home.match(/src="(\/assets\/index-current-[^"/]+\.js)"/)[1];
 const source=fs.readFileSync(path.join(root,script),'utf8');const provider=source.slice(source.indexOf('function FG('),source.indexOf('function Br()'));
 assert.ok(provider.includes('window.__CHECKOUT_STATUS__?.verification_date'));
 const data=JSON.parse(home.match(/window\.__RQ_STATE__\s*=\s*([\s\S]*?)<\/script>/)[1].replace(/;\s*$/,'')).json.queries.find(q=>JSON.stringify(q.queryKey?.[0])==='["verification","latest"]').state.data;
 const render=new Function('window','sr','c','uw','g10LatestQueryOptions','zG',provider+';return FG({children:null}).value;');
 const result=render({__CHECKOUT_STATUS__:expected},{verification:{latest:{useQuery:()=>({data,isLoading:false})}}},{jsx:(_,props)=>props},{Provider:{}},()=>({}),()=>{throw Error('do not instant-format a date-only source');});
 assert.equal(result.verifiedIso,expected.verification_date);assert.equal(result.verifiedLabel,display(expected.verification_date));assert.equal(result.productName,null);assert.equal(result.screenshotUrl,null);assert.equal(result.publishedIso,null);
});
test('a later authorized date regenerates all current surfaces without advancing original evidence',()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'growth10-next-date-'));
 try {
  fs.cpSync(root,path.join(tmp,'public'),{recursive:true});
  const next=new Date(Date.parse(expected.verification_date+'T12:00:00Z')+86400000).toISOString().slice(0,10);
  publishOwnerAttestedCheckout(tmp,{code:'GROWTH10',verification_date:next,checkout_confirmed:true},{actions:'true',actor:'harrysandhar01-web',ref:'refs/heads/main',repository:'harrysandhar01-web/growth-guys-growth10-static',now:next+'T20:00:00Z'});
  execFileSync('python3',['-B','-c','import runpy,sys;runpy.run_path("scripts/project_checkout_status.py")["project"](sys.argv[1])',path.join(tmp,'public')],{stdio:'pipe'});
  const prepared=path.join(tmp,'pages');execFileSync(process.execPath,['scripts/prepare-pages-tree.mjs',path.join(tmp,'public'),prepared],{stdio:'pipe'});
  assert.equal(validateDateOnlyTree(prepared).verification_date,next);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(prepared,'api/commercial-record.json'))),JSON.parse(fs.readFileSync(path.join(prepared,'owner-records',commercial.record_reference,'record.json'))));
  assert.equal(JSON.parse(fs.readFileSync(path.join(tmp,'public/api/current-record.json'))).observed_at,commercial.observed_at);
 }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
