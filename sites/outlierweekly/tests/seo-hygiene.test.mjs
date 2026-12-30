// Crawl hygiene, JSON-LD, and Markdown negotiation checks.
// Run: node --test tests/*.test.mjs
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import worker from "../src/index.js";

const root = dirname(fileURLToPath(import.meta.url));
const publicDir = join(root, "../public");
const read = (path) => readFileSync(join(publicDir, path), "utf8");

const flavorHub = read("flavor-origins/index.html");
const spcx = read("spcx-anthropic/index.html");
const home = read("index.html");
const attoHub = read("atto/index.html");
const robots = read("robots.txt");
const sitemap = read("sitemap.xml");
const llms = read("llms.txt");

let fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) console.log("PASS", name);
  else { fail += 1; console.log("FAIL", name, extra); }
};

const assets = {
  fetch: async (req) => {
    const pathname = new URL(req.url).pathname;
    if (pathname === "/") {
      return new Response(home, { status: 200, headers: { "Content-Type": "text/html" } });
    }
    if (pathname === "/flavor-origins/") {
      return new Response(flavorHub, { status: 200, headers: { "Content-Type": "text/html" } });
    }
    if (pathname === "/motek" || pathname === "/motek/" || pathname === "/boathouse" || pathname === "/boathouse/") {
      return new Response("unlisted", { status: 200, headers: { "Content-Type": "text/html" } });
    }
    return new Response("nf", { status: 404 });
  },
};
const env = { ASSETS: assets };
const call = (path, init = {}) =>
  worker.fetch(new Request("https://outlierweekly.com" + path, init), env);

// --- 1. robots.txt ----------------------------------------------------------
for (const bot of ["Googlebot", "Bingbot", "GPTBot", "OAI-SearchBot", "ClaudeBot", "PerplexityBot", "CCBot"]) {
  ok(`robots allows ${bot}`, robots.includes(`User-agent: ${bot}`));
}
for (const path of ["/mfg", "/motek", "/boathouse", "/api/", "/publish/"]) {
  ok(`robots disallows ${path}`, robots.includes(`Disallow: ${path}`));
}
ok("robots keeps public routes open", !/Disallow: \/\s*$/m.test(robots));

// --- 2. sitemap and llms exclude private routes ----------------------------
const privatePattern = /\/(mfg|motek|boathouse|api|publish)(\/|\b)/i;
ok("sitemap has no private routes", !privatePattern.test(sitemap));
ok("sitemap includes flavor-origins", sitemap.includes("https://outlierweekly.com/flavor-origins/"));
ok("sitemap only lists outlierweekly URLs", Array.from(sitemap.matchAll(/<loc>([^<]+)<\/loc>/g))
  .every((match) => match[1].startsWith("https://outlierweekly.com/")));
ok("llms has no private routes", !privatePattern.test(llms));
ok("llms lists the Dec 1 letter", llms.includes("three-atlases-one-static-engine"));
ok("llms lists the Dec 8 letter", llms.includes("world-spice-chili-atlas"));
ok("llms lists the Dec 15 letter", llms.includes("world-coffee-tea-atlas"));
ok("llms lists the Dec 30 letter", llms.includes("8700-views-100-bookmarks-zero-sales"));
ok("home lists the Dec 30 letter", home.includes("https://outlierweekly.substack.com/p/8700-views-100-bookmarks-zero-sales"));
ok("home has no draft placeholder", !home.includes("SUBSTACK_POST_URL"));
ok("atto hub lists the Dec 30 letter", attoHub.includes("https://outlierweekly.substack.com/p/8700-views-100-bookmarks-zero-sales"));
ok("atto hub links the Free Mac download", attoHub.includes("https://youratto.com/kit/latest/"));
ok("atto hub links the MIT checklist", attoHub.includes("https://youratto.com/italian-genealogy-prompt/"));
ok("atto hub links the Brasil guide", attoHub.includes("https://youratto.com/brasil/"));
ok("home modified 2026-12-30", home.includes('"dateModified": "2026-12-30"'));
ok("atto hub modified 2026-12-30", attoHub.includes('"dateModified": "2026-12-30"'));
ok("llms lists the portfolio", ["flavororigins.com", "youratto.com", "guruwatcher.com", "terroirkit.dev"]
  .every((host) => llms.includes(host)));

