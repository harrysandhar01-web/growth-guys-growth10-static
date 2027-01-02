import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {projectExistingDetail} from './project-existing-detail.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'detail-'));
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  const ref='growth10-owner-20270101120555-53145809776';
  const folder='owner-records/'+ref+'/';
  const record={code:'GROWTH10',record_reference:ref, record_url:'/'+folder,
    observed_at:'2027-01-01T12:05:55.451Z',published_at:'2027-01-01T13:34:57.060Z',
    verification_date:'2027-01-01', payment_method:'Interac e-Transfer', shipping_cad:'20.00',
    currency_fee_discount_cad:'2.70',subtotal_cad:'30.00', discount_cad:'3.00', total_cad:'44.30',
    product_name:'Test product',evidence_url:'/evidence/test/checkout.webp'};
  const row={...record, current:true,payment_adjustment_cad:'2.70',payment_adjustment_label:'Interac e-Transfer discount'};
  const write=(file,value)=>{fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});
    fs.writeFileSync(path.join(root,file),typeof value==='string'?value:JSON.stringify(value));};
  const copies=['api/current-record.json',folder+'record.json','owner-records/current.json','api/checkout-status.json','checkout-status.json'];
  for (const file of copies) write(file,record);
  write(folder+'index.html','<html><head></head><body>Record</body></html>');
  write('api/verification-history.json',{records:[row]});
  return {root,folder,record,row,copies,write,read:file=>fs.readFileSync(path.join(root,file),'utf8')};
}
test('repeat projection keeps original amount, reference and observation on every copy', t=>{
  const {root,record,copies,folder,read}=fixture(t);
  projectExistingDetail(root);
  const html=read(folder+'index.html');
  projectExistingDetail(root);
  assert.equal(read(folder+'index.html'),html);
  assert.equal(html.split('id="checkout-observation"').length,2);
  const page=JSON.parse(html.match(/checkout-observation">(.+?)<\/script>/)[1]);
  assert.equal(page.image.dateCreated,record.observed_at);
  assert.equal(page.datePublished,record.published_at);
  assert.equal(page.temporalCoverage,record.verification_date);
  for(const name of copies)assert.deepEqual(JSON.parse(read(name)),{...record,payment_adjustment_label:'Interac e-Transfer discount'});
});
for (const field of ['payment_adjustment_cad','payment_method','observed_at','published_at','payment_adjustment_label'])
  test('reject history conflict in '+field,t=>{
    const {root,row,write}=fixture(t);
    write('api/verification-history.json',{records:[{...row,[field]:'wrong'}]});
    assert.throws(()=>projectExistingDetail(root),assert.AssertionError);
  });

import {projectRetainedDetails} from './project-existing-detail.mjs';
test('repairing historical detail leaves a newer current pointer and bytes intact',t=>{
  const {root,folder,read,row,write}=fixture(t);
  const pointer='api/current-record.json';
  write(pointer,{record_reference:'growth10-owner-20270102092314-53278405877'});
  const before=read(pointer);
  write('api/verification-history.json',{records:[{...row,current:false}]});
  projectRetainedDetails(root);
  projectRetainedDetails(root);
  assert.equal(read(pointer),before);
  assert.equal(read(folder+'index.html').split('id="checkout-observation"').length,2);
  assert.equal(JSON.parse(read(folder+'record.json')).payment_adjustment_label,row.payment_adjustment_label);
});
