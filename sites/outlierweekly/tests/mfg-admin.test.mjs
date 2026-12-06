// Trainer dashboard tests: admin auth, summary aggregation, CSV export.
// Run: node tests/mfg-admin.test.mjs

import fs from "node:fs";

import worker, { mfgBuildSummary, mfgCsvCell, mfgSummaryCsv } from "../src/index.js";
import { MFG_CONFIG } from "../src/mfg-data.js";

const CURRENT = MFG_CONFIG.updated;

const QUIZ_SECRET = "test-password";
const ADMIN_SECRET = "trainer-password";
const ADMIN_HTML = "<!DOCTYPE html><title>dashboard</title><body>ADMIN SHELL</body>";

const assets = {
  lastPath: "",
  fetch: async (req) => {
    const p = new URL(req.url).pathname;
    assets.lastPath = p;
    if (p === "/mfg/admin" || p === "/mfg/admin.html") {
      return new Response(ADMIN_HTML, { status: 200, headers: { "Content-Type": "text/html" } });
    }
    return new Response("APP SHELL", { status: 200, headers: { "Content-Type": "text/html" } });
  },
};

const now = Math.floor(Date.now() / 1000);
const staffRows = [
  { id: "s1", name: "Ana Ruiz", name_norm: "ana ruiz", employee_id: "E-1", role: "runner", acknowledged_version: CURRENT, acknowledged_at: now, verified_by: "Dana Trainer", verified_at: now, last_seen_at: now },
  { id: "s2", name: "Marco Bellini", name_norm: "marco bellini", employee_id: "E-2", role: "captain", acknowledged_version: "2026-11-20", acknowledged_at: now - 500, verified_by: "", verified_at: null, last_seen_at: now },
  { id: "s3", name: "Ivy Chen", name_norm: "ivy chen", employee_id: "E-3", role: "host", acknowledged_version: CURRENT, acknowledged_at: now, verified_by: "", verified_at: null, last_seen_at: now - 10 * 86400 },
];
const attemptRows = [
  { staff_id: "s1", question_id: "q1", kind: "contains", section: "Antipasti", dish_name: "Caesar Salad", is_allergen: 1, is_correct: 1, created_at: now - 100 },
  { staff_id: "s1", question_id: "q1", kind: "contains", section: "Antipasti", dish_name: "Caesar Salad", is_allergen: 1, is_correct: 0, created_at: now - 90 },
  { staff_id: "s2", question_id: "q1", kind: "contains", section: "Antipasti", dish_name: "Caesar Salad", is_allergen: 1, is_correct: 0, created_at: now - 80 },
  { staff_id: "s2", question_id: "q2", kind: "ingredient", section: "Pasta", dish_name: "Fusilli Bolognese", is_allergen: 0, is_correct: 1, created_at: now - 70 },
];
const examRows = [
  { id: "e1", staff_id: "s1", role: "runner", menu_version: CURRENT, total_questions: 30, correct_count: 28, allergen_total: 9, allergen_correct: 9, passed: 1, duration_sec: 800, attestation_name: "Ana Ruiz", attested_at: now - 60, breakdown_json: "{}", created_at: now - 60 },
  { id: "e2", staff_id: "s2", role: "captain", menu_version: CURRENT, total_questions: 30, correct_count: 20, allergen_total: 9, allergen_correct: 7, passed: 0, duration_sec: 900, attestation_name: "Marco Bellini", attested_at: now - 50, breakdown_json: "{}", created_at: now - 50 },
];

