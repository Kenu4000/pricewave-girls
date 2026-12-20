import type { PrismaClient } from "@prisma/client";
import { japanDateKey, releaseDayCrawlDecision } from "./release-day-crawl";

export const LOW_PRICE_LIMIT_YEN = 300;
const CHUNK_SIZE = 400;

export async function disableTodayLowPrice(
  prisma: PrismaClient,
  options: { apply: boolean; now?: Date },
): Promise<{ date: string; eligible: number; changed: number }> {
  const now = options.now ?? new Date();
  const date = japanDateKey(now);
  if (!date) throw new Error("現在日時が不正です。");

  // Use the latest sale price displayed by the product list, not its buy
  // price, list price, history minimum, or a missing price.
  const where = {
    latestSalePrice: { gte: 0, lte: LOW_PRICE_LIMIT_YEN },
    crawlIntervalDays: { not: null },
  };

  return prisma.$transaction(async (tx) => {
    const candidates = await tx.product.findMany({
      where,
      select: {
        id: true, createdAt: true, releaseDate: true, crawlIntervalDays: true,
        releaseCrawlPromotedForDate: true,
      },
    });
    // Match the same JST new-registration rule as the out-of-stock command,
    // including SQLite's text and numeric DateTime representations.
    const regular: number[] = [];
    const releaseToday: number[] = [];
    for (const item of candidates) {
      if (japanDateKey(item.createdAt) !== date) continue;
      const promotion = releaseDayCrawlDecision(item, now);
      (promotion.shouldMarkHandled && promotion.releaseDateKey === date ? releaseToday : regular).push(item.id);
    }

    let changed = 0;
    if (options.apply) {
      for (const [ids, markReleased] of [[regular, false], [releaseToday, true]] as const) {
        for (let start = 0; start < ids.length; start += CHUNK_SIZE) {
          const updated = await tx.product.updateMany({
            where: { ...where, id: { in: ids.slice(start, start + CHUNK_SIZE) } },
            data: {
              crawlIntervalDays: null,
              crawlIntervalReviewedAt: null,
              // Preserve the explicit disable for today's release, while
              // leaving future release-day promotion untouched.
              ...(markReleased ? { releaseCrawlPromotedForDate: date } : {}),
            },
          });
          changed += updated.count;
        }
      }
    }
    return { date, eligible: regular.length + releaseToday.length, changed };
  }, { maxWait: 10_000, timeout: 120_000 });
}
