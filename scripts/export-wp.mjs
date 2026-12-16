#!/usr/bin/env node
/**
 * One-time WordPress export (the Mavan pattern).
 *
 * Pulls every public page, post and custom post type, their SEO data, and all
 * images out of WordPress and writes them into this repo. After this runs, the
 * Astro site has everything it needs and WordPress is no longer used at
 * build time or runtime.
 *
 * Output
 *   src/content/wp/site.json        site name, tagline, URL
 *   src/content/wp/<type>.json      one file per post type (pages, posts, projects...)
 *   src/content/wp/terms.json       categories and tags
 *   src/content/wp/media.json       every image: WP URL -> local file, alt, size
 *   src/content/wp/old-urls.json    every URL the old site had (for redirects)
 *   src/assets/wp/YYYY/MM/*         the original image files
 *   wordpress-export/html/*.html    each page as WordPress made it (before LiteSpeed)
 *   wordpress-export/css/*.css      the original stylesheets
 *   public/wp-content/...           fonts, CSS images and PDFs, at their old paths
 *
 * Usage
 *   node scripts/export-wp.mjs                 (defaults to https://hjmiranda.com)
 *   WP_URL=https://example.com node scripts/export-wp.mjs
 *
 * Safe to run again: it overwrites the JSON and skips images it already has.
 * Read-only on WordPress: it only sends GET requests.
 */
import { mkdir, writeFile, access } from "node:fs/promises";
import { dirname, join } from "node:path";

const SITE = (process.env.WP_URL || "https://hjmiranda.com").replace(/\/$/, "");
const API = `${SITE}/wp-json/wp/v2`;
const ROOT = new URL("..", import.meta.url).pathname;
const OUT = join(ROOT, "src/content/wp");
const ASSETS = join(ROOT, "src/assets/wp");
const HTML = join(ROOT, "wordpress-export/html");

// Post types that are WordPress internals, not site content.
const SKIP_TYPES = new Set([
  "attachment", "nav_menu_item", "wp_block", "wp_template", "wp_template_part",
  "wp_navigation", "wp_global_styles", "wp_font_family", "wp_font_face",
  "elementor_library", "e-landing-page", "e-floating-buttons", "elementskit_template"
]);

/** Items without a real public URL (e.g. ?hjm_project=x) have no page to copy. */
const hasPage = (p) => p.link && !new URL(p.link).search;

const FIELDS = [
  "id", "slug", "link", "type", "status", "parent", "menu_order", "date", "modified",
  "title", "content", "excerpt", "featured_media", "categories", "tags", "template",
  "meta", "yoast_head_json", "hjm_image", "hjm_platforms"
].join(",");

// ---------- helpers ----------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url, { json = true, tries = 3 } = {}) {
  for (let i = 1; i <= tries; i++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": "hjm-lab-export/1.0" } });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      return json ? { data: await res.json(), headers: res.headers } : res;
    } catch (err) {
      if (i === tries) throw new Error(`GET ${url} failed: ${err.message}`);
      await sleep(800 * i);
    }
  }
}

/** Read every page of a paginated REST collection. */
async function getAll(path, params = "") {
  const items = [];
  for (let page = 1; ; page++) {
    const sep = path.includes("?") ? "&" : "?";
    const res = await get(`${API}/${path}${sep}per_page=100&page=${page}${params}`);
    if (!res) break;
    items.push(...res.data);
    const total = Number(res.headers.get("x-wp-totalpages") || 1);
    if (page >= total) break;
  }
  return items;
}

/** Run async jobs with a small concurrency limit (be kind to the host). */
async function pool(items, size, fn) {
  const queue = [...items];
  const workers = Array.from({ length: size }, async () => {
    while (queue.length) await fn(queue.shift());
  });
  await Promise.all(workers);
}

const exists = (p) => access(p).then(() => true, () => false);

async function save(path, data) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, typeof data === "string" || data instanceof Uint8Array ? data : JSON.stringify(data, null, 1));
}

