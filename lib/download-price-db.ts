import type { DownloadCampaign, DownloadCampaignGame } from "@prisma/client";
import { campaignPricePoints, type DownloadPricePoint } from "./download-prices";

export async function loadDownloadPrices(prisma: {downloadCampaignGame:{findMany(args:{where:{gameId:{in:number[]}},include:{campaign:true}}):PromiseLike<(DownloadCampaignGame & {campaign:DownloadCampaign})[]>}}, gameIds: number[]): Promise<Map<number, DownloadPricePoint[]>> {
  const result = new Map<number, DownloadPricePoint[]>();
  const ids = [...new Set(gameIds.filter(id => Number.isSafeInteger(id) && id > 0))];
  for (let i=0; i<ids.length; i+=500) {
    const rows = await prisma.downloadCampaignGame.findMany({
      where: {gameId: {in: ids.slice(i,i+500)}},
      include: {campaign:true},
    });
    for (const row of rows) {
      const points = campaignPricePoints(row.campaign, JSON.parse(row.contents));
      if (!points.length) continue;
      const list = result.get(row.gameId) ?? [];
      list.push(...points);
      result.set(row.gameId, list);
    }
  }
  for (const points of result.values()) points.sort((a,b) => a.date.localeCompare(b.date) || a.store.localeCompare(b.store) || a.price-b.price || a.campaignId-b.campaignId);
  return result;
}
