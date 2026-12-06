// Staff auth, session signing and exam-gate tests for /mfg.
// Run: node tests/mfg-auth.test.mjs
// A tiny in-memory D1 stub stands in for env.MFG_DB.

import worker, { mfgExamVerdict } from "../src/index.js";
import { MFG_CONFIG } from "../src/mfg-data.js";

// Assertions follow the shipped menu version, so a deck bump does not break them.
const CURRENT = MFG_CONFIG.updated;

const SECRET = "test-password";
const PAGE = "<!DOCTYPE html><title>app</title><body>APP SHELL</body>";
const assets = {
  fetch: async () => new Response(PAGE, { status: 200, headers: { "Content-Type": "text/html" } }),
};

// --- tiny D1 stub ----------------------------------------------------------
function makeDb(staffRows, examRows = []) {
  const rateRows = new Map();
  return {
    prepare(sql) {
      const stmt = {
        args: [],
        bind(...args) { stmt.args = args; return stmt; },
        async first() {
          if (/FROM staff\s+WHERE name_norm/i.test(sql)) {
            return staffRows.find((r) => r.name_norm === stmt.args[0]) || null;
          }
          if (/FROM staff\s+WHERE id/i.test(sql)) {
            return staffRows.find((r) => r.id === stmt.args[0]) || null;
          }
          if (/FROM login_attempts\s+WHERE key/i.test(sql)) {
            return rateRows.get(stmt.args[0]) || null;
          }
          return null;
        },
        async run() {
          if (/^INSERT INTO staff/i.test(sql)) {
            const [id, name, nameNorm, employeeId, pinHash, role, created, seen] = stmt.args;
            staffRows.push({
              id, name, name_norm: nameNorm, employee_id: employeeId, pin_hash: pinHash, role,
              acknowledged_version: "", acknowledged_at: null, verified_by: "", verified_at: null,
              created_at: created, last_seen_at: seen,
            });
          }
          if (/^UPDATE staff SET role[\s\S]*pin_hash/i.test(sql)) {
            const row = staffRows.find((r) => r.id === stmt.args[4]);
            if (row) { row.role = stmt.args[0]; row.employee_id = stmt.args[1]; row.last_seen_at = stmt.args[2]; row.pin_hash = stmt.args[3]; }
          } else if (/^UPDATE staff SET role/i.test(sql)) {
            const row = staffRows.find((r) => r.id === stmt.args[3]);
            if (row) { row.role = stmt.args[0]; row.employee_id = stmt.args[1]; row.last_seen_at = stmt.args[2]; }
          }
          if (/^UPDATE staff SET acknowledged_version/i.test(sql)) {
            const row = staffRows.find((r) => r.id === stmt.args[3]);
            if (row) { row.acknowledged_version = stmt.args[0]; row.acknowledged_at = stmt.args[1]; }
          }
          if (/^INSERT INTO login_attempts/i.test(sql)) {
            const [key, failures, first, lockedUntil, updated] = stmt.args;
            rateRows.set(key, { key, failures, first_at: first, locked_until: lockedUntil, updated_at: updated });
          }
          if (/^DELETE FROM login_attempts/i.test(sql)) {
            rateRows.delete(stmt.args[0]);
          }
          if (/^INSERT INTO exam_runs/i.test(sql)) {
            const [id, staffId, role, menuVersion, total, correct, aTotal, aCorrect, passed,
              duration, attestation, attestedAt, breakdown, created] = stmt.args;
            examRows.push({
              id, staff_id: staffId, role, menu_version: menuVersion, total_questions: total,
              correct_count: correct, allergen_total: aTotal, allergen_correct: aCorrect,
              passed, duration_sec: duration, attestation_name: attestation, attested_at: attestedAt,
              breakdown_json: breakdown, created_at: created,
            });
          }
          return { success: true };
        },
        async all() {
          if (/FROM staff\s+WHERE name_norm/i.test(sql)) {
            return { results: staffRows.filter((r) => r.name_norm === stmt.args[0]) };
          }
          if (/FROM login_attempts/i.test(sql)) return { results: [...rateRows.values()] };
          if (/FROM exam_runs/i.test(sql)) {
            return { results: examRows.filter((r) => r.staff_id === stmt.args[0]).slice().reverse() };
          }
          return { results: [] };
        },
      };
      return stmt;
    },
  };
}

