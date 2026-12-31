import Link from "@/components/NavigationPendingLink";
import { formatProductDisplayTitle } from "@/lib/product-display-title";
import type { RelatedGroups, RelatedSource } from "@/lib/related-products-core.mjs";
import styles from "./RelatedProducts.module.css";
const yen = (value?:number|null) => value == null ? "未取得" : `${value.toLocaleString("ja-JP")}円`;
export function RelatedProducts({groups,products}:{groups:RelatedGroups;products:RelatedSource[]}) {
  const byId = new Map(products.map(p=>[p.id,p]));
  const sections = [
    ["バージョン違い",groups.versions],
    ["シリーズ作品",groups.series],
    ["関連作品",groups.related],
  ] as const;
  if (!sections.some(([,items])=>items.some(item=>byId.has(item.id)))) return null;
  return <section className={`card ${styles.root}`} aria-label="関連商品">
    <h2>関連商品</h2>
    {sections.map(([label,items])=>{
      const visible = items.filter(item=>byId.has(item.id));
      if (!visible.length) return null;
      return <div key={label} className={styles.group}><h3>{label}</h3>
        <div className={styles.grid} role="region" aria-label={label} tabIndex={0}>{visible.map(item=>{
          const product=byId.get(item.id)!;
          const title=formatProductDisplayTitle(product.title);
          return <Link className={styles.card} href={`/products/${product.id}`} key={product.id}>
            <div className={styles.image}>{product.imageUrl ? <img loading="lazy" src={product.imageUrl} alt="" /> : <span>No Image</span>}</div>
            <strong>{title}</strong>
            <span className={styles.meta}>{product.manufacturer || "ブランド未取得"}{product.conditionRank==="B"?" · ランクB":""}</span>
            <span className={styles.price}>販売 {yen(product.latestSalePrice)} / 買取 {yen(product.latestBuyPrice)}</span>
            <span className={styles.meta}>{product.stockStatus==="in_stock"?"在庫あり":product.stockStatus==="out_of_stock"?"在庫なし":"在庫不明"}</span>
            <span className={styles.reason}>{item.reasons.join("・")}</span>
          </Link>;
        })}</div>
      </div>;
    })}
  </section>;
}
