import Link, { NavigationPendingProvider } from "@/components/NavigationPendingLink";
import type { Metadata } from "next";
import Script from "next/script";
import "../public/jan-scanner/scanner.css";
import { LiveRefresh } from "@/app/live-refresh";
import { BrandFeaturedGroupLabel } from "@/components/BrandFeaturedGroupLabel";
import { ProductCrawlSourceLink } from "@/components/ProductCrawlSourceLink";
import { TimeSaleCountdown } from "@/components/TimeSaleCountdown";
import { ViewedProductTracker } from "@/components/ViewedProductTracker";
import { prisma } from "@/lib/prisma";
import "./globals.css";
import "./mobile.css";
import "./title-clamp.css";

export const metadata: Metadata = {
  title: "駿河屋価格トラッキング",
  description: "個人利用向けの駿河屋価格記録Webアプリ",
};
export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const now = new Date();
  const nearestSale = await prisma.product.findFirst({
    where: {
      isTimeSale: true,
      timeSaleEndsAt: { gt: now },
    },
    orderBy: { timeSaleEndsAt: "asc" },
    select: { timeSaleEndsAt: true },
  });
  const nearestEndAt = nearestSale?.timeSaleEndsAt ?? null;
  const anotherEndTime = nearestEndAt
    ? await prisma.product.findFirst({
        where: {
          isTimeSale: true,
          timeSaleEndsAt: { gt: now, not: nearestEndAt },
        },
        select: { id: true },
      })
    : null;

  return (
    <html lang="ja">
      <body>
        <Script src="/jan-scanner/scanner.js?v=20261219" strategy="afterInteractive" />
        <LiveRefresh />
        <ViewedProductTracker />
        <BrandFeaturedGroupLabel />
        <ProductCrawlSourceLink />
        <NavigationPendingProvider>
          <main className="container">
            <header className="header">
              <div style={{ alignItems: "center", display: "flex", flexWrap: "wrap", gap: 12 }}>
                <Link className="brand" href="/products" title="初期画面に戻る">
                  駿河屋価格トラッキング
                </Link>
                {nearestEndAt !== null ? (
                  <TimeSaleCountdown
                    endAt={nearestEndAt.toISOString()}
                    initialNow={now.toISOString()}
                    multipleEndTimes={anotherEndTime !== null}
                  />
                ) : null}
              </div>
              <nav className="header-nav" aria-label="主要ページ">
                <Link className="button secondary" href="/changes">価格変更</Link>
                <div className="history-nav-group">
                  <Link className="button secondary" href="/history">履歴</Link>
                  <Link className="button secondary" href="/owned">所持一覧</Link>
                </div>
                <Link className="button secondary" href="/quiz" aria-label="クイズ" title="クイズ">Q</Link>
                <Link className="button secondary" href="/requests">リクエスト</Link>
                <Link className="button secondary" href="/crawl-review">周期振り分け</Link>
                <Link className="button secondary" href="/crawl-runs">巡回履歴</Link>
              </nav>
            </header>
            {children}
          </main>
        </NavigationPendingProvider>
      </body>
    </html>
  );
}
