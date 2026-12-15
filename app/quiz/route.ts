import { readFile } from "node:fs/promises";
import path from "node:path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const html = await readFile(path.join(process.cwd(), "viewer", "quiz.html"), "utf8");
  return new Response(
    html.replace('data-source="./data/products.json"', 'data-source="/api/quiz"')
      .replace('data-detail="./index.html#/products/"', 'data-detail="/products/"')
      .replace('href="./index.html#/changes"', 'href="/products"'),
    { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  );
}
