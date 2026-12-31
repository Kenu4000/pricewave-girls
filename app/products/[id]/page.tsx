import { loadMandarakeListings } from "@/lib/mandarake-price-db";
import { mandarakePricePoints, mandarakeAvailabilityLabel } from "@/lib/mandarake-prices";
import { productDetailsWithJanRow } from "@/lib/jan-code";
import { DownloadEditionLinks } from "@/components/DownloadEditionLinks";
import { readDownloadEdition } from "@/lib/download-edition-snapshot";
import Link from "next/link";
import { RelatedProducts } from "@/components/RelatedProducts";
import { getRelatedProductGroups } from "@/lib/related-products-server";
import { notFound } from "next/navigation";
import { JunkHistorySections } from "@/components/JunkHistorySections";
import { loadDownloadPrices } from "@/lib/download-price-db";
import { PriceChart } from "@/components/PriceChart";
import { ProductCrawlIntervalControl } from "@/components/ProductCrawlIntervalControl";
import { SeriesPriceChart, type SeriesPriceLine } from "@/components/SeriesPriceChart";
import { readOtherShopSnapshotData } from "@/lib/other-shop-html-snapshot";
import { formatProductDisplayTitle } from "@/lib/product-display-title";
import {
  extractOperatingSystems,
  normalizeFilterChoiceValue,
  splitDetailPeople,
} from "@/lib/product-filter-options";
import { selectDisplayedPriceHistories } from "@/lib/price-history-display";
import { prisma } from "@/lib/prisma";
import { buildSeriesProductGroups, findProductSeries, findSeriesCanonicalTitle } from "@/lib/series-catalog";
import { isInternalProductDetailLabel } from "@/lib/time-sale";
import layoutStyles from "./ProductDetailLayout.module.css";

export const dynamic = "force-dynamic";

function formatPrice(price: number | null | undefined) {
  return price == null ? "未取得" : `${price.toLocaleString("ja-JP")}円`;
}

function formatStockStatus(status: string | null) {
  switch (status) {
    case "in_stock":
      return "在庫あり";
    case "out_of_stock":
      return "在庫なし";
    default:
      return "在庫不明";
  }
}

function formatCondition(condition: string | null | undefined, rank: string | null | undefined) {
  if (rank === "B" || condition) {
    return condition ? `ランクB（${condition}）` : "ランクB";
  }
  return "通常";
}

function parseProductDetails(rawDetails: string | null | undefined): Array<[string, string]> {
  if (!rawDetails) return [];
  try {
    const parsed = JSON.parse(rawDetails) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
    return Object.entries(parsed).filter(
      (entry): entry is [string, string] =>
        !isInternalProductDetailLabel(entry[0]) &&
        typeof entry[1] === "string" &&
        entry[1].length > 0,
    );
  } catch {
    return [];
  }
}

function productListUrl(params: Record<string, string>) {
  return `/products?${new URLSearchParams(params).toString()}`;
}

function DetailValueLinks({ label, value }: { label: string; value: string }) {
  const labelKey = normalizeFilterChoiceValue(label);

  if (["jan", "janコード", "型番"].includes(labelKey.toLowerCase())) {
    if (value === "未取得") return <span className="muted">{value}</span>;
    return <Link href={productListUrl({ name: value })}>{value}</Link>;
  }

  if (["メーカー", "ブランド"].includes(labelKey)) {
    return <Link href={productListUrl({ brand: normalizeFilterChoiceValue(value) })}>{value}</Link>;
  }

  const peopleFilter = ["原画", "原画家"].includes(labelKey)
    ? "illustrator"
    : ["シナリオ", "脚本"].includes(labelKey)
      ? "scenario"
      : ["声優", "キャスト"].includes(labelKey)
        ? "voiceActor"
        : null;
  if (peopleFilter) {
    return (
      <span className="detail-value-links">
        {splitDetailPeople(value).map((person) => (
          <Link
            href={productListUrl({ [peopleFilter]: normalizeFilterChoiceValue(person) })}
            key={person}
          >
            {person}
          </Link>
        ))}
      </span>
    );
  }

  if (["対応os", "動作os", "os", "対応機種", "カテゴリ"].includes(labelKey)) {
    const operatingSystems = extractOperatingSystems(value);
    if (operatingSystems.length > 0) {
      return (
        <span className="detail-value-links">
          {operatingSystems.map((operatingSystem) => (
            <Link href={productListUrl({ os: operatingSystem })} key={operatingSystem}>
              {operatingSystem}
            </Link>
          ))}
        </span>
      );
    }
  }

  if (labelKey === "発売日") {
    const year = value.match(/\d{4}/u)?.[0];
    if (year) return <Link href={productListUrl({ releaseYear: year })}>{value}</Link>;
  }

  return <Link href={productListUrl({ detailLabel: label, detailValue: value })}>{value}</Link>;
}

