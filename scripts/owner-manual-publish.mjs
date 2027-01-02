import { readValidatedCandidate, currentMirror, retainedPackage } from './retained-checkout-assets.mjs';
import fs from "node:fs";
import path from "node:path";
import { updateRssRecord, updateSitemapRecord } from "./current-record-xml.mjs";
import { publishCartObservation } from "./publish-cart-observation.mjs";
import { assertCorrectionPreservesObservation, correctionEventKey, immutableObservationSnapshot } from "./correction-integrity.mjs";
import { validateCheckoutPackage } from "./validate-checkout-evidence.mjs";

const configs = {
  vip10: { code: "VIP10", domain: "growthguysvip10.ca", route: "vip10" },
  growth10: { code: "GROWTH10", domain: "growthguysgrowth10.ca", route: "growth10" }
};
const profile = process.env.SITE_PROFILE;
const cfg = configs[profile];
if (!cfg) throw new Error("unknown_profile");
if (process.env.GITHUB_ACTOR !== "harrysandhar01-web" || process.env.OWNER_CONFIRMED !== "true") {
  throw new Error("authenticated_owner_confirmation_required");
}
const mode = process.env.PUBLICATION_MODE;
const scope = (process.env.OBSERVATION_SCOPE || "").trim();
const historicalOnly = mode === "new" && scope === "cart-only";
if (!["new","correction","republish"].includes(mode)) throw new Error("invalid_publication_mode");
if (!["cart-only","checkout-payment-screen"].includes(scope)) throw new Error("invalid_observation_scope");
const reason = (process.env.OWNER_REASON || "").trim();
if (!reason || reason.length > 700) throw new Error("owner_reason_required");
let candidateReceipt = null;
let candidatePackage = null;
const packageInput = (process.env.EVIDENCE_PACKAGE || "").trim();
const publicCandidatePackage = /^public\/evidence\/[A-Za-z0-9_.-]+\/checkout-package\.json$/.test(packageInput);
if (profile === "growth10" && publicCandidatePackage) {
  const packageFile = path.resolve(packageInput);
  candidateReceipt = validateCheckoutPackage(packageFile, "growth10");
  if (!["validated_checkout_candidate", "validated_existing_checkout_record"].includes(candidateReceipt.status)) throw new Error("growth10_candidate_validation_receipt_invalid");
  candidatePackage = readValidatedCandidate(packageFile, candidateReceipt);
  candidateReceipt = { ...candidateReceipt, product: candidatePackage.product, subtotal: candidatePackage.subtotal, discount: candidatePackage.discount, total: candidatePackage.total, bitcoin: candidatePackage.bitcoin_adjustment };
}
if (historicalOnly) {
  publishCartObservation(profile, cfg);
  process.exit(0);
}
if (profile === 'growth10' && mode === 'new' && scope === 'checkout-payment-screen' && retainedPackage.test(packageInput)) {
  const current = JSON.parse(fs.readFileSync('public/api/current-record.json','utf8'));
  process.env.EVIDENCE_PACKAGE = currentMirror(packageInput, current.evidence_event_key);
  await import('./owner-checkout-publish.mjs');
  process.exit(0);
}
if (mode === "new" && packageInput.startsWith('evidence/')) {
  const { isLaptopPublication } = await import('./read-manual-checkout.mjs');
  if (isLaptopPublication(packageInput, process.env)) {
    await import('./owner-checkout-publish.mjs');
    process.exit(0);
  }
}
// New checkout evidence belongs to the checked single-image owner route, not
// the legacy free-form cart transcription. Automated packages require their
// independent acceptance-artifact workflow; never bypass that gate here.
if (mode === "new") {
  const acceptedCheckoutPackage = /^operations\/manual-checkout\/[A-Za-z0-9_-]+\/observation\.json$/.test(packageInput);
  if (scope !== "checkout-payment-screen" || (!acceptedCheckoutPackage && !publicCandidatePackage)) {
    throw new Error("new_checkout_requires_retained_manual_package_or_accepted_checkout_workflow");
  }
  if (acceptedCheckoutPackage) {
    await import("./owner-checkout-publish.mjs");
    process.exit(0);
  }
}
if (candidateReceipt?.status === "validated_existing_checkout_record" && mode === "new")
  throw Error("duplicate_owner_publication");