/** /wp-content/uploads/2026/10/foo-1024x683.jpg -> 2026/10/foo.jpg (the original). */
function uploadPath(url) {
  const m = String(url).match(/\/wp-content\/uploads\/(.+?)(?:[?#].*)?$/);
  if (!m) return null;
  return decodeURIComponent(m[1]).replace(/-\d+x\d+(?=\.[a-z0-9]+$)/i, "").replace(/-scaled(?=\.[a-z0-9]+$)/i, "");
}

const UPLOAD_RE = /https?:\/\/[^"'()\s]+\/wp-content\/uploads\/[^"'()\s,]+\.(?:jpe?g|png|gif|webp|avif|svg)/gi;

// ---------- export ----------

console.log(`Exporting ${SITE}\n`);

// 1. Site info
const root = await get(`${SITE}/wp-json/`);
if (!root) throw new Error(`No REST API at ${SITE}/wp-json/`);
await save(join(OUT, "site.json"), {
  name: root.data.name,
  description: root.data.description,
  url: root.data.url || SITE,
  exportedAt: new Date().toISOString()
});
console.log(`Site: ${root.data.name}`);

// 2. Content, one JSON file per public post type
const types = (await get(`${API}/types`)).data;
const content = {};
for (const t of Object.values(types)) {
  if (SKIP_TYPES.has(t.slug) || !t.rest_base) continue;
  const items = await getAll(t.rest_base, `&status=publish&_fields=${FIELDS}`).catch(() => []);
  if (!items.length) continue;
  content[t.rest_base] = items;
  await save(join(OUT, `${t.rest_base}.json`), items);
  console.log(`${t.rest_base}: ${items.length}`);
}

// 3. Categories and tags (their archive URLs need redirects later)
const terms = {
  categories: await getAll("categories", "&_fields=id,slug,name,link,count,parent").catch(() => []),
  tags: await getAll("tags", "&_fields=id,slug,name,link,count").catch(() => [])
};
await save(join(OUT, "terms.json"), terms);
console.log(`categories: ${terms.categories.length}, tags: ${terms.tags.length}`);

// 4. Old front-end HTML, plus the Yoast sitemap, so we know every URL the old site had
const oldUrls = new Set();
const allItems = Object.values(content).flat();
allItems.filter(hasPage).forEach((p) => oldUrls.add(new URL(p.link).pathname));
[...terms.categories, ...terms.tags].forEach((t) => t.count && t.link && oldUrls.add(new URL(t.link).pathname));

const sitemapIndex = await get(`${SITE}/sitemap_index.xml`, { json: false }).catch(() => null);
if (sitemapIndex) {
  const maps = [...(await sitemapIndex.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  for (const map of maps) {
    const res = await get(map, { json: false }).catch(() => null);
    if (!res) continue;
    for (const m of (await res.text()).matchAll(/<loc>([^<]+)<\/loc>/g)) {
      if (!/\/wp-content\//.test(m[1])) oldUrls.add(new URL(m[1]).pathname);
    }
  }
}

// LiteSpeed Cache bundles and rewrites CSS. ?LSCWP_CTRL=before_optm asks it for the
// page as WordPress made it, so we see the original stylesheets and inline styles.
const frontEndImages = new Set();
const styleFiles = new Set();
const docFiles = new Set();
await pool(allItems.filter(hasPage), 4, async (p) => {
  const res = await get(`${p.link}?LSCWP_CTRL=before_optm`, { json: false }).catch(() => null);
  if (!res) return;
  const html = await res.text();
  const path = new URL(p.link).pathname.replace(/^\/|\/$/g, "") || "index";
  await save(join(HTML, `${path.replace(/\//g, "__")}.html`), html);
  for (const m of html.matchAll(UPLOAD_RE)) frontEndImages.add(m[0]);
  for (const m of html.matchAll(/<link[^>]+rel=['"]stylesheet['"][^>]*href=['"]([^'"]+)['"]/g)) styleFiles.add(m[1]);
  for (const m of html.matchAll(/https?:\/\/[^"'\s]+\/wp-content\/uploads\/[^"'\s]+\.(?:pdf|docx?|xlsx?|zip|mp4|webm)/gi)) docFiles.add(m[0]);
});

// Original stylesheets, plus any fonts or images they point to with url(...)
const CSS = join(ROOT, "wordpress-export/css");
const cssIndex = {};
await pool([...styleFiles], 4, async (href) => {
  const url = new URL(href, SITE);
  const res = await get(url.href, { json: false }).catch(() => null);
  if (!res) return;
  let css = await res.text();
  const refs = [...css.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)].map((m) => m[1]).filter((u) => !u.startsWith("data:") && !u.startsWith("#"));
  for (const ref of new Set(refs)) {
    const abs = new URL(ref, url);
    if (abs.origin !== new URL(SITE).origin) continue;
    const local = abs.pathname; // same path as on WordPress, so old links keep working
    const dest = join(ROOT, "public", local);
    if (!(await exists(dest))) {
      const r = await get(abs.href, { json: false }).catch(() => null);
      if (r) await save(dest, new Uint8Array(await r.arrayBuffer()));
    }
    css = css.split(ref).join(local);
  }
  const name = url.pathname.replace(/^\/wp-content\//, "").replace(/[^a-z0-9.-]+/gi, "_");
  await save(join(CSS, name), css);
  cssIndex[url.origin + url.pathname] = name;
});
await save(join(OUT, "css-files.json"), cssIndex);

// Linked files that are not images (resume PDF, videos): copied to the same path under public/
for (const href of docFiles) {
  const dest = join(ROOT, "public", new URL(href).pathname);
  if (await exists(dest)) continue;
  const r = await get(href, { json: false }).catch(() => null);
  if (r) await save(dest, new Uint8Array(await r.arrayBuffer()));
}
console.log(`linked files: ${docFiles.size}`);
console.log(`stylesheets: ${Object.keys(cssIndex).length}`);
await save(join(OUT, "old-urls.json"), [...oldUrls].sort());
console.log(`old URLs: ${oldUrls.size}`);

// 5. Images: every media library item, plus any upload referenced in content or the old HTML
const media = await getAll("media", "&_fields=id,source_url,alt_text,media_details,mime_type").catch(() => []);
const byPath = new Map();
for (const m of media) {
  const rel = uploadPath(m.source_url);
  if (!rel) continue;
  byPath.set(rel, {
    id: m.id,
    url: m.source_url,
    file: `src/assets/wp/${rel}`,
    alt: m.alt_text || "",
    width: m.media_details?.width || null,
    height: m.media_details?.height || null,
    mime: m.mime_type
  });
}
const referenced = new Set(frontEndImages);
for (const p of allItems) for (const m of JSON.stringify(p).replace(/\\\//g, "/").matchAll(UPLOAD_RE)) referenced.add(m[0]);
for (const url of referenced) {
  const rel = uploadPath(url);
  if (rel && !byPath.has(rel)) {
    // Not in the media library (e.g. Elementor CSS backgrounds). Grab the original anyway.
    byPath.set(rel, { id: null, url: url.replace(/-\d+x\d+(?=\.[a-z0-9]+$)/i, ""), file: `src/assets/wp/${rel}`, alt: "", width: null, height: null, mime: null });
  }
}

let downloaded = 0, skipped = 0, failed = [];
await pool([...byPath.entries()], 6, async ([rel, m]) => {
  const dest = join(ASSETS, rel);
  if (await exists(dest)) return skipped++;
  const res = await get(m.url, { json: false }).catch(() => null);
  if (!res) return failed.push(m.url);
  await save(dest, new Uint8Array(await res.arrayBuffer()));
  downloaded++;
});
await save(join(OUT, "media.json"), Object.fromEntries([...byPath.entries()].sort()));
console.log(`images: ${byPath.size} (${downloaded} downloaded, ${skipped} already here, ${failed.length} failed)`);
if (failed.length) console.log("  failed:\n  " + failed.join("\n  "));

console.log("\nDone. Next: npm run build");
