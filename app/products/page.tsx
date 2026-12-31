import { SearchPendingForm, SearchSubmitButton } from "@/components/SearchPendingForm";
import type { Prisma } from "@prisma/client";
import { readDownloadSnapshot } from "@/lib/download-edition-snapshot";
import { downloadLinkStatus, matchesDownloadLinkFilter, snapshotEntry, type DownloadLinkFilter } from "@/lib/download-editions.mjs";
import Link from "@/components/NavigationPendingLink";
import { ProductGrid } from "@/components/ProductGrid";
import { ProductListCount } from "@/components/ProductListCount";
import {
  buildProductFilterCatalog,
  detailFilterValue,
  findPriceBand,
  PRICE_BANDS,
  type ProductFilterCatalog,
  type RankedFilterOptions,
} from "@/lib/product-filter-options";
import { intersectProductIdFilters, findProductCandidates } from "@/lib/product-id-filters";
import { sortProductIdsByLatestHistory } from "@/lib/product-history-order";
import { sortProductsByInterest } from "@/lib/product-interest-score";
import { sortProductsByPriceSpread } from "@/lib/product-price-spread";
import { conditionUnannotatedProductIds } from "@/lib/product-title-condition";
import { prisma } from "@/lib/prisma";
import { productIncludesSearchText } from "@/lib/search-text";
import type { ProductPreview } from "@/lib/product-preview";
import intervalStyles from "./CrawlIntervalFilter.module.css";

export const dynamic = "force-dynamic";

const SORT_OPTIONS = [
  { value: "updated-desc", label: "確認履歴が新しい順" },
  { value: "updated-asc", label: "確認履歴が古い順" },
  { value: "interesting-desc", label: "注目度が高い順" },
  { value: "sale-asc", label: "販売価格が安い順" },
  { value: "sale-desc", label: "販売価格が高い順" },
  { value: "buy-desc", label: "買取価格が高い順" },
  { value: "buy-asc", label: "買取価格が安い順" },
  { value: "spread-desc", label: "販売・買取の差が大きい順" },
  { value: "spread-asc", label: "販売・買取の差が小さい順" },
  { value: "release-desc", label: "発売年度が新しい順" },
  { value: "release-asc", label: "発売年度が古い順" },
] as const;

const PAGE_SIZES = [24, 48, 96] as const;
const STOCK_OPTIONS = [
  { value: "", label: "すべて" },
  { value: "in_stock", label: "在庫あり" },
  { value: "out_of_stock", label: "在庫なし" },
  { value: "unknown", label: "在庫不明" },
] as const;
const DOWNLOAD_LINK_OPTIONS = [
  { value: "", label: "すべて" },
  { value: "no_link", label: "リンクなし（全件）" },
  { value: "not_listed", label: "リンクなし（照合済み）" },
  { value: "listed", label: "リンクあり" },
  { value: "unknown", label: "未照合・判定不能" },
] as const;
const CRAWL_INTERVAL_OPTIONS = [
  { value: "", label: "すべて", tone: "all" },
  { value: "1", label: "1日", tone: "one" },
  { value: "3", label: "3日", tone: "three" },
  { value: "7", label: "7日", tone: "seven" },
  { value: "14", label: "14日", tone: "fourteen" },
  { value: "off", label: "無", tone: "off" },
] as const;
type SortKey = (typeof SORT_OPTIONS)[number]["value"];
type HistorySortKey = Extract<SortKey, "updated-desc" | "updated-asc">;
type SpreadSortKey = Extract<SortKey, "spread-asc" | "spread-desc">;
type InterestSortKey = Extract<SortKey, "interesting-desc">;
type DatabaseSortKey = Exclude<SortKey, HistorySortKey | SpreadSortKey | InterestSortKey>;
type PageSize = (typeof PAGE_SIZES)[number];
type StockFilter = (typeof STOCK_OPTIONS)[number]["value"];
type CrawlIntervalFilter = (typeof CRAWL_INTERVAL_OPTIONS)[number]["value"];
type ConditionTitleFilter = "" | "exclude";

