"""Project accepted date-only checkout status; retain commercial evidence as history.

checkout-status.json, bound to its accepted dated archive, is authoritative. A
confirmation date is never promoted to an invented instant, product or image.
Source commercial JSON and all original evidence remain immutable; current API
aliases are changed only in the generated deployment copy.
"""
from pathlib import Path
from html import escape
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo
import json
import re
import runpy
import hashlib
import os
current_record_copy = runpy.run_path(str(Path(__file__).with_name('current_record_copy.py')))['current_record_copy']

MARKER = re.compile(r'<!-- CHECKOUT_STATUS_START -->[\s\S]*?<!-- CHECKOUT_STATUS_END -->\n?')
SCHEMA = re.compile(r'<script\b[^>]*id="checkout-status-schema"[^>]*>[\s\S]*?</script>')
FIELDS = {'code', 'status', 'verification_date', 'timestamp_precision', 'record_reference', 'record_url', 'observation_type'}
STATUS = 'Verified at Checkout'
ORIGIN = 'https://growthguysgrowth10.ca'
LEGACY = runpy.run_path(str(Path(__file__).with_name('project-current-checkout-copy.py')))
synchronize = runpy.run_path(str(Path(__file__).with_name('checkout_publication_metadata.py')))['synchronize']


def accepted_status(public):
    path = Path(public) / 'checkout-status.json'
    if not path.exists():
        return None
    current = json.loads(path.read_text())
    if current.get('observed_at'):
        archived = Path(public) / current['record_url'].lstrip('/') / 'record.json'
        record = json.loads(archived.read_text())
        if current_record_copy(current) != dict(current_record_copy(record), status=STATUS) or record.get('observation_type') != 'checkout':
            raise ValueError('accepted_commercial_archive_mismatch')
        return current_record_copy(current)
    if (set(current) != FIELDS or current.get('code') != 'GROWTH10'
            or current.get('status') != STATUS or current.get('timestamp_precision') != 'date'
            or current.get('observation_type') != 'checkout'
            or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', current.get('verification_date', ''))):
        raise ValueError('invalid_date_only_checkout_status')
    observed = date.fromisoformat(current['verification_date'])
    reference = 'growth10-checkout-date-' + observed.strftime('%Y%m%d')
    if current['record_reference'] != reference or current['record_url'] != '/owner-records/' + reference + '/':
        raise ValueError('invalid_date_only_checkout_identity')
    archived = Path(public) / current['record_url'].lstrip('/') / 'record.json'
    if not archived.is_file() or json.loads(archived.read_text()) != current:
        raise ValueError('accepted_date_only_archive_mismatch')
    return current


def historical_cards(html):
    """Move commercial cards behind archive links; accepted originals are untouched."""
    spans = []
    for tag, attrs, start, opening_end, closing_start, end in LEGACY['Spans'](html).elements:
        if tag == 'div' and 'current-projection-card' in attrs.get('class', '').split():
            block = '<div class="checkout-history-link"><a href="/verification-archive/">Historical product and coupon records</a></div>'
            spans.append((start, end, block))
    for start, end, block in sorted(spans, reverse=True):
        html = html[:start] + block + html[end:]
    return html


def current_body(html, current, display):
    html = historical_cards(html)
    # The legacy mask preserves real archive articles, galleries and scripts.
    # Also mask each explicitly historical commercial card before current dates
    # are updated: never relabel Dec 16 money/photos as Dec 17 evidence.
    protected = []
    for tag, attrs, start, opening_end, closing_start, end in LEGACY['Spans'](html).elements:
        if attrs.get('data-historical-commercial') == 'true':
            protected.append((start, end))
    values = {}
    for index, (start, end) in reversed(list(enumerate(protected))):
        token = '@@COMMERCIAL_HISTORY_' + str(index) + '@@'
        values[token] = html[start:end]
        html = html[:start] + token + html[end:]
    html, original = LEGACY['mask'](html)
    def time_element(m):
        opening = re.sub(r'\b(?:datetime|dateTime)="[^"]*"', 'datetime="' + current['verification_date'] + '"', m[1])
        return opening + display + m[3]
    html = re.sub(r'(<time\b[^>]*>)(.*?)(</time>)', time_element, html, flags=re.S)
    html = re.sub(r'data-(?:owner-)?current-record="[^"]*"', 'data-current-record="' + current['record_reference'] + '"', html)
    html = re.sub(r'data-observed-at="[^"]*"', 'data-verification-date="' + current['verification_date'] + '"', html)
    # Published is not a confirmed publication instant. Display the actual
    # date-only verification source instead of retaining the old current date.
    html = re.sub(r'(<span class="g10-fact-label">)(Published|Verification date|Current dated record)(</span><span class="g10-fact-value">)[^<]*(</span>)',
                  lambda m: m[1] + ('Verification date' if m[2] == 'Published' else m[2]) + m[3] + display + m[4], html)
    html = re.sub(r'(Last verified checkout result</strong>\s*)[^<]+', lambda m: m[1] + display, html)
    html = re.sub(r'(Current documented record:\s*)' + LEGACY['DISPLAY_DATE'], lambda m: m[1] + display, html)
    # When a current answer cites retained arithmetic, make its historical basis
    # explicit. Do not silently make that arithmetic part of the new date.
    html = re.sub(r'<div class="g10-fact"><span class="g10-fact-label">(?:Historical observed reduction|Observed reduction)</span><span class="g10-fact-value">[^<]*</span></div>', '', html)
    html = html.replace('Documented pre-payment cart check; no purchase was made.', 'GROWTH10 promo code')
    html = html.replace(' · ✓ 10% item discount recorded before payment · ✓ New dates reflect confirmed checks', ' · 10% promo discount')
    html = html.replace('Current status and current successful timestamp are published on the current documented record.', 'Current status and verification date are published on the current record.')
    html = html.replace('The latest record shows', 'The historical commercial record shows')
    html = LEGACY['restore'](html, original)
    # Keep the current date attached to the primary record panel after every
    # future projection; do not leave it only in the lower fact summary.
    badge = ('<p style="display:inline-flex;margin:0 0 10px;padding:.3rem .65rem;'
             'border-radius:999px;background:#dcefd8;color:#176034;font:800 .82rem/1.2 '
             'system-ui,sans-serif;letter-spacing:.04em;text-transform:uppercase">'
             'Current record · ' + display + '</p>')
    if 'Current record · ' not in html:
        html = html.replace('<div class="current-projection-card">',
                            '<div class="current-projection-card">' + badge, 1)
    return LEGACY['restore'](html, values)


def current_schema(html, current, description, display):
    def ld(m):
        data = json.loads(m[2])
        def visit(item):
            if isinstance(item, list):
                for child in item: visit(child)
            elif isinstance(item, dict):
                typ = item.get('@type')
                if typ in {'WebPage', 'Article', 'BlogPosting'}:
                    item['description'] = description
                    if 'name' in item:
                        item['name'] = re.sub(r'(Current record: |Latest )' + LEGACY['DISPLAY_DATE'], lambda x: x[1] + display, item['name'])
                    properties = item.setdefault('additionalProperty', [])
                    properties[:] = [x for x in properties if not re.search(r'verification (?:status|date)|latest.*record|current.*record', x.get('name', ''), re.I)]
                    properties.extend([{'@type': 'PropertyValue', 'name': 'Verification status', 'value': STATUS},
                                       {'@type': 'PropertyValue', 'name': 'Current GROWTH10 checkout record', 'value': description},
                                       {'@type': 'PropertyValue', 'name': 'Verification date', 'value': current['verification_date']}])
                if typ == 'FAQPage':
                    for q in item.get('mainEntity', []):
                        if re.search(r'current|still (?:work|active)|what does.*GROWTH10.*do', q.get('name', ''), re.I):
                            q.setdefault('acceptedAnswer', {})['text'] = description
                for child in item.get('@graph', []): visit(child)
        visit(data)
        return m[1] + LEGACY['encoded_json'](data) + m[3]
    return re.sub(r'(<script[^>]*type="application/ld\+json"[^>]*>)(.*?)(</script>)', ld, html, flags=re.S)


def date_only_hydration(html, current, description):
    def hydration(m):
        raw = m[2]
        data = json.loads(raw.rstrip(';\n '))
        ranges = LEGACY['json_ranges'](raw)
        replacements = []
        for index, query in enumerate(data.get('json', {}).get('queries', [])):
            if query.get('queryKey', [None])[0] != ['verification', 'latest']:
                continue
            # This is a presentation projection, not a new checkout record.
            # No old commercial fields or fake midnight instant are carried over.
            item = {'code': current['code'], 'status': STATUS, 'verificationLabel': STATUS,
                    'verifiedAt': current['verification_date'], 'observationType': 'checkout',
                    'recordReference': current['record_reference'], 'recordUrl': current['record_url'],
                    'projectionVersion': 1, 'publicSummary': description,
                    'currentRecordAnswer': description, 'currentRecordSummary': description,
                    'seoDescription': description}
            meta = query.get('state', {}).get('data', {}).get('pageMetadata')
            if meta:
                item['pageMetadata'] = dict(meta, description=description + ' ' + meta['title'])
            start, end = ranges[('json', 'queries', index, 'state', 'data')]
            replacements.append((start, end, LEGACY['encoded_json'](item)))
        for start, end, value in reversed(replacements):
            raw = raw[:start] + value + raw[end:]
        return m[1] + raw + m[3]
    return re.sub(r'(<script[^>]*>window\.__RQ_STATE__\s*=\s*)(.*?)(</script>)', hydration, html, flags=re.S)


def date_only_runtime(value):
    """Date-only labels must not pass through Toronto's midnight instant formatter."""
    # Keep the accepted source date literal in the provider used by all badges,
    # summaries and time elements; no timezone-derived day-16 or invented time.
    value = value.replace('verifiedIso:i?.toISOString()??null', 'verifiedIso:window.__CHECKOUT_STATUS__?.verification_date??i?.toISOString()??null')
    # The newer commercial provider prefers a preformatted observation label.
    # A historical date-only view has neither an instant nor a display time.
    value = value.replace('verifiedLabel:n.data?.observedDisplayLabel??(i?zG(i):null)',
                          'verifiedLabel:window.__CHECKOUT_STATUS__?.verification_date?new Intl.DateTimeFormat("en-CA",{year:"numeric",month:"long",day:"numeric",timeZone:"UTC"}).format(new Date(window.__CHECKOUT_STATUS__.verification_date+"T00:00:00Z")):(n.data?.observedDisplayLabel??(i?zG(i):null))')
    value = value.replace('verifiedLabel:i?zG(i):null', 'verifiedLabel:window.__CHECKOUT_STATUS__?new Intl.DateTimeFormat("en-CA",{year:"numeric",month:"long",day:"numeric",timeZone:"UTC"}).format(new Date(window.__CHECKOUT_STATUS__.verification_date+"T00:00:00Z")):i?zG(i):null')
    value = value.replace('publishedIso:s?.toISOString()??null', 'publishedIso:window.__CHECKOUT_STATUS__?null:s?.toISOString()??null')
    value = value.replace('Current documented cart record — ', 'Current checkout record — ')
    value = value.replace('text:n.currentRecordAnswer+" Observed "+zG(new Date(n.verifiedAt))+"."', 'text:window.__CHECKOUT_STATUS__?n.currentRecordAnswer:n.currentRecordAnswer+" Observed "+zG(new Date(n.verifiedAt))+"."')
    value = value.replace('la="Documented pre-payment cart observation; no purchase was made."', 'la="GROWTH10 promo code"')
    value = value.replace(' · ✓ 10% reduction recorded before payment · ✓ Only qualifying observations replace the current record', ' · 10% promo discount')
    value = value.replace('Latest documented result: 10% cart reduction before payment', 'GROWTH10: 10% promo discount')
    value = value.replace('Current status and latest successful timestamp are published on the current documented record.', 'Current status and verification date are published on the current record.')
    return value


def commercial_date(record):
    observed = datetime.fromisoformat(record['observed_at'].replace('Z', '+00:00'))
    return observed.astimezone(ZoneInfo('America/Toronto')).date().isoformat()


def sync_commercial_claims(public, record):
    """Refresh only current claims. Archived record pages retain their dates."""
    day = commercial_date(record)
    observed = date.fromisoformat(day)
    label = f'GROWTH10: Verified at Checkout on {observed:%B} {observed.day}, {observed.year}.'
    def runtime(match):
        data = json.loads(match[1])
        data.update(verification_date=day, record_reference=record['record_reference'],
                    record_url=record['record_url'])
        return '<script>window.__CHECKOUT_STATUS__=' + json.dumps(data, separators=(',', ':')) + ';</script>'

    def claim(match):
        opening, body = match[0].split('>', 1)
        data = json.loads(body.removesuffix('</script>'))
        data.update(text=label, temporalCoverage=day, citation=ORIGIN + record['record_url'])
        return opening + '>' + json.dumps(data, separators=(',', ':')) + '</script>'

    changed = []
    for page in public.rglob('*.html'):
        rel = page.relative_to(public)
        if rel.parts[0] in {'owner-records', 'evidence', 'observations', 'manus-storage', 'api'}:
            continue
        original = page.read_text()
        if 'checkout-status-schema' not in original or 'verification:current-record' not in original:
            continue
        text = SCHEMA.sub(claim, original)
        text = re.sub(r'<script>window[.]__CHECKOUT_STATUS__=(.*?);</script>', runtime, text)
        text = re.sub(r'("name":"Verification date","value":")\d{4}-\d{2}-\d{2}"',
                      lambda m: m[1] + day + '"', text)
        if text != original:
            page.write_text(text)
            changed.append(str(rel))
    return changed


def utc_key(value):
    """Order UTC instants exactly, including fractional seconds beyond microseconds."""
    match = re.fullmatch(r'(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?(?:Z|\+00:00)', value)
    if not match:
        raise ValueError('invalid_commercial_instant')
    return datetime.fromisoformat(match[1]), (match[2] or '').ljust(9, '0')


def supersedes_status(source, current):
    if not current.get('observed_at'):
        return commercial_date(source) > current['verification_date']
    observed = utc_key(source['observed_at'])
    previous = utc_key(current['observed_at'])
    if observed != previous:
        return observed > previous
    # A later deployment may refresh status, never rebind an accepted event.
    if source.get('evidence_event_key') or current.get('evidence_event_key'):
        for key in ('evidence_event_key', 'record_reference', 'observed_at', 'evidence_url',
                    'currency', 'product_name', 'quantity', 'subtotal_cad', 'discount_cad',
                    'shipping_cad', 'currency_fee_discount_cad', 'tax_cad', 'total_cad',
                    'payment_method', 'payment_method_changed', 'bitcoin_adjustment_cad'):
            if current.get(key) != source.get(key):
                return False
    # A corrected publication retains the same original observation and image.
    # The caller still verifies the accepted archive and image bytes before writing.
    return (source['observed_at'] == current['observed_at']
            and source.get('code') == current.get('code') == 'GROWTH10'
            and source.get('run_type') == current.get('run_type')
            and source.get('evidence_sha256') == current.get('evidence_sha256')
            and source.get('verification_date') == commercial_date(source)
            and utc_key(source['published_at']) > utc_key(current['published_at']) >= observed)


def project(public, deployment=False):
    public = Path(public)
    current = accepted_status(public)
    if current is None:
        return []
    latest = json.loads((public / 'api/current-record.json').read_text())
    commercial_path = public / ('api/current-record.json' if latest.get('observed_at') else 'api/commercial-record.json')
    commercial_source = json.loads(commercial_path.read_text())
    # A newer genuine checkout wins; an older date-only attestation never pins it back.
    newer = supersedes_status(commercial_source, current)
    if current.get('observed_at') and not newer:
        return sync_commercial_claims(public, current) if deployment else []
    if newer:
        archived = public / commercial_source['record_url'].lstrip('/') / 'record.json'
        if current_record_copy(json.loads(archived.read_text())) != commercial_source or commercial_source.get('observation_type') != 'checkout':
            raise ValueError('new_commercial_archive_mismatch')
        evidence = public / commercial_source['evidence_url'].lstrip('/')
        if not evidence.is_file() or hashlib.sha256(evidence.read_bytes()).hexdigest() != commercial_source.get('evidence_sha256'):
            raise ValueError('new_commercial_evidence_hash_mismatch')
        status = dict(commercial_source, status=STATUS)
        for relative in ['checkout-status.json', 'api/checkout-status.json']:
            (public / relative).write_text(json.dumps(status, indent=2) + '\n')
        llms = public / 'llms.txt'
        if llms.exists():
            value = re.sub(r'\n## (?:Latest checkout status|Historical commercial checkout observation)\n[\s\S]*?(?=\n## |\Z)', '', llms.read_text())
            observed = date.fromisoformat(commercial_date(commercial_source))
            display = f'{observed:%B} {observed.day}, {observed.year}'
            llms.write_text(value.rstrip() + '\n\n## Latest checkout status\nGROWTH10: Verified at Checkout on ' + display + '.\nObserved at: ' + commercial_source['observed_at'] + '\nRecord: ' + ORIGIN + commercial_source['record_url'] + '\nEvidence: ' + ORIGIN + commercial_source['evidence_url'] + '\n')
        return ['checkout-status.json', 'api/checkout-status.json', 'llms.txt'] + sync_commercial_claims(public, status)
    observed = date.fromisoformat(current['verification_date'])
    display = f'{observed:%B} {observed.day}, {observed.year}'
    origin = ORIGIN
    description = f'GROWTH10: Verified at Checkout on {display}.'
    example_path = public / 'owner-records/growth10-cart-3dce498c9096f1e132b86d94/record.json'
    example = ''
    if example_path.exists():
        cart = json.loads(example_path.read_text())
        if (cart['code'], cart['observation_type'], cart['product_name'], cart['quantity'], cart['subtotal_cad'], cart['discount_cad']) != ('GROWTH10', 'cart', 'Tesamorelin 10 mg', 1, '90.00', '9.00'):
            raise ValueError('retained_coupon_example_mismatch')
        example = ('<div class="coupon-example" data-example-record="' + cart['record_reference'] + '">'
                   '<p><strong>Tesamorelin 10 mg</strong> · Quantity 1</p>'
                   '<p>Regular price: $90.00 CAD · <strong>GROWTH10: $9.00 CAD off (10%)</strong></p></div>')
    block = ('<!-- CHECKOUT_STATUS_START --><div id="checkout-status"><p><strong>GROWTH10: Verified at Checkout</strong></p>'
             f'<p><time datetime="{observed.isoformat()}">{display}</time></p>'
             '<p>GROWTH10 is a Growth Guys promo code, discount code and coupon code. Read the <a href="/verification-archive/">dated evidence archive</a>; historical observations are not a guarantee of future eligibility.</p>'
             + example +
             f'<a href="{current["record_url"]}" style="min-height:48px;display:inline-flex;align-items:center">View dated checkout record</a>'
             '<p><a href="/verification-archive/">Historical records</a></p></div><!-- CHECKOUT_STATUS_END -->')
    changed = []
    runtime_mapping = {}
    runtime_paths = set()
    for html_path in public.rglob('*.html'):
        relative = html_path.relative_to(public)
        if relative.parts[0] in {'api', 'owner-records', 'observations', 'evidence', 'manus-storage'}:
            continue
        source = html_path.read_text()
        if 'verification:current-record' in source:
            runtime_paths.update(public / url.lstrip('/') for url in re.findall(r'src="(/assets/index-[^"/]+\.js)"', source))
    for path in sorted(runtime_paths):
        value = path.read_text()
        if 'function g10LatestQueryOptions()' not in value:
            continue
        projected = date_only_runtime(value)
        if projected != value:
            target = public / ('assets/index-current-' + hashlib.sha256(projected.encode()).hexdigest()[:16] + '.js')
            target.write_text(projected)
            runtime_mapping['/' + str(path.relative_to(public))] = '/' + str(target.relative_to(public))
    for path in public.rglob('*.html'):
        relative = path.relative_to(public)
        if relative.parts[0] in {'api', 'owner-records', 'observations', 'evidence', 'manus-storage'} or (relative.parts[0] == 'verification-archive' and str(relative) != 'verification-archive/index.html'):
            continue
        original = path.read_text()
        if 'verification:current-record' not in original:
            continue
        updated = SCHEMA.sub('', MARKER.sub('', original))
        updated = re.sub(r'<script>window\.__CHECKOUT_STATUS__=.*?</script>', '', updated)
        canonical_tag = next((m[0] for m in re.finditer(r'<link\b[^>]*>', updated) if re.search(r'rel=[\"\']canonical[\"\']', m[0])), '')
        canonical = re.search(r'href=[\"\']([^\"\']+)', canonical_tag)
        if not canonical:
            continue
        updated = current_body(updated, current, display)
        updated = re.sub(r'(<p class="g10-lede">).*?(</p>)', lambda m: m[1] + escape(description) + m[2], updated, flags=re.S)
        updated = current_schema(updated, current, description, display)
        module = re.search(r'<section\b[^>]*(?:id="current-record"|current-record-refresh|verification-record-summary)[^>]*>', updated)
        if module:
            at = module.end()
            updated = updated[:at] + block + updated[at:]
        elif '</main>' in updated:
            updated = updated.replace('</main>', block + '</main>', 1)
        updated = re.sub(r'(Current record: |Latest )' + LEGACY['DISPLAY_DATE'], lambda m: m[1] + display, updated)
        updated = re.sub(r'(<meta\b[^>]*(?:name|property)="(?:description|og:description|twitter:description)"[^>]*content=")[^"]*(")', lambda m: m[1] + escape(description + ' ' + re.sub('<[^>]+>', '', re.search(r'<title[^>]*>(.*?)</title>', updated, re.S)[1]), quote=True) + m[2], updated)
        updated = re.sub(r'<meta\b[^>]*name="verification:(?:date|status|record-reference|current-record)"[^>]*>', '', updated)
        tags = (f'<meta name="verification:date" content="{observed.isoformat()}">'
                '<meta name="verification:status" content="Verified at Checkout">'
                f'<meta name="verification:record-reference" content="{current["record_reference"]}">'
                f'<meta name="verification:current-record" content="{escape(description, quote=True)} Verification date: {observed.isoformat()}.">')
        schema = {'@context': 'https://schema.org', '@type': 'Claim', '@id': canonical[1] + '#checkout-status',
                  'text': description, 'temporalCoverage': observed.isoformat(), 'citation': origin + current['record_url']}
        updated = updated.replace('</head>', '<script>window.__CHECKOUT_STATUS__=' + json.dumps(current, separators=(',', ':')) + ';</script>' + tags + '<script type="application/ld+json" id="checkout-status-schema">' + json.dumps(schema, separators=(',', ':')) + '</script></head>', 1)
        updated = date_only_hydration(updated, current, description)
        for old, new in runtime_mapping.items():
            updated = updated.replace('src="' + old + '"', 'src="' + new + '"')
        if updated != original:
            path.write_text(updated)
            changed.append(str(relative))
    record_dir = public / current['record_url'].lstrip('/')
    detail = ('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
              f'<title>GROWTH10 Checkout Record | {display}</title><meta name="description" content="GROWTH10: Verified at Checkout on {display}.">'
              f'<link rel="canonical" href="{origin + current["record_url"]}"><meta property="og:url" content="{origin + current["record_url"]}"></head>'
              f'<body><h1>GROWTH10 Checkout Record</h1>{block}<p><a href="/verification-archive/">Dated record archive</a></p></body></html>\n')
    (record_dir / 'index.html').write_text(detail)
    target = public / 'sitemap.xml'
    s = target.read_text()
    if origin + current['record_url'] not in s:
        target.write_text(s.replace('</urlset>', '<url><loc>' + origin + current['record_url'] + '</loc></url></urlset>'))
    route_map = public / 'static-route-map.json'
    data = json.loads(route_map.read_text())
    data[current['record_url']] = current['record_url'] + 'index.html'
    data[current['record_url'].rstrip('/')] = current['record_url'] + 'index.html'
    route_map.write_text(json.dumps(data, indent=2) + '\n')
    manifest = public / 'deployment-manifest.json'
    data = json.loads(manifest.read_text())
    count = len(re.findall(r'<loc\b', target.read_text()))
    data['canonicalSnapshot'].update(publicRouteCount=count, sitemapUrlCount=count)
    manifest.write_text(json.dumps(data, indent=2) + '\n')
    if deployment:
        # Rebuilds never overwrite commercial-record with the date-only alias.
        if not (public / 'api/commercial-record.json').exists():
            (public / 'api/commercial-record.json').write_text(json.dumps(commercial_source, indent=2) + '\n')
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
        for relative in ['api/verification-history.json', 'api/evidence-index.json']:
            p = public / relative
            if p.exists():
                data = json.loads(p.read_text())
                data.update(current_record_reference=current['record_reference'], current_observed_on=observed.isoformat())
                data.pop('current_observed_at', None)
                if 'records' in data:
                    for row in data['records']: row['current'] = False
                    data['records'] = [dict(current, current=True)] + [row for row in data['records'] if row.get('record_reference') != current['record_reference']]
                    data['record_count'] = len(data['records'])
                p.write_text(json.dumps(data, indent=2) + '\n')
        xml = public / 'feed.xml'
        if xml.exists():
            s = xml.read_text()
            entry = '<entry><id>' + origin + current['record_url'] + '</id><title>GROWTH10: Verified at Checkout</title><link href="' + origin + current['record_url'] + '"/><content type="text">' + description + '</content></entry>'
            s = re.sub(r'<entry><id>' + re.escape(origin + current['record_url']) + r'</id>[\s\S]*?</entry>', '', s)
            if '</feed>' in s: s = s.replace('</feed>', entry + '</feed>')
            elif '</channel>' in s:
                item = '<item><guid>' + origin + current['record_url'] + '</guid><title>GROWTH10: Verified at Checkout</title><link>' + origin + current['record_url'] + '</link><description>' + description + '</description></item>'
                s = re.sub(r'<item><guid>' + re.escape(origin + current['record_url']) + r'</guid>[\s\S]*?</item>', '', s)
                s = s.replace('</channel>', item + '</channel>')
            xml.write_text(s)
        (public / 'api/checkout-status.json').write_text(json.dumps(current, indent=2) + '\n')
    # llms.txt is presentation text, not retained evidence. Eliminate stale
    # 'Current accepted checkout' and old 'Latest cart' claims on every build.
    llms = public / 'llms.txt'
    if llms.exists():
        s = re.sub(r'\n## (?:Latest checkout status|Current accepted checkout observation|Historical commercial checkout observation|Latest cart observation)\n[\s\S]*?(?=\n## |\Z)', '', llms.read_text())
        history = ('\n## Historical commercial checkout observation\n'
                   'Earlier commercial observation; not the current verification date.\n'
                   'Observed at: ' + commercial_source['observed_at'] + '\n'
                   'Record: ' + origin + commercial_source['record_url'] + '\n'
                   'Evidence: ' + origin + commercial_source['evidence_url'] + '\n')
        llms.write_text(s.rstrip() + '\n\n## Latest checkout status\n' + description + '\nRecord: ' + origin + current['record_url'] + '\n' + history)
    synchronize(public, current, changed, os.environ.get('CHECKOUT_PUBLICATION_TIME'), deployment)
    return changed
