# GROWTH10 static privacy and metadata remediation

Implementation branch: `seo/growth10-recovery-20261216`. Base: `c5f4a6777efb69b088cb41c118064e8a8bf344ba`. This change does not deploy, collect checkout evidence, accept another observation, submit an order/payment, or change schedules, Triggers or the independent runner.

## Implemented

The current projector normalizes page-specific titles, descriptions, social metadata, WebPage names, Article headlines and current breadcrumb labels. It retains the substantive About consumer identity guide and the approved home H1: **Growth Guys Promo Code GROWTH10 — 10% Off, Verified Daily at Checkout**. Noindex redirect aliases are not treated as current indexable content. The two incorrect guide hrefs now point to `/guides/verification-history-reading/` and `/guides/growth-guys-growth10-promo-code-savings/`.

The publisher has stable `#publisher` / `#website` / canonical `#webpage` identifiers and `en-CA` language. Merchant socials no longer identify this publisher. Static and runtime disclosure explains common ownership of GROWTH10, VIP10 and Peptide Index, possible affiliate compensation, non-merchant identity and lack of independent third-party endorsement. Runtime labels no longer claim sitewide eligibility or independent editorial/associated-site verification. The code reduction is merchandise-subtotal savings, not an order-total reduction. The unpriced runtime Offer is replaced by a factual code Thing.

A shared explicit public hydration allowlist removes `method`, `paymentMethodSelected`, `paymentMethodChanged`, `scope` and unknown fields. A public verification label and the current answer preserve the displayed facts. The Pages sanitizer independently applies the same allowlist to the latest query, preserving unrelated archive-query bytes and date metadata. Unknown unit/line pricing is omitted, not replaced by whole-cart subtotal. Explicit accepted item pricing remains supported. The runtime repair emits a separate current asset; the original compiled archive asset is not overwritten. Future projector runs repair the original asset when no emitted current runtime is provided.

## Prepared-output measurements

165 current **indexable** HTML pages were measured; noindex redirects and historical record detail pages were excluded. Before → after: broken guide hrefs **2 → 0**; publishers with merchant `sameAs` **148 → 0**; current schema-label mismatches **381 → 0**; truncated titles **88 → 0**; social-title mismatches **107 → 0**; social-description mismatches **314 → 0**; operational latest-hydration keys **616 → 0**; invented item-pricing entries **154 → 0**. Duplicate current descriptions remained **0 → 0** on prepared output.

The existing prepared SEO gate reports **215** sitemap pages, **215** unique titles, **215** unique descriptions and **0** issues both before and after. The earlier 174 raw-source issues are not a deployment-defect count. Reprojection reports **155** current projection routes and **0** files updated on the repeat run.

## Preserved original evidence

Current record: [growth10-checkout-20261216052300-49726806857](https://growthguysgrowth10.ca/owner-records/growth10-checkout-20261216052300-49726806857/). Original [checkout JPEG](https://growthguysgrowth10.ca/evidence/growth10-checkout-20261216052300-49726806857/checkout.jpg).

`public/api/current-record.json` SHA-256 remains `2b0e8d179391d2b683bd5368d0f75e48a28a08744fd3c2ac0488aa3c7c3f9bbb`; original JPEG SHA-256 remains `333a49580d06f31fff437cd32a311a0ecf18d4643ceea972f896d6822f60b5fc`. Observation `2026-12-16T05:23:00.000Z` and publication `2026-12-16T05:29:25.868Z` remain unchanged. hCG quantity 3 has CAD 240.00 subtotal, CAD 24.00 code savings, CAD 20.00 shipping, CAD 21.60 Interac savings and CAD 214.40 displayed total; unit prices are unknown. All 257 protected JSON/JPEG/evidence/archive source files retain their bytes and filesystem modification timestamps.

## Commands and results

Run from the repository root. `OUT` is a private disposable sibling directory, never the source tree.

```bash
python3 -B scripts/repair-current-checkout-runtime.py --apply
python3 -B scripts/project-current-checkout-copy.py
node scripts/prepare-pages-tree.mjs public "$OUT"
node scripts/validate-canonical-snapshot.mjs public
node scripts/validate-current-record-projection.mjs public
node scripts/validate-canonical-snapshot.mjs "$OUT"
node scripts/validate-seo-snapshot.mjs "$OUT"
node scripts/validate-current-record-projection.mjs "$OUT"
node scripts/test-pages-sanitizer.mjs
node --test scripts/test-public-projection-contract.mjs
python3 -B scripts/test-homepage-proof.py public "$OUT"
python3 -B scripts/test-seo-current-dates.py
python3 -B scripts/test-growth10-static-privacy.py "$OUT"
python3 -B scripts/repair-current-checkout-runtime.py --test
python3 -B scripts/test-growth10-browser-identity.py "$OUT"
node --test scripts/test-publication-safety.mjs
node scripts/test-manual-checkout-publication.mjs
git diff --check
```

Every final regression returned exit 0. The isolated Chromium test starts its own loopback HTTP server and disposable browser profile, disables external hostname resolution, and checks home/current/About/method DOM identity, social metadata through the existing runtime, no priced Offer, approved H1 and retained consumer guide. It does not operate the shared browser. All fixtures are tests, not genuine production acceptance.

## Live baseline and handoff

Harmless direct HTTPS reads of home/About/method/current/two guide pages failed at TLS with curl code 35 and HTTP 000. Stateless public extraction succeeded for the homepage at December 17 00:21:53 UTC (December 16 local task time), showing the retained hCG amounts and date, approved H1 and existing common-ownership disclosure. Public method-page extraction succeeded at 00:31:46 UTC, showing the same record and the old editorial-independence/associated-source wording. Neither extraction verifies browser runtime or raw head metadata. No merchant request was made.

Parent must integrate the implementation branch, dispatch the existing Pages workflow and read back raw live HTML plus browser identity after deployment. Live acceptance, Google-selected canonical and ranking/AI-performance attribution remain external verification work; no rank guarantee or new acceptance claim is made here.
