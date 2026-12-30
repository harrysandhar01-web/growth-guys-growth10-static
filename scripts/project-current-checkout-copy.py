"""Project accepted current GROWTH10 data; never collect, accept or publish evidence.

Usage: python3 scripts/project-current-checkout-copy.py [public-directory]
An optional directory supports isolated fixtures. No approval flags are accepted.
Accepted record/state JSON, feeds, owner records and evidence remain untouched.
"""
from pathlib import Path
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from zoneinfo import ZoneInfo
from html import escape, unescape
from html.parser import HTMLParser
from urllib.parse import urljoin
import argparse
import hashlib
import json
import re
import importlib.util
import runpy
current_record_copy = runpy.run_path(str(Path(__file__).with_name('current_record_copy.py')))['current_record_copy']

_identity_spec = importlib.util.spec_from_file_location('growth10_identity', Path(__file__).with_name('growth10-site-identity.py'))
identity = importlib.util.module_from_spec(_identity_spec)
_identity_spec.loader.exec_module(identity)
PUBLIC_HYDRATION_FIELDS = set(json.loads(Path(__file__).with_name('growth10-public-hydration-fields.json').read_text()))

DOMAIN = 'https://growthguysgrowth10.ca'
MONTH_DATE = r'(?:January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}, 20\d{2}'
DISPLAY_DATE = MONTH_DATE + r'(?: at (?:approximately )?\d{1,2}:\d{2} (?:a\.m\.|p\.m\.|AM|PM) (?:EDT|EST))?'
# Used only for explicitly Vancouver current records. Consume the whole label,
# including old/duplicated timezone suffixes and precision on projector re-runs.
VANCOUVER_DISPLAY_DATE = MONTH_DATE + (
    r'(?: at (?:approximately )?\d{1,2}:\d{2}(?::\d{2})? (?:a\.m\.|p\.m\.|AM|PM)'
    r'(?:[ \t]+(?:(?:Vancouver|Toronto)(?:[ \t]+(?:\(?UTC[+−-]\d{2}:\d{2}\)?|PDT|PST|EDT|EST))?'
    r'|Eastern Time|Pacific Time|EDT|EST|PDT|PST|UTC[+−-]\d{2}:\d{2}))*'
    r'(?:[ \t]+\(approx\.\))?)?'
)
HISTORICAL_DIRS = {'owner-records', 'observations', 'evidence', 'manus-storage'}
VOID = {'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'}


def plain(value):
    return re.sub(r'\s+', ' ', unescape(re.sub(r'<[^>]*>', '', value))).strip()


def encoded_json(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':')).replace('<', '\\u003c')


def json_ranges(source):
    """Locate JSON values without reserializing archive queries or date metadata."""
    decoder = json.JSONDecoder()
    ranges = {}

    def whitespace(at):
        while at < len(source) and source[at].isspace():
            at += 1
        return at

    def walk(at, path):
        at = whitespace(at)
        start = at
        if source[at] == '{':
            at = whitespace(at + 1)
            while source[at] != '}':
                key, at = decoder.raw_decode(source, at)
                at = whitespace(at)
                if source[at] != ':':
                    raise ValueError('invalid_hydration_object')
                at = whitespace(walk(at + 1, path + (key,)))
                if source[at] == ',':
                    at = whitespace(at + 1)
                else:
                    break
            at += 1
        elif source[at] == '[':
            at = whitespace(at + 1)
            index = 0
            while source[at] != ']':
                at = whitespace(walk(at, path + (index,)))
                index += 1
                if source[at] == ',':
                    at = whitespace(at + 1)
                else:
                    break
            at += 1
        else:
            _, at = decoder.raw_decode(source, at)
        ranges[path] = (start, at)
        return at

    walk(0, ())
    return ranges


class Spans(HTMLParser):
    """Locate exact element offsets; never reserialize retained HTML."""
    def __init__(self, source):
        super().__init__(convert_charrefs=False)
        self.source = source
        self.lines = [0] + [m.end() for m in re.finditer('\n', source)]
        self.stack = []
        self.elements = []
        self.feed(source)

    def position(self):
        line, column = self.getpos()
        return self.lines[line - 1] + column

    def handle_starttag(self, tag, attrs):
        start = self.position()
        if tag not in VOID:
            self.stack.append([tag, dict(attrs), start, start + len(self.get_starttag_text())])

    def handle_startendtag(self, tag, attrs):
        pass

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i][0] == tag:
                entry = self.stack[i]
                del self.stack[i:]
                end_start = self.position()
                self.elements.append((*entry, end_start, self.source.find('>', end_start) + 1))
                return


def mask(source):
    ranges = []
    for tag, attrs, start, opening_end, closing_start, end in Spans(source).elements:
        classes = attrs.get('class', '')
        block = source[start:end]
        historical_article = tag == 'article' and 'Current documented record' not in plain(block)
        if (tag in {'script', 'style'} or historical_article or
                (tag == 'section' and ('historical-record-refresh' in classes or 'latest-cart-observation' in classes or 'growth10-evidence-gallery' in classes or 'growth10-black-friday-editorial' in classes or 'growth10-reader-desk' in classes)) or
                (tag == 'div' and 'g10-history' in classes.split())):
            ranges.append((start, end))
    ranges.extend((m.start(), m.end()) for m in re.finditer(r'<!-- OWNER_RECORD_START -->[\s\S]*?<!-- OWNER_RECORD_END -->', source))
    selected = []
    for start, end in sorted(ranges, key=lambda x: (x[0], -x[1])):
        if not selected or start >= selected[-1][1]:
            selected.append((start, end))
    values = {}
    for number, (start, end) in reversed(list(enumerate(selected))):
        token = f'@@GROWTH10_PROTECTED_{number}@@'
        values[token] = source[start:end]
        source = source[:start] + token + source[end:]
    return source, values


def restore(source, values):
    for token, value in values.items():
        if source.count(token) != 1:
            raise ValueError('protected_projection_span_lost:' + token)
        source = source.replace(token, value)
    return source


def payment_label(record):
    return record.get('payment_adjustment_label') or ('Interac e-Transfer discount' if record.get('payment_method') == 'Interac e-Transfer' else 'Currency fee discount' if record.get('payment_method') == 'Card' else 'Payment-method discount')


