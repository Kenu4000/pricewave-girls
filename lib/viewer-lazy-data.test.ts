import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const lazyData = readFileSync(new URL("../viewer/lazy-data.js", import.meta.url), "utf8");
const changesUi = readFileSync(new URL("../viewer/changes-main-ui.js", import.meta.url), "utf8");

test("direct price changes route waits for full products before filtering focused changes", async () => {
  const focused = { id: 11, manufacturer: "Brand A", crawlIntervalDays: 1 };
  const other = { id: 12, manufacturer: "Brand B", crawlIntervalDays: 30 };
  const changes = [focused, other].map((product, id) => ({
    id, productId: product.id, product, type: "sale",
    previousPrice: 100, currentPrice: 200, changedAt: "2026-12-19",
  }));
  const state = { data: { splitData: true, products: [], priceChanges: [] } };
  const app = { innerHTML: "" };
  const requested: string[] = [];
  let releaseProducts: () => void = () => {};
  const productsGate = new Promise<void>((resolve) => { releaseProducts = resolve; });
  const context = vm.createContext({
    state, app, location: { hash: "#/changes" }, Request, CustomEvent,
    async fetch(path: string) {
      requested.push(path);
      if (path.endsWith("/products.json")) {
        await productsGate;
        return { ok: true, json: async () => ({ products: [focused, other] }) };
      }
      if (path.endsWith("/changes.json")) {
        return { ok: true, json: async () => ({ priceChanges: changes }) };
      }
      throw new Error("Unexpected fetch " + path);
    },
    route() {}, renderChanges() {}, renderProduct() {}, renderProducts() {}, renderHistory() {},
    updateCountdown() {}, dispatchEvent() {},
    esc: String, yen: String, dateTime: String,
    document: { addEventListener() {}, querySelectorAll() { return []; } },
    console,
  });
  vm.runInContext(lazyData, context);
  vm.runInContext(changesUi, context);
  const pending = vm.runInContext("route()", context);
  await Promise.resolve();
  assert.match(app.innerHTML, /読み込んでいます/);
  assert.ok(requested.includes("./data/products.json"));
  assert.ok(requested.includes("./data/changes.json"));
  releaseProducts();
  await pending;
  assert.match(app.innerHTML, /1件/);
  assert.match(app.innerHTML, /#\/products\/11/);
  assert.doesNotMatch(app.innerHTML, /#\/products\/12/);
  assert.doesNotMatch(app.innerHTML, /価格変更はありません/);
});

test("all price changes menu removes the focused filter and exposes every page", () => {
  const focused = { id: 11, manufacturer: "Brand A", crawlIntervalDays: 1 };
  const others = Array.from({ length: 105 }, (_, i) => ({
    id: i + 12, manufacturer: "Other " + i, crawlIntervalDays: 14,
  }));
  const products = [focused, ...others];
  const priceChanges = products.map((product, id) => ({
    id, productId: product.id, product, type: "sale",
    previousPrice: 100, currentPrice: 200, changedAt: "2026-12-19",
  }));
  const state = { data: { products, priceChanges } };
  const app = { innerHTML: "" };
  const location = { hash: "#/changes" };
  const buttons = new Map<string, () => void>();
  const context = vm.createContext({
    state, app, location, renderChanges() {},
    history: { replaceState(_data: unknown, _title: string, hash: string) { location.hash = hash; } },
    esc: String, yen: String, dateTime: String, scrollTo() {},
    document: {
      querySelectorAll(selector: string) {
        const scope = selector === "[data-change-scope]";
        const attr = scope ? "scope" : "page";
        const values = [...app.innerHTML.matchAll(new RegExp('data-change-' + attr + '="([^"]+)"', 'g'))];
        return values.map(([, value]) => ({
          dataset: scope ? { changeScope: value } : { changePage: value },
          addEventListener(_event: string, callback: () => void) { buttons.set(attr + ':' + value, callback); },
        }));
      },
    },
  });
  vm.runInContext(changesUi, context);
  const render = () => vm.runInContext("renderChanges()", context);
  const rowIds = () => [...app.innerHTML.matchAll(/href="#\/products\/(\d+)"/g)].map(match => Number(match[1]));
  render();
  assert.deepEqual(rowIds(), [11]);
  location.hash = "#/changes?scope=all";
  render();
  assert.match(app.innerHTML, /<h1>全ての価格変更<\/h1>/);
  assert.match(app.innerHTML, /106件/);
  assert.deepEqual(rowIds(), products.slice(0, 50).map(product => product.id));
  buttons.get("page:2")!();
  assert.deepEqual(rowIds(), products.slice(50, 100).map(product => product.id));
  buttons.get("page:3")!();
  assert.deepEqual(rowIds(), products.slice(100).map(product => product.id));
  // The focused toggle and subsequent header click must work even from the last page.
  buttons.get("scope:focused")!();
  assert.equal(location.hash, "#/changes");
  assert.deepEqual(rowIds(), [11]);
  location.hash = "#/changes?scope=all";
  render();
  assert.deepEqual(rowIds(), products.slice(0, 50).map(product => product.id));
  location.hash = "#/changes";
  render();
  assert.deepEqual(rowIds(), [11]);
  buttons.get("scope:all")!();
  assert.equal(location.hash, "#/changes?scope=all");
  assert.match(app.innerHTML, /106件/);
});
