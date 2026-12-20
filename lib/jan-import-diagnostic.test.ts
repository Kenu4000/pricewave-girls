import assert from "node:assert/strict";
import test from "node:test";
import { importJanDiagnostic } from "./jan-import-diagnostic";

test("JAN結果は保存済み・新規取得・未掲載・未確認を区別する", () => {
  const saleProduct = { details: {} };
  const acquired = { details: { JAN: "4935066506820" }, janLookupCompleted: true };
  const base = { saleProduct, buyHtmlReceived: false };
  assert.deepEqual(importJanDiagnostic({ ...base, fetched: acquired, buyHtmlReceived: true }), {
    code: "4935066506820", state: "acquired", message: "JAN: 4935066506820（買取ページ）",
  });
  assert.equal(importJanDiagnostic({ ...base, fetched: saleProduct, existing: { janCode: "4935066506820" } }).state, "stored");
  assert.equal(importJanDiagnostic({ ...base, fetched: { ...saleProduct, janLookupCompleted: true } }).state, "not_listed");
  assert.match(importJanDiagnostic({ ...base, fetched: saleProduct, lookupState: "blocked", httpStatus: 429 }).message, /アクセス確認.*HTTP 429/);
  assert.match(importJanDiagnostic({ ...base, fetched: saleProduct, buyHtmlReceived: true }).message, /管理番号/);
  assert.equal(importJanDiagnostic({ ...base, fetched: saleProduct, lookupState: "not_needed" }).state, "not_needed");
});
