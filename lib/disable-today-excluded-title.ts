import type { PrismaClient } from "@prisma/client";
import { registrationAuditExcludedTitle } from "./registration-audit-stock";
import { japanDateKey, releaseDayCrawlDecision } from "./release-day-crawl";

const CHUNK_SIZE = 400;

export async function disableTodayExcludedTitle(
  prisma: PrismaClient,
  options: { apply: boolean; now?: Date },
): Promise<{ date: string; eligible: number; changed: number }> {
  const now = options.now ?? new Date();
  const date = japanDateKey(now);
  if (!date) throw new Error("現在日時が不正です。");

  return prisma.$transaction(async (tx) => {
    const candidates = await tx.product.findMany({
      where: { crawlIntervalDays: { not: null } },
      select: {
        id: true, title: true, createdAt: true, releaseDate: true,
        crawlIntervalDays: true, releaseCrawlPromotedForDate: true,
      },
    });
    // Reuse the audit's title rule, including Unicode width and case.
    // Select by JST creation date, never the last price-update timestamp.
    const regular: number[] = [];
    const releaseToday: number[] = [];
    for (const item of candidates) {
      if (japanDateKey(item.createdAt) !== date || !registrationAuditExcludedTitle(item.title)) continue;
      const promotion = releaseDayCrawlDecision(item, now);
      (promotion.shouldMarkHandled && promotion.releaseDateKey === date ? releaseToday : regular).push(item.id);
    }

    let changed = 0;
    if (options.apply) {
      for (const [ids, markReleased] of [[regular, false], [releaseToday, true]] as const) {
        for (let start = 0; start < ids.length; start += CHUNK_SIZE) {
          const updated = await tx.product.updateMany({
            where: { id: { in: ids.slice(start, start + CHUNK_SIZE) }, crawlIntervalDays: { not: null } },
            data: {
              crawlIntervalDays: null,
              crawlIntervalReviewedAt: null,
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