function makeDb() {
  return {
    prepare(sql) {
      const stmt = {
        args: [],
        bind(...args) { stmt.args = args; return stmt; },
        async first() {
          if (/FROM staff\s+WHERE name_norm/i.test(sql)) return staffRows.find((r) => r.name_norm === stmt.args[0]) || null;
          if (/FROM staff\s+WHERE id/i.test(sql)) return staffRows.find((r) => r.id === stmt.args[0]) || null;
          return null;
        },
        async run() {
          if (/^UPDATE staff SET verified_by/i.test(sql)) {
            const row = staffRows.find((r) => r.id === stmt.args[2]);
            if (row) { row.verified_by = stmt.args[0]; row.verified_at = stmt.args[1]; }
          }
          return { success: true };
        },
        async all() {
          if (/COUNT\(\*\) AS n FROM attempts/i.test(sql)) {
            return { results: [{ n: attemptRows.length }] };
          }
          if (/GROUP BY staff_id/i.test(sql)) {
            const byStaff = {};
            attemptRows.forEach((a) => {
              const id = String(a.staff_id);
              if (!byStaff[id]) byStaff[id] = { staff_id: id, attempts: 0, correct: 0, allergen_attempts: 0, allergen_correct: 0 };
              byStaff[id].attempts += 1;
              if (Number(a.is_correct) === 1) byStaff[id].correct += 1;
              if (Number(a.is_allergen) === 1) {
                byStaff[id].allergen_attempts += 1;
                if (Number(a.is_correct) === 1) byStaff[id].allergen_correct += 1;
              }
            });
            return { results: Object.values(byStaff) };
          }
          if (/GROUP BY question_id/i.test(sql)) {
            const byQ = {};
            attemptRows.forEach((a) => {
              const id = String(a.question_id);
              if (!byQ[id]) byQ[id] = { question_id: id, kind: a.kind, section: a.section, dish_name: a.dish_name, is_allergen: a.is_allergen, attempts: 0, misses: 0 };
              byQ[id].attempts += 1;
              if (Number(a.is_correct) !== 1) byQ[id].misses += 1;
            });
            return { results: Object.values(byQ) };
          }
          if (/GROUP BY 1/i.test(sql)) {
            const bySection = {};
            attemptRows.forEach((a) => {
              const id = String(a.section || "Unassigned");
              if (!bySection[id]) bySection[id] = { section: id, attempts: 0, correct: 0 };
              bySection[id].attempts += 1;
              if (Number(a.is_correct) === 1) bySection[id].correct += 1;
            });
            return { results: Object.values(bySection) };
          }
          if (/GROUP BY kind/i.test(sql)) {
            const byKind = {};
            attemptRows.forEach((a) => {
              const id = String(a.kind || "unknown");
              if (!byKind[id]) byKind[id] = { kind: id, attempts: 0, correct: 0 };
              byKind[id].attempts += 1;
              if (Number(a.is_correct) === 1) byKind[id].correct += 1;
            });
            return { results: Object.values(byKind) };
          }
          if (/ROW_NUMBER\(\) OVER/i.test(sql)) {
            const latest = {};
            examRows.slice().sort((a, b) => Number(b.created_at) - Number(a.created_at))
              .forEach((run) => { if (!latest[run.staff_id]) latest[run.staff_id] = run; });
            return { results: Object.values(latest) };
          }
          if (/FROM staff/i.test(sql)) return { results: staffRows };
          if (/FROM attempts/i.test(sql)) return { results: attemptRows };
          if (/FROM exam_runs/i.test(sql)) return { results: examRows };
          return { results: [] };
        },
      };
      return stmt;
    },
  };
}

const env = {
  ASSETS: assets,
  MFG_QUIZ_PASSWORD: QUIZ_SECRET,
  MFG_ADMIN_PASSWORD: ADMIN_SECRET,
  MFG_DB: makeDb(),
};
const call = (path, init = {}, e = env) =>
  worker.fetch(new Request("https://outlierweekly.com" + path, init), e);

let fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) console.log("PASS", name);
  else { fail += 1; console.log("FAIL", name, extra); }
};

// --- anonymous callers ------------------------------------------------------
const noCookie = await call("/mfg/api/admin/summary");
ok("summary without a session is 401", noCookie.status === 401, noCookie.status);
const noCookieVerify = await call("/mfg/api/admin/verify", {
  method: "POST", headers: { Origin: "https://outlierweekly.com" }, body: "{}",
});
ok("verify without a session is 401", noCookieVerify.status === 401, noCookieVerify.status);
const noCookieCsv = await call("/mfg/api/admin/export.csv");
ok("export without a session is 401", noCookieCsv.status === 401, noCookieCsv.status);
const adminPageAnon = await call("/mfg/admin");
const adminPageHtml = await adminPageAnon.text();
ok("anonymous /mfg/admin serves the trainer login", adminPageAnon.status === 200 && adminPageHtml.includes("/mfg/admin/login"));
ok("trainer login exposes no menu or staff data",
  !/Caesar|Bolognese|Ana Ruiz|Marco Bellini/i.test(adminPageHtml));
