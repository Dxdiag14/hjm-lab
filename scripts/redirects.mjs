#!/usr/bin/env node
/**
 * Writes vercel.json: the 301 redirects that keep old WordPress URLs working.
 *
 * Vercel reads vercel.json before it builds, so this file is generated here
 * and committed. Run it again after a new export: npm run wp:redirects
 *
 * What it covers
 *   - every page:  same path on the new site, so no redirect needed (checked by
 *                  scripts/check-build.mjs)
 *   - ?page_id=123 and ?p=123 links  -> the page's path
 *   - feeds, category/tag/author archives, Yoast sitemaps -> home or new sitemap
 *   - old image sizes (foo-1024x683.jpg, foo-scaled.jpg) -> the original file,
 *     which scripts/copy-originals.mjs puts back at its old /wp-content/uploads path
 *   - pages from the earlier lab.hjmiranda.com build (/work/<project>/, /how-its-built/)
 */
import { readFile, writeFile } from "node:fs/promises";

const ROOT = new URL("..", import.meta.url).pathname;
const read = async (p) => JSON.parse(await readFile(ROOT + p, "utf8"));

const pages = await read("src/content/wp/pages.json");
const terms = await read("src/content/wp/terms.json");
const projects = await read("src/content/wp/projects.json");

const r = (source, destination, extra = {}) => ({ source, destination, permanent: true, ...extra });
const redirects = [];

// Pages deleted on purpose: old path -> the page that replaces it.
// Delete the page's file in src/data/pages/ too, then run npm run wp:redirects.
const DELETED_PAGES = {
  "/new-project/": "/tools/"
};
for (const [from, to] of Object.entries(DELETED_PAGES)) redirects.push(r(from, to));

// Old ID-based links (WordPress shortlinks, old shares): /?page_id=2690 -> /about/
for (const p of pages) {
  const oldPath = new URL(p.link).pathname;
  const path = DELETED_PAGES[oldPath] ?? oldPath; // straight to the new page, not via the deleted one
  redirects.push(r("/", path, { has: [{ type: "query", key: "page_id", value: String(p.id) }] }));
  redirects.push(r("/", path, { has: [{ type: "query", key: "p", value: String(p.id) }] }));
}

// Feeds and archives that only existed because of WordPress
redirects.push(
  r("/feed/", "/"),
  r("/comments/feed/", "/"),
  r("/:path*/feed/", "/:path*/"),
  ...terms.categories.map((c) => r(new URL(c.link).pathname, "/")),
  ...terms.tags.map((t) => r(new URL(t.link).pathname, "/")),
  r("/author/:slug/", "/about/")
);

// Search Console still has the Yoast sitemap URLs
redirects.push(
  r("/sitemap_index.xml", "/sitemap-index.xml"),
  r("/wp-sitemap.xml", "/sitemap-index.xml"),
  r("/:type(page|post|category|post_tag|author)-sitemap.xml", "/sitemap-index.xml")
);

// Resized copies WordPress made of each upload -> the original file
redirects.push(
  r("/wp-content/uploads/:path*/:name-:w(\\d+)x:h(\\d+).:ext(jpg|jpeg|png|gif|webp)", "/wp-content/uploads/:path*/:name.:ext"),
  r("/wp-content/uploads/:path*/:name-scaled.:ext(jpg|jpeg|png|webp)", "/wp-content/uploads/:path*/:name.:ext")
);

// The earlier Astro lab build had one page per project
redirects.push(r("/how-its-built/", "/work/"), ...projects.map((p) => r(`/work/${p.slug}/`, "/work/")));

const config = {
  $schema: "https://openapi.vercel.sh/vercel.json",
  framework: "astro",
  buildCommand: "npm run build",
  outputDirectory: "dist",
  trailingSlash: true,
  cleanUrls: false,
  redirects,
  headers: [
    // Hashed files never change: cache for a year
    { source: "/_astro/(.*)", headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }] },
    { source: "/wp-content/(.*)", headers: [{ key: "Cache-Control", value: "public, max-age=2592000" }] }
  ]
};

await writeFile(ROOT + "vercel.json", JSON.stringify(config, null, 2) + "\n");
console.log(`vercel.json: ${redirects.length} redirects`);
