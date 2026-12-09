// Question-bank regression tests for the /mfg study app.
// Run: node tests/mfg-bank.test.mjs
// The engine lives inline in public/mfg/index.html, so this harness slices the
// pure functions out of the page and runs them in a bare VM context.

import fs from "node:fs";
import vm from "node:vm";

import { MFG_CONFIG, MFG_SECTIONS, MFG_ALLERGENS, MFG_STEPS, MFG_DISHES, MFG_WINE_SHEET } from "../src/mfg-data.js";
import { MFG_BEV, MFG_BEV_SECTIONS } from "../src/mfg-bev.js";

const html = fs.readFileSync(new URL("../public/mfg/index.html", import.meta.url), "utf8");
const start = html.indexOf("  var STORAGE_KEY");
const end = html.indexOf("  function focusAllows(kind) {");
if (start < 0 || end < 0 || end <= start) {
  console.error("FAIL could not slice the engine out of index.html");
  process.exit(1);
}
const engineSource = html.slice(start, end) +
  "\nthis.buildBank = buildBank;\nthis.FOCUS_KINDS = FOCUS_KINDS;\nthis.ROLE_TRACKS = ROLE_TRACKS;\n" +
  "this.BEV_SECTIONS = BEV_SECTIONS;\n" +
  "this.canonAllergen = canonAllergen;\nthis.tooSimilar = tooSimilar;\nthis.pronFor = pronFor;\n";

const ctx = {
  document: { querySelectorAll: () => [] },
  window: {},
};
vm.createContext(ctx);
vm.runInContext(engineSource, ctx, { filename: "mfg-engine.js" });
const { buildBank, FOCUS_KINDS, ROLE_TRACKS, BEV_SECTIONS, canonAllergen, tooSimilar, pronFor } = ctx;

// Pure helper sliced straight out of the page, so the timeout path is tested
// without a DOM.
const helperStart = html.indexOf("  function examSubmissionAllowed(");
const helperEnd = html.indexOf("  function updateExamSubmit(");
const helperSource = helperStart > 0 && helperEnd > helperStart
  ? html.slice(helperStart, helperEnd) + "\nthis.examSubmissionAllowed = examSubmissionAllowed;"
  : "";
const helperCtx = { document: { querySelectorAll: () => [] }, window: {} };
vm.createContext(helperCtx);
if (helperSource) vm.runInContext(helperSource, helperCtx, { filename: "mfg-exam-helper.js" });
const examSubmissionAllowed = helperCtx.examSubmissionAllowed;

// Mirror boot(): fold the beverage matrix into the dish list and dedupe allergens.
function makeData() {
  const data = {
    config: MFG_CONFIG,
    sections: MFG_SECTIONS.slice(),
    allergens: MFG_ALLERGENS.slice(),
    steps: MFG_STEPS,
    dishes: MFG_DISHES.slice(),
    bev: MFG_BEV,
    bevSections: MFG_BEV_SECTIONS,
    wineSheet: MFG_WINE_SHEET,
  };
  const secs = data.sections.slice();
  MFG_BEV_SECTIONS.forEach((s) => { if (!secs.includes(s)) secs.push(s); });
  data.sections = secs;
  data.dishes = data.dishes.concat(MFG_BEV);
  const alg = {};
  const add = (a) => {
    const key = canonAllergen(a);
    if (!key) return;
    if (!alg[key]) alg[key] = a;
  };
  MFG_ALLERGENS.forEach(add);
  MFG_BEV.forEach((b) => (b.allergens || []).forEach(add));
  data.allergens = Object.keys(alg).map((k) => alg[k]);
  return data;
}

const data = makeData();
const bankA = buildBank(data);
const bankB = buildBank(data);

let fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) console.log("PASS", name);
  else { fail += 1; console.log("FAIL", name, extra); }
};

// 1. Determinism: two runs agree on ids, prompts, options and answers.
const sig = (q) => [q.id, q.prompt, q.options.join("|"), q.correctText].join("::");
ok("two builds produce the same question count", bankA.length === bankB.length, `${bankA.length} vs ${bankB.length}`);
const same = bankA.length === bankB.length && bankA.every((q, i) => sig(q) === sig(bankB[i]));
ok("two builds are byte-identical on ids, prompts, options, correctText", same);

