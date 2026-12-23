import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../browser-extension/background.js", import.meta.url), "utf8");

function setup(initial: { text?: string; title?: string; hit?: string; links?: string[]; heading?: boolean }, onPoll?: (state: typeof initial, count: number) => void) {
  const state = { ...initial };
  const waits: number[] = [];
  const listeners = { addListener() {}, removeListener() {} };
  const url = "https://www.suruga-ya.jp/product/detail/145000001";
  const doc = {
    get title() { return state.title || "商品ページ"; },
    body: { get innerText() { return state.text || ""; } },
    documentElement: { get outerHTML() { return "<html>" + (state.text || "") + "</html>"; } },
    querySelector(selector: string) {
      if (selector === ".hit") return state.hit === undefined ? null : { textContent: state.hit };
      if (selector.startsWith("h1,")) return state.heading === false ? null : { textContent: "作品名" };
      return null;
    },
    querySelectorAll(selector: string) {
      return selector === "a[href]" ? (state.links ?? []).map(href => ({
        href, getAttribute: () => href, textContent: href.includes("/search?") ? "次のページ" : "作品名",
      })) : [];
    },
  };
  // Simulate a hidden document: no page timer may be used, since timers
  // can be throttled. The extension worker has its own independent timer.
  const documentContext = vm.createContext({
    document: doc, window: { location: { href: url } }, URL, Date,
    setTimeout() { throw new Error("非表示タブ内の追加待機は禁止"); },
  });
  let reads = 0;
  const context = vm.createContext({
    URL, Date,
    setTimeout(callback: () => void, ms: number) {
      waits.push(ms);
      onPoll?.(state, waits.length);
      callback();
      return 1;
    },
    clearTimeout() {},
    chrome: {
      runtime: { onInstalled: listeners, onStartup: listeners, onMessage: listeners },
      alarms: { onAlarm: listeners },
      scripting: { async executeScript({ func, args = [] }: { func: (...args: any[]) => unknown; args?: unknown[] }) {
        reads++;
        const injected = vm.runInContext("(" + func.toString() + ")", documentContext);
        return [{ result: await injected(...args) }];
      } },
    },
  });
  vm.runInContext(source, context);
  vm.runInContext("waitForTabComplete = async () => {};", context);
  return { waits, get reads() { return reads; }, run: (fn: string): Promise<any> => vm.runInContext(fn + "(1)", context) };
}

const price = "中古 1,500円 (税込) 商品詳細情報 管理番号 145000001";
test("通常の価格・在庫切れページは読込完了後の固定待機なしで取得する", async () => {
  for (const text of [price, "申し訳ございません。品切れ中です 商品詳細情報 管理番号 145000001"]) {
    const mock = setup({ text });
    assert.match((await mock.run("readProductPage")).html, /管理番号/u);
    assert.deepEqual(mock.waits, []);
  }
});

test("価格・管理番号が未掲載の特殊な商品も追加の待機や再読込なしで既存解析に渡す", async () => {
  for (const text of ["在庫あり 商品詳細情報 管理番号 145000001", "特殊な商品ページ"]) {
    const mock = setup({ text });
    assert.ok((await mock.run("readProductPage")).html.includes(text));
    assert.deepEqual(mock.waits, []);
    assert.equal(mock.reads, 1);
  }
});

test("アクセス確認画面は価格を待たず停止する", async () => {
  for (const fn of ["readProductPage", "readSearchPage"]) {
    const mock = setup({ title: "Just a moment...", heading: false });
    await assert.rejects(mock.run(fn), /アクセス確認/u);
    assert.deepEqual(mock.waits, []);
  }
});

const first = "https://www.suruga-ya.jp/product/detail/145000001";
const second = "https://www.suruga-ya.jp/product/detail/145000002";
const next = "https://www.suruga-ya.jp/search?page=2";

test("検索結果とページ送りが揃っていれば即時取得し、遅れて現れる場合のみ再確認する", async () => {
  const ready = setup({ hit: "該当件数:4件中 1-2件", links: [first, second, next] });
  assert.equal((await ready.run("readSearchPage")).nextUrl, next);
  assert.deepEqual(ready.waits, []);
  const delayed = setup({ hit: "該当件数:4件中 1-2件", links: [first] }, (state, n) => {
    if (n === 1) state.links = [first, second, next];
  });
  const page = await delayed.run("readSearchPage");
  assert.deepEqual(Array.from(page.productUrls), [first, second]);
  assert.equal(page.nextUrl, next);
  assert.deepEqual(delayed.waits, [400]);
  assert.equal(delayed.reads, 2);
});

test("検索0件の表示はすぐ終了し、未確認の空ページは0件と区別する", async () => {
  const empty = setup({ hit: "該当件数:0件" });
  assert.equal((await empty.run("readSearchPage")).productUrls.length, 0);
  assert.deepEqual(empty.waits, []);
  const unknown = setup({});
  await assert.rejects(unknown.run("readSearchPage"), /読み込みが不完全/u);
  assert.deepEqual(unknown.waits, [400]);
  assert.equal(unknown.reads, 2);
});

test("件数表示が異なる通常の非空検索結果はそのまま即時取得する", async () => {
  const mock = setup({ links: [first, next] });
  assert.deepEqual(Array.from((await mock.run("readSearchPage")).productUrls), [first]);
  assert.deepEqual(mock.waits, []);
  assert.equal(mock.reads, 1);
});

test("登録漏れ照合と旧人気順取得にも無条件の2.5秒待機を残さず、1秒間隔を維持する", () => {
  const audit = readFileSync(new URL("../browser-extension/registration-audit.js", import.meta.url), "utf8");
  const safe = readFileSync(new URL("../browser-extension/safe-background.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /await sleep\(2_500\)/);
  assert.doesNotMatch(source, /setTimeout\(resolve, 250\)/);
  assert.doesNotMatch(audit, /await sleep\(2500\)/);
  assert.match(audit, /if \(!incomplete \|\| attempt === retryDelays.length\) break;[\s\S]*?await sleep\(retryDelays\[attempt\]\)/);
  assert.doesNotMatch(safe, /POPULAR_PAGE_SETTLE_MS/);
  assert.match(source, /const UPDATE_INTERVAL_MS = 1_000/);
  assert.match(audit, /const BATCH_WAIT_MS = 1000/);
});
