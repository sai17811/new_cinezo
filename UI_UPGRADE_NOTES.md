# Cinezo customer UI refresh

## Changes
- Replaced the pilot customer ordering presentation with responsive cinema-themed product cards, category filters, a seat ticket, quantity steppers, delivery selection, fixed cart CTA, and accessible cart sheet.
- Added a polished scan-your-seat landing state for visits without a QR `tag`.
- Restored the brand styling and existing product photography.
- Kept order submission, idempotency key, verification challenge, checkout, payment simulation, live status, cancellation, and issue reporting APIs unchanged.
- Added `apps/web/src/features/customer.css`, scoped to customer pages to avoid changing staff/admin modules.

## Run and verify
`npm ci` then `npm run dev`. Open the seat-specific URL printed by the server (not just the home page). Verify 320/375/390/768/1024/1440px widths, different stores, add/remove/max quantity, cart opening and closing, checkout, payment and receipt, and screen-reader focus.

## Testing status
The local installation step did not finish in the artifact execution environment; therefore build, browser screenshots, full end-to-end tests, payment tests and pixel-level verification against cinezo.in remain **unverified**. No claim of production readiness or a measured 10/10 score is made.
