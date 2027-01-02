"""Regression for stale explicit current-date labels; no merchant access or publication."""
from pathlib import Path
import importlib.util
import json
import re
import unittest

SCRIPT = Path(__file__).with_name('project-current-checkout-copy.py')
spec = importlib.util.spec_from_file_location('growth_current_dates', SCRIPT)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
RECORD = json.loads((SCRIPT.parents[1] / 'public/api/current-record.json').read_text())
LABEL = module.Projection(RECORD).time
OLD = 'October 13, 2026 at 11:07 a.m. EDT'
TITLE_OLD = 'December 7, 2026 at 12:28 p.m. EST'


class CurrentDateTests(unittest.TestCase):
    def test_hub_labels_only_and_idempotence(self):
        html = ('<head><title>Guides</title></head><body>'
                '<p class="mt-4 text-sm text-white/90">Current documented record: ' + OLD + '</p>'
                '<article>Historical record: ' + OLD + '</article>'
                '<section class="historical-record-refresh"><p>Observed ' + OLD + '</p></section>'
                '<time datetime="2026-10-13T15:07:00Z">' + OLD + '</time></body>')
        expected = html.replace('Current documented record: ' + OLD, 'Current documented record: ' + LABEL)
        for route in ['guides/index.html', 'editorials/index.html']:
            result = module.normalize_current_date_labels(html, route, LABEL)
            self.assertEqual(result, expected)
            self.assertEqual(module.normalize_current_date_labels(result, route, LABEL), result)
        self.assertEqual(module.normalize_current_date_labels(html, 'guides/historical-article/index.html', LABEL), html)

    def test_hub_time_element_is_current_not_historical(self):
        for attribute in ['datetime', 'dateTime']:
            current = ('<p class="mt-4">Current documented record:<!-- --> <time class="font-semibold" '
                       + attribute + '="2026-10-13T15:07:17.000Z">' + OLD + '</time></p>')
            history = '<article><time datetime="2026-10-13T15:07:17.000Z">' + OLD + '</time></article>'
            expected = current.replace(attribute + '="2026-10-13T15:07:17.000Z"',
                                       'datetime="' + RECORD['observed_at'] + '"').replace(OLD, LABEL) + history
            for route in ['guides/index.html', 'editorials/index.html']:
                result = module.normalize_current_date_labels(current + history, route, LABEL, RECORD['observed_at'])
                self.assertEqual(result, expected)
                self.assertEqual(module.normalize_current_date_labels(result, route, LABEL, RECORD['observed_at']), result)

    def test_current_titles_and_social_titles_only(self):
        title = 'GROWTH10 Verification Archive | Current record: ' + TITLE_OLD
        html = ('<title>' + title + '</title><meta property="og:title" content="' + title + '">'
                '<meta name="twitter:title" content="' + title + '">'
                '<p>Historical record: ' + TITLE_OLD + '</p>')
        expected = html.replace('Current record: ' + TITLE_OLD, 'Current record: ' + LABEL)
        self.assertEqual(module.normalize_current_date_labels(html, 'verification-archive/index.html', LABEL), expected)
        for route in ['owner-records/accepted-record/index.html', 'observations/original/index.html',
                      'evidence/original/index.html', 'verification-archive/accepted-record/index.html']:
            self.assertEqual(module.normalize_current_date_labels(html, route, LABEL), html)

    def test_projection_head_retains_consistent_current_name(self):
        title = 'How We Verify GROWTH10 | Current record: ' + TITLE_OLD
        original = ('<head><title>' + title + '</title>'
                    '<link rel="canonical" href="https://growthguysgrowth10.ca/how-we-verify/">'
                    '<meta property="og:title" content="' + title + '">'
                    '<script type="application/ld+json">' + json.dumps({'@type':'WebPage','name':title,
                      'datePublished':'2026-10-13T15:07:00Z'}) + '</script>')
        result = module.Projection(RECORD).head(original)
        self.assertNotIn('Current record: ' + TITLE_OLD, result)
        self.assertIn('Current record: ' + LABEL, result)
        data = json.loads(re.search(r'<script[^>]*>(.*?)</script>', result)[1])
        self.assertEqual(data['name'], title.replace(TITLE_OLD, LABEL))
        self.assertEqual(data['datePublished'], '2026-10-13T15:07:00Z')
        self.assertEqual(data['dateModified'], RECORD['published_at'])


if __name__ == '__main__':
    unittest.main()
