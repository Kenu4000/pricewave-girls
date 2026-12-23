import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const policy = require("../browser-extension/registration-audit-policy.js");
const discovery = require("../browser-extension/new-product-discovery-policy.js");
const source = readFileSync("browser-extension/registration-audit.js", "utf8");
const ui = readFileSync("browser-extension/registration-audit-ui.js", "utf8");
const today = "2026-12-19";
const sourceUrl = policy.DEFAULT_SOURCE;
const config = { sources: sourceUrl, fromYear: 1999, toYear: 1999, includeUndated: false };

function partition() {
  const part = policy.buildPartitions(config, today)[0];
  return { ...part, rows: 0, expected: null, nextUrl: part.url };
}
function card(id: string, title = "試験作品", releaseDate = "1999/08/05") {
  return { url: "https://www.suruga-ya.jp/product/detail/" + id, title, releaseDate, platform: "Windows" };
}
function nextUrl(url: string) {
  const u = new URL(url);
  u.searchParams.set("page", "2");
  return u.toString();
}

test("照合は品切れを除く年別検索と機種別のURL、発売日不明補完を構築する", () => {
  const parts = policy.buildPartitions({
    sources: sourceUrl + "\nhttps://www.suruga-ya.jp/search?category=652042222&search_word=&page=7&inStock=On",
    fromYear: 2025, toYear: 2026, includeUndated: true,
  }, today);
  assert.equal(parts.length, 6);
  const urls = parts.map((p: { url: string }) => new URL(p.url));
  assert.deepEqual(urls.map((u: URL) => u.searchParams.get("release_date")), ["[20250101,20251231]", "[20260101,20261219]", null, "[20250101,20251231]", "[20260101,20261219]", null]);
  assert.ok(urls.every((u: URL) => !u.searchParams.has("inStock") && u.searchParams.get("page") === "1"));
  assert.equal(policy.normalizeSource(sourceUrl + "&inStock=Off").searchParams.has("inStock"), false);
  assert.equal(urls[3].searchParams.get("category"), "652042222");
  assert.throws(() => policy.buildPartitions({ ...config, sources: "https://example.com/search" }, today));
  assert.throws(() => policy.buildPartitions({ ...config, fromYear: 2027 }, today));
});

test("管理番号は英数字・URL違いを照合し、予約・状態違いを区別する", () => {
  assert.equal(policy.productId("/product/detail/145002555?tenpo_cd=1"), "145002555");
  assert.equal(policy.productId("https://www.suruga-ya.jp/product/detail/145000499#item_detailInfo"), "145000499");
  assert.equal(policy.productId("https://www.suruga-ya.jp/product/detail/GG1234"), "GG1234");
  assert.equal(policy.productId("https://other.example/product/detail/145002555"), null);
  const ids = new Set(["GG1234"]);
  const classify = (input: object) => policy.classify(input, ids, today, discovery);
  assert.equal(classify({ id: "145002555", title: "バイトへ行こう!", releaseDate: "1999/08/05" }), "missing");
  assert.equal(classify({ id: "gg1234", title: "試験作品" }), "registered");
  assert.equal(classify({ id: "145000001", title: "試験作品（ランクB）" }), "excluded-condition");
  assert.equal(classify({ id: "145000002", title: "試験作品", releaseDate: "2027/01/01" }), "excluded-future");
  assert.equal(classify({ id: "145000003", title: "発売日不明" }), "missing");
  for (const keyword of ["特典", "スペシャル", "体験版", "cg", "ＣＧ", "プロモーション", "壁紙", "パッチ", "[説明書のみ]", "［ジャケットのみ］"]) {
    assert.equal(classify({ id: "145000003", title: "試験作品 " + keyword }), "excluded-title");
    assert.equal(classify({ id: "gg1234", title: "試験作品 " + keyword }), "registered");
  }
});

