"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import {
  nextProductRevealDelay,
  PRODUCT_REVEAL_EVENT,
  type ProductPreview,
} from "@/lib/product-preview";

type BatchEvent = {
  sessionId: string;
  products: ProductPreview[];
};

type QueuedProduct = {
  sessionId: string;
  product: ProductPreview;
};

export function LiveRefresh() {
  const router = useRouter();
  const queueRef = useRef<QueuedProduct[]>([]);
  const activeSessionRef = useRef<string | null>(null);
  const finishedSessionsRef = useRef(new Set<string>());
  const revealTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const events = new EventSource("/api/events");
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    let connectedOnce = false;

    const refresh = (expectedPathname?: string) => {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        // A detail-only refresh must not reorder the list after navigation.
        if (!expectedPathname || window.location.pathname === expectedPathname) {
          router.refresh();
        }
      }, 250);
    };

    const finishIfDrained = (sessionId: string) => {
      const stillQueued = queueRef.current.some((item) => item.sessionId === sessionId);
      if (
        stillQueued ||
        activeSessionRef.current === sessionId ||
        !finishedSessionsRef.current.has(sessionId)
      ) {
        return;
      }

      // 一覧は products-batch の商品プレビューで更新する。
      // 取込完了時に一覧を再読込すると表示順が上書きされるため、
      // 完了時はセッション整理のみ行う。詳細ページは該当商品の保存通知で更新する。
      finishedSessionsRef.current.delete(sessionId);
    };

    const revealNext = () => {
      if (revealTimerRef.current || queueRef.current.length === 0) return;

      const next = queueRef.current.shift();
      if (!next) return;
      activeSessionRef.current = next.sessionId;
      const delay = nextProductRevealDelay();

      revealTimerRef.current = setTimeout(() => {
        window.dispatchEvent(
          new CustomEvent<ProductPreview>(PRODUCT_REVEAL_EVENT, { detail: next.product }),
        );
        activeSessionRef.current = null;
        revealTimerRef.current = null;
        finishIfDrained(next.sessionId);
        revealNext();
      }, delay);
    };

    const receiveBatch = (message: MessageEvent<string>) => {
      try {
        const batch = JSON.parse(message.data) as BatchEvent;
        // Automatic imports deliberately emit products-batch instead of
        // products-changed. Detail pages read JAN/price history from the
        // server, not from list previews; refresh only the matching detail.
        const pathname = window.location.pathname;
        if (batch.products.some((product) => pathname === `/products/${product.id}` ||
          pathname === `/products/${product.id}/`)) {
          refresh(pathname);
        }
        queueRef.current.push(
          ...batch.products.map((product) => ({
            sessionId: batch.sessionId,
            product,
          })),
        );
        revealNext();
      } catch {
        refresh();
      }
    };

    const receiveFinished = (message: MessageEvent<string>) => {
      try {
        const event = JSON.parse(message.data) as { sessionId: string };
        finishedSessionsRef.current.add(event.sessionId);
        finishIfDrained(event.sessionId);
      } catch {
        refresh();
      }
    };

    events.addEventListener("products-changed", () => refresh());
    events.addEventListener("products-batch", receiveBatch as EventListener);
    events.addEventListener("products-import-finished", receiveFinished as EventListener);
    events.addEventListener("open", () => {
      if (connectedOnce) refresh();
      connectedOnce = true;
    });

    return () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      if (revealTimerRef.current) clearTimeout(revealTimerRef.current);
      events.close();
    };
  }, [router]);

  return null;
}