ok("staff shell is not served to anonymous callers", !adminPageHtml.includes("ADMIN SHELL"));

// --- staff (non-admin) cookie is refused -----------------------------------
// A staff session is minted by the worker itself; obtain one from a login that
// succeeds without a database (local mode), which still signs a normal cookie.
const staffSession = await call("/mfg/login", {
  method: "POST",
  headers: { Origin: "https://outlierweekly.com" },
  body: new URLSearchParams({ password: QUIZ_SECRET, name: "Ana Ruiz", pin: "4821", role: "runner" }),
}, { ASSETS: assets, MFG_QUIZ_PASSWORD: QUIZ_SECRET });
const staffCookie = (staffSession.headers.get("Set-Cookie") || "").split(";")[0];
ok("staff login yields a non-admin cookie", staffCookie.includes(".0.") || staffCookie.endsWith("0"), staffCookie.slice(0, 40));
for (const [label, res] of [
  ["summary", await call("/mfg/api/admin/summary", { headers: { Cookie: staffCookie } })],
  ["verify", await call("/mfg/api/admin/verify", {
    method: "POST",
    headers: { Origin: "https://outlierweekly.com", Cookie: staffCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ staffId: "s1", verifierName: "Hacker" }),
  })],
  ["export.csv", await call("/mfg/api/admin/export.csv", { headers: { Cookie: staffCookie } })],
]) {
  ok(`staff cookie is 401 on admin ${label}`, res.status === 401, res.status);
}
const staffToAdminPage = await call("/mfg/admin", { headers: { Cookie: staffCookie } });
ok("staff cookie sees the trainer login, not the dashboard",
  (await staffToAdminPage.text()).includes('action="/mfg/admin/login"'));
const staffToShell = await call("/mfg/admin.html", { headers: { Cookie: staffCookie } });
ok("staff cookie cannot fetch the dashboard shell", staffToShell.status === 404, staffToShell.status);

// --- admin login ------------------------------------------------------------
const wrongAdmin = await call("/mfg/admin/login", {
  method: "POST",
  headers: { Origin: "https://outlierweekly.com" },
  body: new URLSearchParams({ password: "nope", verifier_name: "Dana Trainer" }),
});
ok("wrong trainer password redirects with error", wrongAdmin.headers.get("Location") === "/mfg/admin?error=1");
ok("wrong trainer password sets no cookie", !wrongAdmin.headers.get("Set-Cookie"));
const noAdminSecret = await call("/mfg/admin/login", {
  method: "POST",
  headers: { Origin: "https://outlierweekly.com" },
  body: new URLSearchParams({ password: ADMIN_SECRET }),
}, { ASSETS: assets, MFG_QUIZ_PASSWORD: QUIZ_SECRET });
ok("admin login fails closed when MFG_ADMIN_PASSWORD is unset",
  !noAdminSecret.headers.get("Set-Cookie"));

const goodAdmin = await call("/mfg/admin/login", {
  method: "POST",
  headers: { Origin: "https://outlierweekly.com" },
  body: new URLSearchParams({ password: ADMIN_SECRET, verifier_name: "Dana Trainer" }),
});
const adminCookie = (goodAdmin.headers.get("Set-Cookie") || "").split(";")[0];
ok("admin login redirects to the dashboard", goodAdmin.status === 303 && goodAdmin.headers.get("Location") === "/mfg/admin");
ok("admin cookie marks isAdmin = 1", adminCookie.includes(".1."), adminCookie.slice(0, 60));

const adminPage = await call("/mfg/admin", { headers: { Cookie: adminCookie } });
ok("admin session gets the dashboard shell", adminPage.status === 200 && (await adminPage.text()).includes("ADMIN SHELL"));
// The asset layer 307s ".html" paths back to the extensionless form; asking for
// the .html path here would loop through the worker.
ok("dashboard shell is fetched at the extensionless path", assets.lastPath === "/mfg/admin", assets.lastPath);

