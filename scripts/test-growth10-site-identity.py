"""Offline factual-identity and preservation regressions; never a live acceptance test."""
from pathlib import Path
import hashlib
import json
import re
import runpy
import unittest

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / 'public'
MODULE = runpy.run_path(str(ROOT / 'scripts/project-current-checkout-copy.py'))
IDENTITY = runpy.run_path(str(ROOT / 'scripts/growth10-site-identity.py'))
RECORD = json.loads((PUBLIC / 'api/current-record.json').read_text())
ORIGIN = 'https://growthguysgrowth10.ca'
ROUTES = ['index.html', 'growth10/index.html', 'about/index.html', 'how-we-verify/index.html']


def nodes(html):
    for match in re.finditer(r'<script[^>]*type="application/ld\+json"[^>]*>(.*?)</script>', html, re.S):
        data = json.loads(match[1])
        yield from data.get('@graph', [data])


class IdentityTests(unittest.TestCase):
    def test_exact_code_and_site_have_crawlable_factual_answer_and_real_record_link(self):
        for relative in ['index.html', 'about/index.html', 'how-we-verify/index.html']:
            html = (PUBLIC / relative).read_text()
            copy = re.search(r'<section class="site-identity"[^>]*>.*?</section>', html, re.S)[0]
            for value in ['GrowthGuysGrowth10.ca documents GROWTH10', 'not the Growth Guys storefront',
                          'common ownership', 'affiliate compensation', '/about/', '/how-we-verify/', RECORD['record_url']]:
                self.assertIn(value, copy)
            self.assertNotIn('exclusive', copy.lower())
            self.assertNotIn('Google', copy)

    def test_page_website_publisher_ids_and_subject_are_consistent(self):
        for relative in ROUTES:
            html = (PUBLIC / relative).read_text()
            canonical = re.search(r'<link[^>]*rel="canonical"[^>]*href="([^"]+)"', html)[1]
            types = {node['@type']: node for node in nodes(html) if node.get('@type') in {'WebPage', 'WebSite', 'Organization'}}
            self.assertEqual(types['WebSite']['@id'], ORIGIN + '/#website')
            self.assertEqual(types['Organization']['@id'], ORIGIN + '/#publisher')
            self.assertEqual(types['WebPage']['@id'], canonical + '#webpage')
            self.assertEqual(types['WebPage']['publisher'], {'@id': ORIGIN + '/#publisher'})
            self.assertEqual(types['WebPage']['isPartOf'], {'@id': ORIGIN + '/#website'})
            self.assertEqual(types['WebPage']['about']['name'], 'GROWTH10')
            self.assertEqual(types['WebSite']['about']['@id'], ORIGIN + '/#growth10-code')
            self.assertEqual(len([n for n in nodes(html) if n.get('@type') == 'Organization']), 1)
            self.assertNotIn('sameAs', types['Organization'])
            self.assertNotIn('Review', types)

    def test_methodology_and_identity_pages_allow_indexing_and_snippets(self):
        for relative in ROUTES:
            html = (PUBLIC / relative).read_text()
            robots = re.search(r'<meta[^>]*name="robots"[^>]*content="([^"]+)"', html)[1]
            self.assertNotRegex(robots, r'noindex|nosnippet|max-snippet:0')
            self.assertIn('index, follow', robots)
            self.assertNotIn('data-nosnippet', html)
            self.assertEqual(len(re.findall(r'<h1\b', html)), 1)
        robots = (PUBLIC / 'robots.txt').read_text()
        self.assertIn('Sitemap: ' + ORIGIN + '/sitemap.xml', robots)
        self.assertNotIn('Disallow: /', robots)

    def test_primary_promo_intent_and_useful_satellite_remain_distinct(self):
        home = (PUBLIC / 'index.html').read_text()
        evidence = (PUBLIC / 'growth10/index.html').read_text()
        self.assertIn('Growth Guys Promo Code GROWTH10 | Dated Checkout Evidence', home)
        self.assertIn('GROWTH10 Current Checkout Evidence | Dated Record', evidence)
        self.assertNotIn('verified daily', home.lower())
        projected = MODULE['Projection'](RECORD).body(home, 'index.html')
        self.assertNotIn('verified daily', projected.lower())
        self.assertIn(RECORD['record_url'], projected)

    def test_confirmed_broken_guide_links_have_real_relevant_targets(self):
        pairs = [('growth-guys-growth10-promo-code-savings', 'verification-history-reading'),
                 ('growth10-promo-code-shopping-checklist', 'growth-guys-growth10-promo-code-savings')]
        for source, target in pairs:
            html = (PUBLIC / 'guides' / source / 'index.html').read_text()
            self.assertIn('href="/guides/' + target + '/"', html)
            self.assertTrue((PUBLIC / 'guides' / target / 'index.html').is_file())
        self.assertNotIn('/guides/growth10-promo-code-savings/', (PUBLIC / 'guides/growth10-promo-code-shopping-checklist/index.html').read_text())

    def test_normalization_is_idempotent_and_preserves_genuine_date(self):
        original = {'@context': 'https://schema.org', '@graph': [
            {'@type': 'WebPage', 'dateModified': RECORD['published_at'], 'datePublished': '2026-10-13T15:07:00Z'},
            {'@type': 'Organization', 'sameAs': ['https://www.instagram.com/growthguysca/']} ]}
        head = '<script type="application/ld+json">' + json.dumps(original) + '</script>'
        result = IDENTITY['normalize_identity'](head, ORIGIN + '/how-we-verify/', 'How we verify GROWTH10')
        self.assertEqual(IDENTITY['normalize_identity'](result, ORIGIN + '/how-we-verify/', 'How we verify GROWTH10'), result)
        page = next(n for n in nodes(result) if n['@type'] == 'WebPage')
        self.assertEqual(page['dateModified'], RECORD['published_at'])
        self.assertEqual(page['datePublished'], '2026-10-13T15:07:00Z')
        self.assertNotIn('sameAs', result)

    def test_future_projection_preserves_historical_spans_and_updates_only_current_link(self):
        home = (PUBLIC / 'index.html').read_text()
        _, protected = MODULE['mask'](home)
        future = {**RECORD, 'record_reference': 'growth10-checkout-future-fixture',
                  'record_url': '/owner-records/growth10-checkout-future-fixture/',
                  'observed_at': '2026-12-17T04:01:00Z', 'observed_timezone': 'America/Vancouver'}
        result = MODULE['Projection'](future).body(home, 'index.html')
        for span in protected.values():
            self.assertIn(span, result)
        copy = re.search(r'<section class="site-identity"[^>]*>.*?</section>', result, re.S)[0]
        self.assertIn(future['record_url'], copy)
        self.assertNotIn(RECORD['record_url'], copy)
        self.assertEqual(MODULE['Projection'](future).date, 'December 16, 2026')
        self.assertEqual(hashlib.sha256((PUBLIC / 'api/current-record.json').read_bytes()).hexdigest(),
                         '2b0e8d179391d2b683bd5368d0f75e48a28a08744fd3c2ac0488aa3c7c3f9bbb')


if __name__ == '__main__':
    unittest.main()
