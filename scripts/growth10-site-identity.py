"""Public page identity and metadata; never rewrite accepted records or archives."""
from html import escape, unescape
import json
import re

DOMAIN = 'https://growthguysgrowth10.ca'
PUBLISHER = 'GROWTH10 Verification Desk'
PUBLISHER_DESCRIPTION = ('Publisher of dated GROWTH10 checkout observations. GROWTH10, VIP10 and Peptide Index '
                         'have common ownership; this website may receive affiliate compensation. '
                         'Not the Growth Guys merchant or an independent third-party endorsement.')
HISTORICAL = {'owner-records', 'observations', 'evidence', 'manus-storage'}
ROLES = {
    '/': ('Growth Guys Promo Code GROWTH10 | Verified at Checkout (Canada)',
          'Growth Guys promo code GROWTH10: 10% off eligible merchandise in dated Canadian checkout observations. See the current result, original evidence and limits.'),
    '/growth10': ('GROWTH10 Current Checkout Evidence | Dated Record',
                  'Read the dated GROWTH10 checkout result: item subtotal, 10% code savings, shipping, separate payment adjustment and original screenshot in CAD.'),
    '/about': ('Who Is Speaking? Growth Guys Source Identity Guide',
               'A Canada-focused consumer guide to Growth Guys source identity: distinguish public branding and contact claims from verified ownership and independent evidence.'),
    '/how-we-verify': ('How We Verify GROWTH10 | Checkout Method and Limits',
                       'How GROWTH10 checks document a 10% eligible merchandise reduction before payment, retain dated evidence and separate observations from merchant terms.'),
    '/contact': ('GROWTH10 Corrections | Orders and Product Questions',
                 'Find the right source for GROWTH10 record corrections, merchant order support and product questions. Understand the limits of this checkout publication.'),
    '/discount-codes': ('GROWTH10 Discount Terms and Checkout FAQ | Verification Desk',
                        'Answers about GROWTH10 eligibility, checkout totals, shipping, taxes and code savings versus payment adjustments. A dated record is not a terms guarantee.'),
    '/guides': ('GROWTH10 Guides | Checkout Evidence, History and Terms',
                'Read GROWTH10 guides to Canadian checkout totals, coupon conditions, evidence dates and verification history. Each guide explains what the records can prove.'),
    '/guides/growth10-minimum-spend-message': ('GROWTH10 Minimum Spend: Read the Checkout Message',
                                             'Does GROWTH10 require a minimum spend? Learn how to read checkout messages, identify the relevant subtotal, and ask for terms before adding items.'),
    '/editorials': ('GROWTH10 Editorials | Checkout Evidence and Analysis',
                    'Read dated GROWTH10 evidence reviews and historical promotion analyses. Editorial calculations are separate from current checkout observations.'),
    '/verification-history': ('GROWTH10 Verification History | Find a Dated Result',
                              'Find earlier GROWTH10 observations by date and compare their named baskets, code reductions and evidence. Historical results do not guarantee today’s terms.'),
    '/verification-archive': ('GROWTH10 Verification Archive | Dated Checkout Records',
                             'Browse retained GROWTH10 checkout records and original evidence. Compare dated results while keeping cart observations separate from checkout verification.'),
}
LINK_REPAIRS = {
    '/guides/growth10-verification-history-reading/': '/guides/verification-history-reading/',
    '/guides/growth10-promo-code-savings/': '/guides/growth-guys-growth10-promo-code-savings/',
}

def plain(value):
    return re.sub(r'\s+', ' ', unescape(re.sub(r'<[^>]+>', '', value))).strip()

def canonical(source):
    for tag in re.findall(r'<link\b[^>]*>', source):
        if re.search(r'rel=[\"\']canonical[\"\']', tag):
            match = re.search(r'href=[\"\']([^\"\']+)', tag)
            return unescape(match[1]) if match else None

def current_path(url):
    return url.removeprefix(DOMAIN).rstrip('/') or '/'

def eligible(relative):
    parts = relative.split('/')
    return parts[0] not in HISTORICAL and not (parts[0] == 'verification-archive' and relative != 'verification-archive/index.html')

def metadata(source):
    url = canonical(source)
    if not url or not url.startswith(DOMAIN + '/'):
        return None
    path = current_path(url)
    if path in ROLES:
        return {'title': ROLES[path][0], 'description': ROLES[path][1], 'path': path}
    heading = re.search(r'<h1\b[^>]*>(.*?)</h1>', source, re.S)
    title = re.search(r'<title\b[^>]*>(.*?)</title>', source, re.S)
    label = plain(heading[1] if heading else title[1] if title else path.rsplit('/', 1)[-1].replace('-', ' '))
    label = re.sub(r'\s*\|\s*(?:Latest|Current record:).*$', '', label).rstrip('… .|')
    title = label if 'GROWTH10' in label else label + ' | GROWTH10 Guide'
    # Route-role prose, not a shared latest-cart description or keyword suffix.
    role = ('editorial analysis' if path.startswith('/editorials/') else
            'reader guide' if path.startswith('/guides/') else 'reference')
    description = f'{label}: a GROWTH10 {role}. Read the supporting context, dated evidence and limits; distinguish code savings from other checkout adjustments.'
    return {'title': title, 'description': description, 'path': path}

