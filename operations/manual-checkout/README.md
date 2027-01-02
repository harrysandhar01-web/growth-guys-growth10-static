## One screenshot on GitHub

Owner directive 2026-12-30 supersedes conflicting instructions. Schedule 21:01 America/Vancouver for next calendar day's America/Toronto business key. Target 00:15 Toronto (21:15 Vancouver when aligned). BC UTC−07 winter means 21:01 is 23:01 Toronto. Preflight then, resume at Toronto midnight before capturing. VIP10 first then immediately GROWTH10. Manual and automated verification require genuine checkout screenshots and actual untouched UTC observation converted to America/Toronto matching target. Never credit prior-day evidence or date-only confirmations. Preserve originals, history, retry limits, fallback and access stops. Recover missing sites and verify all public projections including PeptideIndex.ca.


Submit one reviewed, public-safe original checkout screenshot and its adjacent observation.json. The authenticated owner checkout and confirmed-date workflows use the same evidence validator. A folder name or attestation alone cannot establish the date. To repair an existing deployment, submit its current public image without changing the observation.

For exact manual evidence use run_type manual, the original UTC observed_at, a matching notification minute, source_image_sha256 and Toronto verification_date and date_convention. Omit public_safe_provenance for manual records.

For an exact automated capture use run_type automated, public_safe_provenance true, source_image_sha256, unchanged observed_at in UTC milliseconds and notification_minute in UTC. Set both date_convention and public_date_convention to America/Toronto. Both verification_date and public_verification_date must equal the Toronto date at that instant. Never publish route notes or personal details.

# Manual checkout publication

An authenticated owner can publish a new checkout observation with a single public-safe phone screenshot. Keep the original privately if it contains personal or payment information. Only submit an original that is safe for public display.

Commit the image and an `observation.json` transcription to `operations/manual-checkout/<event>/` in this repository. Record the phone notification minute with its time zone offset. Use a notification tied to the checkout observation, and keep minute precision. No separate timestamp image, validator receipt, or second acceptance step is needed.

```json
{
  "code": "GROWTH10",
  "checkout_code_applied": true,
  "public_safe_image": true,
  "notification_minute": "2026-11-25T21:03-08:00",
  "image": "checkout.png",
  "product": "Example item",
  "quantity": 1,
  "subtotal": "100.00",
  "discount": "10.00",
  "payment_method": "Interac e-Transfer",
  "payment_discount": "9.00",
  "total": "81.00",
  "estimated_total": true
}
```

Only transcribe observed fields. Shipping, payment method, and payment discount are optional. Mark the checkout flag only when the retained evidence supports the coupon applying on the checkout screen. This route advances verified checkout records.

Run **Owner manual publish** on main. Choose `new` and `checkout-payment-screen`, set `evidence_package` to the observation JSON path, enter the reason and confirm as owner. Leave the separate timestamp fields empty. A later observation on the same day is valid.

For a transcription correction choose `correction` and the existing checkout scope. Leave the time blank to retain the original observation. Keep the same evidence and supply only supported changes. Check the live record, history and evidence after deployment. If automated validation fails, use this route immediately when genuine owner evidence supports the facts. Keep automated provenance on machine captures.

## Durable nightly execution and recovery rules

- Start at 21:01 Vancouver. At 00:01 Toronto run VIP10 first and immediately follow with GROWTH10. Recheck reservations before each site.
- Merchant verification starts and remains on Harry's connected laptop/My Browser route until a laptop-free runner has independently demonstrated capture, acceptance, publication, and uncached production readback for the same lane. A browser connection error is recoverable; refresh the connection and retry before declaring a blocker.
- Use five bounded merchant/site attempts per code. If an attempt fails, start the next controlled retry from the last valid stage, preserving prior evidence and keeping GROWTH10 and VIP10 records separate. Rotate products between new observations and reapply the exact code after any cart or checkout-state change.
- Use five to six bounded screenshot/evidence-capture attempts when a required artifact is missing; the workflow default is six. A missing screenshot is not permission to fabricate evidence or advance a date. If the capture remains unavailable, retain the partial receipt and use the authenticated GitHub manual route when one genuine, sufficient evidence item supports the checkout facts. The manual route must not be blocked merely because automated acceptance failed or stalled.
- Validators remain evidence-integrity controls and must not be bypassed or disabled. A validator problem routes the same genuine evidence through the authenticated GitHub manual publication path; it does not convert an incomplete observation into a success.
- Publish only after the evidence-backed acceptance, Pages deployment, canonical checks, and independent live readback gates pass. Optional recrawl or IndexNow errors are reported separately and never rewrite the accepted record.
