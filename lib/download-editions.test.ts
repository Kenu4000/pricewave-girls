import assert from "node:assert/strict";
import test from "node:test";
import { buildIndex, matchEdition, snapshotEntry, storefronts } from "./download-editions.mjs";
import type { CatalogRow } from "./download-editions.mjs";

const row:CatalogRow={id:1,title:"Example Game",brand:"Studio A",releaseDate:"2001-02-03",model:"PC",steam_id:"1234"};
const product={id:10,title:"Windowsソフト Example Game 初回版",manufacturer:"Studio A",releaseDate:"2001/2/3"};
const stamp="2026-12-17T00:00:00Z";
test("download matching requires compatible title, brand and date",()=>{
 const index=buildIndex([row]);
 const match=matchEdition(product,index,stamp);
 assert.equal(match.status,"listed");
 assert.equal(match.sourceId,1);
 assert.equal(match.links.length,1);
 assert.equal(matchEdition({...product,releaseDate:"2020-01-01"},index,stamp).status,"ambiguous");
 assert.equal(matchEdition({...product,manufacturer:"Other"},index,stamp).status,"ambiguous");
 assert.equal(matchEdition({...product,title:"Example Game 2"},index,stamp).status,"unmatched");
 assert.equal(matchEdition({...product,manufacturer:null},index,stamp).status,"listed");
 assert.equal(matchEdition({...product,manufacturer:null,releaseDate:null},index,stamp).status,"ambiguous");
});
test("download status distinguishes unavailable metadata from an ambiguous match",()=>{
 assert.equal(matchEdition(product,buildIndex([{...row,steam_id:null}]),stamp).status,"not_listed");
 assert.equal(matchEdition(product,buildIndex([{...row,model:"PS4"}]),stamp).status,"unmatched");
 assert.equal(matchEdition(product,buildIndex([row,{...row,id:2}]),stamp).status,"ambiguous");
});
test("storefront links only use valid identifiers and digital sales categories",()=>{
 assert.equal(storefronts({...row,steam_id:null,dmm:"test",dmm_genre:"mono",dmm_genre_2:"pcgame"}).length,0);
 assert.equal(storefronts({...row,steam_id:null,dlsite_domain:"pro",dlsite_id:"VJ000001"}).length,1);
 assert.equal(storefronts({...row,steam_id:null,dlsite_domain:"invalid",dlsite_id:"VJ000001"}).length,0);
 assert.equal(storefronts({...row,steam_id:null,dmm:"test",dmm_genre:"digital",dmm_genre_2:"pcgame"}).length,1);
 assert.equal(storefronts({...row,steam_id:"https://example.com"}).length,0);
});
test("snapshot entries are rejected if product identity changed",()=>{
 const match=matchEdition(product,buildIndex([row]),stamp);
 const snapshot={checkedAt:stamp,products:{"10":match}};
 assert.equal(snapshotEntry(snapshot,{...product,title:"Other"}),null);
 assert.equal(snapshotEntry(snapshot,product),match);
});

test("brand reading and parenthesized aliases require matching release day",()=>{
 const changed={...row,brand:"Studio A(スタジオエー)",brandReading:"すたじおえー"};
 const idx=buildIndex([changed]);
 assert.equal(matchEdition({...product,title:"Example Game [豪華限定版]",manufacturer:"スタジオエー"},idx,stamp).status,"listed");
 assert.equal(matchEdition({...product,title:"Example Game [豪華限定版]",manufacturer:"すたじおえー"},idx,stamp).status,"listed");
 assert.equal(matchEdition({...product,manufacturer:"スタジオエー",releaseDate:"2001-02-04"},idx,stamp).status,"ambiguous");
 assert.equal(matchEdition({...product,manufacturer:"別ブランド"},idx,stamp).status,"ambiguous");
 assert.equal(matchEdition({...product,manufacturer:"スタジオエー"},buildIndex([changed,{...changed,id:2}]),stamp).status,"ambiguous");
 assert.equal(matchEdition({...product,title:"Example Game 2",manufacturer:"スタジオエー"},idx,stamp).status,"unmatched");
});

test("retailer title reading must be explicitly confirmed by matching source reading, brand and release date",()=>{
  const source:CatalogRow={id:16212,title:"DRACU-RIOT!",reading:"ドラクリオット",brand:"ゆずソフト",releaseDate:"2012-03-30",model:"PC",dmm:"russ_0169",dmm_genre:"digital",dmm_genre_2:"pcgame",steam_id:"1340140"};
  const item={id:31825,title:"DRACU-RIOT!(ドラクリオット)",manufacturer:"ゆずソフト",releaseDate:"2012-03-30"};
  const idx=buildIndex([source]);
  const match=matchEdition(item,idx,stamp);
  assert.equal(match.status,"listed");
  assert.equal(match.sourceId,16212);
  assert.deepEqual(match.links.map(l=>l.store),["FANZA","Steam"]);
  assert.equal(matchEdition({...item,title:"DRACU-RIOT!（どらくりおっと） [初回版]"},idx,stamp).status,"listed");
  assert.equal(matchEdition({...item,title:"DRACU-RIOT! (リメイク)"},idx,stamp).status,"unmatched");
  assert.equal(matchEdition({...item,title:"DRACU-RIOT! (完全版)"},idx,stamp).status,"unmatched");
  assert.equal(matchEdition({...item,manufacturer:"別ブランド"},idx,stamp).status,"ambiguous");
  assert.equal(matchEdition({...item,releaseDate:"2012-03-31"},idx,stamp).status,"ambiguous");
  assert.equal(matchEdition({...item,releaseDate:null},idx,stamp).status,"unmatched");
  assert.equal(matchEdition(item,buildIndex([{...source,reading:null}]),stamp).status,"unmatched");
  assert.equal(matchEdition(item,buildIndex([source,{...source,id:99999}]),stamp).status,"ambiguous");
  // An exact catalog title remains authoritative, rather than the phonetic fallback.
  assert.equal(matchEdition(item,buildIndex([source,{...source,id:99999,title:item.title}]),stamp).sourceId,99999);
});

