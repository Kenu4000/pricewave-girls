import { prisma } from "./prisma";
import { buildRelatedProducts } from "./related-products";
let cache: { expires:number; engine:ReturnType<typeof buildRelatedProducts> } | undefined;
let pending: Promise<ReturnType<typeof buildRelatedProducts>> | undefined;
export async function getRelatedProductGroups(id:number) {
  if(!cache || cache.expires<=Date.now()){
    pending ??= prisma.product.findMany({
      select:{id:true,title:true,manufacturer:true,releaseDate:true,detailsJson:true,condition:true,conditionRank:true,stockStatus:true},
    }).then(rows=>{
      const engine=buildRelatedProducts(rows);
      cache={expires:Date.now()+60_000,engine};return engine;
    }).finally(()=>{pending=undefined});
    return (await pending).recommend(id);
  }
  return cache.engine.recommend(id);
}
