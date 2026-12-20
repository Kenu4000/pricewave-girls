import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import test from "node:test";
import { disableTodayExcludedTitle } from "./disable-today-excluded-title";

test("本日新規登録した除外語入りの商品だけ巡回なしにし履歴を保持する", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "pricewave-disable-title-"));
  const prisma = new PrismaClient({ datasourceUrl: "file:" + path.join(dir, "test.db") });
  const now = new Date("2026-12-20T12:00:00Z");
  const today = new Date("2026-12-19T15:00:00Z");
  const yesterday = new Date("2026-12-19T14:59:59Z");
  const tomorrow = new Date("2026-12-20T15:00:00Z");
  try {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE Product (
        id INTEGER PRIMARY KEY, title TEXT NOT NULL, createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        crawlIntervalDays INTEGER, crawlIntervalReviewedAt DATETIME,
        releaseDate TEXT, releaseCrawlPromotedForDate TEXT
      )
    `);
    await prisma.$executeRawUnsafe(`
      CREATE TABLE PriceHistory (
        id INTEGER PRIMARY KEY, productId INTEGER NOT NULL,
        salePrice INTEGER, checkedAt DATETIME NOT NULL
      )
    `);
    async function seed(id: number, title: string, createdAt: Date | string = today,
      interval: number | null = 1, release: string | null = null) {
      await prisma.$executeRaw`
        INSERT INTO Product (id, title, createdAt, crawlIntervalDays, crawlIntervalReviewedAt, releaseDate)
        VALUES (${id}, ${title}, ${createdAt}, ${interval}, ${now}, ${release})
      `;
      await prisma.$executeRaw`
        INSERT INTO PriceHistory (productId, salePrice, checkedAt) VALUES (${id}, 1000, ${now})
      `;
    }
    const words = ["特典", "スペシャル", "体験版", "ＣＧ", "プロモーション", "壁紙", "パッチ", "cg"];
    for (const [i, word] of words.entries()) await seed(i + 1, "作品 " + word + " 付き", i === 1 ? "2026-12-19 15:00:00" : today, 7);
    await seed(9, "作品 通常版");
    await seed(10, "特典", yesterday);
    await seed(11, "体験版", tomorrow);
    await seed(12, "CG", today, null);
    await seed(13, "壁紙", today, 1, "2026/12/20");
    await seed(14, "パッチ", today, 1, "2026/12/21");
    await seed(15, "[説明書のみ] 試験作品");
    await seed(16, "［ｼﾞｬｹｯﾄのみ］試験作品");
    await seed(17, "[説明書のみ] 既存作品", yesterday);
    await seed(18, "[説明書付き・ジャケット付き] 通常版");

    assert.deepEqual(await disableTodayExcludedTitle(prisma, { apply: false, now }), {
      date: "2026-12-20", eligible: 12, changed: 0,
    });
    assert.equal(await prisma.product.count({ where: { crawlIntervalDays: null } }), 1);
    assert.deepEqual(await disableTodayExcludedTitle(prisma, { apply: true, now }), {
      date: "2026-12-20", eligible: 12, changed: 12,
    });
    const rows = await prisma.product.findMany({
      orderBy: { id: "asc" },
      select: { id: true, title: true, crawlIntervalDays: true, crawlIntervalReviewedAt: true, releaseCrawlPromotedForDate: true },
    });
    assert.deepEqual(rows.filter(row => row.crawlIntervalDays === null).map(row => row.id), [1,2,3,4,5,6,7,8,12,13,14,15,16]);
    assert.ok(rows.filter(row => [1,2,3,4,5,6,7,8,13,14,15,16].includes(row.id)).every(row => row.crawlIntervalReviewedAt === null));
    assert.equal(rows.find(row => row.id === 13)?.releaseCrawlPromotedForDate, "2026-12-20");
    assert.equal(rows.find(row => row.id === 14)?.releaseCrawlPromotedForDate, null);
    assert.equal(rows.find(row => row.id === 9)?.title, "作品 通常版");
    assert.equal(await prisma.priceHistory.count(), 18);
    assert.equal((await disableTodayExcludedTitle(prisma, { apply: true, now })).changed, 0);
  } finally {
    await prisma.$disconnect();
    await rm(dir, { recursive: true, force: true });
  }
});
