ALTER TABLE "Product" ADD COLUMN "janCode" TEXT;
ALTER TABLE "Product" ADD COLUMN "janLookupAt" DATETIME;
CREATE INDEX "Product_janCode_idx" ON "Product"("janCode");
