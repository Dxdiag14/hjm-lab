#!/usr/bin/env node
/**
 * Step 2 of the migration: turn the WordPress export into page data.
 *
 * Reads   wordpress-export/html/*.html, wordpress-export/css/*, src/content/wp/*.json
 * Writes  src/data/pages/<key>.json   one file per page, read by GenPage.astro
 *         src/data/site.json          header, footer, analytics settings
 *         src/styles/wp/*.css         original stylesheets + the inline <style> blocks
 *
 * Elementor pages become a tree of nodes:
 *   { t: "box", id, layout: "flex" | "grid", boxed, cls, attrs, children }
 *   { t: "heading" | "text" | "image" | "imageBox" | "button" | "list" | "html" | "nav" | "raw", ... }
 * Hand-coded pages (Custom HTML) keep their HTML as one block.
 *
 * WordPress links are made relative, image URLs become "wp:2026/10/file.jpg"
 * references (resolved to optimized /_astro/ files at build), and Contact Form 7
 * forms are pointed at /api/contact so they work without JavaScript.
 */
import * as cheerio from "cheerio";
import { readFile, writeFile, mkdir, readdir, rm, copyFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const WP = join(ROOT, "src/content/wp");
const OUT = join(ROOT, "src/data/pages");
const STY = join(ROOT, "src/styles/wp");
const read = async (p) => JSON.parse(await readFile(p, "utf8"));

const site = await read(join(WP, "site.json"));
const ORIGIN = new URL(site.url).origin;
const pages = await read(join(WP, "pages.json"));
const cssFiles = await read(join(WP, "css-files.json"));
const media = await read(join(WP, "media.json"));

// ---------- URL and content clean-up ----------

const uploadRel = (url) => {
  const m = String(url).match(/\/wp-content\/uploads\/(.+?)(?:[?#].*)?$/);
  return m ? decodeURIComponent(m[1]) : null;
};
const originalRel = (rel) => rel.replace(/-\d+x\d+(?=\.[a-z0-9]+$)/i, "").replace(/-scaled(?=\.[a-z0-9]+$)/i, "");
const isImage = (rel) => /\.(jpe?g|png|gif|webp|avif|svg)$/i.test(rel);

/** Image URL -> "wp:<path of the original file>" when we have that file. */
function imageRef(url) {
  const rel = uploadRel(url);
  if (!rel || !isImage(rel)) return url;
  const orig = originalRel(rel);
  return media[orig] ? `wp:${orig}` : url;
}

/** Make hjmiranda.com links relative and turn image URLs into wp: references. */
function cleanHtml(html) {
  if (!html) return html;
  const origin = ORIGIN.replace(/[.]/g, "\\.");
  return html
    // image files (also inside srcset and inline styles)
    .replace(new RegExp(`(?:${origin})?/wp-content/uploads/[^"'\\s),]+\\.(?:jpe?g|png|gif|webp|avif|svg)`, "gi"), (u) => imageRef(u))
    // page links: https://hjmiranda.com/x/ -> /x/  (API calls and wp-content stay absolute or local)
    .replace(new RegExp(`${origin}(?!/wp-json)(/[^"'\\s<]*)?`, "g"), (_, path) => path || "/")
    // srcset lists of the same image in other sizes are no longer needed
    .replace(/\s(?:srcset|sizes)="[^"]*"/g, "");
}

/** Contact Form 7 -> plain HTML form posting to our Vercel function. */
function convertForms($, scope) {
  $(scope).find(".wpcf7").each((_, wrap) => {
    const $wrap = $(wrap);
    const form = $wrap.find("form").first();
    form.attr("action", "/api/contact").attr("method", "post");
    form.removeAttr("novalidate").removeAttr("data-status").removeAttr("aria-label");
    form.find("input[type=hidden]").remove();
    form.find(".wpcf7-response-output, .wpcf7-spinner").remove();
    form.prepend(
      `<input type="hidden" name="_form" value="${$wrap.attr("id") || "contact"}">` +
      `<div class="hp-field" aria-hidden="true"><label>Leave this empty<input type="text" name="_gotcha" tabindex="-1" autocomplete="off"></label></div>`
    );
    form.find("[aria-required=true]").attr("required", "");
  });
}

function attrsOf(el, skip = []) {
  const out = {};
  for (const [k, v] of Object.entries(el.attribs || {})) if (!skip.includes(k)) out[k] = v;
  return out;
}

// ---------- Elementor tree -> nodes ----------

const BOX_CLASSES = /^(elementor-element|elementor-element-[0-9a-f]+|e-con|e-parent|e-child|e-flex|e-grid|e-con-boxed|e-con-full|e-lazyloaded)$/;

function convertTree($, root) {
  return $(root).children().toArray().map((el) => convertNode($, el)).filter(Boolean);
}

function convertNode($, el) {
  const $el = $(el);
  const cls = ($el.attr("class") || "").split(/\s+/).filter(Boolean);
  const id = $el.attr("data-id");

  if (cls.includes("e-con")) {
    const boxed = cls.includes("e-con-boxed");
    const inner = boxed ? $el.children(".e-con-inner").first() : $el;
    return {
      t: "box",
      id,
      layout: cls.includes("e-grid") ? "grid" : "flex",
      boxed,
      level: cls.includes("e-parent") ? "parent" : "child",
      cls: cls.filter((c) => !BOX_CLASSES.test(c)).join(" ") || undefined,
      attrs: keepAttrs(el),
      children: convertTree($, inner)
    };
  }

  const wtype = $el.attr("data-widget_type");
  if (!wtype) return { t: "html", html: cleanHtml($.html(el)) };

  const type = wtype.split(".")[0];
  const base = {
    w: type,
    id,
    cls: cls.filter((c) => !/^(elementor-element|elementor-element-[0-9a-f]+|elementor-widget|elementor-widget-[a-z0-9-]+)$/.test(c)).join(" ") || undefined,
    attrs: keepAttrs(el)
  };
  const body = $el.children(".elementor-widget-container").length ? $el.children(".elementor-widget-container") : $el;
  const inner = () => cleanHtml(body.html().trim());

  switch (type) {
    case "heading": {
      const h = body.find(".elementor-heading-title").first();
      return { t: "heading", ...base, tag: h.prop("tagName").toLowerCase(), titleCls: h.attr("class"), html: cleanHtml(h.html().trim()) };
    }
    case "text-editor":
      return { t: "text", ...base, html: inner() };
    case "image": {
      const img = body.find("img").first();
      const a = body.find("a").first();
      const cap = body.find("figcaption").first();
      if (!img.length || body.children().length > 2) return { t: "raw", type, ...base, html: inner() };
      return {
        t: "image", ...base,
        img: imgData(img),
        link: a.length ? cleanHtml(a.attr("href")) : undefined,
        caption: cap.length ? cleanHtml(cap.html()) : undefined
      };
    }
    case "image-box": {
      const img = body.find(".elementor-image-box-img img").first();
      const title = body.find(".elementor-image-box-title").first();
      const desc = body.find(".elementor-image-box-description").first();
      const link = body.find(".elementor-image-box-img a, .elementor-image-box-title a").first();
      return {
        t: "imageBox", ...base,
        img: img.length ? imgData(img) : undefined,
        link: link.length ? cleanHtml(link.attr("href")) : undefined,
        titleTag: title.length ? title.prop("tagName").toLowerCase() : undefined,
        title: title.length ? cleanHtml((title.children("a").length ? title.children("a").html() : title.html()).trim()) : undefined,
        desc: desc.length ? cleanHtml(desc.html().trim()) : undefined
      };
    }
    case "button": {
      const a = body.find("a.elementor-button, .elementor-button").first();
      const icon = body.find(".elementor-button-icon").first();
      return {
        t: "button", ...base,
        href: a.attr("href") ? cleanHtml(a.attr("href")) : undefined,
        linkCls: a.attr("class"),
        linkAttrs: attrsOf(a[0], ["class", "href"]),
        text: cleanHtml(body.find(".elementor-button-text").first().html()?.trim() || ""),
        icon: icon.length ? cleanHtml(icon.html().trim()) : undefined,
        iconAlign: icon.length ? (icon.attr("class").match(/elementor-align-icon-(\w+)/)?.[1] || undefined) : undefined
      };
    }
    case "icon-list": {
      const ul = body.find("ul").first();
      return {
        t: "list", ...base,
        ulCls: ul.attr("class"),
        items: ul.children("li").toArray().map((li) => {
          const $li = $(li);
          const a = $li.children("a").first();
          return {
            liCls: $li.attr("class"),
            href: a.length ? cleanHtml(a.attr("href")) : undefined,
            icon: $li.find(".elementor-icon-list-icon").length ? cleanHtml($li.find(".elementor-icon-list-icon").first().html().trim()) : undefined,
            html: cleanHtml($li.find(".elementor-icon-list-text").first().html()?.trim() || "")
          };
        })
      };
    }
    case "html":
      return { t: "html", ...base, html: inner() };
    case "shortcode":
      return { t: "html", ...base, wrapCls: "elementor-shortcode", html: cleanHtml(body.find(".elementor-shortcode").first().html()?.trim() || inner()) };
    case "ekit-nav-menu": {
      const nav = body.find("nav").first();
      return {
        t: "nav", ...base,
        navAttrs: attrsOf(nav[0], ["data-hamburger-icon", "data-hamburger-icon-type", "data-responsive-breakpoint", "data-close-on-anchor"]),
        containerCls: body.find(".elementskit-menu-container").attr("class"),
        ulCls: body.find("ul.elementskit-navbar-nav").attr("class"),
        label: nav.attr("aria-label") || "Main menu",
        items: body.find("ul.elementskit-navbar-nav > li").toArray().map((li) => {
          const a = $(li).children("a").first();
          return { text: a.text().trim(), href: cleanHtml(a.attr("href")), liCls: $(li).attr("class").replace(/\s*current[-_a-z]*/g, ""), aCls: a.attr("class") };
        })
      };
    }
    default:
      // Anything else (divider, nested tabs, ElementsKit widgets) is kept as-is.
      return { t: "raw", type, ...base, wtype, html: inner() };
  }
}

function imgData(img) {
  return {
    src: imageRef(img.attr("src")),
    alt: img.attr("alt") || "",
    width: Number(img.attr("width")) || undefined,
    height: Number(img.attr("height")) || undefined,
    cls: img.attr("class")?.replace(/\s*wp-image-\d+/, "") || undefined,
    loading: img.attr("loading") === "eager" || img.attr("fetchpriority") === "high" ? "eager" : undefined
  };
}

/** Attributes worth keeping on containers and widgets (anchors, ARIA, settings). */
function keepAttrs(el) {
  const out = {};
  for (const [k, v] of Object.entries(el.attribs || {})) {
    if (k === "id" || k.startsWith("aria-") || k === "role" || k === "data-settings" || k === "style") out[k] = cleanHtml(v);
  }
  return Object.keys(out).length ? out : undefined;
}

// ---------- styles ----------

await rm(STY, { recursive: true, force: true });
await mkdir(STY, { recursive: true });
for (const name of Object.values(cssFiles)) await copyFile(join(ROOT, "wordpress-export/css", name), join(STY, name));

const inlineSeen = new Map();
async function styleList($, scopeToSkip) {
  const list = [];
  for (const el of $("link[rel=stylesheet], style").toArray()) {
    if (scopeToSkip.some((s) => $(el).closest(s).length)) continue; // styles inside content travel with the content
    if (el.tagName === "link") {
      const u = new URL($(el).attr("href"), ORIGIN);
      const name = cssFiles[u.origin + u.pathname];
      if (name) list.push(name);
      continue;
    }
    const css = $(el).html();
    const id = $(el).attr("id") || "inline";
    if (!css.trim() || /^(litespeed|wp-img-auto-sizes)/.test(id)) continue;
    const key = `inline-${id.replace(/[^a-z0-9-]/gi, "")}-${createHash("md5").update(css).digest("hex").slice(0, 6)}.css`;
    if (!inlineSeen.has(key)) {
      inlineSeen.set(key, true);
      await writeFile(join(STY, key), cleanHtml(css)); // wp: image refs are resolved at build
    }
    list.push(key);
  }
  return list;
}

// ---------- sections WordPress adds outside the content ----------

/**
 * A few sections are printed by a Code Snippet at the end of <body>, and a
 * footer script moves them into place after the page loads. We do that move
 * here, once, at build time. Found by reading those footer scripts.
 *   #about (About page)  goes before the experience container 2e6bfd3
 *   #faq   (home page)   goes before the contact container d2f3ef3
 */
const PLACE = {
  about: { before: "2e6bfd3", addCls: "in" },
  faq: { before: "d2f3ef3" }
};

function bodyExtras($) {
  return $("body").children().toArray().filter((e) =>
    !["script", "style", "link", "noscript", "template", "main"].includes(e.tagName) &&
    !/ekit-template-content|skip-link|elementor\b/.test($(e).attr("class") || "")
  );
}

function insertBefore(nodes, id, node) {
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].id === id) { nodes.splice(i, 0, node); return true; }
    if (nodes[i].children && insertBefore(nodes[i].children, id, node)) return true;
  }
  return false;
}

// ---------- pages ----------

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });

