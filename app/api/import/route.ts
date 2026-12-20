import { NextResponse } from "next/server";
import { importJanDiagnostic } from "@/lib/jan-import-diagnostic";
import { replaceAlternateConditionItems } from "@/lib/alternate-condition-items";
import { replaceEmbeddedOtherShopItems } from "@/lib/other-shop-items";
import { syncOtherShopSnapshotFromProductHtml } from "@/lib/other-shop-html-snapshot";
import {
  applyCanonicalCrawlFallback,
  applySelectedCrawlSourceOffer,
  crawlSourceUrlFromDetailsJson,
  hasSurugayaCrawlSourceSelector,
  resolveProductCrawlSourceUrl,
  withProductCrawlSource,
} from "@/lib/product-crawl-source";
import { preserveIndividualDetailPeople } from "@/lib/product-detail-people";
import { productImportQueue } from "@/lib/product-import-queue";
import { stageProductSnapshot } from "@/lib/product-import-sessions";
import { withProductManufacturerOverride } from "@/lib/product-manufacturer-override";
import { registrationAuditExcludedTitle, registrationAuditStockDecision } from "@/lib/registration-audit-stock";
import { prisma } from "@/lib/prisma";
import {
  InvalidSurugayaUrlError,
  normalizeSurugayaUrl,
  parseProductHtml,
  withBuyPageProductIdentifiers,
} from "@/lib/surugaya";
import { withProductStateStorageMarkers } from "@/lib/time-sale";

export const runtime = "nodejs";

// 商品HTMLには /product/other/ の一覧HTMLを1回だけ埋め込む。
// 解析後は構造化スナップショットとJunkHistoryへ保存する。
const MAX_HTML_SIZE = 16 * 1024 * 1024;

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      url?: unknown;
      sourceUrl?: unknown;
      html?: unknown;
      buyPageHtml?: unknown;
      janLookupState?: unknown;
      janLookupHttpStatus?: unknown;
      checkedAt?: unknown;
      sessionId?: unknown;
      registrationAuditInStockOnly?: unknown;
    };
    const url = typeof body.url === "string" ? body.url.trim() : "";
    const sourceUrl = typeof body.sourceUrl === "string" ? body.sourceUrl.trim() : url;
    const html = typeof body.html === "string" ? body.html : "";
    const sessionId = typeof body.sessionId === "string" ? body.sessionId : null;

    if (!url || !html) {
      return NextResponse.json(
        { error: "商品ページのURLと表示内容が必要です" },
        { status: 400 },
      );
    }

    if (html.length > MAX_HTML_SIZE) {
      return NextResponse.json(
        { error: "商品ページと他ショップ一覧のデータが大きすぎます" },
        { status: 413 },
      );
    }

    // 商品の同一性はクエリなしURLで保持し、店舗個体URLは別の内部情報として保持する。
    const normalizedUrl = normalizeSurugayaUrl(sourceUrl || url);
    const existing = await prisma.product.findUnique({
      where: { surugayaUrl: normalizedUrl },
      select: { detailsJson: true, janCode: true },
    });
    const existingSourceUrl = crawlSourceUrlFromDetailsJson(existing?.detailsJson);
    const requestedSourceUrl = hasSurugayaCrawlSourceSelector(sourceUrl)
      ? sourceUrl
      : null;
    const resolvedSourceUrl = requestedSourceUrl
      ? resolveProductCrawlSourceUrl(requestedSourceUrl, html)
      : null;

    if (requestedSourceUrl) {
      const requested = new URL(requestedSourceUrl);
      const resolved = resolvedSourceUrl ? new URL(resolvedSourceUrl) : null;
      if (
        requested.searchParams.get("tenpo_cd") &&
        !requested.searchParams.get("branch_number") &&
        !resolved?.searchParams.get("branch_number")
      ) {
        return NextResponse.json(
          {
            error:
              "店舗商品を特定できませんでした。取扱店舗一覧を読み込んでから、もう一度記録してください。",
          },
          { status: 422 },
        );
      }
    }

    // JANの補助取得を待つ前に販売ページを確認した時刻を保持する。
    // 旧拡張機能・不正な時刻の場合は従来どおり受信時刻を使用する。
    const receivedAt = new Date();
    const observedAt = typeof body.checkedAt === "string" ? new Date(body.checkedAt) : null;
    const checkedAt = observedAt && Number.isFinite(observedAt.getTime()) &&
      observedAt.getTime() <= receivedAt.getTime() &&
      receivedAt.getTime() - observedAt.getTime() <= 2 * 60 * 60_000
      ? observedAt : receivedAt;

    const saleProduct = parseProductHtml(html);
    const parsed = typeof body.buyPageHtml === "string" && body.buyPageHtml.length <= 2 * 1024 * 1024
      ? withBuyPageProductIdentifiers(saleProduct, normalizedUrl, body.buyPageHtml)
      : saleProduct;
    const withSafeConditions = replaceAlternateConditionItems(html, parsed);
    const withSafeOtherShops = replaceEmbeddedOtherShopItems(html, withSafeConditions);
    const withPeople = preserveIndividualDetailPeople(html, withSafeOtherShops);
    const withState = withProductStateStorageMarkers(html, withPeople);
    // A plain product URL must not be overridden by a previously selected offer.
    const withSource = resolvedSourceUrl
      ? withProductCrawlSource(
          applySelectedCrawlSourceOffer(withState, resolvedSourceUrl, html),
          resolvedSourceUrl,
        )
      : applyCanonicalCrawlFallback(withState, existingSourceUrl, html);
    const fetched = withProductManufacturerOverride(withSource);
    const jan = importJanDiagnostic({
      existing, saleProduct, fetched, lookupState: body.janLookupState, httpStatus: body.janLookupHttpStatus,
      buyHtmlReceived: typeof body.buyPageHtml === "string" && body.buyPageHtml.length > 0,
    });

    // This exclusion is opt-in for registration audits only. Check the
    // current page before writing history, staging a product or saving a shop snapshot.
    if (body.registrationAuditInStockOnly === true) {
      const keyword = registrationAuditExcludedTitle(saleProduct.title);
      if (keyword) return NextResponse.json({ skipped: "excluded_title", keyword });
      const decision = registrationAuditStockDecision(withSafeOtherShops);
      if (decision === "out_of_stock") {
        return NextResponse.json({ skipped: "out_of_stock" });
      }
      if (decision === "unknown") {
        return NextResponse.json({ error: "在庫状態を確認できないため登録を見送りました。" }, { status: 422 });
      }
    }

    // /product/other/ は一度だけ取得し、表示端末に依存しない構造化データへ変換して保存する。
    // スナップショット保存失敗で価格取込自体を止めない。
    try {
      await syncOtherShopSnapshotFromProductHtml({
        surugayaUrl: normalizedUrl,
        productHtml: html,
        checkedAt,
      });
    } catch (snapshotError) {
      console.error("他店舗一覧スナップショットの保存に失敗しました", snapshotError);
    }

    if (sessionId) {
      const stagedCount = await stageProductSnapshot(sessionId, {
        surugayaUrl: normalizedUrl,
        fetched,
        checkedAt,
      });
      return NextResponse.json({ staged: true, stagedCount, jan }, { status: 202 });
    }

    const product = await productImportQueue.enqueue({
      surugayaUrl: normalizedUrl,
      fetched,
      checkedAt,
    });

    return NextResponse.json({ id: product.id, jan }, { status: 201 });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "商品の取込に失敗しました";
    const status = caught instanceof InvalidSurugayaUrlError ? 400 : 422;
    return NextResponse.json({ error: message }, { status });
  }
}