// --- summary shape ----------------------------------------------------------
const summaryRes = await call("/mfg/api/admin/summary", { headers: { Cookie: adminCookie } });
const summary = await summaryRes.json();
ok("summary returns 200 for an admin", summaryRes.status === 200, summaryRes.status);
ok("summary reports the menu version", summary.menuVersion === CURRENT);
ok("overview counts staff and certified", summary.overview.totalStaff === 3 && summary.overview.certified === 1,
  JSON.stringify(summary.overview));
ok("overview counts acknowledged and verified staff",
  summary.overview.acknowledged === 2 && summary.overview.verified === 1, JSON.stringify(summary.overview));
ok("team accuracy is pooled across attempts", summary.overview.teamAccuracy === 50, summary.overview.teamAccuracy);
ok("team allergen accuracy is pooled across allergen attempts", summary.overview.teamAllergenAccuracy === 33.3,
  summary.overview.teamAllergenAccuracy);

const ready = summary.staffReadiness.find((s) => s.id === "s1");
const reack = summary.staffReadiness.find((s) => s.id === "s2");
const idle = summary.staffReadiness.find((s) => s.id === "s3");
ok("certified staff reads ready", ready.status === "ready", ready.status);
ok("staff on an old acknowledgment reads needs_reack", reack.status === "needs_reack", reack.status);
ok("staff with no exam reads in_progress", idle.status === "in_progress", idle.status);
ok("staff row carries the exam fields", ready.latestExamScore === 93.3 && ready.latestExamAllergenPct === 100 &&
  ready.latestExamPassed === true && ready.attestationName === "Ana Ruiz", JSON.stringify(ready));

ok("blind spots find the most-missed question", summary.blindSpots[0].question_id === "q1" &&
  summary.blindSpots[0].miss_rate_pct === 66.7, JSON.stringify(summary.blindSpots[0]));
ok("blind spots flag allergens", summary.blindSpots[0].is_allergen === true);
ok("heatmap groups by section", summary.sectionHeatmap.bySection.some((s) => s.section === "Antipasti" && s.pct === 33.3));
ok("heatmap groups by kind", summary.sectionHeatmap.byKind.some((k) => k.kind === "contains"));

// The SQL aggregate path must produce the same dashboard as raw rows.
const totals = {};
const qAgg = {};
const sAgg = {};
const kAgg = {};
attemptRows.forEach((a) => {
  const id = String(a.staff_id);
  if (!totals[id]) totals[id] = { staff_id: id, attempts: 0, correct: 0, allergen_attempts: 0, allergen_correct: 0 };
  totals[id].attempts += 1;
  if (Number(a.is_correct) === 1) totals[id].correct += 1;
  if (Number(a.is_allergen) === 1) {
    totals[id].allergen_attempts += 1;
    if (Number(a.is_correct) === 1) totals[id].allergen_correct += 1;
  }
  if (!qAgg[a.question_id]) qAgg[a.question_id] = { question_id: a.question_id, kind: a.kind, section: a.section, dish_name: a.dish_name, is_allergen: a.is_allergen, attempts: 0, misses: 0 };
  qAgg[a.question_id].attempts += 1;
  if (Number(a.is_correct) !== 1) qAgg[a.question_id].misses += 1;
  const sec = a.section || "Unassigned";
  if (!sAgg[sec]) sAgg[sec] = { section: sec, attempts: 0, correct: 0 };
  sAgg[sec].attempts += 1;
  if (Number(a.is_correct) === 1) sAgg[sec].correct += 1;
  if (!kAgg[a.kind]) kAgg[a.kind] = { kind: a.kind, attempts: 0, correct: 0 };
  kAgg[a.kind].attempts += 1;
  if (Number(a.is_correct) === 1) kAgg[a.kind].correct += 1;
});
const aggregated = mfgBuildSummary({
  staffRows,
  attemptTotals: Object.values(totals),
  questionAggregates: Object.values(qAgg),
  sectionAggregates: Object.values(sAgg),
  kindAggregates: Object.values(kAgg),
  examRows,
  menuVersion: CURRENT,
  now,
});
ok("aggregate summary matches the raw summary",
  JSON.stringify(aggregated) === JSON.stringify(summary));

