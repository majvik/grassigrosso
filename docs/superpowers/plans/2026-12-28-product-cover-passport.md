# Product cover passport: local plan
1. Reproduce the missing name and location handling using the real product route with injected test-only CMS data. Check geometry at mobile and desktop widths.
2. Extend the cover component and feed contract, bind a responsive title and existing location decoration, add an asymmetric three-photo grid. Integration owns the data import.
3. Run browser regression, schema/prototype checks, typecheck, and coordinated local build/API/UI checks. Do not publish or push.

## Verification (local, 28 December 2026)
- Red: original Balance route returned no SVG title. Zero-media case rendered one placeholder instead of zero. Both assertions failed before the respective fixes.
- Green: `node scripts/check-product-cover-passport.mjs`: actual /catalog?product route, 3 CMS fixture cases × 5 viewport widths; cover metadata, four lines, dynamic aliases, missing-data fallback, geometric non-overlap, contrast, desktop/mobile crop, three-image layout and accessible viewer.
- Green: `node scripts/check-product-cover-passport-catalog.mjs http://127.0.0.1:18622 /path/to/authorized-designer-export.json` against live local Strapi: 32 products × 390/1900 px. Asserted all 29 names, location lines and provenance by document ID; remaining 3 preserve client name and do not borrow geo. All DOM cutaway counts match API. Where zero, no figure, image, modal trigger or spare column.
- Green: `npm run typecheck`, `npm run check:product-page-cms-schema`, `npm run check:product-page-prototype`, `npm run check:catalog-product-navigation`; `./strapi-catalog/node_modules/.bin/tsc --noEmit -p strapi-catalog/tsconfig.json`.
- Visual: Balance at 1901×761 (1901×760.4 artwork) and 390×844 (square artwork). Approved brand/title, four original location lines, correct photo/label, no overlap. Neither screenshot was composited. Full app build and project-wide gates are coordinated with the catalog integration change.
- No remote writes or public deploy.