class Projection:
    def __init__(self, record):
        self.record = record
        self.product = record.get('product_name') or record['product']
        observed_utc = datetime.fromisoformat(record['observed_at'].replace('Z', '+00:00'))
        vancouver = record.get('public_date_convention') == 'America/Vancouver' or record.get('observed_timezone') == 'America/Vancouver'
        if vancouver:
            # BC remains at UTC−07 after the March 8, 2026 transition, even if
            # system tzdata still schedules a winter return to PST.
            zone = (timezone(timedelta(hours=-7))
                    if observed_utc >= datetime(2026, 3, 8, 10, tzinfo=timezone.utc)
                    else ZoneInfo('America/Vancouver'))
        elif record.get('observed_timezone') == 'UTC':
            zone = timezone.utc
        else:
            zone = ZoneInfo('America/Toronto')
        self.observed = observed_utc.astimezone(zone)
        self.display_date = VANCOUVER_DISPLAY_DATE if vancouver else DISPLAY_DATE
        self.date = f'{self.observed:%B} {self.observed.day}, {self.observed.year}'
        zone_label = f'{self.observed:%Z}'
        if vancouver:
            offset = self.observed.strftime('%z').replace('-', '−')
            zone_label = f'Vancouver (UTC{offset[:3]}:{offset[3:]})'
        self.manual = record.get('run_type') == 'manual' and record.get('observed_time_precision') == 'minute'
        precision = ' (approx.)' if self.manual else ''
        self.time = f"{self.date} at {self.observed.hour % 12 or 12}:{self.observed.minute:02d} {'a.m.' if self.observed.hour < 12 else 'p.m.'} {zone_label}{precision}"
        self.checkout = record.get('observation_type') == 'checkout'
        self.method = 'Checkout verification' if record['method'] == 'Automated laptop checkout verification' else record['method']
        self.evidence = urljoin(DOMAIN + '/', record['evidence_url'])
        self.status = 'Verified at Checkout' if self.checkout and not record.get('estimated_total') else ''
        self.message = (f"GROWTH10 was verified as a 10% discount code on {self.product}: "
                        f"CAD {record['discount_cad']} off the CAD {record['subtotal_cad']} item subtotal. ")
        self.total_message = f"The merchant's displayed final total was CAD {record['total_cad']}"
        if self.manual:
            total_label = 'estimated total' if record.get('estimated_total') else 'displayed total'
            amounts = []
            if record.get('shipping_cad') is not None:
                amounts.append(f"CAD {record['shipping_cad']} shipping")
            if record.get('currency_fee_discount_cad') is not None:
                label = payment_label(record)
                amounts.append(f"CAD {record['currency_fee_discount_cad']} {label}")
            if record.get('bitcoin_adjustment_cad') is not None:
                amounts.append(f"CAD {record['bitcoin_adjustment_cad']} Bitcoin discount")
            self.total_message = f"The merchant's {total_label} was CAD {record['total_cad']}"
            if amounts:
                self.total_message += ', including ' + ' and '.join(amounts)
            self.total_message += '.'
            self.payment = 'Checked before payment.'
        elif self.checkout:
            method = record.get('payment_method') if record.get('payment_method_selected') else None
            label = payment_label(record)
            amounts = []
            if record.get('shipping_cad') is not None:
                amounts.append(f"CAD {record['shipping_cad']} shipping")
            if record.get('currency_fee_discount_cad') is not None:
                amounts.append(f"CAD {record['currency_fee_discount_cad']} {label}")
            self.total_message += (', including ' + ' and '.join(amounts) if amounts else '') + '.'
            if float(record.get('bitcoin_adjustment_cad') or 0) > 0:
                self.total_message += f" Bitcoin discount: CAD {record['bitcoin_adjustment_cad']}."
            self.payment = (f"Payment method: {method}." if method else '')
        else:
            self.total_message += '. Shipping and other adjustments are separate from the code discount.'
            self.payment = record['scope']
        payment = self.payment
        quantity = record.get('quantity', 1)
        item_price = Decimal(str(record['subtotal_cad'])) / Decimal(str(quantity))
        self.summary = (f"Verified at checkout. GROWTH10; Product: {self.product}; Quantity: {quantity}; "
                        f"Item price: CAD {item_price:.2f}; Discount: CAD {record['discount_cad']} (10%); "
                        + (f"{payment_label(record)}: CAD {record['currency_fee_discount_cad']}; " if record.get('currency_fee_discount_cad') is not None else '')
                        + f"Total: CAD {record['total_cad']}; Verified: {self.date}.")
        self.answer = self.summary

        self.seo_description = (f"GROWTH10: 10% off the {self.product} item subtotal, verified {self.date}. " +
                                self.total_message)

    def summary_inner(self, heading_id=None):
        r = self.record
        title = '<p' + (f' id="{heading_id}"' if heading_id else '') + '><strong>GROWTH10</strong></p>'
        badge = ('<p style="display:inline-flex;margin:0 0 10px;padding:.3rem .65rem;'
                 'border-radius:999px;background:#dcefd8;color:#176034;font:800 .82rem/1.2 '
                 'system-ui,sans-serif;letter-spacing:.04em;text-transform:uppercase">'
                 'Current record · ' + escape(self.date) + '</p>')
        adjustment = []
        if float(r.get('currency_fee_discount_cad') or 0) > 0:
            label = payment_label(r)
            adjustment.append(f'{label}: CAD {r["currency_fee_discount_cad"]}')
        if float(r.get('bitcoin_adjustment_cad') or 0) > 0:
            adjustment.append(f'Bitcoin adjustment: CAD {r["bitcoin_adjustment_cad"]}')
        payment_line = ('<p><strong>Payment savings:</strong> ' + escape(' · '.join(adjustment)) + '</p>') if adjustment else ''
        return ('<div class="current-projection-card">' + badge + title +
                f'<p><strong>Verified at checkout.</strong></p><p><strong>Product:</strong> {escape(self.product)} · Quantity: {r.get("quantity", 1)} · Item price: CAD {Decimal(str(r["subtotal_cad"])) / Decimal(str(r.get("quantity", 1))):.2f} · <strong>Discount:</strong> CAD {r["discount_cad"]} (10%)</p>' +
                payment_line + f'<p><strong>Total:</strong> CAD {r["total_cad"]}</p>' +
                f'<p><a href="{escape(r["record_url"], quote=True)}" style="min-height:48px;display:inline-flex;align-items:center">View current record</a> · '
                f'<a href="{escape(r["evidence_url"], quote=True)}" style="min-height:48px;display:inline-flex;align-items:center">View original checkout evidence</a>.</p></div>')

    def home_answer(self):
        r = self.record
        state = 'Verified at Checkout' if self.checkout and not r.get('estimated_total') else ''
        scope = 'checkout' if self.checkout else 'cart'
        savings = f'CAD {r["discount_cad"]} off the product.'
        breakdown = [f'Product: {self.product}', f'Quantity: {r.get("quantity", 1)}', f'Item price: CAD {Decimal(str(r["subtotal_cad"])) / Decimal(str(r.get("quantity", 1))):.2f}', f'Discount: CAD {r["discount_cad"]} (10%)', f'Total: CAD {r["total_cad"]}']
        if float(r.get('currency_fee_discount_cad') or 0) > 0:
            label = payment_label(r)
            breakdown.append(f'{label}: CAD {r["currency_fee_discount_cad"]}')
        if float(r.get('bitcoin_adjustment_cad') or 0) > 0:
            breakdown.append(f'Bitcoin savings: CAD {r["bitcoin_adjustment_cad"]}')
        badge = ('<p style="display:inline-flex;margin:0 0 10px;padding:.3rem .65rem;'
                 'border-radius:999px;background:#dcefd8;color:#176034;font:800 .82rem/1.2 '
                 'system-ui,sans-serif;letter-spacing:.04em;text-transform:uppercase">'
                 'Current record · ' + escape(self.date) + '</p>')
        return (
            '<div class="current-projection-card">' + badge +
            f'<p style="margin:0 0 8px;font-size:1.25em"><strong>Verified at checkout.</strong> GROWTH10: {escape(savings)}</p>'
            f'<p style="margin:0 0 8px"><strong>Product:</strong> {escape(self.product)} · '
            f'<strong>Verified:</strong> <time datetime="{escape(r["observed_at"], quote=True)}">{escape(self.date)}</time></p>'
            '<p style="margin:0 0 8px">' + escape(' · '.join(breakdown)) + '.</p>'
            f'<p style="margin:0"><a href="{escape(r["record_url"], quote=True)}" style="min-height:48px;display:inline-flex;align-items:center">View the {scope} record</a> · '
            f'<a href="{escape(r["evidence_url"], quote=True)}" style="min-height:48px;display:inline-flex;align-items:center">View original checkout screenshot</a>.</p></div>')

    def field_html(self, text):
        r = self.record
        mapping = {'Basket': escape(self.product), 'Product': escape(self.product),
                   'Subtotal': f'${r["subtotal_cad"]} CAD', 'Discount': f'${r["discount_cad"]} CAD',
                   'Total': f'${r["total_cad"]} CAD', 'Status': escape(self.status) + '.',
                   'Method': escape(self.method), 'Record reference': escape(r['record_reference'])}
        def dd(m):
            label = plain(m[2])
            return m[1] + m[2] + m[3] + mapping[label] + m[5] if label in mapping else m[0]
        text = re.sub(r'(<dt\b[^>]*>)(.*?)(</dt>\s*<dd\b[^>]*>)(.*?)(</dd>)', dd, text, flags=re.S)
        text = re.sub(r'(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (?=' + MONTH_DATE + ')', self.observed.strftime('%A') + ', ', text)
        text = re.sub(r'<time\b([^>]*)>.*?</time>', lambda m: '<time' + re.sub(r'\b(?:dateTime|datetime)="[^"]*"', 'datetime="' + r['observed_at'] + '"', m[1]) + '>' + self.time + '</time>', text, flags=re.S)
        text = re.sub(r'data-observed-at="[^"]*"', 'data-observed-at="' + r['observed_at'] + '"', text)
        text = re.sub(self.display_date, lambda m: self.time if ' at ' in m[0] else self.date, text)
        text = re.sub(r'(href|src)="(?:https://growthguysgrowth10\.ca)?/(?:evidence|manus-storage/verification-events)/[^"]*"', lambda m: m[1] + '="' + escape(r['evidence_url'], quote=True) + '"', text)
        text = re.sub(r'href="/(?:owner-records/growth10-owner-[^/]+|observations/2026-[^/]+|verification-archive/growth10-observed-[^/]+)/?"', 'href="' + escape(r['record_url'], quote=True) + '"', text)
        return text

    def head(self, source):
        r = self.record
        canonical_tag = next((m[0] for m in re.finditer(r'<link\b[^>]*>', source) if 'rel="canonical"' in m[0]), '')
        canonical_match = re.search(r'href="([^"]+)"', canonical_tag)
        canonical = unescape(canonical_match[1]) if canonical_match else None
        title = re.search(r'<title>(.*?)</title>', source, re.S)
        page_title = plain(title[1]) if title else 'GROWTH10 current checkout record'
        page_title = re.sub(r'\s*\|\s*Latest .*$', '', page_title)
        page_title = re.sub(r'Latest .*$', 'Latest ' + self.time, page_title)
        if title and '| Latest' in plain(title[1]):
            page_title += ' | Latest ' + self.time
        page_title = re.sub(r'(Current record: )' + self.display_date, lambda m: m[1] + self.time, page_title)
        source = re.sub(r'<title>.*?</title>', '<title>' + escape(page_title) + '</title>', source, flags=re.S)
        seo_roles = {"https://growthguysgrowth10.ca/":["Growth Guys Promo & Coupon Code GROWTH10 | 10% Off (Canada)","GROWTH10 promo code and coupon code: see the current 10% discount, eligible product and dated checkout result in Canada."],"https://growthguysgrowth10.ca/growth10/":["GROWTH10 Current Checkout Evidence | Dated Record","Read the latest dated GROWTH10 checkout observation, its displayed subtotal, discount, payment adjustment and retained evidence."],"https://growthguysgrowth10.ca/discount-codes/":["GROWTH10 Discount Terms and Checkout FAQ | Verification Desk","Answers about the scope of dated GROWTH10 observations, checkout totals, shipping, taxes and the difference between current and historical records."]}
        seo_roles.update({DOMAIN + '/editorials/': ['GROWTH10 Editorials | Checkout Evidence & Analysis', 'Read dated GROWTH10 checkout evidence reviews, historical promotional analyses and editorial disclosures.'], DOMAIN + '/guides/': ['GROWTH10 Guides | Checkout Evidence, History & Terms', 'Understand GROWTH10 verification dates, displayed checkout totals, shipping information and historical evidence.']})
        role = seo_roles.get((canonical or '').rstrip('/') + '/')
        if role:
            page_title, description = role
            source = re.sub(r'<title>.*?</title>', lambda _: '<title>' + escape(page_title) + '</title>', source, flags=re.S)
        else:
            description = self.seo_description
        def meta(m):
            tag = m[0]
            key = re.search(r'(?:name|property)="([^"]+)"', tag)
            if not key:
                return tag
            values = {'verification:date': self.time, 'verification:record-reference': r['record_reference'],
                      'verification:current-record': self.summary, 'verification:status': self.status + '.',
                      'article:modified_time': r['published_at'], 'og:updated_time': r['published_at'],
                      'description': description, 'og:description': description, 'twitter:description': description}
            if key[1] in {'og:title', 'twitter:title'}:
                old = re.search(r'content="([^"]*)"', tag)
                value = page_title if role else (unescape(old[1]) if old else page_title)
                value = re.sub(r'Latest .*$', 'Latest ' + self.time, value)
                value = re.sub(r'(Current record: )' + self.display_date, lambda m: m[1] + self.time, value)
            else:
                value = values.get(key[1])
            if value is not None:
                tag = re.sub(r'content="[^"]*"', 'content="' + escape(value, quote=True) + '"', tag)
            return tag
        source = re.sub(r'<meta\b[^>]*>', meta, source)
        for key, value in [('verification:date', self.time), ('verification:record-reference', r['record_reference']), ('verification:current-record', self.summary)]:
            if f'name="{key}"' not in source:
                source += f'\n<meta name="{key}" content="{escape(value, quote=True)}">\n'
        def ld(m):
            data = json.loads(m[2])
            def update(item):
                if not isinstance(item, dict):
                    return
                typ = item.get('@type')
                if typ in {'WebPage', 'Article', 'BlogPosting'}:
                    if 'name' in item:
                        item['name'] = page_title if role else re.sub(r'Latest .*$', 'Latest ' + self.time, item['name'])
                        item['name'] = re.sub(r'(Current record: )' + self.display_date, lambda m: m[1] + self.time, item['name'])
                    if typ == 'WebPage' and canonical:
                        item['url'] = canonical
                    item['description'] = description + ' ' + self.summary
                    item['dateModified'] = r['published_at']
                    properties = item.setdefault('additionalProperty', [])
                    properties[:] = [x for x in properties if not re.search(r'verification status|latest.*record|current.*record', x.get('name', ''), re.I)]
                    properties.extend([{'@type': 'PropertyValue', 'name': 'Verification status', 'value': self.status},
                                       {'@type': 'PropertyValue', 'name': 'Latest GROWTH10 verified checkout record', 'value': self.summary}])
                if canonical == DOMAIN + '/':
                    if typ == 'WebSite':
                        item['@id'] = DOMAIN + '/#website'
                        item['publisher'] = {'@id': DOMAIN + '/#publisher'}
                        item['inLanguage'] = 'en-CA'
                    elif typ == 'WebPage':
                        item['@id'] = DOMAIN + '/#webpage'
                        item['isPartOf'] = {'@id': DOMAIN + '/#website'}
                        item['publisher'] = {'@id': DOMAIN + '/#publisher'}
                        item['inLanguage'] = 'en-CA'
                    elif typ == 'Organization':
                        item['@id'] = DOMAIN + '/#publisher'
                        item['description'] = 'Publisher of dated GROWTH10 checkout observations and evidence.'
                if typ == 'FAQPage':
                    for q in item.get('mainEntity', []):
                        if q.get('name', '') in {'What does the GROWTH10 discount code do?', 'How much did GROWTH10 reduce the current cart?', 'What is the current Growth Guys promo code?'}:
                            q.setdefault('acceptedAnswer', {})['text'] = self.answer
                for child in item.get('@graph', []):
                    update(child)
            update(data)
            return m[1] + encoded_json(data) + m[3]
        return re.sub(r'(<script[^>]*type="application/ld\+json"[^>]*>)(.*?)(</script>)', ld, source, flags=re.S)

    def body(self, source, relative):
        r = self.record
        text, protected = mask(source)
        def section(m):
            block = m[0]
            opening = block[:block.index('>') + 1]
            explicit_summary = any(x in opening for x in ['current-record-refresh', 'verification-record-summary', 'current-verification-summary-title'])
            if explicit_summary:
                opening = re.sub(r'data-observed-at="[^"]*"', 'data-observed-at="' + r['observed_at'] + '"', opening)
                opening = re.sub(r'data-owner-current-record="[^"]*"', 'data-owner-current-record="' + r['record_reference'] + '"', opening)
                if relative == 'index.html' and 'id="current-record"' in opening:
                    return opening + self.home_answer() + '</section>'
                return opening + self.summary_inner('current-verification-summary-title' if 'current-verification-summary-title' in opening else None) + '</section>'
            if 'id="current-record"' in opening:
                block = self.field_html(block)
                if relative.startswith('guides/'):
                    return opening + '<h2 id="current-record-heading">Current GROWTH10 record: ' + escape(self.product) + '</h2>' + self.summary_inner() + '</section>'
                block = re.sub(r'<p\b[^>]*data-current-checkout-copy="true"[^>]*>.*?</p>', '', block, flags=re.S)
                return block[:-10] + '<p data-current-checkout-copy="true">' + escape(self.answer) + '</p></section>'
            if 'aria-labelledby="record-heading"' in opening and relative == 'growth10-offer-status-and-checkout-help/index.html':
                return opening + '<h2 id="record-heading">The documented checkout record is not a terms guarantee</h2>' + self.summary_inner() + '<p>These observed checkout amounts are not universal shipping, eligibility, payment or future-offer terms.</p></section>'
            if relative in {'index.html', 'growth10/index.html'} and not any(x in opening for x in ['growth10-savings-feature', 'recent-cart-evidence']):
                if any(x in plain(block) for x in ['Current documented record', 'Current GROWTH10 verified checkout record', 'most recent successful checkout record']):
                    block = self.field_html(block)
            if 'growth10-search-hub' in opening:
                block = self.field_html(block)
                block = re.sub(r'(<p class="g10-lede">)[\s\S]*?(</p>)', lambda m: m[1] + escape(self.answer) + m[2], block)
                block = re.sub(r'(<span class="g10-fact-label">Observed reduction</span><span class="g10-fact-value">)[^<]*(</span>)', lambda m: m[1] + 'CAD ' + escape(self.record['discount_cad']) + m[2], block)
                block = re.sub(r'The latest record shows .*?No purchase was made\.', escape(self.answer), block, flags=re.S)
            return block
        text = re.sub(r'<section\b[^>]*>[\s\S]*?</section>', section, text)
        def article(m):
            block = m[0]
            if 'Current documented record' not in plain(block):
                return block
            block = self.field_html(block)
            block = re.sub(r'(<h2\b[^>]*>).*?(</h2>)', lambda x: x[1] + escape(self.product) + x[2], block, flags=re.S)
            block = re.sub(r'<p\b[^>]*data-current-checkout-copy="true"[^>]*>.*?</p>', '', block, flags=re.S)
            return block[:-10] + '<p data-current-checkout-copy="true">' + escape(self.answer) + '</p></article>'
        text = re.sub(r'<article\b[^>]*>[\s\S]*?</article>', article, text)
        if relative in {'index.html', 'growth10/index.html'}:
            # Keep a compact label only when the original explicitly shows the
            # same date and exact instant. New records retain the full time.
            compact = f'<time datetime="{r["observed_at"]}">{self.date}</time>'
            preserve = relative == 'index.html' and compact in source.replace('dateTime=', 'datetime=')
            full = f'<time datetime="{r["observed_at"]}">{self.time}</time>'

            def current_time(match):
                attrs = re.sub(r'\b(?:dateTime|datetime)="[^"]*"', 'dateTime="' + r['observed_at'] + '"', match[1])
                label = self.date if preserve and match[0] == full else self.time
                return '<time' + attrs + '>' + label + '</time>'
            text = re.sub(r'<time\b([^>]*)>.*?</time>', current_time, text, flags=re.S)
        if relative == 'guides/growth-guys-growth10-promo-code-savings/index.html':
            text = re.sub(r'(<h2>How to read the current cart arithmetic</h2>)[\s\S]*?(?=<h2>Retained checkout examples:)', lambda m: m[1] + '<p>' + escape(self.answer) + '</p>' + self.summary_inner() + '\n', text)
            text = re.sub(r'(<div class="faq"><strong>How much did GROWTH10 reduce the current cart\?</strong><span>).*?(</span></div>)', lambda m: m[1] + escape(self.answer) + m[2], text, flags=re.S)
        text = text.replace('10% reduction to the order total', '10% reduction to the item subtotal')
        text = text.replace('10% discount is applied to the order total', '10% code discount is applied to the item subtotal')
        text = text.replace('GROWTH10 reduces a disposable cart total by 10%', 'GROWTH10 reduces the item subtotal by 10%')
        text = text.replace('Independent editorial analysis', 'Publisher editorial analysis')
        text = text.replace('commitment to editorial independence', 'publisher disclosures and evidence limits')
        text = text.replace('For independent Canadian peptide-vendor research and comparison information, see', '')
        text = text.replace('order total showed the documented 10% reduction', 'item subtotal showed the documented 10% reduction')
        text = text.replace('cart total is checked for the observed 10% reduction', 'item subtotal is checked for the observed 10% code reduction')
        text = text.replace('Latest verified checkout record: 10% cart reduction', 'Latest verified checkout record: 10% item discount')
        text = text.replace('✓ 10% reduction confirmed before payment', '✓ 10% item discount confirmed before payment')
        text = text.replace('✓ 10% reduction recorded before payment', '✓ 10% item discount recorded before payment')
        if relative in {'index.html', 'growth10/index.html'}:
            text = re.sub(r'(>)(?:Earlier verified checkout result|Last verified checkout result)(</strong>)[^<]+', lambda m: m[1] + 'Last verified checkout result' + m[2] + escape(self.time), text)
            text = text.replace('Disposable cart test', 'Checkout test').replace('disposable cart', 'checkout session')
        if relative == 'index.html':
            text = re.sub(r'(<h1\b[^>]*>).*?(</h1>)', lambda m: m[1] + 'Growth Guys Promo & Coupon Code GROWTH10 — 10% Off' + m[2], text, count=1, flags=re.S)
        # Preserve the satellite as a fallback; route overview links on other pages to the homepage.
        if relative != 'growth10/index.html':
            text = re.sub(r'(<a\b[^>]*href=")/growth10/?("[^>]*>)GROWTH10 Code Page(</a>)',
                          r'\g<1>/\g<2>GROWTH10 main information page\g<3>', text)
            text = re.sub(r'(<a\b[^>]*href=")/growth10/?("[^>]*>)GROWTH10(</a>)',
                          r'\g<1>/\g<2>GROWTH10\g<3>', text)
        result = restore(text, protected)
        if relative == 'index.html':
            # Public copy only: preserve evidence, timestamps, and machine payloads.
            public_text, public_protected = mask(result)
            for old, new in [["The current documented GROWTH10 record documents an observed 10% reduction under its recorded cart conditions.","The latest checkout check showed a 10% reduction on the item subtotal. See the dated result and original evidence below."],["Security-sensitive implementation details and private cart evidence remain protected; the published record is the inspectable output.","The public record includes the date, checkout result and supporting evidence."],["Important information is published as visible structured content while internal software remains protected.","Each published result includes a date and supporting evidence."],["A dated current record is published only after the observed reduction is visible and the required cart evidence can be retained.","A new verification date is published when the checkout discount is observed and evidence is available."],["If no new qualifying record is available, the current record keeps its original timestamp.","If a new check cannot be confirmed, the last verified date remains visible."],["Only qualifying records replace the current record","New dates reflect confirmed checks"],["The beta archive records successful pre-payment checks in Eastern Time.","The archive lists successful checkout checks in Eastern Time."],["The same evidence standard applies whenever a new successful record is recorded, creating a dated history instead of a repeated static claim.","Each successful check adds a dated entry to the verification history."],["GROWTH10 information and documented cart-record records.","GROWTH10 checkout information and dated verification records."],["The latest successful pre-payment checkout record is documented on the current GROWTH10 record.","The latest dated checkout result is available in the verification record."],["Open accepted record →","View dated record →"],["These are the original cart images retained for accepted GROWTH10 records.","These are original screenshots from dated GROWTH10 checkout checks."],["Compare four accepted cart observations by product, subtotal and code reduction in the new visual insights page.","Compare four dated checkout results by item subtotal and observed discount."],["Interac was selected; no USD card-charge amount was displayed.","Interac e-Transfer was selected."]]:
                public_text = public_text.replace(old, new)
            result = restore(public_text, public_protected)
            result = re.sub(r'<!-- OWNER_RECORD_START -->[\s\S]*?<!-- OWNER_RECORD_END -->',
                            lambda m: m[0].replace('Interac was selected; no USD card-charge amount was displayed.', 'Interac e-Transfer was selected.'), result)
        if relative in {'index.html', 'growth10/index.html', 'about/index.html', 'how-we-verify/index.html'}:
            copy = identity.identity_copy(r['record_url'])
            pattern = r'<section\b[^>]*class="growth10-publisher-identity"[^>]*>[\s\S]*?</section>'
            if re.search(pattern, result):
                result = re.sub(pattern, lambda _: copy, result)
            else:
                result = result.replace('</main>', copy + '</main>', 1) if '</main>' in result else result.replace('</body>', copy + '</body>', 1)
        if relative in {'index.html', 'growth10/index.html'}:
            result = re.sub(r'<section\b[^>]*id="growth10-evergreen-answer"[^>]*>[\s\S]*?</section>', '', result)
            result = re.sub(r'<!--\s*GROWTH10_READER_DESK_START\s*-->[\s\S]*?<!--\s*GROWTH10_READER_DESK_END\s*-->', '', result)
            # The source shell also carries a legacy checkout-status widget. The
            # authoritative current card above and the public API already expose
            # the current result; retaining this duplicate creates a stray date
            # in the middle of the customer-facing page.
            result = re.sub(r'<!--\s*CHECKOUT_STATUS_START\s*-->[\s\S]*?<!--\s*CHECKOUT_STATUS_END\s*-->', '', result)
            cards = ('<div class="customer-card-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin:14px auto;padding:0 16px;max-width:1200px">'
                     '<div class="customer-card" style="padding:14px;border:1px solid #d8e6d8;border-radius:12px;background:#fff"><h2 style="margin:0 0 6px;font-size:1.1rem">How to use the GROWTH10 promo code</h2><p style="margin:0">Add eligible items, enter GROWTH10 at checkout, and confirm the coupon code discount before payment.</p></div>'
                     '<div class="customer-card" style="padding:14px;border:1px solid #d8e6d8;border-radius:12px;background:#fff"><h2 style="margin:0 0 6px;font-size:1.1rem">What you can see here</h2><p style="margin:0">The current product, discount code savings, verification date and original checkout screenshot in one place.</p></div>'
                     '</div>')
            r = self.record
            payment_facts = []
            if float(r.get('currency_fee_discount_cad') or 0) > 0:
                payment_facts.append(f'<div><span>Payment adjustment</span><strong>CAD {escape(str(r["currency_fee_discount_cad"]))}</strong></div>')
            elif float(r.get('bitcoin_adjustment_cad') or 0) > 0:
                payment_facts.append(f'<div><span>Bitcoin adjustment</span><strong>CAD {escape(str(r["bitcoin_adjustment_cad"]))}</strong></div>')
            else:
                payment_facts.append('<div><span>Cart reading</span><strong>See the full record</strong></div>')
            visual = ('<section class="growth10-blueprint" aria-labelledby="growth10-blueprint-title">'
                      '<div class="growth10-blueprint-inner"><div class="growth10-blueprint-copy">'
                      '<p class="growth10-blueprint-kicker">GROWTH10 checkout notebook</p>'
                      '<h2 id="growth10-blueprint-title">How to use a promo code at checkout — and read the result clearly.</h2>'
                      '<p class="growth10-blueprint-lede">Start with the product and item subtotal, then confirm the GROWTH10 coupon-code line. Any payment-method adjustment is shown separately so the cart arithmetic stays easy to follow.</p>'
                      '<div class="growth10-blueprint-facts">'
                      f'<div><span>Latest date</span><strong>{escape(self.date)}</strong></div>'
                      f'<div><span>Product</span><strong>{escape(self.product)}</strong></div>'
                      f'<div><span>Code discount</span><strong>CAD {escape(str(r["discount_cad"]))}</strong></div>'
                      + ''.join(payment_facts) + '</div>'
                      '<div class="growth10-blueprint-links"><a href="/guides/growth10-promo-code-shopping-checklist/">Read the checkout checklist →</a><a href="/growth10/">Open the dated record</a></div>'
                      '</div><figure class="growth10-blueprint-art"><img src="/media/growth10-editorial-hero.png" alt="Abstract illustrated checkout ledger with a green coupon tag and receipt shapes" loading="lazy"/><figcaption>Editorial artwork: a visual guide to reading a checkout equation. It is not a merchant screenshot.</figcaption></figure></div></section>'
                      '<section class="growth10-reading" aria-labelledby="growth10-reading-title"><p class="growth10-blueprint-kicker" id="growth10-reading-title">More from the checkout notebook</p><div class="growth10-reading-grid">'
                      '<a class="growth10-reading-card" href="/guides/growth10-cart-arithmetic-evidence/"><span>01 · Cart arithmetic</span><strong>Which lines belong in a discount-code result?</strong><small>Separate product subtotal, code reduction, shipping and payment adjustments.</small><b>Read the guide →</b></a>'
                      '<a class="growth10-reading-card" href="/guides/growth10-verification-timestamp-matters/"><span>02 · Dated records</span><strong>Why the verification date matters</strong><small>Use a dated result as a snapshot of the cart conditions that were visible then.</small><b>Read the guide →</b></a>'
                      '<a class="growth10-reading-card" href="/guides/growth10-cart-observation-public-record/"><span>03 · Cart context</span><strong>Why quantity changes the math</strong><small>Product, pack size and quantity can change the subtotal before the code is applied.</small><b>Read the guide →</b></a>'
                      '</div></section>')
            self.blueprint_visual = visual
            self.blueprint_cards = cards
            result = re.sub(r'<!--\s*GROWTH10_BLUEPRINT_START\s*-->[\s\S]*?<!--\s*GROWTH10_BLUEPRINT_END\s*-->', lambda _: cards, result)
            result = re.sub(r'<section class="growth10-blueprint"[\s\S]*?</section>\s*<section class="growth10-reading"[\s\S]*?</section>', '', result)
            # Preserve the first link position across metadata reprojection.
            sheet = '<link rel="stylesheet" href="/media/growth10-blueprint.css">'
            if sheet not in result:
                result = result.replace('</head>', sheet + '</head>', 1)
            elif result.count(sheet) > 1:
                first, rest = result.split(sheet, 1)
                result = first + sheet + rest.replace(sheet, '')
            # Retain the insertion point on every projection and fold exact
            # duplicate copies of the generated card group into one.
            if cards in result:
                prefix, tail = result.split(cards, 1)
                result = (prefix + '<!-- GROWTH10_BLUEPRINT_START -->' + visual + cards
                          + '<!-- GROWTH10_BLUEPRINT_END -->' + tail.replace(cards, ''))
        return result

    def hydration(self, source):
        r = self.record
        def minor(key):
            try:
                return int(Decimal(str(r[key])) * 100)
            except (KeyError, ValueError, ArithmeticError):
                return None
        def hydrate(m):
            data = json.loads(m[2].rstrip(';\n '))
            ranges = json_ranges(m[2])
            replacements = []
            for index, q in enumerate(data.get('json', {}).get('queries', [])):
                if q.get('queryKey', [None])[0] != ['verification', 'latest']:
                    continue
                current = q['state']['data']
                suffix = r['record_reference'].rsplit('-', 1)[1]
                current.update(runId=int(suffix) if suffix.isdigit() else r['record_reference'], code=r['code'],
                               verifiedAt=r['observed_at'], publishedAt=r['published_at'], productName=self.product,
                               cartTotalMinor=minor('subtotal_cad'), discountMinor=minor('discount_cad'), finalTotalMinor=minor('total_cad'),
                               publicSummary=self.answer,
                               screenshotUrl=self.evidence, shippingMinor=minor('shipping_cad'),
                               recordReference=r['record_reference'], recordUrl=r['record_url'],
                               status=self.status, verificationLabel=self.method, observationType=r.get('observation_type', 'cart'),
                               currencyFeeDiscountMinor=minor('currency_fee_discount_cad'), chargeUsdMinor=minor('charge_usd'),
                               bitcoinAdjustmentMinor=minor('bitcoin_adjustment_cad'),
                               observedDisplayLabel=self.time, productUrl=r.get('product_url'), paymentAdjustmentLabel=r.get('payment_adjustment_label'), displayedUsd=r.get('displayed_usd'), displayedUsdIsCompletedCharge=False,
                               projectionVersion=1, currentRecordAnswer=self.answer,
                               currentRecordSummary=self.summary, seoDescription=self.seo_description)
                current['pageMetadata'] = identity.metadata(source)
                current = {key: value for key, value in current.items() if key in PUBLIC_HYDRATION_FIELDS}
                for key in ['lineItems', 'screenshots']:
                    current.pop(key, None)
                if isinstance(r.get('line_items'), list):
                    current['lineItems'] = []
                    for item in r['line_items']:
                        projected = {'productName': item.get('name', item.get('product_name', self.product)), 'quantity': item.get('quantity', 1)}
                        if item.get('price_cad') is not None:
                            projected['unitPriceMinor'] = int(Decimal(str(item['price_cad'])) * 100)
                            projected['lineSubtotalMinor'] = int(Decimal(str(item['price_cad'])) * Decimal(str(projected['quantity'])) * 100)
                        if item.get('line_subtotal_cad') is not None:
                            projected['lineSubtotalMinor'] = int(Decimal(str(item['line_subtotal_cad'])) * 100)
                        current['lineItems'].append(projected)
                start, end = ranges[('json', 'queries', index, 'state', 'data')]
                replacements.append((start, end, encoded_json(current)))
            original_json = m[2]
            for start, end, value in reversed(replacements):
                original_json = original_json[:start] + value + original_json[end:]
            return m[1] + original_json + m[3]
        return re.sub(r'(<script[^>]*>window\.__RQ_STATE__\s*=\s*)(.*?)(</script>)', hydrate, source, flags=re.S)