async function hmacHex(secret, message) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
const pinHashFor = (nameNorm, pin) => hmacHex(SECRET, `pin:${nameNorm}:${pin}`);

const staffRows = [
  {
    id: "staff-1", name: "Ana Ruiz", name_norm: "ana ruiz", employee_id: "", pin_hash: await pinHashFor("ana ruiz", "4821"),
    role: "runner", acknowledged_version: "", acknowledged_at: null, verified_by: "", verified_at: null,
    created_at: 1, last_seen_at: 1,
  },
];
const examRows = [];
const env = { ASSETS: assets, MFG_QUIZ_PASSWORD: SECRET, MFG_DB: makeDb(staffRows, examRows) };
const call = (path, init = {}, e = env) =>
  worker.fetch(new Request("https://outlierweekly.com" + path, init), e);
const loginBody = (over = {}) => new URLSearchParams({
  password: SECRET, name: "Ana Ruiz", pin: "4821", role: "runner", ...over,
});
const login = (over = {}, e = env) => call("/mfg/login", {
  method: "POST",
  headers: { Origin: "https://outlierweekly.com" },
  body: loginBody(over),
}, e);

let fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) console.log("PASS", name);
  else { fail += 1; console.log("FAIL", name, extra); }
};

// --- 1. Session cookie shape and signing -----------------------------------
const good = await login();
const setCookie = good.headers.get("Set-Cookie") || "";
const cookie = setCookie.split(";")[0];
const value = cookie.replace("mfg_session=", "");
const parts = value.split(".");
ok("login redirects with 303", good.status === 303, good.status);
ok("cookie has id.role.admin.expiry.signature", parts.length === 5, parts.length);
ok("cookie carries the staff id", parts[0] === "staff-1", parts[0]);
ok("cookie carries the role", parts[1] === "runner", parts[1]);
ok("cookie marks the session as non-admin", parts[2] === "0", parts[2]);
const expectedSig = await hmacHex(SECRET, `mfg-session-v2:${parts.slice(0, 4).join(".")}`);
ok("signature is HMAC-SHA256 over the payload", parts[4] === expectedSig);
ok("cookie is HttpOnly, Secure, SameSite=Lax, Path=/mfg",
  /HttpOnly/.test(setCookie) && /Secure/.test(setCookie) && /SameSite=Lax/.test(setCookie) && /Path=\/mfg/.test(setCookie));

const me = await call("/mfg/me", { headers: { Cookie: cookie } });
const meBody = await me.json();
ok("GET /mfg/me returns 200 with the signed cookie", me.status === 200, me.status);
ok("/mfg/me returns the staff name and role", meBody.name === "Ana Ruiz" && meBody.role === "runner", JSON.stringify(meBody));
ok("/mfg/me reports the menu version", meBody.menuVersion === CURRENT, meBody.menuVersion);

// --- 2. Tamper rejection ----------------------------------------------------
const tamperedRole = [parts[0], "captain", parts[2], parts[3], parts[4]].join(".");
const tamperedSig = [parts[0], parts[1], parts[2], parts[3], parts[4].replace(/^./, parts[4][0] === "a" ? "b" : "a")].join(".");
const upgraded = [parts[0], parts[1], "1", parts[3], parts[4]].join(".");
for (const [label, bad] of [["role edit", tamperedRole], ["signature edit", tamperedSig], ["admin flag edit", upgraded]]) {
  const res = await call("/mfg/me", { headers: { Cookie: `mfg_session=${bad}` } });
  ok(`tampered cookie is rejected (${label})`, res.status === 401, res.status);
}
const legacy = await call("/mfg/me", { headers: { Cookie: "mfg_session=1999999999.deadbeef" } });
ok("old two-part cookie format is rejected", legacy.status === 401, legacy.status);

// --- 3. PIN mismatch --------------------------------------------------------
const wrongPin = await login({ pin: "0000" });
ok("wrong PIN redirects to /mfg?error=pin", wrongPin.status === 303 &&
  wrongPin.headers.get("Location") === "/mfg?error=pin", wrongPin.headers.get("Location"));
