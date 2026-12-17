// Read-only evidence, not a new acceptance rule or a field-performance claim.
export async function collectCurrentFontEvidence(page, origin, blockedRequests = []) {
  const evidence = await page.evaluate(async expectedOrigin => {
    await document.fonts.ready;
    const families = new Set(['Inter', 'JetBrains Mono', 'Playfair Display']);
    const faces = [...document.fonts].filter(face => families.has(face.family.replace(/^['"]|['"]$/g, ''))).map(face => ({
      family: face.family, style: face.style, weight: face.weight,
      display: face.display, unicodeRange: face.unicodeRange, status: face.status
    }));
    const resources = performance.getEntriesByType('resource').filter(entry => {
      const url = new URL(entry.name, location.href);
      return url.origin === expectedOrigin && url.pathname.startsWith('/fonts/growth10/');
    }).map(entry => ({ url: entry.name, initiatorType: entry.initiatorType, durationMs: entry.duration,
      transferSize: entry.transferSize, encodedBodySize: entry.encodedBodySize, decodedBodySize: entry.decodedBodySize }));
    const googleResourceEntries = performance.getEntriesByType('resource').filter(entry => ['fonts.googleapis.com', 'fonts.gstatic.com'].includes(new URL(entry.name, location.href).hostname)).map(entry => entry.name);
    return { fontFaceSetStatus: document.fonts.status, faces, loadedFaces: faces.filter(face => face.status === 'loaded').length,
      localResources: resources, googleResourceEntries, unusedSubsetFacesNeedNotLoad: true,
      observationScope: 'this_browser_document_not_production_field_performance' };
  }, origin);
  evidence.googleRequestsBlockedBeforeNetwork = blockedRequests.filter(item => {
    try { return ['fonts.googleapis.com', 'fonts.gstatic.com'].includes(new URL(item.url).hostname); } catch { return false; }
  });
  return evidence;
}