// 2. Shape: four unique options and a correct index that points at the answer.
const badShape = bankA.filter((q) =>
  !Array.isArray(q.options) || q.options.length !== 4 ||
  new Set(q.options).size !== 4 ||
  !(q.correctIndex >= 0 && q.correctIndex < 4) ||
  q.options[q.correctIndex] !== q.correctText
);
ok("every question has 4 unique options and a valid correctIndex", badShape.length === 0,
  badShape.slice(0, 3).map((q) => q.id).join(", "));

// 2b. No near-duplicate option pairs inside a question.
const similar = bankA.filter((q) => {
  for (let i = 0; i < q.options.length; i += 1) {
    for (let j = i + 1; j < q.options.length; j += 1) {
      if (tooSimilar(q.options[i], q.options[j])) return true;
    }
  }
  return false;
});
ok("no question offers two interchangeable options", similar.length === 0,
  similar.slice(0, 3).map((q) => q.id).join(", "));

// 2c. Unique ids.
const ids = bankA.map((q) => q.id);
ok("question ids are unique", new Set(ids).size === ids.length, `${ids.length - new Set(ids).size} dupes`);

// 3. Allergen questions must have exactly one defensible answer.
const byName = {};
data.dishes.forEach((d) => { byName[d.name] = d; });
const canon = (a) => canonAllergen(a);
// The bank labels the long shellfish allergen as "Shellfish", so match the
// whole family on both sides.
const isShellFamily = (value) => /shellfish|mollusk|crustacean/i.test(canon(value));
const inDish = (dish, option) => {
  if (isShellFamily(option)) return (dish.allergens || []).some((a) => isShellFamily(a));
  const want = canon(option);
  return (dish.allergens || []).some((a) => canon(a) === want);
};
const doubleCorrect = bankA.filter((q) => {
  if (q.kind !== "contains" && q.kind !== "notcontains") return false;
  const dish = byName[q.dishName];
  if (!dish) return true;
  if (q.kind === "contains") {
    return q.options.filter((o) => inDish(dish, o)).length !== 1;
  }
  return q.options.filter((o) => !inDish(dish, o)).length !== 1;
});
ok("no allergen question has two defensible answers", doubleCorrect.length === 0,
  doubleCorrect.slice(0, 5).map((q) => q.id).join(", "));

// 3b. The three reported offenders specifically.
for (const name of ["Chicken Saltimbocca", "Warm Apple Budino", "Cucumber Lemonade"]) {
  const hits = bankA.filter((q) => q.dishName === name && (q.kind === "contains" || q.kind === "notcontains"));
  const bad = hits.filter((q) => doubleCorrect.includes(q));
  ok(`${name}: allergen questions are single-answer`, bad.length === 0, `${hits.length} checked`);
}

// 4. Drop lines: no generic "table side move" question, no name-only prompt.
const genericDrop = bankA.filter((q) => (q.kind === "drop" || q.kind === "dropdetail") &&
  /table\s*side\s*move/i.test(q.prompt));
ok("no drop question is a bare tableside instruction", genericDrop.length === 0,
  genericDrop.slice(0, 3).map((q) => q.id).join(", "));
const doverDrop = bankA.filter((q) => (q.kind === "drop" || q.kind === "dropdetail") &&
  /dover sole/i.test(q.dishName || ""));
ok("Dover Sole has no generic drop-line question", doverDrop.length === 0,
  doverDrop.map((q) => q.id).join(", "));

// 5. Scenario questions are food only.
const bevNames = new Set(MFG_BEV.map((b) => b.name));
const bevScenario = bankA.filter((q) => q.kind === "scenario" && bevNames.has(q.dishName));
ok("no beverage appears in a scenario question", bevScenario.length === 0,
  bevScenario.map((q) => q.id).join(", "));

// 6. Every focus filter has questions; every section except Tea has questions.
for (const [focus, kinds] of Object.entries(FOCUS_KINDS)) {
  const n = bankA.filter((q) => kinds.includes(q.kind)).length;
  ok(`focus "${focus}" has questions`, n > 0, String(n));
}
for (const section of data.sections) {
  const n = bankA.filter((q) => q.section === section).length;
  if (section === "Tea") continue;
  ok(`section "${section}" has questions`, n > 0, String(n));
}

