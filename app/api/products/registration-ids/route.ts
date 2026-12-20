import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Separate from /api/products, whose response is filtered by the daily crawl scheduler.
export async function GET() {
  const products = await prisma.product.findMany({ select: { surugayaUrl: true } });
  const ids = [...new Set(products.flatMap(({ surugayaUrl }) => {
    try {
      const url = new URL(surugayaUrl);
      const id = url.pathname.match(/^\/product\/detail\/([0-9A-Za-z]+)\/?$/u)?.[1];
      return id ? [id.toUpperCase()] : [];
    } catch {
      return [];
    }
  }))];
  return NextResponse.json({ ids, count: ids.length, registrationAuditInStockOnly: true }, { headers: { "Cache-Control": "no-store" } });
}