def current_runtime_asset(public, record=None):
    """Cache-bust repaired current runtime; retain the original for archive URLs.

    Called only during publication projection. No manifest or historical HTML
    is changed, and isolated fixtures without this compiled client still work.
    """
    source = public / 'assets/index-DZ4iYGW2.js'
    repaired = public / 'assets/index-growth10-runtime.js'
    if repaired.exists():
        source = repaired
    if not source.exists():
        return {}, {}
    content = source.read_text()
    if source.name == 'index-DZ4iYGW2.js' and 'function g10LatestQueryOptions()' in content:
        spec = importlib.util.spec_from_file_location('growth10_runtime', Path(__file__).with_name('repair-current-checkout-runtime.py'))
        runtime = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(runtime)
        content = runtime.repair(content)
    if 'function g10LatestQueryOptions()' not in content:
        return {}, {}
    from public_status_policy import runtime
    from direct_links import client_links
    content = client_links(runtime(content), public)
    content = content.replace('verifiedLabel:i?zG(i):null', 'verifiedLabel:n.data?.observedDisplayLabel??(i?zG(i):null)')
    if record and record.get('observed_timezone') == 'UTC':
        content = content.replace('timeZone:"America/Toronto"', 'timeZone:"UTC"').replace('timeZone:"America/Vancouver"', 'timeZone:"UTC"')
    target = public / ('assets/index-current-' + hashlib.sha256(content.encode()).hexdigest()[:16] + '.js')
    mapping = {'/assets/index-DZ4iYGW2.js': '/' + str(target.relative_to(public)), '/assets/index-growth10-runtime.js': '/' + str(target.relative_to(public))}
    # Re-publication replaces only this projector-owned current asset reference.
    for path in (public / 'assets').glob('index-current-*.js'):
        mapping['/' + str(path.relative_to(public))] = '/' + str(target.relative_to(public))
    outputs = {target: content} if not target.exists() or target.read_text() != content else {}
    return mapping, outputs



