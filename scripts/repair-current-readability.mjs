import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Only the two current code surfaces. Keep all evidence, JSON and archive bytes intact.
export const readabilityStyle = '<style data-growth10-current-readability="1">main .mt-2.text-xs[class*="0.65_0.01_80"],main .mt-2.text-xs[style*="0.65 0.01 80"]{color:#625f57!important}</style>';
export const historySpacingStyle = '<style data-growth10-history-link-spacing="1">#growth10-history>p:last-child{display:flex;flex-wrap:wrap;gap:12px}#growth10-history>p:last-child>a{display:inline-flex;align-items:center;min-height:44px;margin-left:0!important;padding:8px 0}</style>';
export function repairCurrentReadability(root) {
  const changed = [];
  for (const relative of ['index.html', 'growth10/index.html']) {
    const file = path.join(root, relative);
    if (!fs.existsSync(file)) continue;
    const original = fs.readFileSync(file, 'utf8');
    if (!original.includes('https://growthguysgrowth10.ca/')) continue; // unrelated isolated fixture
    if (!/<\/head>/i.test(original)) throw Error('current_readability_head_missing:' + relative);
    const markers = original.match(/<style data-growth10-current-readability="1">[\s\S]*?<\/style>/g) || [];
    if (markers.length > 1 || (markers.length && markers[0] !== readabilityStyle)) throw Error('current_readability_style_drift:' + relative);
    if (markers.length) continue;
    fs.writeFileSync(file, original.replace(/<\/head>/i, readabilityStyle + '</head>'));
    changed.push(relative);
  }
  const home = path.join(root, 'index.html');
  const clearance = '<style data-growth10-mobile-footer-clearance="1">@media(max-width:767px){body{padding-bottom:100px}}</style>';
  if (fs.existsSync(home)) {
    const html = fs.readFileSync(home, 'utf8');
    if (html.includes('https://growthguysgrowth10.ca/') && !html.includes(clearance)) {
      if (html.includes('data-growth10-mobile-footer-clearance')) throw Error('mobile_footer_clearance_style_drift');
      fs.writeFileSync(home, html.replace(/<\/head>/i, clearance + '</head>'));
      if (!changed.includes('index.html')) changed.push('index.html');
    }
  }
  if (fs.existsSync(home)) {
    const html = fs.readFileSync(home, 'utf8');
    if (html.includes('id="growth10-history"') && html.includes('https://growthguysgrowth10.ca/')) {
      const markers = html.match(/<style data-growth10-history-link-spacing="1">[\s\S]*?<\/style>/g) || [];
      if (markers.length > 1 || (markers.length && markers[0] !== historySpacingStyle)) throw Error('history_link_spacing_style_drift');
      if (!markers.length) {
        fs.writeFileSync(home, html.replace(/<\/head>/i, historySpacingStyle + '</head>'));
        if (!changed.includes('index.html')) changed.push('index.html');
      }
    }
  }
  return { status: 'current_readability_repaired', changed, textOrRecordEdited: false };
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) console.log(JSON.stringify(repairCurrentReadability(path.resolve(process.argv[2] || 'public'))));
