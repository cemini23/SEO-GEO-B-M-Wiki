// Live menu editor tests: overrides merge, version bumps and validation.
// Run: node tests/mfg-editor.test.mjs

import worker, { getLiveMenuData, mfgTodayEt } from "../src/index.js";
import { MFG_CONFIG, MFG_DISHES } from "../src/mfg-data.js";
import { MFG_BEV } from "../src/mfg-bev.js";

const QUIZ_SECRET = "test-password";
const ADMIN_SECRET = "trainer-password";
const assets = {
  fetch: async () => new Response("SHELL", { status: 200, headers: { "Content-Type": "text/html" } }),
};

// --- in-memory D1 with real override semantics ------------------------------
function makeDb() {
  const overrides = new Map();
  const changelog = [];
  let nextLogId = 1;
  const sortedLog = () => changelog.slice().sort((a, b) =>
    (b.created_at - a.created_at) || (b.id - a.id));

  const db = {
    _overrides: overrides,
    _changelog: changelog,
    prepare(sql) {
      const stmt = {
        args: [],
        bind(...args) { stmt.args = args; return stmt; },
        async first() {
          if (/SELECT COUNT\(\*\) AS n FROM menu_overrides/i.test(sql)) {
            return { n: overrides.size };
          }
          if (/SELECT version FROM menu_changelog WHERE require_reack = 1/i.test(sql)) {
            const row = sortedLog().find((r) => r.require_reack === 1);
            return row ? { version: row.version } : null;
          }
          if (/SELECT version FROM menu_changelog WHERE version LIKE/i.test(sql)) {
            const prefix = String(stmt.args[0] || "").replace(/%$/, "");
            const rows = changelog.filter((r) => r.version.startsWith(prefix));
            rows.sort((a, b) => b.id - a.id);
            return rows[0] ? { version: rows[0].version } : null;
          }
          if (/SELECT \* FROM menu_overrides WHERE item_key/i.test(sql)) {
            return overrides.get(stmt.args[0]) || null;
          }
          return null;
        },
        async all() {
          if (/FROM menu_overrides/i.test(sql)) return { results: [...overrides.values()] };
          if (/FROM menu_changelog/i.test(sql)) return { results: sortedLog() };
          if (/FROM staff|FROM attempts|FROM exam_runs/i.test(sql)) return { results: [] };
          return { results: [] };
        },
        async run() {
          if (/INSERT INTO menu_overrides/i.test(sql)) {
            const [itemKey, itemType, payload, by, at] = stmt.args;
            overrides.set(itemKey, {
              item_key: itemKey, item_type: itemType, action: sql.includes("'delete'") ? "delete" : "upsert",
              payload_json: payload, updated_by: by, updated_at: at,
            });
            return { success: true };
          }
          if (/UPDATE menu_overrides/i.test(sql)) {
            return { success: true };
          }
          if (/DELETE FROM menu_overrides WHERE item_key/i.test(sql)) {
            overrides.delete(stmt.args[0]);
            return { success: true };
          }
          if (/INSERT INTO menu_changelog/i.test(sql)) {
            const [version, summary, itemName, requireReack, by, created] = stmt.args;
            changelog.push({
              id: nextLogId++, version, summary, item_name: itemName,
              require_reack: requireReack, updated_by: by, created_at: created,
            });
            return { success: true };
          }
          return { success: true };
        },
      };
      return stmt;
    },
  };
  return db;
}

const db = makeDb();
const env = { ASSETS: assets, MFG_QUIZ_PASSWORD: QUIZ_SECRET, MFG_ADMIN_PASSWORD: ADMIN_SECRET, MFG_DB: db };
const call = (path, init = {}, e = env) =>
  worker.fetch(new Request("https://outlierweekly.com" + path, init), e);

