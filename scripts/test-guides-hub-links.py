"""Regression for the four-link guide-hub repair; never mutate live source.

Run: python3 scripts/test-guides-hub-links.py
Fixtures and the graph/byte-preservation receipt stay under site/artifacts/.
"""
from collections import Counter, defaultdict, deque
from hashlib import sha256
from html.parser import HTMLParser
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urljoin, urlsplit
import json
import os
import re
import shutil
import subprocess
import unittest

SITE = Path(__file__).resolve().parents[1]
ORIGIN = 'https://growthguysgrowth10.ca'
HUB = 'guides/index.html'
SECTION_ID = 'growth10-checkout-reading-guides'
REPAIR = SITE / 'scripts/repair-guides-hub-links.mjs'
ARTIFACTS = Path(os.environ.get('GUIDES_HUB_ARTIFACTS', str(SITE / 'artifacts/guides-hub-links')))
TARGETS = {
    '/growth10-offer-status-and-checkout-help/': 'GROWTH10 Offer Status & Checkout Help',
    '/guides/growth10-cart-observation-public-record/': 'How a Cart Record Becomes a Reader-Checkable Record',
    '/guides/growth10-observation-time-vs-publication-time/': 'Record Time and Publication Time Are Not Interchangeable',
    '/guides/growth10-verified-at-checkout-meaning/': '“Verified at Checkout” Means One Dated Record, Not a Guarantee',
}
HISTORICAL = ('/observations/', '/owner-records/', '/verification-archive/', '/evidence/', '/manus-storage/')
SECTION_PATTERN = re.compile(r'\n<section id="' + SECTION_ID + r'"[\s\S]*?</section>\n')


class Page(HTMLParser):
    def __init__(self, text):
        super().__init__(convert_charrefs=True)
        self.canonicals, self.links, self.robots, self.headings = [], [], [], []
        self.heading = None
        self.feed(text)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == 'link' and 'canonical' in attrs.get('rel', '').split():
            self.canonicals.append(attrs.get('href'))
        if tag == 'a' and attrs.get('href'):
            self.links.append((attrs['href'], attrs.get('rel', '')))
        if tag == 'meta' and attrs.get('name', '').lower() in {'robots', 'googlebot', 'bingbot'}:
            self.robots.append(attrs.get('content', ''))
        if tag == 'h1':
            self.heading = []

    def handle_data(self, data):
        if self.heading is not None:
            self.heading.append(data)

    def handle_endtag(self, tag):
        if tag == 'h1' and self.heading is not None:
            self.headings.append(' '.join(''.join(self.heading).split()))
            self.heading = None


def digest(data):
    return sha256(data).hexdigest()


def hashes(root):
    return {str(file.relative_to(root)): digest(file.read_bytes())
            for file in sorted(root.rglob('*')) if file.is_file()}


def canonical_path(url):
    parsed = urlsplit(url)
    if parsed.netloc != urlsplit(ORIGIN).netloc or parsed.scheme not in {'http', 'https'}:
        return None
    return parsed.path.rstrip('/') + '/'


