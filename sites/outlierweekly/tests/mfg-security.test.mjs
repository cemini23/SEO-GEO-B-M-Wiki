// Security regression tests for the /mfg gate.
// Run: node tests/mfg-security.test.mjs
// The worker is imported directly with a mock ASSETS binding; no deploy needed.

import worker from "../src/index.js";

const PAGE = "<!DOCTYPE html><title>app</title><body>APP SHELL</body>";
const assets = {
  fetch: async (req) => {
    const p = new URL(req.url).pathname;
    if (p === "/mfg/") return new Response(PAGE, { status: 200, headers: { "Content-Type": "text/html" } });
    if (["/motek", "/motek/", "/boathouse", "/boathouse/", "/"].includes(p)) return new Response("ok", { status: 200 });
    return new Response("nf", { status: 404 });
  },
};

const env = { ASSETS: assets, MFG_QUIZ_PASSWORD: "test-password" };
const call = (path, init = {}, e = env) =>
  worker.fetch(new Request("https://outlierweekly.com" + path, init), e);

let fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) console.log("PASS", name);
  else { fail += 1; console.log("FAIL", name, extra); }
};

// --- 1. path normalisation cannot reach the app shell unauthenticated -------
for (const p of ["/%6dfg/", "/%6Dfg/", "//mfg/", "///mfg", "/mfg//", "/%6dfg/index.html", "//mfg/index.html"]) {
  const r = await call(p);
  const body = await r.text();
  const isShell = r.status === 200 && body.includes("APP SHELL");
  ok(`unauth ${p} never serves the app shell`, !isShell, `${r.status}`);
  ok(`unauth ${p} is login or 404`, (r.status === 200 && body.includes('action="/mfg/login"')) || r.status === 404, `${r.status}`);
}

// --- 1b. CSP and icon redirect ---------------------------------------------
const loginPage = await call("/mfg");
const loginCsp = loginPage.headers.get("Content-Security-Policy") || "";
ok("login page sets a CSP", loginCsp.includes("default-src 'self'"), loginCsp.slice(0, 60));
ok("CSP forbids framing", loginCsp.includes("frame-ancestors 'none'"));
ok("CSP allows inline script", loginCsp.includes("script-src 'self' 'unsafe-inline'"));
const adminLogin = await call("/mfg/admin");
ok("trainer login sets a CSP", (adminLogin.headers.get("Content-Security-Policy") || "").includes("default-src 'self'"));
const legacyIcon = await call("/mfg/icon.svg");
ok("legacy icon path redirects", legacyIcon.status === 301 &&
  (legacyIcon.headers.get("Location") || "").endsWith("/mfg-icon.svg"), legacyIcon.status);

// --- 2. malformed percent-encoding -> 400 -----------------------------------
const bad = await call("/mfg/%E0%A4%A");
ok("malformed encoding returns 400", bad.status === 400, bad.status);

// --- 3. CSRF: Origin null and cross-site are refused ------------------------
const post = (headers) => call("/mfg/logout", { method: "POST", headers });
ok("logout with Origin: null is 403", (await post({ Origin: "null" })).status === 403);
ok("logout with Sec-Fetch-Site: cross-site is 403", (await post({ "Sec-Fetch-Site": "cross-site" })).status === 403);
ok("logout with foreign Origin is 403", (await post({ Origin: "https://evil.example" })).status === 403);
ok("logout with no Origin and no Referer is 403", (await post({})).status === 403);
ok("logout with same-host Origin is 303", (await post({ Origin: "https://outlierweekly.com" })).status === 303);
ok("logout with same-host Referer is 303", (await post({ Referer: "https://outlierweekly.com/mfg" })).status === 303);

// --- 4. unauthenticated data endpoint: 401 plus the full header set --------
const dataRes = await call("/mfg/data.json");
const h = dataRes.headers;
ok("data.json unauth is 401", dataRes.status === 401, dataRes.status);
ok("data.json carries HSTS", !!h.get("Strict-Transport-Security"));
ok("data.json carries X-Frame-Options: DENY", h.get("X-Frame-Options") === "DENY", h.get("X-Frame-Options"));
ok("data.json carries Cache-Control: no-store", (h.get("Cache-Control") || "").includes("no-store"));
ok("data.json carries X-Robots-Tag", (h.get("X-Robots-Tag") || "").includes("noindex"));
ok("data.json carries nosniff", h.get("X-Content-Type-Options") === "nosniff");

// --- 5. fail closed when the secret is unset -------------------------------
const noSecret = { ASSETS: assets };
const login = await call("/mfg/login", {
  method: "POST",
  headers: { Origin: "https://outlierweekly.com" },
  body: new URLSearchParams({ password: "test-password", name: "Test Server", pin: "1234", role: "captain" }),
}, noSecret);
ok("login without a configured secret sets no cookie", !login.headers.get("Set-Cookie"));
const dataNoSecret = await call("/mfg/data.json", {}, noSecret);
ok("data without a configured secret is 401", dataNoSecret.status === 401, dataNoSecret.status);

// --- 6. the gate still admits a correct password ---------------------------
const good = await call("/mfg/login", {
  method: "POST",
  headers: { Origin: "https://outlierweekly.com" },
  body: new URLSearchParams({ password: "test-password", name: "Test Server", pin: "1234", role: "captain" }),
});
const cookie = (good.headers.get("Set-Cookie") || "").split(";")[0];
ok("correct password returns 303 with a cookie", good.status === 303 && cookie.includes("mfg_session="), good.status);
const authed = await call("/mfg/data.json", { headers: { Cookie: cookie } });
ok("authed data is 200", authed.status === 200, authed.status);
ok("authed data sets a CSP", (authed.headers.get("Content-Security-Policy") || "").includes("default-src 'self'"));
const authedPage = await call("/mfg", { headers: { Cookie: cookie } });
ok("app shell sets a CSP", (authedPage.headers.get("Content-Security-Policy") || "").includes("default-src 'self'"));

// --- 7. sibling apps untouched --------------------------------------------
for (const p of ["/motek", "/boathouse", "/"]) {
  ok(`${p} still 200`, (await call(p)).status === 200);
}

console.log(fail === 0 ? "\nALL PASS" : `\n${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
