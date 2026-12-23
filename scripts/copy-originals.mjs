#!/usr/bin/env node
/**
 * Runs after `astro build`. Pages use the optimized /_astro/ images, but old
 * links to /wp-content/uploads/... (Google Images, social shares, schema) should
 * keep working. So the original files are copied back to their old paths in dist/.
 * They live once in src/assets/wp/ and are only duplicated in the build output.
 */
import { cp, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const from = join(ROOT, "src/assets/wp");
const to = join(ROOT, "dist/wp-content/uploads");

await cp(from, to, { recursive: true, force: false });
const count = (await readdir(to, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).length;
console.log(`copy-originals: ${count} files at /wp-content/uploads/`);