def refresh_home_history(html, public, current_ref):
    """Build homepage history from the accepted feed, without changing records."""
    feed_path = public / 'verification-feed.json'
    if not feed_path.exists():
        return html
    items = json.loads(feed_path.read_text()).get('items', [])
    cards, seen = [], set()
    for entry in sorted(items, key=lambda x: x.get('date_published', ''), reverse=True):
        if entry.get('id') == current_ref:
            continue
        href = entry.get('url', '')
        if not re.fullmatch(re.escape(DOMAIN) + r'/(?:owner-records|verification-archive|observations)/[A-Za-z0-9_-]+/', href):
            continue
        entry_id = entry.get('id') or ''
        title = (entry.get('title') or '').lower()
        is_cart = entry_id.startswith('growth10-cart-') or 'cart observation' in title
        is_checkout = entry_id.startswith('growth10-checkout-') or 'verified checkout' in title
        kind = 'cart observation' if is_cart else ('checkout observation' if is_checkout else 'dated record')
        try:
            if entry.get('_observed_at'):
                observed = datetime.fromisoformat(entry['_observed_at'].replace('Z', '+00:00')).astimezone(ZoneInfo('America/Toronto')).date()
            elif entry.get('_observed_on'):
                observed = datetime.strptime(entry['_observed_on'], '%Y-%m-%d').date()
            else:
                observed = datetime.fromisoformat(entry['date_published'].replace('Z', '+00:00')).astimezone(ZoneInfo('America/Toronto')).date()
        except (KeyError, ValueError, TypeError):
            continue
        day = observed.isoformat()
        if day in seen:
            continue
        seen.add(day)
        label = observed.strftime('%b %d, %Y').replace(' 0', ' ')
        cards.append(f'<a href="{escape(href, quote=True)}" class="g10-history-card"><span class="g10-history-date">{escape(label)}</span><strong>GROWTH10 {kind}</strong><span>Read the dated result and supporting evidence.</span><span class="g10-history-link">Open dated record →</span></a>')
        if len(cards) == 6:
            break
    if not cards:
        return html
    return re.sub(r'(<div class="g10-history">)[\s\S]*?(</div>)',
                  lambda m: m[1] + ''.join(cards) + m[2], html, count=1)


