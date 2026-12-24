import type { AggregatedPriceChartPoint, PriceChartMode } from "./price-chart-data";
import { DOWNLOAD_SERIES, type DownloadPricePoint, type DownloadSeriesKey } from "./download-prices";
export type CombinedPriceChartPoint = AggregatedPriceChartPoint &
  Partial<Record<DownloadSeriesKey, number>> & { downloadOffers?: Partial<Record<DownloadSeriesKey, DownloadPricePoint>> };

function bucket(date: string, mode: PriceChartMode) {
  if (mode === "day") return `dl-${date}`;
  if (mode === "month") return date.slice(0,7);
  const d = new Date(date+"T00:00:00Z");
  d.setUTCDate(d.getUTCDate()-(d.getUTCDay()||7)+1);
  return d.toISOString().slice(0,10);
}
function jstDate(timestamp:string) {
  return new Date(new Date(timestamp).getTime()+9*3600000).toISOString().slice(0,10);
}
export function mergeDownloadPrices(physical: AggregatedPriceChartPoint[], offers: DownloadPricePoint[], mode: PriceChartMode): CombinedPriceChartPoint[] {
  if (!offers.length) return physical;
  const map = new Map<string, CombinedPriceChartPoint>();
  for (const p of physical) map.set(p.key,{...p,label:mode==="day"?`${jstDate(p.checkedAt)} ${p.label}`:mode==="week"?`${p.key}週`:p.key});
  for (const offer of offers) {
    const series=DOWNLOAD_SERIES.find(s=>s.store===offer.store);
    if (!series || !Number.isFinite(offer.price) || !/^\d{4}-\d{2}-\d{2}$/.test(offer.date)) continue;
    const key=bucket(offer.date,mode);
    const current=map.get(key)??{key,label:mode==="week"?`${key}週`:mode==="day"?offer.date:key,checkedAt:offer.date+"T00:00:00+09:00",salePrice:null,buyPrice:null,rankBPrice:null,timeSalePrice:null,timeSaleBasePrice:null,condition:null,conditionRank:"A",isTimeSale:false};
    const chosen=current.downloadOffers?.[series.key];
    // Same day: cheapest observed offer; week/month: latest observation for each store.
    if (!chosen || offer.date>chosen.date || (offer.date===chosen.date && (offer.price<chosen.price || (offer.price===chosen.price && !offer.quantity && chosen.quantity)))) {
      current[series.key]=offer.price;
      current.downloadOffers={...current.downloadOffers,[series.key]:offer};
    }
    map.set(key,current);
  }
  return [...map.values()].sort((a,b)=>mode==="day"?Date.parse(a.checkedAt)-Date.parse(b.checkedAt):a.key.localeCompare(b.key));
}
