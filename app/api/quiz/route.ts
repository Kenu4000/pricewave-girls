import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export async function GET() {
  const products = await prisma.product.findMany({
    where: { imageUrl: { not: null }, crawlIntervalDays: { in: [1, 2, 3, 7, 14] } },
    select: { id: true, title: true, imageUrl: true, manufacturer: true, releaseDate: true, crawlIntervalDays: true },
  });
  return Response.json({ products }, { headers: { "Cache-Control": "no-store" } });
}
