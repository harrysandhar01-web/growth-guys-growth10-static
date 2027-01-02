import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ROUTES = ['index.html', 'growth10/index.html', 'how-we-verify/index.html', 'about/index.html'];
export const LOCAL = '/fonts/growth10/fonts.css';
export const MANIFEST_SHA256 = '9f920ffb83bd9a5251067bd903f73b4321e2ce83a41fb58881f96749c7b82754';
const provenance = fileURLToPath(new URL('../assets/growth10-fonts/', import.meta.url));
export const sha256 = value => createHash('sha256').update(value).digest('hex');

// Refuse symlinks at the selected root, route/asset directories and file itself.
// No copy, download, subset generation, re-encoding or network operation occurs here.
function regularFile(root, relative) {
  root = path.resolve(root);
  if (fs.lstatSync(root).isSymbolicLink() || !fs.statSync(root).isDirectory()) throw Error('font_root_symlink_or_not_directory');
  let file = root;
  const parts = relative.split('/');
  for (const [index, part] of parts.entries()) {
    if (!part || part === '.' || part === '..') throw Error('font_invalid_relative_path');
    file = path.join(file, part);
    const info = fs.lstatSync(file);
    if (info.isSymbolicLink()) throw Error('font_symlink_refused:' + relative);
    if (index < parts.length - 1 ? !info.isDirectory() : !info.isFile()) throw Error('font_regular_file_required:' + relative);
  }
  return file;
}
function readPinned(root, relative, expected) {
  const bytes = fs.readFileSync(regularFile(root, relative));
  if (sha256(bytes) !== expected) throw Error('font_integrity_required:' + relative);
  return bytes;
}
export function validateFontAssets(root) {
  const manifest = JSON.parse(readPinned(provenance, 'manifest.json', MANIFEST_SHA256));
  const original = readPinned(provenance, 'google-fonts-original.css', manifest.originalCss.sha256).toString('utf8');
  const response = JSON.parse(fs.readFileSync(regularFile(provenance, 'google-fonts-response.json'), 'utf8'));
  if (JSON.stringify(response) !== JSON.stringify(manifest.originalCss)) throw Error('font_original_response_integrity_required');
  let expected = original;
  for (const font of manifest.fonts) {
    const url = new URL(font.url);
    if (url.protocol !== 'https:' || url.hostname !== 'fonts.gstatic.com' || url.search || url.hash || !/\.(woff2?|woff)$/.test(url.pathname)) throw Error('font_trusted_source_required');
    const bytes = readPinned(root, 'fonts/growth10/' + font.filename, font.sha256);
    if (bytes.length !== font.bytes || !['wOF2', 'wOFF'].includes(bytes.subarray(0, 4).toString())) throw Error('font_original_binary_required');
    expected = expected.replaceAll(font.url, '/fonts/growth10/' + font.filename);
  }
  const actual = readPinned(root, 'fonts/growth10/fonts.css', manifest.localCss.sha256).toString('utf8');
  if (actual !== expected || actual.includes('https://') || (actual.match(/@font-face\b/g) || []).length !== 82) throw Error('font_exact_css_declarations_required');
  for (const license of manifest.licenses) {
    readPinned(provenance, license.filename, license.sha256);
    readPinned(root, 'fonts/growth10/' + license.filename, license.sha256);
  }
  return manifest;
}