ok("wrong PIN issues no cookie", !wrongPin.headers.get("Set-Cookie"));
const wrongPassword = await login({ password: "nope" });
ok("wrong team password redirects to /mfg?error=1", wrongPassword.headers.get("Location") === "/mfg?error=1");
ok("wrong team password issues no cookie", !wrongPassword.headers.get("Set-Cookie"));
const noName = await login({ name: "   " });
ok("missing name redirects to /mfg?error=fields", noName.headers.get("Location") === "/mfg?error=fields");
const badPinFormat = await login({ pin: "12" });
ok("short PIN redirects to /mfg?error=fields", badPinFormat.headers.get("Location") === "/mfg?error=fields");

// --- 4. First-time staff are created; role updates on return ---------------
const newHire = await login({ name: "Marco Bellini", pin: "7391", role: "host", employee_id: "E-77" });
ok("new staff login succeeds", newHire.status === 303 && newHire.headers.get("Location") === "/mfg");
const created = staffRows.find((r) => r.name_norm === "marco bellini");
ok("new staff row is inserted with a hashed PIN", !!created && created.pin_hash === await pinHashFor("marco bellini", "7391"));
ok("new staff row keeps the role and employee id", created.role === "host" && created.employee_id === "E-77");
await login({ role: "bartender" });
const ana = staffRows.find((r) => r.id === "staff-1");
ok("returning staff can change role", ana.role === "bartender", ana.role);
ok("returning staff PIN hash is unchanged", ana.pin_hash === await pinHashFor("ana ruiz", "4821"));

// --- 5. Exam pass gate -----------------------------------------------------
const v95Missed = mfgExamVerdict(19, 20, 4, 5);
ok("95% overall with a missed allergen fails", v95Missed.passed === false, JSON.stringify(v95Missed));
const v90Clean = mfgExamVerdict(27, 30, 5, 5);
ok("90% overall with 100% allergens passes", v90Clean.passed === true, JSON.stringify(v90Clean));
const v89Clean = mfgExamVerdict(26, 30, 5, 5);
ok("below 90% fails even with clean allergens", v89Clean.passed === false);
ok("90% boundary is exact integer math", mfgExamVerdict(9, 10, 1, 1).passed === true);

// --- 6. Signed exam tokens and server grading ------------------------------
const examInit = (body) => ({
  method: "POST",
  headers: { Origin: "https://outlierweekly.com", Cookie: cookie, "Content-Type": "application/json" },
  body,
});
const EXAM_QUESTIONS = [
  { id: "q1", correctText: "Caesar Salad", kind: "contains", isAllergen: true },
  { id: "q2", correctText: "Dairy", kind: "ingredient", isAllergen: false },
  { id: "q3", correctText: "Explain the menu", kind: "member", isAllergen: false },
];
const startRes = await call("/mfg/api/exam/start", examInit(JSON.stringify({
  role: "runner", minutes: 15, questions: EXAM_QUESTIONS,
})));
const startBody = await startRes.json();
ok("exam start issues a signed token", startRes.status === 200 && typeof startBody.token === "string",
  JSON.stringify(startBody).slice(0, 120));
ok("exam token binds the menu version", startBody.bankVersion === CURRENT, startBody.bankVersion);

const dupStart = await call("/mfg/api/exam/start", examInit(JSON.stringify({
  role: "runner", minutes: 15, questions: [EXAM_QUESTIONS[0], EXAM_QUESTIONS[0]],
})));
ok("duplicate question ids are rejected", dupStart.status === 400, dupStart.status);

const noAttest = await call("/mfg/api/exam", examInit(JSON.stringify({
  token: startBody.token, answers: {}, attestationName: "  ",
})));
ok("exam without an attestation name is 400", noAttest.status === 400, noAttest.status);

const noToken = await call("/mfg/api/exam", examInit(JSON.stringify({
  answers: {}, attestationName: "Ana Ruiz",
})));
ok("exam without a token is 400", noToken.status === 400, noToken.status);

// All correct: server grades 100% and certifies.
const passSubmit = await call("/mfg/api/exam", examInit(JSON.stringify({
  token: startBody.token,
  answers: { q1: "Caesar Salad", q2: "Dairy", q3: "Explain the menu" },
  attestationName: "Ana Ruiz",
  durationSec: 600,
  correctCount: 999, totalQuestions: 999, allergenCorrect: 999,
})));
const passBody = await passSubmit.json();
ok("server grades all-correct answers as 100%", passBody.correctCount === 3 && passBody.overallPct === 100,
  JSON.stringify(passBody));
