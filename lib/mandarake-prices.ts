export const MANDARAKE_STORE = "Mandarake";
export const MANDARAKE_AVAILABILITIES = ["available", "confirmation_required", "sold_out", "unknown"] as const;
export type MandarakeAvailability = typeof MANDARAKE_AVAILABILITIES[number];

export type MandarakeObservation = {
  checkedAt: string;
  price: number;
  condition: string;
  availability: MandarakeAvailability;
};
export type MandarakeListing = {
  id: number;
  title: string;
  url: string;
  shopName: string;
  histories: MandarakeObservation[];
};
export type MandarakePricePoint = MandarakeObservation & {
  listingId: number; shopName: string;
};
export type MandarakeRecord = {
  productId: number; url: string; title: string; shopName: string;
  price: number; condition: string; availability: MandarakeAvailability; checkedAt: Date;
};

export function mandarakeAvailabilityLabel(value: string) {
  switch (value) {
    case "available": return "通販在庫表示あり";
    case "confirmation_required": return "在庫要確認";
    case "sold_out": return "売り切れ表示";
    default: return "在庫未確認";
  }
}
export function mandarakeListingUrl(raw: string): string {
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.hostname !== "order.mandarake.co.jp" ||
      url.port || url.username || url.password || !/^\/order\/detailPage\/item\/?$/.test(url.pathname)) {
    throw Error("まんだらけ通販の商品詳細ページURLを指定してください。");
  }
  const code = url.searchParams.get("itemCode");
  if (!code || !/^[a-zA-Z0-9_-]{1,100}$/.test(code)) throw Error("商品URLのitemCodeを確認してください。");
  const canonical = new URL("https://order.mandarake.co.jp/order/detailPage/item");
  canonical.searchParams.set("itemCode",code);
  return canonical.toString();
}
export function validateMandarakeRecord(value: MandarakeRecord): MandarakeRecord {
  const productId = value.productId;
  if (!Number.isSafeInteger(productId) || productId <= 0 || productId > 2147483647) throw Error("既存の商品IDを指定してください。");
  const url = mandarakeListingUrl(value.url);
  for (const [label, s] of [["商品名", value.title],["店舗",value.shopName],["状態",value.condition]]) {
    if (typeof s !== "string" || !s.trim() || s.length > 500) throw Error(label+"を指定してください。");
  }
  if (!Number.isSafeInteger(value.price) || value.price <= 0 || value.price > 10_000_000) throw Error("掲載価格は1〜10000000の整数（円）で指定してください。");
  if (!MANDARAKE_AVAILABILITIES.includes(value.availability)) throw Error("在庫状態が不正です。");
  if (!(value.checkedAt instanceof Date) || !Number.isFinite(value.checkedAt.getTime()) || value.checkedAt.getTime() > Date.now()+60_000) throw Error("確認日時が不正です。");
  return {...value,productId,url,title:value.title.trim(),shopName:value.shopName.trim(),condition:value.condition.trim()};
}
export function mandarakePricePoints(listings: MandarakeListing[]): MandarakePricePoint[] {
  // A single listing is the trial scope. Explicit sold-out observations remain
  // in the history so the graph can mark a gap, never a zero price.
  return listings.flatMap(l => l.histories.map(h=>({...h,listingId:l.id,shopName:l.shopName})))
    .sort((a,b)=>a.checkedAt.localeCompare(b.checkedAt) || a.listingId-b.listingId);
}
export function mandarakePriceLabel(point: MandarakePricePoint): string {
  const amount=point.availability==="sold_out"?"掲載終了状態":point.price.toLocaleString("ja-JP")+"円";
  return amount+"（"+point.shopName+"・"+point.condition+"・"+mandarakeAvailabilityLabel(point.availability)+"）";
}
