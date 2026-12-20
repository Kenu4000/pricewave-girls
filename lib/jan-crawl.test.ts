import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../browser-extension/background.js", import.meta.url), "utf8");

function background(options: { janOnSale?: string; status?: number; reject?: boolean; auditResult?: Record<string, unknown> } = {}) {
  const requests: string[] = [];
  const imports: Record<string, unknown>[] = [];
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
      tabs: { async create() { return { id: 1 }; }, async remove() {} },
      scripting: {
        async executeScript({ func }: { func: () => Promise<unknown> }) {
          return [{ result: await func() }];
        },
      },
    },
    fetch: async (rawUrl: URL) => {
      requests.push(rawUrl.toString());
      if (options.reject) throw new Error("network unavailable");
      const status = options.status ?? 200;
      return {
        status, ok: status === 200, url: rawUrl.toString(),
        headers: { get: () => null },
        text: async () => "<table><tr><th>管理番号</th><td>145031109</td><th>JAN</th><td>4560100333591</td></tr></table>",
      };
    },
    PricewaveRegistrationAuditPolicy: { productId: () => "145031109" },
    recordImport(body: string) { imports.push(JSON.parse(body)); return { result: options.auditResult }; },
  });
  vm.runInContext(source, context);
  vm.runInContext(`
    readProductPage = async () => ({ url: "https://www.suruga-ya.jp/product/detail/145031109", html: "<h1>sale</h1>" });
    requestLocal = async (path, options) => recordImport(options.body);
  `, context);
  return {
    requests, imports,
    audit: () => vm.runInContext('updateOneProduct({ url: "https://www.suruga-ya.jp/product/detail/145031109", auditExpectedId: "145031109" })', context),
    update: (needsJanLookup: boolean) => vm.runInContext(
      `updateOneProduct({ url: "https://www.suruga-ya.jp/product/detail/145031109", needsJanLookup: ${needsJanLookup} }, "session")`,
      context,
    ) as Promise<void>,
  };
}

test("巡回では未取得商品の買取詳細を追加し、既存の取込APIに渡す", async () => {
  const worker = background();
  await worker.update(true);
  assert.deepEqual(worker.requests, ["https://www.suruga-ya.jp/kaitori/kaitori_detail/145031109"]);
  assert.equal(worker.imports[0].html, "<h1>sale</h1>");
  assert.match(String(worker.imports[0].buyPageHtml), /4560100333591/);
  assert.equal(worker.imports[0].sessionId, "session");
  assert.equal(worker.imports[0].registrationAuditInStockOnly, undefined);
  assert.ok(Number.isFinite(Date.parse(String(worker.imports[0].checkedAt))));
});

test("取得済み商品と販売ページに正しいJANがある商品は買取を再取得しない", async () => {
  const known = background();
  await known.update(false);
  assert.equal(known.requests.length, 0);
  assert.equal(known.imports.length, 1);
  const shown = background({ janOnSale: "4560100333591" });
  await shown.update(true);
  assert.equal(shown.requests.length, 0);
  assert.equal(shown.imports.length, 1);
});

test("買取ページの失敗や429は価格取込を妨げず、429時は追加取得を休止する", async () => {
  const failed = background({ reject: true });
  await failed.update(true);
  assert.equal(failed.imports[0].buyPageHtml, null);
  const blocked = background({ status: 429 });
  await blocked.update(true);
  await blocked.update(true);
  assert.equal(blocked.requests.length, 1);
  assert.equal(blocked.imports.length, 2);
  assert.ok(blocked.imports.every((body) => body.buyPageHtml === null));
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
