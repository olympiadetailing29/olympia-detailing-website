# Olympia Detailing website: working notes

Static site, plain HTML, hosted on Netlify (project `vocal-kitten-29d667`). Every push to `main` deploys to https://www.olympiadetailing.com. Work on a branch, open a PR (Netlify builds a deploy preview), merge when approved.

Last updated: Dec 10, 2026 (PRs #7, #8, #9).

## How the site is built (read before editing)

- **Each page is its own complete HTML file.** Until Dec 10 the whole site lived in `index.html` as hidden sections switched by JavaScript `showPage()`. That was split up in PR #7. `index.html` is now the homepage only. Do **not** reintroduce `showPage('x')` links or `?go=` links. Use real `href="/page.html"` links.
- Every page carries its own copy of the shared CSS, nav, footer and scripts. **A change to the nav, footer or shared CSS must be made in every `.html` file** (use a script, then check with grep).
- The footer HTML is written into each page inside `<footer>…</footer>`. A `<template id="footer-tpl">` and a small script that re-inserts it still exist in each page. If you change the footer, change both copies in every file.
- `showPage(name)` still exists in the JS only as a fallback that redirects using `PAGE_URLS`. The homepage also forwards old `/?go=x` links to the new pages.
- Canonical URLs use `https://www.olympiadetailing.com/<slug>.html`. Internal links use `/<slug>.html`. `_redirects` maps the clean `/<slug>` URLs to the `.html` files (200 rewrites). Add a line there for every new page.
- **`sitemap.xml` must list every page.** Update it, and its `lastmod`, when adding or changing pages.

## Pages (32 HTML files)

- Home: `index.html`
- Services: `mobile-detailing-main-line-pa.html`, `ceramic-coating-main-line-pa.html`, `paint-correction-main-line-pa.html`
- Company: `about.html`, `service-areas.html`, `fleet-detailing.html`, `gift-cards.html`, `contact.html`, `site-map.html` (HTML site map), `privacy-policy.html`, `terms.html`, `sms-signup.html`
- Blog: `road-salt-car-paint-damage-pennsylvania.html`, `ceramic-coating-vs-wax.html`, `what-to-expect-mobile-detail-wayne-pa.html`, `detailing-add-on-services.html`
- Town pages (14): `mobile-detailing-<town>-pa.html` for wayne, king-of-prussia, villanova, malvern, newtown-square, plymouth-meeting, philadelphia, berwyn, chesterbrook, bryn-mawr, exton, broomall, trooper, conshohocken.
  - The last 6 were added Dec 10 from the Wayne template, with their own intro copy, ZIP, county and nearby towns.
  - Each town page opens its reviews grid with a featured "Local Client · <Town>, PA" card holding a real Google review, **quoted word for word**. Never edit review text, and never shorten it without "…".
  - Town lists also live in: the footer (Service Areas column), `service-areas.html` (`a.area-btn` grid), `site-map.html`, `sitemap.xml`, `_redirects`. Update all of them when adding a town.

## SEO rules in place

- Each page has a unique `<title>` (about 60 characters or less), a unique meta description (135–155 characters, starts with a capital, includes a local hook, price and "81 five-star Google reviews"), plus matching og/twitter tags. Keep them unique. Near-duplicate descriptions caused Google to show random page text.
- `data-nosnippet` is on the nav, mobile menu, `.btn-row` button groups, trust bar, sticky bottom bar, CTA banner, chat widget and `.footer-inner`. Keep it on any new repeated UI, so Google doesn't quote button text like "Call (610) 608-9501 (610) 608-9501" in search results.
- JSON-LD: LocalBusiness/AutoRepair in the `<head>` of every page. The AggregateRating and FAQ blocks are on the homepage only. Each town page has its own LocalBusiness block inside `<main>`. Review count is **81**. Keep JSON valid (run `json.loads` on every block before committing).
- Phones: **(610) 608-9501 for calls** (main number in schema and listings), **(888) 340-8663 for texts only**.
- Before/after photos are reused across pages. On the 6 newer town pages they are captioned "Main Line, PA". Don't caption a photo as a job in a town unless it was done there.

## Media (PR #8)

- Hero videos in `/videos` were re-encoded to 960px, no audio, faststart (H.264, CRF 31). Each has a poster at `/images/<name>-poster.webp`. Town page heroes use `preload="metadata"`. Keep new videos similar: under about 3 MB, with a poster.
- Card photos max 1200px on the long side, WebP, `loading="lazy"`. Layout shift measured 0, so `width`/`height` attributes are not required.

## Google Search Console (domain property olympiadetailing.com)

- Sitemap resubmitted Dec 10 (Google read 28 pages).
- Indexing requested Dec 10 for: 3 service pages, the 6 new town pages, Wayne, King of Prussia. The daily quota was hit.
- **Still to do:** request indexing for the homepage, then the about/contact/blog pages.
- The unused verification token belongs to Wix (domain registrar). **Do not remove it** while the domain is registered at Wix.

## Business facts the site must match

- Full details: Express $225, Performance $325, Signature $525, Elite $725. Ceramic coatings: $999 (3-year), $1,499 (6-year), $1,999 (10-year). Ceramic packages "generate a CARFAX service record entry" (never "CARFAX certified").
- New interior-only and exterior-only packages (decided Dec 10; **being added to Urable, not on the site yet**):
  - Interior Performance $245, Interior Signature $375, Interior Elite $475
  - Exterior Performance $125 (wash, wheel faces/tires, spray wax, dry/blowout, glass, jambs, tire shine)
  - Exterior Signature $225 (adds engine bay, ceramic spray coating, wheel barrels, fender liners, plastics/trim conditioned)
  - Exterior Elite $495 (adds heavy clay, 1-step machine polish, 1-year ceramic paint sealant, trim dyed, undercarriage clean and rinse)
- Booking: Urable virtual shop `https://app.urable.com/virtual-shop/qGYTkPjCQ4STbAWDZAve` (some town pages use location-specific links).
- Brand voice: direct, confident, team voice ("we", never "James here"), statements over questions.

## Next website tasks (in order)

1. Interior detailing page for the Main Line: `interior-detailing-main-line-pa.html`. Target the search Detailing Bureau ranks for: price in the title, the three interior packages, a pricing FAQ with FAQPage schema, interior before/afters and reviews. Add to nav/footer, `service-areas`, `site-map`, `sitemap.xml`, `_redirects`.
2. Add the interior and exterior menus to `mobile-detailing-main-line-pa.html` once the owner confirms they're live in Urable.
3. Town job write-ups: the owner is sending one job per town (vehicle, service, condition, photos), starting with Wayne, Villanova and King of Prussia. Add a short "Recent job in <Town>" section and replace the generic before/after photos on that page.
4. Rewrite the intro copy on the original 8 town pages so they're less templated.
5. Optional: remove the homepage's self-serving AggregateRating/Review schema (Google won't show the stars).

The technical SEO checklist is tracked in the owner's Claude Sheet "Olympia Detailing technical SEO checklist".
