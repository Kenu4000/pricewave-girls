import { SearchPendingForm, SearchSubmitButton } from "@/components/SearchPendingForm";
import Link from "@/components/NavigationPendingLink";
import { ClearSmallPriceChangesButton } from "@/app/changes/ClearSmallPriceChangesButton";
import { DeletePriceChangeButton } from "@/app/changes/DeletePriceChangeButton";
import {
  getPriceChangeBrands,
  getPriceChangeEvents,
  type PriceChangeDirection,
  type PriceChangeFilters,
  type PriceChangeType,
} from "@/lib/price-change-events";
import { formatProductDisplayTitle } from "@/lib/product-display-title";
import { normalizeFilterChoiceValue } from "@/lib/product-filter-options";
import styles from "./PriceChanges.module.css";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;
const TYPE_OPTIONS = [
  { value: "all", label: "販売・買取すべて" },
  { value: "sale", label: "販売価格のみ" },
  { value: "buy", label: "買取価格のみ" },
] as const;
const DIRECTION_OPTIONS = [
  { value: "all", label: "値上げ・値下がりすべて" },
  { value: "up", label: "値上げのみ" },
  { value: "down", label: "値下がりのみ" },
] as const;

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
type DisplayDirection = "up" | "down" | "flat";

function firstValue(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function parseType(value: string | undefined): PriceChangeType {
  return TYPE_OPTIONS.some((option) => option.value === value)
    ? (value as PriceChangeType)
    : "all";
}

function parseDirection(value: string | undefined): PriceChangeDirection {
  return DIRECTION_OPTIONS.some((option) => option.value === value)
    ? (value as PriceChangeDirection)
    : "all";
}

function parsePage(value: string | undefined) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 1;
}

function normalizeFilterText(value: string | undefined, maxLength: number) {
  return (value ?? "").trim().slice(0, maxLength);
}

function formatPrice(price: number | null) {
  return price === null ? "未取得" : `${price.toLocaleString("ja-JP")}円`;
}

function displayDirection(previousPrice: number | null, currentPrice: number | null): DisplayDirection {
  if (previousPrice === null || currentPrice === null || previousPrice === currentPrice) return "flat";
  return currentPrice > previousPrice ? "up" : "down";
}

function directionLabel(direction: DisplayDirection) {
  if (direction === "up") return "値上げ";
  if (direction === "down") return "値下がり";
  return "変化なし";
}

function directionArrow(direction: DisplayDirection) {
  if (direction === "up") return "↑";
  if (direction === "down") return "↓";
  return "→";
}

function pageUrl(page: number, filters: PriceChangeFilters) {
  const params = new URLSearchParams();
  if (filters.type !== "all") params.set("type", filters.type);
  if (filters.direction !== "all") params.set("direction", filters.direction);
  if (filters.brand) params.set("brand", filters.brand);
  if (filters.query) params.set("q", filters.query);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return query ? `/changes?${query}` : "/changes";
}