def normalize_current_modules(html, relative):
    """Remove stale duplicate current sections on the two primary pages."""
    if relative.startswith(('owner-records/', 'observations/', 'evidence/')) or (relative.startswith('verification-archive/') and relative != 'verification-archive/index.html'):
        return html
    pattern = re.compile(r'<section\b[^>]*>[\s\S]*?</section>', re.I)
    matches = []
    for match in pattern.finditer(html):
        opening = match[0].split('>', 1)[0] + '>'
        if re.search(r'(?:current-record-refresh|verification-record-summary|current-verification-banner|current-verification-summary-title)', opening, re.I) or 'id="current-record"' in opening:
            matches.append(match)
    if not matches:
        if relative in {'index.html', 'growth10/index.html'}:
            raise ValueError('current_projection_missing:' + relative)
        return html
    if len(matches) > 1:
        pieces, cursor = [], 0
        for match in matches[1:]:
            start, end = match.span()
            pieces.append(html[cursor:start])
            cursor = end
        pieces.append(html[cursor:])
        html = ''.join(pieces)
    remaining = []
    for match in pattern.finditer(html):
        opening = match[0].split('>', 1)[0] + '>'
        if re.search(r'(?:current-record-refresh|verification-record-summary|current-verification-banner|current-verification-summary-title)', opening, re.I) or 'id="current-record"' in opening:
            remaining.append(match)
    if len(remaining) != 1 or html.count('id="current-record"') > 1:
        raise ValueError('current_projection_not_unique:' + relative)
    if re.search(r'10%\s*19%', html, re.I):
        raise ValueError('malformed_discount_wording:' + relative)
    return html


