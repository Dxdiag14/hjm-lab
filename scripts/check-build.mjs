#!/usr/bin/env node
/**
 * Checks the finished build before it ships.
 *   1. Every old WordPress URL either exists in dist/ or has a redirect
 *   2. Every link and image on every page points somewhere that exists
 *   3. No page still loads anything from the WordPress server
 *      (except the AI tool APIs listed in ALLOWED_WP_CALLS)
 *   4. How much JavaScript each page ships, and its size
 * Redirects are tested with path-to-regexp, the same matcher Vercel uses.
 */
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { match, compile } from "path-to-regexp";
import * as cheerio from "cheerio";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(ROOT, "dist");
const vercel = JSON.parse(await readFile(join(ROOT, "vercel.json"), "utf8"));
const oldUrls = JSON.parse(await readFile(join(ROOT, "src/content/wp/old-urls.json"), "utf8"));
const WP = /^https?:\/\/(www\.)?hjmiranda\.com/; // the WordPress site (not lab.hjmiranda.com)
const ALLOWED_WP_CALLS = [/^https:\/\/hjmiranda\.com\/wp-json\/hjm\/v1\//];

const problems = [];
const exists = async (p) => stat(p).then(() => true, () => false);

async function servedFile(path) {
  const clean = decodeURIComponent(path.split(/[?#]/)[0]);
  if (await exists(join(DIST, clean)) && !(await stat(join(DIST, clean))).isDirectory()) return true;
  return exists(join(DIST, clean, "index.html"));
}

function redirectFor(url) {
  const u = new URL(url, "https://x.test");
  for (const rule of vercel.redirects) {
    if (rule.has?.some((h) => h.type === "query" && u.searchParams.get(h.key) !== h.value)) continue;
    const m = match(rule.source, { decode: decodeURIComponent })(u.pathname);
    if (m) return compile(rule.destination)(m.params);
  }
  return null;
}

// Vercel applies redirects first, then looks for a file
async function resolves(path) {
  const to = redirectFor(path);
  if (to) return (await servedFile(to)) ? to : null;
  return (await servedFile(path)) ? path : null;
}

// 1. Old URLs
for (const url of oldUrls) if (!(await resolves(url))) problems.push(`old URL ${url} has no page and no redirect`);

const samples = ["/?page_id=2690", "/feed/", "/work/feed/", "/category/uncategorized/", "/sitemap_index.xml", "/page-sitemap.xml",
  "/wp-content/uploads/2026/10/hj-miranda-hero-1024x683.webp", "/how-its-built/", "/work/hiller-commercial-floors/"];
const redirectReport = [];
for (const s of samples) {
  const to = await resolves(s);
  redirectReport.push(`  ${s.padEnd(58)} -> ${to ?? "NOT FOUND"}`);
  if (!to && !s.includes("hero")) problems.push(`sample ${s} does not resolve`);
}

// 2-4. Pages
async function* htmlFiles(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* htmlFiles(p);
    else if (e.name.endsWith(".html")) yield p;
  }
}

const rows = [];
for await (const file of htmlFiles(DIST)) {
  const html = await readFile(file, "utf8");
  const $ = cheerio.load(html);
  const page = "/" + file.slice(DIST.length + 1).replaceAll("\\", "/").replace(/index\.html$/, "");

  const refs = new Set();
  $("a[href], link[href]:not([rel=canonical])").each((_, e) => refs.add($(e).attr("href")));
  $("img[src], source[src], script[src], iframe[src]").each((_, e) => refs.add($(e).attr("src")));
  $("img[srcset]").each((_, e) => $(e).attr("srcset").split(",").forEach((s) => refs.add(s.trim().split(/\s+/)[0])));
  for (const m of html.matchAll(/url\(([^)'"]+)\)/g)) refs.add(m[1]);

  for (const ref of refs) {
    if (!ref || /^(#|mailto:|tel:|javascript:|data:)/.test(ref)) continue;
    if (/^https?:\/\//.test(ref)) {
      if (WP.test(ref) && !ALLOWED_WP_CALLS.some((re) => re.test(ref))) problems.push(`${page}: still points at WordPress: ${ref}`);
      continue;
    }
    if (ref.startsWith("/api/")) continue;
    if (!ref.startsWith("/")) continue;
    if (!(await resolves(ref))) problems.push(`${page}: broken link or file ${ref}`);
  }
  for (const m of html.matchAll(/https?:\\?\/\\?\/(?:www\.)?hjmiranda\.com\\?\/[^"'\s<)]*/g)) {
    const u = m[0].replace(/\\\//g, "/");
    if (!ALLOWED_WP_CALLS.some((re) => re.test(u)) && !/application\/ld\+json/.test(html.slice(Math.max(0, m.index - 3000), m.index)) ) {
      if (!/<link rel="canonical"|og:url|og:image|Sitemap/.test(html.slice(Math.max(0, m.index - 60), m.index))) problems.push(`${page}: WordPress URL in code: ${u.slice(0, 90)}`);
    }
  }

  const scripts = $("script").toArray().filter((s) => $(s).attr("type") !== "application/ld+json");
  const js = scripts.reduce((n, s) => n + ($(s).html() || "").length, 0);
  rows.push({ page, kb: Math.round(html.length / 1024), gz: Math.round(gzipSync(html).length / 1024), scripts: scripts.length, js: Math.round(js / 1024 * 10) / 10 });
}

rows.sort((a, b) => a.page.localeCompare(b.page));
console.log("page".padEnd(42), "html KB  gzip KB  scripts  JS KB");
for (const r of rows) console.log(r.page.padEnd(42), String(r.kb).padStart(7), String(r.gz).padStart(8), String(r.scripts).padStart(8), String(r.js).padStart(6));
console.log("\nRedirect samples:\n" + redirectReport.join("\n"));
const unique = [...new Set(problems)];
console.log(unique.length ? `\n${unique.length} problem(s):\n  ${unique.join("\n  ")}` : "\nNo problems found.");
process.exit(unique.length ? 1 : 0);
