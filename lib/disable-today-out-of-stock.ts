import type { PrismaClient } from "@prisma/client";
import { japanDateKey, releaseDayCrawlDecision } from "./release-day-crawl";

const CHUNK_SIZE = 400;
const OFFER_TIME_TOLERANCE_MS = 30_000;

export type DisableTodayOutOfStockResult = {
  date: string;
  activeOutOfStockToday: number;
  excludedAvailableOffers: number;
  excludedUnconfirmed: number;
  eligible: number;
  changed: number;
};

/**
 * One-time operation on today's newly created products (JST), not today's
 * updates. Check DateTime in JS because SQLite databases may contain both
 * text CURRENT_TIMESTAMP defaults and numeric Prisma dates.
 */
export async function disableTodayOutOfStock(
  prisma: PrismaClient,
  options: { apply: boolean; now?: Date },
): Promise<DisableTodayOutOfStockResult> {
  const now = options.now ?? new Date();
  const date = japanDateKey(now);
  if (!date) throw new Error("現在日時が不正です。");

  return prisma.$transaction(async (tx) => {
    const candidates = await tx.product.findMany({
      where: { stockStatus: "out_of_stock", crawlIntervalDays: { not: null } },
      select: { id: true, createdAt: true },
    });
    const ids = candidates.filter((item) => japanDateKey(item.createdAt) === date).map((item) => item.id);
    const result: DisableTodayOutOfStockResult = {
      date, activeOutOfStockToday: ids.length, excludedAvailableOffers: 0,
      excludedUnconfirmed: 0, eligible: 0, changed: 0,
    };

    for (let start = 0; start < ids.length; start += CHUNK_SIZE) {
      const products = await tx.product.findMany({
        where: { id: { in: ids.slice(start, start + CHUNK_SIZE) } },
        select: {
          id: true, createdAt: true, releaseDate: true, crawlIntervalDays: true,
          releaseCrawlPromotedForDate: true,
          histories: {
            orderBy: [{ checkedAt: "desc" }, { id: "desc" }],
            take: 1,
            select: { checkedAt: true, stockStatus: true },
          },
          junkHistories: {
            where: { sourceType: { in: ["other_shop", "alternate_condition"] } },
            orderBy: [{ checkedAt: "desc" }, { id: "desc" }],
            take: 1,
            select: { checkedAt: true },
          },
        },
      });
      const regular: number[] = [];
      const releaseToday: number[] = [];
      for (const product of products) {
        const latest = product.histories[0];
        if (!latest || latest.stockStatus !== "out_of_stock") {
          result.excludedUnconfirmed++;
          continue;
        }
        // A current alternative offer indicates inventory. A later write time
        // can arise when a batch is committed after the snapshot was checked.
        const offer = product.junkHistories[0];
        if (offer && offer.checkedAt.getTime() >= latest.checkedAt.getTime() - OFFER_TIME_TOLERANCE_MS) {
          result.excludedAvailableOffers++;
          continue;
        }
        const promotion = releaseDayCrawlDecision(product, now);
        // An explicit "無" for a title released today must not immediately
        // revert to 1 day on the next /api/products request. Future releases
        // retain the existing release-day promotion rule.
        (promotion.shouldMarkHandled && promotion.releaseDateKey === date ? releaseToday : regular).push(product.id);
      }

      result.eligible += regular.length + releaseToday.length;
      if (!options.apply) continue;
      for (const [targetIds, markReleased] of [[regular, false], [releaseToday, true]] as const) {
        if (targetIds.length === 0) continue;
        const updated = await tx.product.updateMany({
          where: { id: { in: targetIds }, stockStatus: "out_of_stock", crawlIntervalDays: { not: null } },
          data: {
            crawlIntervalDays: null,
            crawlIntervalReviewedAt: null,
            ...(markReleased ? { releaseCrawlPromotedForDate: date } : {}),
          },
        });
        result.changed += updated.count;
      }
    }
    return result;
  }, { maxWait: 10_000, timeout: 120_000 });
}
