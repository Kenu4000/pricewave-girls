import * as cheerio from "cheerio";
import {
  PRODUCT_CONDITION_DETAIL_KEY,
  PRODUCT_CONDITION_RANK_DETAIL_KEY,
} from "./product-title-condition";
import { normalizePrice, normalizeSurugayaUrl, type FetchedProduct } from "./surugaya";

export const PRODUCT_CRAWL_SOURCE_DETAIL_KEY = "__pricewaveCrawlSourceUrl";

const CRAWL_SOURCE_QUERY_KEYS = ["tenpo_cd", "branch_number"] as const;
const OTHER_SHOPS_DATA_ID = "pricewave-other-shops-data";

export function normalizeSurugayaCrawlSourceUrl(rawUrl: string): string {
  const canonical = new URL(normalizeSurugayaUrl(rawUrl));
  const source = new URL(rawUrl);

  for (const key of CRAWL_SOURCE_QUERY_KEYS) {
    const value = source.searchParams.get(key)?.trim();
    if (value) canonical.searchParams.set(key, value);
  }

  return canonical.toString();
}

export function hasSurugayaCrawlSourceSelector(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return CRAWL_SOURCE_QUERY_KEYS.some((key) => Boolean(url.searchParams.get(key)?.trim()));
  } catch {
    return false;
  }
}

export function crawlSourceUrlFromDetailsJson(
  detailsJson: string | null | undefined,
): string | null {
  if (!detailsJson) return null;

  try {
    const parsed = JSON.parse(detailsJson) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const value = (parsed as Record<string, unknown>)[PRODUCT_CRAWL_SOURCE_DETAIL_KEY];
    if (typeof value !== "string" || !hasSurugayaCrawlSourceSelector(value)) return null;
    return normalizeSurugayaCrawlSourceUrl(value);
  } catch {
    return null;
  }
}

export function productCrawlUrl(
  surugayaUrl: string,
  _detailsJson: string | null | undefined,
): string {
  // Previously selected marketplace offers are fallbacks, not navigation targets.
  return normalizeSurugayaUrl(surugayaUrl);
}

export function resolveProductCrawlSourceUrl(
  rawSourceUrl: string,
  productHtml: string,
): string {
  const normalized = normalizeSurugayaCrawlSourceUrl(rawSourceUrl);
  const source = new URL(normalized);
  const tenpoCd = source.searchParams.get("tenpo_cd");
  const branchNumber = source.searchParams.get("branch_number");
  if (!tenpoCd || branchNumber) return normalized;

  const otherShopsHtml = embeddedOtherShopsHtml(productHtml);
  if (!otherShopsHtml) return normalized;

  const matchingUrls = matchingOfferUrls(otherShopsHtml, source);
  return matchingUrls[0] ?? normalized;
}

export function withProductCrawlSource(
  fetched: FetchedProduct,
  sourceUrl: string | null,
): FetchedProduct {
  if (!sourceUrl || !hasSurugayaCrawlSourceSelector(sourceUrl)) {
    const details = { ...fetched.details };
    delete details[PRODUCT_CRAWL_SOURCE_DETAIL_KEY];
    return { ...fetched, details };
  }

  return {
    ...fetched,
    details: {
      ...fetched.details,
      [PRODUCT_CRAWL_SOURCE_DETAIL_KEY]: normalizeSurugayaCrawlSourceUrl(sourceUrl),
    },
  };
}

export function applySelectedCrawlSourceOffer(
  fetched: FetchedProduct,
  sourceUrl: string | null,
  productHtml: string,
): FetchedProduct {
  if (!sourceUrl) return fetched;
  const source = new URL(normalizeSurugayaCrawlSourceUrl(sourceUrl));
  if (!source.searchParams.get("tenpo_cd") || !source.searchParams.get("branch_number")) {
    return fetched;
  }

  const otherShopsHtml = embeddedOtherShopsHtml(productHtml);
  if (!otherShopsHtml) return fetched;
  const offer = selectedOffer(otherShopsHtml, source);
  if (!offer) return fetched;

  const details = { ...fetched.details };
  delete details[PRODUCT_CONDITION_DETAIL_KEY];
  delete details[PRODUCT_CONDITION_RANK_DETAIL_KEY];
  if (offer.conditionRank === "B") {
    details[PRODUCT_CONDITION_DETAIL_KEY] = offer.condition;
    details[PRODUCT_CONDITION_RANK_DETAIL_KEY] = "B";
  }

  return {
    ...fetched,
    salePrice: offer.price,
    stockStatus: "in_stock",
    details,
  };
}

/**
 * Canonical-page imports prefer the current primary offer. A saved individual
 * offer may be used only when the primary sale is unavailable and the offer
 * is actually present in the newly captured marketplace list.
 */
