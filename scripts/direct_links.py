"""Resolve links only in the generated Pages tree. Never modify evidence or source."""
from collections import Counter
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit


ROUTE = re.compile(r'/[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*')
MISSING = re.compile(r'/evidence/(vip10-observed-2026[0-9]{4}-[0-9]{6})/')
ART = re.compile(r'/record-art/(2026-10-27)/(growth10|vip10)-cart-record[.]webp')


class Links(HTMLParser):
    def __init__(self, html, routes, files, missing, origin):
        super().__init__()
        self.routes, self.files, self.missing = routes, files, missing
        self.origin = origin
        self.edits = []
        self.lines = [0] + [m.end() for m in re.finditer('\n', html)]
        self.feed(html)
        self.close()

    def handle_starttag(self, tag, attrs):
        if tag not in ('a', 'img'):
            return
        key = 'href' if tag == 'a' else 'src'
        value = dict(attrs).get(key) or ''
        prefix = self.origin if self.origin and value.startswith(self.origin + '/') else ''
        value = value[len(prefix):]
        if not value.startswith('/') or value.startswith('//'):
            return
        path = urlsplit(value).path
        replacement = None
        if tag == 'a' and ROUTE.fullmatch(path) and path + '/' in self.routes:
            replacement = path + '/'
        elif tag == 'a' and path in ('/records/2026-10-27/', '/records/2026-10-29/'):
            target = path.replace('/records/', '/observations/')
            if path + 'index.html' not in self.files and target + 'index.html' in self.files:
                replacement = target
        elif tag == 'img' and ART.fullmatch(path) and path not in self.files:
            target = path.replace('/record-art/', '/observation-art/').replace('-record.', '-observation.')
            if target in self.files:
                replacement = target
        elif tag == 'a' and value in self.missing and path + 'index.html' not in self.files:
            replacement = ''
        if replacement is None:
            return
        raw = self.get_starttag_text()
        # Match a single real attribute, preserving quotes, escapes, query and fragment.
        matches = list(re.finditer(r'\s([\w:-]+)\s*=\s*(["\x27])(.*?)\2', raw, re.S))
        found = [m for m in matches if m[1].lower() == key and m[3].startswith(prefix + path)]
        if len(found) != 1:
            return
        m = found[0]
        line, col = self.getpos()
        start = self.lines[line-1] + col
        if replacement:
            pos = start + m.start(3) + len(prefix)
            self.edits.append((pos, pos + len(path), replacement))
        else:
            self.edits.append((start + m.start(), start + m.end(),
                               ' aria-disabled="true" title="Original evidence file unavailable"'))


def unique_current(html):
    # Only repeated copies of the very same generated card are redundant.
    if html.count('id="current-record"') < 2:
        return html
    pattern = re.compile(r'<section [^>]*id="current-record"[^>]*>(<div class="current-projection-card">(?:(?!<section).)*?</div>)</section>', re.S)
    cards = list(pattern.finditer(html))
    if len(cards) != html.count('id="current-record"') or len({m[1] for m in cards}) != 1:
        return html
    for match in reversed(cards[1:]):
        html = html[:match.start()] + html[match.end():]
    return html


def project(root, check=False):
    cname = root / 'CNAME'
    origin = 'https://' + cname.read_text().strip() if cname.exists() else ''
    files = {'/' + f.relative_to(root).as_posix() for f in root.rglob('*') if f.is_file()}
    routes = {f.removesuffix('index.html') for f in files if f.endswith('/index.html')
              and not f.startswith(('/api/', '/evidence/', '/assets/'))}
    feed = root / 'api/verification-feed.json'
    missing = set()
    if feed.exists():
        for row in json.loads(feed.read_bytes()).get('records', []):
            value = row.get('evidenceUrl') or ''
            match = MISSING.fullmatch(value)
            if match and row.get('recordReference') == match[1] and value+'index.html' not in files:
                missing.add(value)
    changed = Counter()
    for route in sorted(routes):
        file = root / route.lstrip('/') / 'index.html'
        html = file.read_bytes().decode()
        if not html.lstrip().startswith('<'):
            continue
        if route in {'/verification-archive/', '/verification-history/', '/discount-codes/',
                     '/how-we-verify/', '/growth10-offer-status-and-checkout-help/',
                     '/guides/growth-guys-growth10-promo-code-savings/'}:
            normalized = unique_current(html)
            if normalized != html:
                if check:
                    raise ValueError('Duplicate current card on ' + route)
                file.write_bytes(normalized.encode())
                html = normalized
        edits = Links(html, routes, files, missing, origin).edits
        if edits:
            changed[route] = len(edits)
            if not check:
                for a,b,value in reversed(edits):
                    html = html[:a] + value + html[b:]
                file.write_bytes(html.encode())
    print(json.dumps(dict(routes=len(routes), changed=len(changed), links=sum(changed.values()))))
    if check and changed:
        raise ValueError(f'Noncanonical internal links on {list(changed)[:5]}')
    return sum(changed.values())


def client_links(bundle, root):
    """Keep router state untouched. Normalize the actual DOM href before hashing."""
    marker = 'k=i.hrefs(p[0]==="~"?p.slice(1):i.base+p,i);return m&&H.isValidElement(y)?'
    if bundle.count(marker) != 1 or 'g10DirectHref(' in bundle:
        return bundle
    route_file = root / 'static-route-map.json'
    if not route_file.exists():
        return bundle
    routes = sorted(key[:-1] for key, target in json.loads(route_file.read_bytes()).items()
                    if key.endswith('/') and ROUTE.fullmatch(key[:-1])
                    and not key.startswith(('/api/', '/owner-records/', '/evidence/', '/observations/'))
                    and target == key + 'index.html' and (root / target[1:]).is_file())
    if not routes:
        return bundle
    # Native anchors bypass the router. Only rewrite literal links in anchor
    # declarations, never routing tables, state comparisons, or external URLs.
    literal = re.compile(r'(c[.]jsxs?[(]"a",[{]"data-loc":"client/src/[^"]+",href:")(/[-a-zA-Z0-9_/]+)"')
    bundle = literal.sub(lambda m: m[1] + m[2] + '/"' if m[2] in routes else m[0], bundle)
    helper = """
const g10DirectPaths = new Set(%s);
function g10DirectHref(value) {
  if (typeof value !== 'string' || value[0] !== '/') return value;
  const path = value.split(/[?#]/, 1)[0];
  return g10DirectPaths.has(path) ? path + '/' + value.slice(path.length) : value;
}
""" % json.dumps(routes, separators=(',', ':'))
    return helper + bundle.replace(marker, marker.replace('k=i.hrefs(', 'k=g10DirectHref(i.hrefs(')
                                   .replace(',i);return', ',i));return'))


if __name__ == '__main__':
    if '--check' not in sys.argv:
        from archive_routes import restore, directory_links
        restore(Path(sys.argv[1]))
        directory_links(Path(sys.argv[1]))
    if '--check' not in sys.argv:
        from checkout_titles import distinguish
        distinguish(Path(sys.argv[1]))
    project(Path(sys.argv[1]), '--check' in sys.argv)
