import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import {
  PRODUCT_CRAWL_SOURCE_DETAIL_KEY,
  applyCanonicalCrawlFallback,
  applySelectedCrawlSourceOffer,
  productCrawlUrl,
  normalizeSurugayaCrawlSourceUrl,
  resolveProductCrawlSourceUrl,
} from "./product-crawl-source";
import {
  PRODUCT_CONDITION_DETAIL_KEY,
  PRODUCT_CONDITION_RANK_DETAIL_KEY,
} from "./product-title-condition";
import { parseProductHtml, type FetchedProduct } from "./surugaya";
import { productConditionStateFromFetched, withProductStateStorageMarkers } from "./time-sale";

function fetchedProduct(): FetchedProduct {
  return {
    title: "智代アフター ～It’s a Wonderful Life～ PerfectEdition",
    imageUrl: null,
    managementNumber: "145045023",
    manufacturer: "Key",
    releaseDate: "2014/09/26",
    listPrice: 5280,
    modelNumber: "VA-00169D",
    category: "Windows 8/8.1",
    details: { メーカー: "Key" },
    junkItems: [],
    salePrice: null,
    buyPrice: 14000,
    stockStatus: "out_of_stock",
  };
}

const otherShopsHtml = `
  <html><body><table>
    <tr>
      <td>22,540円</td>
      <td><a href="/product/detail/145045023?branch_number=1000&amp;tenpo_cd=400464">中古BOOK欠品</a></td>
      <td>駿河屋柏青葉台店</td>
    </tr>
    <tr>
      <td>23,000円</td>
      <td><a href="/product/detail/145045023?branch_number=9202&amp;tenpo_cd=400394">中古【箱不備（大）（汚れ等イタミ有り）】</a></td>
      <td>駿河屋日本橋オタロード店</td>
    </tr>
  </table></body></html>
`;

const productHtml = `
  <html><body>
    <h1>智代アフター ～It’s a Wonderful Life～ PerfectEdition</h1>
    <p>申し訳ございません。品切れ中です。</p>
    <textarea id="pricewave-other-shops-data">${otherShopsHtml}</textarea>
  </body></html>
`;

test("店舗コードだけのURLからbranch_number付き個体URLを解決する", () => {
  assert.equal(
    resolveProductCrawlSourceUrl(
      "https://www.suruga-ya.jp/product/detail/145045023?tenpo_cd=400464",
      productHtml,
    ),
    "https://www.suruga-ya.jp/product/detail/145045023?tenpo_cd=400464&branch_number=1000",
  );
});

test("店舗個体URLは不要なクエリを落として店舗識別子だけ保持する", () => {
  assert.equal(
    normalizeSurugayaCrawlSourceUrl(
      "https://suruga-ya.jp/product/detail/145045023?foo=bar&branch_number=1000&tenpo_cd=400464",
    ),
    "https://www.suruga-ya.jp/product/detail/145045023?tenpo_cd=400464&branch_number=1000",
  );
});

test("選択店舗のBOOK欠品をランクB価格として主履歴へ反映する", () => {
  const sourceUrl =
    "https://www.suruga-ya.jp/product/detail/145045023?branch_number=1000&tenpo_cd=400464";
  const applied = applySelectedCrawlSourceOffer(fetchedProduct(), sourceUrl, productHtml);

  assert.equal(applied.salePrice, 22540);
  assert.equal(applied.stockStatus, "in_stock");
  assert.equal(applied.details[PRODUCT_CONDITION_DETAIL_KEY], "BOOK欠品");
  assert.equal(applied.details[PRODUCT_CONDITION_RANK_DETAIL_KEY], "B");
});

test("状態文字列へHTML断片が混入してもBOOK欠品だけを保存する", () => {
  const malformedOtherShopsHtml = `
    <html><body><table><tr>
      <td>22,540円</td>
      <td><a href="/product/detail/145045023?branch_number=1000&amp;tenpo_cd=400464">&amp;nbsp;BOOK欠品&quot;&gt; 中古&amp;nbsp;BOOK欠品 &lt;span class=&quot;text-price-detail price-buy&quot;&gt;</a></td>
      <td>駿河屋柏青葉台店</td>
    </tr></table></body></html>
  `;
  const malformedProductHtml = `
    <html><body>
      <textarea id="pricewave-other-shops-data">${malformedOtherShopsHtml}</textarea>
    </body></html>
  `;
  const sourceUrl =
    "https://www.suruga-ya.jp/product/detail/145045023?branch_number=1000&tenpo_cd=400464";
  const applied = applySelectedCrawlSourceOffer(fetchedProduct(), sourceUrl, malformedProductHtml);

  assert.equal(applied.salePrice, 22540);
  assert.equal(applied.details[PRODUCT_CONDITION_DETAIL_KEY], "BOOK欠品");
  assert.equal(applied.details[PRODUCT_CONDITION_RANK_DETAIL_KEY], "B");
});

