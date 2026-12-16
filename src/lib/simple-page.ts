/**
 * Pages that never existed in WordPress (404, thank-you) still go through
 * GenPage. They borrow the home page's shell and stylesheets and add a short
 * block of HTML, styled like the hero on the Tools page.
 */
import home from "../data/pages/index.json";

export function simplePage(opts: { path: string; title: string; eyebrow: string; heading: string; body: string; index?: boolean }) {
  return {
    id: 0,
    path: opts.path,
    title: opts.title,
    seo: { title: `${opts.title} | HJ Miranda`, description: "", robots: { index: opts.index ?? false, follow: true } },
    bodyCls: "page wp-theme-hello-elementor wp-child-theme-hello-elementor-child elementor-kit-5",
    main: home.main,
    styles: home.styles,
    layout: "html",
    html: `<section style="max-width:1200px;margin:0 auto;padding:calc(var(--hjm-hd-h,88px) + clamp(40px,6vw,80px)) 24px clamp(64px,8vw,120px)">
  <p style="margin:0 0 18px;font:400 13px/1 'Geist Mono',ui-monospace,monospace;color:var(--hjm-cobalt,#2952E3)">${opts.eyebrow}</p>
  <h1 style="margin:0 0 16px;max-width:18ch;font:600 clamp(2.5rem,4.44vw,4rem)/1.04 'Geist',system-ui,sans-serif;letter-spacing:-.035em;color:var(--hjm-ink,#0B0B0C)">${opts.heading}</h1>
  <div style="max-width:60ch;font-size:18px;line-height:1.6;color:var(--hjm-graphite,#4B4B52)">${opts.body}</div>
</section>`
  };
}
