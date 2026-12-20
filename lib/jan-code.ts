// Surugaya uses "JAN" for JAN and other EAN-8/EAN-13 barcodes.
// Store exact strings, not numbers, and never infer them from product titles.
export function normalizeJanCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = value.normalize("NFKC").replace(/[\s-]/gu, "");
  if (!/^(?:\d{8}|\d{13})$/u.test(code) || /^0+$/u.test(code)) return null;
  const sum = [...code].reduce((total, digit, index) =>
    total + Number(digit) * ((code.length - 1 - index) % 2 === 0 ? 1 : 3), 0);
  return sum % 10 === 0 ? code : null;
}

export function normalizeModelNumber(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return !trimmed || /^(?:[-‐‑–—―ー－]+|不明|未登録|なし|無し|N\/A)$/iu.test(trimmed) ? null : trimmed;
}

export function janCodeFromDetails(details: Record<string, unknown>): string | null {
  return normalizeJanCode(details["JAN"]) ?? normalizeJanCode(details["JANコード"]);
}

export function storedJanCode(product: { janCode?: string | null; detailsJson?: string | null }): string | null {
  const saved = normalizeJanCode(product.janCode);
  if (saved) return saved;
  try {
    const details = JSON.parse(product.detailsJson ?? "{}");
    return details && typeof details === "object" ? janCodeFromDetails(details) : null;
  } catch {
    return null;
  }
}

// Revisit old negative results once after the buy-page parser/transport fix.
const JAN_LOOKUP_REVISION_AT = Date.parse("2026-12-21T00:10:11+09:00");

export function needsJanLookup(
  product: { janCode?: string | null; detailsJson?: string | null; janLookupAt?: Date | null },
  now = new Date(),
): boolean {
  if (storedJanCode(product)) return false;
  // An actual buy detail with no JAN is checked again after 30 days.
  // Network errors are not recorded as a successful check.
  if (!product.janLookupAt) return true;
  const last = product.janLookupAt.getTime();
  return now.getTime() - last >= 30 * 86_400_000 ||
    (now.getTime() >= JAN_LOOKUP_REVISION_AT && last < JAN_LOOKUP_REVISION_AT);
}

export function detailsWithStoredIdentifiers(
  details: Record<string, string>,
  product: { janCode?: string | null; modelNumber?: string | null },
): Record<string, string> {
  const result = { ...details };
  const jan = normalizeJanCode(product.janCode) ?? janCodeFromDetails(details);
  delete result["JAN"];
  delete result["JANコード"];
  if (jan) result["JAN"] = jan;
  const modelNumber = normalizeModelNumber(product.modelNumber) ?? normalizeModelNumber(details["型番"]);
  if (modelNumber) result["型番"] = modelNumber;
  return result;
}


// Presentation only: keep the placeholder out of the DB and search indexes.
export function productDetailsWithJanRow(
  details: Record<string, string>,
  product: { janCode?: string | null; modelNumber?: string | null },
): Array<[string, string]> {
  const { JAN, ...remaining } = detailsWithStoredIdentifiers(details, product);
  return [["JAN", JAN ?? "未取得"], ...Object.entries(remaining)];
}
