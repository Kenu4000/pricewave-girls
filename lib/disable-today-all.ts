import type { PrismaClient } from "@prisma/client";
import { japanDateKey, releaseDayCrawlDecision } from "./release-day-crawl";

const CHUNK_SIZE = 400;

export async function disableTodayAll(
  prisma: PrismaClient,
  options: { apply: boolean; now?: Date },
): Promise<{ date: string; total: number; eligible: number; changed: number; alreadyDisabled: number; markedDisabledRelease: number }> {
  const now = options.now ?? new Date();
  const date = japanDateKey(now);
  if (!date) throw new Error("現在日時が不正です。");

  return prisma.$transaction(async (tx) => {
    // SQLite databases may contain both text and numeric DateTimes. Filter
    // the actual parsed creation date in JST; never use the last update date.
    const candidates = await tx.product.findMany({
      select: {
        id: true, createdAt: true, releaseDate: true,
        crawlIntervalDays: true, releaseCrawlPromotedForDate: true,
      },
    });

    const regular: number[] = [];
    const releaseToday: number[] = [];
    const disabledReleaseToday: number[] = [];
    let alreadyDisabled = 0;
    for (const item of candidates) {
      if (japanDateKey(item.createdAt) !== date) continue;
      const promotion = releaseDayCrawlDecision(item, now);
      const markRelease = promotion.shouldMarkHandled && promotion.releaseDateKey === date;
      if (item.crawlIntervalDays === null) {
        alreadyDisabled++;
        // Even a previously disabled item must not be automatically
        // promoted later today merely because its release date is today.
        if (markRelease) disabledReleaseToday.push(item.id);
      } else {
        (markRelease ? releaseToday : regular).push(item.id);
      }
    }

    const eligible = regular.length + releaseToday.length;
    let changed = 0;
    let markedDisabledRelease = 0;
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
      for (let start = 0; start < disabledReleaseToday.length; start += CHUNK_SIZE) {
        const updated = await tx.product.updateMany({
          where: { id: { in: disabledReleaseToday.slice(start, start + CHUNK_SIZE) }, crawlIntervalDays: null },
          data: { releaseCrawlPromotedForDate: date },
        });
        markedDisabledRelease += updated.count;
      }
    }
    return { date, total: eligible + alreadyDisabled, eligible, changed, alreadyDisabled, markedDisabledRelease };
  }, { maxWait: 10_000, timeout: 120_000 });
}