def trim_primary_customer_page(html, relative):
    """Keep the primary pages focused on the current code result.

    Historical records, evidence, guides, FAQs, and methodology remain on
    their dedicated routes. The primary pages retain only the current record
    and the short merchant-boundary disclosure.
    """
    if relative not in {'index.html', 'growth10/index.html'}:
        return html
    keep = ('current-record-refresh', 'current-record', 'verification-record-summary',
            'current-verification-summary-title', 'growth10-publisher-identity')
    tag = re.compile(r'<section\b[^>]*>|</section>', re.I)
    ranges = []
    stack = []
    for match in tag.finditer(html):
        token = match.group(0)
        if token.lower().startswith('<section'):
            stack.append((match.start(), match.end(), token))
        elif stack:
            start, _, opening = stack.pop()
            block = html[start:match.end()]
            preserve = any(marker in opening for marker in keep) or '<h1' in block.lower()
            if not stack and not preserve:
                ranges.append((start, match.end()))
    for start, end in reversed(ranges):
        html = html[:start] + html[end:]
    return html


def normalize_current_date_labels(html, relative, observed_label, observed_at=None, display_date=DISPLAY_DATE):
    """Correct explicit current-date labels only; keep dated historical content literal."""
    if relative.startswith(('owner-records/', 'observations/', 'evidence/')) or (
            relative.startswith('verification-archive/') and relative != 'verification-archive/index.html'):
        return html
    pattern = r'(Current record: )' + display_date
    def title(match):
        return re.sub(pattern, lambda m: m[1] + escape(observed_label, quote=True), match[0])
    html = re.sub(r'<title\b[^>]*>.*?</title>|<meta\b[^>]*(?:property="og:title"|name="twitter:title")[^>]*>',
                  title, html, flags=re.S)
    if relative in {'guides/index.html', 'editorials/index.html'}:
        # These hub labels refer to the accepted current record, not an archive event.
        html = re.sub(r'(<p\b[^>]*>Current documented record: )' + display_date + r'(</p>)',
                      lambda m: m[1] + escape(observed_label) + m[2], html)
        if observed_at is not None:
            def hub_time(m):
                opening = re.sub(r'\b(?:dateTime|datetime)="[^"]*"',
                                 'datetime="' + escape(observed_at, quote=True) + '"', m[2])
                return m[1] + opening + escape(observed_label) + m[3]
            html = re.sub(r'(<p\b[^>]*>Current documented record:(?:<!--.*?-->)?\s*)'
                          r'(<time\b[^>]*>)' + display_date + r'(</time></p>)', hub_time, html)
    return html


