ALTER TABLE "Product" ADD COLUMN "janCode" TEXT;
CREATE INDEX "Product_janCode_idx" ON "Product"("janCode");
