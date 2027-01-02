import fs from "node:fs";
import { currentRecordCopy } from "./current-record-copy.mjs";
import path from "node:path";

const publicDir = path.resolve(process.argv[2] || "public");
const currentPath = path.join(publicDir, "api", "current-record.json");
const current = currentRecordCopy(JSON.parse(fs.readFileSync(currentPath, "utf8")));
if (current.code !== "GROWTH10") throw new Error("api_alias_site_code_mismatch");

const apiDir = path.join(publicDir, "api");
fs.mkdirSync(apiDir, { recursive: true });
const json = `${JSON.stringify(current, null, 2)}\n`;
const variants = {
  schema_version: 1,
  site: "GROWTH10",
  code: "GROWTH10",
  canonical: "/api/current-record.json",
  aliases: ["/api/current-record", "/current-record.json", "/api/variants", "/api/variants/"],
  unsupported_static_variants: ["/api/current-record.json/", "/current-record.json/"],
  record_reference: current.record_reference,
  verification_date: current.verification_date,
  checkout_confirmation: current.checkout_confirmation,
  observed_at: current.observed_at,
  status: current.status,
  record: current,
};
const variantsJson = `${JSON.stringify(variants, null, 2)}\n`;
fs.writeFileSync(currentPath, json);
fs.mkdirSync(path.join(publicDir, "owner-records"), { recursive: true });
fs.writeFileSync(path.join(publicDir, "owner-records", "current.json"), json);
fs.writeFileSync(path.join(apiDir, "current-record"), json);
for (const relative of ["checkout-status.json", "api/checkout-status.json"]) {
  const file = path.join(publicDir, relative);
  if (fs.existsSync(file)) {
    const status = JSON.parse(fs.readFileSync(file, "utf8"));
    if (status.record_reference === current.record_reference && status.observed_at === current.observed_at) {
      fs.writeFileSync(file, `${JSON.stringify({ ...current, status: "Verified at Checkout" }, null, 2)}\n`);
    }
  }
}
fs.writeFileSync(path.join(publicDir, "current-record.json"), json);
fs.mkdirSync(path.join(apiDir, "variants"), { recursive: true });
fs.writeFileSync(path.join(apiDir, "variants", "index.html"), variantsJson);
console.log(JSON.stringify({ status: "api_aliases_synchronized", site: "GROWTH10", record_reference: current.record_reference, routes: variants.aliases, unsupported_static_variants: variants.unsupported_static_variants }));