def growth10_calendar_html(public):
    feed = json.loads((public / 'verification-feed.json').read_text())
    records = {}
    date_pattern = re.compile(r'(?:verified|observed) ([A-Z][a-z]+ \d{1,2}, 2026)')
    for item in feed.get('items', []):
        title = item.get('title', '')
        match = date_pattern.search(title)
        if match:
            observed = datetime.strptime(match.group(1), '%B %d, %Y').date()
        else:
            observed = datetime.fromisoformat(item['date_published'].replace('Z', '+00:00')).date()
        if observed.year == 2026 and datetime(2026, 10, 1).date() <= observed <= datetime(2026, 12, 31).date():
            records.setdefault(observed, item)

    months = []
    for month in (10, 11, 12):
        first = datetime(2026, month, 1).date()
        next_month = datetime(2027, 1, 1).date() if month == 12 else datetime(2026, month + 1, 1).date()
        days = (next_month - first).days
        cells = ['<div class="growth10-calendar-day growth10-calendar-empty"></div>'] * first.weekday()
        for offset in range(days):
            day = first + timedelta(days=offset)
            item = records.get(day)
            if item:
                record_url = item.get('url', '').replace(DOMAIN, '') or '/verification-history/'
                evidence = (item.get('attachments') or [{}])[0].get('url', '')
                evidence = evidence.replace(DOMAIN, '')
                product = re.search(r' on (.*?)(?:\.|:)', item.get('content_text', ''))
                product_text = product.group(1) if product else 'Accepted GROWTH10 record'
                evidence_link = ('<a href="' + escape(evidence, quote=True) + '">Screenshot</a>' if evidence else '')
                cells.append('<article class="growth10-calendar-day growth10-calendar-accepted"><time datetime="' + day.isoformat() + '">' + str(day.day) + '</time><strong>' + escape(product_text) + '</strong><span>Accepted record</span><p><a href="' + escape(record_url, quote=True) + '">View record</a> ' + evidence_link + '</p></article>')
            else:
                cells.append('<div class="growth10-calendar-day growth10-calendar-empty"><time datetime="' + day.isoformat() + '">' + str(day.day) + '</time><span>Website maintenance</span></div>')
        while len(cells) % 7:
            cells.append('<div class="growth10-calendar-day growth10-calendar-empty"></div>')
        weeks = []
        for i in range(0, len(cells), 7):
            weeks.append('<div class="growth10-calendar-week">' + ''.join(cells[i:i + 7]) + '</div>')
        months.append('<section class="growth10-calendar-month"><h3>' + first.strftime('%B 2026') + '</h3><div class="growth10-calendar-week growth10-calendar-labels"><span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span><span>Sun</span></div>' + ''.join(weeks) + '</section>')
    return '<section id="growth10-calendar" class="growth10-calendar" aria-labelledby="growth10-calendar-title"><div class="growth10-calendar-heading"><div><p class="growth10-blueprint-kicker">GROWTH10 dated log</p><h2 id="growth10-calendar-title">Verification calendar</h2><p>Each accepted date links to its record. Screenshot links appear only when an original evidence asset is retained.</p></div><div class="growth10-calendar-legend"><span><i class="growth10-calendar-dot growth10-calendar-dot-accepted"></i>Accepted record</span><span><i class="growth10-calendar-dot growth10-calendar-dot-empty"></i>Website maintenance</span></div></div><div class="growth10-calendar-months">' + ''.join(months) + '</div></section>'