const htmlFiles = new Set(await readdir(join(ROOT, "wordpress-export/html")));
let chrome = null;
const summary = [];

for (const p of pages) {
  const path = new URL(p.link).pathname;
  const key = path.replace(/^\/|\/$/g, "").replace(/\//g, "__") || "index";
  if (!htmlFiles.has(`${key}.html`)) continue;
  const $ = cheerio.load(await readFile(join(ROOT, "wordpress-export/html", `${key}.html`), "utf8"));

  const header = $(".ekit-template-content-header").first();
  const footer = $(".ekit-template-content-footer").first();
  // Elementor Canvas pages have no theme header, footer or <main>: the content sits in <body>.
  const canvas = !$("main#content").length;
  const main = canvas ? $("body") : $("main#content").first();
  convertForms($, main);

  // Header and footer are the same on every page: take them once, from the home page.
  if (!canvas && (key === "index" || !chrome)) {
    chrome = {
      header: { cls: header.attr("class"), root: rootAttrs(header.children(".elementor").first()), nodes: convertTree($, header.children(".elementor").first()) },
      footer: { cls: footer.attr("class"), root: rootAttrs(footer.children(".elementor").first()), nodes: convertTree($, footer.children(".elementor").first()) }
    };
  }

  const elementorRoot = main.children(".elementor[data-elementor-type=wp-page], main > .elementor").first().length
    ? main.children(".elementor").first()
    : main.find(`.elementor-${p.id}`).first();
  const y = p.yoast_head_json || {};
  const og = y.og_image?.[0];

  const page = {
    id: p.id,
    path,
    title: cheerio.load(p.title.rendered).text(),
    modified: p.modified,
    seo: {
      title: y.title || cheerio.load(p.title.rendered).text(),
      description: y.description || y.og_description || "",
      robots: { index: y.robots?.index !== "noindex", follow: y.robots?.follow !== "nofollow" },
      ogTitle: y.og_title,
      ogDescription: y.og_description,
      ogImage: og ? imageRef(og.url) : undefined,
      // absolute URLs are required in schema: keep them, with a {SITE} placeholder for the new domain
      schema: y.schema ? JSON.parse(JSON.stringify(y.schema).replaceAll(ORIGIN, "{SITE}")) : undefined
    },
    bodyCls: $("body").attr("class"),
    canvas: canvas || undefined,
    main: canvas ? undefined : attrsOf(main[0]),
    styles: await styleList($, canvas ? [`.elementor-${p.id}`] : ["main#content"]),
    ...(elementorRoot.length
      ? { layout: "elementor", root: rootAttrs(elementorRoot), nodes: convertTree($, elementorRoot) }
      : { layout: "html", html: cleanHtml(main.html().trim()) })
  };

  for (const el of bodyExtras($)) {
    const place = PLACE[$(el).attr("id")];
    if (!place || page.layout !== "elementor") { console.warn(`  ! ${path}: unplaced section <${el.tagName} id="${$(el).attr("id") || ""}">`); continue; }
    $(el).removeAttr("hidden");
    if (place.addCls) $(el).addClass(place.addCls);
    if (!insertBefore(page.nodes, place.before, { t: "html", html: cleanHtml($.html(el)) })) console.warn(`  ! ${path}: target ${place.before} not found`);
  }

  await writeFile(join(OUT, `${key}.json`), JSON.stringify(page, null, 1));
  summary.push(`${page.layout.padEnd(9)} ${path}`);
}

function rootAttrs($root) {
  return { cls: $root.attr("class"), elementorId: $root.attr("data-elementor-id"), elementorType: $root.attr("data-elementor-type") };
}

// The full-screen mobile menu on hjmiranda.com is built by a footer script
// (hjm-menu). Its contact details live in that script, so they are copied here.
const menu = {
  status: "Available for freelance projects",
  email: "hjmiranda02@gmail.com",
  social: [
    ["LinkedIn", "https://www.linkedin.com/in/hj-miranda-b20039204/"],
    ["GitHub", "https://github.com/Dxdiag14"],
    ["Résumé (PDF)", "/wp-content/uploads/2026/12/HJ-Miranda-Resume.pdf"]
  ]
};

await writeFile(join(ROOT, "src/data/site.json"), JSON.stringify({ name: site.name, tagline: site.description, menu, ...chrome }, null, 1));
console.log(summary.sort().join("\n"));
console.log(`\n${summary.length} pages -> src/data/pages/, ${Object.keys(cssFiles).length + inlineSeen.size} stylesheets -> src/styles/wp/`);