async function republish() {

  if (scope !== "checkout-payment-screen") throw new Error("cart_only_cannot_republish_as_checkout");
  const { execFileSync } = await import("node:child_process");
  const { selectExistingPublication } = await import("./select-existing-publication.mjs");
  const existing = selectExistingPublication("public");
  execFileSync("python3", ["scripts/project-existing-current-record.py"], { stdio: "inherit" });
  execFileSync("node", ["scripts/sync-api-aliases.mjs", "public"], { stdio: "inherit" });
  execFileSync("node", ["scripts/validate-owner-publication.mjs"], { stdio: "inherit" });
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, "record_reference=" + existing.record_reference + "\nprevious_record_reference=" + existing.record_reference + "\nreused=true\n");
  console.log(JSON.stringify({ ...existing, status: "existing_accepted_record_reprojected" }));
  process.exit(0);
}
if (mode === "republish" && !candidatePackage) await republish();
const retained = mode === "new" ? null : new Date(JSON.parse(fs.readFileSync("public/api/current-record.json")).observed_at);
const eastern = String(process.env.OBSERVED_EASTERN || (retained && new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/Toronto", dateStyle: "short", timeStyle: "short"
}).format(retained)) || "").trim();
const parts = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(eastern);
if (!parts) throw new Error("enter_observed_eastern_as_YYYY-MM-DD_HH:MM");
const [year,month,day,hour,minute] = parts.slice(1).map(Number);
if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) throw new Error("invalid_date_time");
const fmt = new Intl.DateTimeFormat("en-US",{ timeZone:"America/Toronto", year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23" });
const candidates = [4,5].map(offset=>new Date(Date.UTC(year,month-1,day,hour+offset,minute))).filter(d=>{
  const o = Object.fromEntries(fmt.formatToParts(d).map(x=>[x.type,x.value]));
  return +o.year===year && +o.month===month && +o.day===day && +o.hour===hour && +o.minute===minute;
});
if (retained && candidates.length === 2) candidates.splice(0, 2, retained);
if (candidates.length!==1) throw new Error("Eastern_time_ambiguous_or_invalid_choose_an_unambiguous_time");
const exactObserved = String(process.env.OBSERVED_AT || "").trim();
let observedAt = candidates[0].toISOString();
const suppliedPrecision = (process.env.TIMESTAMP_PRECISION || "").trim();
const inferredPrecision = suppliedPrecision || (exactObserved ? (/(?:\.\d{1,3})Z$/.test(exactObserved) ? "millisecond" : /:\d{2}Z$/.test(exactObserved) ? "second" : "minute") : "minute");
if (exactObserved) {
  const exact = new Date(exactObserved);
  if (!Number.isFinite(exact.getTime())) throw new Error("observed_at_must_be_valid_iso_timestamp");
  const exactParts = Object.fromEntries(fmt.formatToParts(exact).map(x=>[x.type,x.value]));
  if (+exactParts.year!==year || +exactParts.month!==month || +exactParts.day!==day || +exactParts.hour!==hour || +exactParts.minute!==minute) throw new Error("observed_at_does_not_match_observed_eastern_minute");
  if (exact.getTime() < candidates[0].getTime() || exact.getTime() >= candidates[0].getTime()+60000) throw new Error("observed_at_outside_observed_eastern_minute");
  observedAt = exact.toISOString();
}
const torontoDate = value => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto", year: "numeric", month: "2-digit", day: "2-digit" }).format(value);
const sameDayOwnerEvidence = process.env.GITHUB_ACTOR === "harrysandhar01-web" && process.env.OWNER_CONFIRMED === "true" && torontoDate(new Date(observedAt)) === torontoDate(new Date());
if (new Date(observedAt).getTime()>Date.now()+300000 && !sameDayOwnerEvidence) throw new Error("future_evidence_time_not_allowed");
const pub = path.resolve("public");
const p=(f)=>path.join(pub,f);
const read=(f)=>fs.readFileSync(p(f),"utf8");
const readJson=(f)=>JSON.parse(read(f));
const write=(f,s)=>{fs.mkdirSync(path.dirname(p(f)),{recursive:true});fs.writeFileSync(p(f),s)};
const writeJson=(f,v)=>write(f,JSON.stringify(v,null,2)+"\n");
const prev=readJson("api/current-record.json");
if (prev.code!==cfg.code) throw new Error("record_site_identity_mismatch");
if (!prev.record_reference || !prev.observed_at) throw new Error("previous_record_incomplete");
if (mode==="new" && candidates[0].getTime()<new Date(prev.observed_at).getTime()) throw new Error("new_record_cannot_precede_existing_record");
const oldRef=prev.record_reference;
let expectedEvent = null;
if (mode === "correction" || mode === "republish") {
  expectedEvent = correctionEventKey(prev);
  const suppliedEvent = (process.env.CORRECTION_EVENT_KEY || "").trim();
  if (suppliedEvent && suppliedEvent !== expectedEvent) throw new Error("correction_event_identity_mismatch");
  const priorObserved = new Date(prev.observed_at);
  if (!Number.isFinite(priorObserved.getTime()) || Math.floor(priorObserved.getTime()/60000) !== Math.floor(candidates[0].getTime()/60000)) throw new Error("correction_observation_must_match_accepted_record");
  observedAt = prev.observed_at;
}
const toCents=(value,label)=>{
  if (!/^\d+(?:\.\d{1,2})?$/.test(value??"")) throw new Error(label+"_must_be_CAD_number");
  const cents=Math.round(Number(value)*100);
  if (!Number.isSafeInteger(cents)) throw new Error(label+"_too_large");
  return cents;
};
const existingProduct=prev.product_name || prev.product || "";
const existingSubtotal=prev.cart_subtotal || prev.subtotal_cad || "";
const existingDiscount=prev.discount_amount || prev.discount_cad || "";
const existingTotal=prev.observed_total || prev.total_cad || "";
const product=(process.env.PRODUCT_NAME || (mode!=="new"?existingProduct:"")).trim();
if (!product || product.length>250) throw new Error("product_required");
const subtotal=toCents(process.env.CART_SUBTOTAL || (mode!=="new"?existingSubtotal:""),"subtotal");
const discount=toCents(process.env.DISCOUNT_AMOUNT || (mode!=="new"?existingDiscount:""),"discount");
const total=toCents(process.env.DISPLAYED_TOTAL || (mode!=="new"?existingTotal:""),"total");
const shippingInput=(process.env.DISPLAYED_SHIPPING || "").trim();
const shipping=shippingInput ? toCents(shippingInput,"displayed_shipping") : (mode === "republish" && prev.shipping_cad ? toCents(String(prev.shipping_cad),"displayed_shipping") : null);
if (subtotal<=0 || discount<=0 || discount>subtotal) throw new Error("positive_discount_within_subtotal_required");
if (mode === "correction" && process.env.EVIDENCE_URL && process.env.EVIDENCE_URL.trim() !== prev.evidence_url) throw new Error("correction_evidence_must_match_original");
if (total<0) throw new Error("invalid_total");
const dollars=n=>(n/100).toFixed(2);
const evidence=(process.env.EVIDENCE_URL || (mode!=="new"?prev.evidence_url:"") || "").trim();
if (!evidence) throw new Error("evidence_link_required");
const allowRelative=/^\/(?:evidence|manus-storage|verification-archive|observations|owner-records)\/[a-zA-Z0-9_./-]+\/?$/;
const allowPublic=new RegExp("^https://"+cfg.domain.replaceAll(".","\\.")+"/(?:evidence|manus-storage|verification-archive|observations|owner-records)/[a-zA-Z0-9_./-]+/?$");
if (!allowRelative.test(evidence) && !allowPublic.test(evidence)) throw new Error("evidence_must_be_existing_site_record_or_screenshot_link");
const rel=evidence.startsWith("/") ? evidence : new URL(evidence).pathname;
if (!fs.existsSync(p(rel.slice(1)))) throw new Error("evidence_does_not_exist_in_site_files");
if (profile === "growth10" && mode !== "new" && (candidatePackage || prev.evidence_event_key)) {
  if (!candidatePackage || scope !== "checkout-payment-screen" ||
      (exactObserved && exactObserved !== prev.observed_at) || observedAt !== prev.observed_at ||
      product !== candidatePackage.product || dollars(subtotal) !== candidatePackage.subtotal ||
      dollars(discount) !== candidatePackage.discount || dollars(total) !== candidatePackage.total ||
      evidence !== prev.evidence_url || (shipping !== null && dollars(shipping) !== candidatePackage.shipping))
    throw Error("accepted_package_correction_mismatch");
  const { restoreAcceptedProjections } = await import("./restore-accepted-projections.mjs");
  restoreAcceptedProjections(candidatePackage,candidateReceipt,packageInput);
  await republish();
}
const id=mode === "republish" ? prev.record_reference : profile+"-owner-"+observedAt.replace(/[-:TZ.]/g,"").slice(0,14)+"-"+(process.env.GITHUB_RUN_ID || "manual");
if (mode !== "republish" && fs.existsSync(p("owner-records/"+id+"/index.html"))) throw new Error("duplicate_owner_publication");
const escapeHtml=v=>String(v).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
const dateLabel = new Intl.DateTimeFormat("en-CA",{timeZone:"America/Toronto",month:"long",day:"numeric",year:"numeric"}).format(candidates[0]);
const timeLabel = new Intl.DateTimeFormat("en-CA",{timeZone:"America/Toronto",year:"numeric",month:"long",day:"numeric",hour:"numeric",minute:"2-digit",timeZoneName:"short"}).format(candidates[0]);
const url="/owner-records/"+id+"/";
const record={
  ...prev,
  code:cfg.code, record_reference:id,record_url:url, published_at:new Date().toISOString(),
  observed_at:observedAt, observed_timezone:"America/Toronto", status:"Verified at checkout",
  product_name:product,product,
  cart_subtotal:dollars(subtotal), subtotal_cad:dollars(subtotal),
  discount_amount:dollars(discount),discount_cad:dollars(discount),
  observed_total:dollars(total),total_cad:dollars(total),
  evidence_url:evidence,
  ...(shipping !== null ? {shipping_cad:dollars(shipping)} : {}),
  source_record_reference:oldRef,
  method:"Verified at checkout evidence",
  payment_method_selected:false,
  ...(process.env.QUANTITY ? {quantity:Number(process.env.QUANTITY)} : {}),
  scope:"The discount was verified on the merchant checkout screen."
};
if (mode === "correction") {
  if (Object.hasOwn(prev, "timestamp_precision")) record.timestamp_precision = prev.timestamp_precision;
} else if (inferredPrecision) record.timestamp_precision = inferredPrecision;
// A new evidence item must never inherit the previous record's private digest;
// the retained evidence manifest remains the authoritative private hash.
if (mode === "new") delete record.evidence_sha256;
if (candidatePackage) {
  if (candidateReceipt.observed_at !== observedAt || candidateReceipt.product !== product || candidateReceipt.subtotal !== dollars(subtotal) || candidateReceipt.discount !== dollars(discount) || candidateReceipt.total !== dollars(total) || candidateReceipt.bitcoin !== (process.env.BITCOIN_ADJUSTMENT || "0.00")) throw new Error("owner_values_do_not_match_validated_candidate");
  const screenshot = path.join(path.dirname(packageInput), candidatePackage.original_screenshot.path);
  if (path.resolve(screenshot) !== path.resolve(p(rel.slice(1)))) throw Error("candidate_screenshot_path_mismatch");
  record.verification_date = candidatePackage.evidence_date;
  record.quantity = candidatePackage.quantity;
  record.charge_usd = candidatePackage.charge_usd;
  record.evidence_event_key = candidatePackage.event_key;
  record.evidence_sha256 = candidatePackage.original_screenshot.sha256;
  record.shipping_cad = candidatePackage.shipping;
  record.currency_fee_discount_cad = candidatePackage.currency_fee_discount;
  record.payment_method_selected = candidatePackage.payment_method_selected;
  record.payment_method = candidatePackage.payment_method;
  record.gateway = candidatePackage.gateway;
  record.run_type = candidatePackage.run_type;
  record.browser_route = candidatePackage.browser_route;
  record.observation_type = "checkout";
  record.discount_percent = 10;
  record.tax_cad = candidatePackage.tax;
  record.tax_scope = candidatePackage.tax_scope;
  record.payment_details_entered = candidatePackage.scope.payment_details_entered;
  record.order_submitted = candidatePackage.scope.order_submitted;
  record.source_excerpt_url = evidence.replace(/\/$/, "").replace(/original-checkout\.webp$/, "source-excerpt.html");
  record.publication_phase = "owner_accepted";
}
// Never inherit product metadata from the previous record. These fields are
// published only when explicitly supplied for this exact cart event.
const explicitProductUrl=(process.env.PRODUCT_URL || candidatePackage?.product_url || "").trim();
if (candidatePackage && (explicitProductUrl !== candidatePackage.product_url ||
    (process.env.QUANTITY && Number(process.env.QUANTITY) !== candidatePackage.quantity)))
  throw Error("candidate_product_mismatch");
if (explicitProductUrl) record.product_url=explicitProductUrl; else delete record.product_url;
const explicitLineItems=(process.env.LINE_ITEMS_JSON || "").trim();
if (explicitLineItems) {
  try {
    const parsed=JSON.parse(explicitLineItems);
    if (!Array.isArray(parsed)) throw new Error("not_array");
    record.line_items=parsed;
  } catch { throw new Error("line_items_json_must_be_valid_array"); }
} else delete record.line_items;
const bitcoinAdjustment=(process.env.BITCOIN_ADJUSTMENT || "").trim();
if (bitcoinAdjustment) record.bitcoin_adjustment_cad=dollars(toCents(bitcoinAdjustment,"bitcoin_adjustment"));
else delete record.bitcoin_adjustment_cad;
if (!candidatePackage && mode !== "correction") {
  if (shipping === null) delete record.shipping_cad;
  const paymentAdjustment=(process.env.PAYMENT_ADJUSTMENT || "").trim();
  if (paymentAdjustment) record.currency_fee_discount_cad=dollars(toCents(paymentAdjustment,"payment_adjustment"));
  else delete record.currency_fee_discount_cad;
  const adjustmentLabel=(process.env.PAYMENT_ADJUSTMENT_LABEL || "").trim();
  if (adjustmentLabel) record.payment_adjustment_label=adjustmentLabel;
  else delete record.payment_adjustment_label;
  delete record.payment_method;
}
record.payment_method_changed=String(process.env.PAYMENT_METHOD_CHANGED || "false").toLowerCase()==="true";
const now=new Date().toISOString();
if (mode === "correction") {
  // Keep the event and its original evidence. The owner can correct transcription errors.
  const corrected = { ...prev, product_name: product, product, cart_subtotal: dollars(subtotal),
    subtotal_cad: dollars(subtotal), discount_amount: dollars(discount), discount_cad: dollars(discount),
    observed_total: dollars(total), total_cad: dollars(total) };
  if (shipping !== null) corrected.shipping_cad = dollars(shipping);
  const pinned = immutableObservationSnapshot(corrected);
  for (const [key, value] of Object.entries(pinned)) record[key] = value;
  assertCorrectionPreservesObservation(corrected, record);
}
const audit={schemaVersion:1,profile,code:cfg.code,mode,recordReference:id,sourceRecordReference:oldRef,correctionEventId:expectedEvent,previousObservedAt:prev.observed_at,observedAt,owner:"harrysandhar01-web",reason,originalEvidence:evidence,publishedByRun:process.env.GITHUB_RUN_ID||null,submittedAt:now};
const bitcoinLine = bitcoinAdjustment ? " · CAD "+dollars(toCents(bitcoinAdjustment,"bitcoin_adjustment"))+" Bitcoin discount shown" : "";
const paymentState = record.payment_method_selected && record.payment_method
  ? escapeHtml(record.payment_method) + " was selected."
  : record.payment_method_changed ? "Payment method state changed during the observation." : "No payment method was selected or changed during the observation.";
const badge = "<!-- OWNER_RECORD_START --><section aria-label=\"Current verified checkout record\" data-owner-current-record=\""+id+"\" style=\"margin:12px auto;padding:16px;max-width:1200px;background:#f0f8ed;color:#16391c;border:3px solid #248044;font:16px/1.5 Arial,sans-serif;position:relative;z-index:10\"><strong>Latest verified "+escapeHtml(cfg.code)+" record — "+escapeHtml(dateLabel)+"</strong><p style=\"margin:5px 0\">Cart observed "+escapeHtml(timeLabel)+" · "+escapeHtml(product)+" · CAD "+dollars(subtotal)+" subtotal · CAD "+dollars(discount)+" discount · CAD "+dollars(total)+" displayed total"+bitcoinLine+".</p><p style=\"margin:5px 0\">"+(mode==="correction"?"Correction to a previously documented cart event.":"Documented new cart event.")+" "+paymentState+" No purchase was made. <a href=\""+url+"\">View record and evidence</a>.</p></section><!-- OWNER_RECORD_END -->";
const summary = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>"+cfg.code+" verified checkout record — "+dateLabel+"</title><link rel=\"canonical\" href=\"https://"+cfg.domain+url+"\"></head><body style=\"font:18px/1.6 Arial,sans-serif;max-width:820px;margin:auto;padding:20px\"><p><a href=\"/\">Home</a></p><h1>"+cfg.code+" documented checkout record</h1><p><strong>Observed:</strong> "+escapeHtml(timeLabel)+"</p><p><strong>Product:</strong> "+escapeHtml(product)+"</p><p><strong>Subtotal:</strong> CAD "+dollars(subtotal)+"</p><p><strong>Code discount:</strong> CAD "+dollars(discount)+"</p><p><strong>Displayed total:</strong> CAD "+dollars(total)+"</p>"+(bitcoinAdjustment?"<p><strong>Bitcoin discount shown:</strong> CAD "+dollars(toCents(bitcoinAdjustment,"bitcoin_adjustment"))+"</p>":"")+"<p><strong>Payment state:</strong> "+escapeHtml(paymentState)+"</p><p><strong>Source evidence:</strong> <a href=\""+escapeHtml(evidence)+"\">View evidence</a></p><p><strong>Record type:</strong> "+(mode==="correction"?"Verified at checkout correction of documented observation":"Verified at checkout dated record")+"</p><p>This reports a pre-payment cart check, not a completed purchase or a guarantee of future checkout conditions.</p></body></html>";
// Stage every file in memory first; invalid input must cause no partial writes.
const out=new Map();
const put=(f,v)=>out.set(f,typeof v==="string"?v:JSON.stringify(v,null,2)+"\n");
put("owner-records/"+id+"/index.html",summary);
put("owner-records/"+id+"/record.json",record);
put("owner-records/"+id+"/audit.json",audit);
put("api/current-record.json",record);
put("api/current-record",record);
put("owner-records/current.json",record);
let downstreamFailed = false;
try {
const feed=readJson("verification-feed.json");
if (profile==="vip10"){
  if(!Array.isArray(feed.records)) throw Error("vip10_feed_schema_changed");
  feed.records.push({recordReference:id,recordUrl:url,checkedAt:observedAt,status:"accepted",recordType:mode==="correction"?"Verified at checkout correction":"Documented cart result",productName:product,currency:"CAD",code:cfg.code,discountAmount:dollars(discount),cartSubtotal:dollars(subtotal),evidenceUrl:evidence});
}else{
  if(!Array.isArray(feed.items)) throw Error("growth10_feed_schema_changed");
  if (mode !== "republish") feed.items.unshift({id,url:"https://"+cfg.domain+url,title:cfg.code+" verified checkout record",date_published:record.published_at,_observed_at:observedAt,date_modified:now,content_text:product+": "+cfg.code+" reduced a CAD "+dollars(subtotal)+" cart by CAD "+dollars(discount)+" to CAD "+dollars(total)+(bitcoinAdjustment?"; Bitcoin discount shown CAD "+dollars(toCents(bitcoinAdjustment,"bitcoin_adjustment")):"")+". "+paymentState+" No purchase was made.",attachments:[{url:evidence.startsWith("/")?"https://"+cfg.domain+evidence:evidence,title:"Documented original evidence"}]});
}
put("verification-feed.json",feed);
put("api/verification-feed.json",feed);
const xml=read("feed.xml");
if(!xml.includes("<channel>")) throw Error("unsupported_rss_format");
const description=escapeHtml(cfg.code+" "+product+" observed "+timeLabel+"; subtotal CAD "+dollars(subtotal)+", discount CAD "+dollars(discount)+", total CAD "+dollars(total)+".");
const item="<item><guid>https://"+cfg.domain+url+"</guid><title>"+escapeHtml(cfg.code+" verified checkout record")+"</title><link>https://"+cfg.domain+url+"</link><pubDate>"+candidates[0].toUTCString()+"</pubDate><description>"+description+"</description></item>";
put("feed.xml",updateRssRecord(xml, "https://"+cfg.domain+url, item).replace(/<lastBuildDate>[^<]*<\/lastBuildDate>/,"<lastBuildDate>"+new Date().toUTCString()+"</lastBuildDate>"));
for(const file of ["index.html",cfg.route+"/index.html","discount-codes/index.html","growth10-offer-status-and-checkout-help/index.html","verification-archive/index.html","verification-history/index.html","how-we-verify/index.html"]){
if(!fs.existsSync(p(file))) continue;
let html=read(file);
if(!/<body(?:\s[^>]*)?>/i.test(html)) throw Error("missing_body_in_"+file);
html=html.replace(/<!-- OWNER_RECORD_START -->[\s\S]*?<!-- OWNER_RECORD_END -->/g,"");
const primaryPage = file === "index.html" || file === cfg.route + "/index.html";
const preserveGrowth10Projection = profile === "growth10" && primaryPage &&
  /<section class="current-record-refresh"(?:\s|>)/i.test(html);
// The Growth10 projector owns the primary proof block. Do not replace it
// with a legacy banner that the projector deliberately leaves untouched.
if (!preserveGrowth10Projection) {
  html=html.replace(/(<body(?:\s[^>]*)?>)/i,(_match,opening)=>opening+badge);
}
if (primaryPage) {
  if (profile !== "growth10") html=html.replace(/<section class="current-record-refresh"[\s\S]*?<\/section>/i,"");
  html=html.replace(/<strong>Latest verified checkout record — [^<]+<\/strong>/i,"<strong>Latest verified checkout record — "+dateLabel+"</strong>");
  html=html.replace(/(<meta name="verification:date" content=")[^"]*(")/i,"$1"+escapeHtml(timeLabel)+"$2");
  html=html.replace(/(<meta name="verification:record-reference" content=")[^"]*(")/i,"$1"+id+"$2");
}
put(file,html);
}
const sitemap=read("sitemap.xml");
if(!sitemap.includes("</urlset>")) throw Error("sitemap_missing_urlset");
const updatedSitemap = updateSitemapRecord(sitemap, "https://"+cfg.domain+url, "<url><loc>https://"+cfg.domain+url+"</loc><lastmod>"+now.slice(0,10)+"</lastmod></url>");
put("sitemap.xml", updatedSitemap);
const routeMap=readJson("static-route-map.json");
routeMap[url]=" /owner-records/"+id+"/index.html";
routeMap[url]=routeMap[url].trim();
put("static-route-map.json",routeMap);
const manifest=readJson("deployment-manifest.json");
if (!Number.isInteger(manifest.canonicalSnapshot?.publicRouteCount)) throw Error("unexpected_route_count_metadata");
const sitemapCount = (updatedSitemap.match(/<loc>/g) || []).length;
manifest.canonicalSnapshot.publicRouteCount = sitemapCount;
manifest.canonicalSnapshot.sitemapUrlCount = sitemapCount;
manifest.eventKey=id;
manifest.recordPublishedAt=now;
manifest.generatedAt=now;
manifest.ownerControlled=true;
put("deployment-manifest.json",manifest);
put("owner-publication-state.json",{latest:id,profile,code:cfg.code,observedAt,submittedAt:now,mode,previousReference:oldRef,...(candidatePackage ? {evidenceEventKey:candidatePackage.event_key} : {})});
} catch (error) {
  downstreamFailed = true;
  console.error("DOWNSTREAM_REPAIR_REQUIRED public_projection "+(error instanceof Error ? error.message : String(error)));
}
for(const [file,content] of out) write(file,content);
// Projection and QA are downstream repair stages. Keep the accepted record and
// its source history staged even when a derived surface cannot be refreshed.
const { spawnSync } = await import("node:child_process");
for (const [command, args, label] of [
  ["python3", ["scripts/project-existing-current-record.py"], "current-record projection"],
  ["node", ["scripts/validate-owner-publication.mjs"], "owner publication QA"],
]) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.status !== 0) {
    downstreamFailed = true;
    console.error("DOWNSTREAM_REPAIR_REQUIRED " + label + " exit=" + result.status);
  }
}
if (downstreamFailed) throw new Error("required_publication_projection_or_QA_failed_evidence_retained");
if(process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT,"record_reference="+id+"\nprevious_record_reference="+oldRef+"\n");
console.log("OWNER_PUBLICATION_STAGED "+JSON.stringify({id,profile,mode,historicalOnly,files:out.size,dateLabel}));
