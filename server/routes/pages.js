import config from "../config.js";
import { getSettings } from "../lib/settings.js";
import { listTopics } from "../lib/topics.js";
import {
  renderTopicIndex,
  renderTopicPage,
  invalidateTopicPages,
  inlineScriptHashes,
  extendCsp,
} from "../lib/topic-pages.js";
import {
  renderPage,
  applyInjections,
  hasCustomCode,
  invalidatePages,
  adsensePublisherIds,
} from "../lib/inject.js";

const SITEMAP_TTL_MS = 60 * 60 * 1000;
let sitemapCache = { at: 0, xml: "" };

/**
 * Ad and analytics tags cannot run under a hash-based policy, so the strict CSP
 * is relaxed only while the admin actually has custom code enabled. Applied to
 * every HTML route, because admin code is injected into every HTML route.
 *
 * The hashes have to come OUT, not just have 'unsafe-inline' added beside
 * them: a browser that sees any hash ignores 'unsafe-inline' (CSP level 2).
 * Leaving them in blocked every inline tag — the gtag('config') line among
 * them, so analytics recorded no page views at all.
 */
function relaxCspForCustomCode(reply) {
  if (!hasCustomCode()) return;
  const csp = reply.getHeader("content-security-policy");
  if (typeof csp !== "string") return;
  reply.header(
    "content-security-policy",
    csp
      .replace(/script-src ([^;]*)/, (full, body) =>
        "script-src " +
        body.replace(/'(?:sha256|sha384|sha512)-[^']*'/g, "").replace(/\s+/g, " ").trim() +
        " 'unsafe-inline' https: data:"
      )
      .replace(/img-src ([^;]*)/, "img-src $1 https: data:")
      .replace(/frame-src ([^;]*)/, "frame-src $1 https:")
      .replace(/connect-src ([^;]*)/, "connect-src $1 https:")
  );
}

