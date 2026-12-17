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
