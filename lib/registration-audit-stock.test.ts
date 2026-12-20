import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRequire } from "node:module";
import { registrationAuditExcludedTitle, registrationAuditStockDecision } from "./registration-audit-stock";

test("登録漏れ追加は在庫ありまたは実際に購入可能な別条件の在庫のみ許可する", () => {
  assert.equal(registrationAuditStockDecision({ stockStatus: "in_stock", junkItems: [] }), "available");
  assert.equal(registrationAuditStockDecision({ stockStatus: "out_of_stock", junkItems: [] }), "out_of_stock");
  assert.equal(registrationAuditStockDecision({ stockStatus: "unknown", junkItems: [] }), "unknown");
  for (const sourceType of ["other_shop", "alternate_condition"] as const) {
    const offer = { sourceType, storeName: "試験店舗", price: 300, condition: "中古" };
    assert.equal(registrationAuditStockDecision({ stockStatus: "out_of_stock", junkItems: [offer] }), "available");
    assert.equal(registrationAuditStockDecision({ stockStatus: "unknown", junkItems: [{ ...offer, price: NaN }] }), "unknown");
  }
});

test("登録漏れの在庫判定が永続化よりも前に行われ、通常巡回には適用されない", () => {
  const route = readFileSync("app/api/import/route.ts", "utf8");
  const gate = route.indexOf("if (body.registrationAuditInStockOnly === true)");
  assert.ok(gate >= 0);
  for (const write of ["await syncOtherShopSnapshotFromProductHtml", "await stageProductSnapshot", "await productImportQueue.enqueue"]) {
    assert.ok(gate < route.indexOf(write), write);
  }
});

test("商品名除外の判定が一覧と商品詳細で一致する", () => {
  const policy = createRequire(import.meta.url)("../browser-extension/registration-audit-policy.js");
  for (const title of ["特典", "スペシャル", "体験版", "CG", "cg", "ＣＧ集", "プロモーション", "壁紙", "パッチ", "説明書のみ", "ジャケットのみ", "通常版"]) {
    const expected = title === "通常版" ? null : title.normalize("NFKC").replace(/集$/, "");
    assert.equal(registrationAuditExcludedTitle(title), expected);
    assert.equal(registrationAuditExcludedTitle(title), policy.excludedTitle(title));
  }
  for (const [title, expected] of [
    ["[説明書のみ] 試験作品", "説明書のみ"],
    ["［ｼﾞｬｹｯﾄのみ］試験作品", "ジャケットのみ"],
    ["説明書付き・ジャケット付き 通常版", null],
  ] as const) {
    assert.equal(registrationAuditExcludedTitle(title), expected);
    assert.equal(policy.excludedTitle(title), expected);
  }
});
