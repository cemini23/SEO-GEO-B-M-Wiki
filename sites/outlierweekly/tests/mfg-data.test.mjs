// Data integrity tests for the MFG food and beverage datasets.
// Run: node tests/mfg-data.test.mjs
import { MFG_DISHES, MFG_ALLERGENS, MFG_CONFIG } from "../src/mfg-data.js";
import { MFG_BEV } from "../src/mfg-bev.js";

let fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) console.log("PASS", name);
  else { fail++; console.log("FAIL", name, extra); }
};

ok("44 dishes", MFG_DISHES.length === 44, MFG_DISHES.length);
ok("87 drinks", MFG_BEV.length === 87, MFG_BEV.length);
ok("subtitle updated", MFG_CONFIG.subtitle === "Menu & Service Training", MFG_CONFIG.subtitle);

const vocab = new Set(MFG_ALLERGENS);
const unknown = MFG_DISHES.filter(d => d.allergens.some(a => !vocab.has(a)));
ok("no dish uses an allergen outside the vocabulary", unknown.length === 0, unknown.map(d => d.name).join(", "));
ok("vocabulary has no combined Capsicum/Nightshade", !vocab.has("Capsicum/Nightshade"));
const combined = MFG_DISHES.filter(d => d.allergens.includes("Capsicum/Nightshade"));
ok("no dish uses Capsicum/Nightshade", combined.length === 0, combined.map(d => d.name).join(", "));

const naWithAlcohol = MFG_BEV.filter(b => b.alcohol === false && b.allergens.includes("Alcohol"));
ok("no alcohol-free drink carries the Alcohol allergen", naWithAlcohol.length === 0, naWithAlcohol.map(b => b.name).join(", "));

const noName = [...MFG_DISHES, ...MFG_BEV].filter(x => !x.name || !x.section);
ok("every item has a name and section", noName.length === 0);

const tableside = MFG_DISHES.filter(d => d.tableside).map(d => d.name).sort();
const expectedTableside = ["Caesar Salad", "Chicken Parmesan", "Dover Sole Marsala", "Prosciutto & Mozzarella", "Veal Parmesan"];
ok("five tableside dishes marked", JSON.stringify(tableside) === JSON.stringify(expectedTableside), tableside.join(", "));

const byName = n => MFG_DISHES.find(d => d.name === n);
ok("Chicken Saltimbocca splits Capsicum and Nightshade",
  byName("Chicken Saltimbocca").allergens.includes("Capsicum") && byName("Chicken Saltimbocca").allergens.includes("Nightshade"));
ok("Warm Apple Budino has no Tree Nuts", !byName("Warm Apple Budino").allergens.includes("Tree Nuts"));
ok("Warm Apple Budino has no Gluten after the pastry drop",
  !byName("Warm Apple Budino").allergens.includes("Gluten") &&
  !/puff pastry/i.test(byName("Warm Apple Budino").ingredients));
ok("Italian Chopped Salad lists white and red wine alcohol",
  /white wine & red wine/i.test(byName("Italian Chopped Salad").allergenDetail));
ok("Italian Chopped Salad has a one-liner", byName("Italian Chopped Salad").oneLiner.startsWith("Our Tre Colore"));
ok("Stracciatella drop line is Tiramisu", byName("Stracciatella Tiramisù").dropLine === "Tiramisu");
ok("Porterhouse drop line says temperature", /SAY TEMPERATURE/i.test(byName("60 Day, 40 oz Porterhouse for 2").dropLine));
ok("Milano note explains the Tree Nuts split", /Tree Nuts/.test(byName("Milano Cookie – After Dinner Move").notes));
const wine = (n) => MFG_BEV.find((b) => b.name === n);
const winePrices = {
  "Leviathan": "$96",
  "Contessa Chiara / Barolo": "$95",
  "Villa Antinori / Peppoli Chianti Classico": "$65",
  "Bramare / Viña Cobos Malbec": "$90",
  "Chateau Montelena / Estate Cabernet Sauvignon": "$259",
};
ok("wine prices follow the detail cards",
  Object.entries(winePrices).every(([name, price]) => wine(name) && wine(name).price === price),
  Object.entries(winePrices).filter(([name, price]) => !wine(name) || wine(name).price !== price).map(([n]) => n).join(", "));
ok("the 2020 Amarone keeps its confirmed $260/$65 price",
  wine("Corte Bure / Amarone Classico (2020)") &&
  wine("Corte Bure / Amarone Classico (2020)").price === "$260" &&
  /\$260 btl \/ \$65 gl/.test(wine("Corte Bure / Amarone Classico (2020)").notes));

ok("the detail-card wines record their region",
  MFG_BEV.filter((b) => b.kind === "wine" && /Region: /.test(b.notes || "")).length >= 22);
ok("trainer handwritten notes are captured",
  MFG_BEV.filter((b) => /Handwritten: /.test(b.notes || "")).length >= 10);

ok("no ingredient string ends with a leaked allergen name",
  !MFG_DISHES.some(d => / Soy$| shallots$/.test(d.ingredients)));

console.log(fail === 0 ? "\nALL PASS" : `\n${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
