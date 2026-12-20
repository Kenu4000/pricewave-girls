import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import test from "node:test";
import { disableTodayLowPrice } from "./disable-today-low-price";

test("本日新規登録かつ現在の販売価格300円以下だけを巡回なしにする", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "pricewave-disable-low-price-"));
  const prisma = new PrismaClient({ datasourceUrl: "file:" + path.join(dir, "test.db") });
  const now = new Date("2026-12-20T12:00:00Z");
  const today = new Date("2026-12-19T15:00:00Z");
  const yesterday = new Date("2026-12-19T14:59:59Z");
  const tomorrow = new Date("2026-12-20T15:00:00Z");
  try {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE Product (
        id INTEGER PRIMARY KEY, createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        latestSalePrice INTEGER, latestBuyPrice INTEGER, crawlIntervalDays INTEGER,
        crawlIntervalReviewedAt DATETIME, releaseDate TEXT, releaseCrawlPromotedForDate TEXT
      )
    `);
    await prisma.$executeRawUnsafe(`
      CREATE TABLE PriceHistory (
        id INTEGER PRIMARY KEY, productId INTEGER NOT NULL,
        salePrice INTEGER, checkedAt DATETIME NOT NULL
      )
    `);
    async function seed(
      id: number, createdAt: Date | string, sale: number | null,
      buy: number | null = 50, interval: number | null = 1, release: string | null = null,
    ) {
      await prisma.$executeRaw`
        INSERT INTO Product (id, createdAt, latestSalePrice, latestBuyPrice, crawlIntervalDays, releaseDate)
        VALUES (${id}, ${createdAt}, ${sale}, ${buy}, ${interval}, ${release})
      `;
      await prisma.$executeRaw`
        INSERT INTO PriceHistory (productId, salePrice, checkedAt) VALUES (${id}, ${sale}, ${now})
      `;
    }
    await seed(1, today, 300);
    await seed(2, "2026-12-19 15:00:00", 299, 500, 7);
    await seed(3, today, 301, 100);
    await seed(4, today, null, 50);
    await seed(5, yesterday, 100);
    await seed(6, tomorrow, 100);
    await seed(7, today, 100, 50, null);
    await seed(8, today, 0);
    await seed(9, today, 300, 50, 1, "2026/12/20");
    await seed(10, today, 100, 50, 1, "2026/12/21");
    await seed(11, today, -1);

    const preview = await disableTodayLowPrice(prisma, { apply: false, now });
    assert.deepEqual(preview, { date: "2026-12-20", eligible: 5, changed: 0 });
    assert.equal(await prisma.product.count({ where: { crawlIntervalDays: null } }), 1);

    assert.deepEqual(await disableTodayLowPrice(prisma, { apply: true, now }), {
      date: "2026-12-20", eligible: 5, changed: 5,
    });
    const rows = await prisma.product.findMany({
      orderBy: { id: "asc" },
      select: { id: true, crawlIntervalDays: true, releaseCrawlPromotedForDate: true, latestSalePrice: true },
    });
    assert.deepEqual(rows.filter(row => row.crawlIntervalDays === null).map(row => row.id), [1, 2, 7, 8, 9, 10]);
    assert.equal(rows.find(row => row.id === 9)?.releaseCrawlPromotedForDate, "2026-12-20");
    assert.equal(rows.find(row => row.id === 10)?.releaseCrawlPromotedForDate, null);
    assert.deepEqual(rows.map(row => row.latestSalePrice), [300, 299, 301, null, 100, 100, 100, 0, 300, 100, -1]);
    assert.equal(await prisma.priceHistory.count(), 11);
    assert.equal((await disableTodayLowPrice(prisma, { apply: true, now })).changed, 0);
  } finally {
    await prisma.$disconnect();
    await rm(dir, { recursive: true, force: true });
  }
});
