import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import test from "node:test";
import { disableTodayAll } from "./disable-today-all";
import { releaseDayCrawlDecision } from "./release-day-crawl";

test("本日新規登録した全商品だけ巡回なしにし価格履歴を保持する", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "pricewave-disable-all-"));
  const prisma = new PrismaClient({ datasourceUrl: "file:" + path.join(dir, "test.db") });
  const now = new Date("2026-12-20T12:00:00Z");
  const today = new Date("2026-12-19T15:00:00Z");
  const yesterday = new Date("2026-12-19T14:59:59Z");
  const tomorrow = new Date("2026-12-20T15:00:00Z");
  try {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE Product (
        id INTEGER PRIMARY KEY, createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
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
    async function seed(id: number, createdAt: Date | string = today,
      interval: number | null = 1, release: string | null = null) {
      await prisma.$executeRaw`
        INSERT INTO Product (id, createdAt, crawlIntervalDays, crawlIntervalReviewedAt, releaseDate)
        VALUES (${id}, ${createdAt}, ${interval}, ${now}, ${release})
      `;
      await prisma.$executeRaw`
        INSERT INTO PriceHistory (productId, salePrice, checkedAt) VALUES (${id}, ${id * 100}, ${now})
      `;
    }
    await seed(1);
    await seed(2, "2026-12-19 15:00:00", 7);
    await seed(3, yesterday);
    await seed(4, tomorrow);
    await seed(5, today, null);
    await seed(6, today, 14, "2026/12/20");
    await seed(7, today, 3, "2026/12/21");
    await seed(8, today, null, "2026/12/20");

    assert.deepEqual(await disableTodayAll(prisma, { apply: false, now }), {
      date: "2026-12-20", total: 6, eligible: 4, changed: 0, alreadyDisabled: 2, markedDisabledRelease: 0,
    });
    assert.equal(await prisma.product.count({ where: { crawlIntervalDays: null } }), 2);
    assert.deepEqual(await disableTodayAll(prisma, { apply: true, now }), {
      date: "2026-12-20", total: 6, eligible: 4, changed: 4, alreadyDisabled: 2, markedDisabledRelease: 1,
    });
    const rows = await prisma.product.findMany({
      orderBy: { id: "asc" },
      select: { id: true, createdAt: true, releaseDate: true, crawlIntervalDays: true,
        crawlIntervalReviewedAt: true, releaseCrawlPromotedForDate: true },
    });
    assert.deepEqual(rows.filter(row => row.crawlIntervalDays === null).map(row => row.id), [1,2,5,6,7,8]);
    assert.ok(rows.filter(row => [1,2,6,7].includes(row.id)).every(row => row.crawlIntervalReviewedAt === null));
    for (const id of [6,8]) {
      const row = rows.find(row => row.id === id)!;
      assert.equal(row.releaseCrawlPromotedForDate, "2026-12-20");
      assert.equal(releaseDayCrawlDecision(row, now).shouldSetDaily, false);
    }
    assert.equal(rows.find(row => row.id === 7)?.releaseCrawlPromotedForDate, null);
    assert.equal(rows.find(row => row.id === 3)?.crawlIntervalDays, 1);
    assert.equal(await prisma.priceHistory.count(), 8);
    assert.equal(await prisma.product.count(), 8);
    assert.deepEqual(await disableTodayAll(prisma, { apply: true, now }), {
      date: "2026-12-20", total: 6, eligible: 0, changed: 0, alreadyDisabled: 6, markedDisabledRelease: 0,
    });
  } finally {
    await prisma.$disconnect();
    await rm(dir, { recursive: true, force: true });
  }
});
