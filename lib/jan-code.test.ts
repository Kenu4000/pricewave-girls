import assert from "node:assert/strict";
import test from "node:test";
import { detailsWithStoredIdentifiers, needsJanLookup, normalizeJanCode, storedJanCode } from "./jan-code";
import { parseProductHtml, withBuyPageProductIdentifiers } from "./surugaya";
import { buildProductSearchText, productIncludesSearchText } from "./search-text";

const saleUrl = "https://www.suruga-ya.jp/product/detail/145031109";
const saleHtml = `<html><body><h1>DRACU-RIOT!</h1><div>中古 15,500円</div>
  <button>カートに入れる</button><div>買取価格 7,500円</div>
  <table><tr><th>管理番号</th><td>145031109</td><th>型番</th><td>-</td></tr></table></body></html>`;
const buyHtml = `<html><body><h1>DRACU-RIOT!（買取）</h1><p>買取価格 8,000円</p>
  <h3>商品の詳細</h3><table><tr><th>JAN</th><td>4560100333591</td>
  <th>管理番号</th><td>145031109</td><th>発売日</th><td>2012/03/30</td></tr>
  <tr><th>型番</th><td>YSPG-0006</td><th>メーカー</th><td>ゆずソフト</td></tr></table></body></html>`;

test("JANの8桁・13桁チェックディジットと全角数字を検証する", () => {
  for (const code of ["4560100333591", "4560100333065", "4935066505960", "49012347"]) {
    assert.equal(normalizeJanCode(code), code);
  }
  assert.equal(normalizeJanCode("４５６０１００３３３５９１"), "4560100333591");
  assert.equal(normalizeJanCode("4560100333592"), null);
  assert.equal(normalizeJanCode("0000000000000"), null);
  assert.equal(normalizeJanCode("0"), null);
  assert.equal(normalizeJanCode("145031109"), null);
});

test("管理番号一致の買取ページからJANと型番だけを補完する", () => {
  const sale = parseProductHtml(saleHtml);
  const product = withBuyPageProductIdentifiers(sale, saleUrl, buyHtml);
  assert.equal(product.details.JAN, "4560100333591");
  assert.equal(product.modelNumber, "YSPG-0006");
  assert.equal(product.janLookupCompleted, true);
  assert.equal(product.salePrice, sale.salePrice);
  assert.equal(product.buyPrice, sale.buyPrice);
  assert.equal(product.title, sale.title);
  assert.equal(product.stockStatus, sale.stockStatus);
  assert.deepEqual(product.junkItems, sale.junkItems);
});

test("別管理番号・アクセス確認画面を混入させない", () => {
  const sale = parseProductHtml(saleHtml);
  assert.equal(withBuyPageProductIdentifiers(sale, saleUrl, buyHtml.replace("145031109", "145035831")), sale);
  assert.equal(withBuyPageProductIdentifiers(sale, saleUrl, "<title>Just a moment</title>" + buyHtml), sale);
});

test("販売ページで取得できたJANを優先・不正コードは保存しない", () => {
  const sale = parseProductHtml(saleHtml.replace("<th>型番</th><td>-</td>", "<th>JANコード</th><td>4560100333065</td>"));
  assert.equal(sale.details.JAN, "4560100333065");
  assert.equal(withBuyPageProductIdentifiers(sale, saleUrl, buyHtml).details.JAN, "4560100333065");
  const invalid = withBuyPageProductIdentifiers(parseProductHtml(saleHtml), saleUrl, buyHtml.replace("4560100333591", "0"));
  assert.equal(invalid.details.JAN, undefined);
  assert.equal(invalid.janLookupCompleted, true);
});

test("既知JANは追加取得せず、JANが不明だった正常なページは30日後に再確認する", () => {
  const now = new Date("2026-12-19T00:00:00Z");
  assert.equal(needsJanLookup({}, now), true);
  assert.equal(needsJanLookup({ janCode: "4560100333591" }, now), false);
  assert.equal(needsJanLookup({ detailsJson: '{"JAN":"4560100333591"}' }, now), false);
  assert.equal(needsJanLookup({ janLookupAt: new Date("2026-11-20T00:00:00Z") }, now), false);
  assert.equal(needsJanLookup({ janLookupAt: new Date("2026-11-19T00:00:00Z") }, now), true);
  assert.equal(storedJanCode({ detailsJson: '{"JAN":"0"}' }), null);
});

test("後の販売ページにJANがなくても専用列から表示・検索できる", () => {
  const product = { title: "DRACU-RIOT!", janCode: "4560100333591", modelNumber: "YSPG-0006" };
  assert.deepEqual(detailsWithStoredIdentifiers({ "メーカー": "ゆずソフト", "JAN": "0", "型番": "-" }, product), {
    メーカー: "ゆずソフト", JAN: "4560100333591", 型番: "YSPG-0006",
  });
  assert.equal(productIncludesSearchText(product, "４５６０１００３３３５９１"), true);
  assert.equal(productIncludesSearchText(product, "yspg-0006"), true);
  assert.match(buildProductSearchText(product), /4560100333591/u);
});

test("商品詳細情報はJAN行を必ず先頭に表示し、未取得の値は保存しない", async () => {
  const { productDetailsWithJanRow } = await import("./jan-code");
  assert.deepEqual(productDetailsWithJanRow({}, {}), [["JAN", "未取得"]]);
  assert.deepEqual(productDetailsWithJanRow({ "メーカー": "試験ブランド", "JANコード": "0" }, { janCode: "4560100333591" }), [
    ["JAN", "4560100333591"], ["メーカー", "試験ブランド"],
  ]);
  assert.deepEqual(productDetailsWithJanRow({ "JANコード": "４９０１２３４７", "型番": "ABC" }, {}), [
    ["JAN", "49012347"], ["型番", "ABC"],
  ]);
  assert.deepEqual(detailsWithStoredIdentifiers({}, {}), {});
});


test("実際の照合例の買取JANを通常のCloudflareスクリプトがあっても補完する", () => {
  const sale = parseProductHtml('<h1>BALDR MASTERPIECE CHRONICLE</h1><table><tr><th>管理番号</th><td>中古：145059371001</td><th>メーカー</th><td>GIGA</td></tr></table>');
  const url = "https://www.suruga-ya.jp/product/detail/145059371?branch_number=0008";
  const html = '<html><head><title>買取商品</title><script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script></head><body><h3>商品の詳細</h3><table><tr><td>ＪＡＮ</td><td>4935066506820</td><td>管理番号</td><td>145059371</td><td>発売日</td><td>2017/12/22</td></tr></table></body></html>';
  const parsed = withBuyPageProductIdentifiers(sale, url, html);
  assert.equal(parsed.details.JAN, "4935066506820");
  assert.equal(parsed.janLookupCompleted, true);
  assert.equal(withBuyPageProductIdentifiers(sale, url, html.replace("145059371", "145059372")), sale);
  assert.equal(withBuyPageProductIdentifiers(sale, url, html.replace("<body>", '<body><form id="challenge-form"></form>')), sale);
});

test("旧版で未取得と判定された記録を次回の巡回時に1度だけ再照合する", () => {
  const now = new Date("2026-12-21T01:00:00+09:00");
  assert.equal(needsJanLookup({ janLookupAt: new Date("2026-12-20T20:00:00+09:00") }, now), true);
  assert.equal(needsJanLookup({ janLookupAt: new Date("2026-12-21T00:30:00+09:00") }, now), false);
  assert.equal(needsJanLookup({ janCode: "4935066506820" }, now), false);
});
