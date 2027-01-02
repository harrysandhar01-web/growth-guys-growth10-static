#!/usr/bin/env python3
"""Read-only regression checks for the original GROWTH10 editorial page."""
from html.parser import HTMLParser
from pathlib import Path
import datetime
import json
import sys
import unittest
import importlib.util
import xml.etree.ElementTree as ET

ROOT = Path(sys.argv.pop(1)) if len(sys.argv) > 1 else Path('public')
ROUTE = '/guides/growth10-minimum-spend-message/'
CANONICAL = 'https://growthguysgrowth10.ca' + ROUTE
TITLE = 'GROWTH10 Minimum Spend: Read the Checkout Message'
H1 = 'GROWTH10 minimum-spend messages: what to check before changing your cart'

class Page(HTMLParser):
    def __init__(self, text):
        super().__init__()
        self.metas, self.canonicals, self.links, self.h1, self.schemas = {}, [], [], [], []
        self.title = ''
        self.active = None
        self.schema_buffer = ''
        self.time = None
        self.feed(text)
    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == 'meta': self.metas[a.get('name') or a.get('property')] = a.get('content')
        if tag == 'link' and a.get('rel') == 'canonical': self.canonicals.append(a.get('href'))
        if tag == 'a' and a.get('href'): self.links.append(a['href'])
        if tag in ('h1', 'title'): self.active = tag
        if tag == 'h1': self.h1.append('')
        if tag == 'script' and a.get('type') == 'application/ld+json': self.active = 'schema'; self.schema_buffer = ''
        if tag == 'time': self.time = a.get('datetime')
    def handle_data(self, data):
        if self.active == 'title': self.title += data
        elif self.active == 'h1': self.h1[-1] += data
        elif self.active == 'schema': self.schema_buffer += data
    def handle_endtag(self, tag):
        if tag == 'script' and self.active == 'schema': self.schemas.append(json.loads(self.schema_buffer)); self.active = None
        elif tag in ('h1', 'title'): self.active = None

TEXT = (ROOT / ROUTE.lstrip('/') / 'index.html').read_text()
PAGE = Page(TEXT)

class GuideTests(unittest.TestCase):
    def test_original_crawlable_article(self):
        self.assertEqual(PAGE.h1, [H1])
        self.assertEqual(PAGE.title, TITLE)
        self.assertIn('GROWTH10’s merchant-wide minimum-spend terms are unknown.', TEXT)
        self.assertIn('These are illustrative message types, not reported GROWTH10 checkout results.', TEXT)
        self.assertNotIn('growthguysvip10', TEXT)
    def test_metadata_and_canonical(self):
        self.assertEqual(PAGE.canonicals, [CANONICAL])
        self.assertGreater(len(PAGE.metas['description']), 90)
        self.assertEqual(PAGE.metas['og:url'], CANONICAL)
        self.assertEqual(PAGE.metas['og:type'], 'article')
        self.assertEqual(PAGE.metas['twitter:card'], 'summary')
        self.assertEqual(PAGE.metas['robots'], 'index,follow')
    def test_article_schema_and_editorial_date(self):
        self.assertEqual(len(PAGE.schemas), 1)
        s = PAGE.schemas[0]
        self.assertEqual(s['@type'], 'Article')
        self.assertEqual(s['url'], CANONICAL)
        self.assertEqual(s['headline'], TITLE)
        self.assertEqual(s['inLanguage'], 'en-CA')
        self.assertEqual(s['datePublished'], PAGE.time)
        self.assertEqual(s['dateModified'], PAGE.time)
        d = datetime.datetime.fromisoformat(PAGE.time.replace('Z', '+00:00'))
        self.assertEqual(d.astimezone(datetime.timezone(datetime.timedelta(hours=-7))).date().isoformat(), '2026-12-17')
    def test_real_deployment_metadata_normalizer_preserves_editorial(self):
        spec = importlib.util.spec_from_file_location('guide_site_identity', Path(__file__).with_name('growth10-site-identity.py'))
        identity = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(identity)
        normalized = identity.normalize_page(TEXT, ROUTE.lstrip('/') + 'index.html')
        page = Page(normalized)
        self.assertEqual(page.title, TITLE)
        self.assertEqual(page.metas['description'], PAGE.metas['description'])
        self.assertEqual(page.metas['og:title'], TITLE)
        self.assertEqual(page.metas['twitter:title'], TITLE)
        self.assertEqual(page.schemas[0]['headline'], TITLE)
        self.assertEqual(page.schemas[0]['datePublished'], PAGE.time)
        self.assertEqual(page.schemas[0]['dateModified'], PAGE.time)
        self.assertEqual(identity.normalize_page(normalized, ROUTE.lstrip('/') + 'index.html'), normalized)
    def test_internal_links_resolve(self):
        self.assertGreaterEqual(len(PAGE.links), 10)
        for link in PAGE.links:
            self.assertTrue(link.startswith('/') and not link.startswith('//'), link)
            p = ROOT / link.lstrip('/')
            self.assertTrue(p.is_file() or (p / 'index.html').is_file(), link)
    def test_hubs_link_to_original_guide(self):
        for rel in ['index.html', 'guides/index.html', 'editorials/index.html']:
            t = (ROOT / rel).read_text()
            self.assertEqual(t.count('GROWTH10_MINIMUM_GUIDE_START'), 1)
            self.assertIn('href="' + ROUTE + '"', t)
    def test_route_and_sitemap(self):
        route_map = json.loads((ROOT / 'static-route-map.json').read_text())
        self.assertEqual(route_map[ROUTE], ROUTE + 'index.html')
        tree = ET.parse(ROOT / 'sitemap.xml')
        ns = {'s': 'http://www.sitemaps.org/schemas/sitemap/0.9'}
        urls = [u for u in tree.findall('s:url', ns) if u.findtext('s:loc', namespaces=ns) == CANONICAL]
        self.assertEqual(len(urls), 1)
        committed=json.loads((Path(__file__).resolve().parents[1]/'operations/seo/page-modification-dates.json').read_text()).get('pages',{}).get('/guides/growth10-minimum-spend-message/',PAGE.time)
        self.assertEqual(urls[0].findtext('s:lastmod', namespaces=ns), committed)
    def test_editorial_ledger_is_separate(self):
        ledger = json.loads((ROOT / 'editorial-publications.json').read_text())
        entries = [e for e in ledger['publications'] if e.get('route') == ROUTE]
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]['publishedAt'], PAGE.time)
        self.assertTrue(entries[0]['verificationArtifactsPreserved'])
        current = json.loads((ROOT / 'api/current-record.json').read_text())
        self.assertEqual(current['code'], 'GROWTH10')
        self.assertNotIn(ROUTE, json.dumps(current))
    def test_reading_method_not_merchant_offer(self):
        self.assertIn('Research use only. Not for human consumption.', TEXT)
        self.assertIn('does not create a new checkout verification', TEXT)
        self.assertNotIn('EDITORIAL METADATA', TEXT)
        self.assertNotIn('<script src=', TEXT)

if __name__ == '__main__':
    unittest.main()
