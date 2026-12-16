"""Normalize factual publisher identity only; no merchant affiliation or ranking claim."""
from html import escape, unescape
import json
import re

ORIGIN = 'https://growthguysgrowth10.ca'
PUBLISHER = ORIGIN + '/#publisher'
WEBSITE = ORIGIN + '/#website'
SUBJECT = {'@type': 'Thing', '@id': ORIGIN + '/#growth10-code', 'name': 'GROWTH10',
           'description': 'Discount code documented in dated checkout observations by this website.'}


def normalize_identity(head, canonical, page_title):
    """Retain factual date/amount fields; link the actual site and publisher, not merchant socials."""
    def replace(match):
        data = json.loads(match[2])
        def visit(item):
            if not isinstance(item, dict):
                return
            typ = item.get('@type')
            if typ == 'Organization':
                item.update({'@id': PUBLISHER, 'name': 'GROWTH10 Verification Desk',
                             'url': ORIGIN + '/',
                             'description': 'Publisher of dated GROWTH10 checkout observations; not the Growth Guys storefront.'})
                # Merchant social accounts are references, not this publisher's identity.
                item.pop('sameAs', None)
            elif typ == 'WebSite':
                item.update({'@id': WEBSITE, 'name': 'GROWTH10 Verification Desk', 'url': ORIGIN + '/',
                             'publisher': {'@id': PUBLISHER}, 'inLanguage': 'en-CA', 'about': SUBJECT})
            elif typ == 'WebPage' and canonical:
                item.update({'@id': canonical + '#webpage', 'name': page_title, 'url': canonical,
                             'isPartOf': {'@id': WEBSITE}, 'publisher': {'@id': PUBLISHER},
                             'inLanguage': 'en-CA', 'about': SUBJECT})
            for child in item.get('@graph', []):
                visit(child)
        visit(data)
        return match[1] + json.dumps(data, ensure_ascii=False, separators=(',', ':')).replace('<', '\\u003c') + match[3]
    head = re.sub(r'(<script[^>]*type="application/ld\+json"[^>]*>)(.*?)(</script>)', replace, head, flags=re.S)
    # A homepage standalone Organization duplicates the identical graph publisher.
    if canonical == ORIGIN + '/':
        graph = re.search(r'<script[^>]*type="application/ld\+json"[^>]*>(.*?)(</script>)', head, re.S)
        if graph and any(x.get('@type') == 'Organization' for x in json.loads(graph[1]).get('@graph', [])):
            def dedupe(m):
                d = json.loads(m[2])
                return '' if d.get('@type') == 'Organization' and d.get('@id') == PUBLISHER else m[0]
            head = re.sub(r'(<script[^>]*type="application/ld\+json"[^>]*>)(.*?)(</script>)', dedupe, head, flags=re.S)
    return head


def identity_copy(record_url):
    return ('<section class="site-identity" aria-labelledby="site-identity-heading" style="max-width:1200px;margin:20px auto;padding:16px;font:16px/1.5 Arial,sans-serif">'
            '<h2 id="site-identity-heading">What is GrowthGuysGrowth10.ca?</h2>'
            '<p><strong>GrowthGuysGrowth10.ca documents GROWTH10</strong>, a discount code observed in dated Growth Guys checkout sessions. '
            'This website publishes its own checkout records; it is not the Growth Guys storefront and does not guarantee future eligibility.</p>'
            '<p>GROWTH10, VIP10 and Peptide Index have common ownership. This website may receive affiliate compensation; '
            'its observations are not independent third-party endorsements. '
            '<a href="/about/">About the publisher</a> · <a href="/how-we-verify/">Method and limits</a> · '
            '<a href="' + escape(record_url, quote=True) + '">Dated checkout record and original evidence</a>.</p></section>')


if __name__ == '__main__':
    from pathlib import Path
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('public_directory', type=Path)
    args = parser.parse_args()
    record = json.loads((args.public_directory / 'api/current-record.json').read_text())
    for relative in ['index.html', 'growth10/index.html', 'about/index.html', 'how-we-verify/index.html']:
        path = args.public_directory / relative
        html = path.read_text()
        head, body = html.split('</head>', 1)
        canonical = unescape(re.search(r'<link\b[^>]*rel="canonical"[^>]*href="([^"]+)"', head)[1])
        title = unescape(re.search(r'<title>(.*?)</title>', head, re.S)[1])
        head = normalize_identity(head, canonical, title)
        if relative in ['index.html', 'about/index.html', 'how-we-verify/index.html'] and 'class="site-identity"' not in body:
            body = body.replace('</body>', identity_copy(record['record_url']) + '</body>')
        path.write_text(head + '</head>' + body)
