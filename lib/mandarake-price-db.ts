import type { PrismaClient } from "@prisma/client";
import { MANDARAKE_STORE, MANDARAKE_AVAILABILITIES, type MandarakeAvailability, type MandarakeListing, type MandarakeRecord, validateMandarakeRecord } from "./mandarake-prices";

type ListingRow = {id:number; productId:number|null; shopName:string};
type RecordDb = {
  product: {findUnique(args:{where:{id:number};select:{id:true;title:true;surugayaUrl:true;manufacturer:true;releaseDate:true}}):PromiseLike<{id:number;title:string;surugayaUrl:string;manufacturer:string|null;releaseDate:string|null}|null>};
  storeListing: {
    findUnique(args:{where:{store_url:{store:string;url:string}}}):PromiseLike<ListingRow|null>;
    create(args:{data:{store:string;url:string;productId:number;title:string;shopName:string}}):PromiseLike<ListingRow>;
  };
  storePriceHistory: {
    findUnique(args:{where:{listingId_checkedAt:{listingId:number;checkedAt:Date}}}):PromiseLike<{price:number;condition:string;availability:string}|null>;
    create(args:{data:{listingId:number;price:number;condition:string;availability:string;checkedAt:Date}}):PromiseLike<unknown>;
  };
};

// Both CLI and local API call this within a transaction. A listing URL is
// unique across products; any number of distinct listings may be recorded.
export async function recordMandarakeListingTx(db: RecordDb, raw: MandarakeRecord, apply: boolean) {
  const input=validateMandarakeRecord(raw);
  const product=await db.product.findUnique({where:{id:input.productId},select:{id:true,title:true,surugayaUrl:true,manufacturer:true,releaseDate:true}});
  if (!product) throw Error("対応する駿河屋商品IDがDBにありません。");
  const listing=await db.storeListing.findUnique({where:{store_url:{store:MANDARAKE_STORE,url:input.url}}});
  if (listing && listing.productId !== product.id) throw Error("この出品は別の商品に照合済みです。誤上書きを防ぐため記録を中止します。");
  if (listing && listing.shopName !== input.shopName) throw Error("店舗が変わっています。別の出品か確認してください。");
  const prior=listing?await db.storePriceHistory.findUnique({where:{listingId_checkedAt:{listingId:listing.id,checkedAt:input.checkedAt}}}):null;
  if (prior && (prior.price!==input.price||prior.condition!==input.condition||prior.availability!==input.availability)) throw Error("同一確認日時に異なる情報が存在します。");
  if (!apply) return {product,input,saved:false};
  if (!prior) {
    const record=listing ?? await db.storeListing.create({data:{store:MANDARAKE_STORE,url:input.url,productId:product.id,title:input.title,shopName:input.shopName}});
    await db.storePriceHistory.create({data:{listingId:record.id,price:input.price,condition:input.condition,availability:input.availability,checkedAt:input.checkedAt}});
  }
  return {product,input,saved:true};
}

export async function recordMandarakeListing(prisma: PrismaClient, raw: MandarakeRecord, apply: boolean) {
  return prisma.$transaction(tx=>recordMandarakeListingTx(tx,raw,apply));
}

type SourceRow = {
  id:number;productId:number|null;title:string;url:string;shopName:string;
  histories:{checkedAt:Date;price:number;condition:string;availability:string}[];
};
// Serialize only matched, manually recorded listings. The route can use the
// same loader with the extended app Prisma client.
export async function loadMandarakeListings(
  db: { storeListing: { findMany(args:{where:{store:string;productId:number|{not:null}},select:{id:true;productId:true;title:true;url:true;shopName:true;histories:{orderBy:{checkedAt:"asc"},select:{checkedAt:true;price:true;condition:true;availability:true}}}}):PromiseLike<SourceRow[]> } },
  productId?:number,
):Promise<Map<number,MandarakeListing[]>> {
  const rows=await db.storeListing.findMany({where:{store:MANDARAKE_STORE,productId:productId??{not:null}},select:{id:true,productId:true,title:true,url:true,shopName:true,histories:{orderBy:{checkedAt:"asc"},select:{checkedAt:true,price:true,condition:true,availability:true}}}});
  const result=new Map<number,MandarakeListing[]>();
  for (const row of rows) {
    if(row.productId===null)continue;
    const listings=result.get(row.productId)??[];
    listings.push({id:row.id,title:row.title,url:row.url,shopName:row.shopName,histories:row.histories.filter(h=>MANDARAKE_AVAILABILITIES.includes(h.availability as MandarakeAvailability)).map(h=>({...h,checkedAt:h.checkedAt.toISOString(),availability:h.availability as MandarakeAvailability}))});
    result.set(row.productId,listings);
  }
  for (const listings of result.values()) listings.sort((a,b)=>a.id-b.id);
  return result;
}
