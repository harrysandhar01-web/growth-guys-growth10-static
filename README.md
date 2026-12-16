# GROWTH10 GitHub-owned publication

This repository retains source for the GROWTH10 site at `https://growthguysgrowth10.ca`, including static content, site-specific checkout validation, owner publication, the independent acceptance/publication workflows, tests and evidence. It is distinct from the Growth Guys merchant storefront. The homepage is the primary GROWTH10 promo-code information page; `/growth10/` is the current dated evidence reader.

The current accepted checkout record remains `growth10-checkout-20261216052300-49726806857`, observed at `2026-12-16T05:23:00.000Z`. Original accepted source and screenshots must not be overwritten, retimed or rerun. A failed check retains the last qualifying date.

## Remediation branch

`remediation/growth10-20261216` contains tested publisher safety and factual identity corrections. These changes are **TESTED — NOT DEPLOYED** until owner-authorized integration, deployment and public acceptance are complete. Branch pushes run offline/static tests; they do not authorize production publication.

```sh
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

Node 22 and Python 3 suffice for these tests. The existing GitHub-hosted independent runner remains primary; no interactive Manus session, credits or personal laptop is required by these workflows. Merchant automation remains blocked by the actual HTTP 403 diagnostic, and no new production checkout is claimed.

See [the retained publication/recovery runbook](operations/remediation/growth10-20261216/RUNBOOK.md) for dependencies, permissions, four acceptance gates, owner deployment, known blockers and safe rollback. Diagnostic receipts and operational audit JSON stay out of Pages deployment artifacts. The source repository is currently public; deployment sanitization does not change GitHub repository visibility.
