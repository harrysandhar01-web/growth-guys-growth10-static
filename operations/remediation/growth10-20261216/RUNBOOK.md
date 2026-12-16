# GROWTH10 publication and recovery

This repository is the source for `https://growthguysgrowth10.ca`, including static publication, site-specific validation, and the independent GitHub acceptance/publication workflows. New remediation commits are tested on `remediation/growth10-20261216`; they have not been deployed. The original accepted December 16 observation remains unchanged.

## Four acceptance gates

1. **Observation:** genuine GROWTH10 checkout evidence, exact original timestamp, named product, applied code and displayed discount. A browser start, fixture, cart-only observation or failed merchant navigation does not pass.
2. **Validation:** substantive site-specific validation and original-evidence integrity. Owner manual evidence remains an optional authorized route, not an unattended-engine substitute.
3. **Publication:** the exact successful same-site acceptance artifact must pass independent GitHub owner/run/workflow/SHA binding before the publisher stages public projections. A Pages deployment and durable publication receipt are required.
4. **Public read-back:** independently fetched public pages, APIs, aliases, feeds, metadata and original evidence must agree. Execution success alone does not establish daily acceptance.

The automated publisher retains its successful-source and candidate conditions. Rehearsals without production acceptance artifacts cannot publish. GitHub source, workflow artifacts and accepted-record storage retain provenance. The Pages deployment removes operational packages, per-record audit JSON and validator receipts without deleting them from source. Publication diagnostics are never written inside `public/` or `.pages-deploy/`.

## Safe tests from a clean clone

Node 22, Python 3 and Git are sufficient for publisher/static tests. No browser, laptop, Manus subscription, account creation or payment details are needed for these tests.

```sh
gh repo clone harrysandhar01-web/growth-guys-growth10-static
cd growth-guys-growth10-static
git switch remediation/growth10-20261216
node --test scripts/test-publication-safety.mjs
python3 -B scripts/test-growth10-site-identity.py
python3 -B scripts/test-seo-current-dates.py
node scripts/test-pages-sanitizer.mjs
node scripts/test-checkout-publication-recovery.mjs
node scripts/prepare-pages-tree.mjs public .pages-deploy
node scripts/validate-canonical-snapshot.mjs .pages-deploy
node scripts/validate-seo-snapshot.mjs .pages-deploy
node scripts/validate-current-record-projection.mjs .pages-deploy
```

`prepare-pages-tree.mjs` rejects overlapping source/destination paths before any removal. Use a separate destination. The original current record and screenshots must remain byte-identical. Do not run `capture-canonical-snapshot.mjs` to replace accepted source or erase historical material.

## Existing dependencies and permissions

The repository uses GitHub Actions, GitHub-hosted Ubuntu runners, GitHub workflow artifacts and the existing GitHub Pages custom domain. Owner workflow identity is `harrysandhar01-web`; publication jobs are main-only. Publishers share the `pages` concurrency group with `cancel-in-progress: false`. Ordinary verification uses the existing copied independent runner, not an interactive Manus task or laptop extension. The parent owns updates to `tools/independent-runner`; this workstream has not changed that copy.

Publication requires `contents: write` only where records are committed, `actions: read` where exact source artifacts are authenticated, and `pages: write` plus `id-token: write` for Pages deployment. Environment approval requirements are controlled by the repository owner. No secret values belong in logs, screenshots, public assets or commits. No new paid service, purchase or recurring service was introduced. Existing GitHub quotas/billing policy remain the owner's responsibility; no claim of unlimited free capacity is made.

## Owner integration and publication

The parent must integrate the tested commits and authorize production deployment. Never push this branch directly to main. Validate the sanitized tree after integration, then use the established owner-on-main `deploy-pages.yml` or matching exact accepted-artifact publisher. No new checkout is needed merely to deploy corrected static projections.

`owner-publish-current-growth10.yml` is publication-only recovery. `select-existing-publication.mjs` requires a qualifying published/owner-accepted GROWTH10 checkout record, exact equality with its retained record, matching state and original screenshot hash. It never collects or accepts evidence. If any check fails, stop; do not relabel or overwrite the accepted record.

After deployment, run the existing `confirm-live-publication.mjs` through the owner workflow. It compares the sanitized tree with ordinary and uncached live GET responses and retains the full URL-by-URL receipt. Deployments use new Pages artifacts; no explicit global CDN purge is available or proven. An uncached GET does not prove every edge has been invalidated.

## Known blockers

The real GitHub catalog diagnostic `49898646532` returned HTTP 403, title “Just a moment…”, at `2026-12-16T20:36:17.147Z`. Do not repeat merchant access attempts or bypass restrictions. No unattended checkout success is asserted. An authorized merchant route/API or owner-approved access arrangement is still required.

GitHub Pages reports `https_enforced: false`. Earlier PUT attempts returned 403, “Resource not accessible by integration”. The deployment workflow now reads and reports that setting without repeating the prohibited mutation. The owner must enable Enforce HTTPS in repository Pages settings; no domain/DNS/configuration mutation was performed here.

The repository is currently public and main is not protected, as returned by read-only GitHub API inspection. Repository visibility/protection changes require owner decision; no administrative setting was changed. Source audit JSON already retained in GitHub is not made confidential by removing it from Pages. All retained material in this workstream is non-secret operational evidence.

Search Console performance, Google-selected canonicals and indexing acknowledgements are unavailable. Technical identity improvements do not prove ranking or Google AI-answer gains. Historical `/records/2026-10-27/` and `/records/2026-10-29/` links are missing local targets; they are inside preserved historical record pages and were not rewritten. The two confirmed missing guide links were repaired to existing relevant guides.

## Rollback and recovery

Keep baseline `03ef5000bb966abe50f34acf0383374d1e2937fd` and the last authorized Pages deployment reference. To roll back code, create an owner-reviewed revert of the remediation commits, keeping current accepted records, subscriber/customer data and historical evidence out of the rollback diff. Do not reset main or restore a stale entire public snapshot over newer observations.

Retain original acceptance/source artifacts and evidence hashes in GitHub. Publication failures preserve evidence and private diagnostics; bounded retry or publication-only recovery may reuse the exact accepted record. Credential failures and merchant security restrictions require escalation, not endless retries. Owner-approved rollback/deployment and public acceptance of these branch changes have not been executed by this workstream.