// --- verify stamp -----------------------------------------------------------
const verify = await call("/mfg/api/admin/verify", {
  method: "POST",
  headers: { Origin: "https://outlierweekly.com", Cookie: adminCookie, "Content-Type": "application/json" },
  body: JSON.stringify({ staffId: "s2", verifierName: "Dana Trainer" }),
});
const verifyBody = await verify.json();
ok("verify returns 200 and stamps the manager name", verify.status === 200 && verifyBody.verifiedBy === "Dana Trainer");
ok("verify writes the staff row", staffRows.find((r) => r.id === "s2").verified_by === "Dana Trainer");
const verifyMissing = await call("/mfg/api/admin/verify", {
  method: "POST",
  headers: { Origin: "https://outlierweekly.com", Cookie: adminCookie, "Content-Type": "application/json" },
  body: JSON.stringify({ staffId: "s2" }),
});
ok("verify without a verifier name is 400", verifyMissing.status === 400);

// --- CSV export -------------------------------------------------------------
const csvRes = await call("/mfg/api/admin/export.csv", { headers: { Cookie: adminCookie } });
const csv = (await csvRes.text()).replace(/^﻿/, "");
const csvLines = csv.split("\r\n");
ok("CSV responds as an attachment", (csvRes.headers.get("Content-Disposition") || "").includes("attachment"));
ok("CSV has all 14 header columns", csvLines[0] ===
  "Property,Full Name,Employee ID,Role,Menu Version Tested,Completion Timestamp,Overall Score %,Severe Allergen Score %,Exam Status,Attestation Signed By,Attestation Timestamp,Menu Update Acknowledged Version,Manager Floor Verification,Verification Timestamp",
  csvLines[0]);
ok("CSV has one row per staff member", csvLines.length === 4, csvLines.length);
ok("CSV rows use CRLF line endings", csv.includes("\r\n"));

// Formula injection + quoting are covered as pure functions.
ok("formula cell =cmd is neutralised", mfgCsvCell("=cmd") === "'=cmd");
ok("formula cell +1 is neutralised", mfgCsvCell("+1") === "'+1");
ok("formula cell @sum is neutralised", mfgCsvCell("@sum") === "'@sum");
ok("formula cell -2 is neutralised", mfgCsvCell("-2") === "'-2");
ok("tab-led cell is neutralised", mfgCsvCell("\tcmd") === "'\tcmd");
ok("comma cell is quoted", mfgCsvCell("Ruiz, Ana") === '"Ruiz, Ana"');
ok("quote cell doubles quotes", mfgCsvCell('say "hi"') === '"say ""hi"""');
ok("plain cell is untouched", mfgCsvCell("Ana Ruiz") === "Ana Ruiz");
ok("null becomes an empty cell", mfgCsvCell(null) === "");

const injected = mfgBuildSummary({
  staffRows: [{ id: "x", name: "=cmd", employee_id: "@sum", role: "runner", acknowledged_version: CURRENT, last_seen_at: now }],
  attemptRows: [],
  examRows: [],
  menuVersion: CURRENT,
  now,
});
const injectedCsv = mfgSummaryCsv(injected, "Ristorante Caruso");
ok("export neutralises a malicious staff name", injectedCsv.includes("'=cmd") && !injectedCsv.includes(",=cmd"));

// The verifier sign-off uses an inline modal, not window.prompt.
const adminHtml = fs.readFileSync(new URL("../public/mfg/admin.html", import.meta.url), "utf8");
ok("the verifier dialog is part of the page", adminHtml.includes('id="verify-modal"'));
ok("no window.prompt call remains", !/window\.prompt\s*\(/.test(adminHtml));
ok("the dialog has a confirm action", adminHtml.includes('id="verify-confirm"'));

console.log(fail === 0 ? "\nALL PASS" : `\n${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
