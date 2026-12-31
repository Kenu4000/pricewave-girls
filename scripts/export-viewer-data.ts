import { loadMandarakeListings } from "@/lib/mandarake-price-db";
import { detailsWithStoredIdentifiers, storedJanCode } from "@/lib/jan-code";
import { loadDownloadPrices } from "@/lib/download-price-db";
import { readDownloadSnapshot } from "@/lib/download-edition-snapshot";
import { downloadLinkStatus, snapshotEntry } from "@/lib/download-editions.mjs";
import { PrismaClient } from "@prisma/client";
import { exportRelatedProductShards, buildRelatedCardShards } from "@/lib/related-products";
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  exportOtherShopSnapshots,
  readOtherShopSnapshotData,
} from "@/lib/other-shop-html-snapshot";
import { detailFilterValue, splitDetailPeople } from "@/lib/product-filter-options";
import { buildProductSearchText } from "@/lib/search-text";
import { isInternalProductDetailLabel } from "@/lib/time-sale";

const prisma = new PrismaClient();
const ROOT = process.cwd();
const OUTPUT_DIR = path.join(ROOT, "viewer-dist");
const STATIC_DIR = path.join(ROOT, "viewer");
const PRODUCT_DATA_DIR = path.join(OUTPUT_DIR, "data", "products");
const OTHER_SHOP_DATA_DIR = path.join(OUTPUT_DIR, "data", "other-shops");
const PEOPLE_DETAIL_LABELS = new Set(["原画", "原画家", "シナリオ", "脚本", "声優", "キャスト"]);

type JsonValue = unknown;

function parseDetailsJson(raw: string | null): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

function latestChangedAt(
  salePriceChangedAt: Date | null,
  buyPriceChangedAt: Date | null,
): Date | null {
  if (!salePriceChangedAt) return buyPriceChangedAt;
  if (!buyPriceChangedAt) return salePriceChangedAt;
  return salePriceChangedAt > buyPriceChangedAt ? salePriceChangedAt : buyPriceChangedAt;
}

function latestCheckedAt(product: {
  updatedAt: Date;
  histories: Array<{ checkedAt: Date }>;
}): Date {
  return product.histories.at(-1)?.checkedAt ?? product.updatedAt;
}

function detailIndexValues(label: string, value: string): string[] {
  const normalizedLabel = label.normalize("NFKC").trim();
  if (!PEOPLE_DETAIL_LABELS.has(normalizedLabel)) return [value];
  return [...new Set([value, ...splitDetailPeople(value)])];
}

async function writeCompactJson(fileName: string, value: JsonValue): Promise<void> {
  await writeFile(path.join(OUTPUT_DIR, "data", fileName), JSON.stringify(value), "utf8");
}

