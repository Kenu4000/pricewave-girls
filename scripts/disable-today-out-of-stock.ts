import { PrismaClient } from "@prisma/client";
import { disableTodayOutOfStock } from "../lib/disable-today-out-of-stock";

const prisma = new PrismaClient();

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--apply")) {
    throw new Error("引数は --apply に対応しています。引数なしは対象件数の確認のみです。");
  }
  const apply = args.includes("--apply");
  const result = await disableTodayOutOfStock(prisma, { apply });
  console.log(`登録日（JST）: ${result.date}`);
  console.log(`本日登録・在庫なし・巡回有効: ${result.activeOutOfStockToday}件`);
  console.log(`除外（直近の他店舗・状態違い在庫あり）: ${result.excludedAvailableOffers}件`);
  console.log(`除外（最新の在庫状態未確認）: ${result.excludedUnconfirmed}件`);
  console.log(`巡回なしへの変更対象: ${result.eligible}件`);
  if (apply) {
    console.log(`${result.changed}件を巡回なし（無）に変更しました。価格履歴と商品データは保持しています。`);
  } else {
    console.log("確認のみです。変更する場合は npm run crawl:disable-today-out-of-stock -- --apply を実行してください。");
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
