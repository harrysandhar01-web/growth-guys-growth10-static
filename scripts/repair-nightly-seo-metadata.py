"""Offline, metadata-only recovery; never edits evidence, JSON, dates or body copy."""
from html import escape, unescape
from pathlib import Path
import argparse
import json
import re

ORIGIN = 'https://growthguysgrowth10.ca'
IMAGE = ORIGIN + '/media/growth10-verification-desk-original.webp'
RECORDS = {
    'growth10-owner-20261212050100-49007839431': 'Read the December 12, 2026 GROWTH10 checkout record for Retatrutide 20 mg, with the dated cart result and retained screenshot.',
    'growth10-cart-4509499a3773f54a4408394b': 'Read the December 13, 2026 GROWTH10 Tirzepatide 10 mg cart observation and screenshot. This is a cart estimate before continuing to payment.',
    'growth10-owner-20261215090800-49497451840': 'Read the December 15, 2026 GROWTH10 checkout record for Eloralintide, with the dated cart result and retained screenshot.',
    'growth10-checkout-20261216052300-49726806857': 'Read the December 16, 2026 GROWTH10 hCG checkout record, with the code discount, shipping, separate payment adjustment and original screenshot.',
    'growth10-cart-678a0054cbfa07f3f9d39410': 'Read the December 17, 2026 GROWTH10 Tirzepatide 10 mg cart observation and screenshot. Shipping was to be calculated at checkout.',
    'growth10-cart-bf475901928cba74a7f8b227': 'Read the December 18, 2026 GROWTH10 GHK-Cu 50 mg cart observation and screenshot. Shipping was to be calculated at checkout.',
}
MAIN = ['index.html', 'growth10/index.html', 'how-we-verify/index.html',
        'verification-history/index.html', 'verification-archive/index.html']


def attrs(tag):
    return {k.lower(): unescape(v) for k, _, v in re.findall(r'([\w:-]+)\s*=\s*([\"\'])(.*?)\2', tag)}


def repair_html(html, relative):
    record = relative.startswith('owner-records/') and relative.split('/')[1] in RECORDS
    if not record and relative not in MAIN:
        raise ValueError('out_of_scope_metadata_route:' + relative)
    route = '/' if relative == 'index.html' else '/' + relative.removesuffix('index.html')
    canonical = ORIGIN + route
    links = [attrs(t) for t in re.findall(r'<link\b[^>]*>', html, re.I)]
    canonicals = [t.get('href') for t in links if 'canonical' in t.get('rel', '').split()]
    if canonicals != [canonical]:
        raise ValueError('metadata_canonical_identity_mismatch:' + relative)
    title = re.search(r'<title[^>]*>(.*?)</title>', html, re.I | re.S)
    if not title or len(re.findall(r'<h1\b', html, re.I)) != 1:
        raise ValueError('metadata_title_or_heading_missing:' + relative)
    title = unescape(title[1])
    tags = [attrs(t) for t in re.findall(r'<meta\b[^>]*>', html, re.I)]
    for t in tags:
        if t.get('name', '').lower() in {'robots', 'googlebot'} and re.search(r'\b(noindex|nofollow|none)\b', t.get('content', ''), re.I):
            raise ValueError('metadata_indexation_conflict:' + relative)
    description = RECORDS[relative.split('/')[1]] if record else None
    additions = []

    def missing(key, value, attribute='property'):
        matches = [t for t in tags if t.get(attribute) == key]
        if len(matches) > 1:
            raise ValueError('duplicate_metadata:' + key)
        if matches:
            if key == 'og:url' and matches[0].get('content') != canonical:
                raise ValueError('metadata_og_identity_conflict:' + relative)
            return
        additions.append('<meta ' + attribute + '="' + key + '" content="' + escape(value, quote=True) + '">')

    if record:
        missing('description', description, 'name')
        for key, value in {'og:title': title, 'og:description': description, 'og:type': 'website', 'og:url': canonical, 'og:site_name': 'GROWTH10 Verification Desk'}.items():
            missing(key, value)
        for key, value in {'twitter:card': 'summary', 'twitter:title': title, 'twitter:description': description}.items():
            missing(key, value, 'name')
        # A generic WebPage identifies the existing record without asserting an offer,
        # rating, fresh verification, checkout status, or publication timestamp.
        if not re.search(r'<script\b[^>]*type=[\"\']application/ld\+json', html, re.I):
            schema = {'@context': 'https://schema.org', '@type': 'WebPage', '@id': canonical + '#webpage', 'url': canonical, 'name': title, 'description': description, 'inLanguage': 'en-CA'}
            additions.append('<script type="application/ld+json">' + json.dumps(schema, ensure_ascii=False, separators=(',', ':')).replace('<', '\\u003c') + '</script>')
    else:
        descriptions = [t.get('content') for t in tags if t.get('name') == 'description']
        if len(descriptions) != 1 or not descriptions[0]:
            raise ValueError('main_description_missing:' + relative)
        for key, value in {'og:title': title, 'og:description': descriptions[0],
                           'og:type': 'website', 'og:url': canonical,
                           'og:site_name': 'GROWTH10 Verification Desk'}.items():
            missing(key, value)
    missing('og:image', IMAGE)
    missing('og:image:alt', 'GROWTH10 verification desk editorial illustration')
    missing('twitter:image', IMAGE, 'name')
    if not additions:
        return html
    if html.lower().count('</head>') != 1:
        raise ValueError('metadata_head_boundary_missing:' + relative)
    # The separate owner-confirmation renderer owns the final schema before head
    # closure. Insert before it so reapplying that projection remains byte-idempotent.
    owner_schema = re.search(r'<script\b[^>]*\bid=[\"\']owner-confirmation-schema[\"\'][^>]*>', html, re.I)
    if owner_schema:
        at = owner_schema.start()
        return html[:at] + ''.join(additions) + html[at:]
    return re.sub(r'</head>', ''.join(additions) + '</head>', html, count=1, flags=re.I)


def repair_tree(public):
    relatives = MAIN + ['owner-records/' + key + '/index.html' for key in RECORDS]
    pending = []
    for relative in relatives:
        file = public / relative
        original = file.read_text()
        repaired = repair_html(original, relative)
        if repaired != original:
            pending.append((file, repaired))
    # Validate every supported route before writing any file.
    for file, repaired in pending:
        file.write_text(repaired)
    return [str(file.relative_to(public)) for file, _ in pending]


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('public', type=Path)
    args = parser.parse_args()
    print(json.dumps({'status': 'metadata_repaired', 'files': repair_tree(args.public.resolve())}))
