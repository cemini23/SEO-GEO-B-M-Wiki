// Question-bank regression tests for the /mfg study app.
// Run: node tests/mfg-bank.test.mjs
// The engine lives inline in public/mfg/index.html, so this harness slices the
// pure functions out of the page and runs them in a bare VM context.

import fs from "node:fs";
import vm from "node:vm";

import { MFG_CONFIG, MFG_SECTIONS, MFG_ALLERGENS, MFG_STEPS, MFG_DISHES } from "../src/mfg-data.js";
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
  "this.canonAllergen = canonAllergen;\nthis.tooSimilar = tooSimilar;\n";

const ctx = {
  document: { querySelectorAll: () => [] },
  window: {},
};
vm.createContext(ctx);
vm.runInContext(engineSource, ctx, { filename: "mfg-engine.js" });
const { buildBank, FOCUS_KINDS, ROLE_TRACKS, BEV_SECTIONS, canonAllergen, tooSimilar } = ctx;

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
const SHELL = new Set(["shellfish", "mollusk", "crustacean"]);
const inDish = (dish, option) => {
  const want = canon(option);
  if ((dish.allergens || []).some((a) => canon(a) === want)) return true;
  if (SHELL.has(want)) return (dish.allergens || []).some((a) => SHELL.has(canon(a)));
  return false;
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
const miseQuestions = bankA.filter((q) => q.kind === "mise");
ok("mise en place questions exist for service dishes", miseQuestions.length >= 30, String(miseQuestions.length));
ok("every mise question names a dish", miseQuestions.every((q) => !!q.dishName && q.prompt.includes(q.dishName)));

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

console.log(`\n${bankA.length} questions across ${new Set(bankA.map((q) => q.section)).size} sections`);
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
