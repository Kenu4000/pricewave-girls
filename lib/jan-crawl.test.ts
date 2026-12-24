import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../browser-extension/background.js", import.meta.url), "utf8");

function background(options: { janOnSale?: string; status?: number; reject?: boolean; buyHtml?: string; auditResult?: Record<string, unknown>; onImport?: () => void | Promise<void> } = {}) {
  const requests: string[] = [];
  const imports: Record<string, unknown>[] = [];
  const events: string[] = [];
  let tabOpen = false;
  const listener = { addListener() {}, removeListener() {} };
  const origin = "https://www.suruga-ya.jp";
  const pathname = "/product/detail/145031109";
  const marker = options.janOnSale
    ? [{ textContent: "JAN", nextElementSibling: { textContent: options.janOnSale } }]
    : [];
  const context = vm.createContext({
    URL, AbortSignal, Date, setTimeout, clearTimeout,
    window: { location: { origin, pathname } },
    document: { querySelectorAll: () => marker },
    chrome: {
      runtime: { onInstalled: listener, onStartup: listener, onMessage: listener },
      alarms: { onAlarm: listener },
      tabs: {
        async create() { tabOpen = true; events.push("open"); return { id: 1 }; },
        async remove() { assert.equal(tabOpen, true); tabOpen = false; events.push("close"); },
      },
      scripting: {
        async executeScript({ func, args = [] }: { func: (...args: any[]) => Promise<unknown>; args?: unknown[] }) {
          return [{ result: await func(...args) }];
        },
      },
    },
    fetch: async (rawUrl: URL) => {
      assert.equal(tabOpen, true, "JAN取得が終わるまでタブを保持する");
      events.push("jan");
      requests.push(rawUrl.toString());
      if (options.reject) throw new Error("network unavailable");
      const status = options.status ?? 200;
      return {
        status, ok: status === 200, url: rawUrl.toString(),
        headers: { get: () => null },
        text: async () => options.buyHtml ?? "<table><tr><th>管理番号</th><td>145031109</td><th>JAN</th><td>4560100333591</td></tr></table>",
      };
    },
    PricewaveRegistrationAuditPolicy: { productId: () => "145031109" },
    async recordImport(body: string) {
      assert.equal(tabOpen, false, "DB保存を始める前に巡回タブを閉じる");
      events.push("import");
      imports.push(JSON.parse(body));
      await options.onImport?.();
      return { result: options.auditResult };
    },
  });
  vm.runInContext(source, context);
  vm.runInContext(`
    readProductPage = async () => ({ url: "https://www.suruga-ya.jp/product/detail/145031109", html: "<h1>sale</h1>" });
    requestLocal = async (path, options) => recordImport(options.body);
  `, context);
  return {
    requests, imports, events, get tabOpen() { return tabOpen; },
    audit: () => vm.runInContext('updateOneProduct({ url: "https://www.suruga-ya.jp/product/detail/145031109", auditExpectedId: "145031109" })', context),
    update: (needsJanLookup: boolean, options: { stored?: boolean; force?: boolean } = {}) => vm.runInContext(
      `updateOneProduct({ url: "https://www.suruga-ya.jp/product/detail/145031109", needsJanLookup: ${needsJanLookup}, hasStoredJanCode: ${options.stored} }, "session", ${Boolean(options.force)})`,
      context,
    ) as Promise<void>,
  };
}

test("HTML・JANの読取後はDB保存が長引いても巡回タブを残さない", async () => {
  let releaseImport!: () => void;
  const gate = new Promise<void>(resolve => { releaseImport = resolve; });
  let importStarted!: () => void;
  const started = new Promise<void>(resolve => { importStarted = resolve; });
  const worker = background({ onImport() { importStarted(); return gate; } });
  const pending = worker.update(true);
  await started;
  try {
    assert.equal(worker.tabOpen, false);
    assert.deepEqual(worker.events, ["open", "jan", "close", "import"]);
    assert.match(String(worker.imports[0].buyPageHtml), /4560100333591/);
  } finally {
    releaseImport();
    await pending;
  }
});

test("DB保存失敗でも取得済みタブは閉じたままにする", async () => {
  const worker = background({ onImport() { throw new Error("保存失敗"); } });
  await assert.rejects(worker.update(false, { stored: true }), /保存失敗/);
  assert.deepEqual(worker.events, ["open", "close", "import"]);
  assert.equal(worker.tabOpen, false);
});

test("巡回では未取得商品の買取詳細を追加し、既存の取込APIに渡す", async () => {
  const worker = background();
  await worker.update(true);
  assert.deepEqual(worker.requests, ["https://www.suruga-ya.jp/kaitori/kaitori_detail/145031109"]);
  assert.equal(worker.imports[0].html, "<h1>sale</h1>");
  assert.match(String(worker.imports[0].buyPageHtml), /4560100333591/);
  assert.equal(worker.imports[0].sessionId, "session");
  assert.equal(worker.imports[0].janLookupState, "received");
  assert.equal(worker.imports[0].registrationAuditInStockOnly, undefined);
  assert.ok(Number.isFinite(Date.parse(String(worker.imports[0].checkedAt))));
});

test("保存済みJANと定期巡回の再確認待機は補助取得を省略する", async () => {
  const known = background();
  await known.update(false);
  assert.equal(known.requests.length, 0);
  assert.equal(known.imports[0].janLookupState, "not_needed");
  assert.equal(known.imports.length, 1);
  const stored = background();
  await stored.update(false, { stored: true, force: true });
  assert.equal(stored.requests.length, 0);
  assert.equal(stored.imports[0].janLookupState, "not_needed");
});

