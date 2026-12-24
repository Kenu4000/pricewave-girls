import type { PrismaClient } from "@prisma/client";
import { load } from "cheerio";
import { campaignDate, downloadStore, type DownloadCampaignSource, type DownloadGameSource } from "./download-prices";

const FORM = "https://erogamescape.org/~ap2/ero/toukei_kaiseki/sql_for_erogamer_form.php";
const LIMIT = 1000;
const BATCH_SIZE = 50;
type Query = (sql: string) => Promise<unknown[]>;
const jstDay = (date: Date) => new Date(date.getTime() + 9 * 3600000).toISOString().slice(0, 10);
const positiveId = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 2147483647;

export function parseSqlRows(html: string): unknown[] {
  const $ = load(html);
  const rows: unknown[] = [];
  let header = false;
  // Only read the result table, not SQL echoes or surrounding markup.
  $("table").each((_i, table) => {
    const trs = $(table).find("tr").filter((_j, tr) => $(tr).closest("table").get(0) === table);
    const hasHeader = trs.toArray().some(tr => {
      const cells = $(tr).children("th,td");
      return cells.length === 1 && cells.text().trim() === "pricewave_row";
    });
    if (!hasHeader) return;
    if (header) throw Error("批評空間の結果表が重複しています。");
    header = true;
    trs.each((_j,tr) => {
      const cells = $(tr).children("th,td");
      if (cells.length !== 1) throw Error("批評空間の結果表の列数が不正です。");
      const value = cells.text().trim();
      if (value === "pricewave_row") return;
      try { rows.push(JSON.parse(value)); } catch { throw Error("批評空間の価格行を解析できません。"); }
    });
  });
  if (!header || rows.length > LIMIT) throw Error("批評空間のSQL結果を確認できません。自動取得を停止します。");
  return rows;
}

