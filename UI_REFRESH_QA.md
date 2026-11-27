# Cinezo UI refresh — verification checklist

## Updated
- Customer storefront visual specificity fixes, responsive layout, menu/card/cart styles
- Staff sign-in, live order queue, status chips, order summary, responsive operations workspace
- Consistent workspace styling for staff, owner, kitchen, runner, platform and finance routes
- Frontend-only changes; API paths, payment logic and database code are unchanged

## Run locally
1. `npm install`
2. `npm run dev`
3. Open the generated customer seat URL and `/staff`, `/owner`, `/kitchen`, `/runner`, `/admin`, `/admin/finance`
4. Use responsive browser mode at 320, 375, 390, 768, 1024 and 1440 CSS pixels

## Required acceptance tests before production
- No horizontal overflow, clipped headings or overlapping fixed cart controls
- Customer scan-tag menu, categories, quantity changes, cart, test checkout, confirmation and order status
- Staff sign-in and sign-out, owner settings, new order acceptance, ready, dispatch, pickup/delivery and permitted refunds
- Confirm correct roles and admin/finance authorization, keyboard navigation, focus visibility and reduced-motion
- Audit payment mode and live environment configuration before enabling production checkouts

## Verification status in this environment
The modified TSX was parsed with the globally installed TypeScript compiler with zero syntax diagnostics. A full TypeScript project build and browser-based functional/visual QA were not completed because node_modules is incomplete and npm's offline cache lacks required packages. Do not claim this is independently certified 10/10.