ok("client-supplied totals are ignored", passBody.totalQuestions === 3, passBody.totalQuestions);
ok("server marks the receipt as graded", passBody.serverGraded === true);
ok("all-correct run certifies", passBody.passed === true);
ok("exam row records the token menu version", examRows[0].menu_version === CURRENT);

// One wrong answer with a forged passing score still fails.
const failStart = await call("/mfg/api/exam/start", examInit(JSON.stringify({
  role: "runner", minutes: 15, questions: EXAM_QUESTIONS,
})));
const failBodyJson = await failStart.json();
const failSubmit = await call("/mfg/api/exam", examInit(JSON.stringify({
  token: failBodyJson.token,
  answers: { q1: "Gluten", q2: "Dairy", q3: "Explain the menu" },
  attestationName: "Ana Ruiz",
  correctCount: 3, allergenCorrect: 1,
})));
const failBody = await failSubmit.json();
ok("a wrong allergen answer fails despite a forged score", failBody.passed === false &&
  failBody.correctCount === 2 && failBody.allergenPct === 0, JSON.stringify(failBody));
ok("failed run is still stored for audit", examRows[1].passed === 0);

// An expired token is refused.
const pastPayload = Buffer.from(JSON.stringify({
  runId: "expired", bankVersion: CURRENT, role: "runner",
  issuedAt: 1, expiresAt: 2, questions: EXAM_QUESTIONS,
})).toString("base64url");
const expiredSig = await hmacHex(SECRET, `exam-token-v1:${pastPayload}`);
const expired = await call("/mfg/api/exam", examInit(JSON.stringify({
  token: `${pastPayload}.${expiredSig}`,
  answers: {}, attestationName: "Ana Ruiz",
})));
ok("an expired exam token is rejected", expired.status === 400, expired.status);

// A token signed with another key is refused.
const forgedToken = `${pastPayload}.${"0".repeat(64)}`;
const forged = await call("/mfg/api/exam", examInit(JSON.stringify({
  token: forgedToken, answers: {}, attestationName: "Ana Ruiz",
})));
ok("a tampered exam token is rejected", forged.status === 400, forged.status);

const mine = await call("/mfg/api/my-exams", { headers: { Cookie: cookie } });
const mineBody = await mine.json();
ok("my-exams returns both runs newest first", mineBody.exams.length === 2 &&
  mineBody.exams[0].id === failBody.id && mineBody.exams[1].id === passBody.id, mineBody.exams.length);
const otherStaff = await call("/mfg/api/my-exams", { headers: { Cookie: "mfg_session=bogus" } });
ok("my-exams needs a valid session", otherStaff.status === 401);

// --- 7. Attempt logging and acknowledgement --------------------------------
const attempt = await call("/mfg/api/attempt", examInit(JSON.stringify({
  questionId: "contains:Caesar Salad:Dairy", kind: "contains", section: "Insalata",
  dishName: "Caesar Salad", isAllergen: true, isCorrect: false, chosenText: "Gluten",
})));
const attemptBody = await attempt.json();
ok("attempt is logged when D1 is bound", attempt.status === 200 && attemptBody.logged === true, JSON.stringify(attemptBody));
const ack = await call("/mfg/api/acknowledge", examInit("{}"));
const ackBody = await ack.json();
ok("acknowledge records the current menu version", ack.status === 200 && ackBody.acknowledgedVersion === CURRENT);
ok("acknowledge writes the version to the staff row", staffRows.find((r) => r.id === "staff-1").acknowledged_version === CURRENT);

