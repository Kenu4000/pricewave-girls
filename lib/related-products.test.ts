import assert from "node:assert/strict";
import test from "node:test";
import { prepareRelatedProducts,buildRelatedProductShards,buildRelatedCardShards } from "./related-products-core.mjs";
const catalog=[{id:"s",name:"シリーズ",titles:["作品A","作品B"]}];
const aliases=[["Key","Key","キー"]] as const;
const base={manufacturer:"Key",releaseDate:"2000-01-01",conditionRank:"A",stockStatus:"in_stock"};
test("別版・シリーズ・スタッフ関連を分け、自己・状態重複・発売年だけの一致は除く",()=>{
 const rows=[
 {...base,id:1,title:"作品A [初回限定版]",details:{原画:"原画家",シナリオ:"作家A、作家B"}},
 {...base,id:2,title:"作品A [通常版]",manufacturer:"キー"},
 {...base,id:3,title:"作品B"},
 {...base,id:4,title:"別作品",manufacturer:"別ブランド",details:{シナリオ:"作家A"}},
 {...base,id:5,title:"無関係",manufacturer:"別ブランド"},
 {...base,id:6,title:"作品A [初回限定版]",conditionRank:"B"},
 {...base,id:7,title:"別作品",manufacturer:"別ブランド",conditionRank:"B",details:{シナリオ:"作家A"}},
 ];
 const result=prepareRelatedProducts(rows,catalog,aliases).recommend(1);
 assert.deepEqual(result.versions.map(x=>x.id),[2]);
 assert.deepEqual(result.series.map(x=>x.id),[3]);
 assert.deepEqual(result.related.map(x=>x.id),[4]);
 assert.ok(result.related[0].reasons.some(r=>r.includes("作家A")));
 const shards=buildRelatedProductShards(rows,catalog,aliases);
 assert.deepEqual(shards[1].entries["1"],result);
 assert.equal(buildRelatedCardShards(rows)[4]["4"][0],"別作品");
});
test("同一スタッフが繰り返し記載されても加点は重複しない",()=>{
 const rows=[{id:1,title:"A",details:{原画:"人A、人A"}},{id:2,title:"B",details:{原画:"人A"}},{id:3,title:"C",details:{原画:"人A、人A"}}];
 const result=prepareRelatedProducts(rows,[],[]).recommend(1).related;
 assert.equal(result[0].score,result[1].score);
});

test("実商品に見られる読み仮名と装飾付き版表記を同一作品として分類する",()=>{
 const rows=[{id:1,title:"AIR(エアー)初回限定CD付",manufacturer:"Key"},{id:2,title:"AIR ～Standard Edition～",manufacturer:"Key"}];
 assert.deepEqual(prepareRelatedProducts(rows,[],[]).recommend(1).versions.map(x=>x.id),[2]);
});
