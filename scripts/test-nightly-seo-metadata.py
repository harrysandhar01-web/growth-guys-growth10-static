"""Offline tests for the scoped technical SEO recovery. No remote calls or deployment."""
from pathlib import Path
import hashlib
import importlib.util
import json
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('nightly_seo', ROOT / 'scripts/repair-nightly-seo-metadata.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
RELATIVES = module.MAIN + ['owner-records/' + key + '/index.html' for key in module.RECORDS]


def hashes(public):
    return {str(p.relative_to(public)): hashlib.sha256(p.read_bytes()).hexdigest() for p in public.rglob('*') if p.is_file()}


class MetadataTests(unittest.TestCase):
    def test_supported_routes_idempotent_and_body_preserved(self):
        for relative in RELATIVES:
            with self.subTest(relative=relative):
                original = (ROOT / 'public' / relative).read_text()
                repaired = module.repair_html(original, relative)
                self.assertEqual(module.repair_html(repaired, relative), repaired)
                self.assertEqual(original.split('</head>', 1)[1], repaired.split('</head>', 1)[1])
                self.assertEqual(re.findall(r'<title.*?</title>', original), re.findall(r'<title.*?</title>', repaired))
                for tag in re.findall(r'<script\b[^>]*>[\s\S]*?</script>', original):
                    self.assertIn(tag, repaired)
                for tag in re.findall(r'<link\b[^>]*>', original):
                    self.assertIn(tag, repaired)

    def test_missing_record_gets_no_new_checkout_claim_or_dates(self):
        for key in module.RECORDS:
            relative = 'owner-records/' + key + '/index.html'
            html = '<html><head><title>Dated GROWTH10 record</title><link rel="canonical" href="' + module.ORIGIN + '/' + relative.removesuffix('index.html') + '"></head><body><h1>Existing record</h1></body></html>'
            repaired = module.repair_html(html, relative)
            self.assertIn('name="description"', repaired)
            self.assertIn('property="og:url"', repaired)
            schemas = re.findall(r'<script type="application/ld\+json">(.*?)</script>', repaired)
            self.assertEqual(len(schemas), 1)
            schema = json.loads(schemas[0])
            self.assertEqual(schema['@type'], 'WebPage')
            self.assertEqual(set(schema), {'@context','@type','@id','url','name','description','inLanguage'})
            self.assertEqual(schema['name'], 'Dated GROWTH10 record')
            self.assertNotIn('ClaimReview', repaired)
            self.assertNotIn('AggregateRating', repaired)
            self.assertNotIn('dateModified', repaired)

    def test_rejects_identity_drift_and_protected_routes(self):
        html = (ROOT / 'public/index.html').read_text()
        with self.assertRaises(ValueError):
            module.repair_html(html.replace('href="https://growthguysgrowth10.ca/"', 'href="https://example.invalid/"'), 'index.html')
        for relative in ['api/current-record.json', 'evidence/original/index.html', 'guides/historical/index.html']:
            with self.assertRaises(ValueError):
                module.repair_html(html, relative)

    def test_tree_preserves_all_other_files_and_build_keeps_metadata(self):
        with tempfile.TemporaryDirectory() as temporary:
            public = Path(temporary) / 'public'
            shutil.copytree(ROOT / 'public', public)
            before = hashes(public)
            module.repair_tree(public)
            after = hashes(public)
            self.assertEqual(set(before), set(after))
            self.assertTrue({r for r in before if before[r] != after[r]} <= set(RELATIVES))
            self.assertEqual(module.repair_tree(public), [])
            output = Path(temporary) / 'pages'
            subprocess.run(['node', str(ROOT / 'scripts/prepare-pages-tree.mjs'), str(public), str(output)], cwd=ROOT, check=True, capture_output=True)
            self.assertEqual(hashes(public), after)
            for relative in RELATIVES:
                html = (output / relative).read_text()
                self.assertIn('property="og:image"', html)
                if relative.startswith('owner-records/'):
                    self.assertIn('property="og:title"', html)
                    schemas = [json.loads(raw) for raw in re.findall(r'<script type="application/ld\+json">(.*?)</script>', html)]
                    self.assertTrue(any(s.get('@type') == 'WebPage' for s in schemas))


if __name__ == '__main__':
    unittest.main(verbosity=2)
