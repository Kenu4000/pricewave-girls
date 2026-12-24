import { PrismaClient } from "@prisma/client";
import { load } from "cheerio";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { buildIndex, matchEdition } from "../lib/download-editions.mjs";
import type { CatalogRow, DownloadSnapshot } from "../lib/download-editions.mjs";
import { DOWNLOAD_SNAPSHOT } from "../lib/download-edition-snapshot";

import { liveCampaignQuery, syncDownloadPrices } from "../lib/download-price-sync";

const FORM="https://erogamescape.org/~ap2/ero/toukei_kaiseki/sql_for_erogamer_form.php";
const LIMIT=1000;
const prisma=new PrismaClient();

function query(after:number) {
  // Optional fields use JSON lookup so old schemas lacking the Steam column still work.
  return "SELECT json_build_object('id',g.id,'title',g.gamename,'reading',g.furigana,'brand',b.brandname,'brandReading',b.brandfurigana,'releaseDate',g.sellday,'model',g.model,'dlsite_domain',g.dlsite_domain,'dlsite_id',g.dlsite_id,'dmm',g.dmm,'dmm_genre',g.dmm_genre,'dmm_genre_2',g.dmm_genre_2,'steam_id',COALESCE(NULLIF(to_jsonb(g)->>'steam',''),to_jsonb(g)->>'steam_id',to_jsonb(g)->>'steam_appid')) AS pricewave_row FROM gamelist g LEFT JOIN brandlist b ON b.id=g.brandname WHERE g.id > "+after+" ORDER BY g.id LIMIT "+LIMIT;
}
function parsePage(html:string):CatalogRow[] {
  const $=load(html);
  const rows:CatalogRow[]=[];
  let header=false;
  $("tr").each((_i,tr)=>{
    const cells=$(tr).children("th,td");
    if(cells.length!==1)return;
    const value=cells.first().text().trim();
    if(value==="pricewave_row"){header=true;return;}
    if(!value.startsWith("{"))return;
    let row:CatalogRow;
    try{row=JSON.parse(value) as CatalogRow;}catch{throw Error("批評空間のJSON行を解析できません。");}
    if(!Number.isSafeInteger(row.id)||row.id<=0||typeof row.title!=="string")throw Error("批評空間の行形式が不正です。");
    rows.push(row);
  });
  if(!rows.length&&!header)throw Error("SQL結果表を確認できません。応答形式・アクセス制限を確認してください。");
  return rows;
}
async function fetchCatalog() {
  let after=0;
  const all:CatalogRow[]=[];
  for(let page=0;page<200;page++){
    const response=await fetch(FORM,{method:"POST",body:new URLSearchParams({sql:query(after)}),signal:AbortSignal.timeout(60000)});
    if(!response.ok)throw Error("批評空間 HTTP "+response.status);
    const rows=parsePage(await response.text());
    if(!rows.length){if(!all.length)throw Error("取得結果が空です。");return all;}
    for(const row of rows){
      if(row.id<=after)throw Error("SQL結果のID順序が不正です。");
      after=row.id;all.push(row);
    }
    console.log("批評空間取得: "+all.length+"件");
    if(rows.length<LIMIT)return all;
    await new Promise(resolve=>setTimeout(resolve,2000));
  }
  throw Error("ページ数上限。既存スナップショットは更新しません。");
}
async function main(){
  const arg=process.argv.find(x=>x.startsWith("--catalog="));
  const catalog=arg?JSON.parse(await readFile(arg.slice(10),"utf8")) as CatalogRow[]:await fetchCatalog();
  if(!Array.isArray(catalog)||!catalog.length||catalog.some(r=>!Number.isSafeInteger(r.id)||typeof r.title!=="string"))throw Error("有効なカタログJSONが必要です。");
  const index=buildIndex(catalog);
  if(!index.size)throw Error("PC作品が取得できません。モデル名を確認してください。");
  const products=await prisma.product.findMany({select:{id:true,title:true,manufacturer:true,releaseDate:true}});
  const checkedAt=new Date().toISOString();
  const snapshot:DownloadSnapshot={checkedAt,products:{}};
  const counts:Record<string,number>={};
  for(const product of products){
    const entry=matchEdition(product,index,checkedAt);
    snapshot.products[String(product.id)]=entry;
    counts[entry.status]=(counts[entry.status]??0)+1;
  }
  await mkdir(path.dirname(DOWNLOAD_SNAPSHOT),{recursive:true});
  const temp=DOWNLOAD_SNAPSHOT+".tmp";
  await writeFile(temp,JSON.stringify(snapshot),"utf8");
  await rename(temp,DOWNLOAD_SNAPSHOT);
  console.log("DL版照合結果",counts);
  console.log("保存先: "+DOWNLOAD_SNAPSHOT);
  // Offline catalog fixtures must never trigger live SQL requests.
  if (!arg && !process.argv.includes("--links-only")) await syncDownloadPrices(prisma, liveCampaignQuery(), process.argv.includes("--prices-full"));
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>prisma.$disconnect());
