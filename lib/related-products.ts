import { BRAND_ALIAS_GROUPS } from "./brand-aliases";
import { SERIES_CATALOG } from "./series-catalog";
import { prepareRelatedProducts, buildRelatedProductShards, buildRelatedCardShards, type RelatedSource } from "./related-products-core.mjs";
export function buildRelatedProducts(products: readonly RelatedSource[]) {
  return prepareRelatedProducts(products,SERIES_CATALOG,BRAND_ALIAS_GROUPS);
}
export function exportRelatedProductShards(products: readonly RelatedSource[]) {
  return buildRelatedProductShards(products,SERIES_CATALOG,BRAND_ALIAS_GROUPS);
}
export { buildRelatedCardShards };
