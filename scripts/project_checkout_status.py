"""Project a sanitized date-only checkout attestation, never reuse old money/photos as new evidence."""
from pathlib import Path
from html import escape
from datetime import date
import json
import re

MARKER = re.compile(r'<!-- CHECKOUT_STATUS_START -->[\s\S]*?<!-- CHECKOUT_STATUS_END -->\n?')
SCHEMA = re.compile(r'<script\b[^>]*id="checkout-status-schema"[^>]*>[\s\S]*?</script>')


def project(public, deployment=False):
    public = Path(public)
    path = public / 'checkout-status.json'
    if not path.exists():
        return []
    current = json.loads(path.read_text())
    if current.get('code') != 'GROWTH10' or current.get('status') != 'Verified at Checkout' or current.get('timestamp_precision') != 'date':
        raise ValueError('invalid_date_only_checkout_status')
    commercial_path = public / ('api/commercial-record.json' if (public/'api/commercial-record.json').exists() else 'api/current-record.json')
    commercial_source = json.loads(commercial_path.read_text())
    # A newer genuine checkout wins; an older date-only attestation never pins it back.
    if commercial_source.get('observed_at', '')[:10] > current['verification_date']:
        return []
    observed = date.fromisoformat(current['verification_date'])
    display = f'{observed:%B} {observed.day}, {observed.year}'
    origin = 'https://growthguysgrowth10.ca'
    block = ('<!-- CHECKOUT_STATUS_START --><div id="checkout-status"><p><strong>GROWTH10: Verified at Checkout</strong></p>'
             f'<p><time datetime="{observed.isoformat()}">{display}</time></p>'
             '<p>GROWTH10 is a Growth Guys promo code, discount code and coupon code. Read the <a href="/verification-archive/">dated evidence archive</a>; historical observations are not a guarantee of future eligibility.</p>'
             '<p>No product, amount or payment details are provided for this date. Earlier commercial amounts and images belong to their separately dated records.</p>'
             f'<a href="{current["record_url"]}" style="min-height:48px;display:inline-flex;align-items:center">View dated checkout record</a>'
             '<p>Earlier commercial records: <a href="/owner-records/growth10-checkout-20261207172800-47987428762/">December 7</a> · <a href="/owner-records/growth10-checkout-20261208131033-48067622177/">December 8</a> · <a href="/owner-records/growth10-checkout-20261209174300-48366610036/">December 9</a>.</p></div><!-- CHECKOUT_STATUS_END -->')
    changed = []
    for path in public.rglob('*.html'):
        relative = path.relative_to(public)
        if relative.parts[0] in {'api', 'owner-records', 'observations', 'evidence', 'manus-storage'} or (relative.parts[0] == 'verification-archive' and str(relative) != 'verification-archive/index.html'):
            continue
        original = path.read_text()
        if 'verification:current-record' not in original:
            continue
        updated = SCHEMA.sub('', MARKER.sub('', original))
        updated = re.sub(r'<script>window\.__CHECKOUT_STATUS__=.*?</script>', '', updated)
        canonical = re.search(r"<link\b[^>]*rel=[\"']canonical[\"'][^>]*href=[\"']([^\"']+)", updated)
        if not canonical:
            continue
        # Keep the original commercial module untouched and distinguish its date explicitly.
        module = re.search(r'<section\b[^>]*(?:id="current-record"|current-record-refresh|verification-record-summary)[^>]*>', updated)
        if module:
            at = module.end()
            updated = updated[:at] + block + updated[at:]
        elif '</main>' in updated:
            updated = updated.replace('</main>', block + '</main>', 1)
        description = f'GROWTH10: Verified at Checkout on {display}. Product, amount and payment details for this date are not provided. Earlier commercial evidence remains separately dated.'
        updated = re.sub(r'(<meta\b[^>]*(?:name|property)="(?:description|og:description|twitter:description)"[^>]*content=")[^"]*(")', lambda m: m[1] + escape(description + ' ' + re.sub('<[^>]+>', '', re.search(r'<title[^>]*>(.*?)</title>', updated, re.S)[1]), quote=True) + m[2], updated)
        updated = re.sub(r'<meta\b[^>]*name="verification:(?:date|status|record-reference|current-record)"[^>]*>', '', updated)
        tags = (f'<meta name="verification:date" content="{observed.isoformat()}">'
                '<meta name="verification:status" content="Verified at Checkout">'
                f'<meta name="verification:record-reference" content="{current["record_reference"]}">'
                f'<meta name="verification:current-record" content="{escape(description, quote=True)} Verification date: {observed.isoformat()}.">')
        schema = {'@context': 'https://schema.org', '@type': 'Claim', '@id': canonical[1] + '#checkout-status',
                  'text': description, 'temporalCoverage': observed.isoformat(), 'citation': origin + current['record_url']}
        updated = updated.replace('</head>', '<script>window.__CHECKOUT_STATUS__=' + json.dumps(current, separators=(',', ':')) + ';</script>' + tags + '<script type="application/ld+json" id="checkout-status-schema">' + json.dumps(schema, separators=(',', ':')) + '</script></head>', 1)
        def hydration(m):
            data=json.loads(m[2].rstrip(';\n '))
            for q in data.get('json',{}).get('queries',[]):
                if q.get('queryKey',[None])[0]==['verification','latest']:
                    item=q['state']['data']
                    meta=item.get('pageMetadata')
                    if meta: meta['description']=description + ' ' + meta['title']
            return m[1]+json.dumps(data,separators=(',',':')).replace('<','\\u003c')+';'+m[3]
        updated=re.sub(r'(<script[^>]*>window\.__RQ_STATE__\s*=\s*)(.*?)(</script>)',hydration,updated,flags=re.S)
        if updated != original:
            path.write_text(updated)
            changed.append(str(relative))
    record_dir = public / current['record_url'].lstrip('/')
    record_dir.mkdir(parents=True, exist_ok=True)
    detail = ('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
              f'<title>GROWTH10 Checkout Record | {display}</title><meta name="description" content="GROWTH10: Verified at Checkout on {display}; date-only record without new commercial amounts or image.">'
              f'<link rel="canonical" href="{origin + current["record_url"]}"><meta property="og:url" content="{origin + current["record_url"]}"></head>'
              f'<body><h1>GROWTH10 Checkout Record</h1>{block}<p><a href="/verification-archive/">Dated record archive</a></p></body></html>\n')
    (record_dir / 'index.html').write_text(detail)
    for name in ['sitemap.xml']:
        target = public / name
        s = target.read_text()
        if origin + current['record_url'] not in s:
            s = s.replace('</urlset>', '<url><loc>' + origin + current['record_url'] + '</loc></url></urlset>')
            target.write_text(s)
    route_map=public/'static-route-map.json'
    data=json.loads(route_map.read_text()); data[current['record_url']]=current['record_url']+'index.html'; data[current['record_url'].rstrip('/')]=current['record_url']+'index.html'; route_map.write_text(json.dumps(data,indent=2)+'\n')
    manifest=public/'deployment-manifest.json'
    data=json.loads(manifest.read_text()); count=len(re.findall(r'<loc\b',(public/'sitemap.xml').read_text())); data['canonicalSnapshot'].update(publicRouteCount=count,sitemapUrlCount=count); manifest.write_text(json.dumps(data,indent=2)+'\n')
    if deployment:
        commercial = json.loads((public / 'api/current-record.json').read_text())
        (public / 'api/commercial-record.json').write_text(json.dumps(commercial, indent=2) + '\n')
        for relative in ['api/current-record.json', 'api/current-record/index.html', 'current-record.json', 'owner-records/current.json']:
            target = public / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(json.dumps(current, indent=2) + '\n')
        variants = public / 'api/variants/index.html'
        if variants.exists():
            data = json.loads(variants.read_text())
            data.update(record_reference=current['record_reference'], status=current['status'], verification_date=current['verification_date'], record=current)
            data.pop('observed_at', None)
            variants.write_text(json.dumps(data, indent=2) + '\n')
        for relative in ['verification-feed.json', 'api/verification-feed.json']:
            target = public / relative
            feed = json.loads(target.read_text())
            entry = {'id': current['record_reference'], 'url': origin + current['record_url'], 'title': 'GROWTH10: Verified at Checkout',
                     '_observed_on': observed.isoformat(), 'content_text': description}
            feed['items'] = [entry] + [item for item in feed.get('items', []) if item.get('id') != entry['id']]
            target.write_text(json.dumps(feed, indent=2) + '\n')
        for relative in ['api/verification-history.json','api/evidence-index.json']:
            p=public/relative
            if p.exists():
                data=json.loads(p.read_text()); data.update(current_record_reference=current['record_reference'],current_observed_on=observed.isoformat()); data.pop('current_observed_at',None)
                if 'records' in data:
                    for row in data['records']:row['current']=False
                    data['records']=[dict(current,current=True)]+[row for row in data['records'] if row.get('record_reference')!=current['record_reference']];data['record_count']=len(data['records'])
                p.write_text(json.dumps(data,indent=2)+'\n')
        llms=public/'llms.txt'
        if llms.exists():llms.write_text(re.sub(r'\n## Latest checkout status\n[\s\S]*?(?=\n## |\Z)','',llms.read_text()).rstrip()+'\n\n## Latest checkout status\n'+description+'\nRecord: '+origin+current['record_url']+'\n')
        xml=public/'feed.xml'
        if xml.exists():
            s=xml.read_text(); entry='<entry><id>'+origin+current['record_url']+'</id><title>GROWTH10: Verified at Checkout</title><link href="'+origin+current['record_url']+'"/><content type="text">'+description+'</content></entry>'
            s=re.sub(r'<entry><id>'+re.escape(origin+current['record_url'])+r'</id>[\s\S]*?</entry>','',s)
            if '</feed>' in s:s=s.replace('</feed>',entry+'</feed>')
            elif '</channel>' in s:
                item='<item><guid>'+origin+current['record_url']+'</guid><title>GROWTH10: Verified at Checkout</title><link>'+origin+current['record_url']+'</link><description>'+description+'</description></item>'
                s=re.sub(r'<item><guid>'+re.escape(origin+current['record_url'])+r'</guid>[\s\S]*?</item>','',s);s=s.replace('</channel>',item+'</channel>')
            xml.write_text(s)
        (public / 'api/checkout-status.json').write_text(json.dumps(current, indent=2) + '\n')
    return changed
