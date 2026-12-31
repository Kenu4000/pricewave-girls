"use client";

import { useEffect, useState } from "react";
import { ProductGrid } from "@/components/ProductGrid";
import { readOwnedIds, subscribeOwnedProducts } from "@/lib/owned-products";
import type { ProductPreview } from "@/lib/product-preview";
import { RECENTLY_VIEWED_LIMIT } from "@/lib/recently-viewed";

// The existing read-only products endpoint accepts at most 40 IDs per request.
// Page the full collection here; there is no 40-item limit on ownership itself.
const PAGE_SIZE = RECENTLY_VIEWED_LIMIT;
type Result = { key: string; products: ProductPreview[]; failed: boolean };

export function OwnedProducts() {
  const [ids, setIds] = useState<number[] | null>(null);
  const [storageError, setStorageError] = useState(false);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Result | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    function update() {
      try {
        setIds(readOwnedIds());
        setStorageError(false);
      } catch {
        setIds(null);
        setStorageError(true);
      }
    }
    update();
    return subscribeOwnedProducts(update);
  }, []);

  const pages = Math.max(1, Math.ceil((ids?.length ?? 0) / PAGE_SIZE));
  const currentPage = Math.min(page, pages);
  const pageKey = ids?.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE).join(",") ?? "";

  useEffect(() => {
    if (!pageKey) return;
    const controller = new AbortController();
    let active = true;
    async function load() {
      try {
        const response = await fetch(`/api/products/recent?ids=${encodeURIComponent(pageKey)}`, {
          cache: "no-store", signal: controller.signal,
        });
        if (!response.ok) throw new Error("所持商品の取得に失敗しました。");
        const data = await response.json() as { products?: ProductPreview[] };
        if (!Array.isArray(data.products)) throw new Error("商品データが不正です。");
        if (active) setResult({ key: pageKey, products: data.products, failed: false });
      } catch {
        if (active) setResult({ key: pageKey, products: [], failed: true });
      }
    }
    void load();
    return () => { active = false; controller.abort(); };
  }, [pageKey, retry]);

  if (storageError) return <div className="card" role="alert">所持情報を読み込めませんでした。</div>;
  if (!ids) return <div className="card" role="status">読み込み中…</div>;
  if (!ids.length) return <div className="card">まだ所持済みにした商品はありません。</div>;

  const pending = !result || result.key !== pageKey;
  const shown = pending ? [] : result.products;
  const pageCount = pageKey.split(",").length;
  return (
    <>
      <div className="owned-list-summary">
        <span className="muted">所持商品 {ids.length.toLocaleString("ja-JP")}件</span>
        {pages > 1 ? (
          <nav className="owned-list-pager" aria-label="所持一覧のページ送り">
            <button type="button" className="button secondary" disabled={currentPage <= 1 || pending}
              onClick={() => setPage(currentPage - 1)}>前へ</button>
            <span>{currentPage} / {pages}</span>
            <button type="button" className="button secondary" disabled={currentPage >= pages || pending}
              onClick={() => setPage(currentPage + 1)}>次へ</button>
          </nav>
        ) : null}
      </div>
      {pending ? <div className="card" role="status">読み込み中… 所持商品を取得しています</div>
        : result.failed ? <div className="card" role="alert">
          所持商品の取得に失敗しました。 <button type="button" className="button secondary"
            onClick={() => { setResult(null); setRetry((value) => value + 1); }}>再読み込み</button>
        </div> : <>
          {shown.length < pageCount ? <p className="muted">このページの{pageCount - shown.length}件は現在の商品データに見つかりません。</p> : null}
          {shown.length ? <ProductGrid key={pageKey} initialProducts={shown} perPage={PAGE_SIZE}
            streamEnabled={false} filtersActive={false} /> : null}
        </>}
    </>
  );
}
