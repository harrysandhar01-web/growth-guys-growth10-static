#!/usr/bin/env python3
"""Isolated, network-free regression tests for current-route analytics cleanup."""

from collections import Counter
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).with_name("remove-current-manus-analytics.py")
spec = importlib.util.spec_from_file_location("analytics_cleanup", SCRIPT)
cleanup_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cleanup_module)
URL = "https://manus-analytics.com/umami"
VIP_URL = "https://manus-analytics.com/script.js"
LOADER = f'<script defer src="{URL}" data-website-id="original"></script>'.encode()


def hashes(root):
    return {p.relative_to(root).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in root.rglob("*") if p.is_file()}


def fixture(root, site="growth10", body=None):
    if body is None:
        body = b'<!doctype html>\r\n' + LOADER + b'\r\n<script src="/app.js"></script>\r\n'
    for route in cleanup_module.CURRENT_ROUTES[site]:
        path = root / "public" / route
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(body)
    # Even a known loader in evidence, an archive, or another current route is
    # outside the selected four-route scope and must be byte-identical.
    for relative in ("public/archive/2026-10-18/index.html", "evidence/original.html",
                     "source-inventory/original.html", "public/guides/index.html",
                     "public/another-current-route/index.html", "public/app.js"):
        path = root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b'preserved\r\n' + LOADER)