test("表示件数・次ページ・範囲が一致したページだけを受け入れる", () => {
  const part = partition();
  const page = { url: part.url, hit: "該当件数:3件中 1-2件", cards: [card("145002555"), card("GG1234")], nextUrl: nextUrl(part.url) };
  assert.equal(policy.validatePage(part, page).cards.length, 2);
  assert.throws(() => policy.validatePage(part, { ...page, cards: [card("145002555")] }), /一致しません/);
  assert.throws(() => policy.validatePage(part, { ...page, cards: [card("145002555"), { url: "https://www.suruga-ya.jp/product/detail", title: "" }] }), /管理番号/);
  assert.throws(() => policy.validatePage(part, { ...page, nextUrl: null }), /次ページ/);
  assert.throws(() => policy.validatePage(part, { ...page, nextUrl: nextUrl(part.url) + "&inStock=On" }), /次ページ/);
  assert.equal(policy.validatePage(part, { ...page, nextUrl: nextUrl(part.url) + "&inStock=Off" }).cards.length, 2);
  assert.throws(() => policy.validatePage(part, { ...page, hit: "該当件数:3件中 2-3件" }), /連続/);
  assert.throws(() => policy.validatePage({ ...part, expected: 4 }, page), /総件数/);
  assert.equal(policy.validatePage(part, { url: part.url, hit: "該当件数:0件", cards: [], nextUrl: null }).count, 0);
  assert.throws(() => policy.validatePage(part, { url: part.url, hit: "", cards: [], nextUrl: null }), /確認できません/);
});

