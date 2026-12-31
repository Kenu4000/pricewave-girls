import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const appSource = readFileSync(
  new URL("../viewer/app.js", import.meta.url),
  "utf8",
);
const htmlSource = readFileSync(
  new URL("../viewer/index.html", import.meta.url),
  "utf8",
);
const publisherSource = readFileSync(
  new URL("../scripts/publish-viewer.mjs", import.meta.url),
  "utf8",
);

test("GitHub Pages閲覧版のJavaScriptを構文解析できる", () => {
  assert.doesNotThrow(() => new vm.Script(appSource));
});

test("閲覧版はローカルAPIではなく静的JSONだけを読む", () => {
  assert.match(appSource, /\.\/data\/index\.json/u);
  assert.match(appSource, /\.\/data\/products\//u);
  assert.doesNotMatch(appSource, /\/api\//u);
  assert.doesNotMatch(appSource, /localhost:3000/u);
});

test("閲覧版HTMLはキャッシュキー付きでも相対パスで静的アセットを読む", () => {
  assert.match(htmlSource, /href="\.\/styles\.css(?:\?v=[^"]+)?"/u);
  assert.match(htmlSource, /src="\.\/app\.js(?:\?v=[^"]+)?"/u);
});

test("公開スクリプトは専用gh-pagesブランチだけをforce更新する", () => {
  assert.match(publisherSource, /HEAD:gh-pages/u);
  assert.match(publisherSource, /--force/u);
  assert.doesNotMatch(publisherSource, /HEAD:main/u);
});

test("Windowsではnpm.cmdをcmd.exe経由で起動する", () => {
  assert.match(publisherSource, /process\.platform === "win32"/u);
  assert.match(publisherSource, /process\.env\.ComSpec \|\| "cmd\.exe"/u);
  assert.match(publisherSource, /\["\/d", "\/s", "\/c", "npm\.cmd", \.\.\.args\]/u);
  assert.doesNotMatch(
    publisherSource,
    /const npmCommand = process\.platform === "win32" \? "npm\.cmd" : "npm"/u,
  );
});

test("公開スクリプトは子プロセス起動自体の失敗も報告する", () => {
  assert.match(publisherSource, /result\.error \|\| result\.status !== 0/u);
  assert.match(publisherSource, /result\.error\.message/u);
});

test("Viewerは同一タイトルの別IDの履歴をグラフと履歴表へ統合する", () => {
  assert.match(appSource, /related-price-histories\.json/u);
  assert.match(appSource, /candidate\.product\?\.title === product\.title/u);
  assert.match(appSource, /renderChart\(histories,downloadResult\.prices,mandarakePrices\)/u);
  assert.match(appSource, /filterHistoryRows\(histories\)/u);
});

test("Viewerの商品詳細情報は未取得でもJAN行を表示し専用列を優先する", () => {
  const ctx = vm.createContext({
    document: { querySelector: () => ({}) },
    fetch: () => new Promise(() => {}),
  });
  vm.runInContext(appSource, ctx);
  const details = (product: unknown) => JSON.parse(JSON.stringify(ctx.viewerProductDetails(product)));
  assert.deepEqual(details({}), [["JAN", "未取得"]]);
  assert.deepEqual(details({ janCode: "4560100333591", details: { "JANコード": "49012347", "メーカー": "試験ブランド" } }), [
    ["JAN", "4560100333591"], ["メーカー", "試験ブランド"],
  ]);
  assert.deepEqual(details({ details: { JAN: "0", "JANコード": "４９０１２３４７", __pricewave_test: "非表示" } }), [["JAN", "49012347"]]);
  assert.deepEqual(details({ janCode: "4560100333592" }), [["JAN", "未取得"]]);
  assert.match(appSource, /const details=viewerProductDetails\(p\)/u);
  const detailLinks = readFileSync(new URL("../viewer/detail-filter-links.js", import.meta.url), "utf8");
  assert.match(detailLinks, /label === 'JAN' && value === '未取得'\) return/u);
});