class CurrentAnalyticsTests(unittest.TestCase):
    def test_exact_known_sources_only_and_retained_other_scripts(self):
        decoys = [
            "http://manus-analytics.com/umami",
            "https://manus-analytics.com/umami?variant=1",
            "https://manus-analytics.com/umami/",
            "https://manus-analytics.com/script.js#fragment",
            "https://manus-analytics.com/other.js",
            "https://manus-analytics.com.evil.invalid/umami",
            "https://evil.invalid/manus-analytics.com/umami",
            "//manus-analytics.com/umami",
            "https://manus.im/analytics.js",
            "https://manus.im/app.js",
            "/app.js",
        ]
        retained = '\r\n'.join(f'<script src="{url}"></script>' for url in decoys)
        retained += '\r\n<script>const url="https://manus-analytics.com/umami";</script>'
        retained += '\r\n<script src="/app.js">const tag=\'<script src="https://manus-analytics.com/umami"></script>\';</script>'
        retained += '\r\n<!-- <script src="https://manus-analytics.com/umami"></script> -->'
        retained += '\r\n<script src="https://manus-analytics.com/umami" src="/app.js"></script>'
        known = (f'<SCRIPT\r\n defer SRC=\'{URL}\' data-id="x>y"></SCRIPT >'
                 f'<script nonce="kept-elsewhere" src="{VIP_URL}"></script>')
        raw = b'\xef\xbb\xbf' + retained.encode() + known.encode() + b'\r\n\xc3\xa9\xff'
        after, counts = cleanup_module.strip_analytics(raw)
        self.assertEqual(after, b'\xef\xbb\xbf' + retained.encode() + b'\r\n\xc3\xa9\xff')
        self.assertEqual(counts, {VIP_URL: 1, URL: 1})
        self.assertEqual(cleanup_module.strip_analytics(after), (after, {}))

    def test_no_script_and_incomplete_tag_are_not_changed(self):
        for raw in (b'plain content', b'<script src="https://manus-analytics.com/umami">',
                    b'<div data-src="https://manus-analytics.com/umami"></div>'):
            self.assertEqual(cleanup_module.strip_analytics(raw), (raw, {}))

    def test_only_four_routes_change_archives_and_all_other_files_survive(self):
        for site in cleanup_module.CURRENT_ROUTES:
            with self.subTest(site=site), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                fixture(root, site)
                before = hashes(root)
                originals = {route: (root / "public" / route).read_bytes()
                             for route in cleanup_module.CURRENT_ROUTES[site]}
                receipt = cleanup_module.cleanup(root, site)
                after = hashes(root)
                changed = {name for name in before if before[name] != after[name]}
                self.assertEqual(set(before), set(after))
                self.assertEqual(changed, {"public/" + route for route in originals})
                self.assertEqual(receipt["removed_references"], 4)
                self.assertEqual(receipt["analytics_urls"], {URL: 4})
                for route, original in originals.items():
                    self.assertEqual((root / "public" / route).read_bytes(), original.replace(LOADER, b''))
                second = cleanup_module.cleanup(root, site)
                self.assertEqual(second["removed_references"], 0)
                self.assertTrue(all(row["status"] == "not_changed" for row in second["files"]))
                self.assertEqual(hashes(root), after)

    def test_dry_run_and_cli(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            fixture(root)
            before = hashes(root)
            process = subprocess.run([sys.executable, str(SCRIPT), "--root", str(root),
                                      "--site", "growth10", "--dry-run"],
                                     check=True, capture_output=True, text=True)
            receipt = json.loads(process.stdout)
            self.assertEqual(receipt["removed_references"], 4)
            self.assertTrue(all(row["status"] == "would_change" for row in receipt["files"]))
            self.assertEqual(hashes(root), before)

    def test_missing_route_fails_before_any_write(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            fixture(root)
            (root / "public/about/index.html").unlink()
            before = hashes(root)
            with self.assertRaises(OSError):
                cleanup_module.cleanup(root, "growth10")
            self.assertEqual(hashes(root), before)

    def test_symlink_target_or_route_directory_is_refused(self):
        for directory_link in (False, True):
            with self.subTest(directory_link=directory_link), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                fixture(root)
                original = root / "public/about/index.html"
                external = root / "outside"
                external.mkdir()
                external_file = external / "index.html"
                external_file.write_bytes(LOADER)
                original.unlink()
                if directory_link:
                    original.parent.rmdir()
                    original.parent.symlink_to(external, target_is_directory=True)
                else:
                    original.symlink_to(external_file)
                before = hashes(root)
                with self.assertRaises(ValueError):
                    cleanup_module.cleanup(root, "growth10")
                self.assertEqual(hashes(root), before)

    def test_public_symlink_is_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            fixture(root)
            (root / "public").rename(root / "saved-public")
            (root / "public").symlink_to(root / "saved-public", target_is_directory=True)
            before = hashes(root)
            with self.assertRaises(ValueError):
                cleanup_module.cleanup(root, "growth10")
            self.assertEqual(hashes(root), before)

    def test_invalid_site_is_refused(self):
        with self.assertRaises(ValueError):
            cleanup_module.cleanup(Path.cwd(), "other-site")

    def test_explicit_prepared_directory_and_cli(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            fixture(root)
            prepared = root / 'prepared'
            (root / 'public').rename(prepared)
            before = hashes(root)
            process = subprocess.run([sys.executable, str(SCRIPT), '--public-dir', str(prepared),
                                      '--site', 'growth10', '--dry-run'],
                                     check=True, capture_output=True, text=True)
            self.assertEqual(json.loads(process.stdout)['removed_references'], 4)
            self.assertEqual(hashes(root), before)
            receipt = cleanup_module.cleanup(None, 'growth10', public_dir=prepared)
            self.assertEqual(receipt['removed_references'], 4)
            self.assertEqual(cleanup_module.cleanup(None, 'growth10', public_dir=prepared)['removed_references'], 0)
            after = hashes(root)
            self.assertEqual({n for n in before if before[n] != after[n]},
                             {'prepared/' + n for n in cleanup_module.CURRENT_ROUTES['growth10']})

    def test_explicit_prepared_symlink_and_missing_target_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            fixture(root)
            linked = root / 'linked'
            linked.symlink_to(root / 'public', target_is_directory=True)
            before = hashes(root)
            with self.assertRaises(ValueError):
                cleanup_module.cleanup(None, 'growth10', public_dir=linked)
            self.assertEqual(hashes(root), before)
            (root / 'public/about/index.html').unlink()
            before = hashes(root)
            with self.assertRaises(OSError):
                cleanup_module.cleanup(None, 'growth10', public_dir=root / 'public')
            self.assertEqual(hashes(root), before)

    def test_fresh_preparation_reapplies_cleanup_without_source_mutation(self):
        repo = SCRIPT.parent.parent
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'source'
            shutil.copytree(repo / 'public', source)
            for route in cleanup_module.CURRENT_ROUTES['growth10']:
                path = source / route
                path.write_bytes(path.read_bytes().replace(b'</head>', LOADER + b'</head>', 1))
            before = hashes(source)
            prepared = root / 'prepared'
            process = subprocess.run(['node', str(repo / 'scripts/prepare-pages-tree.mjs'),
                                      str(source), str(prepared)], cwd=repo, text=True, capture_output=True)
            self.assertEqual(process.returncode, 0, process.stderr)
            self.assertEqual(hashes(source), before)
            for route in cleanup_module.CURRENT_ROUTES['growth10']:
                self.assertEqual(cleanup_module.strip_analytics((prepared / route).read_bytes())[1], {})

    def test_existing_repo_routes_in_temporary_copy(self):
        repo = SCRIPT.parent.parent
        if (repo / "public/growth10/index.html").exists():
            site = "growth10"
        elif (repo / "public/vip10/index.html").exists():
            site = "vip10"
        else:
            self.skipTest("no repo snapshot available; fixture regression still applies")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            fixture(root, site)
            expected = {}
            totals = Counter()
            for route in cleanup_module.CURRENT_ROUTES[site]:
                raw = (repo / "public" / route).read_bytes()
                (root / "public" / route).write_bytes(raw)
                after, counts = cleanup_module.strip_analytics(raw)
                expected[route] = after
                totals.update(counts)
            before = hashes(root)
            receipt = cleanup_module.cleanup(root, site)
            self.assertEqual(receipt["analytics_urls"], dict(sorted(totals.items())))
            for route, raw in expected.items():
                self.assertEqual((root / "public" / route).read_bytes(), raw)
            after = hashes(root)
            for name in before:
                if name not in {"public/" + route for route in expected}:
                    self.assertEqual(before[name], after[name])
            self.assertEqual(cleanup_module.cleanup(root, site)["removed_references"], 0)
            self.assertEqual(hashes(root), after)


if __name__ == "__main__":
    unittest.main(verbosity=2)