def graph(root):
    groups = defaultdict(list)
    for file in sorted(root.rglob('*.html')):
        page = Page(file.read_text())
        if len(page.canonicals) == 1:
            route = canonical_path(page.canonicals[0])
            if route:
                groups[route].append((file, page))
    nodes, edges, alias_links = {}, {}, []
    for route, candidates in sorted(groups.items()):
        expected = root / ('index.html' if route == '/' else route.strip('/') + '/index.html')
        file, page = next(((f, p) for f, p in candidates if f == expected), candidates[0])
        outgoing = set()
        for href, rel in page.links:
            resolved = urljoin(ORIGIN + route, href)
            target = canonical_path(resolved)
            if target not in groups or 'nofollow' in rel.split():
                continue
            outgoing.add(target)
            raw_path = urlsplit(resolved).path
            if raw_path != target:
                alias_links.append({'source': route, 'href': href, 'canonical_target': target})
        edges[route] = sorted(outgoing)
        nodes[route] = {
            'source_file': str(file.relative_to(root)), 'canonical': page.canonicals[0],
            'canonical_source_variants': [str(f.relative_to(root)) for f, _ in candidates],
            'robots': page.robots,
            'indexable': not any(re.search(r'\b(?:noindex|none)\b', r, re.I) for r in page.robots),
            'historical': route.startswith(HISTORICAL),
            'anchor_count': len(page.links), 'sha256': digest(file.read_bytes()),
        }
    seen, queue, paths = {'/'}, deque(['/']), {'/': ['/']}
    while queue:
        source = queue.popleft()
        for target in edges[source]:
            if target not in seen:
                seen.add(target)
                queue.append(target)
                paths[target] = paths[source] + [target]
    unreachable = sorted(nodes.keys() - seen)
    current = [r for r in unreachable if nodes[r]['indexable'] and not nodes[r]['historical']]
    historical = [r for r in unreachable if nodes[r]['historical']]
    return {
        'method': 'BFS from / over canonical-source HTML anchor hrefs; same-origin directory slash aliases normalized; fragments/queries excluded; duplicate canonical variants recorded, not separate pages; historical classification independent of robots indexability',
        'canonical_page_count': len(nodes), 'canonical_html_source_count': sum(map(len, groups.values())),
        'reachable_count': len(seen), 'unreachable_count': len(unreachable),
        'indexable_current_orphan_count': len(current), 'indexable_current_orphans': current,
        'historical_orphan_count': len(historical), 'historical_orphans': historical,
        'other_nonindexable_orphans': [r for r in unreachable if r not in current + historical],
        'directory_slash_aliases': {r.rstrip('/'): r for r in sorted(nodes) if r != '/'},
        'normalized_slash_alias_link_occurrences': alias_links,
        'target_paths_from_root': {r: paths.get(r) for r in TARGETS},
        'nodes': nodes, 'edges': edges,
    }


def run_repair(root):
    return subprocess.run(['node', str(REPAIR), str(root)], text=True, capture_output=True, cwd=SITE)


def assert_orphan_coverage(case, root, data, expected_current_orphans):
    """Bound exceptions by retained record identity, not a dated page total.

    Archive hubs and arbitrary pages under historical prefixes are not exempt.
    Dated observation stubs must explicitly be noindex; record detail pages
    must have their own matching GROWTH10 record.json. Current record routes
    remain required even when their URL is in an archive namespace.
    """
    retained = set()
    for route, node in data['nodes'].items():
        if re.fullmatch(r'/observations/\d{4}-\d{2}-\d{2}/', route):
            if not node['indexable']:
                retained.add(route)
        elif re.fullmatch(r'/(?:owner-records|verification-archive)/[^/]+/', route):
            record_file = root / route.strip('/') / 'record.json'
            if not record_file.is_file():
                continue
            record = json.loads(record_file.read_text())
            reference = route.strip('/').split('/')[-1]
            if (record.get('code') == 'GROWTH10'
                    and record.get('record_reference') == reference
                    and record.get('record_url', route) == route):
                retained.add(route)
    current_routes = set()
    for relative in ('checkout-status.json', 'api/current-record.json', 'owner-records/current.json'):
        file = root / relative
        if file.is_file():
            route = json.loads(file.read_text()).get('record_url')
            if route:
                current_routes.add(route)
    case.assertTrue(current_routes, 'current record route must be represented')
    case.assertFalse(current_routes - data['nodes'].keys(), 'current record page missing')
    retained -= current_routes
    unreachable = set(data['indexable_current_orphans'] + data['historical_orphans']
                      + data['other_nonindexable_orphans'])
    case.assertEqual(data['unreachable_count'], len(unreachable))
    case.assertFalse(current_routes & unreachable, 'current record must remain reachable')
    case.assertEqual(unreachable - retained, set(expected_current_orphans),
                     'unexpected orphan outside retained record/noindex observation classes')
    case.assertLessEqual(data['unreachable_count'], len(retained) + len(expected_current_orphans))
    return sorted(retained)


