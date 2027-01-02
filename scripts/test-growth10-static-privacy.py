"""Focused local regressions; fixtures never establish production acceptance."""
from pathlib import Path
import argparse
import importlib.util
import json
import re
import sys
from collections import Counter

ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True

def load(name, file):
    spec = importlib.util.spec_from_file_location(name, ROOT / 'scripts' / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

identity = load('identity', 'growth10-site-identity.py')
projector = load('projector', 'project-current-checkout-copy.py')

def expected_items(record):
    from decimal import Decimal
    if 'line_items' not in record:
        assert record['product_name'] and isinstance(record['quantity'], int) and record['quantity'] > 0
        return None
    assert isinstance(record['line_items'], list) and record['line_items']
    items = []
    for source in record['line_items']:
        item = {'productName': source['name'], 'quantity': source['quantity']}
        if source.get('price_cad') is not None:
            cents = Decimal(str(source['price_cad'])) * 100
            assert cents == int(cents)
            item.update(unitPriceMinor=int(cents), lineSubtotalMinor=int(cents) * source['quantity'])
        items.append(item)
    return items


def measure(tree):
    source = ROOT / 'public/api/commercial-record.json'
    if not source.exists():
        source = ROOT / 'public/api/current-record.json'
    expected = expected_items(json.loads(source.read_text()))
    counts = Counter({key: 0 for key in ['currentPages', 'brokenGuideHrefs', 'publisherMerchantSameAs',
                     'pageSchemaLabelMismatch', 'truncatedTitles', 'socialTitleMismatch', 'socialDescriptionMismatch',
                     'operationalHydrationKeys', 'inventedItemPrices', 'duplicateCurrentDescriptions']})
    descriptions = []
    def walk(value):
        if isinstance(value, dict):
            yield value
            for child in value.values():
                yield from walk(child)
        elif isinstance(value, list):
            for child in value:
                yield from walk(child)
    for file in sorted(tree.rglob('*.html')):
        relative = str(file.relative_to(tree))
        if not identity.eligible(relative):
            continue
        html = file.read_text()
        if re.search(r'<meta[^>]*name="robots"[^>]*content="noindex', html):
            continue
        if not identity.canonical(html):
            continue
        counts['currentPages'] += 1
        title = identity.plain(re.search(r'<title[^>]*>(.*?)</title>', html, re.S)[1])
        counts['truncatedTitles'] += int('…' in title)
        counts['brokenGuideHrefs'] += sum(html.count('href="' + old + '"') for old in identity.LINK_REPAIRS)
        def meta(key):
            match = re.search(r'<meta[^>]*(?:name|property)="' + re.escape(key) + r'"[^>]*content="([^"]*)"', html)
            return identity.plain(match[1]) if match else None
        description = meta('description')
        descriptions.append(description)
        for key in ['og:title', 'twitter:title']:
            counts['socialTitleMismatch'] += int(meta(key) != title)
        for key in ['og:description', 'twitter:description']:
            counts['socialDescriptionMismatch'] += int(meta(key) != description)
        for block in re.findall(r'<script[^>]*type="application/ld\+json"[^>]*>(.*?)</script>', html, re.S):
            for item in walk(json.loads(block)):
                if identity.is_publisher(item):
                    counts['publisherMerchantSameAs'] += int(bool(item.get('sameAs')))
                if item.get('@type') in {'WebPage', 'Article', 'BlogPosting'} and (item.get('url') or item.get('mainEntityOfPage') or item.get('headline')):
                    label = item.get('headline') if item.get('@type') != 'WebPage' else item.get('name')
                    counts['pageSchemaLabelMismatch'] += int(label != title)
                if item.get('@type') == 'BreadcrumbList':
                    for crumb in item.get('itemListElement', []):
                        if str(crumb.get('item', '')).rstrip('/') == identity.canonical(html).rstrip('/'):
                            counts['pageSchemaLabelMismatch'] += int(crumb.get('name') != title)
        match = re.search(r'window\.__RQ_STATE__\s*=\s*(.*?);?\s*</script>', html, re.S)
        if match:
            data = json.loads(match[1].rstrip('; \n'))
            for query in data.get('json', {}).get('queries', []):
                if query.get('queryKey', [None])[0] != ['verification', 'latest']:
                    continue
                current = query['state']['data']
                counts['operationalHydrationKeys'] += sum(key in current for key in ['method', 'paymentMethodSelected', 'paymentMethodChanged', 'scope'])
                counts['inventedItemPrices'] += int(('lineItems' in current) if expected is None else current.get('lineItems') != expected)
    counts['duplicateCurrentDescriptions'] = sum(n - 1 for n in Counter(descriptions).values() if n > 1)
    return dict(counts)

def fixtures():
    record = json.loads((ROOT / 'public/api/current-record.json').read_text())
    record['line_items'] = [{'name': 'fixture', 'quantity': 3}]
    hydration = {'json': {'queries': [{'queryKey': [['verification', 'latest']], 'state': {'data': {'method': 'private', 'unknownSecret': 'private'}}},
                                     {'queryKey': [['verification', 'archive']], 'state': {'data': [{'method': 'historical-original', 'at': '2001-01-01'}]}}]}}
    source = '<script>window.__RQ_STATE__=' + projector.encoded_json(hydration) + ';</script>'
    single = record.copy()
    del single['line_items']
    assert expected_items(single) is None
    stale = source.replace('"unknownSecret":"private"', '"lineItems":[{"unitPriceMinor":999}]')
    assert 'unitPriceMinor' in stale
    assert 'lineItems' not in projector.Projection(single).hydration(stale)
    result = projector.Projection(record).hydration(source)
    data = json.loads(result.split('=', 1)[1].removesuffix(';</script>'))
    current = data['json']['queries'][0]['state']['data']
    assert current['lineItems'] == [{'productName': 'fixture', 'quantity': 3}], current['lineItems']
    assert not set(current) & {'method', 'paymentMethodSelected', 'paymentMethodChanged', 'scope', 'unknownSecret'}
    from decimal import Decimal
    fields = {'cartTotalMinor':'subtotal_cad', 'discountMinor':'discount_cad', 'shippingMinor':'shipping_cad',
              'currencyFeeDiscountMinor':'currency_fee_discount_cad', 'finalTotalMinor':'total_cad'}
    for projected, source_key in fields.items():
        assert current[projected] == (int(Decimal(str(record[source_key])) * 100) if record.get(source_key) is not None else None), projected
    assert data['json']['queries'][1] == hydration['json']['queries'][1]
    record['line_items'] = [{'name': 'fixture', 'quantity': 3, 'price_cad': '80.00'}]
    assert expected_items(record) == [dict(productName='fixture', quantity=3, unitPriceMinor=8000, lineSubtotalMinor=24000)]
    priced = projector.Projection(record).hydration(source)
    assert '"unitPriceMinor":8000' in priced and '"lineSubtotalMinor":24000' in priced
    merchant = {'@type': 'Organization', 'name': 'Growth Guys', 'url': 'https://growthguys.com', 'sameAs': ['merchant-social']}
    assert identity.normalize_schema(merchant, identity.DOMAIN + '/about/', identity.metadata((ROOT / 'public/about/index.html').read_text())) == merchant
    for relative in ['owner-records/original/index.html', 'verification-archive/original/index.html']:
        assert identity.normalize_page('<head><title>Original …</title></head>', relative) == '<head><title>Original …</title></head>'
    assert projector.Projection(record).hydration(priced) == priced
    print('PASS fixtures: explicit public projection, unknown and explicit unit pricing, exact current amounts, archive preservation, merchant identity scoping and idempotence')

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('tree', nargs='?', type=Path, default=ROOT / 'public')
    parser.add_argument('--measure', action='store_true')
    args = parser.parse_args()
    result = measure(args.tree)
    print(json.dumps(result, sort_keys=True))
    if not args.measure:
        assert all(value == 0 for key, value in result.items() if key != 'currentPages'), result
        fixtures()