// --- 8. localStorage-only mode (no D1 binding) -----------------------------
const noDb = { ASSETS: assets, MFG_QUIZ_PASSWORD: SECRET };
const localLogin = await login({}, noDb);
const localCookie = ((localLogin.headers.get("Set-Cookie") || "").split(";")[0]);
ok("login works without D1 and issues a lib-local id", localLogin.status === 303 && localCookie.includes("local-"), localCookie);
const localMe = await call("/mfg/me", { headers: { Cookie: localCookie } }, noDb);
ok("me works without D1", localMe.status === 200, localMe.status);
const localStart = await call("/mfg/api/exam/start", {
  method: "POST",
  headers: { Origin: "https://outlierweekly.com", Cookie: localCookie, "Content-Type": "application/json" },
  body: JSON.stringify({ role: "runner", minutes: 15, questions: EXAM_QUESTIONS }),
}, noDb);
const localStartBody = await localStart.json();
const localExam = await call("/mfg/api/exam", {
  method: "POST",
  headers: { Origin: "https://outlierweekly.com", Cookie: localCookie, "Content-Type": "application/json" },
  body: JSON.stringify({
    token: localStartBody.token,
    answers: { q1: "Caesar Salad", q2: "Dairy", q3: "Explain the menu" },
    attestationName: "Ana Ruiz",
  }),
}, noDb);
const localExamBody = await localExam.json();
ok("exam runs without D1 and marks the receipt unpersisted", localExam.status === 200 && localExamBody.persisted === false);
const localMine = await call("/mfg/api/my-exams", { headers: { Cookie: localCookie } }, noDb);
ok("my-exams returns an empty list without D1", (await localMine.json()).exams.length === 0);

// --- 9. PIN secret rotation with transparent re-hash -----------------------
const rotateRows = [{
  id: "staff-rot", name: "Rosa Lee", name_norm: "rosa lee", employee_id: "", pin_hash: await pinHashFor("rosa lee", "7315"),
  role: "host", acknowledged_version: "", acknowledged_at: null, verified_by: "", verified_at: null,
  created_at: 1, last_seen_at: 1,
}];
const rotateEnv = {
  ASSETS: assets, MFG_QUIZ_PASSWORD: SECRET, MFG_PIN_SECRET: "fresh-pin-key",
  MFG_DB: makeDb(rotateRows),
};
const rotateLogin = await call("/mfg/login", {
  method: "POST",
  headers: { Origin: "https://outlierweekly.com" },
  body: new URLSearchParams({ password: SECRET, name: "Rosa Lee", pin: "7315", role: "host" }),
}, rotateEnv);
ok("a legacy PIN still logs in after the PIN secret changes", rotateLogin.status === 303 &&
  (rotateLogin.headers.get("Location") || "") === "/mfg", rotateLogin.status);
const expectedNewHash = await hmacHex("fresh-pin-key", "pin:rosa lee:7315");
ok("the legacy hash is upgraded to the new PIN secret",
  rotateRows[0].pin_hash === expectedNewHash, rotateRows[0].pin_hash && rotateRows[0].pin_hash.slice(0, 12));
const rotateAgain = await call("/mfg/login", {
  method: "POST",
  headers: { Origin: "https://outlierweekly.com" },
  body: new URLSearchParams({ password: SECRET, name: "Rosa Lee", pin: "7315", role: "host" }),
}, rotateEnv);
ok("the re-hashed PIN logs in a second time", rotateAgain.status === 303);
const rotateWrong = await call("/mfg/login", {
  method: "POST",
  headers: { Origin: "https://outlierweekly.com" },
  body: new URLSearchParams({ password: SECRET, name: "Rosa Lee", pin: "0000", role: "host" }),
}, rotateEnv);
ok("a wrong PIN still fails after rotation", rotateWrong.status === 303 &&
  rotateWrong.headers.get("Location") === "/mfg?error=pin", rotateWrong.headers.get("Location"));

// --- 9b. Duplicate names with distinct PINs --------------------------------
const twinRows = [
  { id: "twin-1", name: "Maria Lopez", name_norm: "maria lopez", employee_id: "E-1", pin_hash: await pinHashFor("maria lopez", "1111"), role: "runner", acknowledged_version: "", acknowledged_at: null, verified_by: "", verified_at: null, created_at: 1, last_seen_at: 1 },
];
const twinEnv = { ASSETS: assets, MFG_QUIZ_PASSWORD: SECRET, MFG_DB: makeDb(twinRows) };
const twinLogin = (pin, employeeId) => call("/mfg/login", {
  method: "POST",
  headers: { Origin: "https://outlierweekly.com", "CF-Connecting-IP": "203.0.113.77" },
  body: new URLSearchParams({
    password: SECRET, name: "Maria Lopez", pin, role: "runner",
    ...(employeeId ? { employee_id: employeeId } : {}),
  }),
}, twinEnv);
const firstTwin = await twinLogin("1111");
const noEmployee = await twinLogin("2222");
ok("a second person with the same name needs an employee id",
  noEmployee.headers.get("Location") === "/mfg?error=pin",
  noEmployee.headers.get("Location"));
