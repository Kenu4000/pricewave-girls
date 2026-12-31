"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function DeletePriceChangeButton({
  priceChangeId,
}: {
  priceChangeId: number;
}) {
  const router = useRouter();
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function deletePriceChange() {
    const confirmed = window.confirm(
      "この価格変更項目だけを削除します。商品と価格履歴は削除されません。",
    );
    if (!confirmed) return;

    setDeleting(true);
    setError(null);

    try {
      const response = await fetch(`/api/price-changes/${priceChangeId}`, {
        method: "DELETE",
      });
      const result = (await response.json().catch(() => ({}))) as {
        error?: string;
      };

      if (!response.ok) {
        throw new Error(result.error || "価格変更項目を削除できませんでした");
      }

      router.refresh();
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "価格変更項目を削除できませんでした",
      );
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="price-change-delete-control">
      <button
        aria-label="この価格変更項目を削除"
        className="price-change-delete-button"
        disabled={deleting}
        onClick={deletePriceChange}
        type="button"
      >
        {deleting ? "削除中" : "削除"}
      </button>
      {error ? (
        <span className="price-change-delete-error" role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}
