/**
 * Images exported from WordPress live in src/assets/wp/YYYY/MM/.
 * Page data points at them as "wp:2026/10/file.jpg". At build time Astro turns
 * each one into an optimized WebP under /_astro/ (hashed name, cached forever).
 */
import { getImage } from "astro:assets";
import type { ImageMetadata } from "astro";

const files = import.meta.glob<{ default: ImageMetadata }>(
  "/src/assets/wp/**/*.{jpg,jpeg,png,gif,webp,avif,svg,JPG,JPEG,PNG}",
  { eager: true }
);

const byRef = new Map<string, ImageMetadata>();
for (const [path, mod] of Object.entries(files)) byRef.set(path.replace("/src/assets/wp/", ""), mod.default);

export function asset(ref: string): ImageMetadata | null {
  return ref?.startsWith("wp:") ? byRef.get(ref.slice(3)) ?? null : null;
}

const STEPS = [480, 768, 1080, 1440, 1920];

export interface Img {
  src: string;
  srcset?: string;
  sizes?: string;
  width?: number;
  height?: number;
}

const cache = new Map<string, Promise<Img>>();

/**
 * Optimized version of a wp: image. `display` is the width it is shown at
 * (from the old <img width>), used for `sizes` and to cap the file size.
 */
export function optimize(ref: string, display?: number): Promise<Img> {
  const key = `${ref}@${display ?? ""}`;
  if (!cache.has(key)) cache.set(key, build(ref, display));
  return cache.get(key)!;
}

async function build(ref: string, display?: number): Promise<Img> {
  const meta = asset(ref);
  if (!meta) return { src: ref.startsWith("wp:") ? `/wp-content/uploads/${ref.slice(3)}` : ref, width: display };
  if (meta.format === "svg") return { src: (await getImage({ src: meta })).src, width: meta.width, height: meta.height };

  const shown = Math.min(display || meta.width, meta.width);
  const widths = [...new Set([...STEPS.filter((w) => w < meta.width && w <= shown * 2), Math.min(meta.width, shown * 2)])];
  const img = await getImage({ src: meta, format: "webp", widths, sizes: `(max-width: ${shown}px) 100vw, ${shown}px` });
  return {
    src: img.src,
    srcset: img.srcSet.attribute || undefined,
    sizes: img.attributes.sizes as string | undefined,
    width: shown,
    height: Math.round((meta.height / meta.width) * shown)
  };
}

/** Replace every wp: image reference inside a block of HTML or CSS. */
export async function resolveHtml(html: string | undefined): Promise<string> {
  if (!html || !html.includes("wp:")) return html ?? "";
  const refs = [...new Set(html.match(/wp:[^"'\s)<>,]+?\.(?:jpe?g|png|gif|webp|avif|svg)/gi) ?? [])];
  let out = html;
  for (const ref of refs) {
    const img = await optimize(ref, 1440);
    out = out.split(ref).join(img.src);
  }
  return out;
}
