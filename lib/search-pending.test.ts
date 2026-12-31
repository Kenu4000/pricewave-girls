import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildSearchPath } from "./search-form-navigation";

test("検索遷移は従来のGET形式と同じ全条件・空値・エンコードを維持する",()=>{
  const fields=new FormData();
  fields.append("name","みずいろ + JAN&旧版");
  fields.append("brand","");
  fields.append("sort","updated-desc");
  fields.append("crawlInterval","3");
  fields.append("detailLabel","原画");
  fields.append("detailValue","A/B");
  fields.append("detailValue","C");
  const url=buildSearchPath("/products",fields,"http://localhost:3000/products?page=2");
  const parsed=new URL(url,"http://localhost:3000");
  assert.equal(parsed.pathname,"/products");
  assert.equal(parsed.searchParams.get("name"),"みずいろ + JAN&旧版");
  assert.equal(parsed.searchParams.get("brand"),"");
  assert.equal(parsed.searchParams.get("sort"),"updated-desc");
  assert.equal(parsed.searchParams.get("crawlInterval"),"3");
  assert.deepEqual(parsed.searchParams.getAll("detailValue"),["A/B","C"]);
  assert.equal(parsed.searchParams.has("page"),false);
  const changeFields=new FormData();changeFields.set("q","作品名");
  assert.equal(buildSearchPath("/changes",changeFields,"http://localhost:3000/changes"),"/changes?q=%E4%BD%9C%E5%93%81%E5%90%8D");
});

test("メインの商品検索・価格変更絞り込みは遷移中の実際の状態を共有する",()=>{
  const form=readFileSync("components/SearchPendingForm.tsx","utf8");
  for(const path of ["app/products/page.tsx","app/changes/page.tsx"]){
    const source=readFileSync(path,"utf8");
    assert.match(source,/<SearchPendingForm action="\/(products|changes)"/u);
    assert.match(source,/<SearchSubmitButton/u);
  }
  assert.match(form,/useTransition\(\)/u);
  assert.match(form,/if\(pending\)return/u);
  assert.match(form,/startTransition\(\(\)=>/u);
  assert.match(form,/router\.refresh\(\)/u);
  assert.match(form,/router\.push\(target\)/u);
  assert.match(form,/disabled=\{pending\}/u);
  assert.match(form,/role="status"/u);
  assert.match(form,/検索中…/u);
  assert.doesNotMatch(form,/setTimeout/u);
});

test("Viewerは索引の遅延取得から結果描画まで検索中を表示し、失敗も明示する",()=>{
  const ui=readFileSync("viewer/mobile-search.js","utf8");
  const loader=readFileSync("viewer/lazy-data.js","utf8");
  assert.match(ui,/showSearchStatus\(form, '検索中… 商品データを照合しています', true\);[\s\S]*await waitForSearchPaint\(\);[\s\S]*await globalThis\.PricewaveViewerData\.ensureSearchIndex\(\);[\s\S]*globalThis\.renderProducts\(\);/u);
  assert.match(ui,/submit\.disabled = pending/u);
  assert.match(ui,/form\.dataset\.searchPending === 'true'/u);
  assert.match(ui,/location\.hash !== requestedHash/u);
  assert.match(ui,/全文検索データの読み込みに失敗しました/u);
  assert.match(ui,/finally \{[\s\S]*showSearchStatus\(form, '', false\)/u);
  assert.doesNotMatch(loader,/form\.requestSubmit/u);
});
