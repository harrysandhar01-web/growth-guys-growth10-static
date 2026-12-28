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
    const updated = html.replace(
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
    const marker = '<div class="archive-ledger-heading">';
    return html.replace(marker, section + marker);
  });
}
