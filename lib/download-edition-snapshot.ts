import { readFile } from "node:fs/promises";
import path from "node:path";
import { snapshotEntry } from "./download-editions.mjs";
import type { DownloadSnapshot, ProductIdentity } from "./download-editions.mjs";

export const DOWNLOAD_SNAPSHOT = path.join(process.cwd(), ".pricewave-snapshots", "download-editions.json");

export async function readDownloadSnapshot(): Promise<DownloadSnapshot|null> {
  try {
    const data = JSON.parse(await readFile(DOWNLOAD_SNAPSHOT, "utf8")) as DownloadSnapshot;
    return data && typeof data.products === "object" && data.products !== null ? data : null;
  } catch { return null; }
}
export async function readDownloadEdition(product:ProductIdentity) {
  return snapshotEntry(await readDownloadSnapshot(), product);
}
