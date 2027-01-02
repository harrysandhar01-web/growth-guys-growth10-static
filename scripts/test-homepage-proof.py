"""Verify the homepage proof and its guide links without changing records."""
import json
import re
import runpy
import sys
from pathlib import Path
from urllib.parse import urlsplit

DIR = Path(sys.argv[1] if len(sys.argv) > 1 else 'public')
Project = runpy.run_path(str(Path(__file__).with_name('project-current-checkout-copy.py')))['Projection']
record = json.loads((DIR / ('api/commercial-record.json' if (DIR / 'api/commercial-record.json').exists() else 'api/current-record.json')).read_text())
source_record = json.loads(Path('public/api/current-record.json').read_text())
home = (DIR / 'index.html').read_text()

status_path = DIR / 'checkout-status.json'
status = json.loads(status_path.read_text()) if status_path.exists() else None
if status and status.get('timestamp_precision') == 'date' and not status.get('observed_at'):
    from project_checkout_status import accepted_status
    assert accepted_status(DIR) == status
    assert status['record_reference'] in home and status['verification_date'] in home
    assert 'class="current-projection-card"' not in home
    assert 'Tesamorelin 10 mg' in home and 'GROWTH10: $9.00 CAD off (10%)' in home
    assert len(re.findall(r'<h1\b', home)) == 1
    assert (DIR / source_record['record_url'].lstrip('/') / 'record.json').is_file()
    assert (DIR / source_record['evidence_url'].lstrip('/')).is_file()
    for route in ('growth-guys-hgh-discount-code-growth10', 'growth-guys-discount-promo-coupon-evidence'):
        assert (DIR / 'guides' / route / 'index.html').read_text().count('<a href="/">main GROWTH10 promo code page</a>') == 1
    if len(sys.argv) > 2:
        deploy = Path(sys.argv[2])
        assert json.loads((deploy / 'api/current-record.json').read_text()) == status
        assert (deploy / source_record['evidence_url'].lstrip('/')).read_bytes() == (DIR / source_record['evidence_url'].lstrip('/')).read_bytes()
    print('GROWTH10 date-only current proof, separate coupon example, original history and guide links passed')
    sys.exit(0)


def section(html, marker):
    match = re.search(r'<section\b[^>]*' + marker + r'[^>]*>.*?</section>', html, re.S)
    assert match, marker
    html=re.sub(r'<!-- CHECKOUT_STATUS_START -->[\s\S]*?<!-- CHECKOUT_STATUS_END -->','',match[0].replace('dateTime=', 'datetime='))
    return re.sub(r'<!-- OWNER_CONFIRMATION_START -->[\s\S]*?<!-- OWNER_CONFIRMATION_END -->', '', html)


proof = section(home, 'id="current-record"')
assert 'GROWTH10:' in proof
assert record['observed_at'] in proof
assert record['record_url'] in proof and record['evidence_url'] in proof


def assert_touch_links(markup):
    for href in (record['record_url'], record['evidence_url']):
        anchor = re.search(r'<a\b(?=[^>]*\bhref="' + re.escape(href) + r'")[^>]*>', markup)
        assert anchor, href
        assert 'min-height:48px' in anchor[0], href
        assert 'display:inline-flex' in anchor[0], href


assert_touch_links(proof)
assert_touch_links(Project(source_record).summary_inner())
assert_touch_links(Project(source_record).home_answer())
assert (DIR / urlsplit(record['evidence_url']).path.strip('/')).is_file()
assert len(re.findall(r'<h1\b', home)) == 1
assert not re.search(r'10%\s*(?:</?[^>]*>\s*)*19%', home)
for route in ('growth-guys-hgh-discount-code-growth10', 'growth-guys-discount-promo-coupon-evidence'):
    guide = (DIR / 'guides' / route / 'index.html').read_text()
    assert guide.count('<a href="/">main GROWTH10 promo code page</a>') == 1, route
cart_marker = 'class="latest-cart-observation"'
cart = section(home, cart_marker) if cart_marker in home else None
if cart:
    assert home.index('id="current-record"') < home.index(cart_marker)
    assert 'this entry is not a checkout verification' in cart
history = re.search(r'<div class="g10-history">.*?</div>', home, re.S)
if history:
    for card in re.findall(r'<a\b[^>]*growth10-cart-[^>]*>.*?</a>', history[0], re.S):
        assert '<strong>GROWTH10 cart observation</strong>' in card
projected = home
for _ in range(2):
    projected = Project(source_record).body(projected, 'index.html')
    status_path = DIR / 'checkout-status.json'
    if status_path.exists() and json.loads(status_path.read_text()).get('timestamp_precision') == 'date':
        # The final projector labels retained commercial arithmetic as history.
        # Reapply that presentation after the legacy commercial-only projector,
        # rather than requiring the old current-date contradiction to survive.
        from project_checkout_status import current_body
        status = json.loads(status_path.read_text())
        from datetime import date
        verified = date.fromisoformat(status['verification_date'])
        projected = current_body(projected, status, f'{verified:%B} {verified.day}, {verified.year}')
    assert section(projected, 'id="current-record"') == proof
    if cart:
        assert section(projected, cart_marker) == cart
next_record = {**source_record, 'observed_at': '2027-01-02T17:45:00Z', 'subtotal_cad': '120.00', 'discount_cad': '12.00'}
projected = Project(next_record).body(projected, 'index.html')
assert 'January 2, 2027' in section(projected, 'id="current-record"')
assert 'Discount: CAD 12.00 (10%)' in section(projected, 'id="current-record"')
cart_fixture = {**source_record, 'observation_type': 'cart', 'scope': 'Cart observation only'}
assert 'Last verified at checkout' not in Project(cart_fixture).home_answer()
if len(sys.argv) > 2:
    deploy = Path(sys.argv[2])
    deployed = (deploy / 'index.html').read_text()
    assert section(deployed, 'id="current-record"') == proof
    if cart:
        assert section(deployed, cart_marker) == cart
    assert (deploy / urlsplit(record['evidence_url']).path.strip('/')).is_file()
    for route in ('growth-guys-hgh-discount-code-growth10', 'growth-guys-discount-promo-coupon-evidence'):
        delivered_guide = (deploy / 'guides' / route / 'index.html').read_text()
        assert delivered_guide.count('<a href="/">main GROWTH10 promo code page</a>') == 1, route
print('Growth10 homepage proof, projection rollover, and both guide links passed')