// Skip comments and raw-text script/style elements so a serialized tag is never edited.
const tokens = /<!--[\s\S]*?-->|<script\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/script\s*>|<style\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/style\s*>|<link\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
function attributes(tag) {
  const values = new Map();
  for (const match of tag.slice(5).matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    const key = match[1].toLowerCase();
    if (values.has(key)) throw Error('font_duplicate_link_attribute');
    values.set(key, (match[2] ?? match[3] ?? match[4] ?? '').replaceAll('&amp;', '&'));
  }
  return values;
}
export function replaceFontLinks(html, originalUrl, fontUrls = []) {
  const removals = [];
  let originalStylesheets = 0, localStylesheets = 0;
  for (const match of html.matchAll(tokens)) {
    if (!/^<link\b/i.test(match[0])) continue;
    const attrs = attributes(match[0]), href = attrs.get('href'), rel = (attrs.get('rel') || '').toLowerCase();
    if (href === LOCAL) {
      if (rel !== 'stylesheet') throw Error('font_local_stylesheet_rel_required');
      localStylesheets++;
      continue;
    }
    const stylesheet = href === originalUrl && rel === 'stylesheet';
    const preconnect = ['https://fonts.googleapis.com', 'https://fonts.gstatic.com'].includes(href) && rel === 'preconnect';
    const preload = (href === originalUrl || fontUrls.includes(href)) && rel === 'preload';
    if (stylesheet || preconnect || preload) {
      if (stylesheet) originalStylesheets++;
      const lineStart = html.lastIndexOf('\n', match.index - 1) + 1;
      const end = match.index + match[0].length;
      const nextBreak = html.indexOf('\n', end);
      const lineEnd = nextBreak === -1 ? html.length : nextBreak;
      const standaloneRemovedTag = !stylesheet && /^[\t ]*$/.test(html.slice(lineStart, match.index)) && /^[\t \r]*$/.test(html.slice(end, lineEnd));
      removals.push({ start: standaloneRemovedTag ? lineStart : match.index, end, replacement: stylesheet ? `<link rel="stylesheet" href="${LOCAL}" />` : '' });
    } else if (href && /(?:fonts\.googleapis\.com|fonts\.gstatic\.com)/i.test(href)) throw Error('font_unrecognized_google_dependency');
  }
  if (originalStylesheets === 0 && localStylesheets === 0 && removals.length === 0) return { html, tagsRemoved: 0, referenced: false };
  if (originalStylesheets + localStylesheets !== 1 || (localStylesheets && removals.length)) throw Error('font_exactly_one_stylesheet_required');
  let after = html;
  for (const item of removals.reverse()) after = after.slice(0, item.start) + item.replacement + after.slice(item.end);
  return { html: after, tagsRemoved: removals.length, referenced: true };
}
export function selfHostCurrentFonts(root, { checkOnly = false } = {}) {
  root = path.resolve(root);
  const manifest = JSON.parse(readPinned(provenance, 'manifest.json', MANIFEST_SHA256));
  const url = manifest.originalCss.requestedUrl;
  const plans = [];
  for (const relative of ROUTES) {
    // Small unrelated preparation fixtures remain valid; any real font reference
    // opts into the full four-route and exact-asset contract below.
    if (!fs.existsSync(path.join(root, relative))) continue;
    const file = regularFile(root, relative), before = fs.readFileSync(file, 'utf8');
    const result = replaceFontLinks(before, url, manifest.fonts.map(font => font.url));
    plans.push({ relative, file, before, ...result });
  }
  if (!plans.some(plan => plan.referenced)) return { site: 'GROWTH10', status: 'no_current_font_reference', tagsRemoved: 0 };
  if (plans.length !== ROUTES.length || plans.some(plan => !plan.referenced)) throw Error('font_exact_four_current_routes_required');
  validateFontAssets(root);
  const files = plans.map(plan => ({ relative: plan.relative, beforeSha256: sha256(plan.before), afterSha256: sha256(plan.html), tagsRemoved: plan.tagsRemoved, changed: plan.before !== plan.html }));
  // Complete validation before the first write, including missing/symlink assets.
  if (!checkOnly) for (const plan of plans) if (plan.before !== plan.html) fs.writeFileSync(plan.file, plan.html);
  return { site: 'GROWTH10', status: checkOnly ? 'checked_not_written' : 'self_hosted_current_fonts', routes: manifest.routes, files, tagsRemoved: files.reduce((sum, file) => sum + file.tagsRemoved, 0), localStylesheets: 4, fontFaceCount: manifest.fontFaceCount, uniqueFontCount: manifest.uniqueFontCount, fontBytes: manifest.fontBytes, fontBinariesModified: false, archivesModified: false, acceptedRecordsModified: false, evidenceModified: false };
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) console.log(JSON.stringify(selfHostCurrentFonts(process.argv[2] || 'public', { checkOnly: process.argv.includes('--check') })));