const jsonInit = (cookie, body) => ({
  method: "POST",
  headers: { Origin: "https://outlierweekly.com", Cookie: cookie, "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

let fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) console.log("PASS", name);
  else { fail += 1; console.log("FAIL", name, extra); }
};

// --- sessions ---------------------------------------------------------------
const adminLogin = await call("/mfg/admin/login", {
  method: "POST",
  headers: { Origin: "https://outlierweekly.com" },
  body: new URLSearchParams({ password: ADMIN_SECRET, verifier_name: "Dana Trainer" }),
});
const adminCookie = (adminLogin.headers.get("Set-Cookie") || "").split(";")[0];
ok("admin login issues a cookie", adminCookie.includes("mfg_session="));

const staffLogin = await call("/mfg/login", {
  method: "POST",
  headers: { Origin: "https://outlierweekly.com" },
  body: new URLSearchParams({ password: QUIZ_SECRET, name: "Ana Ruiz", pin: "4821", role: "runner" }),
}, { ASSETS: assets, MFG_QUIZ_PASSWORD: QUIZ_SECRET });
const staffCookie = (staffLogin.headers.get("Set-Cookie") || "").split(";")[0];

// --- 1. gating --------------------------------------------------------------
for (const [label, path, method, cookie] of [
  ["anonymous menu", "/mfg/api/admin/menu", "GET", ""],
  ["staff menu", "/mfg/api/admin/menu", "GET", staffCookie],
  ["anonymous save", "/mfg/api/admin/menu/save", "POST", ""],
  ["staff save", "/mfg/api/admin/menu/save", "POST", staffCookie],
  ["anonymous delete", "/mfg/api/admin/menu/delete", "POST", ""],
  ["staff delete", "/mfg/api/admin/menu/delete", "POST", staffCookie],
  ["anonymous revert", "/mfg/api/admin/menu/revert", "POST", ""],
  ["staff revert", "/mfg/api/admin/menu/revert", "POST", staffCookie],
]) {
  const res = await call(path, {
    method,
    headers: { Origin: "https://outlierweekly.com", ...(cookie ? { Cookie: cookie } : {}) },
    ...(method === "POST" ? { body: "{}" } : {}),
  });
  ok(`${label} is 401`, res.status === 401, res.status);
}

// --- 2. baseline edit with re-ack ------------------------------------------
const menu = await (await call("/mfg/api/admin/menu", { headers: { Cookie: adminCookie } })).json();
ok("menu payload exposes baseline items", menu.items.length >= MFG_DISHES.length, menu.items.length);
ok("menu payload includes Stone Fruit", menu.allergens.includes("Stone Fruit"));
const caesar = menu.items.find((i) => i.itemKey === "dish:Caesar Salad");
ok("baseline dish starts clean", caesar && caesar.isOverridden === false && caesar.isDeleted === false);

const baselineCaesar = MFG_DISHES.find((d) => d.name === "Caesar Salad");
const today = mfgTodayEt();
// The bundled baseline may already carry a same-day suffix after a deck push.
const baselineSuffix = MFG_CONFIG.updated.startsWith(`${today}.`)
  ? Number(MFG_CONFIG.updated.slice(today.length + 1))
  : 0;
const expectedVersion = `${today}.${baselineSuffix + 1}`;
const edited = { ...baselineCaesar, oneLiner: "Crisp romaine, anchovy dressing, parmigiano." };
const saveRes = await call("/mfg/api/admin/menu/save", jsonInit(adminCookie, {
  itemType: "dish", itemKey: "dish:Caesar Salad", data: edited,
  changeSummary: "Caesar one-liner tightened", requireReack: true,
}));
const saveBody = await saveRes.json();
ok("baseline save returns ok", saveRes.status === 200 && saveBody.ok === true, JSON.stringify(saveBody));
ok("baseline save mints a numbered version", saveBody.menuVersion === expectedVersion, saveBody.menuVersion);
ok("version dates use the restaurant timezone",
  saveBody.menuVersion.startsWith(`${mfgTodayEt()}.`), saveBody.menuVersion);
ok("the override records the trainer's name",
  db._overrides.get("dish:Caesar Salad").updated_by === "Dana Trainer",
  db._overrides.get("dish:Caesar Salad").updated_by);
ok("the changelog records the trainer's name",
  db._changelog[0].updated_by === "Dana Trainer", db._changelog[0].updated_by);

const data1 = await (await call("/mfg/data.json", { headers: { Cookie: staffCookie } })).json();
const caesarLive = data1.dishes.find((d) => d.name === "Caesar Salad");
ok("edit reaches /mfg/data.json", caesarLive.oneLiner === edited.oneLiner, caesarLive.oneLiner);
ok("other dishes are preserved", data1.dishes.length === MFG_DISHES.length, data1.dishes.length);
ok("config.updated becomes the live version", data1.config.updated === expectedVersion, data1.config.updated);
ok("staff data.json exposes the edit as a changelog row",
  data1.changelog[0].version === expectedVersion && data1.changelog[0].changes[0] === "Caesar one-liner tightened");
const me1 = await (await call("/mfg/me", { headers: { Cookie: staffCookie } })).json();
ok("/mfg/me sees the live version", me1.menuVersion === expectedVersion, me1.menuVersion);
const summary1 = await (await call("/mfg/api/admin/summary", { headers: { Cookie: adminCookie } })).json();
ok("admin summary sees the live version", summary1.menuVersion === expectedVersion, summary1.menuVersion);

// --- 3. typo fix without re-ack --------------------------------------------
const typo = { ...edited, oneLiner: "Crisp romaine, anchovy dressing, Parmigiano." };
const typoRes = await call("/mfg/api/admin/menu/save", jsonInit(adminCookie, {
  itemType: "dish", itemKey: "dish:Caesar Salad", data: typo,
  changeSummary: "Parmigiano capitalisation", requireReack: false,
}));
const typoBody = await typoRes.json();
ok("typo save keeps the version", typoBody.menuVersion === expectedVersion, typoBody.menuVersion);
const data2 = await (await call("/mfg/data.json", { headers: { Cookie: staffCookie } })).json();
ok("typo reaches the live data", data2.dishes.find((d) => d.name === "Caesar Salad").oneLiner === typo.oneLiner);
ok("typo does not change config.updated", data2.config.updated === expectedVersion);

// --- 3b. duplicate names are refused ---------------------------------------
const dupCustom = await call("/mfg/api/admin/menu/save", jsonInit(adminCookie, {
  itemType: "dish",
  itemKey: "dish:custom:duplicate-test",
  data: {
    section: "Insalata", name: "Caesar Salad", oneLiner: "Duplicate name test.",
    dropLine: "", ingredients: "Romaine, Dressing", allergens: ["Dairy"],
    allergenDetail: "", service: "", portionNote: "", notes: "", tableside: false,
  },
  requireReack: false,
}));
const dupCustomBody = await dupCustom.json();
ok("a custom item cannot reuse an existing name", dupCustom.status === 409,
  `${dupCustom.status} ${JSON.stringify(dupCustomBody)}`);

const dupRename = await call("/mfg/api/admin/menu/save", jsonInit(adminCookie, {
  itemType: "dish",
  itemKey: "dish:Zucchini Fritti",
  data: { ...MFG_DISHES.find((d) => d.name === "Zucchini Fritti"), name: "Calamari Fritti" },
  requireReack: false,
}));
ok("a baseline rename cannot collide with another dish", dupRename.status === 409, dupRename.status);

const sameName = await call("/mfg/api/admin/menu/save", jsonInit(adminCookie, {
  itemType: "dish",
  itemKey: "dish:Caesar Salad",
  data: { ...typo, notes: "Same-name edit is allowed." },
  requireReack: false,
}));
ok("saving an item under its own name is allowed", sameName.status === 200, sameName.status);

// --- 4. custom item, hide, revert ------------------------------------------
const custom = {
  section: "Insalata", name: "Winter Citrus Salad", oneLiner: "Blood orange, fennel, olive oil.",
  dropLine: "Winter Citrus (no nuts)", ingredients: "Blood Orange, Fennel, Olive Oil, Sea Salt",
  allergens: ["Stone Fruit"], allergenDetail: "Stone Fruit (blood orange)",
  service: "Rim Plate 10.25", portionNote: "", notes: "", tableside: false,
};
const addRes = await call("/mfg/api/admin/menu/save", jsonInit(adminCookie, {
  itemType: "dish", data: custom, requireReack: true,
}));
const addBody = await addRes.json();
ok("custom dish is stored under a custom key", addBody.itemKey.startsWith("dish:custom:"), addBody.itemKey);
const data3 = await (await call("/mfg/data.json", { headers: { Cookie: staffCookie } })).json();
ok("custom dish appends to the menu", data3.dishes.some((d) => d.name === "Winter Citrus Salad"));
ok("custom dish grows the count", data3.dishes.length === MFG_DISHES.length + 1, data3.dishes.length);

const hideRes = await call("/mfg/api/admin/menu/delete", jsonInit(adminCookie, {
  itemKey: "dish:Spaghetti Pomodoro", requireReack: true,
}));
ok("hide returns ok", hideRes.status === 200, hideRes.status);
const data4 = await (await call("/mfg/data.json", { headers: { Cookie: staffCookie } })).json();
ok("hidden dish leaves /mfg/data.json", !data4.dishes.some((d) => d.name === "Spaghetti Pomodoro"));
const menu4 = await (await call("/mfg/api/admin/menu", { headers: { Cookie: adminCookie } })).json();
ok("hidden dish stays visible in the editor", menu4.items.find((i) => i.itemKey === "dish:Spaghetti Pomodoro").isDeleted === true);

const revertRes = await call("/mfg/api/admin/menu/revert", jsonInit(adminCookie, { itemKey: "dish:Caesar Salad" }));
ok("revert returns ok", revertRes.status === 200, revertRes.status);
const data5 = await (await call("/mfg/data.json", { headers: { Cookie: staffCookie } })).json();
const restored = data5.dishes.find((d) => d.name === "Caesar Salad");
ok("revert restores the exact baseline dish",
  JSON.stringify(restored) === JSON.stringify(baselineCaesar), JSON.stringify(restored).slice(0, 120));
const menu5 = await (await call("/mfg/api/admin/menu", { headers: { Cookie: adminCookie } })).json();
ok("revert clears the override flag",
  menu5.items.find((i) => i.itemKey === "dish:Caesar Salad").isOverridden === false);

// Custom delete is a hard delete.
await call("/mfg/api/admin/menu/delete", jsonInit(adminCookie, { itemKey: addBody.itemKey, requireReack: false }));
const data6 = await (await call("/mfg/data.json", { headers: { Cookie: staffCookie } })).json();
ok("deleting a custom dish removes it", !data6.dishes.some((d) => d.name === "Winter Citrus Salad"));

// --- 5. validation ----------------------------------------------------------
const noAlcohol = await call("/mfg/api/admin/menu/save", jsonInit(adminCookie, {
  itemType: "bev",
  data: {
    section: "Cocktails", kind: "cocktail", name: "Zero Spritz",
    oneLiner: "Bitter and bubbly, no alcohol.", tasting: "", ingredients: "Soda, Bitters, Orange",
    service: "Wine Glass", price: "12", notes: "",
    allergens: ["Alcohol", "Stone Fruit"], alcohol: false,
  },
  requireReack: false,
}));
const noAlcoholBody = await noAlcohol.json();
ok("beverage save accepts a valid drink", noAlcohol.status === 200, noAlcohol.status);
const data7 = await (await call("/mfg/data.json", { headers: { Cookie: staffCookie } })).json();
const zero = data7.bev.find((b) => b.name === "Zero Spritz");
ok("alcohol: false strips the Alcohol allergen",
  zero && zero.allergens.indexOf("Alcohol") === -1 && zero.allergens.indexOf("Stone Fruit") !== -1,
  JSON.stringify(zero && zero.allergens));

const badSection = await call("/mfg/api/admin/menu/save", jsonInit(adminCookie, {
  itemType: "dish", data: { ...custom, section: "Cocktails" },
}));
ok("a bev section is rejected for a dish", badSection.status === 400, badSection.status);
const junkAllergen = await call("/mfg/api/admin/menu/save", jsonInit(adminCookie, {
  itemType: "dish", data: { ...custom, allergens: ["Unobtainium"] },
}));
const junkBody = await junkAllergen.json();
ok("unknown allergens are rejected with a message",
  junkAllergen.status === 400 && /unknown allergens/i.test(junkBody.error), JSON.stringify(junkBody));
const noName = await call("/mfg/api/admin/menu/save", jsonInit(adminCookie, {
  itemType: "dish", data: { ...custom, name: "   " },
}));
ok("a missing name is rejected", noName.status === 400, noName.status);

// Emptying every override returns the menu, and its version, to the deck.
await call("/mfg/api/admin/menu/delete", jsonInit(adminCookie, { itemKey: noAlcoholBody.itemKey, requireReack: false }));
await call("/mfg/api/admin/menu/revert", jsonInit(adminCookie, { itemKey: "dish:Spaghetti Pomodoro" }));
const data8 = await (await call("/mfg/data.json", { headers: { Cookie: staffCookie } })).json();
ok("a fully reverted menu returns to the deck version",
  data8.config.updated === MFG_CONFIG.updated, data8.config.updated);
ok("a fully reverted menu matches the baseline count",
  data8.dishes.length === MFG_DISHES.length && data8.bev.length === MFG_BEV.length,
  `${data8.dishes.length}/${data8.bev.length}`);
const me8 = await (await call("/mfg/me", { headers: { Cookie: staffCookie } })).json();
ok("/mfg/me returns to the deck version too", me8.menuVersion === MFG_CONFIG.updated, me8.menuVersion);

// --- 5b. hiding stops at the menu floor ------------------------------------
let floor = null;
for (const dish of MFG_DISHES) {
  const res = await call("/mfg/api/admin/menu/delete", jsonInit(adminCookie, {
    itemKey: `dish:${dish.name}`, requireReack: false,
  }));
  if (res.status !== 200) { floor = res; break; }
}
const floorBody = floor ? await floor.json() : {};
const afterFloor = await (await call("/mfg/api/admin/menu", { headers: { Cookie: adminCookie } })).json();
const activeDishes = afterFloor.items.filter((i) => i.itemType === "dish" && !i.isDeleted).length;
ok("hiding is refused at the floor", !!floor && floor.status === 400, floor && floor.status);
ok("the floor message names the limit", /five active items/i.test(floorBody.error || ""), floorBody.error);
ok("five active dishes remain", activeDishes === 5, activeDishes);

// --- 6. no D1 binding -------------------------------------------------------
const noDb = { ASSETS: assets, MFG_QUIZ_PASSWORD: QUIZ_SECRET, MFG_ADMIN_PASSWORD: ADMIN_SECRET };
const noDbSave = await call("/mfg/api/admin/menu/save", jsonInit(adminCookie, { itemType: "dish", data: custom }), noDb);
const noDbBody = await noDbSave.json();
ok("save without D1 is 503 with a clear message",
  noDbSave.status === 503 && noDbBody.error === "D1 database not bound", JSON.stringify(noDbBody));
const noDbData = await (await call("/mfg/data.json", { headers: { Cookie: staffCookie } }, noDb)).json();
ok("data.json without D1 serves the baseline", noDbData.dishes.length === MFG_DISHES.length &&
  noDbData.config.updated === MFG_CONFIG.updated, noDbData.dishes.length);

// --- 7. live merge helper is pure over the baseline ------------------------
const live = await getLiveMenuData(noDb);
ok("live menu without D1 equals the bundled deck",
  JSON.stringify(live.dishes) === JSON.stringify(MFG_DISHES) && live.config.updated === MFG_CONFIG.updated);

console.log(fail === 0 ? "\nALL PASS" : `\n${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