// 6b. Each role track has questions, and the bartender track stays on beverages.
for (const [key, profile] of Object.entries(ROLE_TRACKS)) {
  const inTrack = bankA.filter((q) => {
    if (profile.kinds && !profile.kinds.includes(q.kind)) return false;
    if (profile.beverageOnly && !BEV_SECTIONS.includes(q.section)) return false;
    return true;
  });
  ok(`role track "${key}" has questions`, inTrack.length > 0, String(inTrack.length));
  if (profile.beverageOnly) {
    const offMenu = inTrack.filter((q) => !BEV_SECTIONS.includes(q.section));
    ok(`role track "${key}" stays in beverage sections`, offMenu.length === 0, String(offMenu.length));
  }
}
ok("the beverage section list covers the data",
  data.bevSections.every((section) => BEV_SECTIONS.includes(section)),
  data.bevSections.filter((section) => !BEV_SECTIONS.includes(section)).join(","));

const miseQuestions = bankA.filter((q) => q.kind === "mise");
ok("mise en place questions exist for service dishes", miseQuestions.length >= 30, String(miseQuestions.length));
ok("every mise question names a dish", miseQuestions.every((q) => !!q.dishName && q.prompt.includes(q.dishName)));

const serviceFreq = {};
data.dishes.forEach((d) => {
  const seen = new Set();
  String(d.service || "").split(/[;,]/).map((x) => x.trim()).filter(Boolean).forEach((item) => {
    const key = item.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    serviceFreq[key] = (serviceFreq[key] || 0) + 1;
  });
});
const genericMise = miseQuestions.filter((q) => {
  const item = String(q.correctText || "").split(". ").pop().trim().toLowerCase();
  return (serviceFreq[item] || 0) >= 8;
});
ok("mise answers are distinctive to the dish", genericMise.length === 0,
  genericMise.slice(0, 3).map((q) => `${q.dishName}: ${q.correctText}`).join(" ; "));
ok("no coin-flip mise question for Caruso's Meatballs",
  !miseQuestions.some((q) => q.dishName === "Caruso's Meatballs"));

// 6c. Quiz quality guards: no unconfirmed measures in drink options, and a
// masked drink prompt still names the drink family.
const bevQuestions = bankA.filter((q) => q.section && BEV_SECTIONS.includes(q.section));
const measured = bevQuestions.filter((q) =>
  q.options.some((o) => /^\d+(?:\.\d+)?\s*(oz|ml|dash(?:es)?|drops?)\b/i.test(o)));
ok("no beverage option carries a measure", measured.length === 0,
  measured.slice(0, 3).map((q) => q.id).join(", "));

const espresso = bankA.find((q) => q.id === "one:Espresso Martini");
ok("Espresso Martini prompt keeps the word martini",
  !!espresso && /martini/i.test(espresso.prompt) && espresso.prompt.includes("____"),
  espresso && espresso.prompt);

const fullyMasked = bankA.filter((q) => q.kind === "one" &&
  q.options.some((o) => BEV_SECTIONS.includes(q.section || "")) &&
  q.prompt.replace(/[_.,\s]/g, "").length < 8);
ok("no drink one-liner is reduced to blanks", fullyMasked.length === 0,
  fullyMasked.slice(0, 3).map((q) => q.id).join(", "));

// 6d. Wine cheat sheet questions.
const sheetQ = bankA.filter((q) => q.kind.indexOf("sheet") === 0);
ok("the wine sheet builds questions", sheetQ.length >= 90, String(sheetQ.length));
ok("the sheet covers red, white and sparkling",
  ["Red", "White", "Sparkling"].every((group) => MFG_WINE_SHEET.some((w) => w.group === group)),
  [...new Set(MFG_WINE_SHEET.map((w) => w.group))].join(", "));
for (const kind of ["sheetprice", "sheetbody", "sheetregion", "sheetgrapes", "sheettasting"]) {
  const n = sheetQ.filter((q) => q.kind === kind).length;
  ok(`wine sheet ${kind} has questions`, n >= 8, String(n));
}
ok("every sheet wine exists in the beverage data",
  MFG_WINE_SHEET.every((w) => MFG_BEV.some((b) => b.name === w.name)),
  MFG_WINE_SHEET.filter((w) => !MFG_BEV.some((b) => b.name === w.name)).map((w) => w.name).join(", "));
ok("every sheet wine has price, body, region, grapes and a tasting note",
  MFG_WINE_SHEET.every((w) => w.region && w.grapes && w.body && w.priceBottle > 0 && w.tastingNote));
