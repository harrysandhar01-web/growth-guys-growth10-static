import { execFileSync } from "node:child_process";
import { assertCurrentCopyMatchesAccepted } from "./current-record-copy.mjs";
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync } from "node:fs";
import { join as joinFile, resolve as resolveDir } from "node:path";
import { formatCurrentRecordDate } from './format-current-record-date.mjs';
import { validateDateOnlyTree } from './validate-date-only-current.mjs';
const ownerDir = resolveDir(process.argv[2] ?? "public");
// Catch broken Python projection code before the next publication job.
const projector = fileURLToPath(new URL("./project-current-checkout-copy.py", import.meta.url));
if (existsSync(projector)) execFileSync("python3", ["-c", "import ast,sys; ast.parse(open(sys.argv[1], encoding='utf-8').read())", projector], {stdio:"inherit"});

const latestStatusFile = joinFile(ownerDir, 'checkout-status.json');
const hasLatestStatus = existsSync(latestStatusFile);
const latestStatus = hasLatestStatus ? JSON.parse(readFileSync(latestStatusFile, 'utf8')) : null;
const commercialFile = existsSync(joinFile(ownerDir, 'api/commercial-record.json')) ? 'api/commercial-record.json' : 'api/current-record.json';
if (hasLatestStatus && (latestStatus.code !== 'GROWTH10' || latestStatus.status !== 'Verified at Checkout' || (!latestStatus.observed_at && latestStatus.timestamp_precision !== 'date'))) throw Error('invalid_latest_checkout_status');
// Public output must not depend on shipping the private publication state.
// Bind the sanitized current record to its independently retained accepted archive.
const publicCurrent = JSON.parse(readFileSync(joinFile(ownerDir,commercialFile),"utf8"));
const dateOnlyCurrent = hasLatestStatus && !latestStatus.observed_at && (publicCurrent.observed_at && new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Toronto'}).format(new Date(publicCurrent.observed_at))) <= latestStatus.verification_date;
if (dateOnlyCurrent) console.log(JSON.stringify(validateDateOnlyTree(ownerDir)));
const retainedRef = typeof publicCurrent.record_reference === "string" && /^(vip10|growth10)-(?:checkout|owner)-[0-9]+-[0-9]+$/.test(publicCurrent.record_reference) ? publicCurrent.record_reference : null;
const retainedArchive = retainedRef && joinFile(ownerDir,"owner-records",retainedRef,"record.json");
if (existsSync(joinFile(ownerDir,"owner-publication-state.json")) || (retainedArchive && existsSync(retainedArchive))) {
  const j = f => JSON.parse(readFileSync(joinFile(ownerDir,f),"utf8"));
  const record=j(commercialFile);
  const alias=dateOnlyCurrent ? record : j(existsSync(joinFile(ownerDir,"api/current-record/index.html")) ? "api/current-record/index.html" : "api/current-record");
  const archived = retainedArchive && existsSync(retainedArchive) ? JSON.parse(readFileSync(retainedArchive,"utf8")) : null;
  if (!archived) throw Error("accepted_archive_record_missing");
  assertCurrentCopyMatchesAccepted(record, archived);
  const state=existsSync(joinFile(ownerDir,"owner-publication-state.json")) ? j("owner-publication-state.json") : {
    profile: {VIP10:"vip10",GROWTH10:"growth10"}[archived.code], latest: archived.record_reference, observedAt: archived.observed_at
  };
  const cfg={vip10:{code:"VIP10",route:"vip10"},growth10:{code:"GROWTH10",route:"growth10"}}[state.profile];
  if (!cfg || record.code!==cfg.code || state.latest!==record.record_reference || alias.record_reference!==state.latest) throw Error("owner_current_record_identity_mismatch");
  const feed=j("verification-feed.json");
  const has=state.profile==="vip10" ? feed.records.some(x=>x.recordReference===state.latest) : feed.items.some(x=>x.id===state.latest);
  if (!has) throw Error("owner_record_absent_from_public_feed");
  const displayDate=formatCurrentRecordDate(record);
  // The event key remains UTC-based. Public dates use Toronto time.
  // historical records keep their original date projection and exact timestamp.
  const publicationDate=displayDate;
  for (const file of ["index.html",cfg.route+"/index.html","verification-archive/index.html", "guides/growth-guys-growth10-promo-code-savings/index.html"]) {
    const html=readFileSync(joinFile(ownerDir,file),"utf8");
    // Public pages use the customer-facing current-record block; an internal
    // owner banner is not required and must not be the publication contract.
    if (dateOnlyCurrent ? !html.includes(latestStatus.record_reference) : !html.includes(record.product_name) || !html.includes(displayDate) || ((file === "index.html" || file === cfg.route+"/index.html") && !html.includes(publicationDate))) throw Error("current_public_projection_missing:"+file);
  }
  if (!existsSync(joinFile(ownerDir,"owner-records",state.latest,"index.html"))) throw Error("owner_record_archive_missing");
  if (!readFileSync(joinFile(ownerDir,"sitemap.xml"),"utf8").includes("/owner-records/"+state.latest+"/")) throw Error("owner_record_sitemap_missing");
  const recordTime=Date.parse(record.observed_at);
  const stateTime=Date.parse(state.observedAt);
  if (!Number.isFinite(recordTime) || !Number.isFinite(stateTime) || recordTime!==stateTime) throw Error("owner_time_not_consistent");
  if (state.profile === "growth10") {
    const pages = ["index.html", "growth10/index.html", "discount-codes/index.html", "how-we-verify/index.html", "verification-history/index.html", "growth10-offer-status-and-checkout-help/index.html", "verification-archive/index.html"];
    for (const file of pages) {
      const html = readFileSync(joinFile(ownerDir,file),"utf8");
      for (const block of html.match(/<section\b[^>]*(?:current-record-refresh|verification-record-summary|current-verification-summary-title|id="current-record")[^>]*>[\s\S]*?<\/section>/g) ?? []) {
        if (!dateOnlyCurrent && !block.includes(displayDate)) throw Error("stale_current_block:"+file);
        if (!dateOnlyCurrent && (block.includes("Product:") || block.includes("Basket"))) {
          // The customer card intentionally shows only the product and code
          // discount. Subtotal and total remain validated in the structured
          // record, API feed, hydration state, and original evidence package.
          for (const value of [record.product_name, record.discount_cad]) {
            if (!block.includes(value)) throw Error("current_block_value_mismatch:"+file+":"+value);
          }
        }
      }
      const metadata = html.match(/<meta name="verification:current-record" content="([^"]+)"/);
      if (!metadata || (dateOnlyCurrent ? !metadata[1].includes(latestStatus.verification_date) && !metadata[1].includes('Checkout on') : !metadata[1].includes(displayDate) || !metadata[1].includes(record.discount_cad))) throw Error("stale_current_metadata:"+file);
      const hydration = html.match(/window\.__RQ_STATE__ = ([\s\S]*?)<\/script>/);
      if (!hydration) throw Error("current_hydration_missing:"+file);
      const queries = JSON.parse(hydration[1].replace(/;\s*$/, "")).json.queries;
      const latest = queries.find(q => JSON.stringify(q.queryKey[0]) === '["verification","latest"]')?.state.data;
      if (!dateOnlyCurrent && (!latest || latest.verifiedAt !== record.observed_at || latest.recordReference !== record.record_reference || latest.productName !== record.product_name || latest.cartTotalMinor !== Math.round(Number(record.subtotal_cad)*100) || latest.discountMinor !== Math.round(Number(record.discount_cad)*100) || latest.finalTotalMinor !== Math.round(Number(record.total_cad)*100) || !latest.screenshotUrl.endsWith(record.evidence_url))) throw Error("stale_current_hydration:"+file);
      // Date-bearing live time elements are current projections on these two
      // pages; archive previews are explicitly historical and excluded.
      if (!dateOnlyCurrent && (file === "index.html" || file === "growth10/index.html")) {
        const currentHtml = html.replace(/<article\b[^>]*>[\s\S]*?<\/article>/g, "");
        for (const date of currentHtml.matchAll(/<time\b[^>]*dateTime="([^"]+)"/g)) {
          if (date[1] !== record.observed_at) throw Error("stale_secondary_current_time:"+file);
        }
      }
    }
  }
  console.log(JSON.stringify({ownerPublishedRecord:state.latest,profile:state.profile,status:"source_consistent"}));
  process.exit(0);
}
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const publicDir = resolve(process.argv[2] ?? "public");
const record = JSON.parse(await readFile(join(publicDir, commercialFile), "utf8"));
const observedAt = new Date(record.observed_at);
if (Number.isNaN(observedAt.getTime())) throw new Error("invalid_current_record_observed_at");
const displayDate = formatCurrentRecordDate(record);
const pages = ["index.html","growth10/index.html","discount-codes/index.html","verification-archive/index.html","verification-history/index.html","how-we-verify/index.html"];
for (const relative of pages) {
  const html = (await readFile(join(publicDir, relative), "utf8")).replace(/\$\s+/g, "$").replace(/\s+/g, " ");
  if (relative === "index.html" || relative === "growth10/index.html") {
    for (const [label, value] of [["current display date", displayDate],["current evidence route", record.evidence_url],["current product", record.product_name]]) {
      if (!html.includes(value)) throw new Error(`${relative}: current record ${label} missing: ${value}`);
    }
  } else {
    for (const [label, value] of [["display date", displayDate],["record reference", record.record_reference],["product", record.product_name],["total", `$${record.total_cad} CAD`],["evidence route", record.evidence_url]]) {
      if (!html.includes(value)) throw new Error(`${relative}: current record ${label} missing: ${value}`);
    }
  }
}

const currentBlockPattern = /<section\b[^>]*(?:current-record-refresh|current-verification-banner|verification-record-summary|current-verification-summary-title)[^>]*>[\s\S]*?<\/section>/gi;
for (const relative of pages) {
  const html = (await readFile(join(publicDir, relative), "utf8")).replace(/\s+/g, " ");
  if (/Current documented record[^<]{0,220}October 27, 2026|Latest GROWTH10 verified checkout record[^<]{0,220}October 27, 2026/i.test(html)) {
    throw new Error(`${relative}: stale October 27 current metadata`);
  }
  for (const block of html.match(currentBlockPattern) ?? []) {
    if (/\bCurrent\b|\bLatest\b/i.test(block) && !block.includes(displayDate)) {
      throw new Error(`${relative}: stale dated current projection`);
    }
  }
}

console.log(JSON.stringify({ pagesChecked: pages.length, displayDate, product: record.product, total: record.total_cad }));
