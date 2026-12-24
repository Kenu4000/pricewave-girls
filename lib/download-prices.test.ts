import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { parseDownloadOffer, campaignPricePoints, type DownloadCampaignSource, type DownloadPricePoint } from "./download-prices";
import { campaignGamesQuery, fetchCampaignGames, fetchCampaigns, parseSqlRows, selectCampaignUpdates } from "./download-price-sync";
import { mergeDownloadPrices } from "./download-price-chart";
import { aggregatePriceChartData } from "./price-chart-data";

const campaign: DownloadCampaignSource = {id:1,store:"DLsite.com",name:"セール",startAt:"2025-04-02 12:00:00",endAt:"2025-04-10 23:59:59"};
test("DL価格: 明示価格、割引、まとめ買い、ポイントを区別",()=>{
  assert.deepEqual(parseDownloadOffer("1,980円 50%OFF"),{price:1980});
  assert.deepEqual(parseDownloadOffer("￥１，９８０　５０％ＯＦＦ"),{price:1980});
  assert.deepEqual(parseDownloadOffer("50%OFF","",3960),{price:1980,estimated:true});
  assert.equal(parseDownloadOffer("50%OFF"),null);
  assert.deepEqual(parseDownloadOffer("通常販売価格3,960円 50%OFF"),{price:1980,estimated:true});
  assert.deepEqual(parseDownloadOffer("通常価格3,960円 → 1,980円"),{price:1980});
  assert.deepEqual(parseDownloadOffer("通常価格3,960円、セール価格1,980円"),{price:1980});
  assert.deepEqual(parseDownloadOffer("3本で3,000円"),{price:1000,quantity:3,total:3000});
  assert.deepEqual(parseDownloadOffer("6本で10,000円"),{price:1667,quantity:6,total:10000,estimated:true});
  assert.deepEqual(parseDownloadOffer("対象作品","3本選んで3,000円"),{price:1000,quantity:3,total:3000});
  assert.equal(parseDownloadOffer("50%ポイント還元"),null);
  assert.equal(parseDownloadOffer("500円OFF"),null);
  assert.equal(parseDownloadOffer("3本で3,000円OFF"),null);
  assert.equal(parseDownloadOffer("販売価格500円引き"),null);
  assert.equal(parseDownloadOffer("1,000円以上"),null);
  assert.equal(parseDownloadOffer("最大50%OFF","",4000),null);
  assert.equal(parseDownloadOffer("通常価格3,960円"),null);
  assert.equal(parseDownloadOffer("1,000円～2,000円"),null);
  assert.deepEqual(parseDownloadOffer("1,980円 500ポイント還元"),{price:1980});
  assert.deepEqual(parseDownloadOffer("1,980円 50%ポイント還元"),{price:1980});
});
test("同一作品・同一セールの明示的通常価格のみ共有",()=>{
  const points=campaignPricePoints(campaign,["通常価格3,960円","50%OFF"]);
  assert.deepEqual(points,[{price:1980,estimated:true,campaignId:1,store:"DLsite",date:"2025-04-02",endDate:"2025-04-10"}]);
  assert.deepEqual(campaignPricePoints({...campaign,store:"その他"},["1980円"]),[]);
  assert.deepEqual(campaignPricePoints({...campaign,startAt:null},["1980円"]),[]);
  assert.deepEqual(campaignPricePoints(campaign,["50%OFF"]),[]);
});
test("SQL結果表の確認と連続ページ取得",async()=>{
  assert.deepEqual(parseSqlRows('<table><tr><th>pricewave_row</th></tr><tr><td>{"id":1}</td></tr></table>'),[{id:1}]);
  assert.deepEqual(parseSqlRows('<table><tr><th>pricewave_row</th></tr></table>'),[]);
  assert.throws(()=>parseSqlRows('<div>アクセス確認</div>'));
  assert.throws(()=>parseSqlRows('<table><tr><th>pricewave_row</th></tr><tr><td>error</td></tr></table>'));
  assert.deepEqual(await fetchCampaigns(async()=>[campaign,{...campaign,id:2,store:"その他"}]),[campaign]);
  const requests:string[]=[];
  const rows = await fetchCampaignGames(async sql=>{
    requests.push(sql);
    return requests.length===1?Array.from({length:1000},(_,i)=>({campaignId:1,gameId:i+1,contents:["1980円"]})):[{campaignId:1,gameId:1001,contents:["50%OFF"]}];
  },[1]);
  assert.equal(rows.length,1001);
  assert.match(requests[1],/> \(1,1000\)/);
  assert.match(campaignGamesQuery([1],0,0),/GROUP BY cg.campaign,cg.game/);
  await assert.rejects(fetchCampaignGames(async()=>[{campaignId:2,gameId:1,contents:["1980円"]}],[1]));
});
test("差分同期: 新規・最近・変更・古い未確認、同日再開",()=>{
  const now=new Date("2026-12-24T04:00:00Z");
  const recent={...campaign,id:2,endAt:"2026-12-20"};
  const changed={...campaign,id:3,name:"訂正"};
  const ancient={...campaign,id:4};
  const previous=[
    {...campaign,syncedAt:now},
    {...recent,syncedAt:new Date("2026-12-23T00:00:00Z")},
    {...changed,name:"以前",syncedAt:now},
    {...ancient,syncedAt:new Date("2026-01-01T00:00:00Z")},
  ];
  assert.deepEqual(selectCampaignUpdates([campaign,recent,changed,ancient,{...campaign,id:5}],previous,now).map(c=>c.id),[5,3,2,4]);
});
test("既存価格の保持、DLのみ、同日最安、週・月の最終観測、Viewer一致",()=>{
  const physical=aggregatePriceChartData([{checkedAt:"2025-05-01T00:00:00Z",salePrice:4000,buyPrice:2000}],"day");
  const offers:DownloadPricePoint[]=[
    {campaignId:1,date:"2025-04-02",endDate:null,store:"FANZA",price:1980},
    {campaignId:2,date:"2025-04-02",endDate:null,store:"FANZA",price:1000,quantity:3,total:3000},
    {campaignId:3,date:"2025-04-03",endDate:null,store:"FANZA",price:1500},
    {campaignId:4,date:"2025-04-02",endDate:null,store:"DLsite",price:1200},
  ];
  const day=mergeDownloadPrices(physical,offers,"day");
  assert.equal(day.length,3);
  assert.equal(day[0].dlFanza,1000);
  assert.equal(day[0].downloadOffers?.dlFanza?.quantity,3);
  assert.equal(day[0].dlDlsite,1200);
  assert.equal(day[2].salePrice,4000);
  assert.equal(mergeDownloadPrices([],offers,"month")[0].dlFanza,1500);
  assert.equal(mergeDownloadPrices([],offers,"week")[0].dlFanza,1500);
  const context=vm.createContext({renderChart(){},bindChartTooltips(){},esc:(s:unknown)=>String(s),matchMedia:()=>({matches:false})});
  vm.runInContext(readFileSync("viewer/mobile-chart.js","utf8"),context);
  const viewer = vm.runInContext(`viewerMergeDownloadPrices(${JSON.stringify(physical)},${JSON.stringify(offers)},'day')`,context);
  assert.deepEqual(JSON.parse(JSON.stringify(viewer)),JSON.parse(JSON.stringify(day.map(p=>({...p,condition:p.key.startsWith("dl-")?undefined:p.condition,conditionRank:p.key.startsWith("dl-")?undefined:p.conditionRank,isTimeSale:p.key.startsWith("dl-")?undefined:p.isTimeSale})))));
  const chart=vm.runInContext(`renderChart([], ${JSON.stringify(offers)})`,context);
  assert.match(chart,/FANZA DL/);
  assert.match(chart,/過去最安/);
  assert.match(chart,/3本で3,000円/);
  assert.match(chart,/data-viewer-chart-series="dlFanza"/);
});
