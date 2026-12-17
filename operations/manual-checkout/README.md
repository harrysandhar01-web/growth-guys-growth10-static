# Manual checkout publication

An authenticated owner can publish a new checkout observation with a single public-safe phone screenshot. Keep the original privately if it contains personal or payment information. A redacted copy of the same capture is suitable for public publication.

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

Use **Owner approved automated checkout publication** on the main branch with the observation JSON path as `evidence_package`, or submit that path through the existing authenticated `operations/owner-checkout-request.json` trigger. The existing Pages deployment and live read-back steps produce the publication result.

## Toronto verification day

The Growth10 schedule targets 12:01 a.m. in `America/Toronto` every day. In Vancouver this falls on the previous evening at 9:01 p.m. during Toronto daylight time and 10:01 p.m. during Toronto standard time under B.C.'s permanent UTC−07 rule.

Keep the actual observation time and offset. The daily checkout record uses the Toronto calendar date of that instant. A scheduled time or publication time cannot supply a missing capture time. A cart-only observation stays in the archive.

The 11:45 p.m. and 11:55 p.m. Toronto checks prepare the following day. The midnight run and recovery checks share one Toronto date and attempt budget. GitHub can delay scheduled jobs. The merchant access hold remains in effect until the approved runner is authorized.
