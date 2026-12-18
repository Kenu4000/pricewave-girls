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