const secondTwin = await twinLogin("2222", "E-2");
ok("the second person registers a separate row",
  twinRows.some((row) => row.employee_id === "E-2" && row.name_norm === "maria lopez"), twinRows.length);
ok("two staff with one name can both log in", firstTwin.status === 303 && secondTwin.status === 303,
  `${firstTwin.status}/${secondTwin.status}`);
const firstCookie = (firstTwin.headers.get("Set-Cookie") || "").split(";")[0];
const secondCookie = (secondTwin.headers.get("Set-Cookie") || "").split(";")[0];
const firstMe = await (await call("/mfg/me", { headers: { Cookie: firstCookie } }, twinEnv)).json();
const secondMe = await (await call("/mfg/me", { headers: { Cookie: secondCookie } }, twinEnv)).json();
ok("each twin gets their own staff row",
  firstMe.staffId === "twin-1" && secondMe.staffId && secondMe.staffId !== "twin-1",
  `${firstMe.staffId}/${secondMe.staffId}`);
const twinWrong = await twinLogin("9999");
ok("a wrong PIN still fails for a shared name",
  twinWrong.headers.get("Location") === "/mfg?error=pin", twinWrong.headers.get("Location"));
const secondAgain = await twinLogin("2222");
ok("the second person logs in later without the id", secondAgain.status === 303);

// --- 10. Rate limiting ------------------------------------------------------
const rateIp = { "CF-Connecting-IP": "203.0.113.9" };
const rateLogin = (pin, name = "Ana Ruiz") => call("/mfg/login", {
  method: "POST",
  headers: { Origin: "https://outlierweekly.com", ...rateIp },
  body: new URLSearchParams({ password: SECRET, name, pin, role: "runner" }),
});
for (let i = 0; i < 5; i += 1) await rateLogin("0000");
const lockedAttempt = await rateLogin("4821");
ok("the sixth PIN attempt is 429", lockedAttempt.status === 429, lockedAttempt.status);
const retryAfter = Number(lockedAttempt.headers.get("Retry-After") || 0);
ok("the 429 carries Retry-After", retryAfter > 0, retryAfter);
const lockedBody = await lockedAttempt.text();
ok("the lockout page asks the user to wait", /Too many attempts/i.test(lockedBody));

// A different name from the same IP is not locked by another person's failures.
const otherName = await rateLogin("7315", "Rosa Lee");
ok("rate limits are per name", otherName.status === 303, otherName.status);

// Trainer login is limited separately.
const trainerRateEnv = { ...env, MFG_ADMIN_PASSWORD: "trainer-password" };
const trainerTry = (pw, ip) => call("/mfg/admin/login", {
  method: "POST",
  headers: { Origin: "https://outlierweekly.com", "CF-Connecting-IP": ip },
  body: new URLSearchParams({ password: pw, verifier_name: "Dana Trainer" }),
}, trainerRateEnv);
for (let i = 0; i < 5; i += 1) await trainerTry("nope", "198.51.100.7");
const trainerLocked = await trainerTry("trainer-password", "198.51.100.7");
ok("the sixth trainer attempt is 429", trainerLocked.status === 429, trainerLocked.status);

// A success clears the counter for that key.
const resetIp = { "CF-Connecting-IP": "192.0.2.44" };
const resetTry = (pin) => call("/mfg/login", {
  method: "POST",
  headers: { Origin: "https://outlierweekly.com", ...resetIp },
  body: new URLSearchParams({ password: SECRET, name: "Ana Ruiz", pin, role: "runner" }),
});
for (let i = 0; i < 4; i += 1) await resetTry("0000");
await resetTry("4821");
for (let i = 0; i < 4; i += 1) await resetTry("0000");
const afterReset = await resetTry("4821");
ok("a success resets the failure counter", afterReset.status === 303 &&
  (afterReset.headers.get("Location") || "") === "/mfg", afterReset.status);

console.log(fail === 0 ? "\nALL PASS" : `\n${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
