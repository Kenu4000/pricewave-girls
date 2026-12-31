CREATE TABLE "StoreListing" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "store" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "productId" INTEGER,
    "title" TEXT NOT NULL,
    "shopName" TEXT NOT NULL,
    CONSTRAINT "StoreListing_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "StoreListing_store_url_key" ON "StoreListing"("store", "url");
CREATE INDEX "StoreListing_productId_idx" ON "StoreListing"("productId");
CREATE TABLE "StorePriceHistory" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "listingId" INTEGER NOT NULL,
    "price" INTEGER NOT NULL,
    "condition" TEXT NOT NULL,
    "availability" TEXT NOT NULL,
    "checkedAt" DATETIME NOT NULL,
    CONSTRAINT "StorePriceHistory_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "StoreListing" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "StorePriceHistory_listingId_checkedAt_key" ON "StorePriceHistory"("listingId", "checkedAt");