type ProductFilters = {
  name: string;
  brand: string;
  os: string;
  illustrator: string;
  scenario: string;
  voiceActor: string;
  releaseYear: string;
  saleBand: string;
  buyBand: string;
  stock: StockFilter;
  downloadLink: DownloadLinkFilter;
  crawlInterval: CrawlIntervalFilter;
  conditionTitle: ConditionTitleFilter;
  detailLabel: string;
  detailValue: string;
};

const SORT_ORDERS = {
  "sale-asc": [
    { latestSalePrice: { sort: "asc", nulls: "last" } },
    { title: "asc" },
    { id: "asc" },
  ],
  "sale-desc": [
    { latestSalePrice: { sort: "desc", nulls: "last" } },
    { title: "asc" },
    { id: "asc" },
  ],
  "buy-desc": [
    { latestBuyPrice: { sort: "desc", nulls: "last" } },
    { title: "asc" },
    { id: "asc" },
  ],
  "buy-asc": [
    { latestBuyPrice: { sort: "asc", nulls: "last" } },
    { title: "asc" },
    { id: "asc" },
  ],
  "release-desc": [
    { releaseDate: { sort: "desc", nulls: "last" } },
    { title: "asc" },
    { id: "asc" },
  ],
  "release-asc": [
    { releaseDate: { sort: "asc", nulls: "last" } },
    { title: "asc" },
    { id: "asc" },
  ],
} satisfies Record<DatabaseSortKey, Prisma.ProductOrderByWithRelationInput[]>;

const PRODUCT_INCLUDE = {
  histories: { orderBy: { checkedAt: "desc" as const }, take: 1 },
} satisfies Prisma.ProductInclude;
type ListedProduct = Prisma.ProductGetPayload<{ include: typeof PRODUCT_INCLUDE }>;

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function firstValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function parsePositiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function parseSort(value: string | undefined): SortKey {
  return SORT_OPTIONS.some((option) => option.value === value)
    ? (value as SortKey)
    : "updated-desc";
}

function parsePageSize(value: string | undefined): PageSize {
  const parsed = Number(value);
  return PAGE_SIZES.includes(parsed as PageSize) ? (parsed as PageSize) : 24;
}

function parseText(value: string | undefined, maxLength = 200): string {
  return value?.trim().slice(0, maxLength) ?? "";
}

function parseReleaseYear(value: string | undefined): string {
  const parsed = parseText(value);
  return /^\d{4}$/.test(parsed) ? parsed : "";
}

function parsePriceBand(value: string | undefined): string {
  const parsed = parseText(value);
  return findPriceBand(parsed) ? parsed : "";
}

function parseStock(value: string | undefined): StockFilter {
  return STOCK_OPTIONS.some((option) => option.value === value)
    ? (value as StockFilter)
    : "";
}

function parseDownloadLink(value: string | undefined): DownloadLinkFilter {
  return DOWNLOAD_LINK_OPTIONS.some((option) => option.value === value) ? value as DownloadLinkFilter : "";
}

function parseCrawlInterval(value: string | undefined): CrawlIntervalFilter {
  return CRAWL_INTERVAL_OPTIONS.some((option) => option.value === value)
    ? (value as CrawlIntervalFilter)
    : "";
}

function parseConditionTitle(value: string | undefined): ConditionTitleFilter {
  return value === "exclude" ? "exclude" : "";
}

function parseFilters(query: Record<string, string | string[] | undefined>): ProductFilters {
  return {
    name: parseText(firstValue(query.name)),
    brand: parseText(firstValue(query.brand)),
    os: parseText(firstValue(query.os)),
    illustrator: parseText(firstValue(query.illustrator)),
    scenario: parseText(firstValue(query.scenario)),
    voiceActor: parseText(firstValue(query.voiceActor)),
    releaseYear: parseReleaseYear(firstValue(query.releaseYear)),
    saleBand: parsePriceBand(firstValue(query.saleBand)),
    buyBand: parsePriceBand(firstValue(query.buyBand)),
    stock: parseStock(firstValue(query.stock)),
    downloadLink: parseDownloadLink(firstValue(query.downloadLink)),
    crawlInterval: parseCrawlInterval(firstValue(query.crawlInterval)),
    conditionTitle: parseConditionTitle(firstValue(query.conditionTitle)),
    detailLabel: parseText(firstValue(query.detailLabel), 30),
    detailValue: parseText(firstValue(query.detailValue), 500),
  };
}

