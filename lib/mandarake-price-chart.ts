import type { CombinedPriceChartPoint } from "./download-price-chart";
import type { PriceChartMode } from "./price-chart-data";
import type { MandarakePricePoint } from "./mandarake-prices";

export type MandarakeChartPoint = CombinedPriceChartPoint & {
  mandarakePrice?: number | null;
  mandarakeOffer?: MandarakePricePoint;
};

export function mergeMandarakePrices(points: CombinedPriceChartPoint[], offers: MandarakePricePoint[], mode: PriceChartMode): MandarakeChartPoint[] {
  if (!offers.length) return points;
  const map = new Map<string, MandarakeChartPoint>(points.map(p => [p.key, {...p}]));
  for (const offer of offers) {
    const time = new Date(offer.checkedAt);
    if (!Number.isFinite(time.getTime()) || !Number.isFinite(offer.price)) continue;
    const day = new Date(time.getTime() + 9 * 3600000).toISOString().slice(0,10);
    const monday = new Date(day + "T00:00:00Z");
    monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() || 7) + 1);
    const key = mode === "day" ? "mandarake-" + offer.checkedAt : mode === "month" ? day.slice(0,7) : monday.toISOString().slice(0,10);
    const p = map.get(key) ?? {
      key, label:mode==="day"?day:mode==="week"?key+"週":key, checkedAt:offer.checkedAt,
      salePrice:null,buyPrice:null,rankBPrice:null,timeSalePrice:null,timeSaleBasePrice:null,
      condition:null,conditionRank:"A",isTimeSale:false,
    };
    if (!p.mandarakeOffer || time.getTime() >= Date.parse(p.mandarakeOffer.checkedAt)) {
      p.mandarakeOffer = offer;
      p.mandarakePrice = offer.availability === "sold_out" ? null : offer.price;
    }
    map.set(key,p);
  }
  return [...map.values()].sort((a,b)=>mode==="day"?Date.parse(a.checkedAt)-Date.parse(b.checkedAt):a.key.localeCompare(b.key));
}
