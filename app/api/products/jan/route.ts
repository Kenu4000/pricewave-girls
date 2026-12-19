import { NextResponse } from "next/server";
import { normalizeJanCode, storedJanCode } from "@/lib/jan-code";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const code = normalizeJanCode(new URL(request.url).searchParams.get("code"));
  if (!code) {
    return NextResponse.json({ error: "JANコードが不正です" }, { status: 400 });
  }
  const products = await prisma.product.findMany({
    where: {
      OR: [
        { janCode: code },
        { janCode: null, detailsJson: { contains: code } },
      ],
    },
    select: {
      id: true, title: true, manufacturer: true, releaseDate: true,
      condition: true, conditionRank: true, janCode: true, detailsJson: true,
    },
    orderBy: [{ conditionRank: "asc" }, { id: "asc" }],
  });
  return NextResponse.json({
    // Legacy detail JSON may contain the same digits in unrelated metadata.
    // Verify the actual JAN field rather than navigate on a substring match.
    products: products.filter(product => storedJanCode(product) === code)
      .map(({ detailsJson: _details, janCode: _janCode, ...product }) => product),
  }, { headers: { "Cache-Control": "no-store" } });
}
