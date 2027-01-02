import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const workflow = fs.readFileSync(
  path.resolve(process.env.SUPERVISOR_SOURCE_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.."), ".github/workflows/owner-manual-publish.yml"),
  "utf8",
);

test("owner publication uses the active authenticated manual GitHub route", () => {
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /owner_confirmed/);
  assert.match(workflow, /OWNER_CONFIRMED/);
  assert.match(workflow, /scripts\/owner-manual-publish\.mjs/);
  assert.match(workflow, /sync-api-aliases\.mjs/);
});

test("owner publication remains pre-publication until the separate write and read-back", () => {
  assert.match(workflow, /pages: write/);
  assert.match(workflow, /prepare-pages-tree\.mjs/);
  assert.match(workflow, /actions\/deploy-pages@v4/);
  assert.match(workflow, /confirm-live-publication\.mjs/);
});
