import type { FetchedProduct } from "@/lib/surugaya";

// Keep this matched to the extension's registration-audit-policy.js.
export function registrationAuditExcludedTitle(title: string): string | null {
  return title.normalize("NFKC").match(/特典|スペシャル|体験版|CG|プロモーション|壁紙|パッチ|説明書のみ|ジャケットのみ/iu)?.[0] ?? null;
}

// A real offer from another store or in another condition is still inventory.
export function registrationAuditStockDecision(
  product: Pick<FetchedProduct, "stockStatus" | "junkItems">,
): "available" | "out_of_stock" | "unknown" {
  if (product.stockStatus === "in_stock" || product.junkItems.some(item =>
    (item.sourceType === "other_shop" || item.sourceType === "alternate_condition") &&
    Number.isFinite(item.price) && item.price >= 0
  )) return "available";
  return product.stockStatus === "out_of_stock" ? "out_of_stock" : "unknown";
}