function hasActiveFilters(filters: ProductFilters): boolean {
  return Object.values(filters).some(Boolean);
}

function isHistorySort(sort: SortKey): sort is HistorySortKey {
  return sort === "updated-desc" || sort === "updated-asc";
}

function isSpreadSort(sort: SortKey): sort is SpreadSortKey {
  return sort === "spread-asc" || sort === "spread-desc";
}

function isInterestSort(sort: SortKey): sort is InterestSortKey {
  return sort === "interesting-desc";
}

// Catalog-backed filters can match tens of thousands of IDs. Keep these
// intersections out of SQLite's parameter list (especially NOT IN).
function indexedProductIds(
  filters: ProductFilters,
  catalog: ProductFilterCatalog,
  conditionTitleAllowedIds: number[],
  downloadLinkAllowedIds: number[] | null,
  searchTextAllowedIds: number[] | null,
): Set<number> | null {
  const groups: number[][] = [];
  const add = (value: string, index: ProductFilterCatalog["brands"]) => {
    if (value) groups.push(index.productIds.get(value) ?? []);
  };
  add(filters.brand, catalog.brands);
  add(filters.os, catalog.operatingSystems);
  add(filters.illustrator, catalog.illustrators);
  add(filters.scenario, catalog.scenarios);
  add(filters.voiceActor, catalog.voiceActors);
  if (filters.conditionTitle === "exclude") groups.push(conditionTitleAllowedIds);
  if (filters.detailLabel && filters.detailValue) {
    groups.push(catalog.detailProductIds.get(
      detailFilterValue(filters.detailLabel, filters.detailValue),
    ) ?? []);
  }
  if (downloadLinkAllowedIds !== null) groups.push(downloadLinkAllowedIds);
  if (searchTextAllowedIds !== null) groups.push(searchTextAllowedIds);
  return intersectProductIdFilters(groups);
}

function buildProductWhere(filters: ProductFilters): Prisma.ProductWhereInput {
  const conditions: Prisma.ProductWhereInput[] = [];
  if (filters.releaseYear) {
    conditions.push({ releaseDate: { startsWith: `${filters.releaseYear}-` } });
  }

  const saleBand = findPriceBand(filters.saleBand);
  if (saleBand?.unknown) {
    conditions.push({ latestSalePrice: null });
  } else if (saleBand) {
    conditions.push({
      latestSalePrice: {
        ...(saleBand.min !== undefined ? { gte: saleBand.min } : {}),
        ...(saleBand.max !== undefined ? { lte: saleBand.max } : {}),
      },
    });
  }

  const buyBand = findPriceBand(filters.buyBand);
  if (buyBand?.unknown) {
    conditions.push({ latestBuyPrice: null });
  } else if (buyBand) {
    conditions.push({
      latestBuyPrice: {
        ...(buyBand.min !== undefined ? { gte: buyBand.min } : {}),
        ...(buyBand.max !== undefined ? { lte: buyBand.max } : {}),
      },
    });
  }
  if (filters.stock === "unknown") {
    conditions.push({ OR: [{ stockStatus: "unknown" }, { stockStatus: null }] });
  } else if (filters.stock) {
    conditions.push({ stockStatus: filters.stock });
  }
  if (filters.crawlInterval === "off") {
    conditions.push({ crawlIntervalDays: null });
  } else if (filters.crawlInterval) {
    conditions.push({ crawlIntervalDays: Number(filters.crawlInterval) });
  }

  return conditions.length > 0 ? { AND: conditions } : {};
}