const priceDrift = MFG_WINE_SHEET.filter((w) => {
  const bev = MFG_BEV.find((b) => b.name === w.name);
  return !bev || bev.price !== "$" + w.priceBottle;
});
ok("sheet prices match the beverage data", priceDrift.length === 0,
  priceDrift.map((w) => w.name).join(", "));

// 7. Every flashcard filter has cards to show.
const t = (v) => (typeof v === "string" ? v.trim() : "");
const cardFilters = {
  ALL: (d) => t(d.oneLiner) || t(d.dropLine) || t(d.tasting) || t(d.notes),
  one: (d) => t(d.oneLiner),
  drop: (d) => t(d.dropLine),
  allergy: (d) => (d.allergens || []).length > 0,
  ingredient: (d) => t(d.ingredients),
  beverage: (d) => t(d.tasting),
};
for (const [name, pred] of Object.entries(cardFilters)) {
  const n = data.dishes.filter(pred).length;
  ok(`flashcard filter "${name}" has cards`, n > 0, String(n));
}

// 8. Audit Batch 1 guards.
// Timer expiry must not close the submit path.
ok("a locked, signed exam can still submit",
  examSubmissionAllowed({ submitted: false, locked: true }, true) === true);
ok("a locked, unsigned exam cannot submit",
  examSubmissionAllowed({ submitted: false, locked: true }, false) === false);
ok("a submitted exam cannot submit again",
  examSubmissionAllowed({ submitted: true, locked: false }, true) === false);

// No two one/drop stems share a prompt with different answers.
const stems = {};
for (const q of bankA.filter((x) => x.kind === "one" || x.kind === "drop")) {
  const key = `${q.kind}|${q.prompt.toLowerCase()}`;
  stems[key] = stems[key] || new Set();
  stems[key].add(q.correctText);
}
const ambiguousStems = Object.entries(stems).filter(([, answers]) => answers.size > 1);
ok("no one/drop stem has two defensible answers", ambiguousStems.length === 0,
  ambiguousStems.slice(0, 3).map(([k]) => k).join(" | "));
ok("Calamari/Zucchini one-liner questions are removed",
  !bankA.some((q) => q.id === "one:Calamari Fritti" || q.id === "one:Zucchini Fritti"));
ok("Calamari/Zucchini drop questions are removed",
  !bankA.some((q) => q.id === "drop:Calamari Fritti" || q.id === "drop:Zucchini Fritti"));

// Host track now reaches service steps.
const hostPool = bankA.filter((q) => {
  const p = ROLE_TRACKS.host;
  return (!p.kinds || p.kinds.includes(q.kind)) && (!p.beverageOnly || BEV_SECTIONS.includes(q.section));
});
const hostSteps = hostPool.filter((q) => ["member", "notmember"].includes(q.kind)).length;
ok("host track has service step questions", hostSteps > 0, String(hostSteps));

// Answers are not printed in their own prompt.
const nameLower = (q) => String(q.dishName || "").toLowerCase();
const echoed = bankA.filter((q) =>
  ["ingredient", "notingredient", "detail", "dropdetail"].includes(q.kind) &&
  nameLower(q) && nameLower(q).includes(q.correctText.toLowerCase()));
ok("no ingredient/detail answer is part of its dish name", echoed.length === 0,
  echoed.slice(0, 3).map((q) => q.id).join(", "));
const tasteLeak = bankA.filter((q) => q.kind === "tasting" &&
  q.prompt.toLowerCase().includes(q.correctText.toLowerCase()));
ok("tasting prompts do not name their product", tasteLeak.length === 0,
  tasteLeak.slice(0, 3).map((q) => q.id).join(", "));

// Ingredient options are not sentence fragments, and only one option is real.
const fragments = bankA.filter((q) => ["ingredient", "notingredient", "mise"].includes(q.kind) &&
  q.options.some((o) => /\.\s/.test(o)));
ok("no ingredient option is a sentence fragment", fragments.length === 0,
  fragments.slice(0, 3).map((q) => q.id).join(", "));
const byNameDish = {};
data.dishes.forEach((d) => { byNameDish[d.name] = d; });
const doubled = bankA.filter((q) => {
  if (q.kind !== "ingredient" && q.kind !== "notingredient") return false;
  const dish = byNameDish[q.dishName];
  if (!dish) return true;
  const text = String(dish.ingredients || "").toLowerCase();
  const hits = q.options.filter((o) => text.includes(String(o).toLowerCase())).length;
  return q.kind === "ingredient" ? hits !== 1 : hits !== q.options.length - 1;
});
ok("ingredient questions have exactly one correct option", doubled.length === 0,
  doubled.slice(0, 3).map((q) => q.id).join(", "));