test("explicitly delimited subtitle omissions use only unique brand and release-date matches",()=>{
  const source:CatalogRow={id:7535,title:"ぶらばん! ～The bonds of melody～",reading:"ブラバンザボンズオブメロディー",brand:"ゆずソフト",releaseDate:"2006-07-28",model:"PC",dmm:"russ_0072",dmm_genre:"digital",dmm_genre_2:"pcgame"};
  const item={id:2316,title:"ぶらばん！",manufacturer:"ゆずソフト",releaseDate:"2006-07-28"};
  const idx=buildIndex([source]);
  assert.equal(matchEdition(item,idx,stamp).status,"listed");
  assert.equal(matchEdition(item,idx,stamp).sourceId,7535);
  assert.deepEqual(matchEdition(item,idx,stamp).links.map(l=>l.store),["FANZA"]);
  assert.equal(matchEdition({...item,manufacturer:"別ブランド"},idx,stamp).status,"ambiguous");
  assert.equal(matchEdition({...item,releaseDate:"2006-07-29"},idx,stamp).status,"ambiguous");
  assert.equal(matchEdition({...item,releaseDate:null},idx,stamp).status,"unmatched");
  assert.equal(matchEdition(item,buildIndex([source,{...source,id:999,title:"ぶらばん! ～Another melody～"}]),stamp).status,"ambiguous");
  assert.equal(matchEdition({...item,title:"ぶらばん! ～Another melody～"},idx,stamp).status,"unmatched");
  assert.equal(matchEdition(item,buildIndex([{...source,title:"ぶらばん! ～ファンディスク～"}]),stamp).status,"unmatched");
  assert.equal(matchEdition(item,buildIndex([{...source,title:"ぶらばん! ～Episode 2～"}]),stamp).status,"unmatched");
  assert.equal(matchEdition(item,buildIndex([{...source,title:"ぶらばん! ～2～"}]),stamp).status,"unmatched");
  assert.equal(matchEdition(item,buildIndex([source,{...source,id:999,title:"ぶらばん!"}]),stamp).sourceId,999);
  assert.equal(matchEdition(item,buildIndex([{...source,title:"ぶらばん! -The bonds of melody-"}]),stamp).sourceId,7535);
  assert.equal(matchEdition({...item,title:source.title},buildIndex([{...source,title:"ぶらばん!"}]),stamp).sourceId,7535);
});

test("a retailer's full kana title matches a unique explicitly registered English-title reading",()=>{
 const source:CatalogRow={id:17371,title:"BALDR SKY Zero -バルドスカイゼロ-",reading:"バルドスカイゼロ",brand:"戯画",releaseDate:"2013-09-27",model:"PC",dmm:"587apc10370",dmm_genre:"mono",dmm_genre_2:"pcgame"};
 const item={id:31158,title:"バルドスカイ ゼロ[初回版]",manufacturer:"戯画",releaseDate:"2013-09-27"};
 const idx=buildIndex([source]);
 const match=matchEdition(item,idx,stamp);
 assert.equal(match.sourceId,17371);
 assert.equal(match.status,"not_listed");
 assert.deepEqual(match.links,[]);
 assert.equal(matchEdition({...item,title:"ばるどすかい ゼロ"},idx,stamp).sourceId,17371);
 assert.equal(matchEdition({...item,title:"バルドスカイ"},idx,stamp).status,"unmatched");
 assert.equal(matchEdition({...item,title:"バルドスカイ ゼロ2"},idx,stamp).status,"unmatched");
 assert.equal(matchEdition({...item,title:"バルドスカイ ゼロ ファンディスク"},idx,stamp).status,"unmatched");
 assert.equal(matchEdition({...item,releaseDate:"2013-09-28"},idx,stamp).status,"ambiguous");
 assert.equal(matchEdition({...item,manufacturer:"別ブランド"},idx,stamp).status,"ambiguous");
 assert.equal(matchEdition({...item,releaseDate:null},idx,stamp).status,"unmatched");
 assert.equal(matchEdition(item,buildIndex([{...source,reading:null}]),stamp).status,"unmatched");
 assert.equal(matchEdition(item,buildIndex([{...source,title:"別の漢字作品"}]),stamp).status,"ambiguous");
 assert.equal(matchEdition(item,buildIndex([source,{...source,id:9999,title:"別の漢字作品"}]),stamp).status,"ambiguous");
 assert.equal(matchEdition(item,buildIndex([source,{...source,id:9999}]),stamp).status,"ambiguous");
 assert.equal(matchEdition(item,buildIndex([source,{...source,id:9999,title:"バルドスカイ ゼロ"}]),stamp).sourceId,9999);
});