def refresh_current_copy_outputs(public, record, projection):
    """Refresh mutable current copy; never write an accepted record JSON or image."""
    if not record.get('copy_modified_at'):
        return
    reference = record['record_reference']
    for relative in ('verification-feed.json', 'api/verification-feed.json'):
        path = public / relative
        if not path.exists():
            continue
        feed = json.loads(path.read_text())
        for item in feed.get('items', []):
            if item.get('id') != reference:
                continue
            item.update(title='GROWTH10: Verified at checkout — ' + projection.date,
                        date_published=record['published_at'], date_modified=record['copy_modified_at'],
                        _observed_at=record['observed_at'], _observed_on=record['verification_date'],
                        _observed_timezone=record['public_date_convention'], content_text=projection.summary,
                        paymentAdjustmentLabel=record['payment_adjustment_label'],
                        productUrl=record['product_url'], displayedUsd=record['displayed_usd'],
                        displayedUsdIsCompletedCharge=False)
        path.write_text(json.dumps(feed, indent=2, ensure_ascii=False) + '\n')
    xml = public / 'feed.xml'
    if xml.exists():
        value = xml.read_text()
        def current_item(match):
            block = match[0]
            if '<guid>' + DOMAIN + record['record_url'] + '</guid>' not in block:
                return block
            published = datetime.fromisoformat(record['published_at'].replace('Z', '+00:00'))
            block = re.sub(r'<title>.*?</title>', '<title>' + escape('GROWTH10: Verified at checkout — ' + projection.date) + '</title>', block)
            block = re.sub(r'<pubDate>.*?</pubDate>', '<pubDate>' + published.strftime('%a, %d %b %Y %H:%M:%S GMT') + '</pubDate>', block)
            return re.sub(r'<description>.*?</description>', '<description>' + escape(projection.summary) + '</description>', block)
        xml.write_text(re.sub(r'<item>[\s\S]*?</item>', current_item, value))
    page = public / record['record_url'].lstrip('/') / 'index.html'
    canonical = DOMAIN + record['record_url']
    title = 'GROWTH10 checkout record — ' + projection.date
    schema = {'@context': 'https://schema.org', '@type': 'WebPage', 'url': canonical,
              'name': title, 'description': projection.summary, 'datePublished': record['published_at'],
              'dateModified': record['copy_modified_at'], 'temporalCoverage': record['verification_date']}
    page.write_text('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
                    '<title>' + escape(title) + '</title><meta name="description" content="' + escape(projection.summary, quote=True) + '">'
                    '<meta property="og:url" content="' + canonical + '"><link rel="canonical" href="' + canonical + '">'
                    '<script type="application/ld+json">' + encoded_json(schema) + '</script></head><body>'
                    '<p><a href="/">Home</a></p><h1>GROWTH10 — Verified at checkout.</h1><p>' + escape(projection.summary) + '</p>'
                    '<p><time datetime="' + record['observed_at'] + '">' + escape(projection.time) + '</time></p>'
                    '<p><a href="' + record['product_url'] + '">View product</a> · <a href="' + record['evidence_url'] + '">Original checkout evidence</a></p>'
                    '<img src="' + record['evidence_url'] + '" alt="GROWTH10 checkout evidence" style="max-width:100%;height:auto"></body></html>\n')


def project(public):
    record = json.loads((public / 'api/current-record.json').read_text())
    state = json.loads((public / 'owner-publication-state.json').read_text())
    if state['latest'] != record['record_reference'] or record['code'] != 'GROWTH10':
        raise ValueError('accepted_current_record_identity_mismatch')
    record = current_record_copy(record)
    projection = Projection(record)
    refresh_current_copy_outputs(public, record, projection)
    asset_mapping, outputs = current_runtime_asset(public, record)
    live_routes = set()
    for path in sorted(public.rglob('*.html')):
        relative = path.relative_to(public)
        if relative.parts[0] in HISTORICAL_DIRS or (relative.parts[0] == 'verification-archive' and str(relative) != 'verification-archive/index.html'):
            continue
        original = path.read_text()
        if not any(x in original for x in ['verification:current-record', 'current-verification-summary-title', 'current-record-refresh', 'verification-record-summary']):
            normalized = identity.normalize_page(original, str(relative))
            if normalized != original:
                outputs[path] = normalized
            continue
        if '</head>' not in original:
            raise ValueError('current_projection_head_missing:' + str(relative))
        head, body = original.split('</head>', 1)
        # Some retained supporting variants contain their current modules and
        # hydration inside head, with no body wrapper. Project exact modules
        # across the document without silently changing that architecture.
        html = projection.head(head) + '</head>' + body
        html = identity.normalize_page(projection.body(html, str(relative)), str(relative))
        html = projection.hydration(html)
        html = normalize_current_date_labels(html, str(relative), projection.time, record['observed_at'], projection.display_date)
        if str(relative) == 'index.html':
            html = refresh_home_history(html, public, record['record_reference'])
        def runtime_reference(m):
            return m[1] + asset_mapping.get(m[2], m[2]) + m[3]
        html = re.sub(r'((?:src|href)=")(/assets/index-(?:DZ4iYGW2|current-[a-f0-9]+)\.js)(")', runtime_reference, html)
        live_routes.add('/' if str(relative) == 'index.html' else '/' + str(relative.parent) + '/')
        html = normalize_current_modules(html, str(relative))
        html = trim_primary_customer_page(html, str(relative))
        if str(relative) == 'index.html' and hasattr(projection, 'blueprint_visual'):
            marker = r'<!--\s*GROWTH10_BLUEPRINT_START\s*-->[\s\S]*?<!--\s*GROWTH10_BLUEPRINT_END\s*-->'
            replacement = '<!-- GROWTH10_BLUEPRINT_START -->' + projection.blueprint_visual + projection.blueprint_cards + '<!-- GROWTH10_BLUEPRINT_END -->'
            html = re.sub(marker, replacement, html, count=1)
            html = re.sub(r'<!--\s*GROWTH10_CALENDAR_START\s*-->[\s\S]*?<!--\s*GROWTH10_CALENDAR_END\s*-->', '', html)
            html = html.replace('</main>', '<!-- GROWTH10_CALENDAR_START -->' + growth10_calendar_html(public) + '<!-- GROWTH10_CALENDAR_END --></main>', 1)
        if html != original:
            outputs[path] = html
    sitemap_path = public / 'sitemap.xml'
    if sitemap_path.exists():
        original = sitemap_path.read_text()
        def sitemap_url(m):
            block = m[0]
            loc = re.search(r'<loc>(.*?)</loc>', block)
            if loc and urljoin(DOMAIN + '/', loc[1]).removeprefix(DOMAIN).rstrip('/') + '/' in live_routes:
                block = re.sub(r'<lastmod>.*?</lastmod>', '<lastmod>' + record['published_at'][:10] + '</lastmod>', block)
            return block
        updated = re.sub(r'<url>[\s\S]*?</url>', sitemap_url, original)
        if updated != original:
            outputs[sitemap_path] = updated
    llms_path = public / 'llms.txt'
    if llms_path.exists():
        original = llms_path.read_text()
        current = ('\n## Current accepted checkout observation\n' + projection.summary + '\n'
                   'Record reference: ' + record['record_reference'] + '\n'
                   'Observed at: ' + record['observed_at'] + '\n'
                   'Published at: ' + record['published_at'] + '\n'
                   'Record: ' + urljoin(DOMAIN + '/', record['record_url']) + '\n'
                   'Evidence: ' + projection.evidence + '\n')
        updated = re.sub(r'\n## (?:Current accepted checkout observation|Latest checkout status)\n[\s\S]*?(?=\n## |\Z)', '', original).rstrip() + '\n' + current
        if updated != original:
            outputs[llms_path] = updated
    for path, text in outputs.items():
        path.write_text(text)
        print(path.relative_to(public))
    from public_status_policy import apply
    print(json.dumps(apply(public)))
    print(json.dumps({'currentRecord': record['record_reference'], 'observationType': record.get('observation_type', 'cart'), 'pagesCovered': len(live_routes), 'filesUpdated': len(outputs)}))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('public_directory', nargs='?', type=Path, default=Path(__file__).resolve().parents[1] / 'public')
    args = parser.parse_args()
    project(args.public_directory.resolve())
