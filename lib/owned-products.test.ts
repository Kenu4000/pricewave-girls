import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { OWNED_PRODUCTS_STORAGE_KEY, parseOwnedIds, setOwnedProduct } from "./owned-products";

const appSource = readFileSync("viewer/app.js","utf8");
const read = (path:string) => readFileSync(path,"utf8");

test("所持情報は40件を超えても失われず、重複や不正値を除く", () => {
  const ids = Array.from({length: 125},(_,i)=>i+1);
  assert.deepEqual(parseOwnedIds(JSON.stringify([...ids, 3, 0, -1, "4", null, {}, 1.2])), ids);
  assert.deepEqual(parseOwnedIds("破損"), []);
  assert.deepEqual(parseOwnedIds(null), []);
  assert.deepEqual(setOwnedProduct(ids, 126, true), [126,...ids]);
  assert.deepEqual(setOwnedProduct(ids, 1, true), ids);
  assert.deepEqual(setOwnedProduct(ids, 1, false), ids.slice(1));
  assert.notEqual(OWNED_PRODUCTS_STORAGE_KEY, "pricewave:recently-viewed-products");
});

test("Viewerが同じ所持IDの正規化・登録・解除を行い、履歴上限を適用しない", () => {
  const ctx = vm.createContext({
    document:{ querySelector:()=>({}) },
    fetch:()=>new Promise(()=>{}),
  });
  vm.runInContext(appSource,ctx);
  const raw=JSON.stringify([...Array.from({length:125},(_,i)=>i+1),1,null,0,"8",7.1]);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.parseOwnedIds(raw))),parseOwnedIds(raw));
  for(const [id,owned] of [[20,true],[126,true],[20,false]] as const){
    const ids=parseOwnedIds(raw);
    assert.deepEqual(JSON.parse(JSON.stringify(ctx.setOwnedProduct(ids,id,owned))),setOwnedProduct(ids,id,owned));
  }
  assert.match(appSource,/OWNED_PRODUCTS_STORAGE_KEY = 'pricewave:owned-products'/);
});

test("所持一覧のViewerルートは商品一覧を読み込んでから所持商品のみを描画する", async () => {
  const state={data:{splitData:true,products:[],priceChanges:[]},query:"以前の検索語"};
  const app={innerHTML:""};
  const requested:string[]=[];
  let ownedCalls=0,searchCalls=0;
  const ctx=vm.createContext({
    state,app,location:{hash:"#/owned"},Request,CustomEvent,
    async fetch(path:string){requested.push(path);if(path.endsWith("search-index.json"))searchCalls++;
      return {ok:true,json:async()=>path.endsWith("products.json")?{products:[{id:1},{id:2}]}:{priceChanges:[]}};},
    route(){},renderOwnedProducts(){ownedCalls++;assert.equal(state.data.products.length,2);},
    renderHistory(){throw new Error("wrong route");},renderProducts(){throw new Error("wrong route");},
    renderChanges(){throw new Error("wrong route");},renderProduct(){throw new Error("wrong route");},
    updateCountdown(){},dispatchEvent(){},console,
  });
  vm.runInContext(read("viewer/lazy-data.js"),ctx);
  await vm.runInContext("route()",ctx);
  assert.equal(ownedCalls,1);
  assert.equal(searchCalls,0);
  assert.ok(requested.includes("./data/products.json"));
  assert.match(appSource,/ids\.map\(id => byId\.get\(id\)\)\.filter\(Boolean\)/);
});

test("メインとViewerに所持済みトグル・所持一覧・履歴と並ぶ導線があり、個人情報を公開しない",()=>{
  const layout=read("app/layout.tsx");
  assert.match(layout,/className="history-nav-group"[\s\S]*href="\/history">履歴[\s\S]*href="\/owned">所持一覧/);
  assert.match(read("app/products/[id]/page.tsx"),/<OwnedProductButton key=\{product.id\} productId=\{product.id\}/);
  assert.match(read("components/OwnedProductButton.tsx"),/aria-pressed=\{owned === true\}/);
  assert.match(read("app/owned/OwnedProducts.tsx"),/ids\?\.slice\(\(currentPage - 1\) \* PAGE_SIZE, currentPage \* PAGE_SIZE\)/);
  const html=read("viewer/index.html");
  assert.match(html,/<div class="history-nav-group">[\s\S]*href="#\/history">履歴[\s\S]*href="#\/owned">所持一覧/);
  assert.match(appSource,/data-owned-product="\$\{p.id\}"/);
  assert.match(appSource,/bindViewerOwnedButton\(p.id\)/);
  assert.doesNotMatch(read("scripts/export-viewer-data.ts"),/owned-products|OWNED_PRODUCTS_STORAGE_KEY/);
});