test("照合は失敗ページを保存、再開して全件確認し、追加は照合済み未登録だけを実行する", async () => {
  const storage: Record<string, any> = {};
  const registered = new Set(["145000001"]);
  const imported: string[] = [];
  let running: Promise<void> | null = null;
  let url = "";
  let failSecond = true;
  let failImport = true, blockImport = false, supportStockGate = true;
  class AccessChallengeError extends Error {}
  class TaskCancelledError extends Error {}
  const ctx = vm.createContext({
    URL, TextEncoder, console, AccessChallengeError, TaskCancelledError,
    PricewaveNewProductDiscoveryPolicy: discovery,
    currentRun: null,
    importScripts() {},
    chrome: {
      storage: { local: {
        async get(key: string) { return { [key]: structuredClone(storage[key]) }; },
        async set(values: Record<string, unknown>) { Object.assign(storage, structuredClone(values)); },
      } },
      tabs: { async create(properties: { url: string }) { url = properties.url; return { id: 1 }; }, async remove() {} },
      scripting: { async executeScript() {
        const page = Number(new URL(url).searchParams.get("page"));
        return [{ result: page === 1
          ? { url, hit: "該当件数:4件中 1-2件", cards: [card("145000001"), card("145002555")], nextUrl: nextUrl(url) }
          : { url, hit: "該当件数:4件中 3-4件", cards: failSecond ? [card("145000003", "試験作品（ランクB）")] : [card("145000003", "試験作品（ランクB）"), card("GG1234")], nextUrl: null }
        }];
      } },
    },
    async getSettings() { return { parallelTabs: 1 }; },
    async waitForTabComplete() {},
    async sleep() {},
    async setStatus() {},
    async requestLocal(path: string) {
      assert.equal(path, "/api/products/registration-ids");
      return { result: { ids: [...registered], count: registered.size, registrationAuditInStockOnly: supportStockGate } };
    },
    assertTaskContinues() {},
    startTask(fn: () => Promise<void>) {
      if (running) return false;
      running = fn().finally(() => { running = null; ctx.currentRun = null; });
      ctx.currentRun = running;
      return true;
    },
    async updateOneProduct(product: { id: string; auditExpectedId: string }) {
      assert.equal(product.id, product.auditExpectedId);
      imported.push(product.id);
      if (blockImport) throw new AccessChallengeError("アクセス確認");
      if (product.id === "GG1234" && failImport) throw new Error("取得失敗");
      if (product.id === "145009999") return { skipped: "out_of_stock" };
      registered.add(product.id);
    },
  });
  vm.runInContext(readFileSync("browser-extension/registration-audit-policy.js", "utf8"), ctx);
  vm.runInContext(source, ctx);
  const audit = ctx.PricewaveRegistrationAudit;
  const get = async () => (await audit.handle({ type: "registration-audit:get" })).report;
  assert.equal((await audit.handle({ type: "registration-audit:start", ...config })).ok, true);
  await running;
  let report = await get();
  assert.equal(report.status, "partial");
  assert.equal(report.partitions[0].deferred, false);
  assert.equal(report.partitions[0].failedAttempts, 1);
  assert.equal(report.partitions[0].pages, 2);
  assert.equal(report.partitions[0].rows, 3);
  assert.equal(report.partitions[0].scannedRows, 4);
  assert.equal(report.partitions[0].pageIssues[0].page, 2);
  assert.equal(report.partitions[0].pageIssues[0].confirmed, 1);
  assert.equal(report.summary.total, 3);
  failSecond = false;
  assert.equal((await audit.handle({ type: "registration-audit:resume" })).ok, true);
  await running;
  report = await get();
  assert.equal(report.status, "complete");
  assert.equal(report.summary.total, 4);
  assert.equal(report.partitions[0].rows, 4);
  assert.equal(report.partitions[0].pages, 2);
  assert.equal(report.partitions[0].pageIssues[0].resolved, true);
  assert.equal(report.summary.missing, 2);
  assert.equal(report.summary.excluded, 1);
  // A manually added product after the audit is not downloaded again.
  registered.add("145002555");
  assert.equal((await audit.handle({ type: "registration-audit:add", limit: 0 })).ok, true);
  await running;
  assert.deepEqual(imported, ["GG1234"]);
  report = await get();
  assert.equal(report.summary.failed, 1);
  assert.equal(report.addProgress.state, "completed");
  assert.equal(report.addProgress.failed, 1);
  assert.equal(report.addProgress.lastError.id, "GG1234");
  assert.match(report.addProgress.stopReason, /失敗分は再試行/);
  blockImport = true;
  // A blocked addition must retain the last scan status/error independently.
  storage.registrationAuditReportV1.status = "partial";
  storage.registrationAuditReportV1.error = "以前の照合エラー";
  assert.equal((await audit.handle({ type: "registration-audit:add", limit: 0 })).ok, true);
  await running;
  report = await get();
  assert.equal(report.status, "partial");
  assert.equal(report.error, "以前の照合エラー");
  assert.equal(report.addProgress.state, "blocked");
  assert.match(report.addProgress.stopReason, /アクセス確認/);
  assert.equal(report.addProgress.stopProduct, "GG1234");
  blockImport = false;
  failImport = false;
  assert.equal((await audit.handle({ type: "registration-audit:add", limit: 0 })).ok, true);
  await running;
  report = await get();
  assert.equal(report.summary.added, 1);
  assert.equal(report.summary.failed, 0);
  assert.equal(report.summary.missing, 0);
  // Old reports remain readable, but may not resume the sold-out search.
  const old = storage.registrationAuditReportV1;
  old.partitions[0].url += "&inStock=On";
  assert.equal((await audit.handle({ type: "registration-audit:resume" })).ok, false);
  old.records["145009999"] = { id: "145009999", title: "試験作品", year: 1999, status: "missing" };
  old.records["145008888"] = { id: "145008888", title: "試験作品 特典", year: 1999, status: "missing" };
  old.records["145008887"] = { id: "145008887", title: "試験作品 ＣＧ", year: 1999, status: "failed", error: "旧エラー" };
  old.records["145008886"] = { id: "145008886", title: "［説明書のみ］試験作品", year: 1999, status: "missing" };
  old.records["145008885"] = { id: "145008885", title: "[ジャケットのみ]試験作品", year: 1999, status: "failed" };
  report = await get();
  assert.equal(report.records["145008886"].status, "excluded-title");
  assert.equal(report.records["145008885"].status, "excluded-title");
  assert.equal(report.records["145008888"].status, "excluded-title");
  assert.equal(report.records["145008887"].status, "excluded-title");
  supportStockGate = false;
  const previous = imported.length;
  assert.equal((await audit.handle({ type: "registration-audit:add", limit: 0 })).ok, true);
  await running;
  report = await get();
  assert.match(report.addProgress.stopReason, /在庫除外に未対応/);
  assert.equal(imported.length, previous);
  // Even an old report's additions are checked at the current product page.
  supportStockGate = true;
  assert.equal((await audit.handle({ type: "registration-audit:add", limit: 0 })).ok, true);
  await running;
  report = await get();
  assert.equal(report.records["145009999"].status, "excluded-out-of-stock");
  assert.equal(report.addProgress.skipped, 1);
  assert.equal(report.addProgress.succeeded, 0);
  assert.equal(report.addProgress.failed, 0);
  assert.equal(registered.has("145009999"), false);
  assert.equal(report.summary.missing, 0);
  assert.equal((await audit.handle({ type: "registration-audit:add", limit: 0 })).ok, true);
  await running;
  assert.equal(imported.length, previous + 1);
});