export default async function PriceChangesPage({ searchParams }: { searchParams: SearchParams }) {
  const query = await searchParams;
  const rawBrand = normalizeFilterText(firstValue(query.brand), 120);
  const filters: PriceChangeFilters = {
    type: parseType(firstValue(query.type)),
    direction: parseDirection(firstValue(query.direction)),
    brand: rawBrand ? normalizeFilterChoiceValue(rawBrand) : "",
    query: normalizeFilterText(firstValue(query.q), 200),
  };
  const requestedPage = parsePage(firstValue(query.page));
  const [brands, firstResult] = await Promise.all([
    getPriceChangeBrands(),
    getPriceChangeEvents(
      filters,
      (requestedPage - 1) * PAGE_SIZE,
      PAGE_SIZE,
    ),
  ]);
  const totalPages = Math.max(1, Math.ceil(firstResult.total / PAGE_SIZE));
  const currentPage = Math.min(requestedPage, totalPages);
  const result =
    currentPage === requestedPage
      ? firstResult
      : await getPriceChangeEvents(
          filters,
          (currentPage - 1) * PAGE_SIZE,
          PAGE_SIZE,
        );

  return (
    <section className="price-changes-page">
      <div className="list-heading">
        <div>
          <h1>価格変更</h1>
          <p className="muted">
            条件に一致する価格変更 {result.total.toLocaleString("ja-JP")}件
          </p>
        </div>
        <ClearSmallPriceChangesButton />
      </div>

      <SearchPendingForm action="/changes" className="card change-filter-form" key={pageUrl(currentPage, filters)}>
        <label className="filter-field change-filter-query">
          <span>商品名</span>
          <input
            className="input"
            defaultValue={filters.query}
            maxLength={200}
            name="q"
            placeholder="商品名の一部を入力"
            type="search"
          />
        </label>
        <label className="filter-field change-filter-brand">
          <span>ブランド</span>
          <select className="select" defaultValue={filters.brand} name="brand">
            <option value="">すべてのブランド</option>
            {brands.featured.length > 0 ? (
              <optgroup label="よく登録されている">
                {brands.featured.map((brand) => (
                  <option key={brand.value} value={brand.value}>{brand.label}</option>
                ))}
              </optgroup>
            ) : null}
            {brands.alphabetical.length > 0 ? (
              <optgroup label="五十音順">
                {brands.alphabetical.map((brand) => (
                  <option key={brand.value} value={brand.value}>{brand.label}</option>
                ))}
              </optgroup>
            ) : null}
          </select>
        </label>
        <label className="filter-field change-filter-type">
          <span>価格の種類</span>
          <select className="select" defaultValue={filters.type} name="type">
            {TYPE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </label>
        <label className="filter-field change-filter-direction">
          <span>値動き</span>
          <select className="select" defaultValue={filters.direction} name="direction">
            {DIRECTION_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </label>
        <div className="change-filter-actions">
          <SearchSubmitButton>絞り込む</SearchSubmitButton>
          <Link className="button secondary" href="/changes">クリア</Link>
        </div>
      </SearchPendingForm>

      {result.events.length > 0 ? (
        <div className="card table-wrap price-change-list-wrap">
          <table className="price-change-table">
            <thead>
              <tr>
                <th>変更日時</th>
                <th>商品</th>
                <th>ブランド</th>
                <th>種類</th>
                <th>変更前</th>
                <th>変更後</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {result.events.map((event) => {
                const direction = displayDirection(event.previousPrice, event.currentPrice);
                const directionClass =
                  direction === "up" ? styles.up : direction === "down" ? styles.down : styles.flat;
                const rankB = event.conditionRank === "B";
                const displayTitle = formatProductDisplayTitle(event.title);

                return (
                  <tr className={rankB ? `price-change-rank-b ${styles.rankBRow}` : undefined} key={event.id}>
                    <td className="price-change-date-cell" data-label="変更日時"><time dateTime={event.changedAt.toISOString()}>{event.changedAt.toLocaleString("ja-JP")}</time></td>
                    <td className="price-change-product-cell" data-label="商品">
                      <Link className="change-product-link" href={`/products/${event.productId}`}>
                        {event.imageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img alt="" loading="lazy" src={event.imageUrl} />
                        ) : null}
                        <span title={displayTitle}>{displayTitle}</span>
                      </Link>
                    </td>
                    <td className="price-change-brand-cell" data-label="ブランド">
                      {event.manufacturer ?? <span className="muted">未取得</span>}
                    </td>
                    <td className="price-change-type-cell" data-label="種類">
                      <span className={styles.typeWithDirection}>
                        <span className={`change-type-badge ${event.type}`}>
                          {event.type === "sale" ? "販売" : "買取"}
                        </span>
                        <span
                          aria-label={directionLabel(direction)}
                          className={`${styles.directionArrow} ${directionClass}`}
                          title={directionLabel(direction)}
                        >
                          {directionArrow(direction)}
                        </span>
                      </span>
                    </td>
                    <td className="price-change-previous" data-label="変更前">{formatPrice(event.previousPrice)}</td>
                    <td className="price-change-current" data-label="変更後">
                      {formatPrice(event.currentPrice)}
                    </td>
                    <td className="price-change-action-cell" data-label="操作">
                      <DeletePriceChangeButton priceChangeId={event.id} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="card"><p>条件に一致する価格変更はありません。</p></div>
      )}

      {totalPages > 1 ? (
        <nav aria-label="価格変更のページ" className="pagination">
          <Link
            aria-disabled={currentPage === 1}
            className={`page-link ${currentPage === 1 ? "disabled" : ""}`}
            href={pageUrl(Math.max(1, currentPage - 1), filters)}
          >
            ← 前へ
          </Link>
          <span className="page-link current">{currentPage} / {totalPages}</span>
          <Link
            aria-disabled={currentPage === totalPages}
            className={`page-link ${currentPage === totalPages ? "disabled" : ""}`}
            href={pageUrl(Math.min(totalPages, currentPage + 1), filters)}
          >
            次へ →
          </Link>
        </nav>
      ) : null}
    </section>
  );
}
