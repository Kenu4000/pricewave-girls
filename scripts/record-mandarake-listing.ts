import { PrismaClient } from "@prisma/client";
import { recordMandarakeListing } from "../lib/mandarake-price-db";
import { normalizeSurugayaUrl } from "../lib/surugaya";
import type { MandarakeAvailability } from "../lib/mandarake-prices";
const prisma=new PrismaClient();
const arg=(name:string)=>process.argv.slice(2).find(x=>x.startsWith("--"+name+"="))?.slice(name.length+3);
async function main() {
  const idArg=arg("product");
  const surugayaUrl=arg("surugaya-url");
  if (Boolean(idArg) === Boolean(surugayaUrl)) throw Error("--product または --surugaya-url のどちらか一方を指定してください。");
  const productId=surugayaUrl
    ? (await prisma.product.findUnique({where:{surugayaUrl:normalizeSurugayaUrl(surugayaUrl)},select:{id:true}}))?.id
    : Number(idArg);
  if (!productId) throw Error("指定したS屋の商品が既存DBにありません。");
  const input={
    productId,url:arg("url")??"",title:arg("title")??"",
    shopName:arg("shop")??"",price:Number(arg("price")),condition:arg("condition")??"状態不明",
    availability:(arg("availability")??"unknown") as MandarakeAvailability,
    checkedAt:arg("checked-at") ? new Date(arg("checked-at")!) : new Date(),
  };
  const result=await recordMandarakeListing(prisma,input,process.argv.includes("--apply"));
  console.log("対応するS屋の商品:",result.product);
  console.log("まんだらけの手動記録:",result.input);
  console.log(result.saved?"保存しました。":"確認のみ（保存する場合は --apply を付けて実行）。");
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>prisma.$disconnect());
