// @ts-check
import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";
import { readdirSync, readFileSync } from "node:fs";

// The domain the site will live on. Canonical URLs, the sitemap and schema use it.
// Override with SITE_URL in Vercel while testing on a preview domain if you like.
const SITE = process.env.SITE_URL || "https://hjmiranda.com";

// Pages WordPress marked "noindex" stay out of the sitemap.
const noindex = readdirSync("./src/data/pages")
  .map((f) => JSON.parse(readFileSync(`./src/data/pages/${f}`, "utf8")))
  .filter((p) => !p.seo.robots.index)
  .map((p) => new URL(p.path, SITE).href);
const hidden = [...noindex, ...["/404/", "/before-after-sample/", "/thank-you/", "/message-failed/"].map((p) => new URL(p, SITE).href)];

// Fully static: every page is plain HTML built once at deploy time.
export default defineConfig({
  site: SITE,
  trailingSlash: "always", // same URLs as WordPress: /about/, not /about
  build: { format: "directory" },
  integrations: [sitemap({ filter: (page) => !hidden.includes(page) })]
});
