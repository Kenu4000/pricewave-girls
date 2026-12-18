import * as cheerio from "cheerio";
import type { FetchedProduct } from "@/lib/surugaya";

export function normalizeJanCode(value: string | null | undefined): string | null {
  const digits = value?.normalize("NFKC").trim().replace(/[\s-]/gu, "") ?? "";
  if (!/^(?:\d{8}|\d{13})$/.test(digits) || /^0+$/.test(digits)) return null;
  const total = [...digits].reverse().reduce(
    (sum, digit, index) => sum + Number(digit) * (index % 2 === 0 ? 1 : 3), 0,
  );
  return total % 10 === 0 ? digits : null;
}

export function parseSurugayaKaitoriJan(html: string, productCode: string): string | null {
  const $ = cheerio.load(html);
  const details = new Map<string, Set<string>>();
  $("#detail #configurations tr").each((_, row) => {
    const cells = $(row).children("th, td").toArray();
    for (let index = 0; index + 1 < cells.length; index += 2) {
      const label = $(cells[index]).text().normalize("NFKC").trim().replace(/:$/, "");
      const value = $(cells[index + 1]).text().trim();
      if (!details.has(label)) details.set(label, new Set());
      details.get(label)?.add(value);
    }
  });
  const codes = details.get("管理番号");
  if (codes?.size !== 1 || !codes.has(productCode)) return null;
  const candidates = details.get("JAN");
  return candidates?.size === 1 ? normalizeJanCode([...candidates][0]) : null;
}

let activeLookups = 0;
let retryAfter = 0;
const MAX_CONCURRENT_LOOKUPS = 6;
const TIMEOUT_MS = 5_000;

export async function withSurugayaJanCode(
  product: FetchedProduct,
  canonicalUrl: string,
  storedJan: string | null = null,
  request: typeof fetch = fetch,
): Promise<FetchedProduct> {
  const direct = normalizeJanCode(product.details.JAN ?? product.details.JANコード);
  if (direct) return { ...product, janCode: direct };
  if (storedJan || activeLookups >= MAX_CONCURRENT_LOOKUPS || Date.now() < retryAfter) return product;

  const productCode = canonicalUrl.match(
    /^https:\/\/www\.suruga-ya\.jp\/product\/detail\/([0-9A-Za-z]+)$/,
  )?.[1];
  if (!productCode) return product;
  const endpoint = `https://www.suruga-ya.jp/kaitori/kaitori_detail/${productCode}`;
  activeLookups++;
  try {
    const response = await request(endpoint, {
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    if (!response.ok) {
      if (response.status === 403 || response.status === 429) {
        const raw = response.headers.get("retry-after");
        const seconds = raw && /^\d+$/.test(raw) ? Number(raw) : 0;
        const date = raw && !seconds ? Date.parse(raw) : 0;
        retryAfter = Math.max(Date.now() + 60_000, Date.now() + seconds * 1_000, date || 0);
      }
      await response.body?.cancel();
      return product;
    }
    const janCode = parseSurugayaKaitoriJan(await response.text(), productCode);
    return janCode ? { ...product, janCode } : product;
  } catch {
    // JAN enrichment is optional; never interrupt the usual price crawl.
    return product;
  } finally {
    activeLookups--;
  }
}
