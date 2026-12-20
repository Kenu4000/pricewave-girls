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

test("照合は品切れを含む年別検索と機種別のURL、発売日不明補完を構築する", () => {
  const parts = policy.buildPartitions({
    sources: sourceUrl + "\nhttps://www.suruga-ya.jp/search?category=652042222&search_word=&page=7&inStock=Off",
    fromYear: 2025, toYear: 2026, includeUndated: true,
  }, today);
  assert.equal(parts.length, 6);
  const urls = parts.map((p: { url: string }) => new URL(p.url));
  assert.deepEqual(urls.map((u: URL) => u.searchParams.get("release_date")), ["[20250101,20251231]", "[20260101,20261219]", null, "[20250101,20251231]", "[20260101,20261219]", null]);
  assert.ok(urls.every((u: URL) => u.searchParams.get("inStock") === "On" && u.searchParams.get("page") === "1"));
  assert.equal(urls[3].searchParams.get("category"), "652042222");
  assert.throws(() => policy.buildPartitions({ ...config, sources: "https://example.com/search" }, today));
  assert.throws(() => policy.buildPartitions({ ...config, fromYear: 2027 }, today));
});

test("管理番号は英数字・URL違いを照合し、予約・状態違いを区別する", () => {
  assert.equal(policy.productId("/product/detail/145002555?tenpo_cd=1"), "145002555");
  assert.equal(policy.productId("https://www.suruga-ya.jp/product/detail/GG1234"), "GG1234");
  assert.equal(policy.productId("https://other.example/product/detail/145002555"), null);
  const ids = new Set(["GG1234"]);
  const classify = (input: object) => policy.classify(input, ids, today, discovery);
  assert.equal(classify({ id: "145002555", title: "バイトへ行こう!", releaseDate: "1999/08/05" }), "missing");
  assert.equal(classify({ id: "gg1234", title: "試験作品" }), "registered");
  assert.equal(classify({ id: "145000001", title: "試験作品（ランクB）" }), "excluded-condition");
  assert.equal(classify({ id: "145000002", title: "試験作品", releaseDate: "2027/01/01" }), "excluded-future");
  assert.equal(classify({ id: "145000003", title: "発売日不明" }), "missing");
});

test("表示件数・次ページ・範囲が一致したページだけを受け入れる", () => {
  const part = partition();
  const page = { url: part.url, hit: "該当件数:3件中 1-2件", cards: [card("145002555"), card("GG1234")], nextUrl: nextUrl(part.url) };
  assert.equal(policy.validatePage(part, page).cards.length, 2);
  assert.throws(() => policy.validatePage(part, { ...page, cards: [card("145002555")] }), /不足/);
  assert.throws(() => policy.validatePage(part, { ...page, cards: [card("145002555"), { url: "https://www.suruga-ya.jp/product/detail", title: "" }] }), /管理番号/);
  assert.throws(() => policy.validatePage(part, { ...page, nextUrl: null }), /次ページ/);
  assert.throws(() => policy.validatePage(part, { ...page, nextUrl: nextUrl(part.url).replace("inStock=On", "inStock=Off") }), /次ページ/);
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
  let failImport = true;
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
          : { url, hit: "該当件数:4件中 3-4件", cards: failSecond ? [card("145000003")] : [card("145000003", "試験作品（ランクB）"), card("GG1234")], nextUrl: null }
        }];
      } },
    },
    async getSettings() { return { parallelTabs: 1 }; },
    async waitForTabComplete() {},
    async sleep() {},
    async setStatus() {},
    async requestLocal(path: string) {
      assert.equal(path, "/api/products/registration-ids");
      return { result: { ids: [...registered], count: registered.size } };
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
      if (product.id === "GG1234" && failImport) throw new Error("取得失敗");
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
  assert.equal(report.status, "error");
  assert.equal(report.partitions[0].pages, 1);
  assert.equal(report.summary.total, 2);
  failSecond = false;
  assert.equal((await audit.handle({ type: "registration-audit:resume" })).ok, true);
  await running;
  report = await get();
  assert.equal(report.status, "complete");
  assert.equal(report.summary.total, 4);
  assert.equal(report.summary.missing, 2);
  assert.equal(report.summary.excluded, 1);
  // A manually added product after the audit is not downloaded again.
  registered.add("145002555");
  assert.equal((await audit.handle({ type: "registration-audit:add", limit: 0 })).ok, true);
  await running;
  assert.deepEqual(imported, ["GG1234"]);
  report = await get();
  assert.equal(report.summary.failed, 1);
  failImport = false;
  assert.equal((await audit.handle({ type: "registration-audit:add", limit: 0 })).ok, true);
  await running;
  report = await get();
  assert.equal(report.summary.added, 1);
  assert.equal(report.summary.failed, 0);
  assert.equal(report.summary.missing, 0);
});

