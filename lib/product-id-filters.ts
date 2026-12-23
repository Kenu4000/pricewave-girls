import type { Prisma } from "@prisma/client";

// null = no indexed filters; an empty set = an active filter with no matches.
export function intersectProductIdFilters(groups: readonly (readonly number[])[]): Set<number> | null {
  if (groups.length === 0) return null;
  const sorted = [...groups].sort((a, b) => a.length - b.length);
  const matches = new Set(sorted[0]);
  for (const group of sorted.slice(1)) {
    if (matches.size === 0) break;
    const ids = new Set(group);
    for (const id of matches) {
      if (!ids.has(id)) matches.delete(id);
    }
  }
  return matches;
}

// SQLite/Prisma may limit the number of bound parameters. Leave room for
// the scalar filters and never pass huge lists or negated ID filters.
// Collect all candidates before sorting and paginating them globally.
export const PRODUCT_ID_BATCH_SIZE = 400;

export async function findProductCandidates<T>(
  matchingIds: readonly number[] | null,
  where: Prisma.ProductWhereInput,
  findMany: (batchWhere: Prisma.ProductWhereInput) => Promise<T[]>,
): Promise<T[]> {
  if (matchingIds === null) return findMany(where);
  const candidates: T[] = [];
  for (let offset = 0; offset < matchingIds.length; offset += PRODUCT_ID_BATCH_SIZE) {
    const batch = matchingIds.slice(offset, offset + PRODUCT_ID_BATCH_SIZE);
    const rows = await findMany({ AND: [where, { id: { in: batch } }] });
    for (const row of rows) candidates.push(row);
  }
  return candidates;
}