// --- 3. JSON-LD and visible dates ------------------------------------------
for (const type of ["Article", "Person", "Organization", "BreadcrumbList"]) {
  ok(`flavor hub JSON-LD has ${type}`, flavorHub.includes(`"@type": "${type}"`));
}
ok("flavor hub has datePublished", flavorHub.includes('"datePublished": "2026-12-01"'));
ok("flavor hub has dateModified", flavorHub.includes('"dateModified": "2026-12-22"'));
ok("flavor hub shows Updated", flavorHub.includes('class="muted updated"'));
ok("spcx shows Updated", spcx.includes('class="muted updated"'));
ok("flavor hub has key takeaways", flavorHub.includes('class="takeaways"'));

// --- 3b. public CSP --------------------------------------------------------
const homeRes = await call("/");
const homeCsp = homeRes.headers.get("Content-Security-Policy") || "";
const hubRes = await call("/flavor-origins/");
const hubCsp = hubRes.headers.get("Content-Security-Policy") || "";
ok("home emits CSP", !!homeCsp);
ok("hub emits CSP", !!hubCsp);
ok("CSP default-src self", hubCsp.includes("default-src 'self'"));
ok("CSP script-src self", hubCsp.includes("script-src 'self'"));
ok("CSP object-src none", hubCsp.includes("object-src 'none'"));
ok("CSP frame-ancestors none", hubCsp.includes("frame-ancestors 'none'"));
ok("CSP form-action self", hubCsp.includes("form-action 'self'"));
ok("CSP allows Google Fonts CSS", hubCsp.includes("https://fonts.googleapis.com"));
ok("CSP allows Google Fonts files", hubCsp.includes("https://fonts.gstatic.com"));
ok("CSP allows Google Fonts over connect-src", /connect-src[^;]*fonts\.googleapis\.com/.test(hubCsp));
ok("CSP allows font files over connect-src", /connect-src[^;]*fonts\.gstatic\.com/.test(hubCsp));
ok("CSP allows Cloudflare Insights script", hubCsp.includes("https://static.cloudflareinsights.com"));
ok("CSP allows Cloudflare RUM endpoint", hubCsp.includes("https://cloudflareinsights.com"));
ok("CSP has no unsafe-inline script", !/script-src[^;]*unsafe-inline/.test(hubCsp));

