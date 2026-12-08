// Outlier Weekly owned hub router (worker-first).
// Do not blanket-301 the apex. That was the 2026-08-08 SEO defect.
// Letters stay on Substack; the apex serves owned HTML via Workers assets.

import {
  MFG_CONFIG,
  MFG_SECTIONS,
  MFG_ALLERGENS,
  MFG_STEPS,
  MFG_DISHES,
  MFG_CHANGELOG,
  MFG_WINE_SHEET,
} from "./mfg-data.js";
import { MFG_BEV, MFG_BEV_SECTIONS } from "./mfg-bev.js";

const SUBSTACK_BASE = "https://outlierweekly.substack.com";
const APEX_HOST = "outlierweekly.com";
const WWW_HOST = "www.outlierweekly.com";

// One-off aliases while Substack's archive cache catches up with a slug change.
// The RSS feed already carries the new URL; the archive API can lag for hours.
const SLUG_ALIASES = {
  "zero-copyleft-cartography-how-we": "three-atlases-one-static-engine",
};

function aliasedPostUrl(value) {
  try {
    const parsed = new URL(String(value));
    const slug = parsed.pathname.replace(/^\/p\//, "");
    const alias = SLUG_ALIASES[slug];
    if (alias) parsed.pathname = `/p/${alias}`;
    return parsed.toString();
  } catch {
    return String(value);
  }
}

const SECURITY_HEADERS = {
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
};

// One normal form for routing: decoded, single slashes, no trailing slash, lower case.
// Without this, "//mfg" or "/%6dfg/" fall through to the assets binding.
function normalizePath(pathname) {
  return stripTrailingSlash(String(pathname || "").replace(/\/+/g, "/")).toLowerCase();
}

function isWellFormedPath(pathname) {
  try {
    decodeURIComponent(pathname);
    return true;
  } catch {
    return false;
  }
}

function stripTrailingSlash(pathname) {
  if (pathname.length > 1 && pathname.endsWith("/")) {
    return pathname.slice(0, -1);
  }
  return pathname;
}

// Paths that belong to the Substack publication, not the owned hub.
function isSubstackPath(pathname) {
  const p = stripTrailingSlash(pathname);
  return (
    p.startsWith("/p/") ||
    p === "/p" ||
    p === "/subscribe" ||
    p === "/feed" ||
    p === "/archive"
  );
}

// Unlisted surfaces: not in sitemap.xml, not linked from any hub, and noindex
// on both the document meta and the response header.
const UNLISTED_PREFIXES = ["/motek", "/boathouse"];
const NOINDEX_HEADER = "noindex, nofollow, noarchive";

function isUnlistedPath(pathname) {
  const p = normalizePath(pathname);
  return UNLISTED_PREFIXES.some((prefix) => p === prefix || p.startsWith(`${prefix}/`));
}

// ---------------------------------------------------------------------------
// /mfg — password-gated training exam. Not in UNLISTED_PREFIXES on purpose:
// it needs its own auth branch, and it is never added to robots.txt or the
// sitemap. The dataset lives in src/mfg-data.js and never reaches public/, so
// the payload cannot be fetched without a valid session cookie.
// ---------------------------------------------------------------------------

const MFG_PREFIX = "/mfg";
const MFG_COOKIE = "mfg_session";
const MFG_SESSION_INPUT = "mfg-session-v2";
const MFG_SESSION_INPUT_V3 = "mfg-session-v3";
const MFG_MAX_AGE = 43200;
const MFG_COOKIE_ATTRS = "HttpOnly; Secure; SameSite=Lax; Path=/mfg";
const MFG_TEXT_ENCODER = new TextEncoder();
const MFG_ROLES = ["captain", "runner", "bartender", "host"];
const MFG_RATE_WINDOW = 900;
const MFG_RATE_MAX = 5;
const MFG_RATE_LOCK = 900;
const MFG_EXAM_TOKEN_INPUT = "exam-token-v1";
// The app is a single inline HTML file by design, so inline script and style
// must be allowed. Everything else stays on this origin.
const MFG_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com; " +
  "style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
  "connect-src 'self' https://cloudflareinsights.com; " +
  "frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

function isMfgPath(pathname) {
  const p = normalizePath(pathname);
  return p === MFG_PREFIX || p.startsWith(`${MFG_PREFIX}/`);
}

async function mfgHmac(secret, message) {
  const key = await crypto.subtle.importKey(
    "raw",
    MFG_TEXT_ENCODER.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    MFG_TEXT_ENCODER.encode(message)
  );
  return Array.from(new Uint8Array(signature))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

// One normal form for a staff name, so "Ana  Ruiz" and "ana ruiz" are one person.
function mfgNameNorm(name) {
  return String(name || "").trim().replace(/\s+/g, " ").toLowerCase();
}

function mfgPinHash(secret, nameNorm, pin) {
  return mfgHmac(secret, `pin:${nameNorm}:${pin}`);
}

// PIN hashes use their own key so rotating the team password does not lock
// the floor out. Until MFG_PIN_SECRET is set, the team password is the key.
function mfgPinSecret(env) {
  const dedicated = env && env.MFG_PIN_SECRET;
  if (typeof dedicated === "string" && dedicated.length > 0) return dedicated;
  return mfgSecret(env);
}

function mfgB64(text) {
  const bytes = MFG_TEXT_ENCODER.encode(String(text || ""));
  let bin = "";
  bytes.forEach((byte) => { bin += String.fromCharCode(byte); });
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function mfgUnb64(text) {
  try {
    const b64 = String(text || "").replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return "";
  }
}

// Session payload: staffId.role.isAdmin.expiresAt, signed as a whole.
// Signing the payload means a copied cookie stops working at expiry, and
// neither the role nor the id can be edited without breaking the signature.
function mfgSessionPayload(staffId, role, isAdmin, expiresAt) {
  return `${staffId}.${role}.${isAdmin}.${expiresAt}`;
}

async function mfgSessionValue(secret, staffId, role, isAdmin, expiresAt) {
  const payload = mfgSessionPayload(staffId, role, isAdmin, expiresAt);
  const signature = await mfgHmac(secret, `${MFG_SESSION_INPUT}:${payload}`);
  return `${payload}.${signature}`;
}

// Admin sessions carry the trainer's name so menu edits can be attributed.
// Staff sessions keep the five-part form.
async function mfgSessionValueV3(secret, staffId, role, isAdmin, expiresAt, name) {
  const payload = `${mfgSessionPayload(staffId, role, isAdmin, expiresAt)}.${mfgB64(name)}`;
  const signature = await mfgHmac(secret, `${MFG_SESSION_INPUT_V3}:${payload}`);
  return `${payload}.${signature}`;
}

function mfgParseSession(value) {
  const parts = String(value || "").split(".");
  if (parts.length === 5) {
    const [staffId, role, isAdmin, expiresAt, signature] = parts;
    if (!staffId || !role || !signature) return null;
    if (isAdmin !== "0" && isAdmin !== "1") return null;
    const exp = Number(expiresAt);
    if (!Number.isFinite(exp) || exp <= 0) return null;
    return { version: 2, staffId, role, isAdmin, expiresAt: exp, signature, name: "" };
  }
  if (parts.length === 6) {
    const [staffId, role, isAdmin, expiresAt, nameB64, signature] = parts;
    if (!staffId || !role || !signature) return null;
    if (isAdmin !== "0" && isAdmin !== "1") return null;
    const exp = Number(expiresAt);
    if (!Number.isFinite(exp) || exp <= 0) return null;
    return { version: 3, staffId, role, isAdmin, expiresAt: exp, signature, name: mfgUnb64(nameB64) };
  }
  return null;
}

function parseCookies(request) {
  const header = request.headers.get("Cookie") || "";
  const jar = {};
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 1) continue;
    jar[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
  }
  return jar;
}

// Length-independent comparison: always walks the longer string, so the
// compare time does not leak the expected value's length.
function mfgSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const length = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < length; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function mfgSecret(env) {
  const secret = env && env.MFG_QUIZ_PASSWORD;
  if (typeof secret !== "string" || secret.length === 0) return "";
  return secret;
}

async function mfgReadSession(request, env) {
  const secret = mfgSecret(env);
  if (!secret) return null;
  const parsed = mfgParseSession(parseCookies(request)[MFG_COOKIE]);
  if (!parsed) return null;
  if (parsed.expiresAt * 1000 <= Date.now()) return null;
  const expected = parsed.version === 3
    ? await mfgHmac(
      secret,
      `${MFG_SESSION_INPUT_V3}:${mfgSessionPayload(parsed.staffId, parsed.role, parsed.isAdmin, parsed.expiresAt)}.${mfgB64(parsed.name)}`
    )
    : await mfgHmac(
      secret,
      `${MFG_SESSION_INPUT}:${mfgSessionPayload(parsed.staffId, parsed.role, parsed.isAdmin, parsed.expiresAt)}`
    );
  if (!mfgSafeEqual(parsed.signature, expected)) return null;
  return {
    staffId: parsed.staffId,
    role: parsed.role,
    isAdmin: parsed.isAdmin,
    expiresAt: parsed.expiresAt,
    name: parsed.name || "",
  };
}

async function mfgIsAuthed(request, env) {
  return (await mfgReadSession(request, env)) !== null;
}

async function mfgSessionCookieValue(secret, staffId, role, isAdmin, name) {
  const expiresAt = Math.floor(Date.now() / 1000) + MFG_MAX_AGE;
  if (typeof name === "string") {
    return mfgSessionValueV3(secret, staffId, role, isAdmin, expiresAt, name);
  }
  return mfgSessionValue(secret, staffId, role, isAdmin, expiresAt);
}

function mfgSessionCookie(value, maxAge) {
  return `${MFG_COOKIE}=${value}; ${MFG_COOKIE_ATTRS}; Max-Age=${maxAge}`;
}

function mfgExpiredCookie() {
  return `${mfgSessionCookie("", 0)}; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
}

function mfgNoStoreHeaders(extra) {
  return {
    ...SECURITY_HEADERS,
    "Content-Security-Policy": MFG_CSP,
    "Cache-Control": "no-store",
    "X-Robots-Tag": NOINDEX_HEADER,
    ...extra,
  };
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ---------------------------------------------------------------------------
// D1 access. Every helper returns a neutral value when env.MFG_DB is unbound,
// so local dev and tests run in localStorage-only mode instead of throwing.
// ---------------------------------------------------------------------------

function mfgDb(env) {
  return env && env.MFG_DB ? env.MFG_DB : null;
}

async function mfgDbFirst(env, sql, args) {
  const db = mfgDb(env);
  if (!db) return null;
  try {
    return await db.prepare(sql).bind(...args).first();
  } catch {
    return null;
  }
}

async function mfgDbRun(env, sql, args) {
  const db = mfgDb(env);
  if (!db) return false;
  try {
    await db.prepare(sql).bind(...args).run();
    return true;
  } catch {
    return false;
  }
}

// Names are not unique any more: two people can share a name with different
// PINs. Login matches every row for the name against the PIN hash.
async function mfgStaffRowsByName(env, nameNorm) {
  const db = mfgDb(env);
  if (!db) return [];
  try {
    const result = await db.prepare("SELECT * FROM staff WHERE name_norm = ?1").bind(nameNorm).all();
    return (result && result.results) || [];
  } catch {
    return [];
  }
}

async function mfgStaffById(env, staffId) {
  return mfgDbFirst(env, "SELECT * FROM staff WHERE id = ?1", [staffId]);
}

function mfgJson(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: mfgNoStoreHeaders({ "Content-Type": "application/json; charset=utf-8" }),
  });
}

async function mfgJsonBody(request) {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? body : null;
  } catch {
    return null;
  }
}

function mfgClampInt(value, min, max) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

// ---------------------------------------------------------------------------
// Login rate limiting. Five failures per (route, ip, name) inside fifteen
// minutes lock that key for fifteen minutes. Successful logins reset it.
// Without a D1 binding the limiter steps aside so local mode still works.
// ---------------------------------------------------------------------------

function mfgClientIp(request) {
  const direct = request.headers.get("CF-Connecting-IP");
  if (direct) return direct.trim().slice(0, 60);
  const forwarded = (request.headers.get("X-Forwarded-For") || "").split(",")[0].trim();
  return forwarded.slice(0, 60) || "unknown";
}

function mfgRateKey(route, request, nameNorm) {
  return `${route}|${mfgClientIp(request)}|${nameNorm || "-"}`.slice(0, 200);
}

async function mfgRateLockRemaining(env, key, now) {
  const row = await mfgDbFirst(env, "SELECT * FROM login_attempts WHERE key = ?1", [key]);
  const until = row ? Number(row.locked_until) || 0 : 0;
  return until > now ? until - now : 0;
}

async function mfgRateFail(env, key, now) {
  const db = mfgDb(env);
  if (!db) return 0;
  const row = await mfgDbFirst(env, "SELECT * FROM login_attempts WHERE key = ?1", [key]);
  let failures = 1;
  let firstAt = now;
  if (row) {
    const previousFirst = Number(row.first_at) || now;
    if (now - previousFirst > MFG_RATE_WINDOW) {
      failures = 1;
      firstAt = now;
    } else {
      failures = (Number(row.failures) || 0) + 1;
      firstAt = previousFirst;
    }
  }
  const lockedUntil = failures >= MFG_RATE_MAX ? now + MFG_RATE_LOCK : 0;
  await mfgDbRun(
    env,
    "INSERT INTO login_attempts (key, failures, first_at, locked_until, updated_at) " +
      "VALUES (?1, ?2, ?3, ?4, ?5) " +
      "ON CONFLICT(key) DO UPDATE SET failures = ?2, first_at = ?3, locked_until = ?4, updated_at = ?5",
    [key, failures, firstAt, lockedUntil, now]
  );
  return lockedUntil ? MFG_RATE_LOCK : 0;
}

async function mfgRateReset(env, key) {
  await mfgDbRun(env, "DELETE FROM login_attempts WHERE key = ?1", [key]);
}

function mfgTooManyPage(retryAfter) {
  const minutes = Math.max(1, Math.ceil(retryAfter / 60));
  return new Response(
    `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">` +
      `<meta name="robots" content="noindex, nofollow, noarchive">` +
      `<meta name="referrer" content="same-origin"><title>Too many attempts</title></head>` +
      `<body style="font-family:sans-serif;background:#0f172a;color:#f8fafc;padding:24px;">` +
      `<h1 style="color:#eab308;">Too many attempts</h1>` +
      `<p>Try again in about ${minutes} minute${minutes === 1 ? "" : "s"}.</p></body></html>`,
    {
      status: 429,
      headers: mfgNoStoreHeaders({
        "Content-Type": "text/html; charset=utf-8",
        "Retry-After": String(retryAfter),
      }),
    }
  );
}

// Version dates use the restaurant timezone, so an evening publish is dated
// the day the team sees it, not the next UTC day.
export function mfgTodayEt() {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

// ---------------------------------------------------------------------------
// Signed exam tokens. The client supplies the chosen questions and the server
// signs the answer key; grading then happens here, so a forged score field is
// ignored.
// ---------------------------------------------------------------------------

async function mfgExamSign(secret, payloadB64) {
  return mfgHmac(secret, `${MFG_EXAM_TOKEN_INPUT}:${payloadB64}`);
}

async function mfgIssueExamToken(secret, payload) {
  const encoded = mfgB64(JSON.stringify(payload));
  return `${encoded}.${await mfgExamSign(secret, encoded)}`;
}

export async function mfgVerifyExamToken(secret, token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 2) return null;
  const expected = await mfgExamSign(secret, parts[0]);
  if (!mfgSafeEqual(parts[1], expected)) return null;
  let payload = null;
  try {
    payload = JSON.parse(mfgUnb64(parts[0]));
  } catch {
    return null;
  }
  if (!payload || !Array.isArray(payload.questions) || !payload.questions.length) return null;
  if (Number(payload.expiresAt) <= Math.floor(Date.now() / 1000)) return null;
  return payload;
}

export function mfgKindGroup(kind) {
  if (kind === "contains" || kind === "notcontains") return "Allergen checks";
  if (kind === "scenario") return "Allergy scenarios";
  if (kind === "ingredient" || kind === "notingredient") return "Ingredients";
  if (kind === "mise") return "Mise en place";
  if (kind === "one" || kind === "detail") return "One-liners";
  if (kind === "drop" || kind === "dropdetail") return "Drop lines";
  if (kind === "tasting") return "Tasting notes";
  if (String(kind).indexOf("sheet") === 0) return "Wine cheat sheet";
  if (kind === "member" || kind === "notmember") return "Steps of service";
  return "Other";
}

// ---------------------------------------------------------------------------
// Trainer dashboard. Admin sessions reuse the staff cookie format with
// isAdmin = "1" and a "trainer" role; every admin API re-checks that flag.
// ---------------------------------------------------------------------------

function mfgAdminSecret(env) {
  const secret = env && env.MFG_ADMIN_PASSWORD;
  return typeof secret === "string" ? secret : "";
}

function mfgIso(epochSeconds) {
  const value = Number(epochSeconds);
  if (!Number.isFinite(value) || value <= 0) return "";
  return new Date(value * 1000).toISOString().replace(".000Z", "Z");
}

function mfgPct(part, total) {
  return total > 0 ? Math.round((part / total) * 1000) / 10 : 0;
}

// One aggregation pass over the three tables. Small teams, so no need to push
// the maths into SQL; this also keeps the shape identical in D1 and in tests.
export function mfgBuildSummary({
  staffRows,
  attemptRows,
  examRows,
  attemptTotals,
  questionAggregates,
  sectionAggregates,
  kindAggregates,
  menuVersion,
  now,
}) {
  const nowSec = Number(now) || Math.floor(Date.now() / 1000);
  const rows = (staffRows || []).map((r) => ({
    id: String(r.id || ""),
    name: String(r.name || ""),
    employeeId: String(r.employee_id || ""),
    role: String(r.role || ""),
    lastSeenAt: Number(r.last_seen_at) || 0,
    acknowledgedVersion: String(r.acknowledged_version || ""),
    acknowledgedAt: Number(r.acknowledged_at) || null,
    verifiedBy: String(r.verified_by || ""),
    verifiedAt: Number(r.verified_at) || null,
    attempts: 0,
    correct: 0,
    allergenAttempts: 0,
    allergenCorrect: 0,
    latestExam: null,
  }));
  const byId = {};
  rows.forEach((r) => { byId[r.id] = r; });

  const questionStats = {};
  const sections = {};
  const kinds = {};
  if (Array.isArray(attemptTotals)) {
    // Fast path: the dashboard sends SQL aggregates, not raw rows.
    (attemptTotals || []).forEach((t) => {
      const staff = byId[String(t.staff_id || "")];
      if (!staff) return;
      staff.attempts = Number(t.attempts) || 0;
      staff.correct = Number(t.correct) || 0;
      staff.allergenAttempts = Number(t.allergen_attempts) || 0;
      staff.allergenCorrect = Number(t.allergen_correct) || 0;
    });
    (questionAggregates || []).forEach((q) => {
      const qid = String(q.question_id || "");
      if (!qid) return;
      questionStats[qid] = {
        question_id: qid,
        kind: String(q.kind || ""),
        section: String(q.section || ""),
        dish_name: String(q.dish_name || ""),
        is_allergen: Number(q.is_allergen) === 1,
        attempts: Number(q.attempts) || 0,
        misses: Number(q.misses) || 0,
      };
    });
    (sectionAggregates || []).forEach((row) => {
      const section = String(row.section || "Unassigned");
      sections[section] = {
        section,
        attempts: Number(row.attempts) || 0,
        correct: Number(row.correct) || 0,
      };
    });
    (kindAggregates || []).forEach((row) => {
      const kind = String(row.kind || "unknown");
      kinds[kind] = {
        kind,
        attempts: Number(row.attempts) || 0,
        correct: Number(row.correct) || 0,
      };
    });
  } else {
    (attemptRows || []).forEach((a) => {
      const staff = byId[String(a.staff_id || "")];
      const isCorrect = Number(a.is_correct) === 1;
      if (staff) {
        staff.attempts += 1;
        if (isCorrect) staff.correct += 1;
        if (Number(a.is_allergen) === 1) {
          staff.allergenAttempts += 1;
          if (isCorrect) staff.allergenCorrect += 1;
        }
      }
      const qid = String(a.question_id || "");
      if (!qid) return;
      if (!questionStats[qid]) {
        questionStats[qid] = {
          question_id: qid,
          kind: String(a.kind || ""),
          section: String(a.section || ""),
          dish_name: String(a.dish_name || ""),
          is_allergen: Number(a.is_allergen) === 1,
          attempts: 0,
          misses: 0,
        };
      }
      questionStats[qid].attempts += 1;
      if (!isCorrect) questionStats[qid].misses += 1;
    });

    (attemptRows || []).forEach((a) => {
      const correct = Number(a.is_correct) === 1;
      const section = String(a.section || "Unassigned");
      const kind = String(a.kind || "unknown");
      if (!sections[section]) sections[section] = { section, attempts: 0, correct: 0 };
      sections[section].attempts += 1;
      if (correct) sections[section].correct += 1;
      if (!kinds[kind]) kinds[kind] = { kind, attempts: 0, correct: 0 };
      kinds[kind].attempts += 1;
      if (correct) kinds[kind].correct += 1;
    });
  }

  const examsByStaff = {};
  (examRows || []).slice().sort((a, b) => Number(b.created_at) - Number(a.created_at)).forEach((run) => {
    const id = String(run.staff_id || "");
    if (!examsByStaff[id]) examsByStaff[id] = run;
  });

  const staffReadiness = rows.map((r) => {
    const exam = examsByStaff[r.id] || null;
    const latestExamScore = exam ? mfgPct(Number(exam.correct_count) || 0, Number(exam.total_questions) || 0) : null;
    const latestExamAllergenPct = exam
      ? (Number(exam.allergen_total) > 0 ? mfgPct(Number(exam.allergen_correct) || 0, Number(exam.allergen_total)) : 100)
      : null;
    const acknowledged = r.acknowledgedVersion === menuVersion;
    const examOnCurrentMenu = exam && String(exam.menu_version || "") === menuVersion;
    let status = "in_progress";
    if (!acknowledged && (r.attempts > 0 || exam)) status = "needs_reack";
    else if (exam && Number(exam.passed) !== 1) status = "coaching";
    else if (exam && examOnCurrentMenu && Number(exam.passed) === 1) status = "ready";
    return {
      id: r.id,
      name: r.name,
      employeeId: r.employeeId,
      role: r.role,
      lastSeenAt: r.lastSeenAt || null,
      totalAttempts: r.attempts,
      overallPct: mfgPct(r.correct, r.attempts),
      allergenPct: r.allergenAttempts ? mfgPct(r.allergenCorrect, r.allergenAttempts) : null,
      latestExamScore,
      latestExamAllergenPct,
      latestExamPassed: exam ? Number(exam.passed) === 1 : null,
      latestExamVersion: exam ? String(exam.menu_version || "") : "",
      attestationName: exam ? String(exam.attestation_name || "") : "",
      attestedAt: exam ? Number(exam.attested_at) || null : null,
      acknowledgedVersion: r.acknowledgedVersion,
      verifiedBy: r.verifiedBy,
      verifiedAt: r.verifiedAt,
      status,
    };
  });

  const activeWindow = nowSec - 45 * 86400;
  const activeStaff = staffReadiness.filter((s) => (s.lastSeenAt || 0) >= activeWindow || s.totalAttempts > 0).length;
  const certified = staffReadiness.filter((s) =>
    s.latestExamPassed === true && s.latestExamVersion === menuVersion).length;
  const verified = staffReadiness.filter((s) => !!s.verifiedBy).length;
  const acknowledgedCount = staffReadiness.filter((s) => s.acknowledgedVersion === menuVersion).length;
  const teamAttempts = staffReadiness.reduce((sum, s) => sum + s.totalAttempts, 0);
  const teamCorrect = rows.reduce((sum, r) => sum + r.correct, 0);
  const teamAllergenAttempts = rows.reduce((sum, r) => sum + r.allergenAttempts, 0);
  const teamAllergenCorrect = rows.reduce((sum, r) => sum + r.allergenCorrect, 0);

  let blindRows = Object.keys(questionStats).map((qid) => questionStats[qid]);
  let blind = blindRows.filter((q) => q.attempts >= 2);
  if (blind.length < 5) blind = blindRows.filter((q) => q.attempts >= 1);
  const blindSpots = blind
    .map((q) => ({
      question_id: q.question_id,
      kind: q.kind,
      section: q.section,
      dish_name: q.dish_name,
      attempts: q.attempts,
      miss_rate_pct: mfgPct(q.misses, q.attempts),
      is_allergen: q.is_allergen,
    }))
    .filter((q) => q.miss_rate_pct > 0)
    .sort((a, b) => (b.miss_rate_pct - a.miss_rate_pct) || (b.attempts - a.attempts))
    .slice(0, 10);

  const heat = (map) => Object.keys(map).map((key) => ({
    section: map[key].section,
    kind: map[key].kind,
    attempts: map[key].attempts,
    pct: mfgPct(map[key].correct, map[key].attempts),
  })).sort((a, b) => b.attempts - a.attempts);
  const bySection = Object.keys(sections).map((s) => sections[s]).map((s) => ({
    section: s.section, attempts: s.attempts, pct: mfgPct(s.correct, s.attempts),
  })).sort((a, b) => b.attempts - a.attempts);
  const byKind = Object.keys(kinds).map((k) => kinds[k]).map((k) => ({
    kind: k.kind, attempts: k.attempts, pct: mfgPct(k.correct, k.attempts),
  })).sort((a, b) => b.attempts - a.attempts);

  return {
    menuVersion,
    overview: {
      activeStaff,
      totalStaff: staffReadiness.length,
      certified,
      verified,
      acknowledged: acknowledgedCount,
      teamAccuracy: mfgPct(teamCorrect, teamAttempts),
      teamAllergenAccuracy: teamAllergenAttempts ? mfgPct(teamAllergenCorrect, teamAllergenAttempts) : null,
    },
    staffReadiness,
    blindSpots,
    sectionHeatmap: { bySection, byKind, sections: bySection, kinds: byKind },
    kindHeatmap: byKind,
  };
}

// RFC 4180 quoting plus spreadsheet formula neutralisation.
export function mfgCsvCell(value) {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  if (/[",\n\r]/.test(text) || /^\s|\s$/.test(text)) {
    text = `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

const MFG_CSV_COLUMNS = [
  "Property",
  "Full Name",
  "Employee ID",
  "Role",
  "Menu Version Tested",
  "Completion Timestamp",
  "Overall Score %",
  "Severe Allergen Score %",
  "Exam Status",
  "Attestation Signed By",
  "Attestation Timestamp",
  "Menu Update Acknowledged Version",
  "Manager Floor Verification",
  "Verification Timestamp",
];

export function mfgSummaryCsv(summary, property) {
  const lines = [MFG_CSV_COLUMNS.map(mfgCsvCell).join(",")];
  (summary.staffReadiness || []).forEach((s) => {
    const examStatus = s.latestExamPassed === null
      ? "NOT TAKEN"
      : (s.latestExamPassed ? "CERTIFIED" : "NEEDS REVIEW");
    lines.push([
      property,
      s.name,
      s.employeeId,
      s.role,
      s.latestExamVersion || "",
      mfgIso(s.attestedAt),
      s.latestExamScore === null ? "" : s.latestExamScore,
      s.latestExamAllergenPct === null ? "" : s.latestExamAllergenPct,
      examStatus,
      s.attestationName,
      mfgIso(s.attestedAt),
      s.acknowledgedVersion || "",
      s.verifiedBy ? `Verified by ${s.verifiedBy}` : "Not verified",
      mfgIso(s.verifiedAt),
    ].map(mfgCsvCell).join(","));
  });
  return lines.join("\r\n");
}

function mfgAdminLoginPage(errorCode) {
  const name = escapeHtml(MFG_CONFIG.displayName);
  const errorNote = errorCode
    ? '<p class="err" role="alert">That trainer password is not correct. Try again.</p>'
    : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="robots" content="noindex, nofollow, noarchive">
<meta name="googlebot" content="noindex, nofollow, noarchive">
<meta name="referrer" content="same-origin">
<title>${name} — Trainer Access</title>
<style>
  :root { --bg:#0f172a; --card:#1e293b; --border:#334155; --text:#f8fafc; --muted:#94a3b8; --accent:#eab308; --red:#ef4444; }
  * { box-sizing:border-box; font-family:-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; -webkit-tap-highlight-color:transparent; }
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center; background:var(--bg); color:var(--text); padding:14px; }
  .login-card { width:100%; max-width:400px; background:var(--card); border:1px solid var(--border); border-radius:12px; padding:26px 22px; }
  .eyebrow { text-transform:uppercase; letter-spacing:0.08em; font-size:0.72rem; font-weight:700; color:var(--muted); margin:0 0 6px; }
  h1 { margin:0 0 6px; font-size:1.3rem; color:var(--accent); }
  .conf { color:var(--muted); font-size:0.85rem; line-height:1.5; margin:0 0 18px; }
  .field { margin-bottom:14px; }
  label { display:block; font-size:0.8rem; font-weight:700; color:var(--muted); margin-bottom:6px; }
  input { width:100%; min-height:48px; padding:12px 14px; border-radius:8px; border:1px solid var(--border); background:#0f172a; color:var(--text); font-size:1rem; }
  input:focus { outline:none; border-color:var(--accent); }
  button { width:100%; min-height:48px; padding:13px; border-radius:8px; border:1px solid var(--accent); background:var(--accent); color:#000; font-weight:700; font-size:0.95rem; cursor:pointer; }
  .err { margin:0 0 14px; padding:10px 12px; border-radius:8px; background:rgba(239,68,68,0.18); border-left:4px solid var(--red); color:#fecaca; font-size:0.85rem; }
  .tiny-note { color:var(--muted); font-size:0.75rem; text-align:center; margin:18px 0 0; line-height:1.5; }
</style>
</head>
<body>
<main class="login-card">
  <p class="eyebrow">Trainer access</p>
  <h1>${name}</h1>
  <p class="conf">For managers and trainers. This page shows staff readiness data only; it holds no menu content.</p>
  ${errorNote}
  <form method="post" action="/mfg/admin/login">
    <div class="field">
      <label for="password">Trainer password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
    </div>
    <div class="field">
      <label for="verifier_name">Your name (for sign-off)</label>
      <input id="verifier_name" name="verifier_name" type="text" autocomplete="name">
    </div>
    <button type="submit">Open dashboard</button>
  </form>
  <p class="tiny-note">Unlisted. Not indexed. Not linked from the site.</p>
</main>
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// Live menu. The bundled modules stay the immutable baseline; D1 holds only
// overrides. With no binding, every read falls back to the bundled deck.
// ---------------------------------------------------------------------------

function mfgClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function mfgAllergenKey(value) {
  return String(value || "").trim().toLowerCase();
}

let MFG_ALLERGEN_VOCAB = null;
function mfgAllergenVocab() {
  if (MFG_ALLERGEN_VOCAB) return MFG_ALLERGEN_VOCAB;
  const map = {};
  const add = (raw) => {
    const key = mfgAllergenKey(raw);
    if (!key || map[key]) return;
    map[key] = String(raw).trim();
  };
  MFG_ALLERGENS.forEach(add);
  MFG_BEV.forEach((b) => (b.allergens || []).forEach(add));
  add("Stone Fruit");
  MFG_ALLERGEN_VOCAB = Object.keys(map).map((key) => map[key]);
  return MFG_ALLERGEN_VOCAB;
}

function mfgCanonicalizeAllergens(list) {
  const byKey = {};
  mfgAllergenVocab().forEach((a) => { byKey[mfgAllergenKey(a)] = a; });
  const allergens = [];
  const unknown = [];
  (Array.isArray(list) ? list : []).forEach((raw) => {
    const key = mfgAllergenKey(raw);
    if (!key) return;
    if (byKey[key]) {
      if (!allergens.includes(byKey[key])) allergens.push(byKey[key]);
    } else {
      unknown.push(String(raw).slice(0, 60));
    }
  });
  return { allergens, unknown };
}

function mfgParseJsonObject(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

function mfgMergeMenu(baseline, type, overrides) {
  const prefix = `${type}:`;
  const byKey = {};
  overrides.forEach((o) => {
    if (String(o.item_type) === type) byKey[String(o.item_key)] = o;
  });
  const out = [];
  const used = {};
  baseline.forEach((item) => {
    const key = prefix + item.name;
    const row = byKey[key];
    used[key] = true;
    if (row) {
      if (String(row.action) === "delete") return;
      const data = mfgParseJsonObject(row.payload_json);
      if (data && data.name) { out.push(data); return; }
    }
    out.push(mfgClone(item));
  });
  Object.keys(byKey).forEach((key) => {
    if (used[key]) return;
    const row = byKey[key];
    if (String(row.action) !== "upsert") return;
    const data = mfgParseJsonObject(row.payload_json);
    if (data && data.name) out.push(data);
  });
  return out;
}

export async function getCurrentMenuVersion(env) {
  // No active overrides means the menu is the bundled deck again, so the live
  // version falls back to the deck version and staff stop being asked to re-ack.
  const count = await mfgDbFirst(env, "SELECT COUNT(*) AS n FROM menu_overrides", []);
  if (!count || Number(count.n) === 0) return MFG_CONFIG.updated;
  const row = await mfgDbFirst(
    env,
    "SELECT version FROM menu_changelog WHERE require_reack = 1 ORDER BY created_at DESC, id DESC LIMIT 1",
    []
  );
  return row && row.version ? String(row.version) : MFG_CONFIG.updated;
}

export async function getLiveMenuData(env) {
  const dishes = mfgClone(MFG_DISHES);
  const bev = mfgClone(MFG_BEV);
  const changelog = mfgClone(MFG_CHANGELOG);
  const config = mfgClone(MFG_CONFIG);

  let overrides = [];
  let changelogRows = [];
  const db = mfgDb(env);
  if (db) {
    try {
      const result = await db.prepare("SELECT * FROM menu_overrides").all();
      overrides = (result && result.results) || [];
    } catch { overrides = []; }
    try {
      const result = await db.prepare("SELECT * FROM menu_changelog ORDER BY created_at DESC, id DESC").all();
      changelogRows = (result && result.results) || [];
    } catch { changelogRows = []; }
  }

  // Same rule as getCurrentMenuVersion: an empty override table means the
  // bundled deck is live, whatever the audit history says.
  const liveVersionRow = changelogRows.find((row) => Number(row.require_reack) === 1);
  const liveVersion = overrides.length === 0
    ? MFG_CONFIG.updated
    : (liveVersionRow && liveVersionRow.version ? String(liveVersionRow.version) : MFG_CONFIG.updated);
  config.updated = liveVersion;

  const editorLog = changelogRows
    .filter((row) => String(row.summary || "").trim())
    .map((row) => ({
      version: String(row.version || ""),
      date: String(row.version || "").slice(0, 10),
      changes: [String(row.summary)],
      itemName: String(row.item_name || ""),
      updatedBy: String(row.updated_by || ""),
      requireReack: Number(row.require_reack) === 1,
    }));

  return {
    config,
    dishes: mfgMergeMenu(dishes, "dish", overrides),
    bev: mfgMergeMenu(bev, "bev", overrides),
    changelog: editorLog.concat(changelog),
    wineSheet: MFG_WINE_SHEET,
    sections: MFG_SECTIONS.slice(),
    bevSections: MFG_BEV_SECTIONS.slice(),
    allergens: mfgAllergenVocab(),
  };
}

async function mfgNextMenuVersion(env) {
  const today = mfgTodayEt();
  const row = await mfgDbFirst(
    env,
    "SELECT version FROM menu_changelog WHERE version LIKE ?1 ORDER BY id DESC LIMIT 1",
    [`${today}.%`]
  );
  // The bundled baseline can already carry a same-day suffix (a deck push), so
  // start counting from it or the first editor mint would collide with it.
  let last = 0;
  const baselineSuffix = MFG_CONFIG.updated.startsWith(`${today}.`)
    ? Number(MFG_CONFIG.updated.slice(today.length + 1))
    : NaN;
  if (Number.isFinite(baselineSuffix)) last = baselineSuffix;
  if (row && typeof row.version === "string") {
    const parts = row.version.split(".");
    const parsed = Number(parts[parts.length - 1]);
    if (Number.isFinite(parsed) && parsed > last) last = parsed;
  }
  return `${today}.${last + 1}`;
}

const MFG_BEV_KINDS = ["cocktail", "wine", "beer", "spirit", "tea"];

function mfgMenuText(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export function mfgValidateMenuItem(itemType, raw) {
  if (itemType !== "dish" && itemType !== "bev") return { error: "itemType must be dish or bev" };
  if (!raw || typeof raw !== "object") return { error: "missing item data" };
  const name = mfgMenuText(raw.name, 100);
  if (!name) return { error: "name is required" };
  const sections = itemType === "dish" ? MFG_SECTIONS : MFG_BEV_SECTIONS;
  const section = mfgMenuText(raw.section, 60);
  if (!sections.includes(section)) return { error: "section is not valid for this item type" };
  const canon = mfgCanonicalizeAllergens(raw.allergens);
  if (canon.unknown.length) return { error: `unknown allergens: ${canon.unknown.join(", ")}` };

  if (itemType === "dish") {
    return {
      item: {
        section,
        name,
        oneLiner: mfgMenuText(raw.oneLiner, 400),
        dropLine: mfgMenuText(raw.dropLine, 200),
        ingredients: mfgMenuText(raw.ingredients, 600),
        allergens: canon.allergens,
        allergenDetail: mfgMenuText(raw.allergenDetail, 600),
        service: mfgMenuText(raw.service, 300),
        portionNote: mfgMenuText(raw.portionNote, 200),
        notes: mfgMenuText(raw.notes, 600),
        tableside: raw.tableside === true,
      },
    };
  }

  const item = {
    kind: MFG_BEV_KINDS.includes(raw.kind) ? raw.kind : "cocktail",
    section,
    name,
    oneLiner: mfgMenuText(raw.oneLiner, 400),
    ingredients: mfgMenuText(raw.ingredients, 600),
    tasting: mfgMenuText(raw.tasting, 400),
    notes: mfgMenuText(raw.notes, 600),
    service: mfgMenuText(raw.service, 300),
    price: mfgMenuText(raw.price, 40),
    allergens: canon.allergens,
    alcohol: raw.alcohol === true,
  };
  if (!item.alcohol) {
    item.allergens = item.allergens.filter((a) => mfgAllergenKey(a) !== "alcohol");
  }
  return { item };
}

async function mfgAdminRows(env) {
  const db = mfgDb(env);
  if (!db) return { staffRows: [], attemptRows: [], examRows: [] };
  const read = async (sql) => {
    try {
      const out = await db.prepare(sql).all();
      return (out && out.results) || [];
    } catch {
      return [];
    }
  };

  // Aggregate in SQL so the dashboard never scans the whole attempts table.
  const [staffRows, attemptTotals, questionAggregates, sectionAggregates, kindAggregates, examRows] =
    await Promise.all([
      read("SELECT * FROM staff"),
      read(
        "SELECT staff_id, COUNT(*) AS attempts, SUM(is_correct) AS correct, " +
          "SUM(is_allergen) AS allergen_attempts, " +
          "SUM(CASE WHEN is_allergen = 1 THEN is_correct ELSE 0 END) AS allergen_correct " +
          "FROM attempts GROUP BY staff_id"
      ),
      read(
        "SELECT question_id, MAX(kind) AS kind, MAX(section) AS section, MAX(dish_name) AS dish_name, " +
          "MAX(is_allergen) AS is_allergen, COUNT(*) AS attempts, " +
          "SUM(CASE WHEN is_correct = 0 THEN 1 ELSE 0 END) AS misses " +
          "FROM attempts GROUP BY question_id"
      ),
      read(
        "SELECT COALESCE(NULLIF(section, ''), 'Unassigned') AS section, COUNT(*) AS attempts, " +
          "SUM(is_correct) AS correct FROM attempts GROUP BY 1"
      ),
      read("SELECT kind, COUNT(*) AS attempts, SUM(is_correct) AS correct FROM attempts GROUP BY kind"),
      read(
        "SELECT * FROM (SELECT exam_runs.*, " +
          "ROW_NUMBER() OVER (PARTITION BY staff_id ORDER BY created_at DESC, rowid DESC) AS rn " +
          "FROM exam_runs) WHERE rn = 1"
      ),
    ]);

  // If the aggregate queries are unavailable (older SQLite), fall back to the
  // raw rows so the dashboard still renders.
  const count = await read("SELECT COUNT(*) AS n FROM attempts");
  const hasAttempts = (Number(count[0] && count[0].n) || 0) > 0;
  if (hasAttempts && !attemptTotals.length) {
    return {
      staffRows,
      attemptRows: await read("SELECT * FROM attempts"),
      examRows: await read("SELECT * FROM exam_runs ORDER BY created_at DESC, rowid DESC"),
    };
  }
  return { staffRows, attemptTotals, questionAggregates, sectionAggregates, kindAggregates, examRows };
}

function mfgMenuEditorItems(type, baseline, overrides) {
  const prefix = `${type}:`;
  const byKey = {};
  overrides.forEach((o) => { if (String(o.item_type) === type) byKey[String(o.item_key)] = o; });
  const items = [];
  baseline.forEach((base) => {
    const key = prefix + base.name;
    const row = byKey[key];
    let data = mfgClone(base);
    let isOverridden = false;
    let isDeleted = false;
    if (row) {
      if (String(row.action) === "delete") {
        isDeleted = true;
      } else {
        const override = mfgParseJsonObject(row.payload_json);
        if (override) { data = override; isOverridden = true; }
      }
    }
    items.push({
      itemKey: key,
      itemType: type,
      isCustom: false,
      isOverridden,
      isDeleted,
      data,
      updatedBy: row ? String(row.updated_by || "") : "",
      updatedAt: row && row.updated_at ? Number(row.updated_at) : null,
    });
  });
  Object.keys(byKey).forEach((key) => {
    if (!key.startsWith(`${prefix}custom:`)) return;
    const row = byKey[key];
    const data = mfgParseJsonObject(row.payload_json);
    if (!data) return;
    items.push({
      itemKey: key,
      itemType: type,
      isCustom: true,
      isOverridden: false,
      isDeleted: false,
      data,
      updatedBy: String(row.updated_by || ""),
      updatedAt: row.updated_at ? Number(row.updated_at) : null,
    });
  });
  return items;
}

async function mfgAdminMenuPayload(env) {
  const live = await getLiveMenuData(env);
  let overrides = [];
  const db = mfgDb(env);
  if (db) {
    try {
      const result = await db.prepare("SELECT * FROM menu_overrides").all();
      overrides = (result && result.results) || [];
    } catch { overrides = []; }
  }
  return {
    menuVersion: live.config.updated,
    sections: live.sections,
    bevSections: live.bevSections,
    allergens: live.allergens,
    items: mfgMenuEditorItems("dish", MFG_DISHES, overrides)
      .concat(mfgMenuEditorItems("bev", MFG_BEV, overrides)),
    changelog: live.changelog,
  };
}

async function mfgAdminSummary(env) {
  const rows = await mfgAdminRows(env);
  return mfgBuildSummary({
    ...rows,
    menuVersion: await getCurrentMenuVersion(env),
    now: Math.floor(Date.now() / 1000),
  });
}

// Pass gate. Integer math avoids float drift at exactly 90%.
export function mfgExamVerdict(correctCount, totalQuestions, allergenCorrect, allergenTotal) {
  const total = Math.max(0, Math.floor(Number(totalQuestions) || 0));
  const correct = Math.max(0, Math.floor(Number(correctCount) || 0));
  const allergenTotalSafe = Math.max(0, Math.floor(Number(allergenTotal) || 0));
  const allergenCorrectSafe = Math.max(0, Math.floor(Number(allergenCorrect) || 0));
  const overallPct = total > 0 ? Math.round((correct / total) * 1000) / 10 : 0;
  const allergenPct = allergenTotalSafe > 0
    ? Math.round((allergenCorrectSafe / allergenTotalSafe) * 1000) / 10
    : 100;
  const overallOk = total > 0 && correct * 10 >= total * 9;
  const allergenOk = allergenTotalSafe === 0 || allergenCorrectSafe >= allergenTotalSafe;
  return { passed: overallOk && allergenOk, overallPct, allergenPct };
}

// The login page holds no dataset text: no dish names, no one-liners, no drop
// lines, no allergen vocabulary, no service steps. Only config metadata.
const MFG_ERRORS = {
  "1": "That team password is not correct. Try again.",
  pin: "That PIN does not match this name. Use your 4-digit PIN, or ask the manager to reset it.",
  fields: "Enter your full name and a 4-digit PIN.",
  role: "Choose a role from the list.",
};

function mfgLoginPage(errorCode) {
  const name = escapeHtml(MFG_CONFIG.displayName);
  const subtitle = escapeHtml(MFG_CONFIG.subtitle);
  const errorNote = errorCode && MFG_ERRORS[errorCode]
    ? `<p class="err" role="alert">${MFG_ERRORS[errorCode]}</p>`
    : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="robots" content="noindex, nofollow, noarchive">
<meta name="googlebot" content="noindex, nofollow, noarchive">
<meta name="referrer" content="same-origin">
<title>${name} — Study Access</title>
<style>
  :root { --bg:#0f172a; --card:#1e293b; --border:#334155; --text:#f8fafc; --muted:#94a3b8; --accent:#eab308; --red:#ef4444; }
  * { box-sizing:border-box; font-family:-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; -webkit-tap-highlight-color:transparent; }
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center; background:var(--bg); color:var(--text); padding:14px; }
  .login-card { width:100%; max-width:400px; background:var(--card); border:1px solid var(--border); border-radius:12px; padding:26px 22px; }
  .eyebrow { text-transform:uppercase; letter-spacing:0.08em; font-size:0.72rem; font-weight:700; color:var(--muted); margin:0 0 6px; }
  h1 { margin:0 0 6px; font-size:1.3rem; color:var(--accent); }
  .conf { color:var(--muted); font-size:0.85rem; line-height:1.5; margin:0 0 18px; }
  .field { margin-bottom:14px; }
  label { display:block; font-size:0.8rem; font-weight:700; color:var(--muted); margin-bottom:6px; }
  input, select { width:100%; min-height:48px; padding:12px 14px; border-radius:8px; border:1px solid var(--border); background:#0f172a; color:var(--text); font-size:1rem; }
  input:focus, select:focus { outline:none; border-color:var(--accent); }
  button { width:100%; min-height:48px; margin-top:6px; padding:13px; border-radius:8px; border:1px solid var(--accent); background:var(--accent); color:#000; font-weight:700; font-size:0.95rem; cursor:pointer; }
  .err { margin:0 0 14px; padding:10px 12px; border-radius:8px; background:rgba(239,68,68,0.18); border-left:4px solid var(--red); color:#fecaca; font-size:0.85rem; }
  .tiny-note { color:var(--muted); font-size:0.75rem; text-align:center; margin:18px 0 0; line-height:1.5; }
</style>
</head>
<body>
<main class="login-card">
  <p class="eyebrow">${subtitle}</p>
  <h1>${name}</h1>
  <p class="conf">Private front-of-house study tool. It holds menu study notes only: no back-of-house recipes and no vendor data.</p>
  ${errorNote}
  <form method="post" action="/mfg/login">
    <div class="field">
      <label for="password">Team password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
    </div>
    <div class="field">
      <label for="name">Full name</label>
      <input id="name" name="name" type="text" autocomplete="name" required>
    </div>
    <div class="field">
      <label for="employee_id">Employee ID (optional)</label>
      <input id="employee_id" name="employee_id" type="text" autocomplete="off" inputmode="text">
      <p class="tiny-note" style="text-align:left;margin:6px 0 0;">If a coworker shares your name, add your employee ID once to register as a separate person.</p>
    </div>
    <div class="field">
      <label for="pin">4-digit PIN</label>
      <input id="pin" name="pin" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="off" required>
    </div>
    <div class="field">
      <label for="role">Role</label>
      <select id="role" name="role" required>
        <option value="captain">Captain / Server</option>
        <option value="runner">Food Runner / Backwaiter</option>
        <option value="bartender">Bartender</option>
        <option value="host">Host</option>
      </select>
    </div>
    <button type="submit">Unlock</button>
  </form>
  <p class="tiny-note">Unlisted. Not indexed. Not linked from the site.<br>Your PIN is stored only as a keyed hash.</p>
</main>
</body>
</html>`;
}

async function mfgFetchAsset(request, env, pathname) {
  const assetUrl = new URL(request.url);
  assetUrl.pathname = pathname;
  return env.ASSETS.fetch(new Request(assetUrl, request));
}

async function handleMfg(request, env) {
  const url = new URL(request.url);
  const pathname = normalizePath(decodeURIComponent(url.pathname));
  const method = request.method.toUpperCase();
  const wantsJson = pathname === `${MFG_PREFIX}/data.json`;

  // CSRF: state-changing posts must come from our own origin.
  // "Origin: null" is a real header value sent by sandboxed contexts, and it is
  // not our origin, so it is rejected rather than treated as absent.
  if (method === "POST") {
    const forbidden = () =>
      new Response("Forbidden", {
        status: 403,
        headers: mfgNoStoreHeaders({ "Content-Type": "text/plain; charset=utf-8" }),
      });
    const site = (request.headers.get("Sec-Fetch-Site") || "").toLowerCase();
    if (site === "cross-site") return forbidden();

    const origin = request.headers.get("Origin");
    const referer = request.headers.get("Referer");
    // "null" does not parse to a host, so it can never satisfy the same-origin
    // requirement; such a request only passes if a same-host Referer backs it up.

    const hostOf = (value) => {
      if (!value) return "";
      try {
        return new URL(value).host;
      } catch {
        return "";
      }
    };
    const originHost = hostOf(origin);
    const refererHost = hostOf(referer);
    // A cross-host value is always refused, and at least one same-host value must exist.
    if ((originHost && originHost !== url.host) || (refererHost && refererHost !== url.host)) {
      return forbidden();
    }
    if (originHost !== url.host && refererHost !== url.host) return forbidden();
  }

  if (method === "POST" && pathname === `${MFG_PREFIX}/login`) {
    let form = null;
    try {
      form = await request.formData();
    } catch {
      form = null;
    }
    const field = (key) => {
      const value = form ? form.get(key) : null;
      return typeof value === "string" ? value.trim() : "";
    };
    const password = form ? String(form.get("password") || "") : "";
    const staffName = field("name");
    const employeeId = field("employee_id");
    const pin = field("pin");
    const requestedRole = field("role");
    const nameNorm = mfgNameNorm(staffName);
    const role = MFG_ROLES.includes(requestedRole) ? requestedRole : "";

    const fail = (code) => new Response(null, {
      status: 303,
      headers: mfgNoStoreHeaders({ Location: `${MFG_PREFIX}?error=${code}` }),
    });

    const secret = mfgSecret(env);
    if (!secret) return fail("1");

    const now = Math.floor(Date.now() / 1000);
    const rateKey = mfgRateKey("pin", request, nameNorm);
    const lockRemaining = await mfgRateLockRemaining(env, rateKey, now);
    if (lockRemaining > 0) return mfgTooManyPage(lockRemaining);

    const loginFail = async (code) => {
      await mfgRateFail(env, rateKey, now);
      return fail(code);
    };

    if (!mfgSafeEqual(password, secret)) return loginFail("1");
    if (!nameNorm || nameNorm.length > 80) return fail("fields");
    if (!/^\d{4}$/.test(pin)) return fail("fields");
    if (!role) return fail("role");

    const pinSecret = mfgPinSecret(env);
    const pinHash = await mfgPinHash(pinSecret, nameNorm, pin);
    const legacyHash = pinSecret === secret ? "" : await mfgPinHash(secret, nameNorm, pin);
    let staffId = "";

    const candidates = await mfgStaffRowsByName(env, nameNorm);
    let existing = null;
    let needsRehash = false;
    for (const row of candidates) {
      const stored = typeof row.pin_hash === "string" ? row.pin_hash : "";
      if (stored && mfgSafeEqual(pinHash, stored)) { existing = row; break; }
    }
    if (!existing) {
      // Rows written before MFG_PIN_SECRET existed still verify against the
      // team password. Migrate them on the first successful login.
      for (const row of candidates) {
        const stored = typeof row.pin_hash === "string" ? row.pin_hash : "";
        if (stored && legacyHash && mfgSafeEqual(legacyHash, stored)) {
          existing = row;
          needsRehash = pinSecret !== secret;
          break;
        }
      }
    }
    if (candidates.length && !existing) {
      // A second person with this name registers with their own employee id.
      // Without one, a mismatched PIN is treated as a mistyped PIN, not a new
      // identity.
      const uniqueEmployee = employeeId &&
        !candidates.some((row) => String(row.employee_id || "").toLowerCase() === employeeId.toLowerCase());
      if (!uniqueEmployee) return loginFail("pin");
    }
    if (existing) {
      staffId = String(existing.id || "");
      if (!staffId) return fail("1");
      const nextEmployee = employeeId || String(existing.employee_id || "");
      if (needsRehash) {
        await mfgDbRun(
          env,
          "UPDATE staff SET role = ?1, employee_id = ?2, last_seen_at = ?3, pin_hash = ?4 WHERE id = ?5",
          [role, nextEmployee, now, pinHash, staffId]
        );
      } else {
        await mfgDbRun(
          env,
          "UPDATE staff SET role = ?1, employee_id = ?2, last_seen_at = ?3 WHERE id = ?4",
          [role, nextEmployee, now, staffId]
        );
      }
    } else if (mfgDb(env)) {
      staffId = crypto.randomUUID();
      const inserted = await mfgDbRun(
        env,
        "INSERT INTO staff (id, name, name_norm, employee_id, pin_hash, role, acknowledged_version, acknowledged_at, verified_by, verified_at, created_at, last_seen_at) " +
          "VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', NULL, '', NULL, ?7, ?8)",
        [staffId, staffName, nameNorm, employeeId, pinHash, role, now, now]
      );
      if (!inserted) return fail("1");
    } else {
      // No D1 binding: localStorage-only mode. The id is stable per name so the
      // browser keeps one identity, and the page falls back to its own store.
      const digest = await crypto.subtle.digest("SHA-256", MFG_TEXT_ENCODER.encode(`local:${nameNorm}`));
      staffId = "local-" + Array.from(new Uint8Array(digest)).slice(0, 8)
        .map((byte) => byte.toString(16).padStart(2, "0")).join("");
    }

    await mfgRateReset(env, rateKey);
    const session = await mfgSessionCookieValue(secret, staffId, role, "0");
    return new Response(null, {
      status: 303,
      headers: mfgNoStoreHeaders({
        Location: "/mfg",
        "Set-Cookie": mfgSessionCookie(session, MFG_MAX_AGE),
      }),
    });
  }

  if (method === "POST" && pathname === `${MFG_PREFIX}/logout`) {
    return new Response(null, {
      status: 303,
      headers: mfgNoStoreHeaders({
        Location: "/mfg",
        "Set-Cookie": mfgExpiredCookie(),
      }),
    });
  }

  // ------------------------------------------------------------------ trainer
  if (method === "POST" && pathname === `${MFG_PREFIX}/admin/login`) {
    let form = null;
    try {
      form = await request.formData();
    } catch {
      form = null;
    }
    const password = form ? String(form.get("password") || "") : "";
    const verifierName = form ? String(form.get("verifier_name") || "").trim().slice(0, 80) : "";
    const secret = mfgAdminSecret(env);
    const fail = (code) => new Response(null, {
      status: 303,
      headers: mfgNoStoreHeaders({ Location: `${MFG_PREFIX}/admin?error=${code}` }),
    });
    // The password is the gate; the cookie is still signed with the session
    // key so one verifier checks staff and trainer cookies alike.
    const sessionSecret = mfgSecret(env);
    if (!secret || !sessionSecret) return fail("1");

    const now = Math.floor(Date.now() / 1000);
    const trainerNorm = mfgNameNorm(verifierName);
    const rateKey = mfgRateKey("trainer", request, trainerNorm);
    const lockRemaining = await mfgRateLockRemaining(env, rateKey, now);
    if (lockRemaining > 0) return mfgTooManyPage(lockRemaining);

    if (!mfgSafeEqual(password, secret)) {
      await mfgRateFail(env, rateKey, now);
      return fail("1");
    }
    const digest = await crypto.subtle.digest(
      "SHA-256",
      MFG_TEXT_ENCODER.encode(`trainer:${trainerNorm || "trainer"}`)
    );
    const trainerId = "trainer-" + Array.from(new Uint8Array(digest)).slice(0, 8)
      .map((byte) => byte.toString(16).padStart(2, "0")).join("");
    await mfgRateReset(env, rateKey);
    const session = await mfgSessionCookieValue(sessionSecret, trainerId, "trainer", "1", verifierName || "Trainer");
    return new Response(null, {
      status: 303,
      headers: mfgNoStoreHeaders({
        Location: `${MFG_PREFIX}/admin`,
        "Set-Cookie": mfgSessionCookie(session, MFG_MAX_AGE),
      }),
    });
  }

  if (method === "GET" && pathname === `${MFG_PREFIX}/admin`) {
    const session = await mfgReadSession(request, env);
    if (!session || session.isAdmin !== "1") {
      const errorCode = new URL(request.url).searchParams.get("error") ? "1" : "";
      return new Response(mfgAdminLoginPage(errorCode), {
        status: 200,
        headers: mfgNoStoreHeaders({ "Content-Type": "text/html; charset=utf-8" }),
      });
    }
    // Fetch the extensionless path: the asset layer 307s "/x.html" back to "/x".
    const page = await mfgFetchAsset(request, env, `${MFG_PREFIX}/admin`);
    const out = withSecurityHeaders(page);
    out.headers.set("X-Robots-Tag", NOINDEX_HEADER);
    out.headers.set("Cache-Control", "no-store");
    out.headers.set("X-Frame-Options", "DENY");
    out.headers.set("Content-Security-Policy", MFG_CSP);
    return out;
  }

  const adminApiPath = pathname.startsWith(`${MFG_PREFIX}/api/admin/`)
    ? pathname.slice(`${MFG_PREFIX}/api/admin/`.length)
    : "";
  if (adminApiPath) {
    const session = await mfgReadSession(request, env);
    if (!session || session.isAdmin !== "1") return mfgJson(401, { error: "locked" });
    const editorName = session.name || "Trainer";

    if (adminApiPath === "summary" && method === "GET") {
      return mfgJson(200, await mfgAdminSummary(env));
    }

    if (adminApiPath === "verify" && method === "POST") {
      const body = await mfgJsonBody(request);
      const staffId = body && typeof body.staffId === "string" ? body.staffId.slice(0, 80) : "";
      const verifierName = body && typeof body.verifierName === "string" ? body.verifierName.trim().slice(0, 80) : "";
      if (!staffId || !verifierName) return mfgJson(400, { error: "bad_request" });
      const now = Math.floor(Date.now() / 1000);
      const saved = await mfgDbRun(
        env,
        "UPDATE staff SET verified_by = ?1, verified_at = ?2 WHERE id = ?3",
        [verifierName, now, staffId]
      );
      return mfgJson(200, { ok: true, staffId, verifiedBy: verifierName, verifiedAt: now, persisted: saved });
    }

    if (adminApiPath === "export.csv" && method === "GET") {
      const summary = await mfgAdminSummary(env);
      const csv = mfgSummaryCsv(summary, MFG_CONFIG.displayName);
      return new Response("﻿" + csv, {
        status: 200,
        headers: mfgNoStoreHeaders({
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="caruso-training-audit-${summary.menuVersion}.csv"`,
        }),
      });
    }

    // ---------------------------------------------------------- menu editor
    if (adminApiPath === "menu" && method === "GET") {
      return mfgJson(200, await mfgAdminMenuPayload(env));
    }

    if (adminApiPath === "menu/save" && method === "POST") {
      if (!mfgDb(env)) return mfgJson(503, { error: "D1 database not bound" });
      const body = await mfgJsonBody(request);
      const itemType = body && typeof body.itemType === "string" ? body.itemType : "";
      const check = mfgValidateMenuItem(itemType, body && body.data);
      if (check.error) return mfgJson(400, { error: check.error });
      const now = Math.floor(Date.now() / 1000);
      const baselineNames = (itemType === "dish" ? MFG_DISHES : MFG_BEV).map((x) => x.name);
      let itemKey = body && typeof body.itemKey === "string" ? body.itemKey.slice(0, 160) : "";
      if (!itemKey.startsWith(`${itemType}:`)) itemKey = "";
      if (!itemKey) {
        itemKey = baselineNames.includes(check.item.name) && check.item.name
          ? `${itemType}:${check.item.name}`
          : `${itemType}:custom:${crypto.randomUUID()}`;
      }
      const isBaselineKey = !itemKey.includes(":custom:") &&
        baselineNames.includes(itemKey.slice(`${itemType}:`.length));

      // One active item per name: duplicates would split questions and make
      // every option ambiguous.
      let currentRows = [];
      try {
        const result = await env.MFG_DB.prepare("SELECT * FROM menu_overrides").all();
        currentRows = (result && result.results) || [];
      } catch { currentRows = []; }
      const others = mfgMenuEditorItems(itemType, itemType === "dish" ? MFG_DISHES : MFG_BEV, currentRows)
        .filter((item) => item.itemKey !== itemKey && !item.isDeleted);
      const nameKey = (value) => String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
      const wanted = nameKey(check.item.name);
      const clash = others.find((item) => nameKey(item.data.name) === wanted);
      if (clash) {
        return mfgJson(409, { error: `duplicate name: ${check.item.name}` });
      }

      const saved = await mfgDbRun(
        env,
        "INSERT INTO menu_overrides (item_key, item_type, action, payload_json, updated_by, updated_at) " +
          "VALUES (?1, ?2, 'upsert', ?3, ?4, ?5) " +
          "ON CONFLICT(item_key) DO UPDATE SET item_type = ?2, action = 'upsert', payload_json = ?3, updated_by = ?4, updated_at = ?5",
        [itemKey, itemType, JSON.stringify(check.item), editorName, now]
      );
      if (!saved) return mfgJson(500, { error: "could not save the override" });
      const requireReack = body.requireReack !== false;
      const summary = mfgMenuText(body.changeSummary, 300) ||
        (isBaselineKey ? `Updated ${check.item.name}` : `Added ${check.item.name}`);
      const menuVersion = requireReack ? await mfgNextMenuVersion(env) : await getCurrentMenuVersion(env);
      await mfgDbRun(
        env,
        "INSERT INTO menu_changelog (version, summary, item_name, require_reack, updated_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        [menuVersion, summary, check.item.name, requireReack ? 1 : 0, editorName, now]
      );
      return mfgJson(200, { ok: true, itemKey, menuVersion, requireReack });
    }

    if (adminApiPath === "menu/delete" && method === "POST") {
      if (!mfgDb(env)) return mfgJson(503, { error: "D1 database not bound" });
      const body = await mfgJsonBody(request);
      const itemKey = body && typeof body.itemKey === "string" ? body.itemKey.slice(0, 160) : "";
      const itemType = itemKey.startsWith("dish:") ? "dish" : (itemKey.startsWith("bev:") ? "bev" : "");
      if (!itemKey || !itemType) return mfgJson(400, { error: "itemKey must start with dish: or bev:" });
      const now = Math.floor(Date.now() / 1000);
      const isCustom = itemKey.includes(":custom:");
      const baseName = itemKey.slice(`${itemType}:`.length);

      // Keep a usable menu: never take a type below five active items.
      let currentRows = [];
      try {
        const result = await env.MFG_DB.prepare("SELECT * FROM menu_overrides").all();
        currentRows = (result && result.results) || [];
      } catch { currentRows = []; }
      const activeCount = mfgMenuEditorItems(itemType, itemType === "dish" ? MFG_DISHES : MFG_BEV, currentRows)
        .filter((item) => !item.isDeleted).length;
      if (activeCount - 1 < 5) {
        return mfgJson(400, {
          error: `cannot hide this item: the ${itemType} menu would drop below five active items`,
        });
      }

      let summary = "";
      if (isCustom) {
        const existing = await mfgDbFirst(env, "SELECT * FROM menu_overrides WHERE item_key = ?1", [itemKey]);
        const data = existing ? mfgParseJsonObject(existing.payload_json) : null;
        const name = (data && data.name) || "item";
        await mfgDbRun(env, "DELETE FROM menu_overrides WHERE item_key = ?1", [itemKey]);
        summary = `Deleted ${name}`;
      } else {
        const baselineNames = (itemType === "dish" ? MFG_DISHES : MFG_BEV).map((x) => x.name);
        if (!baselineNames.includes(baseName)) return mfgJson(404, { error: "baseline item not found" });
        await mfgDbRun(
          env,
          "INSERT INTO menu_overrides (item_key, item_type, action, payload_json, updated_by, updated_at) " +
            "VALUES (?1, ?2, 'delete', NULL, ?3, ?4) " +
            "ON CONFLICT(item_key) DO UPDATE SET item_type = ?2, action = 'delete', payload_json = NULL, updated_by = ?3, updated_at = ?4",
          [itemKey, itemType, editorName, now]
        );
        summary = mfgMenuText(body && body.changeSummary, 300) || `Hid ${baseName} (86)`;
      }
      const requireReack = !body || body.requireReack !== false;
      const menuVersion = requireReack ? await mfgNextMenuVersion(env) : await getCurrentMenuVersion(env);
      await mfgDbRun(
        env,
        "INSERT INTO menu_changelog (version, summary, item_name, require_reack, updated_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        [menuVersion, summary, isCustom ? summary.replace(/^Deleted /, "") : baseName, requireReack ? 1 : 0, editorName, now]
      );
      return mfgJson(200, { ok: true, itemKey, menuVersion, requireReack });
    }

    if (adminApiPath === "menu/revert" && method === "POST") {
      if (!mfgDb(env)) return mfgJson(503, { error: "D1 database not bound" });
      const body = await mfgJsonBody(request);
      const itemKey = body && typeof body.itemKey === "string" ? body.itemKey.slice(0, 160) : "";
      const itemType = itemKey.startsWith("dish:") ? "dish" : (itemKey.startsWith("bev:") ? "bev" : "");
      if (!itemKey || !itemType || itemKey.includes(":custom:")) {
        return mfgJson(400, { error: "revert needs a baseline itemKey" });
      }
      const name = itemKey.slice(`${itemType}:`.length);
      const now = Math.floor(Date.now() / 1000);
      await mfgDbRun(env, "DELETE FROM menu_overrides WHERE item_key = ?1", [itemKey]);
      const menuVersion = await getCurrentMenuVersion(env);
      await mfgDbRun(
        env,
        "INSERT INTO menu_changelog (version, summary, item_name, require_reack, updated_by, created_at) VALUES (?1, ?2, ?3, 0, ?4, ?5)",
        [menuVersion, `Reverted ${name} to deck baseline`, name, editorName, now]
      );
      return mfgJson(200, { ok: true, itemKey, menuVersion });
    }

    return mfgJson(404, { error: "not_found" });
  }

  // ------------------------------------------------------------------ staff API
  const apiPath = pathname.startsWith(`${MFG_PREFIX}/api/`)
    ? pathname.slice(`${MFG_PREFIX}/api/`.length)
    : "";
  if (pathname === `${MFG_PREFIX}/me` || apiPath) {
    const session = await mfgReadSession(request, env);
    if (!session) return mfgJson(401, { error: "locked" });

    if (pathname === `${MFG_PREFIX}/me` && method === "GET") {
      const row = await mfgStaffById(env, session.staffId);
      return mfgJson(200, {
        staffId: session.staffId,
        name: row ? String(row.name || "") : "",
        employeeId: row ? String(row.employee_id || "") : "",
        role: session.role,
        isAdmin: session.isAdmin === "1",
        acknowledgedVersion: row ? String(row.acknowledged_version || "") : "",
        menuVersion: await getCurrentMenuVersion(env),
        verifiedBy: row ? String(row.verified_by || "") : "",
        verifiedAt: row && row.verified_at ? row.verified_at : null,
      });
    }

    if (apiPath === "acknowledge" && method === "POST") {
      const now = Math.floor(Date.now() / 1000);
      const version = await getCurrentMenuVersion(env);
      const saved = await mfgDbRun(
        env,
        "UPDATE staff SET acknowledged_version = ?1, acknowledged_at = ?2, last_seen_at = ?3 WHERE id = ?4",
        [version, now, now, session.staffId]
      );
      return mfgJson(200, {
        ok: true,
        acknowledgedVersion: version,
        acknowledgedAt: now,
        persisted: saved,
      });
    }

    if (apiPath === "attempt" && method === "POST") {
      const body = await mfgJsonBody(request);
      const questionId = body && typeof body.questionId === "string" ? body.questionId.slice(0, 160) : "";
      if (!questionId) return mfgJson(400, { error: "bad_request" });
      const now = Math.floor(Date.now() / 1000);
      const text = (value, max) => (typeof value === "string" ? value.slice(0, max) : "");
      const version = await getCurrentMenuVersion(env);
      const logged = await mfgDbRun(
        env,
        "INSERT INTO attempts (staff_id, question_id, kind, section, dish_name, is_allergen, is_correct, chosen_text, menu_version, created_at) " +
          "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        [
          session.staffId,
          questionId,
          text(body.kind, 40) || "unknown",
          text(body.section, 60) || null,
          text(body.dishName, 120) || null,
          body.isAllergen ? 1 : 0,
          body.isCorrect ? 1 : 0,
          text(body.chosenText, 240),
          version,
          now,
        ]
      );
      await mfgDbRun(env, "UPDATE staff SET last_seen_at = ?1 WHERE id = ?2", [now, session.staffId]);
      return mfgJson(200, { ok: true, logged });
    }

    if (apiPath === "exam/start" && method === "POST") {
      const secret = mfgSecret(env);
      if (!secret) return mfgJson(500, { error: "session secret not set" });
      const body = await mfgJsonBody(request);
      const role = MFG_ROLES.includes(body.role) ? body.role : session.role;
      const minutes = mfgClampInt(body.minutes, 5, 60);
      const incoming = body && Array.isArray(body.questions) ? body.questions : [];
      if (!incoming.length || incoming.length > 100) return mfgJson(400, { error: "bad_questions" });
      const ids = new Set();
      const questions = [];
      for (const raw of incoming) {
        if (!raw || typeof raw !== "object") return mfgJson(400, { error: "bad_questions" });
        const id = typeof raw.id === "string" ? raw.id.slice(0, 160) : "";
        const correctText = typeof raw.correctText === "string" ? raw.correctText.slice(0, 240) : "";
        const kind = typeof raw.kind === "string" ? raw.kind.slice(0, 40) : "unknown";
        if (!id || !correctText || ids.has(id)) return mfgJson(400, { error: "bad_questions" });
        ids.add(id);
        questions.push({ id, correctText, kind, isAllergen: raw.isAllergen === true });
      }
      const now = Math.floor(Date.now() / 1000);
      const payload = {
        runId: crypto.randomUUID(),
        bankVersion: await getCurrentMenuVersion(env),
        role,
        issuedAt: now,
        expiresAt: now + minutes * 60 + 120,
        questions,
      };
      const token = await mfgIssueExamToken(secret, payload);
      return mfgJson(200, {
        token,
        runId: payload.runId,
        bankVersion: payload.bankVersion,
        expiresAt: payload.expiresAt,
        questionCount: questions.length,
      });
    }

    if (apiPath === "exam" && method === "POST") {
      const secret = mfgSecret(env);
      if (!secret) return mfgJson(500, { error: "session secret not set" });
      const body = await mfgJsonBody(request);
      const attestationName = body && typeof body.attestationName === "string"
        ? body.attestationName.trim().slice(0, 120)
        : "";
      if (!attestationName) return mfgJson(400, { error: "attestation" });
      const payload = await mfgVerifyExamToken(secret, body && body.token);
      if (!payload) return mfgJson(400, { error: "invalid exam token" });
      if (String(payload.staffId || "") && payload.staffId !== session.staffId) {
        return mfgJson(403, { error: "exam token belongs to another staff member" });
      }
      const answers = body && body.answers && typeof body.answers === "object" ? body.answers : {};
      let correct = 0;
      let allergenTotal = 0;
      let allergenCorrect = 0;
      const groups = {};
      payload.questions.forEach((question) => {
        const chosen = typeof answers[question.id] === "string" ? answers[question.id] : "";
        const right = chosen === question.correctText;
        if (right) correct += 1;
        if (question.isAllergen) {
          allergenTotal += 1;
          if (right) allergenCorrect += 1;
        }
        const group = mfgKindGroup(question.kind);
        if (!groups[group]) groups[group] = { correct: 0, total: 0 };
        groups[group].total += 1;
        if (right) groups[group].correct += 1;
      });
      const total = payload.questions.length;
      const durationSec = mfgClampInt(body.durationSec, 0, 4 * 3600);
      const role = MFG_ROLES.includes(payload.role) ? payload.role : session.role;
      const version = String(payload.bankVersion || "") || await getCurrentMenuVersion(env);
      const verdict = mfgExamVerdict(correct, total, allergenCorrect, allergenTotal);
      const now = Math.floor(Date.now() / 1000);
      const id = crypto.randomUUID();
      const saved = await mfgDbRun(
        env,
        "INSERT INTO exam_runs (id, staff_id, role, menu_version, total_questions, correct_count, allergen_total, allergen_correct, passed, duration_sec, attestation_name, attested_at, breakdown_json, created_at) " +
          "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
        [
          id,
          session.staffId,
          role,
          version,
          total,
          correct,
          allergenTotal,
          allergenCorrect,
          verdict.passed ? 1 : 0,
          durationSec,
          attestationName,
          now,
          JSON.stringify(groups).slice(0, 20000),
          now,
        ]
      );
      return mfgJson(200, {
        id,
        staffId: session.staffId,
        role,
        menuVersion: version,
        totalQuestions: total,
        correctCount: correct,
        allergenTotal,
        allergenCorrect,
        passed: verdict.passed,
        overallPct: verdict.overallPct,
        allergenPct: verdict.allergenPct,
        durationSec,
        attestationName,
        attestedAt: now,
        breakdown: groups,
        serverGraded: true,
        persisted: saved,
      });
    }

    if (apiPath === "my-exams" && method === "GET") {
      const db = mfgDb(env);
      if (!db) return mfgJson(200, { exams: [] });
      try {
        const rows = await db
          .prepare("SELECT * FROM exam_runs WHERE staff_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 50")
          .bind(session.staffId)
          .all();
        return mfgJson(200, { exams: (rows && rows.results) || [] });
      } catch {
        return mfgJson(200, { exams: [] });
      }
    }

    return mfgJson(405, { error: "method_not_allowed" });
  }

  if (method === "GET" && wantsJson) {
    if (!(await mfgIsAuthed(request, env))) {
      return new Response(JSON.stringify({ error: "locked" }), {
        status: 401,
        headers: mfgNoStoreHeaders({
          "Content-Type": "application/json; charset=utf-8",
        }),
      });
    }
    const live = await getLiveMenuData(env);
    const payload = {
      config: live.config,
      sections: live.sections,
      allergens: live.allergens,
      steps: MFG_STEPS,
      dishes: live.dishes,
      bev: live.bev,
      bevSections: live.bevSections,
      changelog: live.changelog,
      wineSheet: live.wineSheet || MFG_WINE_SHEET,
    };
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: mfgNoStoreHeaders({
        "Content-Type": "application/json; charset=utf-8",
      }),
    });
  }

  if (method === "GET" && pathname === MFG_PREFIX) {
    if (await mfgIsAuthed(request, env)) {
      // The asset path needs the trailing slash: assets 307s "/dir/index.html".
      const page = await mfgFetchAsset(request, env, `${MFG_PREFIX}/`);
      const out = withSecurityHeaders(page);
      out.headers.set("X-Robots-Tag", NOINDEX_HEADER);
      out.headers.set("Cache-Control", "no-store");
      out.headers.set("X-Frame-Options", "DENY");
      out.headers.set("Content-Security-Policy", MFG_CSP);
      return out;
    }
    const errorCode = new URL(request.url).searchParams.get("error") || "";
    return new Response(mfgLoginPage(errorCode), {
      status: 200,
      headers: mfgNoStoreHeaders({ "Content-Type": "text/html; charset=utf-8" }),
    });
  }

  // Any other /mfg/* path: hidden behind the gate too.
  if (!(await mfgIsAuthed(request, env))) {
    return new Response("Not Found", {
      status: 404,
      headers: mfgNoStoreHeaders({ "Content-Type": "text/plain; charset=utf-8" }),
    });
  }

  // The dashboard shell itself is admin-only; a staff cookie gets nothing.
  if (pathname === `${MFG_PREFIX}/admin.html` || pathname === `${MFG_PREFIX}/admin/`) {
    const session = await mfgReadSession(request, env);
    if (!session || session.isAdmin !== "1") {
      return new Response("Not Found", {
        status: 404,
        headers: mfgNoStoreHeaders({ "Content-Type": "text/plain; charset=utf-8" }),
      });
    }
  }

  const asset = await mfgFetchAsset(request, env, new URL(request.url).pathname);
  const out = withSecurityHeaders(asset);
  out.headers.set("X-Robots-Tag", NOINDEX_HEADER);
  out.headers.set("Cache-Control", "no-store");
  out.headers.set("X-Frame-Options", "DENY");
  return out;
}

function withSecurityHeaders(response) {
  const out = new Response(response.body, response);
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    out.headers.set(key, value);
  }
  return out;
}

// The archive endpoint carries post tags. It rate-limits shared egress, so a
// feed fallback is kept: five recent posts, no tags, same title/slug fields.
async function fetchArchivePosts() {
  const upstream = await fetch(
    "https://outlierweekly.substack.com/api/v1/archive?sort=new&limit=12",
    {
      headers: { "User-Agent": "OutlierWeeklyHub/1.0 (+https://outlierweekly.com/)" },
      cf: { cacheTtl: 60, cacheEverything: true },
    }
  );
  if (!upstream.ok) throw new Error(`archive ${upstream.status}`);
  const data = await upstream.json();
  const posts = (Array.isArray(data && data.posts) ? data.posts : [])
    .filter((post) => post && post.title && post.canonical_url)
    .slice(0, 12)
    .map((post) => {
      const url = aliasedPostUrl(post.canonical_url);
      return {
        title: String(post.title),
        url,
        date: String(post.post_date || ""),
        slug: url.split("/p/")[1] || String(post.slug || ""),
        tags: Array.isArray(post.postTags)
          ? post.postTags.map((tag) => String((tag && tag.slug) || "")).filter(Boolean)
          : [],
      };
    });
  if (!posts.length) throw new Error("empty archive");
  return posts;
}

async function fetchFeedPosts() {
  const upstream = await fetch("https://outlierweekly.substack.com/feed", {
    headers: { "User-Agent": "OutlierWeeklyHub/1.0 (+https://outlierweekly.com/)" },
    cf: { cacheTtl: 60, cacheEverything: true },
  });
  if (!upstream.ok) throw new Error(`feed ${upstream.status}`);
  const xml = await upstream.text();
  const clean = (value) => String(value)
    .replace(/^<!\[CDATA\[/, "")
    .replace(/\]\]>$/, "")
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .trim();
  const posts = Array.from(xml.matchAll(/<item>([\s\S]*?)<\/item>/g))
    .slice(0, 12)
    .map((match) => {
      const block = match[1];
      const pick = (tag) => {
        const found = block.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
        return found ? clean(found[1]) : "";
      };
      const url = aliasedPostUrl(pick("link"));
      const parsed = pick("pubDate") ? new Date(pick("pubDate")) : null;
      return {
        title: pick("title"),
        url,
        date: parsed && !isNaN(parsed.getTime()) ? parsed.toISOString() : "",
        slug: url.split("/p/")[1] || "",
        tags: [],
      };
    })
    .filter((post) => post.title && post.url);
  if (!posts.length) throw new Error("empty feed");
  return posts;
}

// A 60-second cache means a 09:00 post can appear by 09:01 without a deploy.
// The list is returned whole so the page can fill every gap since the static build.
async function handleLatest() {
  const empty = { posts: [] };
  try {
    let posts;
    try {
      posts = await fetchArchivePosts();
    } catch {
      posts = await fetchFeedPosts();
    }
    const payload = { posts, ...posts[0] };
    return new Response(JSON.stringify(payload), {
      headers: {
        ...SECURITY_HEADERS,
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=60, s-maxage=60",
        "X-Robots-Tag": NOINDEX_HEADER,
      },
    });
  } catch {
    return new Response(JSON.stringify(empty), {
      status: 200,
      headers: {
        ...SECURITY_HEADERS,
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Robots-Tag": NOINDEX_HEADER,
      },
    });
  }
}

// Public editorial routes eligible for Markdown negotiation. Gated routes are
// never listed here, and the MFG/unlisted handlers run before this check.
const PUBLIC_MARKDOWN_PATHS = new Set([
  "/flavor-origins",
  "/spcx-anthropic",
  "/anthropic-ipo",
  "/collectibles",
  "/atlas",
  "/swarmer",
  "/rearmament",
  "/voyager",
  "/parlay",
  "/tanbreez",
  "/tungsten",
  "/about",
  "/methodology",
]);

function wantsMarkdown(request) {
  const accept = request.headers.get("Accept") || "";
  return accept.toLowerCase().includes("text/markdown");
}

// Public editorial HTML only. Gated routes return before the asset branch, so
// they never receive this policy; the path list is a second guard.
const PUBLIC_CSP_PATHS = new Set([
  "/",
  "/about",
  "/methodology",
  "/flavor-origins",
  "/spcx-anthropic",
  "/anthropic-ipo",
  "/collectibles",
  "/atlas",
  "/swarmer",
  "/rearmament",
  "/voyager",
  "/parlay",
  "/tanbreez",
  "/tungsten",
  "/atto",
  "/guruwatcher",
]);

const PUBLIC_CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "frame-src 'none'",
  "form-action 'self'",
  "script-src 'self' https://static.cloudflareinsights.com",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self' https://cloudflareinsights.com https://fonts.googleapis.com https://fonts.gstatic.com",
  "media-src 'self'",
  "manifest-src 'self'",
  "worker-src 'none'",
].join("; ");

function htmlToMarkdown(html, canonicalUrl) {
  const mainMatch =
    html.match(/<main[^>]*>([\s\S]*?)<\/main>/i) ||
    html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  let text = mainMatch ? mainMatch[1] : html;
  text = text
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<nav[\s\S]*?<\/nav>/gi, "")
    .replace(/<header[\s\S]*?<\/header>/gi, "")
    .replace(/<footer[\s\S]*?<\/footer>/gi, "")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, "");
  text = text
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, (_, inner) => `\n# ${inner.trim()}\n`)
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, (_, inner) => `\n## ${inner.trim()}\n`)
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, (_, inner) => `\n### ${inner.trim()}\n`)
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, inner) => `- ${inner.trim()}\n`)
    .replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, (_, inner) => `${inner.trim()}\n\n`)
    .replace(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, label) => `[${label.trim()}](${href})`)
    .replace(/<(strong|b)[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, inner) => `**${inner.trim()}**`)
    .replace(/<(em|i)[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, inner) => `_${inner.trim()}_`)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/^[ \t]+/gm, "");
  text = text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\n\n- /g, "\n- ")
    .trim();
  return `${text}\n\nSource: ${canonicalUrl}\n`;
}

async function handleMarkdown(request, env, pathname) {
  const assetUrl = new URL(request.url);
  assetUrl.pathname = `${pathname}/`;
  const htmlRes = await env.ASSETS.fetch(new Request(assetUrl, request));
  if (!htmlRes.ok) return null;
  const html = await htmlRes.text();
  const canonicalUrl = `https://${APEX_HOST}${pathname}/`;
  return new Response(htmlToMarkdown(html, canonicalUrl), {
    status: 200,
    headers: {
      ...SECURITY_HEADERS,
      "Content-Type": "text/markdown; charset=utf-8",
      "Vary": "Accept",
      "Cache-Control": "public, max-age=300",
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { hostname } = url;
    const rawPath = url.pathname;

    // Percent-encoded and repeated-slash paths must not slip past the router.
    // Decode once, reject malformed encodings, then route on the normal form.
    if (!isWellFormedPath(rawPath)) {
      return new Response("Bad Request", {
        status: 400,
        headers: mfgNoStoreHeaders({ "Content-Type": "text/plain; charset=utf-8" }),
      });
    }
    const pathname = normalizePath(decodeURIComponent(rawPath));

    // Always land on HTTPS before any other hop (zone Always Use HTTPS
    // should also be on; this is belt-and-suspenders).
    if (url.protocol === "http:") {
      url.protocol = "https:";
      return Response.redirect(url.toString(), 301);
    }

    // www is not canonical: 301 to the apex, same path + query.
    if (hostname === WWW_HOST) {
      return Response.redirect(
        `https://${APEX_HOST}${pathname}${url.search}`,
        301
      );
    }

    // Publication surfaces keep living on Substack: 301, same path + query.
    if (isSubstackPath(pathname)) {
      return Response.redirect(`${SUBSTACK_BASE}${pathname}${url.search}`, 301);
    }

    // Retired hubs: LP bot / harness → home. CXW/GEO slot became SPCX/Anthropic.
    const retired = pathname;
    if (
      retired === "/prediction-market-lp-bot" ||
      retired === "/agent-harness"
    ) {
      return Response.redirect(`https://${APEX_HOST}/${url.search}`, 301);
    }
    if (retired === "/cxw-geo") {
      return Response.redirect(
        `https://${APEX_HOST}/spcx-anthropic/${url.search}`,
        301
      );
    }

    // The PWA icon moved out of the auth gate when the manifest did.
    if (pathname === `${MFG_PREFIX}/icon.svg`) {
      return Response.redirect(`https://${APEX_HOST}${MFG_PREFIX}-icon.svg${url.search}`, 301);
    }

    // Password-gated training exam. The gate runs before the assets binding
    // for every /mfg path, so the payload never leaves the worker unauthenticated.
    if (isMfgPath(pathname)) {
      return handleMfg(request, env);
    }

    // Unlisted app: serve /motek directly, without a trailing-slash hop, and
    // stamp noindex on the response as well as in the document head.
    // The asset path needs the trailing slash: assets 307s "/dir/index.html".
    if (isUnlistedPath(pathname)) {
      // Only the bare page path is rewritten to its directory. Sub-assets such
      // as /boathouse/boathouse-data.js must reach the assets binding as-is,
      // otherwise they resolve to /boathouse/<file>/ and 404.
      const isPage = UNLISTED_PREFIXES.includes(pathname);
      const assetUrl = new URL(request.url);
      if (isPage) assetUrl.pathname = `${pathname}/`;
      const unlisted = await env.ASSETS.fetch(
        isPage ? new Request(assetUrl, request) : request
      );
      const out = withSecurityHeaders(unlisted);
      out.headers.set("X-Robots-Tag", NOINDEX_HEADER);
      return out;
    }

    // Live latest letter: read the Substack archive API at the edge so the
    // homepage reflects a scheduled post within a minute, with no deploy.
    if (request.method === "GET" && pathname === "/api/latest") {
      return handleLatest();
    }

    // Markdown negotiation for public editorial routes only. Gated and unlisted
    // routes were handled above, and nothing is served outside this allowlist.
    if (request.method === "GET" && PUBLIC_MARKDOWN_PATHS.has(pathname) && wantsMarkdown(request)) {
      const markdown = await handleMarkdown(request, env, pathname);
      if (markdown) return markdown;
    }

    // Everything else: serve owned static assets. Unknown paths use
    // public/404.html via assets.not_found_handling = "404-page".
    // Headers are set here because run_worker_first skips public/_headers.
    const assetResponse = await env.ASSETS.fetch(request);
    const out = withSecurityHeaders(assetResponse);
    if (PUBLIC_MARKDOWN_PATHS.has(pathname)) {
      out.headers.set("Vary", "Accept");
    }
    if (
      PUBLIC_CSP_PATHS.has(pathname) &&
      (out.headers.get("Content-Type") || "").includes("text/html")
    ) {
      out.headers.set("Content-Security-Policy", PUBLIC_CSP);
    }
    return out;
  },
};
