from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
import json
from direct_links import project


class ProjectionTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        (self.root / 'CNAME').write_text('example.ca')
        self.page = self.root / 'index.html'
        self.page.write_text('<html></html>')
        (self.root / 'guide').mkdir()
        (self.root / 'guide/index.html').write_text('<p>Guide</p>')

    def test_internal_only(self):
        original = """<script>let a='<a href="/guide">'</script>
        <!-- <a href="/guide"> -->
        <a data-href="/guide" href="/guide?q=2&amp;y=1#part">link</a>
        <a href='https://example.ca/guide'>local</a>
        <a href="https://example.ca.other/guide">external</a>
        <a href="//other/guide">external</a><a href="/missing">unknown</a>"""
        self.page.write_text(original)
        with self.assertRaises(ValueError):
            project(self.root, check=True)
        self.assertEqual(project(self.root), 2)
        self.assertEqual(self.page.read_text(), original.replace('/guide?', '/guide/?')
                         .replace("example.ca/guide'", "example.ca/guide/'"))
        self.assertEqual(project(self.root, check=True), 0)

    def test_evidence_requires_exact_feed_identity_and_missing_file(self):
        key = 'vip10-observed-20260918-005800'
        url = '/evidence/' + key + '/'
        (self.root / 'api').mkdir()
        feed = self.root / 'api/verification-feed.json'
        self.page.write_text(f'<a href="{url}">Entry</a>')
        for ref in ('other', key):
            feed.write_text(json.dumps(dict(records=[dict(recordReference=ref, evidenceUrl=url)])))
            if ref == 'other':
                self.assertEqual(project(self.root), 0)
        evidence = self.root / url[1:] / 'index.html'
        evidence.parent.mkdir(parents=True)
        evidence.write_text('<a href="/guide">Original</a>')
        self.assertEqual(project(self.root), 0)
        self.assertEqual(evidence.read_text(), '<a href="/guide">Original</a>')
        evidence.unlink()
        self.assertEqual(project(self.root), 1)
        self.assertIn('aria-disabled="true"', self.page.read_text())
        self.assertIn('Entry', self.page.read_text())


    def test_hydrated_routes_keep_routing_state(self):
        from direct_links import client_links
        (self.root / 'static-route-map.json').write_text('{"/guide/":"/guide/index.html"}')
        router = 'k=i.hrefs(p[0]==="~"?p.slice(1):i.base+p,i);return m&&H.isValidElement(y)?'
        native = 'c.jsx("a",{"data-loc":"client/src/Home.tsx:1",href:"/guide"})'
        source = router + native + 'if(location.pathname==="/guide"){}'
        projected = client_links(source, self.root)
        self.assertIn('href:"/guide/"', projected)
        self.assertIn('location.pathname==="/guide"', projected)
        self.assertIn('k=g10DirectHref(i.hrefs(', projected)
        self.assertEqual(client_links(projected, self.root), projected)


    def test_feed_requires_agreement_preserves_existing_and_escapes_html(self):
        from archive_routes import restore
        (self.root/'CNAME').write_text('growthguysgrowth10.ca')
        (self.root/'api').mkdir()
        link = 'https://growthguysgrowth10.ca/verification-archive/2880001'
        item = f'<item><link>{link}</link><guid>growth10-history-2880001</guid><title>Record</title><description>&lt;script&gt;</description></item>'
        feed = self.root/'feed.xml'
        feed.write_text('<rss><channel>'+item+'</channel></rss>')
        history = self.root/'api/verification-history.json'
        row = dict(current=False,record_url=link,record_reference='growth10-history-2880001',observed_at='2026-10-10T06:06:01Z')
        for rows in ([], [dict(row,current=True)], [row,row], [dict(row,record_reference='other')]):
            history.write_text(json.dumps(dict(records=rows)))
            self.assertEqual(restore(self.root),0)
        history.write_text(json.dumps(dict(records=[row])))
        before = (feed.read_bytes(),history.read_bytes())
        self.assertEqual(restore(self.root),1)
        page = self.root/'verification-archive/2880001/index.html'
        self.assertIn('&lt;script&gt;',page.read_text())
        self.assertEqual(before,(feed.read_bytes(),history.read_bytes()))
        from archive_routes import directory_links
        directory_links(self.root)
        self.assertEqual(feed.read_text(),before[0].decode().replace(link,link+'/'))
        directory_links(self.root)
        self.assertEqual(feed.read_text(),before[0].decode().replace(link,link+'/'))
        page.write_text('Existing original')
        self.assertEqual(restore(self.root),0)
        self.assertEqual(page.read_text(),'Existing original')

    def test_distinct_records_survive_identical_card_cleanup(self):
        from direct_links import unique_current
        card = '<section id="current-record"><div class="current-projection-card">One</div></section>'
        self.assertEqual(unique_current(card+'<aside>history</aside>'+card),card+'<aside>history</aside>')
        conflict = card + card.replace('One','Two')
        self.assertEqual(unique_current(conflict),conflict)


if __name__ == '__main__':
    unittest.main()
