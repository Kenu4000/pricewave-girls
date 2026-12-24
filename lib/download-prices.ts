export type DownloadStore = "FANZA" | "DLsite" | "Steam";
export type DownloadOffer = {
  price: number;
  quantity?: number;
  total?: number;
  estimated?: boolean;
};
export type DownloadPricePoint = DownloadOffer & {
  campaignId: number;
  store: DownloadStore;
  date: string;
  endDate: string | null;
};
export type DownloadCampaignSource = {
  id: number;
  store: string;
  name: string;
  startAt: string | null;
  endAt: string | null;
};
export type DownloadGameSource = { campaignId: number; gameId: number; contents: (string | null)[] };
export function downloadStore(value: string): DownloadStore | null {
  if (/fanza|dmm/i.test(value)) return "FANZA";
  if (/dlsite|dlサイト/i.test(value)) return "DLsite";
  if (/steam/i.test(value)) return "Steam";
  return null;
}
const money = String.raw`(?:[¥￥]\s*([\d,]+)|([\d,]+)\s*円)`;
function amount(match: RegExpMatchArray | null): number | null {
  if (!match) return null;
  const number = Number((match[1] ?? match[2]).replace(/,/g, ""));
  return Number.isSafeInteger(number) && number >= 0 && number <= 10_000_000 ? number : null;
}
function normalized(s: string) { return s.normalize("NFKC"); }
function regular(s: string) {
  return amount(s.match(new RegExp(`(?:通常(?:販売)?価格|定価|元値|割引前価格)\\s*[:：]?\\s*${money}`, "i")));
}
function bundle(s: string): DownloadOffer | null {
  const match = s.match(/(\d+)\s*(?:本|作品)\s*(?:を)?\s*(?:選んで|選べて|まとめて|セットで|で|セット)?\s*[:：]?\s*(?:[¥￥]\s*([\d,]+)|([\d,]+)\s*円)/);
  if (!match || /^\s*(?:OFF|引き|割引|値引き|以上|以下|〜|～|から|より)/i.test(s.slice((match.index ?? 0)+match[0].length))) return null;
  const quantity = Number(match[1]);
  const total = Number((match[2] ?? match[3]).replace(/,/g, ""));
  if (!Number.isSafeInteger(quantity) || quantity < 2 || quantity > 1000 || !Number.isSafeInteger(total) || total < 0 || total > 10_000_000) return null;
  return { price: Math.round(total / quantity), quantity, total, ...(total % quantity ? {estimated: true} : {}) };
}
/** Never use the package list price or an unrelated campaign's price as a DL regular price. */
export function parseDownloadOffer(content: string, campaignName = "", knownRegular: number | null = null): DownloadOffer | null {
  const s = normalized(content);
  const name = normalized(campaignName);
  // A point-only discount, discount amount, or coupon amount is not an actual offer price.
  const clean = s.replace(/(?:[¥￥]\s*[\d,]+|[\d,]+\s*円|[\d,.]+\s*%|[\d,]+)\s*(?:分の)?\s*(?:ポイント|pt)(?:還元|付与)?/gi, "")
    .replace(/(?:ポイント|pt)\s*(?:還元|付与)?\s*[:：]?\s*[\d,.]+\s*%?/gi, "");
  if (/ポイント|\bpt\b/i.test(clean) && !new RegExp(money).test(clean)) return null;
  if (/(?:最大|最低|〜|～|より|から)\s*(?:[¥￥]|[\d,]+\s*円)/.test(clean)) return null;
  const explicitBundle = bundle(clean);
  if (explicitBundle) return explicitBundle;
  const sale = clean.match(new RegExp(`(?:セール価格|割引後価格|(?<!通常)販売価格|特価|税込価格)\\s*[:：]?\\s*${money}`, "i"));
  const base = regular(clean);
  if (sale && amount(sale) !== null && !/(?:最大|最低|クーポン)/.test(clean) && !/^\s*(?:OFF|引き|割引|値引き|以上|以下|〜|～|から|より)/i.test(clean.slice((sale.index ?? 0)+sale[0].length))) return { price: amount(sale)! };
  const arrow = clean.match(new RegExp(`[→⇒]\\s*${money}`));
  if (arrow && amount(arrow) !== null) return {price: amount(arrow)!};
  const candidates = [...clean.matchAll(new RegExp(money, "g"))].filter(m => {
    const tail = clean.slice((m.index ?? 0) + m[0].length);
    return !/^\s*(?:OFF|引き|割引|値引き|クーポン|還元|分|以上|以下)/i.test(tail);
  });
  if (base !== null && candidates.length === 2 && candidates.some(c => amount(c) === base) && !/(?:最大|最低|クーポン|〜|～)/.test(clean)) {
    const other = candidates.map(c => amount(c)).find(n => n !== null && n < base);
    if (other !== undefined && other !== null) return {price:other};
  }
  if (candidates.length === 1 && base === null) {
    const price = amount(candidates[0]);
    if (price !== null && !/(?:クーポン|最大|最低|〜|～|より|から)/.test(clean)) return {price};
  }
  const discount = clean.match(/(?:^|[^\d.])([\d]+(?:\.\d+)?)\s*%\s*(?:OFF|オフ|引き|割引)/i);
  const original = base ?? knownRegular;
  if (discount && original != null && !/(?:最大|還元|クーポン)/.test(clean)) {
    const percent = Number(discount[1]);
    if (percent > 0 && percent <= 100 && (candidates.length === 0 || (candidates.length === 1 && base !== null))) {
      return {price: Math.round(original * (100 - percent) / 100), estimated: true};
    }
  }
  // A bundle campaign name applies to its listed titles; never use a generic campaign price.
  if ((!clean.trim() && !s.trim()) || /^(?:対象(?:作品)?|参加|対象商品|セット対象)$/.test(clean.trim())) return bundle(name);
  return null;
}
export function campaignDate(value: string | null): string | null {
  const match = value?.match(/^\d{4}-\d{2}-\d{2}/);
  if (!match || !Number.isFinite(Date.parse(match[0]))) return null;
  return new Date(match[0] + "T00:00:00Z").toISOString().slice(0,10) === match[0] ? match[0] : null;
}
export function campaignPricePoints(campaign: DownloadCampaignSource, contents: (string|null)[]): DownloadPricePoint[] {
  const store = downloadStore(campaign.store);
  const date = campaignDate(campaign.startAt);
  if (!store || !date) return [];
  const texts = contents.length ? contents.map(c => c ?? "") : [""];
  const bases = [...new Set(texts.map(t => regular(normalized(t))).filter((v): v is number => v !== null))];
  const knownRegular = bases.length === 1 ? bases[0] : null;
  const result = new Map<string, DownloadPricePoint>();
  for (const t of texts) {
    const offer = parseDownloadOffer(t, campaign.name, knownRegular);
    if (offer && Number.isFinite(offer.price)) {
      const point = {...offer, campaignId: campaign.id, store, date, endDate: campaignDate(campaign.endAt)};
      result.set(JSON.stringify(offer), point);
    }
  }
  return [...result.values()];
}
export const DOWNLOAD_SERIES = [
  {key:"dlFanza", store:"FANZA", color:"#9333ea"},
  {key:"dlDlsite", store:"DLsite", color:"#0891b2"},
  {key:"dlSteam", store:"Steam", color:"#ea580c"},
] as const;
export type DownloadSeriesKey = typeof DOWNLOAD_SERIES[number]["key"];
export function downloadOfferLabel(point: DownloadPricePoint): string {
  return `${point.estimated ? "約" : ""}${point.price.toLocaleString("ja-JP")}円${point.quantity ? `（${point.quantity}本で${point.total?.toLocaleString("ja-JP")}円）` : ""}`;
}
