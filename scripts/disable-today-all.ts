import { PrismaClient } from "@prisma/client";
import { disableTodayAll } from "../lib/disable-today-all";

const prisma = new PrismaClient();

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--apply")) {
    throw new Error("引数は --apply に対応しています。引数なしは対象件数の確認のみです。");
  }
  const apply = args.includes("--apply");
  const result = await disableTodayAll(prisma, { apply });
  console.log(`登録日（JST）: ${result.date}`);
  console.log(`本日新規登録: ${result.total}件（巡回なし設定済み: ${result.alreadyDisabled}件）`);
  console.log(`巡回なしへの変更対象: ${result.eligible}件`);
  if (apply) {
    console.log(`${result.changed}件を巡回なし（無）に変更しました。価格履歴と商品データは保持しています。`);
    if (result.markedDisabledRelease) console.log(`巡回なし設定済みの本日発売商品${result.markedDisabledRelease}件も自動昇格を抑止しました。`);
  } else {
    console.log("確認のみです。変更する場合は npm run crawl:disable-today-all -- --apply を実行してください。");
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
