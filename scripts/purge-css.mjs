#!/usr/bin/env node
/**
 * Runs after `astro build`. Every page carries the full set of stylesheets
 * WordPress loaded for it (about 600 KB). PurgeCSS reads the finished HTML,
 * including inline scripts, and keeps only the CSS rules that page can use.
 * Lightning CSS then minifies what's left.
 */
import { PurgeCSS } from "purgecss";
import { transform } from "lightningcss";
import { readFile, writeFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const DIST = fileURLToPath(new URL("../dist/", import.meta.url));

async function* htmlFiles(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* htmlFiles(p);
    else if (e.name.endsWith(".html")) yield p;
  }
}

const STYLE = /<style data-wp-css>([\s\S]*?)<\/style>/;
let before = 0, after = 0, pages = 0;

for await (const file of htmlFiles(DIST)) {
  const html = await readFile(file, "utf8");
  const m = html.match(STYLE);
  if (!m) continue;

  const [result] = await new PurgeCSS().purge({
    // scan the page without the CSS itself, or every class name would look "used"
    content: [{ raw: html.replace(m[0], ""), extension: "html" }],
    css: [{ raw: m[1] }],
    // Class names used only in scripts (e.g. "is-open" added on click) are found
    // automatically, because the inline <script>s are part of the HTML we scan.
    safelist: { standard: [/^is-/, /^has-/] },
    fontFace: false, // keep @font-face: pages also use fonts in inline style="" attributes, which PurgeCSS does not read
    keyframes: true,
    variables: false
  });
  const code = transform({ filename: "page.css", code: Buffer.from(result.css), minify: true, errorRecovery: true }).code.toString();

  await writeFile(file, html.replace(STYLE, () => `<style>${code}</style>`));
  before += m[1].length; after += code.length; pages++;
}

const kb = (n) => `${Math.round(n / 1024)} KB`;
console.log(`purge-css: ${pages} pages, CSS ${kb(before / pages)} -> ${kb(after / pages)} per page on average`);
