"""Current page/feed build metadata, never evidence observation timestamps."""
from pathlib import Path
from datetime import datetime, timezone
from email.utils import format_datetime
import json
import re


def synchronize(public, current, changed, publication_time=None, deployment=False):
    public = Path(public)
    manifest_path = public / 'deployment-manifest.json'
    manifest = json.loads(manifest_path.read_text())
    if publication_time:
        parsed = datetime.fromisoformat(publication_time.replace('Z', '+00:00'))
        if parsed.tzinfo is None:
            raise ValueError('actual_publication_timezone_required')
        manifest['currentProjectionModifiedAt'] = publication_time if publication_time.endswith('Z') else parsed.astimezone(timezone.utc).isoformat().replace('+00:00', 'Z')
        manifest['currentProjectionRecordReference'] = current['record_reference']
        manifest['currentProjectionChangedPages'] = sorted(set(changed))
    modified = manifest.get('currentProjectionModifiedAt') if manifest.get('currentProjectionRecordReference') == current['record_reference'] else None
    sitemap_path = public / 'sitemap.xml'
    sitemap = sitemap_path.read_text()
    if modified:
        routes = set()
        for relative in manifest.get('currentProjectionChangedPages', []):
            target = public / relative
            if not target.is_file() or not relative.endswith('index.html'):
                raise ValueError('changed_page_missing')
            route = '/' + relative[:-10]
            routes.add('https://growthguysgrowth10.ca' + route)
            html = target.read_text()
            def schema(m):
                value = json.loads(m[2])
                def walk(node):
                    if isinstance(node, list):
                        for child in node: walk(child)
                    elif isinstance(node, dict):
                        # Article dates describe historical articles, not this page edit.
                        if node.get('@type') == 'WebPage': node['dateModified'] = modified
                        if '@graph' in node: walk(node['@graph'])
                walk(value)
                return m[1] + json.dumps(value, ensure_ascii=False, separators=(',', ':')).replace('</', '<\\/') + m[3]
            html = re.sub(r'(<script\b[^>]*type="application/ld\+json"[^>]*>)(.*?)(</script>)', schema, html, flags=re.S)
            html = re.sub(r'(<meta\b[^>]*property="article:modified_time"[^>]*content=")[^"]*(")', lambda m: m[1] + modified + m[2], html)
            target.write_text(html)
        def url(m):
            block = m[0]
            loc = re.search(r'<loc>([^<]+)</loc>', block)
            if loc and loc[1] in routes:
                tag = '<lastmod>' + modified + '</lastmod>'
                return re.sub(r'<lastmod>[^<]*</lastmod>', tag, block) if '<lastmod>' in block else block.replace('</url>', tag + '</url>')
            return block
        sitemap = re.sub(r'<url\b[^>]*>.*?</url>', url, sitemap, flags=re.S)
        sitemap_path.write_text(sitemap)
    route_map = json.loads((public / 'static-route-map.json').read_text())
    manifest['staticRoutes'] = route_map
    manifest['eventKey'] = current['record_reference']
    manifest.pop('recordPublishedAt', None)  # No instant is claimed for date-only verification.
    snapshot = manifest.setdefault('canonicalSnapshot', {})
    snapshot.update(currentRecordReference=current['record_reference'], currentRecordVerificationDate=current['verification_date'],
                    publicRouteCount=len(re.findall(r'<loc\b', sitemap)), sitemapUrlCount=len(re.findall(r'<loc\b', sitemap)))
    snapshot.pop('currentRecordObservedAt', None)
    if modified:
        manifest['generatedAt'] = modified
        snapshot['generatedAt'] = modified
    if deployment:
        built = datetime.now(timezone.utc)
        manifest['generatedAt'] = built.isoformat().replace('+00:00', 'Z')
        snapshot['generatedAt'] = manifest['generatedAt']
        feed_path = public / 'feed.xml'
        if feed_path.exists():
            xml = feed_path.read_text()
            head, separator, tail = xml.partition('<item>')
            description = 'GROWTH10 checkout confirmations and separately dated historical checkout and cart observations.'
            # Channel metadata only; every historical item remains byte-for-byte unchanged.
            head = re.sub(r'<description>.*?</description>', '<description>' + description + '</description>', head, flags=re.S)
            tag = '<lastBuildDate>' + format_datetime(built, usegmt=True) + '</lastBuildDate>'
            if '<lastBuildDate>' in xml:
                # Channel metadata can occur after the first item in legacy RSS.
                xml = re.sub(r'<lastBuildDate>.*?</lastBuildDate>', tag, xml, count=1, flags=re.S)
            else:
                xml = xml.replace('<channel>', '<channel>' + tag, 1)
            # The legacy channel description can likewise follow inserted items.
            import xml.etree.ElementTree as ET
            channel = ET.fromstring(xml).find('channel')
            if channel is not None:
                old = channel.findtext('description')
                if old:
                    xml = xml.replace('<description>' + old + '</description>', '<description>' + description + '</description>', 1)
            feed_path.write_text(xml)
    manifest_path.write_text(json.dumps(manifest, indent=2) + '\n')
