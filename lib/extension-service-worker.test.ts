import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

function extensionSource(fileName: string): string {
  return readFileSync(new URL(`../browser-extension/${fileName}`, import.meta.url), "utf8");
}

test("人気順更新・新商品探索・安全巡回Workerを同じService Workerで読み込める", () => {
  const sources = new Map([
    ["crawl-policy.js", extensionSource("crawl-policy.js")],
    ["balanced-crawl-scheduler.js", extensionSource("balanced-crawl-scheduler.js")],
    ["new-product-discovery-policy.js", extensionSource("new-product-discovery-policy.js")],
    ["new-product-discovery-wrapper.js", extensionSource("new-product-discovery-wrapper.js")],
    ["safe-background.js", extensionSource("safe-background.js")],
  ]);
  const listener = { addListener() {}, removeListener() {} };
  const chrome = {
    storage: {
      local: {
        async get() {
          return {};
        },
        async set() {},
      },
      onChanged: listener,
    },
    tabs: {
      async create() {
        return { id: 1 };
      },
      async remove() {},
      async get() {
        return { id: 1, status: "complete", url: "https://www.suruga-ya.jp/search?page=1" };
      },
      onRemoved: listener,
      onUpdated: listener,
    },
    scripting: {
      async executeScript() {
        return [];
      },
    },
    runtime: { onMessage: listener },
    alarms: { onAlarm: listener },
  };
  const context = vm.createContext({
    chrome,
    fetch: async () => {
      throw new Error("このテストでは通信しません。");
    },
    URL,
    Headers,
    Response,
    setTimeout,
    clearTimeout,
  });

  context.importScripts = (...fileNames: string[]) => {
    for (const fileName of fileNames) {
      if (fileName === "background.js") continue;
      const source = sources.get(fileName);
      if (!source) throw new Error(`テスト対象外のスクリプトです: ${fileName}`);
      vm.runInContext(source, context, { filename: fileName });
    }
  };

  assert.doesNotThrow(() => {
    vm.runInContext(extensionSource("popular-refresh-wrapper.js"), context, {
      filename: "popular-refresh-wrapper.js",
    });
  });
});

test("安全巡回ラッパーは商品HTML内の429では停止せず、実際の確認画面には根拠を付与する", async () => {
  const listener = { addListener() {}, removeListener() {} };
  let snapshot: Record<string, unknown> = {};
  const context = vm.createContext({
    chrome: {
      storage: {
        local: { async get() { return {}; }, async set() {} },
        onChanged: listener,
      },
      tabs: { async create() { return { id: 1 }; }, async remove() {}, onRemoved: listener, onUpdated: listener },
      scripting: { async executeScript() { return [{ result: { ...snapshot } }]; } },
      runtime: { onMessage: listener },
      alarms: { onAlarm: listener },
    },
    fetch: async () => { throw new Error("通信しないテスト"); },
    URL, Headers, Response, setTimeout, clearTimeout,
  });
  context.importScripts = (...names: string[]) => {
    for (const name of names) {
      if (name === "background.js") continue;
      vm.runInContext(extensionSource(name), context);
    }
  };
  vm.runInContext(extensionSource("safe-background.js"), context);
  const read = () => vm.runInContext("chrome.scripting.executeScript({ target: { tabId: 1 } })", context);
  snapshot = { title: "商品 | 駿河屋", html: "<script>const height=429;const path='cf-chl-platform';</script><h1>商品</h1>", bodyText: "商品\n429円", isAccessChallenge: false };
  const [normal] = await read();
  assert.equal(normal.result.isAccessChallenge, false);
  assert.equal(normal.result.accessChallengeReason, undefined);

  snapshot = { title: "429 Too Many Requests", html: "<h1>429 Too Many Requests</h1>", bodyText: "429 Too Many Requests", isAccessChallenge: false };
  const [blocked] = await read();
  assert.equal(blocked.result.isAccessChallenge, true);
  assert.match(blocked.result.accessChallengeReason, /ページタイトル.*429/);

  snapshot = { title: "Just a moment...", isAccessChallenge: true };
  const [challenge] = await read();
  assert.equal(challenge.result.isAccessChallenge, true);
  assert.match(challenge.result.accessChallengeReason, /ページタイトル.*Just a moment/i);

  snapshot = { title: "商品", isAccessChallenge: true };
  const [marker] = await read();
  assert.equal(marker.result.isAccessChallenge, true);
  assert.match(marker.result.accessChallengeReason, /アクセス確認専用のDOM要素/);

  snapshot = { title: "503 Service Unavailable" };
  await assert.rejects(read(), /一時的なサーバーエラー.*503/);
});

test("検索の初回不足スナップショットは発売日順の集計・ページ順待機に渡さず、再確認後に一度だけ集計する", async () => {
  const listeners: Array<(message: any) => void> = [];
  let raw: Record<string, unknown> = {};
  let extractionCalls = 0;
  let decisions = 0;
  const url = "https://www.suruga-ya.jp/product/detail/145000001";
  const context = vm.createContext({
    URL, Headers, Response, setTimeout, clearTimeout, Date,
    importScripts() {},
    fetch: async () => new Response(JSON.stringify({ products: [] }), { status: 200 }),
    PricewaveNewProductDiscoveryPolicy: {
      isReleaseDiscoveryUrl: () => true,
      localDateKey: () => "2026-12-24",
      productIdFromUrl: () => null,
      selectReleaseDiscoveryProducts(products: any[]) {
        decisions++;
        return { products, skippedFuture: 0, skippedMissingDate: 0, duplicateCount: 0 };
      },
    },
    chrome: {
      runtime: { onMessage: { addListener(fn: (message: any) => void) { listeners.push(fn); } } },
      storage: { local: { async set() {} }, onChanged: { addListener() {} } },
      tabs: { async get() { return { url: "https://www.suruga-ya.jp/search?page=1" }; } },
      scripting: {
        async executeScript(injection: { func?: { name?: string } }) {
          if (injection.func?.name === "extractReleaseOrderedProductsFromDocument") {
            extractionCalls++;
            return [{ result: [{ url, releaseDate: "2000-01-01" }] }];
          }
          return [{ result: { ...raw } }];
        },
      },
    },
  });
  vm.runInContext(extensionSource("new-product-discovery-wrapper.js"), context);
  listeners[0]({ type: "auto-add:start", sourceUrl: "https://www.suruga-ya.jp/search?page=1" });
  await vm.runInContext('fetch("http://localhost:3000/api/products")', context);
  const read = () => vm.runInContext("chrome.scripting.executeScript({ target: { tabId: 1 } })", context);
  raw = { productUrls: [], nextUrl: null, needsReadRetry: true, searchIncomplete: true };
  await read();
  assert.equal(extractionCalls, 0);
  assert.equal(decisions, 0);
  raw = { productUrls: [url], nextUrl: null, needsReadRetry: false, searchIncomplete: false };
  assert.deepEqual(Array.from((await read())[0].result.productUrls), [url]);
  assert.equal(extractionCalls, 1);
  assert.equal(decisions, 1);
});
