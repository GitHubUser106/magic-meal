import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import React from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cache = new Map();

// Load the real TypeScript hooks/data, stubbing only outbound analytics.
function loadSource(filename) {
  if (cache.has(filename)) return cache.get(filename).exports;
  const loadedModule = { exports: {} }; cache.set(filename, loadedModule);
  const code = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const resolve = name => {
    if (name === "@vercel/analytics") return { track: () => {} };
    if (name.startsWith("@/")) return loadSource(path.join(project, "src", `${name.slice(2)}.ts`));
    if (name.startsWith(".")) return loadSource(path.resolve(path.dirname(filename), `${name}.ts`));
    return require(name);
  };
  new Function("require", "module", "exports", code)(resolve, loadedModule, loadedModule.exports);
  return loadedModule.exports;
}

const { usePreferences } = loadSource(path.join(project, "src/lib/hooks/use-preferences.ts"));
const { useSavedRecipes } = loadSource(path.join(project, "src/lib/hooks/use-saved-recipes.ts"));
const { useShoppingList } = loadSource(path.join(project, "src/lib/hooks/use-shopping-list.ts"));
const { getRecipeById } = loadSource(path.join(project, "src/lib/data/recipes.ts"));
const keys = ["magic_meal_preferences", "magic_meal_saved_recipes", "magic_meal_shopping_list", "magic_meal_checklist"];

async function withClient(stored, check, hydrate = false, denyRead = false) {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://test.invalid" });
  const globals = ["window", "document", "HTMLElement", "Node", "localStorage", "IS_REACT_ACT_ENVIRONMENT"];
  const previous = globals.map(key => Object.getOwnPropertyDescriptor(global, key));
  Object.assign(global, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node, localStorage: dom.window.localStorage, IS_REACT_ACT_ENVIRONMENT: true });
  for (const [key, value] of Object.entries(stored)) localStorage.setItem(key, value);
  if (denyRead) dom.window.Storage.prototype.getItem = () => {
    throw new dom.window.DOMException("Storage access denied", "SecurityError");
  };
  let latest, root;
  const recoverable = [];
  function Probe() {
    const preferences = usePreferences(), saved = useSavedRecipes(), shopping = useShoppingList();
    React.useEffect(() => { latest = { ...preferences, ...saved, ...shopping }; });
    const snapshot = { preferences: preferences.preferences, loaded: preferences.isLoaded,
      saved: saved.savedIds, items: shopping.items, savedRecipe: saved.isSaved("egg-hashbrown-skillet"),
      unchecked: shopping.getUncheckedCount() };
    return React.createElement("pre", null, JSON.stringify(snapshot));
  }
  const host = document.createElement("div"); document.body.appendChild(host);
  try {
    if (hydrate) {
      delete global.window;
      host.innerHTML = renderToString(React.createElement(React.StrictMode, null, React.createElement(Probe)));
      global.window = dom.window;
      const serverSnapshot = JSON.parse(host.textContent);
      assert.equal(serverSnapshot.loaded, false);
      assert.deepEqual(serverSnapshot.saved, []);
      assert.deepEqual(serverSnapshot.items, []);
      await React.act(async () => { root = hydrateRoot(host, React.createElement(React.StrictMode, null, React.createElement(Probe)), { onRecoverableError: e => recoverable.push(e) }); });
      assert.deepEqual(recoverable, []);
    } else {
      root = createRoot(host);
      await React.act(async () => root.render(React.createElement(React.StrictMode, null, React.createElement(Probe))));
    }
    await check(() => latest, dom);
  } finally {
    if (root) await React.act(async () => root.unmount());
    dom.window.close();
    globals.forEach((key, i) => previous[i] ? Object.defineProperty(global, key, previous[i]) : delete global[key]);
  }
}

test("saved preferences, favourites and shopping items hydrate without mismatches", async () => {
  const item = { ingredient: "Eggs", recipeId: "egg-hashbrown-skillet", recipeName: "Fixture recipe", checked: false };
  await withClient({ [keys[0]]: JSON.stringify({ onboarded: true, dietary: "vegetarian" }),
    [keys[1]]: JSON.stringify(["egg-hashbrown-skillet"]), [keys[2]]: JSON.stringify({ items: [item] }) }, get => {
    assert.equal(get().isLoaded, true);
    assert.equal(get().preferences.dietary, "vegetarian");
    assert.equal(get().preferences.householdSize, 2, "Legacy partial preferences retain default fields");
    assert.equal(get().isSaved("egg-hashbrown-skillet"), true);
    assert.deepEqual(get().items, [item]);
    assert.equal(get().getUncheckedCount(), 1);
  }, true);
});

test("save, remove, shopping actions, reload and resets preserve stored data behaviour", async () => {
  let persisted;
  await withClient({}, async get => {
    await React.act(async () => get().completeOnboarding({ dietary: "pescatarian", householdSize: 3 }));
    await React.act(async () => get().toggleSave("egg-hashbrown-skillet"));
    await React.act(async () => get().toggleSave("temporary"));
    await React.act(async () => get().toggleSave("temporary"));
    assert.deepEqual(get().savedIds, ["egg-hashbrown-skillet"]);
    await React.act(async () => get().addRecipe("egg-hashbrown-skillet"));
    const count = getRecipeById("egg-hashbrown-skillet").ingredients.length;
    await React.act(async () => get().addRecipe("egg-hashbrown-skillet"));
    assert.equal(get().items.length, count, "Adding the same recipe twice does not duplicate ingredients");
    await React.act(async () => get().toggleChecked(get().items[0].ingredient, "egg-hashbrown-skillet"));
    assert.equal(get().getUncheckedCount(), count - 1);
    await React.act(async () => get().clearChecked());
    assert.equal(get().items.length, count - 1);
    await React.act(async () => get().addCustomItem("  Bread  "));
    assert.equal(get().items[0].ingredient, "Bread");
    await React.act(async () => get().removeCustomItem("Bread"));
    await React.act(async () => get().removeRecipe("egg-hashbrown-skillet"));
    assert.deepEqual(get().items, []);
    await React.act(async () => get().addCustomItem("Milk"));
    persisted = Object.fromEntries(keys.slice(0, 3).map(key => [key, localStorage.getItem(key)]));
  });
  await withClient(persisted, async get => {
    assert.equal(get().preferences.dietary, "pescatarian");
    assert.equal(get().preferences.householdSize, 3);
    assert.equal(get().isSaved("egg-hashbrown-skillet"), true);
    assert.equal(get().items[0].ingredient, "Milk");
    await React.act(async () => get().clearAll());
    assert.deepEqual(JSON.parse(localStorage.getItem(keys[2])), { items: [] });
    await React.act(async () => get().resetPreferences());
    assert.equal(get().preferences.onboarded, false);
    assert.equal(get().preferences.dietary, "no-preference");
    localStorage.setItem(keys[3], "fixture checklist");
    await React.act(async () => get().clearAllData());
    for (const key of keys) assert.equal(localStorage.getItem(key), null);
  });
});

test("malformed or unavailable saved data falls back to usable defaults", async () => {
  const assertDefaults = get => {
    assert.equal(get().isLoaded, true);
    assert.equal(get().preferences.onboarded, false);
    assert.deepEqual(get().savedIds, []);
    assert.deepEqual(get().items, []);
  };
  await withClient(Object.fromEntries(keys.slice(0, 3).map(key => [key, "{bad json"])), assertDefaults);
  // Simulate denied browser storage reads before the hooks initialise.
  await withClient({}, assertDefaults, false, true);
});
