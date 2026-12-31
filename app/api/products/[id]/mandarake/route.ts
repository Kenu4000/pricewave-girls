import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { parseMandarakeRecord } from "@/lib/mandarake-prices";
import { recordMandarakeListingTx } from "@/lib/mandarake-price-db";

export const runtime = "nodejs";

export async function POST(request: Request, {params}:{params:Promise<{id:string}>}) {
  // Same-origin local UI mutation, not an endpoint for accessing Mandarake.
  const origin=request.headers.get("origin");
  if (origin && origin!==new URL(request.url).origin)
    return NextResponse.json({error:"別オリジンからは登録できません。"}, {status:403});
  const {id}=await params;
  try {
    const input=parseMandarakeRecord(Number(id),await request.json());
    const result=await prisma.$transaction(tx=>recordMandarakeListingTx(tx,input,true));
    return NextResponse.json({saved:result.saved});
  } catch(error) {
    const message=error instanceof Error ? error.message : "保存できませんでした。";
    return NextResponse.json({error:message},{status:400});
  }
}