test("買取ページの失敗や429は価格取込を妨げず、429時は追加取得を休止する", async () => {
  const failed = background({ reject: true });
  await failed.update(true);
  assert.equal(failed.imports[0].buyPageHtml, null);
  assert.equal(failed.imports[0].janLookupState, "network_error");
  const blocked = background({ status: 429 });
  await blocked.update(true);
  await blocked.update(true);
  assert.equal(blocked.requests.length, 1);
  assert.equal(blocked.imports.length, 2);
  assert.ok(blocked.imports.every((body) => body.buyPageHtml === null));
  assert.deepEqual(blocked.imports.map(body => body.janLookupState), ["blocked", "paused"]);
});

test("登録漏れ追加に限って在庫除外を要求し、除外を成功扱いしない", async () => {
  const worker = background({ auditResult: { skipped: "out_of_stock" } });
  const result = await worker.audit();
  assert.equal(result.skipped, "out_of_stock");
  assert.equal(worker.imports[0].registrationAuditInStockOnly, true);
  const excluded = background({ auditResult: { skipped: "excluded_title", keyword: "特典" } });
  assert.equal((await excluded.audit()).skipped, "excluded_title");
  const available = background({ auditResult: { id: 123 } });
  await available.audit();
  const unknown = background({ auditResult: {} });
  await assert.rejects(unknown.audit(), /登録結果を確認できません/);
});


test("通常ページのCloudflare用スクリプトだけではJAN取得を停止しない", async () => {
  const worker = background({ buyHtml: '<title>商品名</title><script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script><table><tr><th>管理番号</th><td>145031109</td><th>JAN</th><td>4560100333591</td></tr></table>' });
  await worker.update(true);
  assert.equal(worker.imports[0].janLookupState, "received");
  assert.match(String(worker.imports[0].buyPageHtml), /4560100333591/);
  const challenge = background({ buyHtml: '<title>Just a moment...</title><form id="challenge-form"></form>' });
  await challenge.update(true);
  assert.equal(challenge.imports[0].janLookupState, "blocked");
  assert.equal(challenge.imports[0].buyPageHtml, null);
});

test("この商品を記録は共通のJAN取得処理を通して取込APIに買取HTMLを送る", async () => {
  const popup = readFileSync("browser-extension/popup.js", "utf8");
  const fn = popup.slice(popup.indexOf("async function importCurrentPage()"), popup.indexOf('importButton.addEventListener("click", importCurrentPage)'));
  const requests: any[] = [], messages: any[] = [], status: string[] = [];
  const url = "https://www.suruga-ya.jp/product/detail/145059371?branch_number=0008";
  const ctx = vm.createContext({
    importButton: {}, productLink: {}, Date, isSurugayaProductUrl: () => true,
    showStatus: (message: string) => status.push(message),
    chrome: {
      tabs: { query: async () => [{ id: 10, url }] },
      scripting: { executeScript: async () => [{ result: { url, html: "<h1>試験作品</h1>", title: "試験作品" } }] },
      runtime: { sendMessage: async (message: unknown) => { messages.push(message); return { ok: true, buyPageHtml: "<table>4935066506820</table>", janLookupState: "received" }; } },
    },
    fetch: async (_url: string, options: any) => {
      requests.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({ id: 123, jan: { message: "JAN: 4935066506820（買取ページ）" } }) };
    },
  });
  vm.runInContext(fn, ctx);
  await vm.runInContext("importCurrentPage()", ctx);
  assert.equal(messages[0].type, "jan:lookup-current");
  assert.equal(messages[0].tabId, 10);
  assert.equal(requests[0].buyPageHtml, "<table>4935066506820</table>");
  assert.equal(requests[0].janLookupState, "received");
  assert.match(status.at(-1)!, /4935066506820/);
});

test("今すぐ巡回はJAN未取得の再確認待ち商品も買取詳細から読み取る", async () => {
  const worker = background();
  await worker.update(false, { stored: false, force: true });
  assert.equal(worker.requests.length, 1);
  assert.match(String(worker.imports[0].buyPageHtml), /4560100333591/);
  assert.equal(worker.imports[0].janLookupState, "received");
});

test("保存されていないJANはDOMの別の箇所にJANが表示されていても買取詳細を確認する", async () => {
  const worker = background({ janOnSale: "4560100333591" });
  await worker.update(true);
  assert.equal(worker.requests.length, 1);
  assert.match(String(worker.imports[0].buyPageHtml), /4560100333591/);
});

test("今すぐ巡回は手動実行フラグを価格とJANの共通処理まで渡す", async () => {
  const listener = { addListener() {}, removeListener() {} };
  const calls: unknown[][] = [];
  const ctx = vm.createContext({
    Date, calls,
    chrome: { runtime: { onInstalled: listener, onStartup: listener, onMessage: listener }, alarms: { onAlarm: listener, clear: async () => {}, get: async () => null }, storage: { local: { set: async () => {} } } },
  });
  vm.runInContext(source, ctx);
  vm.runInContext(`
    requestLocal = async () => ({ result: { products: [{ title: "JANなし", needsJanLookup: false, hasStoredJanCode: false }] } });
    getSettings = async () => ({ parallelTabs: 15 });
    setStatus = async () => {};
    configureAlarm = async () => {};
    processProductsAndCommit = async (...args) => { calls.push(args); return { succeeded: 1, failed: 0 }; };
  `, ctx);
  await vm.runInContext('runAllProducts("manual")', ctx);
  await vm.runInContext('runAllProducts("scheduled")', ctx);
  assert.equal(calls[0][3], true);
  assert.equal(calls[1][3], false);
});
