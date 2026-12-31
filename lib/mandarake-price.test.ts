import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync} from "node:fs";
import {mandarakeListingUrl,validateMandarakeRecord,parseMandarakeRecord,mandarakeSeries,type MandarakePricePoint} from "./mandarake-prices";
import {mergeMandarakePrices,mandarakeSeriesPrice} from "./mandarake-price-chart";
import {aggregatePriceChartData} from "./price-chart-data";

const url="https://order.mandarake.co.jp/order/detailPage/item?itemCode=999999999999";
test("手動記録: URL・価格・確認日時を検証",()=>{
  assert.equal(mandarakeListingUrl(url+"&other=abc#x"),url);
  assert.throws(()=>mandarakeListingUrl("https://example.com/order/detailPage/item?itemCode=1"));
  const fixture={productId:1,url,title:"試験用",shopName:"試験店舗",price:1234,condition:"試験状態",availability:"unknown" as const,checkedAt:new Date("2025-01-01T00:00:00Z")};
  assert.equal(validateMandarakeRecord(fixture).price,1234);
  assert.throws(()=>validateMandarakeRecord({...fixture,price:-1}));
  assert.throws(()=>validateMandarakeRecord({...fixture,productId:0}));
  assert.throws(()=>validateMandarakeRecord({...fixture,checkedAt:new Date("invalid")}));
  assert.equal(parseMandarakeRecord(1,{...fixture,checkedAt:fixture.checkedAt.toISOString()}).price,1234);
  assert.throws(()=>parseMandarakeRecord(1,{...fixture,checkedAt:fixture.checkedAt.toISOString(),price:"1234"}));
  assert.throws(()=>parseMandarakeRecord(1,{}));
});
test("まんだらけ価格は既存価格から分離し、売り切れは0円にしない。Viewerと一致",()=>{
  const physical=aggregatePriceChartData([{checkedAt:"2025-01-01T00:00:00Z",salePrice:4000,buyPrice:2000}],"day");
  const offer:MandarakePricePoint={listingId:1,shopName:"試験店舗",condition:"試験状態",price:3000,checkedAt:"2025-01-01T01:00:00Z",availability:"available"};
  const offers:MandarakePricePoint[]=[offer,{...offer,checkedAt:"2025-01-02T00:00:00Z",availability:"sold_out"},{...offer,checkedAt:"2025-01-03T00:00:00Z",price:3500}];
  const points=mergeMandarakePrices(physical,offers,"day");
  assert.equal(points[0].salePrice,4000);
  assert.equal(mandarakeSeriesPrice(points[1],"mandarake-1"),3000);
  assert.equal(mandarakeSeriesPrice(points[2],"mandarake-1"),null);
  assert.equal(mandarakeSeriesPrice(points[3],"mandarake-1"),3500);
  assert.equal(mandarakeSeriesPrice(mergeMandarakePrices([],offers,"week")[0],"mandarake-1"),3500);
  assert.equal(mandarakeSeriesPrice(mergeMandarakePrices([],offers.slice(0,2),"month")[0],"mandarake-1"),null);
  assert.equal(mergeMandarakePrices(physical,[],"day"),physical);
  const context=vm.createContext({renderChart(){},bindChartTooltips(){},esc:(s:unknown)=>String(s),matchMedia:()=>({matches:false})});
  vm.runInContext(readFileSync("viewer/mobile-chart.js","utf8"),context);
  const viewer=vm.runInContext(`viewerMergeMandarakePrices(${JSON.stringify(physical)},${JSON.stringify(offers)},'day')`,context);
  assert.deepEqual(JSON.parse(JSON.stringify(viewer)),points);
  const chart=vm.runInContext(`renderChart([],[],${JSON.stringify(offers)})`,context);
  assert.match(chart,/まんだらけ 掲載価格/);
  assert.match(chart,/data-viewer-chart-series="mandarake-1"/);
  const separated=vm.runInContext(`viewerChartConnectedPath(${JSON.stringify(points)},'mandarake-1',i=>i,n=>n)`,context);
  assert.equal(separated,"M1.0,3000.0 M3.0,3500.0");
  assert.doesNotMatch(vm.runInContext("renderChart([],[],[])",context),/まんだらけ/);
});

test("同一作品の複数出品を同時刻・週・月で独立した系列として保持",()=>{
  const a:MandarakePricePoint={listingId:1,shopName:"A店",condition:"並",price:1000,checkedAt:"2025-01-01T01:00:00Z",availability:"available"};
  const b:MandarakePricePoint={...a,listingId:2,shopName:"B店",price:2000};
  const c={...a,checkedAt:"2025-01-02T00:00:00Z",availability:"sold_out" as const};
  const d={...b,checkedAt:c.checkedAt,price:2100};
  const offers=[a,b,c,d];
  const context=vm.createContext({renderChart(){},bindChartTooltips(){},esc:(s:unknown)=>String(s),matchMedia:()=>({matches:false})});
  vm.runInContext(readFileSync("viewer/mobile-chart.js","utf8"),context);
  for(const mode of ["day","week","month"] as const) {
    const points=mergeMandarakePrices([],offers,mode);
    const latest=points.at(-1)!;
    assert.equal(mandarakeSeriesPrice(latest,"mandarake-1"),null);
    assert.equal(mandarakeSeriesPrice(latest,"mandarake-2"),2100);
    const viewer=vm.runInContext(`viewerMergeMandarakePrices([],${JSON.stringify(offers)},'${mode}')`,context);
    assert.deepEqual(JSON.parse(JSON.stringify(viewer)),points);
  }
  const points=mergeMandarakePrices([],offers,"day");
  assert.equal(mandarakeSeriesPrice(points[0],"mandarake-1"),1000);
  assert.equal(mandarakeSeriesPrice(points[0],"mandarake-2"),2000);
  const series=mandarakeSeries(offers);
  assert.equal(series.length,2);
  assert.notEqual(series[0].color,series[1].color);
  const chart=vm.runInContext(`renderChart([],[],${JSON.stringify(offers)})`,context);
  assert.match(chart,/data-viewer-chart-series="mandarake-1"/);
  assert.match(chart,/data-viewer-chart-series="mandarake-2"/);
  assert.match(chart,/A店/);
  assert.match(chart,/B店/);
  const paths=vm.runInContext(`[viewerChartConnectedPath(${JSON.stringify(points)},'mandarake-1',i=>i,n=>n),viewerChartConnectedPath(${JSON.stringify(points)},'mandarake-2',i=>i,n=>n)]`,context);
  assert.deepEqual(JSON.parse(JSON.stringify(paths)),["M0.0,1000.0","M0.0,2000.0 L1.0,2100.0"]);
});
