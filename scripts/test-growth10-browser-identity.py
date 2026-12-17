"""Isolated local Chromium read-only test; no external browsing or merchant requests."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import argparse
import importlib.util
import json
import re
import shutil
import subprocess
import tempfile
import threading

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('identity', ROOT / 'scripts/growth10-site-identity.py')
identity = importlib.util.module_from_spec(spec)
spec.loader.exec_module(identity)

class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

parser = argparse.ArgumentParser()
parser.add_argument('tree', type=Path)
parser.add_argument('--artifacts', type=Path)
args = parser.parse_args()
binary = shutil.which('chromium') or shutil.which('chromium-browser')
if not binary:
    raise SystemExit('BLOCKED: isolated Chromium executable unavailable')
server = ThreadingHTTPServer(('127.0.0.1', 0), partial(QuietHandler, directory=str(args.tree.resolve())))
thread = threading.Thread(target=server.serve_forever, daemon=True)
thread.start()
try:
    with tempfile.TemporaryDirectory(prefix='growth10-browser-isolated-') as profile:
        for route in ['/', '/growth10/', '/about/', '/how-we-verify/']:
            run = subprocess.run([binary, '--headless', '--no-sandbox', '--disable-dev-shm-usage',
                                  '--disable-background-networking', '--no-proxy-server',
                                  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
                                  '--user-data-dir=' + profile, '--virtual-time-budget=10000', '--dump-dom',
                                  f'http://127.0.0.1:{server.server_port}' + route], text=True, capture_output=True, timeout=60)
            assert run.returncode == 0, run.stderr
            html = run.stdout
            if args.artifacts:
                args.artifacts.mkdir(parents=True, exist_ok=True)
                (args.artifacts / ((route.strip('/') or 'home') + '.html')).write_text(html)
                (args.artifacts / ((route.strip('/') or 'home') + '.stderr')).write_text(run.stderr)
            title = identity.plain(re.search(r'<title>(.*?)</title>', html, re.S)[1])
            assert title == identity.ROLES[route.rstrip('/') or '/'][0], (route, title)
            schemas = [json.loads(block) for block in re.findall(r'<script[^>]*type="application/ld\+json"[^>]*>(.*?)</script>', html, re.S)]
            publishers = [item for item in schemas if identity.is_publisher(item)]
            assert publishers and all(not item.get('sameAs') and 'common ownership' in item['description'] for item in publishers), (route, publishers)
            assert any(item.get('@type') == 'WebPage' and item.get('name') == title for item in schemas), route
            assert not any(item.get('@type') == 'Offer' for item in schemas), route
            assert 'Site-wide' not in html, route
            assert 'Who publishes this GROWTH10 record?' in html and 'common ownership' in html, route
            assert 'Independent editorial analysis' not in html, route
            if route == '/':
                h1 = identity.plain(re.search(r'<h1[^>]*>(.*?)</h1>', html, re.S)[1])
                assert h1 == 'Growth Guys Promo Code GROWTH10 — 10% Off, Verified Daily at Checkout', h1
            if route == '/about/':
                assert 'Distinguishing site self' in html and 'Brand name and primary domain' in html, 'substantive identity guide disappeared'
            print('PASS isolated Chromium:', route, 'route metadata, publisher identity, no priced Offer, supported H1 and preserved identity guide')
finally:
    server.shutdown()
    server.server_close()
