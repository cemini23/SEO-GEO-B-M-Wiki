// Tests for the FlavorOrigins hub route, the tagged latest feed, and the
// client-side series filter. Run: node --test tests/*.test.mjs
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import worker from "../src/index.js";

const root = dirname(fileURLToPath(import.meta.url));
const hub = readFileSync(join(root, "../public/flavor-origins/index.html"), "utf8");
const latestScript = readFileSync(join(root, "../public/latest.js"), "utf8");

let fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) console.log("PASS", name);
  else { fail += 1; console.log("FAIL", name, extra); }
};

const assets = {
  fetch: async (req) => {
    const pathname = new URL(req.url).pathname;
    if (pathname === "/flavor-origins/") {
      return new Response(hub, { status: 200, headers: { "Content-Type": "text/html" } });
    }
    return new Response("nf", { status: 404 });
  },
};
const env = { ASSETS: assets };
const call = (path, init = {}) =>
  worker.fetch(new Request("https://outlierweekly.com" + path, init), env);

// --- 1. hub route and metadata ---------------------------------------------
const hubRes = await call("/flavor-origins/");
const hubBody = await hubRes.text();
ok("hub returns 200", hubRes.status === 200, hubRes.status);
ok("hub title", hubBody.includes("<title>FlavorOrigins: The Atlas Build Log"));
ok("hub canonical", hubBody.includes('rel="canonical" href="https://outlierweekly.com/flavor-origins/"'));
ok("hub og:url", hubBody.includes('property="og:url" content="https://outlierweekly.com/flavor-origins/"'));
ok("hub atlas links", [
  "https://flavororigins.com/spirits/",
  "https://flavororigins.com/spices/",
  "https://flavororigins.com/coffee-tea/",
].every((url) => hubBody.includes(url)));
ok("hub mailto", hubBody.includes("mailto:claudio@flavororigins.com"));
ok("hub series list hook", hubBody.includes('data-series="flavor-origins"'));
const privateRepo = ["github.com", "cemini23", "flavororigins"].join("/");
const venueWords = new RegExp(
  ["ca" + "sino", "ho" + "tel", "restau" + "rant", "hospital" + "ity"].join("|"),
  "i"
);
ok("hub no private repo link", !hubBody.includes(privateRepo));
ok("hub no venue words", !venueWords.test(hubBody));
ok("hub no gated routes", !/href="\/(mfg|motek|boathouse)/i.test(hubBody));

// --- 2. latest feed carries tags and slug ----------------------------------
const realFetch = globalThis.fetch;
globalThis.fetch = async () => new Response(JSON.stringify({
  posts: [{
    title: "Three Atlases, One Static Engine",
    canonical_url: "https://outlierweekly.substack.com/p/three-atlases",
    post_date: "2026-12-01T14:00:00.000Z",
    slug: "three-atlases",
    postTags: [{ slug: "atlas" }, { slug: "spirits" }],
  }],
}), { status: 200 });
try {
  const apiRes = await call("/api/latest");
  const apiJson = await apiRes.json();
  ok("latest feed returns 200", apiRes.status === 200);
  ok("latest feed keeps tags", Array.isArray(apiJson.posts)
    && apiJson.posts[0].tags.includes("atlas"));
  ok("latest feed keeps slug", apiJson.posts[0].slug === "three-atlases");
} finally {
  globalThis.fetch = realFetch;
}

// --- 2a. the old Dec 1 slug is aliased to the corrected URL ----------------
globalThis.fetch = async () => new Response(JSON.stringify({
  posts: [{
    title: "Three Atlases, One Static Engine",
    canonical_url: "https://outlierweekly.substack.com/p/zero-copyleft-cartography-how-we",
    post_date: "2026-12-01T14:03:08.000Z",
    slug: "zero-copyleft-cartography-how-we",
    postTags: [{ slug: "atlas" }],
  }],
}), { status: 200 });
try {
  const aliasRes = await call("/api/latest");
  const aliasJson = await aliasRes.json();
  ok("old slug is aliased", aliasJson.posts[0].url.endsWith("/p/three-atlases-one-static-engine"));
  ok("aliased slug field", aliasJson.posts[0].slug === "three-atlases-one-static-engine");
} finally {
  globalThis.fetch = realFetch;
}

// --- 2b. a 429 on the archive falls back to the RSS feed -------------------
const feedXml = `<?xml version="1.0"?><rss><channel><item>` +
  `<title><![CDATA[Three Atlases, One Static Engine]]></title>` +
  `<link>https://outlierweekly.substack.com/p/three-atlases</link>` +
  `<pubDate>Tue, 01 Dec 2026 14:00:00 GMT</pubDate>` +
  `</item></channel></rss>`;
globalThis.fetch = async (url) => {
  const target = String(url);
  if (target.includes("/api/v1/archive")) {
    return new Response("rate limited", { status: 429 });
  }
  if (target.includes("/feed")) {
    return new Response(feedXml, { status: 200 });
  }
  return new Response("nf", { status: 404 });
};
try {
  const fallbackRes = await call("/api/latest");
  const fallbackJson = await fallbackRes.json();
  ok("feed fallback keeps a post", fallbackJson.posts.length === 1);
  ok("feed fallback has no tags", fallbackJson.posts[0].tags.length === 0);
  ok("feed fallback keeps the title",
    fallbackJson.posts[0].title === "Three Atlases, One Static Engine");
} finally {
  globalThis.fetch = realFetch;
}

// --- 3. client filter adds matching posts only -----------------------------
function element(tag) {
  return {
    tag,
    children: [],
    dataset: {},
    textContent: "",
    href: "",
    appendChild(child) { this.children.push(child); },
  };
}

function makeList(series) {
  const children = [];
  return {
    getAttribute(name) { return name === "data-series" ? series : null; },
    querySelectorAll(selector) { return selector === "a" ? [] : []; },
    insertBefore(node) { children.unshift(node); },
    get firstChild() { return children[0] || null; },
    children,
  };
}

function runLatest(posts, list) {
  const sandbox = {
    document: {
      querySelectorAll(selector) { return selector === "ul.letters" ? [list] : []; },
      createElement: element,
      createTextNode(text) { return { textContent: text }; },
    },
    fetch: async () => ({ ok: true, json: async () => ({ posts }) }),
    Date,
    isNaN,
    Array,
    String,
  };
  vm.runInNewContext(latestScript, sandbox);
  return new Promise((resolve) => setTimeout(() => resolve(list), 0));
}

const posts = [
  {
    title: "Three Atlases, One Static Engine",
    url: "https://outlierweekly.substack.com/p/three-atlases",
    date: "2026-12-01T14:00:00.000Z",
    slug: "three-atlases",
    tags: ["atlas"],
  },
  {
    title: "Fifty Years of Cards. Ten Days of Ledger.",
    url: "https://outlierweekly.substack.com/p/fifty-years-of-cards",
    date: "2026-11-11T13:41:01.825Z",
    slug: "fifty-years-of-cards",
    tags: ["llm"],
  },
];

const seriesList = await runLatest(posts, makeList("flavor-origins"));
ok("series list keeps only matches", seriesList.children.length === 1,
  String(seriesList.children.length));
ok("series list top is the atlas post",
  seriesList.children[0]?.children[0]?.textContent === "Three Atlases, One Static Engine");

const allList = await runLatest(posts, makeList(""));
ok("unfiltered list keeps both posts", allList.children.length === 2,
  String(allList.children.length));

if (fail) {
  console.log(`\n${fail} failed`);
  process.exit(1);
}
console.log("\nall flavor-origins checks passed");