// Ingredient and plateware options must read as real items, not dish names or
// mid-sentence fragments.
const dishNames = data.dishes.map((d) => d.name.toLowerCase());
const proseStarts = /^(and|or|its|it|the|with|that|which|from|to|for|of|served|finished|topped)\b/i;
const badOptions = bankA.filter((q) => ["ingredient", "notingredient", "mise"].includes(q.kind) &&
  q.options.some((o) => {
    if (proseStarts.test(o)) return true;
    // Product names are valid drink ingredients; only food options are checked
    // against dish titles.
    const isBev = (BEV_SECTIONS || []).includes(q.section);
    if (isBev) return false;
    const needle = String(o).toLowerCase();
    const own = String(q.dishName || "").toLowerCase();
    return dishNames.some((name) => name !== own &&
      (needle === name || needle.indexOf(name) !== -1 ||
        (needle.length >= 8 && name.indexOf(needle) !== -1)));
  }));
ok("no ingredient option is a dish name or fragment", badOptions.length === 0,
  badOptions.slice(0, 3).map((q) => `${q.id}: ${q.options.join(" | ")}`).join(" ; "));

const eggplant = bankA.find((q) => q.dishName === "Baked Eggplant Sorrentino" && q.kind === "ingredient");
ok("Baked Eggplant options are ingredients only",
  !eggplant || !eggplant.options.some((o) => /carpaccio|meatball|burrata/i.test(o)),
  eggplant && eggplant.options.join(" | "));

// Prose answers must be full phrases, not connector-led fragments.
const connectorStart = /^(and|or|with|served|finished|topped|then|its|it|from|to|for|of)\b/i;
const fragmentAnswers = bankA.filter((q) => ["detail", "dropdetail"].includes(q.kind) &&
  connectorStart.test(q.correctText));
ok("no description answer starts mid-sentence", fragmentAnswers.length === 0,
  fragmentAnswers.slice(0, 3).map((q) => `${q.id}: ${q.correctText}`).join(" ; "));

ok("no description option is a single word",
  bankA.filter((q) => ["detail", "dropdetail"].includes(q.kind) &&
    q.options.some((o) => o.split(/\s+/).length < 2)).length === 0);

const chopped = data.dishes.find((d) => d.name === "Italian Chopped Salad");
ok("the chopped salad one-liner has no allergen bleed",
  !!chopped && chopped.oneLiner.endsWith("pickled peppers.") && !/Mushrooms roasted/i.test(chopped.oneLiner),
  chopped && chopped.oneLiner);

// Source strings must not carry explainers or retired pour amounts.
const explainerDishes = data.dishes.filter((d) => /what is |comes from|its name/i.test(d.ingredients || ""));
ok("no ingredient line carries an explainer", explainerDishes.length === 0,
  explainerDishes.map((d) => d.name).slice(0, 3).join(", "));
