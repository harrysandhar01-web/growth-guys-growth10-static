import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const origin = 'https://growthguysgrowth10.ca';
export const hubRelative = 'guides/index.html';
export const sectionId = 'growth10-checkout-reading-guides';
// Labels reflect the existing target titles and visible reader questions. No
// checkout fact, timestamp, accepted record or historical page is projected here.
export const guideLinks = Object.freeze([
  { href: '/growth10-offer-status-and-checkout-help/',
    label: 'GROWTH10 Offer Status & Checkout Help',
    description: 'Check unconfirmed offer terms and the steps to follow when a code does not apply.' },
  { href: '/guides/growth10-cart-observation-public-record/',
    label: 'How a Cart Record Becomes a Reader-Checkable Record',
    description: 'Follow a dated summary to its method and preserved evidence, with the limits in view.' },
  { href: '/guides/growth10-observation-time-vs-publication-time/',
    label: 'Record Time and Publication Time Are Not Interchangeable',
    description: 'Identify when the cart event happened rather than when its record was published or retrieved.' },
  { href: '/guides/growth10-verified-at-checkout-meaning/',
    label: '“Verified at Checkout” Means One Dated Record, Not a Guarantee',
    description: 'Understand why a pre-payment check does not establish universal eligibility or a completed purchase.' }
]);
const escape = value => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const decode = value => value.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#(?:x([0-9a-f]+)|(\d+));/gi,
  (_, hex, decimal) => String.fromCodePoint(parseInt(hex || decimal, hex ? 16 : 10)));
const plain = value => decode(value.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
function attributes(tag) {
  return Object.fromEntries([...tag.matchAll(/([\w:-]+)\s*=\s*["']([^"']*)["']/g)]
    .map(([, key, value]) => [key.toLowerCase(), decode(value)]));
}
export function assertIdentity(html, href) {
  const canonicals = [...html.matchAll(/<link\b[^>]*>/gi)].map(match => attributes(match[0]))
    .filter(tag => tag.rel?.split(/\s+/).includes('canonical'));
  if (canonicals.length !== 1 || canonicals[0].href !== origin + href) {
    throw new Error('guide_hub_canonical_identity_mismatch:' + href);
  }
  const robots = [...html.matchAll(/<meta\b[^>]*>/gi)].map(match => attributes(match[0]))
    .filter(tag => ['robots', 'googlebot', 'bingbot'].includes(tag.name?.toLowerCase()));
  if (!robots.some(tag => /\bindex\b/i.test(tag.content || '')) ||
      robots.some(tag => /\b(?:noindex|nofollow|none)\b/i.test(tag.content || ''))) {
    throw new Error('guide_hub_target_not_indexable:' + href);
  }
}
export const guideSection = '\n<section id="' + sectionId + '" aria-labelledby="' + sectionId + '-heading" '
  + 'style="max-width:1120px;margin:1.5rem auto;padding:1.25rem;border:1px solid #c8dacf;border-radius:14px;background:#f6faf7;color:#173b28">'
  + '<h2 id="' + sectionId + '-heading" style="font-size:1.5rem;font-weight:700;margin:0 0 .75rem">Offer help and reading checkout records</h2>'
  + '<p>Use these guides to separate offer terms from a dated checkout result and understand what the record can show.</p>'
  + '<ul style="list-style:disc;padding-left:1.5rem;margin-top:.75rem">'
  + guideLinks.map(link => '<li style="margin:.75rem 0"><a href="' + link.href
    + '" style="color:#145a36;text-decoration:underline;font-weight:600">' + escape(link.label)
    + '</a> — ' + escape(link.description) + '</li>').join('') + '</ul></section>\n';

export function repairGuidesHubLinks(html) {
  assertIdentity(html, '/guides/');
  // Remove nothing: an existing owned section must be exactly the expected copy.
  // Fail closed on drift instead of replacing a potentially edited source span.
  if (html.includes(sectionId)) {
    if (html.split(guideSection).length !== 2 || html.replace(guideSection, '').includes(sectionId)) {
      throw new Error('guide_hub_owned_section_drift');
    }
    return html;
  }
  const headings = [...html.matchAll(/<h1\b[^>]*>[\s\S]*?<\/h1>/gi)];
  if (headings.length !== 1 || plain(headings[0][0]) !== 'Guides') {
    throw new Error('guide_hub_heading_identity_mismatch');
  }
  const at = headings[0].index + headings[0][0].length;
  return html.slice(0, at) + guideSection + html.slice(at);
}

export function repairGuidesHubTree(directory) {
  const hub = path.join(directory, hubRelative);
  // Some isolated publication fixtures omit the guide hub. Never create a page.
  if (!fs.existsSync(hub)) return { status: 'hub_absent', filesUpdated: 0 };
  for (const link of guideLinks) {
    const file = path.join(directory, link.href.slice(1), 'index.html');
    if (!fs.existsSync(file)) throw new Error('guide_hub_target_missing:' + link.href);
    const html = fs.readFileSync(file, 'utf8');
    assertIdentity(html, link.href);
    const heading = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    if (!heading || plain(heading[1]) !== link.label) throw new Error('guide_hub_target_heading_mismatch:' + link.href);
  }
  const original = fs.readFileSync(hub, 'utf8');
  const repaired = repairGuidesHubLinks(original);
  if (repaired !== original) fs.writeFileSync(hub, repaired);
  return { status: repaired === original ? 'already_present' : 'guide_links_inserted', filesUpdated: Number(repaired !== original) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length > 3) throw new Error('guide_hub_unexpected_arguments');
  const directory = path.resolve(process.argv[2] || fileURLToPath(new URL('../public', import.meta.url)));
  console.log(JSON.stringify(repairGuidesHubTree(directory)));
}
