"use client";

import { useEffect, useState } from "react";
import { readOwnedIds, saveOwnedProduct, subscribeOwnedProducts } from "@/lib/owned-products";

export function OwnedProductButton({ productId }: { productId: number }) {
  const [owned, setOwned] = useState<boolean | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    function update() {
      try {
        setOwned(readOwnedIds().includes(productId));
        setError("");
      } catch {
        setOwned(null);
        setError("所持情報を読み込めません。");
      }
    }
    update();
    return subscribeOwnedProducts(update);
  }, [productId]);

  function toggle() {
    try {
      // Read the latest state in case another tab changed it.
      const next = !readOwnedIds().includes(productId);
      setOwned(saveOwnedProduct(productId, next).includes(productId));
      setError("");
    } catch {
      setError("所持情報を保存できませんでした。");
    }
  }

  return (
    <div className="owned-product-control">
      <button type="button" className="button secondary owned-product-button"
        aria-pressed={owned === true} disabled={owned === null} onClick={toggle}>
        所持済み <span aria-hidden="true">{owned ? "☑" : "☐"}</span>
      </button>
      {error ? <span className="owned-product-error" role="alert">{error}</span> : null}
    </div>
  );
}
