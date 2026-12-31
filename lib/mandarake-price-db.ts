import type { PrismaClient } from "@prisma/client";
import { MANDARAKE_STORE, MANDARAKE_AVAILABILITIES, type MandarakeAvailability, type MandarakeListing, type MandarakeRecord, validateMandarakeRecord } from "./mandarake-prices";

export async function recordMandarakeListing(prisma: PrismaClient, raw: MandarakeRecord, apply: boolean) {
  const input=validateMandarakeRecord(raw);
  const product=await prisma.product.findUnique({where:{id:input.productId},select:{id:true,title:true,surugayaUrl:true,manufacturer:true,releaseDate:true}});
  if (!product) throw Error("対応する駿河屋商品IDがDBにありません。");
  const existing=await prisma.storeListing.findUnique({where:{store_url:{store:MANDARAKE_STORE,url:input.url}}});
  if (existing && existing.productId !== product.id) throw Error("この出品は別の商品に照合済みです。誤上書きを防ぐため記録を中止します。");
  if (!apply) return {product, input, saved:false};
  await prisma.$transaction(async tx=>{
    // Recheck the association in the same transaction as the insert.
    const listing=await tx.storeListing.findUnique({where:{store_url:{store:MANDARAKE_STORE,url:input.url}}});
    if (listing && listing.productId !== product.id) throw Error("別商品への照合が確認されたため中止しました。");
    if (listing && listing.shopName !== input.shopName) throw Error("店舗が変わっています。別の出品か確認してください。");
    // Trial mode deliberately permits only one matched product, one listing.
    // Re-recording the same listing appends its observed history.
    const another=await tx.storeListing.findFirst({where:{store:MANDARAKE_STORE,...(listing?{id:{not:listing.id}}:{})}});
    if (another) throw Error("試験版は1商品・1出品のみです。既存の試験記録を保存したまま中止します。");
    const record=listing ?? await tx.storeListing.create({data:{store:MANDARAKE_STORE,url:input.url,productId:product.id,title:input.title,shopName:input.shopName}});
    const prior=await tx.storePriceHistory.findUnique({where:{listingId_checkedAt:{listingId:record.id,checkedAt:input.checkedAt}}});
    if (prior) {
      if(prior.price!==input.price||prior.condition!==input.condition||prior.availability!==input.availability) throw Error("同一確認日時に異なる情報が存在します。");
      return;
    }
    await tx.storePriceHistory.create({data:{listingId:record.id,price:input.price,condition:input.condition,availability:input.availability,checkedAt:input.checkedAt}});
  });
  return {product,input,saved:true};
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
  return result;
}