// --- 3c. Social tags, favicon, and AA link text on the homepage -----------
ok("home has an og:image", home.includes('property="og:image" content="https://outlierweekly.com/og/outlierweekly-card.png"'));
ok("home declares og:image size", home.includes('property="og:image:width" content="1200"') && home.includes('property="og:image:height" content="630"'));
ok("home has a large Twitter card", home.includes('name="twitter:card" content="summary_large_image"'));
ok("home has a Twitter image", home.includes('name="twitter:image" content="https://outlierweekly.com/og/outlierweekly-card.png"'));
ok("home links the favicon", home.includes('<link rel="icon" href="/favicon.ico"'));
ok("home links the Apple touch icon", home.includes('<link rel="apple-touch-icon" href="/apple-touch-icon.png"'));
const hubLinks = home.match(/<a\b[^>]*>hub<\/a>/g) || [];
ok("home has hub links", hubLinks.length > 0, hubLinks.length);
ok("home gives every hub link a name", hubLinks.every((tag) => tag.includes("aria-label=")));
const hereLinks = home.match(/<a\b[^>]*>\s*here\s*<\/a>/gi) || [];
ok("home has no generic here link", hereLinks.length === 0, hereLinks.length);
const rootLinkTexts = (markup) => Array.from(
  markup.matchAll(/<a\b[^>]*href="https:\/\/flavororigins\.com\/"[^>]*>([\s\S]*?)<\/a>/g)
).map((m) => m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
const homeFlavorLinks = rootLinkTexts(home);
const hubFlavorLinks = rootLinkTexts(flavorHub);
ok("home portfolio uses exact Flavor Origins anchor", homeFlavorLinks.includes("Flavor Origins"));
ok("flavor hub portfolio uses exact Flavor Origins anchor", hubFlavorLinks.includes("Flavor Origins"));
ok("flavor hub root links keep distinct anchor text", new Set(hubFlavorLinks.map((t) => t.toLowerCase())).size === hubFlavorLinks.length, hubFlavorLinks.join(" | "));
ok("flavor hub portfolio labels Atto and GuruWatcher distinctly",
  flavorHub.includes('<a href="https://youratto.com/">Atto paperwork tool</a>') &&
  flavorHub.includes('<a href="https://guruwatcher.com/">GuruWatcher Discord alerts</a>'));
ok("llms.txt portfolio uses exact Flavor Origins anchor", llms.includes("- [Flavor Origins](https://flavororigins.com/):"));
ok("home has zero em-dashes", !home.includes("\u2014"));
ok("flavor hub has zero em-dashes", !flavorHub.includes("\u2014"));
ok("atto hub has zero em-dashes", !attoHub.includes("\u2014"));
ok("llms.txt has zero em-dashes", !llms.includes("\u2014"));

// --- 3d. GEO metadata, authorship, freshness and schema parity ------------
const geoPages = [];
const walkHtml = (dir) => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (!/^(mfg|motek|boathouse)$/.test(name)) walkHtml(full);
    } else if (name.endsWith(".html") && name !== "404.html") {
      geoPages.push(full);
    }
  }
};
walkHtml(publicDir);
ok("GEO scans 16 public pages", geoPages.length === 16, geoPages.length);
for (const file of geoPages) {
  const label = file.slice(publicDir.length + 1);
  const markup = readFileSync(file, "utf8");
  const rawLd = (markup.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/) || [])[1];
  let graph = [];
  try { graph = JSON.parse(rawLd)["@graph"] || []; } catch { graph = []; }
  const org = graph.find((n) => n["@type"] === "Organization") || {};
  const person = graph.find((n) => n["@type"] === "Person") || {};
  const webpage = graph.find((n) => n["@type"] === "WebPage") || {};
  const article = graph.find((n) => ["Article", "NewsArticle", "BlogPosting"].includes(n["@type"]));
  const card = (markup.match(/property="og:image" content="https:\/\/outlierweekly\.com\/([^"]+)"/) || [])[1];
  ok(`${label} author meta`, markup.includes('<meta name="author" content="Claudio Barone">'));
  ok(`${label} freshness metas`, markup.includes('property="article:published_time"') && !!webpage.dateModified && markup.includes(`property="article:modified_time" content="${webpage.dateModified}"`));
  ok(`${label} social card tags`, markup.includes('property="og:image:width" content="1200"') && markup.includes('property="og:image:height" content="630"') && markup.includes('name="twitter:card" content="summary_large_image"') && markup.includes('name="twitter:image:alt"'));
  ok(`${label} card image exists`, !!card && statSync(join(publicDir, card)).size > 10000);
  ok(`${label} rss link`, markup.includes('type="application/rss+xml"'));
  ok(`${label} complete Organization`, org["@id"] === "https://outlierweekly.com/#organization" && !!org.name && !!org.url && !!org.logo && Array.isArray(org.sameAs) && org.sameAs.length >= 4);
  ok(`${label} typed Person author`, person.name === "Claudio Barone" && !!person.jobTitle && !!person.description && !!person.url && Array.isArray(person.sameAs) && person.sameAs.length >= 2);
  const decode = (s) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'");
  const strip = (s) => decode(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
  const h1 = strip((markup.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) || [])[1] || "");
  const metaDesc = decode((markup.match(/<meta name="description" content="([^"]*)"/) || [])[1] || "");
  const bodyHtml = (markup.match(/<body[^>]*>([\s\S]*?)<\/body>/i) || [])[1] || markup;
  const visible = strip(bodyHtml.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " "));
  ok(`${label} WebPage.name matches visible H1`, !!h1 && webpage.name === h1);
  ok(`${label} Article.headline matches visible H1`, !article || article.headline === h1);
  ok(`${label} WebPage.description matches meta description`, !webpage.description || webpage.description === metaDesc);
  ok(`${label} Person values visible`, visible.includes("Claudio Barone") && visible.includes(person.description));
}
ok("llms.txt has one H1", (llms.match(/^#\s+/gm) || []).length === 1);
ok("llms.txt has a blockquote summary", /^>\s+\S/m.test(llms));
ok("llms.txt has the freshness date", llms.includes("Last updated: 2026-12-30"));
ok("llms.txt has structured sections", ["## Owned pages", "## Letters", "## Portfolio", "## Claim fence"].every((h) => llms.includes(h)));

// --- 4. Markdown negotiation on public routes ------------------------------
const mdRes = await call("/flavor-origins/", { headers: { Accept: "text/markdown" } });
const mdBody = await mdRes.text();
ok("markdown status 200", mdRes.status === 200, mdRes.status);
ok("markdown content type", (mdRes.headers.get("Content-Type") || "").startsWith("text/markdown"));
ok("markdown varies on accept", (mdRes.headers.get("Vary") || "").includes("Accept"));
ok("markdown starts with the H1", mdBody.includes("# FlavorOrigins: the build log"));
ok("markdown is not HTML", !mdBody.includes("<html"));
ok("markdown keeps canonical links", mdBody.includes("https://flavororigins.com/spirits/"));
ok("markdown has no CSP", !mdRes.headers.get("Content-Security-Policy"));

// --- 5. Gated/unlisted routes never negotiate Markdown ---------------------
const gated = await call("/mfg", { headers: { Accept: "text/markdown" } });
const gatedType = gated.headers.get("Content-Type") || "";
ok("gated route is not markdown", !gatedType.includes("text/markdown"), gatedType);
ok("gated route is noindex", (gated.headers.get("X-Robots-Tag") || "").includes("noindex"));
ok("gated route carries a CSP", (gated.headers.get("Content-Security-Policy") || "").includes("default-src 'self'"));
ok("gated route keeps no-store", (gated.headers.get("Cache-Control") || "").includes("no-store"));

const unlisted = await call("/motek", { headers: { Accept: "text/markdown" } });
ok("unlisted route is not markdown", !(unlisted.headers.get("Content-Type") || "").includes("text/markdown"));
ok("unlisted route is noindex", (unlisted.headers.get("X-Robots-Tag") || "").includes("noindex"));
ok("unlisted route has no CSP", !unlisted.headers.get("Content-Security-Policy"));

// --- 6. /api/latest is noindex ---------------------------------------------
const realFetch = globalThis.fetch;
globalThis.fetch = async () => new Response(JSON.stringify({
  posts: [{
    title: "Three Atlases, One Static Engine",
    canonical_url: "https://outlierweekly.substack.com/p/three-atlases-one-static-engine",
    post_date: "2026-12-01T14:03:08.000Z",
    slug: "three-atlases-one-static-engine",
    postTags: [{ slug: "atlas" }],
  }],
}), { status: 200 });
try {
  const apiRes = await call("/api/latest");
  ok("api status 200", apiRes.status === 200);
  ok("api is noindex", (apiRes.headers.get("X-Robots-Tag") || "").includes("noindex"));
  ok("api has no CSP", !apiRes.headers.get("Content-Security-Policy"));
} finally {
  globalThis.fetch = realFetch;
}

// --- 7. zero em-dashes across emitted assets and worker source -----------
const emDashFiles = [];
const scanEmDash = (dir) => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      scanEmDash(full);
    } else if (/\.(html|txt|xml|json|js|css)$/.test(name) && readFileSync(full, "utf8").includes("\u2014")) {
      emDashFiles.push(full);
    }
  }
};
scanEmDash(publicDir);
scanEmDash(join(root, "../src"));
ok("site emits zero em-dashes", emDashFiles.length === 0, emDashFiles.join(", "));

if (fail) {
  console.log(`\n${fail} failed`);
  process.exit(1);
}
console.log("\nall SEO hygiene checks passed");
