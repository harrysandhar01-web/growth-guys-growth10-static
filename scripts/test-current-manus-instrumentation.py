#!/usr/bin/env python3
"""Network-free exact original instrumentation regressions, never production proof."""

import hashlib
import importlib.util
import json
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime, format_datetime
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

REPO = Path(__file__).resolve().parent.parent
SCRIPT = REPO / 'scripts/remove-current-manus-instrumentation.py'
spec = importlib.util.spec_from_file_location('instrumentation', SCRIPT)
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)
# Retained exact original fixture works after source cleanup in fresh checkouts.
BLOCK = (REPO / 'scripts/fixtures/manus-runtime-original.html').read_bytes().removesuffix(b'\n')
APP = b'const state=window.__RQ_STATE__; /* independent actual application fixture */\n'
APP_URL = '/assets/index-current-' + helper.sha256(APP)[:16] + '.js'
CSS_URL = '/assets/current.css'
HEAD = (f'<script type="module" src="{APP_URL}"></script><link rel="stylesheet" href="{CSS_URL}">'.encode()
        + b'<script>window.__RQ_STATE__={"original":"GROWTH10", "observed_at":"2026-12-04"};</script>'
        + b'<script type="application/ld+json">{"@type":"WebPage","dateModified":"2026-12-04"}</script>')
TAIL = (b'\r\n<p>GROWTH10 Verified at checkout 2026-12-04 CAD 42.00</p>'
        b'<a href="/original-record/">Original evidence</a><button>Copy GROWTH10</button>'
        b'<script id="other-runtime">window.__MANUS_HOST_DEV__=false;</script>'
        b'<script src="https://manus-analytics.com/umami"></script>\r\n\xc3\xa9\xff')


def hashes(root):
    return {p.relative_to(root).as_posix(): helper.sha256(p.read_bytes())
            for p in root.rglob('*') if p.is_file()}


def prepared_hashes(case, root, started, finished):
    """Normalize only validated build-clock fields; retain all other bytes."""
    result = hashes(root)
    raw = (root / 'deployment-manifest.json').read_bytes()
    manifest = json.loads(raw)
    built = manifest['generatedAt']
    case.assertRegex(built, r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3,6}Z$')
    instant = datetime.fromisoformat(built.replace('Z', '+00:00'))
    case.assertLessEqual(started, instant)
    case.assertLessEqual(instant, finished)
    case.assertEqual(manifest['canonicalSnapshot']['generatedAt'], built)

    def normalize(match):
        case.assertEqual(match[2].decode(), built)
        return match[1] + b'"BUILD_TIME"'

    normalized, count = re.subn(rb'("generatedAt"\s*:\s*)"([^"]+)"', normalize, raw)
    case.assertEqual(count, 2)
    result['deployment-manifest.json'] = helper.sha256(normalized)
    feed = (root / 'feed.xml').read_bytes()
    dates = list(re.finditer(rb'<lastBuildDate>([^<]+)</lastBuildDate>', feed))
    case.assertEqual(len(dates), 1)
    case.assertEqual(parsedate_to_datetime(dates[0][1].decode()), instant.replace(microsecond=0))
    result['feed.xml'] = helper.sha256(feed.replace(dates[0][0], b'<lastBuildDate>BUILD_TIME</lastBuildDate>', 1))
    return result


def fixture(root, block=BLOCK):
    public = root / 'public'
    for relative in helper.CURRENT_ROUTES:
        file = public / relative
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(b'\xef\xbb\xbf<!doctype html>\r\n' + HEAD + b'\r\n  ' + block + TAIL)
    for url, raw in [(APP_URL, APP), (CSS_URL, b'button{min-height:44px}/* original styles */\r\n')]:
        file = public / url[1:]
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(raw)
    for relative in ['public/contact/index.html', 'public/verification-archive/original/index.html',
                     'public/owner-records/original/index.html', 'public/evidence/original.html',
                     'evidence/original.html', 'source-inventory/original.html']:
        file = root / relative
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(HEAD + BLOCK + TAIL)
    return public


