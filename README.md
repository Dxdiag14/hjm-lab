# hjmiranda.com on Astro (WordPress migration practice)

My WordPress + Elementor portfolio moved to a fully static Astro site, using the same pattern Mavan uses for client sites:

- Fully static Astro on Vercel. WordPress is not used at build time or runtime.
- WordPress content and images exported into the repo. Images are served from `/_astro/` as optimized WebP.
- One shared page template (`GenPage.astro`) builds every page from data.
- Almost no JavaScript. Google Tag Manager is supported.

## How the migration works

```
WordPress ──(1) export──> src/content/wp, src/assets/wp, wordpress-export/
          ──(2) convert─> src/data/pages/*.json, src/styles/wp/*.css
          ──(3) build───> dist/  (Astro + GenPage, then CSS purge)
          ──(4) check───> every old URL, link and image verified
```

| Step | Command | What it does |
|---|---|---|
| 1. Export | `npm run wp:export` | Reads the REST API, saves every page with its Yoast SEO data, downloads all images at full size, saves each page as WordPress made it (`?LSCWP_CTRL=before_optm` skips LiteSpeed) and its original stylesheets. Read-only on WordPress. |
| 2. Convert | `npm run wp:data` | Turns each page into data: a tree of Elementor containers and widgets, or one HTML block for hand-coded pages. Links become relative, images become `wp:` references, Contact Form 7 forms post to `/api/contact`. |
| 3. Redirects | `npm run wp:redirects` | Writes `vercel.json` with 301s for old WordPress URLs. |
| 4. Build | `npm run build` | Astro builds every page through GenPage. `purge-css.mjs` keeps only the CSS each page uses (about 590 KB down to 110 KB). `copy-originals.mjs` puts original images back at their old paths. |
| 5. Check | `npm run check` | Every old URL loads or redirects, every link and image resolves, nothing loads from WordPress, JS per page. |

`npm run migrate` runs all five.

## Project structure

```
api/contact.js                 Vercel Function: form -> email (Resend) -> /thank-you/
scripts/
  export-wp.mjs                1. WordPress -> repo
  wp-to-data.mjs               2. export -> page data
  redirects.mjs                3. vercel.json
  purge-css.mjs                4. unused CSS out, per page
  copy-originals.mjs           4. old image URLs keep working
  check-build.mjs              5. checks
src/
  pages/[...slug].astro        One route for all pages (reads src/data/pages)
  components/GenPage.astro     The shared page template
  components/Node.astro        Draws one container or widget, recursively
  layouts/WpLayout.astro       <head>, SEO tags, CSS, GTM, header, footer
  lib/images.ts                wp: references -> optimized /_astro/ images
  data/pages/*.json            One file per page
  data/site.json               Header, footer, menu
  styles/wp/                   Original WordPress CSS (purged per page at build)
  styles/no-js.css             CSS that replaces WordPress's JavaScript
  assets/wp/                   Original images from the Media Library
  content/wp/                  Raw REST API export
```

## Why it looks the same

The page data keeps Elementor's class names, and `Node.astro` draws the same markup Elementor does with less nesting. The original Elementor, theme and custom CSS still applies, without loading Elementor. PurgeCSS then strips every rule a page doesn't use.

## What replaced WordPress JavaScript

| On WordPress | Here |
|---|---|
| ElementsKit + custom full-screen mobile menu (JS) | Built at build time, opened by a hidden checkbox (`no-js.css`) |
| Footer scripts that move the About and FAQ sections into place | Placed at build time (`PLACE` in `wp-to-data.mjs`) |
| Contact Form 7 + Turnstile | Plain HTML form -> `api/contact.js` + honeypot fields |
| Scroll reveals | Content shown straight away |
| Dark mode toggle, cursor effects, hero dot grid, AI chat widget, Tidio | Not ported |

Kept as they were: the scripts inside page content (testimonial slider, schema generator, audit, GBP generator, project planner). The audit, GBP generator and project planner call `hjmiranda.com/wp-json/hjm/v1/`, so they need WordPress running as an API.

## Deploy on Vercel

1. Vercel > **Add New > Project** > import this repo. `vercel.json` sets the build command and output.
2. **Settings > Environment Variables**:
   - `RESEND_API_KEY` (resend.com > API Keys)
   - `CONTACT_TO` (optional, default hjmiranda02@gmail.com)
   - `CONTACT_FROM` (optional. `onboarding@resend.dev` works for testing. Verify your domain in Resend for real use)
   - `PUBLIC_GTM_ID` (optional, e.g. `GTM-XXXXXXX`)
   - `SITE_URL` (optional, default `https://hjmiranda.com`)
3. Deploy. Test the preview URL before moving any domain.

## Local

```
npm install
npm run build
npm run preview     # http://localhost:4321
```