export default async function ProductDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const productId = Number(id);

  if (!Number.isInteger(productId)) notFound();

  const product = await prisma.product.findUnique({
    where: { id: productId },
    include: {
      histories: { orderBy: { checkedAt: "asc" } },
      junkHistories: { orderBy: [{ checkedAt: "desc" }, { id: "desc" }] },
    },
  });

  if (!product) notFound();
  const displayTitle = formatProductDisplayTitle(product.title);

  const relatedProducts = await prisma.product.findMany({
    where: { title: product.title, id: { not: product.id } },
    select: {
      id: true,
      condition: true,
      conditionRank: true,
      histories: { orderBy: { checkedAt: "asc" } },
    },
  });

  const currentHistories = product.histories.map((history) => ({
    id: history.id,
    productId: product.id,
    checkedAt: history.checkedAt.toISOString(),
    salePrice: history.salePrice,
    regularSalePrice: history.regularSalePrice,
    buyPrice: history.buyPrice,
    stockStatus: history.stockStatus,
    condition: history.condition,
    conditionRank: history.conditionRank,
    isTimeSale: history.isTimeSale,
  }));
  const relatedHistories = relatedProducts.flatMap((relatedProduct) =>
    relatedProduct.histories.map((history) => ({
      id: history.id,
      productId: relatedProduct.id,
      checkedAt: history.checkedAt.toISOString(),
      salePrice: history.salePrice,
      regularSalePrice: history.regularSalePrice,
      buyPrice: history.buyPrice,
      stockStatus: history.stockStatus,
      condition: history.condition,
      conditionRank: history.conditionRank,
      isTimeSale: history.isTimeSale,
    })),
  );
  const histories = [...currentHistories, ...relatedHistories].sort(
    (left, right) =>
      new Date(left.checkedAt).getTime() - new Date(right.checkedAt).getTime() ||
      left.productId - right.productId ||
      left.id - right.id,
  );
  const displayedHistories = selectDisplayedPriceHistories([...histories].reverse());
  const renderHistoryTable = (rows: typeof displayedHistories) => (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>確認日時</th><th>販売価格</th><th>通常価格</th><th>価格状態</th>
                <th>商品状態</th><th>買取価格</th><th>在庫</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((history) => (
                <tr key={`${history.productId}:${history.id}`}>
                  <td>{new Date(history.checkedAt).toLocaleString("ja-JP")}</td>
                  <td>{formatPrice(history.salePrice)}</td>
                  <td>{formatPrice(history.regularSalePrice)}</td>
                  <td>{history.isTimeSale ? "タイムセール" : "通常"}</td>
                  <td>{formatCondition(history.condition, history.conditionRank)}</td>
                  <td>{formatPrice(history.buyPrice)}</td>
                  <td>{formatStockStatus(history.stockStatus)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
  );

  const junkHistoryItems = product.junkHistories.map((history) => ({
    id: history.id,
    sourceType: history.sourceType,
    storeName: history.storeName,
    condition: history.condition,
    price: history.price,
    checkedAt: history.checkedAt.toISOString(),
  }));
  const latestSnapshotAt = currentHistories.at(-1)?.checkedAt ?? null;
  const productDetails = productDetailsWithJanRow(
    Object.fromEntries(parseProductDetails(product.detailsJson)), product,
  );
  const otherShopSnapshot = await readOtherShopSnapshotData(product.surugayaUrl);
  const downloadEdition = await readDownloadEdition(product);
  const downloadPrices = downloadEdition?.sourceId ? (await loadDownloadPrices(prisma,[downloadEdition.sourceId])).get(downloadEdition.sourceId) ?? [] : [];

  const mandarakeListings = (await loadMandarakeListings(prisma, product.id)).get(product.id) ?? [];
  const mandarakePrices = mandarakePricePoints(mandarakeListings);

  const productSeries = findProductSeries(product.title);
  let seriesPriceLines: SeriesPriceLine[] = [];
  if (productSeries) {
    const productCandidates = await prisma.product.findMany({
      select: {
        id: true,
        title: true,
        condition: true,
        conditionRank: true,
      },
    });
    const matchingProducts = productCandidates.filter(candidate =>
      findSeriesCanonicalTitle(candidate.title, productSeries) !== null,
    );
    const seriesProductIds = matchingProducts.map(candidate => candidate.id);
    const seriesHistories = seriesProductIds.length > 0
      ? await prisma.priceHistory.findMany({
          where: {
            productId: { in: seriesProductIds },
            conditionRank: "A",
            condition: null,
          },
          orderBy: [{ checkedAt: "asc" }, { id: "asc" }],
          select: {
            productId: true,
            checkedAt: true,
            salePrice: true,
            buyPrice: true,
          },
        })
      : [];
    const historiesByProduct = new Map<
      number,
      Array<{ checkedAt: string; salePrice: number | null; buyPrice: number | null }>
    >();
    for (const history of seriesHistories) {
      const bucket = historiesByProduct.get(history.productId) ?? [];
      bucket.push({
        checkedAt: history.checkedAt.toISOString(),
        salePrice: history.salePrice,
        buyPrice: history.buyPrice,
      });
      historiesByProduct.set(history.productId, bucket);
    }
    const seriesGroups = buildSeriesProductGroups(productSeries, matchingProducts.map(candidate => ({
      ...candidate,
      hasNormalPriceHistory: (historiesByProduct.get(candidate.id) ?? []).some(
        history => history.salePrice !== null || history.buyPrice !== null,
      ),
    })));
    seriesPriceLines = seriesGroups
      .map((group) => {
        const representativeProductId = group.productIds.find((seriesProductId) =>
          (historiesByProduct.get(seriesProductId) ?? []).some(
            (history) => history.salePrice !== null || history.buyPrice !== null,
          ),
        ) ?? group.productIds[0];
        return {
          productId: representativeProductId,
          title: group.title,
          histories: group.productIds
            .flatMap((seriesProductId) => historiesByProduct.get(seriesProductId) ?? [])
            .sort(
              (left, right) =>
                new Date(left.checkedAt).getTime() - new Date(right.checkedAt).getTime(),
            ),
        };
      })
      .filter((line) =>
        line.histories.some(
          (history) => history.salePrice !== null || history.buyPrice !== null,
        ),
      );
  }

  const relatedGroups = await getRelatedProductGroups(product.id);
  const relatedIds = [...relatedGroups.versions,...relatedGroups.series,...relatedGroups.related].map(item=>item.id);
  const relatedCards = [];
  // SQLite parameter limits apply even to unusually large edition groups.
  for (let start=0;start<relatedIds.length;start+=400) {
    relatedCards.push(...await prisma.product.findMany({
      where:{id:{in:relatedIds.slice(start,start+400)}},
      select:{id:true,title:true,imageUrl:true,manufacturer:true,latestSalePrice:true,latestBuyPrice:true,stockStatus:true,conditionRank:true},
    }));
  }

  return (
    <section className="product-detail-page">
      <div className="detail-toolbar">
        <Link className="detail-back-link" href="/products">← 商品一覧へ</Link>
      </div>

      <section className="card detail-overview">
        <aside className="detail-media">
          <div className="detail-product-image">
            {product.imageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img alt={displayTitle} src={product.imageUrl} />
            ) : (
              <span className="muted">No Image</span>
            )}
          </div>
          <div className="price-row">
            <a className="button secondary" href={product.surugayaUrl} rel="noreferrer" target="_blank">
              駿河屋ページを開く
            </a>
            <DownloadEditionLinks edition={downloadEdition} />
          </div>
        </aside>

        <article className="detail-summary">
          <header>
            <h1>{displayTitle}</h1>
            <p className="muted">最終更新: {product.updatedAt.toLocaleString("ja-JP")}</p>
          </header>
          <div className="price-row">
            <span className="badge">販売価格: {formatPrice(product.latestSalePrice)}</span>
            <span className="badge">買取価格: {formatPrice(product.latestBuyPrice)}</span>
            <span className="badge">{formatStockStatus(product.stockStatus)}</span>
            <span className="badge">状態: {formatCondition(product.condition, product.conditionRank)}</span>
            {product.isTimeSale ? <span className="badge">タイムセール中</span> : null}
            {product.isTimeSale && product.latestRegularSalePrice !== null ? (
              <span className="badge">通常価格: {formatPrice(product.latestRegularSalePrice)}</span>
            ) : null}
          </div>
        </article>

        <section className="detail-chart-panel">
          <h2>価格推移</h2>
          <PriceChart histories={histories} downloadPrices={downloadPrices} mandarakePrices={mandarakePrices} />
          {productSeries ? (
            <SeriesPriceChart
              definedTitleCount={productSeries.titles.length}
              lines={seriesPriceLines}
              seriesName={productSeries.name}
            />
          ) : null}
        </section>

        <div className={layoutStyles.crawlControl}>
          <ProductCrawlIntervalControl
            initialValue={product.crawlIntervalDays as 1 | 3 | 7 | 14 | null}
            productId={product.id}
          />
        </div>
      </section>

      {mandarakeListings.map(listing => {
        const latest = listing.histories.at(-1);
        return latest ? (
          <section className="card detail-section" key={listing.id}>
            <h2>まんだらけ（手動記録・試験）</h2>
            <p>{listing.title} ・ {listing.shopName}</p>
            <p>{formatPrice(latest.price)} ・ {latest.condition} ・ {mandarakeAvailabilityLabel(latest.availability)}</p>
            <p className="muted">確認日時: {new Date(latest.checkedAt).toLocaleString("ja-JP", {timeZone:"Asia/Tokyo"})} ・ 掲載時の価格</p>
            <a className="button" href={listing.url} target="_blank" rel="noreferrer">まんだらけで開く</a>
          </section>
        ) : null;
      })}
      <RelatedProducts groups={relatedGroups} products={relatedCards} />

      <section className="card detail-section">
        <h2>駿河屋の商品詳細情報</h2>
        <dl className="surugaya-detail-grid">
          {productDetails.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd><DetailValueLinks label={label} value={value} /></dd>
            </div>
          ))}
        </dl>
        {productDetails.length === 1 && productDetails[0][1] === "未取得" ? (
          <p className="muted">
            詳細情報は未取得です。Edgeでこの商品を開き、拡張機能からもう一度記録すると補完されます。
          </p>
        ) : null}
      </section>

      <JunkHistorySections
        items={junkHistoryItems}
        latestSnapshotAt={latestSnapshotAt}
        otherShopSnapshot={otherShopSnapshot}
        surugayaUrl={product.surugayaUrl}
      />

      <section className="card history-panel">
        {displayedHistories.length > 5 ? (
          <>
            <details className={layoutStyles.historyDetails}>
              <summary className={`history-summary ${layoutStyles.historyToggle}`}>
                <h2>価格履歴</h2>
                <span className="muted">
                  <span className={layoutStyles.historyClosed}>最新5件 / {displayedHistories.length.toLocaleString("ja-JP")}件表示対象 · 展開 ▾</span>
                  <span className={layoutStyles.historyOpen}>直近10件＋過去の価格変化 · 格納 ▴</span>
                </span>
              </summary>
              {renderHistoryTable(displayedHistories)}
            </details>
            <div className={layoutStyles.historyPreview}>
              {renderHistoryTable(displayedHistories.slice(0, 5))}
            </div>
          </>
        ) : (
          <>
            <div className="history-summary">
              <h2>価格履歴</h2>
              <span className="muted">{displayedHistories.length.toLocaleString("ja-JP")}件</span>
            </div>
            {renderHistoryTable(displayedHistories)}
          </>
        )}
      </section>
    </section>
  );
}