test("巡回元URLマーカーは商品詳細表示用の情報と分離できる", () => {
  const sourceUrl = normalizeSurugayaCrawlSourceUrl(
    "https://www.suruga-ya.jp/product/detail/145045023?branch_number=1000&tenpo_cd=400464",
  );
  const product = fetchedProduct();
  product.details[PRODUCT_CRAWL_SOURCE_DETAIL_KEY] = sourceUrl;
  assert.equal(product.details[PRODUCT_CRAWL_SOURCE_DETAIL_KEY], sourceUrl);
});

const canonicalUrl = "https://www.suruga-ya.jp/product/detail/145045023";
const savedOffer = canonicalUrl + "?tenpo_cd=400464&branch_number=1000";

test("過去にランクB個体を選択しても次回巡回はクエリなしの商品ページを開く", () => {
  const details = JSON.stringify({ [PRODUCT_CRAWL_SOURCE_DETAIL_KEY]: savedOffer });
  assert.equal(productCrawlUrl(canonicalUrl, details), canonicalUrl);
  assert.equal(productCrawlUrl(savedOffer, details), canonicalUrl);
});

test("通常品再入荷時は以前のランクB個体がまだ販売中でも通常品を保存する", () => {
  const html = `<html><body><h1>テスト商品</h1><div>中古 25,000円 (税込)</div>
    <button>カートに入れる</button>
    <textarea id="pricewave-other-shops-data">${otherShopsHtml}</textarea></body></html>`;
  const parsed = withProductStateStorageMarkers(html, parseProductHtml(html));
  const result = applyCanonicalCrawlFallback(parsed, savedOffer, html);
  assert.equal(result.salePrice, 25000);
  assert.equal(result.stockStatus, "in_stock");
  assert.deepEqual(productConditionStateFromFetched(result), { condition: null, conditionRank: "A" });
  assert.equal(result.details[PRODUCT_CRAWL_SOURCE_DETAIL_KEY], undefined);
});

test("主商品が品切れなら現在も確認できる以前の個体だけを代替として使用する", () => {
  const result = applyCanonicalCrawlFallback(fetchedProduct(), savedOffer, productHtml);
  assert.equal(result.salePrice, 22540);
  assert.equal(result.details[PRODUCT_CONDITION_RANK_DETAIL_KEY], "B");
  assert.equal(result.details[PRODUCT_CRAWL_SOURCE_DETAIL_KEY], savedOffer);
  const absent = applyCanonicalCrawlFallback(fetchedProduct(), savedOffer, "<html><body>品切れ</body></html>");
  assert.equal(absent.salePrice, null);
  assert.equal(absent.stockStatus, "out_of_stock");
});

test("状態リンクがランクB単独でも通常扱いにしない", () => {
  const html = productHtml.replace("中古BOOK欠品", "ランクB");
  const result = applyCanonicalCrawlFallback(fetchedProduct(), savedOffer, html);
  assert.equal(result.salePrice, 22540);
  assert.equal(result.details[PRODUCT_CONDITION_DETAIL_KEY], "ランクB");
  assert.equal(result.details[PRODUCT_CONDITION_RANK_DETAIL_KEY], "B");
});

test("店舗指定なしの取込は旧個体の強制適用ではなく正規ページ優先を使用する", async () => {
  const source = await readFile(new URL("../app/api/import/route.ts", import.meta.url), "utf8");
  assert.match(source, /const requestedSourceUrl = hasSurugayaCrawlSourceSelector\(sourceUrl\)\s*\? sourceUrl\s*: null;/u);
  assert.match(source, /applyCanonicalCrawlFallback\(withState, existingSourceUrl, html\)/u);
  const list = await readFile(new URL("../app/api/products/route.ts", import.meta.url), "utf8");
  const single = await readFile(new URL("../app/api/products/[id]/crawl-source/route.ts", import.meta.url), "utf8");
  for (const route of [list, single]) assert.match(route, /productCrawlUrl\(product\.surugayaUrl, product\.detailsJson\)/u);
});