export function applyCanonicalCrawlFallback(
  fetched: FetchedProduct,
  previousSourceUrl: string | null,
  productHtml: string,
): FetchedProduct {
  if (fetched.salePrice !== null && fetched.stockStatus === "in_stock") {
    return withProductCrawlSource(fetched, null);
  }
  if (!previousSourceUrl) return withProductCrawlSource(fetched, null);

  const resolved = resolveProductCrawlSourceUrl(previousSourceUrl, productHtml);
  const fallback = applySelectedCrawlSourceOffer(fetched, resolved, productHtml);
  // Retain the selector as a fallback candidate, not the next crawl URL.
  // Missing offers never reuse a past price.
  return withProductCrawlSource(fallback, resolved);
}

type SelectedOffer = {
  price: number;
  condition: string;
  conditionRank: "A" | "B";
};

function embeddedOtherShopsHtml(productHtml: string): string {
  if (!productHtml.trim()) return "";
  const $ = cheerio.load(productHtml);
  return $("#" + OTHER_SHOPS_DATA_ID).first().text().trim();
}

function matchingOfferUrls(otherShopsHtml: string, source: URL): string[] {
  const $ = cheerio.load(otherShopsHtml);
  const expectedPath = source.pathname;
  const tenpoCd = source.searchParams.get("tenpo_cd");
  const urls = new Set<string>();

  $("a[href]").each((_, anchor) => {
    try {
      const candidate = new URL($(anchor).attr("href") ?? "", "https://www.suruga-ya.jp");
      if (candidate.pathname !== expectedPath) return;
      if (candidate.searchParams.get("tenpo_cd") !== tenpoCd) return;
      if (!candidate.searchParams.get("branch_number")) return;
      urls.add(normalizeSurugayaCrawlSourceUrl(candidate.toString()));
    } catch {
      // 壊れたリンクは無視する。
    }
  });

  return [...urls];
}

function selectedOffer(otherShopsHtml: string, source: URL): SelectedOffer | null {
  const $ = cheerio.load(otherShopsHtml);
  const sourceKey = offerKey(source);
  let matchedRow: cheerio.Cheerio<any> | null = null;
  let matchedConditionText = "";

  $("a[href]").each((_, anchor) => {
    if (matchedRow) return;
    try {
      const candidate = new URL($(anchor).attr("href") ?? "", "https://www.suruga-ya.jp");
      if (offerKey(candidate) !== sourceKey) return;
      const row = $(anchor).closest("tr");
      if (row.length === 0) return;
      matchedRow = row;
      matchedConditionText = normalizeConditionSource($(anchor).text());
    } catch {
      // 壊れたリンクは無視する。
    }
  });

  if (!matchedRow) return null;
  const row = matchedRow as cheerio.Cheerio<any>;
  const rowText = normalizeText(row.text());
  const priceMatches = [...rowText.matchAll(/[¥￥]?\s*[0-9０-９][0-9０-９,，]*\s*円/gu)];
  const price = priceMatches
    .map((match) => normalizePrice(match[0]))
    .find((value): value is number => value !== null);
  if (price === undefined) return null;

  if (!/(?:^|\s)(?:中古|新品|予約|ランク\s*[BＢ])/iu.test(matchedConditionText)) {
    const cells = row
      .children("th, td")
      .toArray()
      .map((cell) => normalizeConditionSource($(cell).text()));
    matchedConditionText = cells.find((cell) => /(?:^|\s)(?:中古|新品|予約|ランク\s*[BＢ])/iu.test(cell)) ?? matchedConditionText;
  }

  const explicitRankB = /ランク\s*[BＢ]/iu.test(matchedConditionText);
  const condition = extractConditionName(matchedConditionText) || (explicitRankB ? "ランクB" : "");
  if (!condition && !/^(?:中古|新品|予約)(?:\s*販売)?$/u.test(matchedConditionText)) return null;
  return {
    price,
    condition: condition || "通常",
    conditionRank: condition ? "B" : "A",
  };
}

function normalizeConditionSource(value: string): string {
  let normalized = value;

  // 埋め込みHTMLが文字列として一段残った場合も、状態名へタグや属性を持ち込まない。
  for (let index = 0; index < 2; index += 1) {
    const decoded = cheerio.load(`<div>${normalized}</div>`)("div").first().text();
    if (decoded === normalized) break;
    normalized = decoded;
  }

  return normalizeText(normalized.replace(/<[^>]*>/gu, " "));
}

function extractConditionName(value: string): string {
  const normalized = normalizeConditionSource(value);
  const marker = normalized.match(/(?:中古|新品|予約)\s*/u);
  if (!marker || marker.index === undefined) return "";

  const afterMarker = normalized.slice(marker.index + marker[0].length);
  return afterMarker
    .replace(/[¥￥]?\s*[0-9０-９][0-9０-９,，]*\s*円.*$/u, "")
    .replace(/\(税込\)|（税込）/gu, "")
    .replace(/^ランク\s*B\s*/iu, "")
    .trim();
}

function offerKey(url: URL): string {
  return [
    url.pathname,
    url.searchParams.get("tenpo_cd") ?? "",
    url.searchParams.get("branch_number") ?? "",
  ].join("|");
}

function normalizeText(value: string): string {
  return value.replace(/[\u00a0\u3000]/g, " ").replace(/\s+/g, " ").trim();
}