function addFilterParams(params: URLSearchParams, filters: ProductFilters) {
  for (const [key, value] of Object.entries(filters)) {
    if (value) params.set(key, value);
  }
}

function listUrl(
  page: number,
  sort: SortKey,
  perPage: PageSize,
  filters: ProductFilters,
): string {
  const params = new URLSearchParams({ sort, perPage: String(perPage) });
  addFilterParams(params, filters);
  if (page > 1) {
    params.set("page", String(page));
  }
  return `/products?${params.toString()}`;
}

function visiblePageNumbers(currentPage: number, totalPages: number): number[] {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, index) => index + 1);
  }

  const start = Math.max(1, Math.min(currentPage - 2, totalPages - 4));
  return Array.from({ length: 5 }, (_, index) => start + index);
}

function RankedOptions({ options }: { options: RankedFilterOptions }) {
  return (
    <>
      {options.featured.length > 0 ? (
        <optgroup label="よく登録されている">
          {options.featured.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </optgroup>
      ) : null}
      {options.alphabetical.length > 0 ? (
        <optgroup label="五十音順">
          {options.alphabetical.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </optgroup>
      ) : null}
    </>
  );
}

async function loadProductsByOrderedIds(orderedIds: number[]): Promise<ListedProduct[]> {
  if (orderedIds.length === 0) return [];

  const pageProducts = await prisma.product.findMany({
    where: { id: { in: orderedIds } },
    include: PRODUCT_INCLUDE,
  });
  const byId = new Map(pageProducts.map((product) => [product.id, product]));
  return orderedIds.flatMap((id) => {
    const product = byId.get(id);
    return product ? [product] : [];
  });
}

async function loadProducts(
  where: Prisma.ProductWhereInput,
  sort: SortKey,
  currentPage: number,
  perPage: PageSize,
  matchingIds: number[] | null,
): Promise<ListedProduct[]> {
  const skip = (currentPage - 1) * perPage;

  if (matchingIds?.length === 0) return [];

  if (isHistorySort(sort)) {
    const candidates = await findProductCandidates(matchingIds, where, (batchWhere) => prisma.product.findMany({
      where: batchWhere,
      select: {
        id: true,
        histories: {
          orderBy: { checkedAt: "desc" },
          take: 1,
          select: { checkedAt: true },
        },
      },
    }));
    const orderedIds = sortProductIdsByLatestHistory(
      candidates,
      sort === "updated-desc" ? "desc" : "asc",
    ).slice(skip, skip + perPage);
    return loadProductsByOrderedIds(orderedIds);
  }

  if (isInterestSort(sort)) {
    const candidates = await findProductCandidates(matchingIds, where, (batchWhere) => prisma.product.findMany({
      where: batchWhere,
      select: {
        id: true,
        title: true,
        priceChanges: {
          where: {
            type: { in: ["sale", "buy"] },
            previousPrice: { not: null },
            currentPrice: { not: null },
          },
          orderBy: [{ changedAt: "asc" }, { id: "asc" }],
          select: {
            type: true,
            previousPrice: true,
            currentPrice: true,
            changedAt: true,
          },
        },
      },
    }));
    const orderedIds = sortProductsByInterest(candidates)
      .slice(skip, skip + perPage)
      .map((product) => product.id);
    return loadProductsByOrderedIds(orderedIds);
  }

  if (!isSpreadSort(sort)) {
    if (matchingIds !== null) {
      // Already in global database sort order, not per-batch order.
      return loadProductsByOrderedIds(matchingIds.slice(skip, skip + perPage));
    }
    return prisma.product.findMany({
      where,
      orderBy: SORT_ORDERS[sort],
      skip,
      take: perPage,
      include: PRODUCT_INCLUDE,
    });
  }

  const candidates = await findProductCandidates(matchingIds, where, (batchWhere) => prisma.product.findMany({
    where: batchWhere,
    select: {
      id: true,
      title: true,
      latestSalePrice: true,
      latestBuyPrice: true,
    },
  }));
  const orderedIds = sortProductsByPriceSpread(
    candidates,
    sort === "spread-asc" ? "asc" : "desc",
  )
    .slice(skip, skip + perPage)
    .map((product) => product.id);
  return loadProductsByOrderedIds(orderedIds);
}

export default async function ProductsPage({ searchParams }: { searchParams: SearchParams }) {
  const query = await searchParams;
  const sort = parseSort(firstValue(query.sort));
  const perPage = parsePageSize(firstValue(query.perPage));
  const requestedPage = parsePositiveInteger(firstValue(query.page), 1);
  const filters = parseFilters(query);
  const filterSourceProducts = await prisma.product.findMany({
    select: {
      id: true,
      title: true,
      manufacturer: true,
      releaseDate: true,
      category: true,
      detailsJson: true,
      modelNumber: true,
      janCode: true,
      managementNumber: true,
    },
  });
  const filterCatalog = buildProductFilterCatalog(filterSourceProducts);
  const conditionTitleAllowedIds = conditionUnannotatedProductIds(filterSourceProducts);
  let downloadLinkAllowedIds: number[] | null = null;
  if (filters.downloadLink) {
    const snapshot = await readDownloadSnapshot();
    downloadLinkAllowedIds = filterSourceProducts.filter((product) =>
      matchesDownloadLinkFilter(downloadLinkStatus(snapshotEntry(snapshot, product)), filters.downloadLink),
    ).map((product) => product.id);
  }
  // Keep the same normalized, multi-field text matching as the Prisma
  // title-search extension, without its potentially oversized IN list.
  const searchTextAllowedIds = filters.name ? filterSourceProducts
    .filter((product) => productIncludesSearchText(product, filters.name))
    .map((product) => product.id) : null;
  const allowedIds = indexedProductIds(filters, filterCatalog, conditionTitleAllowedIds, downloadLinkAllowedIds, searchTextAllowedIds);
  const where = buildProductWhere(filters);
  const filtersActive = hasActiveFilters(filters);
  // Intersect database-filtered IDs with the catalog filter in memory.
  // For price/date sorts use the database's global ordering before pagination.
  const matchingIds = allowedIds === null ? null : allowedIds.size === 0 ? [] :
    (await prisma.product.findMany({
      where,
      select: { id: true },
      ...(!isHistorySort(sort) && !isInterestSort(sort) && !isSpreadSort(sort)
        ? { orderBy: SORT_ORDERS[sort] }
        : {}),
    })).filter((product) => allowedIds.has(product.id)).map((product) => product.id);
  const totalProducts = matchingIds === null ? await prisma.product.count({ where }) : matchingIds.length;
  const allProducts = filterSourceProducts.length;
  const totalPages = Math.max(1, Math.ceil(totalProducts / perPage));
  const currentPage = Math.min(requestedPage, totalPages);
  const products = await loadProducts(where, sort, currentPage, perPage, matchingIds);
  const firstShown = totalProducts === 0 ? 0 : (currentPage - 1) * perPage + 1;
  const lastShown = Math.min(currentPage * perPage, totalProducts);
  const productPreviews: ProductPreview[] = products.map((product) => ({
    id: product.id,
    title: product.title,
    imageUrl: product.imageUrl,
    salePrice: product.latestSalePrice,
    buyPrice: product.latestBuyPrice,
    priceChangedAt:
      [product.salePriceChangedAt, product.buyPriceChangedAt]
        .filter((value): value is Date => value !== null)
        .sort((left, right) => right.getTime() - left.getTime())[0]
        ?.toISOString() ?? null,
    lastCheckedAt: product.histories[0]?.checkedAt.toISOString() ?? null,
    manufacturer: product.manufacturer,
    releaseDate: product.releaseDate,
    modelNumber: product.modelNumber,
    stockStatus: product.stockStatus,
    hasHistory: product.histories.length > 0,
    isNew: false,
  }));
  const advancedFiltersActive = [
    filters.brand,
    filters.os,
    filters.illustrator,
    filters.scenario,
    filters.voiceActor,
    filters.releaseYear,
    filters.saleBand,
    filters.buyBand,
    filters.stock,
    filters.downloadLink,
    filters.conditionTitle,
    filters.detailLabel,
    filters.detailValue,
  ].some(Boolean);
  const streamEnabled = currentPage === 1 && !filtersActive && sort === "updated-desc";
  const selectedIntervalLabel = CRAWL_INTERVAL_OPTIONS.find(
    (option) => option.value === filters.crawlInterval,
  )?.label ?? "すべて";

  return (
    <section className="product-list-page">
      <div className="list-heading">
        <div>
          <h1>商品一覧</h1>
          <ProductListCount
            filtersActive={filtersActive}
            initialAllProducts={allProducts}
            initialFirstShown={firstShown}
            initialLastShown={lastShown}
            initialTotalProducts={totalProducts}
            perPage={perPage}
            streamEnabled={streamEnabled}
          />
        </div>
      </div>

      <div className={`card ${intervalStyles.panel}`}>
        <div className={intervalStyles.copy}>
          <span className={intervalStyles.title}>巡回周期で絞り込み</span>
          <span className={intervalStyles.description}>
            {filters.crawlInterval
              ? `${selectedIntervalLabel}設定の商品だけを表示中`
              : "周期を押すと、その日数に設定された商品だけを表示"}
          </span>
        </div>
        <div className={intervalStyles.buttons} role="group" aria-label="巡回周期で商品を絞り込み">
          {CRAWL_INTERVAL_OPTIONS.map((option) => {
            const selected = option.value === filters.crawlInterval;
            return (
              <Link
                aria-current={selected ? "page" : undefined}
                className={intervalStyles.button}
                data-selected={selected ? "true" : "false"}
                data-tone={option.tone}
                href={listUrl(1, sort, perPage, {
                  ...filters,
                  crawlInterval: option.value,
                })}
                key={option.value || "all"}
              >
                {option.label}
              </Link>
            );
          })}
        </div>
      </div>

      <SearchPendingForm action="/products" className="card filter-panel" key={listUrl(currentPage, sort, perPage, filters)}>
        <input name="crawlInterval" type="hidden" value={filters.crawlInterval} />
        {filters.detailLabel && filters.detailValue ? (
          <div className="linked-detail-filter">
            <span>商品詳細: {filters.detailLabel}「{filters.detailValue}」</span>
            <Link
              href={listUrl(1, sort, perPage, {
                ...filters,
                detailLabel: "",
                detailValue: "",
              })}
            >
              解除
            </Link>
            <input name="detailLabel" type="hidden" value={filters.detailLabel} />
            <input name="detailValue" type="hidden" value={filters.detailValue} />
          </div>
        ) : null}
        <div className="primary-search-grid">
          <div className="filter-field primary-name-search">
            <label htmlFor="product-search-name"><span>商品名</span></label>
            <div className="jan-search-row">
              <input
                className="input"
                id="product-search-name"
                defaultValue={filters.name}
                name="name"
                placeholder="商品名・JAN・型番"
                type="search"
              />
              <button className="jan-scan-button" type="button" data-jan-scan="local" aria-label="カメラでJANを読み取る">
                JAN読取
              </button>
            </div>
          </div>
          <label className="filter-field">
            <span>並び順</span>
            <select className="select" defaultValue={sort} name="sort">
              {SORT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="filter-field">
            <span>表示件数</span>
            <select className="select" defaultValue={perPage} name="perPage">
              {PAGE_SIZES.map((size) => (
                <option key={size} value={size}>
                  {size}件
                </option>
              ))}
            </select>
          </label>
          <SearchSubmitButton className="primary-search-button">検索</SearchSubmitButton>
          <Link className="button secondary primary-clear-button" href="/products">
            クリア
          </Link>
        </div>

        <details className="advanced-search" open={advancedFiltersActive}>
          <summary>
            <span>詳細検索</span>
            {advancedFiltersActive ? <span className="active-filter-label">条件設定中</span> : null}
          </summary>
          <div className="filter-grid advanced-filter-grid">
            <label className="filter-field">
              <span>ブランド</span>
              <select className="select" defaultValue={filters.brand} name="brand">
                <option value="">すべて</option>
                <RankedOptions options={filterCatalog.brands.options} />
              </select>
            </label>
            <label className="filter-field">
              <span>OS</span>
              <select className="select" defaultValue={filters.os} name="os">
                <option value="">すべて</option>
                {filterCatalog.operatingSystems.options.alphabetical.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </label>
            <label className="filter-field">
              <span>原画</span>
              <select className="select" defaultValue={filters.illustrator} name="illustrator">
                <option value="">すべて</option>
                <RankedOptions options={filterCatalog.illustrators.options} />
              </select>
            </label>
            <label className="filter-field">
              <span>シナリオ</span>
              <select className="select" defaultValue={filters.scenario} name="scenario">
                <option value="">すべて</option>
                <RankedOptions options={filterCatalog.scenarios.options} />
              </select>
            </label>
            <label className="filter-field">
              <span>声優</span>
              <select className="select" defaultValue={filters.voiceActor} name="voiceActor">
                <option value="">すべて</option>
                <RankedOptions options={filterCatalog.voiceActors.options} />
              </select>
            </label>
            <label className="filter-field">
              <span>発売年度</span>
              <select className="select" defaultValue={filters.releaseYear} name="releaseYear">
                <option value="">すべて</option>
                {filterCatalog.releaseYears.map((year) => (
                  <option key={year} value={year}>{year}年</option>
                ))}
              </select>
            </label>
            <label className="filter-field">
              <span>販売価格帯</span>
              <select className="select" defaultValue={filters.saleBand} name="saleBand">
                <option value="">すべて</option>
                {PRICE_BANDS.map((band) => (
                  <option key={band.value} value={band.value}>{band.label}</option>
                ))}
              </select>
            </label>
            <label className="filter-field">
              <span>買取価格帯</span>
              <select className="select" defaultValue={filters.buyBand} name="buyBand">
                <option value="">すべて</option>
                {PRICE_BANDS.map((band) => (
                  <option key={band.value} value={band.value}>{band.label}</option>
                ))}
              </select>
            </label>
            <label className="filter-field">
              <span>在庫状態</span>
              <select className="select" defaultValue={filters.stock} name="stock">
                {STOCK_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="filter-field">
              <span>DL版リンク</span>
              <select className="select" defaultValue={filters.downloadLink} name="downloadLink">
                {DOWNLOAD_LINK_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
              <small>批評空間の登録情報・販売状況は未確認</small>
            </label>
            <label className="filter-field">
              <span>タイトルの状態表記</span>
              <select
                className="select"
                defaultValue={filters.conditionTitle}
                name="conditionTitle"
              >
                <option value="">すべて</option>
                <option value="exclude">「(状態：...)」付き商品を除外</option>
              </select>
            </label>
          </div>
        </details>
      </SearchPendingForm>

      <ProductGrid
        filtersActive={filtersActive}
        initialProducts={productPreviews}
        perPage={perPage}
        streamEnabled={streamEnabled}
      />

      {totalPages > 1 ? (
        <nav aria-label="商品一覧のページ" className="pagination">
          <Link
            aria-disabled={currentPage === 1}
            className={`page-link ${currentPage === 1 ? "disabled" : ""}`}
            href={listUrl(Math.max(1, currentPage - 1), sort, perPage, filters)}
          >
            ← 前へ
          </Link>
          {visiblePageNumbers(currentPage, totalPages).map((page) => (
            <Link
              aria-current={page === currentPage ? "page" : undefined}
              className={`page-link ${page === currentPage ? "current" : ""}`}
              href={listUrl(page, sort, perPage, filters)}
              key={page}
            >
              {page}
            </Link>
          ))}
          <Link
            aria-disabled={currentPage === totalPages}
            className={`page-link ${currentPage === totalPages ? "disabled" : ""}`}
            href={listUrl(Math.min(totalPages, currentPage + 1), sort, perPage, filters)}
          >
            次へ →
          </Link>
        </nav>
      ) : null}
    </section>
  );
}