test("拡張機能から照合を起動でき、DB全件専用APIを使用する", () => {
  assert.match(readFileSync("browser-extension/service-worker.js", "utf8"), /registration-audit\.js/u);
  assert.match(readFileSync("browser-extension/background.js", "utf8"), /PricewaveRegistrationAudit\.handle/u);
  assert.match(readFileSync("browser-extension/popup.html", "utf8"), /registration-audit\.html/u);
  assert.match(readFileSync("app/api/products/registration-ids/route.ts", "utf8"), /product\.findMany\(\{ select: \{ surugayaUrl: true \}/u);
  assert.doesNotThrow(() => new vm.Script(ui));
  assert.match(readFileSync("browser-extension/registration-audit.html", "utf8"), /id="diagnostics"/u);
  assert.match(ui, /navigator\.clipboard\.writeText/u);
  assert.match(readFileSync("browser-extension/registration-audit.html", "utf8"), /id="page-issues"/u);
  assert.match(ui, /link.href = issue.url/u);
  assert.match(readFileSync("browser-extension/registration-audit.html", "utf8"), /id="test-page"/u);
});

test("並列照合は既知のページ数と他の年を使い、タブ上限を超えない", () => {
  const first = { ...partition(), pages: 1, rows: 24, expected: 80, nextUrl: nextUrl(partition().url) };
  const second = { ...partition(), pages: 0, rows: 0, expected: null };
  const jobs = policy.planBatch([first, second], 4);
  assert.equal(jobs.length, 4);
  assert.deepEqual(jobs.map((j: any) => j.page), [2, 3, 4, 1]);
  assert.equal(jobs[3].part, second);
  assert.equal(policy.planBatch([first, second], 1).length, 1);
  assert.equal(policy.planBatch([first, second], 2).length, 2);
  assert.deepEqual(policy.planBatch([first, second], 4, new Set([first])).map((j: any) => j.page), [2, 1]);
  assert.equal(policy.planBatch([{ ...first, done: true }, second], 10).length, 1);
});

test("並列照合は1ページ目と中間ページの一部未確認を記録して最終ページまで進み、未確認ページだけ再照合する", async () => {
  const storage: Record<string, any> = {};
  const registered = new Set<string>();
  const opened = new Map<number, string>();
  const delays = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  let running: Promise<void> | null = null;
  let nextTab = 0, peak = 0, adding = 0, addPeak = 0;
  let failPage = true;
  const fetched: string[] = [];
  class AccessChallengeError extends Error {}
  class TaskCancelledError extends Error {}
  const ctx = vm.createContext({
    URL, TextEncoder, console, AccessChallengeError, TaskCancelledError,
    PricewaveNewProductDiscoveryPolicy: discovery, currentRun: null, importScripts() {},
    chrome: {
      storage: { local: {
        async get(key: string) { return { [key]: structuredClone(storage[key]) }; },
        async set(values: Record<string, unknown>) { Object.assign(storage, structuredClone(values)); },
      } },
      tabs: {
        async create({ url }: { url: string }) {
          const id = ++nextTab;
          opened.set(id, url);
          peak = Math.max(peak, opened.size);
          return { id };
        },
        async remove(id: number) { opened.delete(id); },
      },
      scripting: { async executeScript({ target }: { target: { tabId: number } }) {
        const url = opened.get(target.tabId)!;
        const params = new URL(url).searchParams;
        const year = params.get("release_date")?.slice(1,5);
        const page = Number(params.get("page"));
        fetched.push(year + "/" + page);
        // Later pages complete before earlier ones.
        await delays(4 - Math.min(3, page));
        const total = year === "1999" || year === "2000" ? 8 : 2;
        const next = new URL(url); next.searchParams.set("page", String(page + 1));
        const cards = [card(year + String(page) + "01"), card(year + String(page) + "02")];
        return [{ result: {
          url, hit: "該当件数:" + total + "件中 " + (page * 2 - 1) + "-" + page * 2 + "件",
          cards: failPage && year === "1999" && page === 1
            ? [cards[0], { url: "https://www.suruga-ya.jp/product/detail", title: "確認用タイトル" }]
            : failPage && year === "1999" && page === 3 ? cards.slice(0, 1) : cards,
          nextUrl: page * 2 < total ? next.toString() : null,
        } }];
      } },
    },
    async getSettings() { return { parallelTabs: 3 }; },
    async waitForTabComplete() {}, async sleep() {}, async setStatus() {},
    async requestLocal() { return { result: { ids: [...registered], count: registered.size, registrationAuditInStockOnly: true } }; },
    assertTaskContinues() {},
    startTask(fn: () => Promise<void>) {
      if (running) return false;
      running = fn().finally(() => { running = null; ctx.currentRun = null; });
      ctx.currentRun = running;
      return true;
    },
    async updateOneProduct(product: { id: string; auditExpectedId: string }) {
      assert.equal(product.id, product.auditExpectedId);
      adding++;
      addPeak = Math.max(addPeak, adding);
      await delays(3);
      registered.add(product.id);
      adding--;
    },
  });
  vm.runInContext(readFileSync("browser-extension/registration-audit-policy.js", "utf8"), ctx);
  vm.runInContext(source, ctx);
  const audit = ctx.PricewaveRegistrationAudit;
  const get = async () => (await audit.handle({ type: "registration-audit:get" })).report;
  assert.equal((await audit.handle({ type: "registration-audit:start", ...config, toYear: 2001 })).ok, true);
  await running;
  let report = await get();
  assert.equal(peak, 3);
  assert.equal(opened.size, 0);
  assert.equal(report.status, "partial");
  assert.equal(report.partitions[0].deferred, false);
  assert.equal(report.partitions[0].failedAttempts, 2);
  assert.equal(report.partitions[0].pages, 4);
  assert.equal(report.partitions[0].scannedRows, 8);
  assert.equal(report.partitions[0].rows, 6);
  assert.equal(report.partitions[0].nextUrl, null);
  assert.equal(report.partitions[0].done, false);
  assert.deepEqual(report.partitions[0].pageIssues.map((i: any) => i.page), [1, 3]);
  assert.equal(report.partitions[0].pageIssues[0].issues[0].title, "確認用タイトル");
  assert.equal(report.partitions[0].pageIssues[0].issues[0].index, 2);
  assert.equal(policy.pageNumber(report.partitions[0].pageIssues[0].url), 1);
  assert.equal(report.partitions[1].done, true);
  assert.equal(report.partitions[2].done, true);
  assert.equal(report.summary.total, 16);
  assert.ok(fetched.includes("2000/4"));
  assert.ok(fetched.includes("1999/4"));
  assert.ok(report.records["1999401"]);
  failPage = false;
  const beforeResume = fetched.length;
  // Simulate a checkpoint from a run interrupted with both old gaps and
  // unvisited pages. Previous gaps must not delay first-pass coverage.
  const saved = storage.registrationAuditReportV1;
  const unfinished = saved.partitions[1];
  const unreadUrl = new URL(unfinished.url);
  unreadUrl.searchParams.set("page", "3");
  Object.assign(unfinished, { pages: 2, rows: 4, scannedRows: 4, done: false,
    nextUrl: unreadUrl.toString(), seenIds: unfinished.seenIds.slice(0,4) });
  for (const id of ["2000301", "2000302", "2000401", "2000402"]) delete saved.records[id];

  assert.equal((await audit.handle({ type: "registration-audit:resume" })).ok, true);
  await running;
  report = await get();
  assert.deepEqual(fetched.slice(beforeResume), ["2000/3", "2000/4", "1999/1", "1999/3"]);
  assert.equal(report.partitions[0].rows, 8);
  assert.equal(report.partitions[0].pages, 4);
  assert.ok(report.partitions[0].pageIssues.every((i: any) => i.resolved));
  assert.equal(report.status, "complete");
  assert.equal(report.summary.total, 18);
  assert.equal(report.summary.missing, 18);
  assert.equal(report.parallelTabs, 3);
  assert.equal((await audit.handle({ type: "registration-audit:add", limit: 5 })).ok, true);
  await running;
  report = await get();
  assert.equal(report.summary.added, 5);
  assert.equal(report.summary.missing, 13);
  assert.equal(report.status, "complete");
  assert.equal(report.addProgress.attempted, 5);
  assert.equal(report.addProgress.succeeded, 5);
  assert.match(report.addProgress.stopReason, /上限5件/);
  assert.equal((await audit.handle({ type: "registration-audit:add", limit: 0 })).ok, true);
  await running;
  report = await get();
  assert.equal(addPeak, 3);
  assert.equal(registered.size, 18);
  assert.equal(report.summary.added, 18);
  assert.equal(report.summary.missing, 0);
});


test("管理番号未取得はページを再試行して正常取得でき、アクセス確認は再試行せず停止する", async () => {
  const storage: Record<string, any> = {};
  const tabs = new Map<number, string>();
  let running: Promise<void> | null = null;
  let opened = 0, reads = 0;
  const keptTabs: number[] = [];
  const waits: number[] = [];
  let challenge = false;
  class AccessChallengeError extends Error {}
  class TaskCancelledError extends Error {}
  const ctx = vm.createContext({
    URL, TextEncoder, console, AccessChallengeError, TaskCancelledError,
    PricewaveNewProductDiscoveryPolicy: discovery, currentRun: null, importScripts() {},
    async keepAccessChallengeTab(id: number, error: Error) { keptTabs.push(id); error.message += " タブを残しました。"; },
    chrome: {
      storage: { local: {
        async get(key: string) { return { [key]: structuredClone(storage[key]) }; },
        async set(values: Record<string, unknown>) { Object.assign(storage, structuredClone(values)); },
      } },
      tabs: {
        async create({ url }: { url: string }) { tabs.set(++opened, url); return { id: opened }; },
        async remove(id: number) { tabs.delete(id); },
      },
      scripting: { async executeScript({ target }: { target: { tabId: number } }) {
        const url = tabs.get(target.tabId)!;
        reads++;
        return [{ result: {
          url, isAccessChallenge: challenge,
          hit: "該当件数:1件中 1-1件",
          cards: opened === 1 ? [{ url: "https://www.suruga-ya.jp/product/detail", title: "" }] : [card("145002555")],
          nextUrl: null,
        } }];
      } },
    },
    async getSettings() { return { parallelTabs: 1 }; },
    async waitForTabComplete() {}, async sleep(ms: number) { waits.push(ms); }, async setStatus() {},
    async requestLocal() { return { result: { ids: [], count: 0, registrationAuditInStockOnly: true } }; },
    assertTaskContinues() {},
    startTask(fn: () => Promise<void>) {
      running = fn().finally(() => { running = null; ctx.currentRun = null; });
      ctx.currentRun = running;
      return true;
    },
  });
  vm.runInContext(readFileSync("browser-extension/registration-audit-policy.js", "utf8"), ctx);
  vm.runInContext(source, ctx);
  const audit = ctx.PricewaveRegistrationAudit;
  assert.equal((await audit.handle({ type: "registration-audit:start", ...config })).ok, true);
  await running;
  let report = (await audit.handle({ type: "registration-audit:get" })).report;
  assert.equal(report.status, "partial");
  assert.equal(report.partitions[0].failedAttempts, 1);
  assert.equal(report.partitions[0].deferred, false);
  assert.equal(report.partitions[0].rows, 0);
  assert.equal(opened, 1);
  assert.equal(reads, 4);
  assert.deepEqual(waits, [500, 1000, 2500]);
  const beforeTest = structuredClone(storage.registrationAuditReportV1);
  const tested = await audit.handle({ type: "registration-audit:test-page" });
  assert.equal(tested.ok, true);
  assert.equal(tested.diagnostics.page, 1);
  assert.equal(tested.diagnostics.previousConfirmed, 0);
  assert.equal(tested.diagnostics.confirmed, 1);
  assert.equal(tested.diagnostics.expected, 1);
  assert.deepEqual(storage.registrationAuditReportV1, beforeTest);
  assert.equal(opened, 2);
  assert.equal((await audit.handle({ type: "registration-audit:resume" })).ok, true);
  await running;
  report = (await audit.handle({ type: "registration-audit:get" })).report;
  assert.equal(report.status, "complete");
  assert.equal(report.partitions[0].rows, 1);
  assert.equal(opened, 3);
  assert.equal(reads, 6);
  assert.deepEqual(waits, [500, 1000, 2500]);
  challenge = true;
  assert.equal((await audit.handle({ type: "registration-audit:start", ...config, toYear: 2000, confirmReplace: true })).ok, true);
  await running;
  report = (await audit.handle({ type: "registration-audit:get" })).report;
  assert.equal(report.status, "blocked");
  assert.equal(report.partitions[0].pages, 0);
  assert.equal(report.partitions[1].pages, 0);
  assert.equal(opened, 4);
  assert.equal(reads, 7);
  assert.deepEqual(waits, [500, 1000, 2500]);
  assert.equal(tabs.size, 1);
  assert.equal(tabs.has(4), true);
  assert.deepEqual(keptTabs, [4]);
  assert.match(report.error, /タブを残しました/);
  // Reproduce a v0.13.2 checkpoint: a first-page failure has no pageIssues
  // or scannedRows yet. Resume imports the exact stopped page and keeps it in history.
  challenge = false;
  const old = storage.registrationAuditReportV1;
  const p = old.partitions[0];
  delete p.pageIssues;
  delete p.scannedRows;
  p.error = "旧版: 管理番号またはタイトルを確認できない商品があります";
  p.deferred = true;
  old.partitions = [p];
  old.status = "partial";
  assert.equal((await audit.handle({ type: "registration-audit:resume" })).ok, true);
  await running;
  report = (await audit.handle({ type: "registration-audit:get" })).report;
  assert.equal(report.status, "complete");
  assert.equal(report.partitions[0].rows, 1);
  assert.equal(report.partitions[0].scannedRows, 1);
  assert.equal(report.partitions[0].pageIssues[0].page, 1);
  assert.equal(report.partitions[0].pageIssues[0].resolved, true);
});

test("商品カードは表示中のタイトルと明確な商品リンクだけを読み取る", () => {
  function anchor(id: string, title: string, visible = true) {
    return { href: "https://www.suruga-ya.jp/product/detail/" + id, innerText: title, getClientRects: () => visible ? [{}] : [] };
  }
  function item(title: string, titleLinks: any[], otherLinks: any[] = [], visible = true) {
    const titleNode = { innerText: title, querySelectorAll: () => titleLinks, getClientRects: () => visible ? [{}] : [] };
    return {
      innerText: title,
      querySelector: (selector: string) => selector.includes(".title") ? titleNode : null,
      querySelectorAll: () => [...titleLinks, ...otherLinks],
    };
  }
  const normal = item("通常", [anchor("145000001", "通常")]);
  const plain = item("別形式", [], [anchor("145000002", "")]);
  const hidden = item("非表示", [anchor("145000003", "非表示", false)], [], false);
  const ambiguous = item("候補複数", [], [anchor("145000004", ""), anchor("145000005", "")]);
  const placeholder = item("", [anchor("", "")]);
  const ctx = vm.createContext({
    URL, PricewaveNewProductDiscoveryPolicy: discovery, importScripts() {},
    location: { href: partition().url },
    getComputedStyle() { return { visibility: "visible", display: "block" }; },
    document: {
      title: "検索結果", body: { innerText: "" },
      querySelector: (selector: string) => selector === ".hit" ? { textContent: "該当件数:5件中 1-5件" } : null,
      querySelectorAll: (selector: string) => selector === "#search_result .item" ? [normal, plain, hidden, ambiguous, placeholder] : [],
    },
  });
  vm.runInContext(readFileSync("browser-extension/registration-audit-policy.js", "utf8"), ctx);
  vm.runInContext(source, ctx);
  const page = ctx.PricewaveRegistrationAudit.extractPage();
  assert.equal(page.cards[0].url, "https://www.suruga-ya.jp/product/detail/145000001");
  assert.equal(page.cards[0].title, "通常");
  assert.equal(page.cards[1].url, "https://www.suruga-ya.jp/product/detail/145000002");
  assert.equal(page.cards[1].title, "別形式");
  assert.equal(page.cards[2].url, "");
  assert.equal(page.cards[2].title, "");
  assert.equal(page.cards[3].url, "");
  assert.equal(page.cards[4].url, "");
  assert.throws(() => policy.validatePage(partition(), page), /3\/5件目、管理番号:なし、タイトル:なし/);
});


test("24件中1商品の管理番号がないページでも23件を保存でき、次ページを判定する", () => {
  const p = partition();
  const cards = Array.from({ length: 24 }, (_, i) => i === 8
    ? { url: "https://www.suruga-ya.jp/product/detail", title: "確認用タイトル" }
    : card(String(145000001 + i)));
  const result = policy.inspectPage(p, { url: p.url, hit: "該当件数:154件中 1-24件", cards, nextUrl: nextUrl(p.url) });
  assert.equal(result.count, 24);
  assert.equal(result.cards.length, 23);
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0].index, 9);
  assert.equal(result.issues[0].title, "確認用タイトル");
  assert.equal(result.issues[0].id, null);
  assert.equal(policy.pageNumber(result.nextUrl), 2);
  const next = policy.inspectPage({ ...p, expected: 154, rows: 23, scannedRows: 24, nextUrl: result.nextUrl }, {
    url: result.nextUrl, hit: "該当件数:154件中 25-48件", cards: Array.from({ length: 24 }, (_, i) => card(String(145000025 + i))),
    nextUrl: result.nextUrl.replace(/page=2/, "page=3"),
  });
  assert.equal(next.cards.length, 24);
  assert.equal(next.issues.length, 0);
});


