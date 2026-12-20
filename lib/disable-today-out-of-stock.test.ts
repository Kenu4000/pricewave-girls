import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import test from "node:test";
import { disableTodayOutOfStock } from "./disable-today-out-of-stock";

test("JSTの今日登録された無在庫商品のみ、確認・適用・再実行が安全にできる", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "pricewave-disable-oos-"));
  const prisma = new PrismaClient({ datasourceUrl: "file:" + path.join(dir, "test.db") });
  const now = new Date("2026-12-20T12:00:00Z");
  const today = new Date("2026-12-19T15:00:00Z");
  const yesterday = new Date("2026-12-19T14:59:59Z");
  const tomorrow = new Date("2026-12-20T15:00:00Z");
  const checked = new Date("2026-12-20T11:00:00Z");
  try {
    // Focused schema for the exact fields used by the operation. The default
    // DateTime format matches SQLite's real Product.createdAt column.
    await prisma.$executeRawUnsafe(`
      CREATE TABLE Product (
        id INTEGER PRIMARY KEY, createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        stockStatus TEXT, crawlIntervalDays INTEGER, crawlIntervalReviewedAt DATETIME,
        releaseDate TEXT, releaseCrawlPromotedForDate TEXT
      )
    `);
    await prisma.$executeRawUnsafe(`
      CREATE TABLE PriceHistory (
        id INTEGER PRIMARY KEY, productId INTEGER NOT NULL,
        checkedAt DATETIME NOT NULL, stockStatus TEXT
      )
    `);
    await prisma.$executeRawUnsafe(`
      CREATE TABLE JunkHistory (
        id INTEGER PRIMARY KEY, productId INTEGER NOT NULL,
        checkedAt DATETIME NOT NULL, sourceType TEXT NOT NULL
      )
    `);
    async function seed(
      id: number,
      createdAt: Date | string,
      stockStatus: string | null = "out_of_stock",
      crawlIntervalDays: number | null = 1,
      latestStock: string | null = stockStatus,
      releaseDate: string | null = null,
      hasHistory = true,
    ) {
      await prisma.$executeRaw`
        INSERT INTO Product (id, createdAt, stockStatus, crawlIntervalDays, releaseDate)
        VALUES (${id}, ${createdAt}, ${stockStatus}, ${crawlIntervalDays}, ${releaseDate})
      `;
      if (hasHistory) await prisma.$executeRaw`
        INSERT INTO PriceHistory (productId, checkedAt, stockStatus)
        VALUES (${id}, ${checked}, ${latestStock})
      `;
    }
    await seed(1, today); // numeric DateTime, start of JST day
    await seed(2, "2026-12-19 15:00:00", "out_of_stock", 7); // SQLite text default format
    await seed(3, yesterday); // previously registered, updated today
    await seed(4, tomorrow); // outside JST range
    await seed(5, today, "in_stock");
    await seed(6, today, "unknown");
    await seed(7, today, null);
    await seed(8, today, "out_of_stock", null); // already disabled
    await seed(9, today); // current shop stock
    await seed(10, today); // current alternative-condition stock
    await seed(11, today); // historical shop stock, now sold out
    await seed(12, today, "out_of_stock", 1, "unknown"); // contradictory snapshot
    await seed(13, today, "out_of_stock", 1, "out_of_stock", null, false);
    await seed(14, today, "out_of_stock", 1, "out_of_stock", "2026/12/20");
    await seed(15, today, "out_of_stock", 1, "out_of_stock", "2026/12/21");
    const offerBefore = new Date(checked.getTime() - 90_000);
    const offerAfter = new Date(checked.getTime() + 90_000);
    await prisma.$executeRaw`INSERT INTO JunkHistory (productId, checkedAt, sourceType)
      VALUES (9, ${checked}, 'other_shop'), (10, ${offerAfter}, 'alternate_condition'), (11, ${offerBefore}, 'other_shop')`;

    const initial = await prisma.product.findMany({ orderBy: { id: "asc" }, select: { id: true, crawlIntervalDays: true } });
    const preview = await disableTodayOutOfStock(prisma, { apply: false, now });
    assert.equal(preview.date, "2026-12-20");
    assert.equal(preview.activeOutOfStockToday, 9);
    assert.equal(preview.excludedAvailableOffers, 2);
    assert.equal(preview.excludedUnconfirmed, 2);
    assert.equal(preview.eligible, 5);
    assert.equal(preview.changed, 0);
    assert.deepEqual(await prisma.product.findMany({ orderBy: { id: "asc" }, select: { id: true, crawlIntervalDays: true } }), initial);

    const applied = await disableTodayOutOfStock(prisma, { apply: true, now });
    assert.equal(applied.changed, 5);
    const rows = await prisma.product.findMany({
      orderBy: { id: "asc" },
      select: { id: true, crawlIntervalDays: true, releaseCrawlPromotedForDate: true },
    });
    assert.deepEqual(rows.filter((row) => row.crawlIntervalDays === null).map((row) => row.id), [1, 2, 8, 11, 14, 15]);
    assert.equal(rows.find((row) => row.id === 14)?.releaseCrawlPromotedForDate, "2026-12-20");
    assert.equal(rows.find((row) => row.id === 15)?.releaseCrawlPromotedForDate, null);
    assert.equal(await prisma.priceHistory.count(), 14);
    assert.equal(await prisma.junkHistory.count(), 3);
    assert.equal(await prisma.product.count(), 15);
    assert.equal((await disableTodayOutOfStock(prisma, { apply: true, now })).changed, 0);
  } finally {
    await prisma.$disconnect();
    await rm(dir, { recursive: true, force: true });
  }
});
