import fs from 'node:fs';
import crypto from 'node:crypto';
const origin = 'https://growthguysgrowth10.ca';
const record = JSON.parse(fs.readFileSync('public/api/current-record.json'));
const routes = ['/', '/growth10/', '/api/current-record.json', '/api/current-record/', '/api/variants/', '/robots.txt', '/sitemap.xml', record.evidence_url,
  '/owner-records/growth10-owner-20261215090800-49497451840/audit.json'];
const results = [];
for (const route of routes) {
  for (const noCache of route === '/api/current-record.json' ? [false, true] : [true]) {
    const url = new URL(route, origin);
    if (noCache) url.searchParams.set('baseline', new Date().toISOString());
    try {
      const response = await fetch(url, { headers: noCache ? { 'Cache-Control': 'no-cache, no-store' } : {}, signal: AbortSignal.timeout(20000) });
      const body = Buffer.from(await response.arrayBuffer());
      const text = body.toString();
      const row = { route, no_cache: noCache, status: response.status, final_url: response.url,
        checked_at: new Date().toISOString(), body_sha256: crypto.createHash('sha256').update(body).digest('hex'),
        headers: Object.fromEntries(['content-type','cache-control','age','x-cache','x-robots-tag','strict-transport-security'].map(k => [k, response.headers.get(k)])) };
      if (route === record.evidence_url) row.original_evidence_hash_matches = row.body_sha256 === record.evidence_sha256;
      if (/current-record|variants/.test(route)) {
        try { const data = JSON.parse(text); const value = data.record || data;
          Object.assign(row, { record_reference: value.record_reference, observed_at: value.observed_at,
            current_matches: value.record_reference === record.record_reference && value.observed_at === record.observed_at });
        } catch { row.valid_json = false; }
      }
      if (route === '/' || route === '/growth10/') {
        Object.assign(row, { title: text.match(/<title>(.*?)<\/title>/s)?.[1],
          canonical: text.match(/<link\b[^>]*rel="canonical"[^>]*href="([^"]+)"/)?.[1],
          current_matches: text.includes(record.record_reference) && text.includes(record.product_name),
          unsupported_daily_claim_present: /verified daily/i.test(text) });
      }
      if (route.endsWith('/audit.json')) row.operational_audit_publicly_accessible = response.ok;
      results.push(row);
    } catch (error) { results.push({route, no_cache:noCache, error:error.message, checked_at:new Date().toISOString()}); }
  }
}
const output = {site:'GROWTH10',scope:'Read-only existing production baseline; not deployment acceptance of branch changes',
  expected_record:record.record_reference,original_observed_at:record.observed_at,checked_at:new Date().toISOString(),results};
fs.writeFileSync(process.argv[2] || 'growth10-public-baseline.json', JSON.stringify(output,null,2)+'\n');
console.log(JSON.stringify({site:'GROWTH10',readbacks:results.length,errors:results.filter(x=>x.error).length,record:record.record_reference}));