export default async function registerPageRoutes(app) {
  /* The static HTML pages are served through here rather than by the static
     plugin so admin-authored head/footer code and ad slots can be injected.
     Results are cached per settings version, so this stays a memory read. */
  const STATIC_PAGES = {
    "/": "index.html",
    "/wordle-uk/": "wordle-uk/index.html",
    "/id/": "id/index.html",
    "/privacy-policy/": "privacy-policy/index.html",
    "/disclaimer/": "disclaimer/index.html",
    "/about/": "about/index.html",
  };

  for (const [route, file] of Object.entries(STATIC_PAGES)) {
    app.get(route, { logLevel: "silent" }, async (req, reply) => {
      let html;
      try {
        html = await renderPage(file);
      } catch {
        return reply.callNotFound();
      }
      reply.type("text/html; charset=utf-8");
      reply.header("Cache-Control", "public, max-age=0, must-revalidate");
      relaxCspForCustomCode(reply);
      return html;
    });
  }

  /* Canonical trailing slashes — /wordle-uk and /wordle-uk/ must not both rank. */
  const slashRedirects = ["/wordle-uk", "/id", "/topics", "/privacy-policy", "/disclaimer", "/about"];
  for (const from of slashRedirects) {
    app.get(from, (req, reply) => reply.redirect(`${from}/`, 301));
  }

  /* Old WordPress permalinks that already have links pointing at them. */
  const legacy = {
    "/index.php": "/",
    "/home/": "/",
    "/wordle-unlimited/": "/",
    "/uk/": "/wordle-uk/",
    "/wordle-indonesia/": "/id/",
    "/indonesia/": "/id/",
  };
  for (const [from, to] of Object.entries(legacy)) {
    app.get(from, (req, reply) => reply.redirect(to, 301));
  }

  /* ---------- ads.txt ----------
     AdSense reads this before it serves ads on a domain, and shows "earnings at
     risk" while it is missing. The line names the account that may sell ads
     here; f08c47fec0942fa0 is Google's own certification id, the same for
     every publisher. Built from the ad code the site already loads, so it
     cannot drift from it; with no AdSense code configured it is a 404. */
  app.get("/ads.txt", { logLevel: "silent" }, async (req, reply) => {
    const ids = adsensePublisherIds();
    if (!ids.length) return reply.callNotFound();
    reply.type("text/plain; charset=utf-8");
    reply.header("Cache-Control", "public, max-age=3600");
    return ids.map((id) => `google.com, ${id}, DIRECT, f08c47fec0942fa0`).join("\n") + "\n";
  });

  /* ---------- robots.txt ---------- */
  app.get("/robots.txt", { logLevel: "silent" }, async (req, reply) => {
    const s = getSettings();
    reply.type("text/plain; charset=utf-8");
    reply.header("Cache-Control", "public, max-age=3600");

    if (s.maintenance) {
      return "User-agent: *\nDisallow: /\n";
    }

    return [
      "User-agent: *",
      "Allow: /",
      "Disallow: /api/",
      "Disallow: /ws",
      "Disallow: /*?room=",
      "Disallow: /*?c=",
      "",
      `Sitemap: ${config.siteUrl}/sitemap.xml`,
      "",
    ].join("\n");
  });

  /* ---------- sitemap.xml ---------- */
  app.get("/sitemap.xml", { logLevel: "silent" }, async (req, reply) => {
    reply.type("application/xml; charset=utf-8");
    reply.header("Cache-Control", "public, max-age=3600");

    if (Date.now() - sitemapCache.at < SITEMAP_TTL_MS && sitemapCache.xml) {
      return sitemapCache.xml;
    }

    const today = new Date().toISOString().slice(0, 10);
    const base = config.siteUrl;

    // The three language pages are alternates of each other, so every entry
    // carries the full hreflang cluster.
    const alternates = config.regions
      .map(
        (r) =>
          `    <xhtml:link rel="alternate" hreflang="${r.lang}" href="${base}${r.path}"/>`
      )
      .join("\n");
    const xDefault = `    <xhtml:link rel="alternate" hreflang="x-default" href="${base}/"/>`;

    const entries = config.regions.map(
      (r) => `  <url>
    <loc>${base}${r.path}</loc>
    <lastmod>${today}</lastmod>
    <changefreq>daily</changefreq>
    <priority>${r.code === "en" ? "1.0" : "0.9"}</priority>
${alternates}
${xDefault}
  </url>`
    );

    entries.push(`  <url>
    <loc>${base}/topics/</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.8</priority>
  </url>`);

    // Each topic gets a crawlable URL — this is the whole point of Topic mode
    // for search: one landing page per "wordle <topic>" query.
    try {
      const topics = await listTopics({});
      for (const t of topics) {
        entries.push(`  <url>
    <loc>${base}/topics/${t.slug}/</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.6</priority>
  </url>`);
      }
    } catch {
      /* topics unavailable — still emit the core sitemap */
    }

    for (const p of ["/about/", "/privacy-policy/", "/disclaimer/"]) {
      entries.push(`  <url>
    <loc>${base}${p}</loc>
    <lastmod>${today}</lastmod>
    <changefreq>yearly</changefreq>
    <priority>0.2</priority>
  </url>`);
    }

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:xhtml="http://www.w3.org/1999/xhtml">
${entries.join("\n")}
</urlset>
`;

    sitemapCache = { at: Date.now(), xml };
    return xml;
  });

  /* ---------- topic landing pages ---------- */
  /* Rendered on the server: a crawler has to see the topic name, the copy and
     the answers as HTML. Injecting them client-side would not rank. */

  app.get("/topics/", { logLevel: "silent" }, async (req, reply) => {
    if (!getSettings().modes.topic) return reply.callNotFound();
    // Injected after the page cache, so admin head/footer code and ad slots
    // reach these pages too and a change in /admin shows up immediately.
    const html = applyInjections(await renderTopicIndex());
    reply.type("text/html; charset=utf-8");
    reply.header(
      "Cache-Control",
      hasCustomCode()
        ? "public, max-age=0, must-revalidate"
        : "public, max-age=600, stale-while-revalidate=3600"
    );
    extendCsp(reply, inlineScriptHashes(html));
    relaxCspForCustomCode(reply);
    return html;
  });

  app.get("/topics/:slug/", { logLevel: "silent" }, async (req, reply) => {
    if (!getSettings().modes.topic) return reply.callNotFound();
    const slug = String(req.params.slug || "").toLowerCase();
    if (!/^[a-z0-9-]{1,64}$/.test(slug)) return reply.callNotFound();

    const page = await renderTopicPage(slug);
    if (!page) return reply.callNotFound();
    const html = applyInjections(page);

    reply.type("text/html; charset=utf-8");
    reply.header(
      "Cache-Control",
      hasCustomCode()
        ? "public, max-age=0, must-revalidate"
        : "public, max-age=600, stale-while-revalidate=3600"
    );
    extendCsp(reply, inlineScriptHashes(html));
    relaxCspForCustomCode(reply);
    return html;
  });

  // Without the trailing slash it is a different URL to Google.
  app.get("/topics/:slug", (req, reply) => {
    const slug = String(req.params.slug || "").toLowerCase();
    if (!/^[a-z0-9-]{1,64}$/.test(slug)) return reply.callNotFound();
    return reply.redirect(`/topics/${slug}/`, 301);
  });
}

export function invalidateSitemap() {
  sitemapCache = { at: 0, xml: "" };
  // Topic edits change the sitemap, the landing pages and the injected pages.
  invalidateTopicPages();
  invalidatePages();
}