class InstrumentationTests(unittest.TestCase):
    def assert_refused_without_writes(self, root, public, error=(OSError, ValueError)):
        before = hashes(root)
        with self.assertRaises(error):
            helper.cleanup(public)
        self.assertEqual(hashes(root), before)

    def test_exact_original_fixture_complete_hash_inner_size_and_identity(self):
        self.assertEqual(len(BLOCK), 367152)
        self.assertEqual(helper.sha256(BLOCK), helper.ORIGINAL_BLOCK_SHA256)
        inner = BLOCK.split(b'>', 1)[1].removesuffix(b'</script>')
        self.assertEqual(len(inner), 367116)
        self.assertTrue(inner.startswith(b'window.__MANUS_HOST_DEV__ = false;'))

    def test_four_routes_exact_bytes_only_noncurrent_assets_labels_links_dates_codes_retained(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            public = fixture(root)
            before = hashes(root)
            originals = {route: (public / route).read_bytes() for route in helper.CURRENT_ROUTES}
            receipt = helper.cleanup(public)
            after = hashes(root)
            self.assertEqual(set(before), set(after))
            self.assertEqual({p for p in before if before[p] != after[p]}, {'public/' + p for p in helper.CURRENT_ROUTES})
            self.assertEqual(receipt['removed_blocks'], 4)
            self.assertEqual(receipt['removed_bytes'], 4 * 367152)
            for route, raw in originals.items():
                cleaned = (public / route).read_bytes()
                self.assertEqual(cleaned, raw.replace(BLOCK, b'', 1))
                self.assertIn(HEAD, cleaned)  # app module, original RQ data and JSON-LD
                self.assertIn(TAIL, cleaned)  # labels, links, code, date and OTHER scripts
            self.assertEqual({r['removed_bytes'] for r in receipt['files']}, {367152})
            self.assertEqual(helper.cleanup(public)['removed_blocks'], 0)
            self.assertEqual(hashes(root), after)

    def test_clean_source_idempotent_dry_run_cli(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            public = fixture(root)
            before = hashes(root)
            command = [sys.executable, '-B', str(SCRIPT), '--public-dir', str(public)]
            run = subprocess.run(command + ['--dry-run'], capture_output=True, text=True, check=True)
            self.assertEqual(json.loads(run.stdout)['removed_blocks'], 4)
            self.assertEqual(hashes(root), before)
            subprocess.run(command, capture_output=True, text=True, check=True)
            clean = hashes(root)
            run = subprocess.run(command, capture_output=True, text=True, check=True)
            self.assertEqual(json.loads(run.stdout)['removed_blocks'], 0)
            self.assertEqual(hashes(root), clean)

    def test_exact_id_only_comments_inline_text_other_ids_remain(self):
        retained = (b'<!-- ' + BLOCK + b' -->' + b'<script>const tag="<script id=\'manus-runtime\'>not an element";</script>'
                    + b'<script id="manus-runtime-other">unused-looking</script>')
        raw = retained + BLOCK + b'\r\n'
        self.assertEqual(helper.strip_instrumentation(raw), (retained + b'\r\n', 1))
        self.assertEqual(helper.strip_instrumentation(retained), (retained, 0))

    def test_hash_drift_or_duplicate_or_incomplete_fails_before_any_write(self):
        mutations = [BLOCK.replace(b'false', b'true ', 1), BLOCK.replace(b'id="', b"id='", 1),
                     BLOCK + BLOCK, BLOCK.removesuffix(b'</script>'), b'<script id="manus-runtime"/>']
        for mutation in mutations:
            with self.subTest(prefix=mutation[:70]), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                public = fixture(root)
                last = public / helper.CURRENT_ROUTES[-1]
                last.write_bytes(HEAD + mutation + TAIL)
                self.assert_refused_without_writes(root, public)

    def test_missing_each_target_or_asset_fails_before_any_write(self):
        for relative in [*helper.CURRENT_ROUTES, APP_URL[1:], CSS_URL[1:]]:
            with self.subTest(path=relative), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                public = fixture(root)
                (public / relative).unlink()
                self.assert_refused_without_writes(root, public)

    def test_symlink_each_target_asset_directory_and_public_refused(self):
        for relative in [*helper.CURRENT_ROUTES, APP_URL[1:], CSS_URL[1:], 'about', 'assets', '.']:
            with self.subTest(path=relative), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                public = fixture(root)
                target = public / relative
                outside = root / 'outside'
                target.rename(outside)
                target.symlink_to(outside, target_is_directory=outside.is_dir())
                self.assert_refused_without_writes(root, public)

    def test_app_hash_drift_or_instrumentation_dependency_refused(self):
        for app in [APP + b'// drift', APP + b'window.__MANUS_HOST_DEV__', b'no hydration']:
            with self.subTest(app=app), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                public = fixture(root)
                (public / APP_URL[1:]).write_bytes(app)
                self.assert_refused_without_writes(root, public)

    def test_content_addressed_future_app_dependency_is_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            public = fixture(root)
            app = APP + b'window.__MANUS_HOST_DEV__'
            url = '/assets/index-current-' + helper.sha256(app)[:16] + '.js'
            (public / url[1:]).write_bytes(app)
            for route in helper.CURRENT_ROUTES:
                file = public / route
                file.write_bytes(file.read_bytes().replace(APP_URL.encode(), url.encode()))
            self.assert_refused_without_writes(root, public)

    def test_nested_local_font_stylesheet_preserved_and_unsafe_paths_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            public = fixture(root)
            font = public / 'fonts/current/fonts.css'
            font.parent.mkdir(parents=True)
            font.write_bytes(b'@font-face{font-family:Original;src:url(original.woff2)}')
            for route in helper.CURRENT_ROUTES:
                file = public / route
                file.write_bytes(file.read_bytes() + b'<link rel="stylesheet" href="/fonts/current/fonts.css">')
            before = font.read_bytes()
            receipt = helper.cleanup(public)
            self.assertEqual(receipt['removed_blocks'], 4)
            self.assertEqual(font.read_bytes(), before)
            self.assertIn('/fonts/current/fonts.css', receipt['retained_assets'])
            for url in ['/assets/../outside.css', '//evil.invalid/a.css', '/assets/%2e%2e/a.css',
                        '/assets/current.css?x=1', '/assets//current.css', '/assets/./current.css']:
                with self.subTest(url=url), self.assertRaises(ValueError):
                    helper.local_asset(public, url)

    def test_missing_or_duplicate_app_and_hydration_refused(self):
        for original, replacement in [(APP_URL.encode(), b'/assets/missing.js'),
                                      (b'type="module"', b'type="text/javascript"'),
                                      (b'window.__RQ_STATE__=', b'window.other='),
                                      (HEAD, HEAD + HEAD)]:
            with self.subTest(original=original[:40]), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                public = fixture(root)
                last = public / helper.CURRENT_ROUTES[-1]
                last.write_bytes(last.read_bytes().replace(original, replacement))
                self.assert_refused_without_writes(root, public)

    def test_actual_module_hydration_jsonld_and_outside_script_bytes_untouched(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            public = root / 'public'
            shutil.copytree(REPO / 'public', public)
            before = hashes(public)
            originals = {p: (public / p).read_bytes() for p in helper.CURRENT_ROUTES}
            helper.cleanup(public)
            after = hashes(public)
            for relative, original in originals.items():
                expected, _ = helper.strip_instrumentation(original)
                self.assertEqual((public / relative).read_bytes(), expected)
                for script in re.findall(rb'<script\b[^>]*>[\s\S]*?</script>', original):
                    if script != BLOCK:
                        self.assertIn(script, expected)
            for relative in before:
                if relative not in helper.CURRENT_ROUTES:
                    self.assertEqual(before[relative], after[relative], relative)

    def test_original_source_preparation_regenerates_clean_output_without_source_mutation(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'source'
            shutil.copytree(REPO / 'public', source)
            for relative in helper.CURRENT_ROUTES:
                file = source / relative
                clean, _ = helper.strip_instrumentation(file.read_bytes())
                file.write_bytes(clean.replace(b'</head>', BLOCK + b'</head>', 1))
            before = hashes(source)
            prepared = root / 'prepared'
            command = ['node', str(REPO / 'scripts/prepare-pages-tree.mjs'), str(source), str(prepared)]
            started = datetime.now(timezone.utc)
            first = subprocess.run(command, cwd=REPO, capture_output=True, text=True)
            finished = datetime.now(timezone.utc)
            self.assertEqual(first.returncode, 0, first.stderr)
            self.assertEqual(hashes(source), before)
            for relative in helper.CURRENT_ROUTES:
                raw = (prepared / relative).read_bytes()
                self.assertEqual(helper.strip_instrumentation(raw), (raw, 0))
                self.assertIn(b'window.__RQ_STATE__', raw)
                self.assertIn(b'application/ld+json', raw)
            first_hashes = prepared_hashes(self, prepared, started, finished)
            started = datetime.now(timezone.utc)
            second = subprocess.run(command, cwd=REPO, capture_output=True, text=True)
            finished = datetime.now(timezone.utc)
            self.assertEqual(second.returncode, 0, second.stderr)
            self.assertEqual(prepared_hashes(self, prepared, started, finished), first_hashes)
            self.assertEqual(hashes(source), before)

    def test_build_clock_normalization_never_hides_record_or_feed_drift(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            start = datetime(2000, 1, 1, tzinfo=timezone.utc)
            end = start.replace(second=2)

            def write(second, observed='1999-12-31', title='original'):
                instant = start.replace(second=second)
                built = instant.isoformat(timespec='microseconds').replace('+00:00', 'Z')
                (root / 'deployment-manifest.json').write_text(json.dumps({
                    'generatedAt': built, 'canonicalSnapshot': {'generatedAt': built},
                    'observed_at': observed}))
                (root / 'feed.xml').write_text('<rss><channel><lastBuildDate>'
                    + format_datetime(instant, usegmt=True) + '</lastBuildDate><item><title>'
                    + title + '</title><pubDate>Fri, 31 Dec 1999 00:00:00 GMT</pubDate></item></channel></rss>')

            write(0)
            before = prepared_hashes(self, root, start, end)
            write(1)
            self.assertEqual(prepared_hashes(self, root, start, end), before)
            write(1, observed='1999-12-30')
            self.assertNotEqual(prepared_hashes(self, root, start, end), before)
            write(1, title='changed')
            self.assertNotEqual(prepared_hashes(self, root, start, end), before)
            write(3)
            with self.assertRaises(AssertionError):
                prepared_hashes(self, root, start, end)
            write(1)
            file = root / 'deployment-manifest.json'
            manifest = json.loads(file.read_text())
            manifest['canonicalSnapshot']['generatedAt'] = '2000-01-01T00:00:00.000000Z'
            file.write_text(json.dumps(manifest))
            with self.assertRaises(AssertionError):
                prepared_hashes(self, root, start, end)
            write(1)
            file = root / 'feed.xml'
            file.write_text(file.read_text().replace('00:00:01', '00:00:00'))
            with self.assertRaises(AssertionError):
                prepared_hashes(self, root, start, end)

    def test_preparation_invalid_original_source_refuses_before_destination_writes(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = fixture(root)
            last = source / helper.CURRENT_ROUTES[-1]
            last.write_bytes(last.read_bytes().replace(b'false', b'true ', 1))
            prepared = root / 'prepared'
            prepared.mkdir()
            (prepared / 'sentinel').write_bytes(b'preserve earlier output on failed source validation')
            before = hashes(root)
            process = subprocess.run(['node', str(REPO / 'scripts/prepare-pages-tree.mjs'), str(source), str(prepared)],
                                     cwd=REPO, capture_output=True, text=True)
            self.assertNotEqual(process.returncode, 0)
            self.assertIn('instrumentation_original_hash_drift', process.stderr)
            self.assertEqual(hashes(root), before)

    def test_workflow_hooks_and_owner_push_pr_path_filters(self):
        test_command = 'python3 -B scripts/test-current-manus-instrumentation.py'
        static = (REPO / '.github/workflows/static-validate.yml').read_text()
        owner = (REPO / '.github/workflows/owner-publish-preflight.yml').read_text()
        self.assertIn(test_command, static)
        self.assertIn(test_command, owner)
        for name in [SCRIPT.name, Path(__file__).name]:
            self.assertEqual(owner.count("      - 'scripts/" + name + "'"), 2)


if __name__ == '__main__':
    unittest.main(verbosity=2)
