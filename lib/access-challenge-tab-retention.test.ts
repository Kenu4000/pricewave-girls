import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../browser-extension/background.js", import.meta.url), "utf8");

function setup() {
  const open = new Set<number>();
  const focused: number[] = [];
  const released: number[] = [];
  let next = 0;
  let imports = 0;
  const listener = { addListener() {}, removeListener() {} };
  const ctx = vm.createContext({
    URL, Date, setTimeout, clearTimeout,
    chrome: {
      runtime: { onInstalled: listener, onStartup: listener, onMessage: listener },
      alarms: { onAlarm: listener },
      tabs: {
        async create() { const id = ++next; open.add(id); return { id }; },
        async remove(id: number) { open.delete(id); },
        async update(id: number, props: { active: boolean }) {
          assert.ok(open.has(id));
          assert.equal(props.active, true);
          focused.push(id);
        },
      },
    },
    recordImport() { imports++; },
    releaseManagedTab(id: number) { released.push(id); },
  });
  vm.runInContext(source, ctx);
  vm.runInContext(`
    let kind = "success";
    function observedPage() {
      if (kind === "block") {
        const error = new AccessChallengeError("アクセス確認");
        error.httpStatus = 403;
        throw error;
      }
      if (kind === "challenge") throw new AccessChallengeError("アクセス確認");
      if (kind === "error") throw new Error("通常エラー");
      return { url: "https://www.suruga-ya.jp/product/detail/145000001", html: "<h1>商品</h1>" };
    }
    readProductPage = async () => observedPage();
    readSearchPage = async () => observedPage();
    readBuyPageForJan = async () => null;
    requestLocal = async () => recordImport();
  `, ctx);
  const run = (kind: string, search = false) => vm.runInContext(
    `kind = ${JSON.stringify(kind)}; ${search ? 'readSearchPageAtUrl("https://www.suruga-ya.jp/search")' : 'updateOneProduct({url:"https://www.suruga-ya.jp/product/detail/145000001"})'}`,
    ctx,
  ) as Promise<unknown>;
  return { run, open, focused, released, get imports() { return imports; } };
}

test("商品巡回はアクセス確認の元のタブを保持し手動確認用に表示する", async () => {
  const mock = setup();
  await mock.run("success");
  await assert.rejects(mock.run("error"), /通常エラー/);
  assert.equal(mock.open.size, 0);
  await assert.rejects(mock.run("challenge"), (error: any) =>
    error.manualConfirmationRequired && error.nonSkippable && /タブを残しました/.test(error.message));
  assert.deepEqual([...mock.open], [3]);
  assert.deepEqual(mock.focused, [3]);
  assert.deepEqual(mock.released, [3]);
  assert.equal(mock.imports, 1);
  await mock.run("success");
  assert.deepEqual([...mock.open], [3]);
});

test("自動追加の一覧取得でHTTP制限を検出したタブも閉じず通常の失敗だけ閉じる", async () => {
  const mock = setup();
  await mock.run("success", true);
  await assert.rejects(mock.run("error", true), /通常エラー/);
  await assert.rejects(mock.run("block", true), (error: any) =>
    error.manualConfirmationRequired && error.nonSkippable && error.httpStatus === 403);
  assert.deepEqual([...mock.open], [3]);
  assert.deepEqual(mock.focused, [3]);
  assert.equal(mock.imports, 0);
});

test("読み取り結果が空の場合はアクセス確認と区別し、明確な確認画面では根拠を伝える", async () => {
  let output: unknown = null;
  const listener = { addListener() {}, removeListener() {} };
  const context = vm.createContext({
    URL, Date, setTimeout, clearTimeout,
    chrome: {
      runtime: { onInstalled: listener, onStartup: listener, onMessage: listener },
      alarms: { onAlarm: listener },
      scripting: { async executeScript() { return [{ result: output }]; } },
    },
  });
  vm.runInContext(source, context);
  vm.runInContext("waitForTabComplete = async () => {}; sleep = async () => {};", context);
  await assert.rejects(vm.runInContext("readProductPage(1)", context), (error: any) =>
    /HTMLを読み取れません/.test(error.message) && !error.message.includes("アクセス確認"));
  await assert.rejects(vm.runInContext("readSearchPage(1)", context), /検索結果を読み取れません/);
  output = { isAccessChallenge: true, accessChallengeReason: "ページタイトル: Just a moment", html: "<h1>確認</h1>" };
  await assert.rejects(vm.runInContext("readProductPage(1)", context), /判定: ページタイトル: Just a moment/);
  await assert.rejects(vm.runInContext("readSearchPage(1)", context), /判定: ページタイトル: Just a moment/);
});
