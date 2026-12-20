import { PrismaClient } from "@prisma/client";
import { disableTodayExcludedTitle } from "../lib/disable-today-excluded-title";

const prisma = new PrismaClient();

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--apply")) {
    throw new Error("引数は --apply に対応しています。引数なしは対象件数の確認のみです。");
  }
  const apply = args.includes("--apply");
  const result = await disableTodayExcludedTitle(prisma, { apply });
  console.log(`登録日（JST）: ${result.date}`);
  console.log("除外語: 特典・スペシャル・体験版・CG・プロモーション・壁紙・パッチ・説明書のみ・ジャケットのみ");
  console.log(`本日新規登録・除外語を含む商品名・巡回有効: ${result.eligible}件`);
  if (apply) {
    console.log(`${result.changed}件を巡回なし（無）に変更しました。価格履歴と商品データは保持しています。`);
  } else {
    console.log("確認のみです。変更する場合は npm run crawl:disable-today-excluded-title -- --apply を実行してください。");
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
