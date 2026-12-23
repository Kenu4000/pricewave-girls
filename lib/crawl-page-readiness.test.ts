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
  const context = vm.createContext({
    document: doc, window: { location: { href: url } }, URL, Date,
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
      scripting: { async executeScript({ func }: { func: () => unknown }) { return [{ result: await func() }]; } },
    },
  });
  vm.runInContext(source, context);
  vm.runInContext("waitForTabComplete = async () => {};", context);
  return { waits, run: (fn: string): Promise<any> => vm.runInContext(fn + "(1)", context) };
}

const price = "中古 1,500円 (税込) 商品詳細情報 管理番号 145000001";
test("通常の価格・在庫切れページは読込完了後の固定待機なしで取得する", async () => {
  for (const text of [price, "申し訳ございません。品切れ中です 商品詳細情報 管理番号 145000001"]) {
    const mock = setup({ text });
    assert.match((await mock.run("readProductPage")).html, /管理番号/u);
    assert.deepEqual(mock.waits, []);
  }
});

test("在庫あり表示だけで価格が遅い場合は短く再確認してからHTMLを取得する", async () => {
  const mock = setup({ text: "在庫あり 商品詳細情報 管理番号 145000001" }, (state, n) => {
    if (n === 2) state.text = price;
  });
  assert.match((await mock.run("readProductPage")).html, /1,500/u);
  assert.deepEqual(mock.waits, [250, 250]);
});

test("特殊な商品ページは最大2.5秒後に既存のHTML解析に渡す", async () => {
  const mock = setup({ text: "特殊な商品ページ" });
  assert.match((await mock.run("readProductPage")).html, /特殊/u);
  assert.equal(mock.waits.reduce((a, b) => a + b, 0), 2500);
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
  assert.deepEqual(delayed.waits, [250]);
});

test("検索0件の表示はすぐ終了し、未確認の空ページは0件と区別する", async () => {
  const empty = setup({ hit: "該当件数:0件" });
  assert.equal((await empty.run("readSearchPage")).productUrls.length, 0);
  assert.deepEqual(empty.waits, []);
  const unknown = setup({});
  await assert.rejects(unknown.run("readSearchPage"), /読み込みが不完全/u);
  assert.equal(unknown.waits.reduce((a, b) => a + b, 0), 2500);
});

test("登録漏れ照合と旧人気順取得にも無条件の2.5秒待機を残さず、1秒間隔を維持する", () => {
  const audit = readFileSync(new URL("../browser-extension/registration-audit.js", import.meta.url), "utf8");
  const safe = readFileSync(new URL("../browser-extension/safe-background.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /await sleep\(2_500\)/);
  assert.doesNotMatch(audit, /await sleep\(2500\)/);
  assert.match(audit, /if \(!incomplete \|\| attempt === retryDelays.length\) break;[\s\S]*?await sleep\(retryDelays\[attempt\]\)/);
  assert.doesNotMatch(safe, /POPULAR_PAGE_SETTLE_MS/);
  assert.match(source, /const UPDATE_INTERVAL_MS = 1_000/);
  assert.match(audit, /const BATCH_WAIT_MS = 1000/);
});
