import assert from "node:assert/strict";
import test from "node:test";
import { parseProductHtml } from "@/lib/surugaya";
import { normalizeJanCode, parseSurugayaKaitoriJan, withSurugayaJanCode } from "@/lib/surugaya-jan";
import { buildProductSearchText } from "@/lib/search-text";

const url = "https://www.suruga-ya.jp/product/detail/145014538";
const sale = `<h1>ぶらばん！</h1><p>中古 2500円 (税込)</p><p>買取価格 1100円</p>`;
const kaitori = `
  <p>別の商品: 4935066505960</p>
  <div id="detail"><table id="configurations"><tr>
  <td>JAN</td><td> 4560100333065 </td><td>管理番号</td><td>145014538</td>
  <td>発売日</td><td>2006/07/28</td></tr></table></div>`;

test("validates JAN-8 / JAN-13 and normalizes full-width digits", () => {
  assert.equal(normalizeJanCode("４５６０１００３３３０６５"), "4560100333065");
  assert.equal(normalizeJanCode("9638-5074"), "96385074");
  assert.equal(normalizeJanCode("4560100333064"), null);
  assert.equal(normalizeJanCode("0000000000000"), null);
  assert.equal(normalizeJanCode("JAN 4560100333065"), null);
});

test("accepts only an explicit JAN for the same Surugaya management number", () => {
  assert.equal(parseSurugayaKaitoriJan(kaitori, "145014538"), "4560100333065");
  assert.equal(parseSurugayaKaitoriJan(kaitori, "145014539"), null);
  assert.equal(parseSurugayaKaitoriJan(kaitori.replace("4560100333065", "不明"), "145014538"), null);
  assert.equal(parseSurugayaKaitoriJan("<h1>Just a moment</h1>", "145014538"), null);
  assert.equal(parseSurugayaKaitoriJan(kaitori.replace("</tr>", "<td>JAN</td><td>4935066505960</td></tr>"), "145014538"), null);
});

test("enriches the existing price snapshot without replacing price or stock", async () => {
  const product = parseProductHtml(sale);
  const result = await withSurugayaJanCode(product, url, null, async (input) => {
    assert.equal(input, "https://www.suruga-ya.jp/kaitori/kaitori_detail/145014538");
    return new Response(kaitori);
  });
  assert.deepEqual(result, { ...product, janCode: "4560100333065" });
  assert.match(buildProductSearchText(result), /4560100333065/);
});

test("skips network when JAN is already saved or present in the sale details", async () => {
  const product = parseProductHtml(sale);
  let calls = 0;
  const request = async () => { calls++; return new Response(kaitori); };
  assert.equal(await withSurugayaJanCode(product, url, "4560100333065", request), product);
  const direct = { ...product, details: { JANコード: "4560100333065" } };
  assert.equal((await withSurugayaJanCode(direct, url, null, request)).janCode, "4560100333065");
  assert.equal(calls, 0);
});

test("a missing buy page or network error leaves price capture unchanged", async () => {
  const product = parseProductHtml(sale);
  assert.equal(await withSurugayaJanCode(product, url, null, async () => new Response(null, { status: 404 })), product);
  assert.equal(await withSurugayaJanCode(product, url, null, async () => { throw new Error("offline"); }), product);
});