def is_publisher(item):
    return (item.get('@type') == 'Organization' and
            (str(item.get('url', '')).rstrip('/') == DOMAIN or
             item.get('@id') == DOMAIN + '/#publisher' or
             item.get('name') in {PUBLISHER, PUBLISHER + ' · 2026', 'Growth Guys Verification Desk'}))

def normalize_schema(value, url, meta):
    if isinstance(value, list):
        return [normalize_schema(x, url, meta) for x in value]
    if not isinstance(value, dict):
        return value
    item = {k: normalize_schema(v, url, meta) for k, v in value.items()}
    typ = item.get('@type')
    if is_publisher(item):
        item.update({'@id': DOMAIN + '/#publisher', 'name': PUBLISHER, 'url': DOMAIN + '/',
                     'description': PUBLISHER_DESCRIPTION})
        item.pop('sameAs', None)
    elif typ == 'WebSite':
        item.update({'@id': DOMAIN + '/#website', 'name': PUBLISHER, 'url': DOMAIN + '/',
                     'publisher': {'@id': DOMAIN + '/#publisher'}, 'inLanguage': 'en-CA'})
    elif typ in {'WebPage', 'Article', 'BlogPosting'}:
        item['name'] = meta['title']
        if typ in {'Article', 'BlogPosting'}:
            item['headline'] = meta['title']
        item['publisher'] = {'@id': DOMAIN + '/#publisher'}
        item['inLanguage'] = 'en-CA'
        if typ == 'WebPage':
            item.update({'@id': url + '#webpage', 'url': url, 'isPartOf': {'@id': DOMAIN + '/#website'},
                         'about': {'@type': 'Thing', 'name': 'GROWTH10', 'description': 'Growth Guys checkout code; observed 10% eligible merchandise reduction.'}})
        item['description'] = meta['description']
    elif typ == 'BreadcrumbList':
        for crumb in item.get('itemListElement', []):
            target = crumb.get('item')
            if isinstance(target, dict):
                target = target.get('@id')
            if str(target).rstrip('/') == url.rstrip('/'):
                crumb['name'] = meta['title']
    return item

def encoded(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':')).replace('<', '\\u003c')

def normalize_page(source, relative):
    if not eligible(relative):
        return source
    if re.search(r'<meta[^>]*name="robots"[^>]*content="noindex', source):
        return source
    meta = metadata(source)
    if not meta:
        return source
    url = canonical(source)
    head, rest = source.split('</head>', 1)
    head = re.sub(r'<title\b[^>]*>.*?</title>', lambda _: '<title>' + escape(meta['title']) + '</title>', head, flags=re.S)
    values = {'description': meta['description'], 'og:description': meta['description'],
              'twitter:description': meta['description'], 'og:title': meta['title'], 'twitter:title': meta['title'],
              'og:url': url, 'og:site_name': PUBLISHER, 'og:locale': 'en_CA'}
    for key, value in values.items():
        pattern = r'<meta\b[^>]*(?:name|property)=[\"\']' + re.escape(key) + r'[\"\'][^>]*>'
        attr = 'name' if key in {'description', 'twitter:title', 'twitter:description'} else 'property'
        tag = f'<meta {attr}="{key}" content="{escape(value, quote=True)}">'
        if re.search(pattern, head):
            head = re.sub(pattern, lambda _: tag, head)
        else:
            head += '\n' + tag
    def ld(m):
        return m[1] + encoded(normalize_schema(json.loads(m[2]), url, meta)) + m[3]
    head = re.sub(r'(<script[^>]*type="application/ld\+json"[^>]*>)(.*?)(</script>)', ld, head, flags=re.S)
    # Only real href attributes, not archived prose or source payloads.
    for old, new in LINK_REPAIRS.items():
        rest = rest.replace('href="' + old + '"', 'href="' + new + '"')
    return head + '</head>' + rest

def identity_copy(record_url):
    return ('<section class="growth10-publisher-identity" aria-labelledby="growth10-publisher-heading">'
            '<h2 id="growth10-publisher-heading">Who publishes this GROWTH10 record?</h2>'
            '<p>GROWTH10 Verification Desk publishes dated Growth Guys checkout observations for Canadian readers in CAD. '
            'It is not the Growth Guys merchant and does not handle orders or payments.</p>'
            '<p>GROWTH10, VIP10 and Peptide Index have common ownership. This website may receive affiliate compensation; '
            'its observations are not independent third-party endorsements.</p>'
            '<p>The 10% code reduction applies to the eligible merchandise subtotal in the observed basket, not shipping '
            'or the final order total. Any payment-method savings are separate. Eligibility and future results can change.</p>'
            '<p><a href="' + escape(record_url, quote=True) + '">Read the dated checkout record</a> · '
            '<a href="/how-we-verify/">Method and limits</a> · <a href="/about/">Source identity guide</a> · '
            '<a href="/contact/">Corrections</a></p></section>')