export function campaignQuery(after: number) {
  if (!Number.isSafeInteger(after) || after < 0) throw Error("不正なカーソル");
  return `SELECT json_build_object('id',cl.id,'store',COALESCE(sl.name,''),'name',COALESCE(cl.name,''),'startAt',cl.start_timestamp::text,'endAt',cl.end_timestamp::text) AS pricewave_row FROM campaignlist cl JOIN storelist sl ON sl.id=cl.store WHERE cl.id > ${after} ORDER BY cl.id LIMIT ${LIMIT}`;
}
export function campaignGamesQuery(ids: number[], afterCampaign: number, afterGame: number) {
  if (!ids.length || !ids.every(positiveId) || ![afterCampaign, afterGame].every(n => Number.isSafeInteger(n) && n >= 0)) throw Error("不正なカーソル");
  return `SELECT json_build_object('campaignId',cg.campaign,'gameId',cg.game,'contents',json_agg(DISTINCT cg.content ORDER BY cg.content)) AS pricewave_row FROM campaign_game cg WHERE cg.campaign IN (${ids.join(",")}) AND cg.game > 0 AND (cg.campaign,cg.game) > (${afterCampaign},${afterGame}) GROUP BY cg.campaign,cg.game ORDER BY cg.campaign,cg.game LIMIT ${LIMIT}`;
}
function checkedCampaign(raw: unknown): DownloadCampaignSource {
  const c = raw as DownloadCampaignSource | null;
  if (!c || !positiveId(c.id) || typeof c.store !== "string" || typeof c.name !== "string" || ![c.startAt,c.endAt].every(x=>x===null||typeof x==="string")) throw Error("セール情報の形式が不正です。");
  return c;
}
function checkedGame(raw: unknown): DownloadGameSource {
  const g = raw as DownloadGameSource | null;
  if (!g || !positiveId(g.campaignId) || !positiveId(g.gameId) || !Array.isArray(g.contents) || !g.contents.every(x=>x===null||typeof x==="string")) throw Error("セール対象作品の形式が不正です。");
  return g;
}
export async function fetchCampaigns(query: Query): Promise<DownloadCampaignSource[]> {
  let after = 0;
  const result: DownloadCampaignSource[] = [];
  for (let i=0;i<200;i++) {
    const rows = await query(campaignQuery(after));
    if (!rows.length) {
      if (after === 0) throw Error("セール一覧が空です。既存データは保持します。");
      return result;
    }
    for (const raw of rows) {
      const c = checkedCampaign(raw);
      if (c.id <= after) throw Error("セール一覧の順序が不正です。");
      after = c.id;
      if (downloadStore(c.store)) result.push(c);
    }
    if (rows.length < LIMIT) return result;
  }
  throw Error("セール一覧がページ上限に達しました。");
}
export async function fetchCampaignGames(query: Query, ids: number[]): Promise<DownloadGameSource[]> {
  const allowed = new Set(ids);
  const result: DownloadGameSource[] = [];
  let afterCampaign=0, afterGame=0;
  for (let i=0;i<200;i++) {
    const rows = await query(campaignGamesQuery(ids,afterCampaign,afterGame));
    if (!rows.length) return result;
    for (const raw of rows) {
      const g = checkedGame(raw);
      if (!allowed.has(g.campaignId) || g.campaignId < afterCampaign || (g.campaignId===afterCampaign && g.gameId<=afterGame)) throw Error("セール対象作品の順序が不正です。");
      afterCampaign=g.campaignId; afterGame=g.gameId; result.push(g);
    }
    if (rows.length < LIMIT) return result;
  }
  throw Error("セール対象作品がページ上限に達しました。取得済みの過去データは保持します。");
}
type SyncedCampaign = DownloadCampaignSource & {syncedAt: Date};
export function selectCampaignUpdates(campaigns: DownloadCampaignSource[], previous: SyncedCampaign[], now: Date, full=false) {
  const oldById = new Map(previous.map(c=>[c.id,c]));
  const today = jstDay(now);
  const recent = jstDay(new Date(now.getTime()-30*86400000));
  const stale = now.getTime()-90*86400000;
  const selected: DownloadCampaignSource[] = [];
  const refresh: DownloadCampaignSource[] = [];
  for (const c of campaigns) {
    const old = oldById.get(c.id);
    if (full || !old || c.store!==old.store || c.name!==old.name || c.startAt!==old.startAt || c.endAt!==old.endAt) {selected.push(c);continue;}
    if (jstDay(old.syncedAt)===today) continue;
    const end = campaignDate(c.endAt);
    if (!end || end >= recent) selected.push(c);
    else if (old.syncedAt.getTime()<stale) refresh.push(c);
  }
  refresh.sort((a,b)=>oldById.get(a.id)!.syncedAt.getTime()-oldById.get(b.id)!.syncedAt.getTime() || a.id-b.id);
  return [...selected.sort((a,b)=>b.id-a.id), ...refresh.slice(0,20)];
}
export function liveCampaignQuery(): Query {
  return async sql => {
    // Including the first campaign request after the catalog sync.
    await new Promise(resolve=>setTimeout(resolve,2000));
    const response=await fetch(FORM,{method:"POST",body:new URLSearchParams({sql}),signal:AbortSignal.timeout(60000)});
    if(!response.ok)throw Error("批評空間 HTTP "+response.status);
    return parseSqlRows(await response.text());
  };
}
export async function syncDownloadPrices(prisma: PrismaClient, query: Query, full=false, now=new Date()) {
  const campaigns = await fetchCampaigns(query);
  if (!campaigns.length) throw Error("対応する販売サイトのセール一覧が確認できません。");
  const previous = await prisma.downloadCampaign.findMany();
  const pending = selectCampaignUpdates(campaigns,previous,now,full);
  console.log(`DL価格: ${campaigns.length}セール中 ${pending.length}件を同期`);
  for (let i=0;i<pending.length;i+=BATCH_SIZE) {
    const chunk=pending.slice(i,i+BATCH_SIZE);
    const ids=chunk.map(c=>c.id);
    const rows=await fetchCampaignGames(query,ids);
    // Reject suspicious empty results for campaigns which already have offers.
    const received=new Set(rows.map(r=>r.campaignId));
    const existing=await prisma.downloadCampaignGame.groupBy({by:["campaignId"],where:{campaignId:{in:ids}},_count:{_all:true}});
    const missing=existing.filter(r=>r._count._all>0&&!received.has(r.campaignId));
    if(missing.length)throw Error(`既存セール ${missing.map(r=>r.campaignId).join(",")} が空になりました。既存履歴を保持します。`);
    // Do not replace old results until every page in this batch is received.
    await prisma.$transaction(async tx=>{
      for(const c of chunk) {
        await tx.downloadCampaign.upsert({where:{id:c.id},create:{...c,syncedAt:now},update:{...c,syncedAt:now}});
      }
      // Preserve known historical records if the source stops listing a game;
      // update only complete campaign/game pairs returned explicitly.
      for(let j=0;j<rows.length;j+=200) {
        const part=rows.slice(j,j+200);
        await tx.downloadCampaignGame.deleteMany({where:{OR:part.map(r=>({campaignId:r.campaignId,gameId:r.gameId}))}});
        await tx.downloadCampaignGame.createMany({data:part.map(r=>({campaignId:r.campaignId,gameId:r.gameId,contents:JSON.stringify(r.contents)}))});
      }
    },{timeout:120000});
    console.log(`DL価格: ${Math.min(i+BATCH_SIZE,pending.length)}/${pending.length}セール、今回${rows.length}作品・セール組を保存`);
  }
}
