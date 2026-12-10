export type RelatedSource = {
  id: number; title: string; manufacturer?: string | null; releaseDate?: string | null;
  detailsJson?: string | null; details?: Record<string,string|undefined>; imageUrl?: string | null;
  latestSalePrice?: number | null; latestBuyPrice?: number | null;
  stockStatus?: string | null; conditionRank?: string | null; condition?: string | null;
};
export type RelatedItem = {id:number; score:number; reasons:string[]};
export type RelatedGroups = {versions:RelatedItem[]; series:RelatedItem[]; related:RelatedItem[]};
export type RelatedCard = Pick<RelatedSource,"id"|"title"|"imageUrl"|"manufacturer"|"latestSalePrice"|"latestBuyPrice"|"stockStatus"|"conditionRank">;
export type RelatedShard = {entries:Record<string,RelatedGroups>};
export type RelatedCardTuple = [string,string|null,string|null,number|null,number|null,string|null,string|null];
export const RELATED_CARD_SHARD_COUNT: number;
export function buildRelatedCardShards(products:readonly RelatedSource[]):Record<string,RelatedCardTuple>[];
type Catalog = readonly {id:string;name:string;titles:readonly string[]}[];
type Aliases = readonly (readonly [string,string,...string[]])[];
export const RELATED_SHARD_COUNT: number;
export function prepareRelatedProducts(products: readonly RelatedSource[],catalog:Catalog,aliases:Aliases):{recommend(id:number):RelatedGroups};
export function buildRelatedProductShards(products:readonly RelatedSource[],catalog:Catalog,aliases:Aliases):RelatedShard[];