test("タイトルを囲む商品リンク・同じタイトルのリンクを優先し、表示中のリンクだけを診断する", () => {
  function anchor(href: string, text: string, display = "block", rects = true, children: any[] = []) {
    return { href, innerText: text, getClientRects: () => rects ? [{}] : [], style: { display }, querySelectorAll: () => children };
  }
  const target = "https://www.suruga-ya.jp/product/detail/145000499#item_detailInfo";
  const wrapper = anchor(target, "試験作品");
  const unrelated = anchor("https://www.suruga-ya.jp/product/detail/145000123", "別商品");
  const titleInside = { innerText: "試験作品", tagName: "SPAN", getClientRects: () => [{}], querySelectorAll: () => [], closest: () => wrapper };
  const wrapped = { innerText: "試験作品", querySelector: (s: string) => s.includes(".title") ? titleInside : null, querySelectorAll: () => [wrapper, unrelated] };
  const matching = anchor("https://www.suruga-ya.jp/product/detail/145000500", "同名作品");
  const titlePlain = { innerText: "同名作品", getClientRects: () => [{}], querySelectorAll: () => [], closest: () => null };
  const matched = { innerText: "同名作品", querySelector: (s: string) => s.includes(".title") ? titlePlain : null, querySelectorAll: () => [matching, unrelated] };
  const visibleChild = { getClientRects: () => [{}] };
  const contents = anchor("https://www.suruga-ya.jp/product/detail/145000501", "表示中", "contents", false, [visibleChild]);
  const containedTitle = { innerText: "表示中", getClientRects: () => [{}], querySelectorAll: () => [contents], closest: () => null };
  const contentsItem = { innerText: "表示中", querySelector: (s: string) => s.includes(".title") ? containedTitle : null, querySelectorAll: () => [contents, unrelated] };
  const badLink = anchor("https://www.suruga-ya.jp/product/detail?session=SECRET", "リンク不明");
  const hiddenLink = anchor("https://www.suruga-ya.jp/product/detail/111222333", "", "none", false);
  const badTitle = { innerText: "リンク不明", getClientRects: () => [{}], tagName: "DIV", querySelectorAll: () => [badLink], closest: () => null };
  const badItem = { innerText: "リンク不明", querySelector: (s: string) => s.includes(".title") ? badTitle : null, querySelectorAll: () => [badLink, hiddenLink] };
  const ctx = vm.createContext({
    URL, PricewaveNewProductDiscoveryPolicy: discovery, importScripts() {},
    location: { href: partition().url },
    getComputedStyle(el: any) { return { visibility: "visible", display: el.style?.display || "block", opacity: "1" }; },
    document: {
      title: "検索結果", body: { innerText: "" },
      querySelector: (selector: string) => selector === ".hit" ? { textContent: "該当件数:4件中 1-4件" } : null,
      querySelectorAll: (selector: string) => selector === "#search_result .item" ? [wrapped, matched, contentsItem, badItem] : [],
    },
  });
  vm.runInContext(readFileSync("browser-extension/registration-audit-policy.js", "utf8"), ctx);
  vm.runInContext(source, ctx);
  const page = ctx.PricewaveRegistrationAudit.extractPage(true);
  assert.equal(page.cards[0].url, target);
  assert.equal(policy.productId(page.cards[0].url), "145000499");
  assert.equal(policy.productId(page.cards[1].url), "145000500");
  assert.equal(policy.productId(page.cards[2].url), "145000501");
  assert.equal(page.cards[3].url, "");
  assert.equal(page.cards[3].linkDiagnostic.links.length, 1);
  assert.equal(page.cards[3].linkDiagnostic.links[0].href, "https://www.suruga-ya.jp/product/detail（クエリあり）");
  assert.ok(!JSON.stringify(page.cards[3].linkDiagnostic).includes("SECRET"));
  assert.ok(!JSON.stringify(page.cards[3].linkDiagnostic).includes("111222333"));
});