const priorBuild = MFG_BEV.filter((b) => /Prior build:[^"]*\d/i.test(b.notes || ""));
ok("no drink note keeps a retired pour amount", priorBuild.length === 0,
  priorBuild.map((b) => b.name).slice(0, 3).join(", "));

// Shellfish label is shortened in options.
const longShell = bankA.filter((q) => q.options.some((o) => /shellfish\//i.test(o)));
ok("shellfish options use the short label", longShell.length === 0,
  longShell.slice(0, 3).map((q) => q.id).join(", "));

// Barolo wine vs the dish entry.
const cocchi = pronFor("Cocchi Barolo Chinato");
ok("Barolo wine resolves to the Barolo entry", cocchi && cocchi.term === "Barolo",
  cocchi && cocchi.term);
const filet = pronFor("Filet Al Barolo");
ok("Filet al Barolo still resolves to the dish entry", filet && filet.term === "Filet al Barolo",
  filet && filet.term);

// --- 9. Batch 3 client resilience and polish ------------------------------
ok("no sort questions are built", bankA.every((q) => q.kind !== "sort"));
ok("the steps focus no longer lists sort", !FOCUS_KINDS.steps.includes("sort"),
  FOCUS_KINDS.steps.join(","));

const scenarioPrompts = new Set(bankA.filter((q) => q.kind === "scenario").map((q) => q.prompt));
ok("scenario questions use varied stems", scenarioPrompts.size > 1, `${scenarioPrompts.size} stems`);

const ui = fs.readFileSync(new URL("../public/mfg/index.html", import.meta.url), "utf8");
ok("attempt queue is staff-keyed", ui.includes("mfg_attempt_queue_v1_"));
ok("acknowledgment is staff-keyed", ui.includes("mfg_ack_v1_"));
ok("exam drafts are staff-keyed", ui.includes("mfg_exam_draft_v1_"));
ok("the queue flushes on reconnect", ui.includes('addEventListener("online", flushAttemptQueue)'));
ok("the draft saves on page hide", ui.includes('addEventListener("pagehide", saveExamDraft)'));
ok("speaker buttons are 44px on every pointer",
  /\.speak-btn \{[^}]*min-width: 44px[^}]*min-height: 44px/.test(ui));
ok("the quiz opens on all topics", ui.includes('focus: "ALL"'));
ok("the score follows the active filter", ui.includes("quizPool().forEach") && ui.includes("inFilter"));
ok("a stale deck cannot show an out-of-filter question",
  ui.includes("Self-heal a stale deck") && ui.includes("rebuildQuizDeck();\n      q = currentQuestion();"));
ok("the offline receipt message is specific", ui.includes("offline — retry when connected"));
ok("no Mods row is rendered", !ui.includes("<b>Mods:</b>"));

const deckSync = fs.readFileSync(new URL("../scripts/mfg_deck_sync.py", import.meta.url), "utf8");
ok("deck sync backs up the previous snapshot", deckSync.includes(".bak.txt") && deckSync.includes("backup"));

// --- 9c. Beverage question hygiene -----------------------------------------
const mixedSections = ["Cocktails", "Refreshers", "Sparkling", "Caruso House Cocktails"];
const mixedDrinkNames = new Set(MFG_BEV.filter((b) => mixedSections.includes(b.section)).map((b) => b.name.toLowerCase()));
const drinkNameOptions = bankA.filter((q) => q.section && BEV_SECTIONS.includes(q.section) &&
  ["ingredient", "notingredient", "mise"].includes(q.kind) &&
  q.options.some((o) => mixedDrinkNames.has(o.toLowerCase())));
ok("no mixed-drink name appears as a drink ingredient option", drinkNameOptions.length === 0,
  drinkNameOptions.slice(0, 3).map((q) => `${q.id}: ${q.options.join(" | ")}`).join(" ; "));

const buildVerb = /^(top with|top|finish with|finished with|garnish with|garnished with)\s+/i;
const verbOptions = bankA.filter((q) => q.section && BEV_SECTIONS.includes(q.section) &&
  q.options.some((o) => buildVerb.test(o)));
ok("no drink option is a build instruction", verbOptions.length === 0,
  verbOptions.slice(0, 3).map((q) => q.id).join(", "));

const amountNotes = MFG_BEV.filter((b) => /\b[0-9](?:\.\d+)?\s*oz\b|\bdash(?:es)?\b/i.test(b.notes || ""));
ok("no drink note carries a pour amount", amountNotes.length === 0,
  amountNotes.map((b) => b.name).slice(0, 3).join(", "));

// --- 10. PWA completeness ---------------------------------------------------
const manifest = JSON.parse(fs.readFileSync(new URL("../public/mfg-manifest.json", import.meta.url), "utf8"));
ok("manifest lists a 192 icon", manifest.icons.some((i) => i.sizes === "192x192" && i.type === "image/png"));
ok("manifest lists a 512 icon", manifest.icons.some((i) => i.sizes === "512x512" && i.type === "image/png"));
ok("the page links an apple touch icon", ui.includes('rel="apple-touch-icon" href="/mfg-icon-180.png"'));
ok("the page registers a service worker", ui.includes('serviceWorker.register("/mfg/sw.js"'));
const sw = fs.readFileSync(new URL("../public/mfg/sw.js", import.meta.url), "utf8");
ok("the service worker skips admin and API reads", sw.includes('"/mfg/admin"') && sw.includes('"/mfg/api/"'));
ok("the service worker keeps data network-first", sw.includes('url.pathname === "/mfg/data.json"'));

console.log(`\n${bankA.length} questions across ${new Set(bankA.map((q) => q.section)).size} sections`);
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