async function main() {
  await rm(OUTPUT_DIR, { recursive: true, force: true });
  await mkdir(PRODUCT_DATA_DIR, { recursive: true });
  await cp(STATIC_DIR, OUTPUT_DIR, { recursive: true });
  await cp(path.join(ROOT, "public", "jan-scanner"), path.join(OUTPUT_DIR, "jan-scanner"), { recursive: true });
  await exportOtherShopSnapshots(OTHER_SHOP_DATA_DIR);
  await writeFile(path.join(OUTPUT_DIR, ".nojekyll"), "", "utf8");

  const products = await prisma.product.findMany({
    include: {
      histories: { orderBy: [{ checkedAt: "asc" }, { id: "asc" }] },
      junkHistories: { orderBy: [{ checkedAt: "desc" }, { id: "desc" }] },
    },
  });

  products.sort((left, right) => {
    const timeDifference = latestCheckedAt(right).getTime() - latestCheckedAt(left).getTime();
    return timeDifference || right.id - left.id;
  });

  const priceChanges = await prisma.priceChange.findMany({
    where: {
      type: { in: ["sale", "buy"] },
      previousPrice: { not: null },
      currentPrice: { not: null },
    },
    orderBy: [{ changedAt: "desc" }, { id: "desc" }],
    include: {
      product: {
        select: { id: true, title: true, manufacturer: true, imageUrl: true },
      },
    },
  });

  const latestChangeByProduct = new Map<
    number,
    { sale?: (typeof priceChanges)[number]; buy?: (typeof priceChanges)[number] }
  >();
  for (const change of priceChanges) {
    const current = latestChangeByProduct.get(change.productId) ?? {};
    if (change.type === "sale" && !current.sale) current.sale = change;
    if (change.type === "buy" && !current.buy) current.buy = change;
    latestChangeByProduct.set(change.productId, current);
  }

  const publicDetails = (product: (typeof products)[number]) => detailsWithStoredIdentifiers(parseDetailsJson(product.detailsJson), product);
  const detailIndex = new Map<string, number[]>();
  for (const product of products) {
    for (const [label, value] of Object.entries(publicDetails(product))) {
      if (isInternalProductDetailLabel(label)) continue;
      for (const indexedValue of detailIndexValues(label, value)) {
        const key = detailFilterValue(label, indexedValue);
        const ids = detailIndex.get(key) ?? [];
        if (!ids.includes(product.id)) ids.push(product.id);
        detailIndex.set(key, ids);
      }
    }
  }

  const downloadSnapshot = await readDownloadSnapshot();
  const matchedIds = products.map(p=>snapshotEntry(downloadSnapshot,p)?.sourceId).filter((id):id is number=>typeof id==="number");
  const downloadPrices = await loadDownloadPrices(prisma,matchedIds);
  const mandarakeListings = await loadMandarakeListings(prisma);
  const downloadPriceDir=path.join(OUTPUT_DIR,"data","download-prices");
  await mkdir(downloadPriceDir,{recursive:true});
  for (const [id,points] of downloadPrices) await writeFile(path.join(downloadPriceDir,`${id}.json`),JSON.stringify(points),"utf8");
  const summaries = products.map((product) => {
    const latestChange = latestChangeByProduct.get(product.id);
    return {
      id: product.id,
      title: product.title,
      surugayaUrl: product.surugayaUrl,
      imageUrl: product.imageUrl,
      manufacturer: product.manufacturer,
      releaseDate: product.releaseDate,
      listPrice: product.listPrice,
      janCode: storedJanCode(product),
      downloadLinkStatus: downloadLinkStatus(snapshotEntry(downloadSnapshot, product)),
      modelNumber: product.modelNumber,
      crawlIntervalDays: product.crawlIntervalDays,
      latestSalePrice: product.latestSalePrice,
      latestRegularSalePrice: product.latestRegularSalePrice,
      latestBuyPrice: product.latestBuyPrice,
      stockStatus: product.stockStatus,
      condition: product.condition,
      conditionRank: product.conditionRank,
      isTimeSale: product.isTimeSale,
      timeSaleStartedAt: product.timeSaleStartedAt,
      timeSaleEndsAt: product.timeSaleEndsAt,
      updatedAt: latestCheckedAt(product),
      priceChangedAt: latestChangedAt(product.salePriceChangedAt, product.buyPriceChangedAt),
      historyCount: product.histories.length,
      latestChanges: {
        sale: latestChange?.sale
          ? {
              previousPrice: latestChange.sale.previousPrice,
              currentPrice: latestChange.sale.currentPrice,
              changedAt: latestChange.sale.changedAt,
            }
          : null,
        buy: latestChange?.buy
          ? {
              previousPrice: latestChange.buy.previousPrice,
              currentPrice: latestChange.buy.currentPrice,
              changedAt: latestChange.buy.changedAt,
            }
          : null,
      },
    };
  });

  const searchTextByProductId = Object.fromEntries(
    products.map((product) => [String(product.id), buildProductSearchText(product)]),
  );

  const publicChanges = priceChanges.map((change) => ({
    id: change.id,
    productId: change.productId,
    type: change.type,
    previousPrice: change.previousPrice,
    currentPrice: change.currentPrice,
    changedAt: change.changedAt,
    product: change.product,
  }));

  // 同名の通常品・状態違い商品をローカル版と同じ履歴グラフに統合する。
  const idsByTitle = new Map<string, number[]>();
  for (const product of products) {
    const ids = idsByTitle.get(product.title) ?? [];
    ids.push(product.id);
    idsByTitle.set(product.title, ids);
  }
  const relatedPriceHistoryIndex = Object.fromEntries(
    [...idsByTitle.values()].filter(ids => ids.length > 1)
      .flatMap(ids => ids.map(id => [String(id), ids.filter(other => other !== id)])),
  );
  await writeCompactJson("related-price-histories.json", relatedPriceHistoryIndex);

  // Precompute with the same engine used by local product pages.
  const relatedShards = exportRelatedProductShards(products);
  await mkdir(path.join(OUTPUT_DIR,"data","related-products"),{recursive:true});
  for (const [index,shard] of relatedShards.entries()) {
    await writeCompactJson(`related-products/${index}.json`,shard);
  }

  for (const [index,shard] of buildRelatedCardShards(products).entries()) {
    await writeCompactJson(`related-products/cards-${index}.json`,shard);
  }

  const generatedAt = new Date();
  // app.jsは互換のためindex.jsonを読み続けるが、初回表示に不要な10,000件超の商品一覧は入れない。
  // タイムセール終了カウントダウンに必要な最小商品だけをbootstrapとして残す。
  const bootstrapProducts = summaries.filter(
    (product) => product.isTimeSale && product.timeSaleEndsAt,
  );

  await Promise.all([
    writeCompactJson("index.json", {
      generatedAt,
      productCount: summaries.length,
      products: bootstrapProducts,
      priceChanges: [],
      splitData: true,
    }),
    writeCompactJson("changes.json", {
      generatedAt,
      priceChanges: publicChanges,
    }),
    writeCompactJson("products.json", {
      generatedAt,
      productCount: summaries.length,
      products: summaries,
    }),
    writeCompactJson("search-index.json", {
      generatedAt,
      searchTextByProductId,
    }),
    writeCompactJson("detail-index.json", {
      generatedAt,
      filters: Object.fromEntries(detailIndex),
    }),
  ]);

  for (const product of products) {
    const otherShopSnapshot = await readOtherShopSnapshotData(product.surugayaUrl);
    await writeFile(
      path.join(PRODUCT_DATA_DIR, `${product.id}.json`),
      JSON.stringify(
        {
          product: {
            id: product.id,
            title: product.title,
            surugayaUrl: product.surugayaUrl,
            imageUrl: product.imageUrl,
            manufacturer: product.manufacturer,
            releaseDate: product.releaseDate,
            listPrice: product.listPrice,
            modelNumber: product.modelNumber,
            janCode: storedJanCode(product),
            category: product.category,
            details: publicDetails(product),
            crawlIntervalDays: product.crawlIntervalDays,
            latestSalePrice: product.latestSalePrice,
            latestRegularSalePrice: product.latestRegularSalePrice,
            latestBuyPrice: product.latestBuyPrice,
            stockStatus: product.stockStatus,
            condition: product.condition,
            conditionRank: product.conditionRank,
            isTimeSale: product.isTimeSale,
            timeSaleStartedAt: product.timeSaleStartedAt,
            timeSaleEndsAt: product.timeSaleEndsAt,
            updatedAt: latestCheckedAt(product),
          },
          histories: product.histories,
          junkHistories: product.junkHistories,
          downloadEdition: snapshotEntry(downloadSnapshot, product),
          mandarakeListings: mandarakeListings.get(product.id),
          downloadPricePath: (()=>{ const id=snapshotEntry(downloadSnapshot,product)?.sourceId; return id && downloadPrices.has(id) ? `data/download-prices/${id}.json` : null; })(),
          otherShopSnapshot: otherShopSnapshot
            ? {
                ...otherShopSnapshot,
                path: `data/other-shops/${otherShopSnapshot.productCode}.json`,
              }
            : null,
        },
        null,
        2,
      ),
      "utf8",
    );
  }

  console.log(`GitHub Pages用スナップショット: ${summaries.length}商品`);
  console.log(`初期bootstrap: ${bootstrapProducts.length.toLocaleString("ja-JP")}商品`);
  console.log(`商品詳細絞り込み索引: ${detailIndex.size.toLocaleString("ja-JP")}条件`);
  console.log("Viewer一覧・価格変更・検索索引を用途別JSONへ分割しました。");
  console.log(`出力先: ${OUTPUT_DIR}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