test("拡張機能から照合を起動でき、DB全件専用APIを使用する", () => {
  assert.match(readFileSync("browser-extension/service-worker.js", "utf8"), /registration-audit\.js/u);
  assert.match(readFileSync("browser-extension/background.js", "utf8"), /PricewaveRegistrationAudit\.handle/u);
  assert.match(readFileSync("browser-extension/popup.html", "utf8"), /registration-audit\.html/u);
  assert.match(readFileSync("app/api/products/registration-ids/route.ts", "utf8"), /product\.findMany\(\{ select: \{ surugayaUrl: true \}/u);
  assert.doesNotThrow(() => new vm.Script(ui));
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
  assert.equal(policy.planBatch([{ ...first, done: true }, second], 10).length, 1);
});

test("並列ページが順不同で完了しても失敗ページを越えず、別の年は保存して再開できる", async () => {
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
        const total = year === "1999" ? 8 : 2;
        const next = new URL(url); next.searchParams.set("page", String(page + 1));
        const cards = [card(year + String(page) + "01"), card(year + String(page) + "02")];
        return [{ result: {
          url, hit: "該当件数:" + total + "件中 " + (page * 2 - 1) + "-" + page * 2 + "件",
          cards: failPage && year === "1999" && page === 3 ? cards.slice(0, 1) : cards,
          nextUrl: page * 2 < total ? next.toString() : null,
        } }];
      } },
    },
    async getSettings() { return { parallelTabs: 3 }; },
    async waitForTabComplete() {}, async sleep() {}, async setStatus() {},
    async requestLocal() { return { result: { ids: [...registered], count: registered.size } }; },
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
  assert.equal((await audit.handle({ type: "registration-audit:start", ...config, toYear: 2000 })).ok, true);
  await running;
  let report = await get();
  assert.equal(peak, 3);
  assert.equal(opened.size, 0);
  assert.equal(report.status, "error");
  assert.equal(report.partitions[0].pages, 2);
  assert.equal(policy.pageNumber(report.partitions[0].nextUrl), 3);
  assert.equal(report.partitions[1].done, true);
  assert.equal(report.summary.total, 6);
  assert.ok(fetched.includes("1999/4"));
  assert.equal(report.records["1999401"], undefined);
  failPage = false;
  const beforeResume = fetched.length;
  assert.equal((await audit.handle({ type: "registration-audit:resume" })).ok, true);
  await running;
  report = await get();
  assert.deepEqual(fetched.slice(beforeResume), ["1999/3", "1999/4"]);
  assert.equal(report.status, "complete");
  assert.equal(report.summary.total, 10);
  assert.equal(report.summary.missing, 10);
  assert.equal(report.parallelTabs, 3);
  assert.equal((await audit.handle({ type: "registration-audit:add", limit: 0 })).ok, true);
  await running;
  report = await get();
  assert.equal(addPeak, 3);
  assert.equal(registered.size, 10);
  assert.equal(report.summary.added, 10);
  assert.equal(report.summary.missing, 0);
});