class HubLinkRegression(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        ARTIFACTS.mkdir(parents=True, exist_ok=True)
        cls.temp = TemporaryDirectory(prefix='fixture-', dir=ARTIFACTS)
        cls.root = Path(cls.temp.name) / 'source'
        shutil.copytree(SITE / 'public', cls.root)
        hub = cls.root / HUB
        # Always test the insertion from unmodified pre-repair bytes, even on reruns.
        original = SECTION_PATTERN.sub('', hub.read_text())
        hub.write_text(original)
        cls.original_hub = original
        cls.source_before = hashes(cls.root)
        cls.source_graph_before = graph(cls.root)
        cls.first_run = run_repair(cls.root)
        cls.repaired_hub = hub.read_text()
        cls.source_after = hashes(cls.root)
        cls.source_graph_after = graph(cls.root)

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def test_01_target_identity_indexability_and_exact_labels(self):
        self.assertEqual(self.first_run.returncode, 0, self.first_run.stderr)
        for route, label in TARGETS.items():
            page = Page((self.root / route.strip('/') / 'index.html').read_text())
            self.assertEqual(page.canonicals, [ORIGIN + route])
            self.assertEqual(page.headings, [label])
            self.assertTrue(any(re.search(r'\bindex\b', value) for value in page.robots))
            self.assertFalse(any(re.search(r'\b(?:noindex|nofollow|none)\b', value) for value in page.robots))
        hub = Page(self.repaired_hub)
        for target in TARGETS:
            self.assertEqual(sum(href == target for href, _ in hub.links), 1)
        block = SECTION_PATTERN.search(self.repaired_hub)
        self.assertIsNotNone(block)
        self.assertEqual(self.repaired_hub.replace(block[0], ''), self.original_hub)
        self.assertNotRegex(block[0], r'\b(?:hidden|nofollow|noindex)\b|display\s*:\s*none')

    def test_02_byte_idempotence_and_existing_links_preserved(self):
        second = run_repair(self.root)
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertEqual(json.loads(second.stdout)['filesUpdated'], 0)
        self.assertEqual(hashes(self.root), self.source_after)
        before_links = Counter(Page(self.original_hub).links)
        after_links = Counter(Page(self.repaired_hub).links)
        self.assertFalse(before_links - after_links)
        self.assertEqual(sum((after_links - before_links).values()), 4)

    def test_03_only_hub_changed_archives_apis_and_all_other_source_preserved(self):
        self.assertEqual(set(self.source_before), set(self.source_after))
        changed = [r for r in self.source_before if self.source_before[r] != self.source_after[r]]
        self.assertEqual(changed, [HUB])
        self.assertEqual(self.source_before['sitemap.xml'], self.source_after['sitemap.xml'])
        protected = {r: h for r, h in self.source_before.items() if r != HUB}
        self.assertEqual(protected, {r: h for r, h in self.source_after.items() if r != HUB})

    def test_04_prepared_graph_four_direct_links_and_zero_current_orphans(self):
        baseline = Path(self.temp.name) / 'prepared'
        prepared = subprocess.run(['node', str(SITE / 'scripts/prepare-pages-tree.mjs'),
                                   str(SITE / 'public'), str(baseline)],
                                  text=True, capture_output=True, cwd=SITE)
        self.assertEqual(prepared.returncode, 0, prepared.stderr)
        hub = baseline / HUB
        hub.write_text(SECTION_PATTERN.sub('', hub.read_text()))
        before_hashes = hashes(baseline)
        before = graph(baseline)
        repaired = run_repair(baseline)
        self.assertEqual(repaired.returncode, 0, repaired.stderr)
        after_hashes = hashes(baseline)
        after = graph(baseline)
        # Retained records may grow or rotate out of current HTML navigation.
        # Bound only verified archive classes; every public guide and the
        # actual current record must still have a root-reachable anchor path.
        self.assertGreaterEqual(before['canonical_page_count'], 220)
        # Some guides also have independent inbound links. Count only the
        # routes that actually require the hub to become reachable.
        missing = {r for r in TARGETS if not before['target_paths_from_root'][r]}
        retained_before = assert_orphan_coverage(self, baseline, before, missing)
        retained_after = assert_orphan_coverage(self, baseline, after, ())
        self.assertEqual(retained_before, retained_after)
        self.assertEqual(set(before['indexable_current_orphans']), missing)
        self.assertEqual(set(after['nodes']), set(before['nodes']))
        self.assertEqual(after['reachable_count'], before['reachable_count'] + len(missing))
        self.assertEqual(after['unreachable_count'], before['unreachable_count'] - len(missing))
        self.assertEqual(after['other_nonindexable_orphans'], before['other_nonindexable_orphans'])
        self.assertEqual(after['indexable_current_orphan_count'], 0)
        self.assertEqual(before['historical_orphans'], after['historical_orphans'])
        for target in TARGETS:
            self.assertIn(target, after['edges']['/guides/'])
            self.assertIn('/guides/', after['edges']['/'])
            self.assertLessEqual(len(after['target_paths_from_root'][target]), 3)
        removed_edges = {r: sorted(set(before['edges'][r]) - set(after['edges'][r])) for r in before['edges']}
        self.assertFalse(any(removed_edges.values()))
        self.assertEqual(set(before_hashes), set(after_hashes))
        self.assertEqual([r for r in before_hashes if before_hashes[r] != after_hashes[r]], [HUB])
        for name, data in [('prepared-before.json', before), ('prepared-after.json', after)]:
            (ARTIFACTS / name).write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n')
        receipt = {
            'status': 'passed', 'git_head_at_measurement': subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=SITE, text=True).strip(),
            'measurement_scope': 'fresh isolated Pages preparation from retained public source; only the known hub insertion is removed for the before measurement, then repaired; no pre-existing local tree or live-source mutation',
            'before': {k: before[k] for k in ['canonical_page_count', 'canonical_html_source_count', 'reachable_count', 'unreachable_count', 'indexable_current_orphan_count', 'historical_orphan_count']},
            'after': {k: after[k] for k in ['canonical_page_count', 'canonical_html_source_count', 'reachable_count', 'unreachable_count', 'indexable_current_orphan_count', 'historical_orphan_count']},
            'target_identity': {r: before['nodes'][r] for r in TARGETS},
            'target_paths_after': after['target_paths_from_root'],
            'source': {'file_count': len(self.source_before), 'changed_files': [HUB], 'added_files': [], 'removed_files': [],
                       'existing_anchor_occurrences_removed': 0, 'anchor_occurrences_added': 4,
                       'before_hashes': self.source_before, 'after_hashes': self.source_after},
            'prepared': {'file_count': len(before_hashes), 'changed_files': [HUB], 'added_files': [], 'removed_files': [],
                         'canonical_edges_removed': 0, 'before_hashes': before_hashes, 'after_hashes': after_hashes},
            'historical_orphans_unchanged': before['historical_orphans'],
            'permitted_retained_archive_routes': retained_after,
            'graph_files': ['prepared-before.json', 'prepared-after.json'],
        }
        (ARTIFACTS / 'receipt.json').write_text(json.dumps(receipt, ensure_ascii=False, indent=2) + '\n')

    def test_05_fail_closed_on_wrong_or_missing_target_without_writes(self):
        file = self.root / 'guides/growth10-cart-observation-public-record/index.html'
        original = file.read_bytes()
        try:
            file.write_text(file.read_text().replace('name="robots" content="index, follow', 'name="robots" content="noindex, follow'))
            before = hashes(self.root)
            result = run_repair(self.root)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(before, hashes(self.root))
            file.unlink()
            before = hashes(self.root)
            self.assertNotEqual(run_repair(self.root).returncode, 0)
            self.assertEqual(before, hashes(self.root))
        finally:
            file.write_bytes(original)

    def test_06_absent_hub_never_creates_a_page(self):
        empty = Path(self.temp.name) / 'no-hub'
        empty.mkdir()
        result = run_repair(empty)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)['status'], 'hub_absent')
        self.assertEqual(list(empty.iterdir()), [])

    def test_07_owned_section_drift_is_rejected_without_replacement(self):
        hub = self.root / HUB
        original = hub.read_bytes()
        try:
            hub.write_text(hub.read_text().replace('Offer help and reading checkout records', 'Edited reader heading'))
            before = hashes(self.root)
            result = run_repair(self.root)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('guide_hub_owned_section_drift', result.stderr)
            self.assertEqual(before, hashes(self.root))
        finally:
            hub.write_bytes(original)

    def test_08_target_label_drift_is_rejected_without_writes(self):
        file = self.root / 'guides/growth10-cart-observation-public-record/index.html'
        original = file.read_bytes()
        try:
            text = file.read_text()
            text = re.sub(r'(<h1\b[^>]*>)[\s\S]*?(</h1>)', r'\1Different topic\2', text, count=1)
            file.write_text(text)
            before = hashes(self.root)
            result = run_repair(self.root)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('guide_hub_target_heading_mismatch', result.stderr)
            self.assertEqual(before, hashes(self.root))
        finally:
            file.write_bytes(original)


    def test_09_archive_growth_is_bounded_by_identity_not_current_date(self):
        for day in ('20000101', '20000202'):
            with self.subTest(day=day), TemporaryDirectory(dir=self.temp.name) as directory:
                root = Path(directory)
                current = '/owner-records/growth10-checkout-date-' + day + '/'

                def page(route, links=(), robots='index, follow', record=False):
                    file = root / ('index.html' if route == '/' else route.strip('/') + '/index.html')
                    file.parent.mkdir(parents=True, exist_ok=True)
                    file.write_text('<link rel="canonical" href="' + ORIGIN + route + '">'
                                    + '<meta name="robots" content="' + robots + '">'
                                    + ''.join('<a href="' + link + '">read</a>' for link in links))
                    if record:
                        (file.parent / 'record.json').write_text(json.dumps({
                            'code': 'GROWTH10', 'record_reference': route.strip('/').split('/')[-1],
                            'record_url': route}))

                page('/', [current, '/guides/'])
                page('/guides/')
                page(current, record=True)
                (root / 'checkout-status.json').write_text(json.dumps({'record_url': current}))
                for number in range(40):
                    page('/owner-records/retained-' + str(number) + '/', record=True)
                page('/observations/2000-01-01/', robots='noindex,follow')
                self.assertEqual(len(assert_orphan_coverage(self, root, graph(root), ())), 41)
                # Public guides, archive hubs and unbacked record-shaped URLs
                # cannot hide in either an archive prefix or a noindex bucket.
                for route, robots in [('/guides/new-public-guide/', 'index,follow'),
                                      ('/guides/new-noindex-guide/', 'noindex,follow'),
                                      ('/verification-archive/', 'index,follow'),
                                      ('/owner-records/unbacked/', 'index,follow'),
                                      ('/observations/2000-02-02/', 'index,follow')]:
                    with self.subTest(route=route):
                        page(route, robots=robots)
                        with self.assertRaises(AssertionError):
                            assert_orphan_coverage(self, root, graph(root), ())
                        shutil.rmtree(root / route.strip('/'))
                record = root / 'owner-records/retained-0/record.json'
                original = record.read_bytes()
                for field, value in [('code', 'WRONG'), ('record_reference', 'wrong'),
                                     ('record_url', '/wrong/')]:
                    data = json.loads(original)
                    data[field] = value
                    record.write_text(json.dumps(data))
                    with self.subTest(field=field), self.assertRaises(AssertionError):
                        assert_orphan_coverage(self, root, graph(root), ())
                record.write_bytes(original)
                page('/', ['/guides/'])
                with self.assertRaisesRegex(AssertionError, 'current record must remain reachable'):
                    assert_orphan_coverage(self, root, graph(root), ())


if __name__ == '__main__':
    unittest.main(verbosity=2)
