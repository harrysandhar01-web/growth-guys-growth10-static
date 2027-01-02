// Apply only to the disposable Pages tree. Keep accepted records and feeds intact.
import fs from 'node:fs';
import path from 'node:path';

export function linkPublishedPages(root) {
  const file = rel => path.join(root, rel);
  const origin = 'https://growthguysgrowth10.ca';
  if (!fs.existsSync(file('sitemap.xml'))) return;
  const sitemap = fs.readFileSync(file('sitemap.xml'), 'utf8');
  const routes = new Set([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)]
    .map(m => m[1]).filter(url => url.startsWith(origin + '/')).map(url => url.slice(origin.length)));
  const exists = route => /^\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*\/$/i.test(route)
    && fs.existsSync(file(route + 'index.html'));
  function edit(route, transform) {
    if (!exists(route)) return;
    const target = file(route + 'index.html');
    const html = fs.readFileSync(target, 'utf8');
    const updated = transform(html);
    if (updated !== html) fs.writeFileSync(target, updated);
  }

  // Removing an expired homepage announcement must not orphan its archive.
  // Link the history separately from verified checkout records.
  const updates = '/owner-updates/';
  if (routes.has(updates) && exists(updates)) {
    const link = (html, route, label) => html.includes('href="' + route + '"') ? html :
      html.replace(/<\/body>/i, () => '<p><a href="' + route + '">' + label + '</a></p></body>');
    // Leave enough scroll space for the final link above the fixed mobile CTA.
    edit('/about/', html => link(html, updates, 'Owner update archive').replace(
      '<p><a href="/owner-updates/">Owner update archive</a></p>',
      '<style>@media(max-width: 1023px){#owner-archive-link{padding-bottom:calc(8rem + env(safe-area-inset-bottom, 0px))}}</style>' +
      '<p id="owner-archive-link" style="text-align:center"><a style="display:inline-flex;align-items:center;min-height:44px;text-decoration:underline" href="/owner-updates/">Owner update archive</a></p>'
    ));
    edit(updates, html => {
      for (const route of routes) {
        if (/^\/owner-updates\/owner-\d+\/$/.test(route) && exists(route))
          html = link(html, route, 'View archived owner update');
      }
      return html;
    });
  }

  // Resolve legacy redirects directly. Operational pages keep their sitemap policy.
  const aliases = {
    "/guides/growth10-owner-at-checkout-meaning/": "/guides/growth10-verified-at-checkout-meaning/",
    "/guides/growth10-cart-record-public-record/": "/guides/growth10-cart-observation-public-record/",
    "/guides/growth10-record-time-vs-publication-time/": "/guides/growth10-observation-time-vs-publication-time/"
  };
  const operational = new Set([]);
  for (const hub of ['/guides/', '/editorials/']) {
    edit(hub, html => html.replace(/<a\b[^>]*>/gi, tag =>
      tag.replace(/(\shref=")(\/[a-z0-9_/-]+)"/i, (attr, prefix, href) => {
        const dir = href.endsWith('/') ? href : href + '/';
        const target = aliases[dir] || dir;
        return (routes.has(target) || operational.has(target)) && exists(target)
          ? prefix + target + '"' : attr;
      })));
  }
  // Keep the screenshot already paired with each missing numeric record.
  const home = file('index.html');
  if (fs.existsSync(home)) {
    const html = fs.readFileSync(home, 'utf8');
    // Some retained observations have public JSON only. A directory alone
    // does not establish that Pages can serve an HTML record.
    const calendar = html.replace(
      /<a href="\/verification-archive\/(growth10-observed-\d{8}-\d{6})\/?">View record<\/a>/g,
      (link, ref) => {
        const route = '/verification-archive/' + ref + '/';
        const json = route + 'record.json';
        if (exists(route) || !fs.existsSync(file(json))) return link;
        const record = JSON.parse(fs.readFileSync(file(json), 'utf8'));
        return record.code === 'GROWTH10' && record.record_reference === ref
          ? '<a href="' + json + '">View record (JSON)</a>' : link;
      });
    const updated = calendar.replace(
      /<a href="(\/verification-archive\/\d+)">View record<\/a> <a href="(\/manus-storage\/verification-events\/[\w/-]+\.(?:png|jpg))">Screenshot<\/a>/g,
      (links, record, image) => exists(record + '/') || !fs.existsSync(file(image))
        ? links : '<a href="' + image + '">View record screenshot</a>');
    if (updated !== html) fs.writeFileSync(home, updated);
  }

  const rows = [];
  for (const route of routes) {
    const match = route.match(/^\/(?:owner-records|verification-archive)\/growth10-(?:owner|observed|checkout)(?:-date)?-(\d{4})(\d{2})(\d{2})[a-z0-9-]*\/$/);
    if (!match || !exists(route)) continue;
    const date = match.slice(1).join('-');
    rows.push({date, route});
    // Two legacy links point to absent source pages. A same-day observation
    // can be a different transaction. Offer only this record's own public JSON.
    if (['2026-10-27', '2026-10-29'].includes(date) && route.startsWith('/owner-records/')
        && !exists('/records/' + date + '/') && fs.existsSync(file(route + 'record.json'))) {
      const record = JSON.parse(fs.readFileSync(file(route + 'record.json'), 'utf8'));
      if (record.record_url === route && record.code === 'growth10'.toUpperCase()) {
        edit(route, html => html.replace('<a href="/records/' + date + '/">View evidence</a>',
          'Original link unavailable. <a href="' + route + 'record.json">Read the archived record (JSON)</a>'));
      }
    }
  }
  rows.sort((a, b) => b.date.localeCompare(a.date) || b.route.localeCompare(a.route));
  edit('/verification-archive/', html => {
    if (!rows.length || html.includes('id="dated-record-links"')) return html;
    const months = new Map();
    for (const {date, route} of rows) {
      const month = date.slice(0, 7);
      if (!months.has(month)) months.set(month, []);
      const ref = route.slice(0, -1).split('-').pop();
      months.get(month).push('<li><a style="text-decoration:underline" href="' + route + '">' +
        date + ' · ' + (route.startsWith('/owner') ? 'Record ' : 'Observation ') + ref + '</a></li>');
    }
    const groups = [...months].map(([month, links]) =>
      '<details style="margin:.75rem 0"><summary style="cursor:pointer">' +
      new Date(month + '-01T00:00Z').toLocaleString('en-CA', {month:'long', year:'numeric', timeZone:'UTC'}) +
      ' (' + links.length + ')</summary><ul style="line-height:2;columns:16rem">' + links.join('') + '</ul></details>');
    const section = '<section id="dated-record-links" style="margin:1.5rem auto;padding:1rem;max-width:68rem">' +
      '<h2 style="font-size:1.4rem;font-weight:700">Browse GROWTH10 records by month</h2>' +
      '<p>Choose a month to open a dated entry. Each entry describes a single check. Eligibility can change.</p>' +
      groups.join('') + '</section>';
    // The app replaces #root at startup. Keep the crawlable list outside it.
    const marker = '<div id="root">';
    const state = html.match(/window\.__RQ_STATE__\s*=\s*(\{.*?\});<\/script>/s);
    if (!state || !html.includes(marker)) return html;
    const queries = JSON.parse(state[1]).json.queries;
    const entries = queries.flatMap(q => Array.isArray(q.state.data) ? q.state.data : []);
    const history = [];
    for (const {id, executedAt, screenshotUrl} of entries) {
      if (!Number.isSafeInteger(id) || !/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(executedAt)) continue;
      const image = /^\/manus-storage\/verification-events\/[\w/-]+\.(png|jpg|webp)$/.test(screenshotUrl)
        && fs.existsSync(file(screenshotUrl))
        ? '<a href="' + screenshotUrl + '">View screenshot</a>' : 'No screenshot linked';
      history.push('<li style="scroll-margin-top:6rem" id="check-' + id + '">Record ' + id +
        ' · <time>' + executedAt + '</time> · ' + image + '</li>');
    }
    const legacy = '<section style="max-width:68rem;margin:auto;padding:1rem;line-height:2">' +
      '<h2>Earlier cart observations</h2><ul>' + history.join('') + '</ul></section>';
    // The app can redraw its list. Preserve native fragment navigation on redraw.
    const binding = `<script>
      (() => {
        const root = document.getElementById('root');
        const initial = /^#check-[0-9]+$/.test(location.hash) ? location.hash : '';
        let pending = Boolean(initial);
        function bindRecords() {
          for (const a of root.querySelectorAll('a[href^="/verification-archive/"]')) {
            const id = a.getAttribute('href').split('/')[2];
            if (!/^[0-9]+$/.test(id) || !document.getElementById('check-' + id)) continue;
            a.setAttribute('href', '#check-' + id);
          }
          // Restore a deep link once the client has built the archive above it.
          if (pending && root.querySelector('a[href="#' + initial.slice(1) + '"]')) {
            pending = false;
            requestAnimationFrame(() => requestAnimationFrame(() => {
              if (location.hash === initial) document.querySelector(initial)?.scrollIntoView();
            }));
          }
        }
        root.addEventListener('click', event => {
          if (event.target.closest('a[href^="#check-"]')) event.stopPropagation();
        }, true);
        new MutationObserver(bindRecords).observe(root, {childList:true, subtree:true});
        bindRecords();
      })();
    </script>`;
    return html.replace(marker, section + marker).replace('</body>', legacy + binding + '</body>');
  });

  // Old numeric redirect pages land at the archive without selecting a record.
  if (fs.existsSync(home) && exists('/verification-archive/')) {
    const archive = fs.readFileSync(file('verification-archive/index.html'), 'utf8');
    const html = fs.readFileSync(home, 'utf8');
    const linked = html.replace(/href="\/verification-archive\/(\d+)\/?"/g, (attr, id) =>
      archive.includes('id="check-' + id + '"') ? 'href="/verification-archive/#check-' + id + '"' : attr);
    if (linked !== html) fs.writeFileSync(home, linked);
  }
}