test("8MiBを超える大規模照合結果を圧縮保存し旧形式も読み込める", async () => {
  const ctx = vm.createContext({
    importScripts() {}, TextEncoder, CompressionStream, DecompressionStream, Blob, Response, btoa, atob,
  });
  vm.runInContext(source, ctx);
  const audit = ctx.PricewaveRegistrationAudit;
  const legacy = { version: 1, status: "partial", records: { "1": { id: "1", title: "試験" } }, partitions: [] };
  assert.deepEqual(await audit.decodeReport(legacy), legacy);
  const large = { ...legacy, records: Object.fromEntries(Array.from({ length: 19000 }, (_, i) => {
    const id = String(145000000 + i);
    return [id, { id, title: "長い試験作品のタイトル".repeat(15), status: "missing", year: 2000, source: "年別照合" }];
  })) };
  assert.ok(Buffer.byteLength(JSON.stringify(large)) > 8 * 1024 * 1024);
  const packed = await audit.encodeReport(large);
  assert.equal(packed.encoding, "gzip-base64");
  assert.ok(Buffer.byteLength(JSON.stringify(packed)) < 8 * 1024 * 1024);
  const { storageInfo, ...decoded } = await audit.decodeReport(packed);
  assert.equal(storageInfo.encoding, "gzip-base64");
  assert.equal(JSON.stringify(decoded), JSON.stringify(large));
  const repacked = await audit.encodeReport({ ...decoded, storageInfo });
  assert.equal(repacked.rawBytes, packed.rawBytes);
});
