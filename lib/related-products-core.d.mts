export type RelatedSource = {
  id: number; title: string; manufacturer?: string | null; releaseDate?: string | null;
  detailsJson?: string | null; details?: Record<string,string>; imageUrl?: string | null;
  latestSalePrice?: number | null; latestBuyPrice?: number | null;
  stockStatus?: string | null; conditionRank?: string | null; condition?: string | null;
};
export type RelatedItem = {id:number; score:number; reasons:string[]};
export type RelatedGroups = {versions:RelatedItem[]; series:RelatedItem[]; related:RelatedItem[]};
export type RelatedCard = Pick<RelatedSource,"id"|"title"|"imageUrl"|"manufacturer"|"latestSalePrice"|"latestBuyPrice"|"stockStatus"|"conditionRank">;
export type RelatedShard = {entries:Record<string,RelatedGroups>;cards:Record<string,RelatedCard>};
type Catalog = readonly {id:string;name:string;titles:readonly string[]}[];
type Aliases = readonly (readonly [string,string,...string[]])[];
export const RELATED_SHARD_COUNT: number;
export function prepareRelatedProducts(products: readonly RelatedSource[],catalog:Catalog,aliases:Aliases):{recommend(id:number):RelatedGroups};
export function buildRelatedProductShards(products:readonly RelatedSource[],catalog:Catalog,aliases:Aliases):RelatedShard[];
