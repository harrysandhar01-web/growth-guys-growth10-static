import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const ORIGINAL = 'https://files.manuscdn.com/user_upload_by_module/session_file/310519663819003437/ssmeiZHcrGAQgRPL.webp';
export const LOCAL = '/media/growth10-verification-desk-original.webp';
export const ORIGINAL_SHA256 = '8d8f9cf5af479f8cf44146fc57a863023405c1fb940304f4e3ea8fad4347823e';
export function selfHostCurrentMedia(root) {
  const pages = ['index.html', 'how-we-verify/index.html'];
  const referenced = pages.some(relative => {
    const file = path.join(root, relative);
    return fs.existsSync(file) && [ORIGINAL, LOCAL].some(url => fs.readFileSync(file, 'utf8').includes(url));
  });
  if (!referenced) return { site: 'GROWTH10', status: 'no_current_media_reference', referencesReplaced: 0 };
  const file = path.join(root, LOCAL);
  if (!fs.existsSync(file) || createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== ORIGINAL_SHA256) throw Error('growth10_original_media_integrity_required');
  let referencesReplaced = 0;
  for (const relative of pages) {
    const file = path.join(root, relative);
    if (!fs.existsSync(file)) continue;
    const before = fs.readFileSync(file, 'utf8');
    const hits = before.split(ORIGINAL).length - 1;
    const after = before.replaceAll(ORIGINAL, LOCAL);
    if (after !== before) fs.writeFileSync(file, after);
    referencesReplaced += hits;
  }
  return { site: 'GROWTH10', referencesReplaced, currentPagesOnly: ['/', '/how-we-verify/'], originalImageSha256: ORIGINAL_SHA256, originalPixelsReencoded: false, historicalPagesModified: false, evidenceModified: false };
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) console.log(JSON.stringify(selfHostCurrentMedia(process.argv[2] || 'public')));
