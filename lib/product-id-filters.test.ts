import assert from "node:assert/strict";
import test from "node:test";
import { findProductCandidates, intersectProductIdFilters, PRODUCT_ID_BATCH_SIZE } from "./product-id-filters";
import { sortProductIdsByLatestHistory } from "./product-history-order";

test("数万件の複数ID条件をSQLパラメーターなしで交差できる", () => {
  const ids = Array.from({ length: 40_000 }, (_, i) => i + 1);
  assert.equal(intersectProductIdFilters([]), null);
  assert.deepEqual(intersectProductIdFilters([ids, []]), new Set());
  assert.deepEqual(intersectProductIdFilters([
    ids, ids.filter(id => id % 2 === 0), [40000, 39999, 2, 2, 1],
  ]), new Set([40000, 2]));
});

test("大量の候補を上限付きで取得し、全体で履歴ソートとページ分割できる", async () => {
  const ids = Array.from({ length: 34_000 }, (_, i) => i + 1);
  let calls = 0;
  const where = { stockStatus: "in_stock" };
  const candidates = await findProductCandidates(ids, where, async (query) => {
    calls++;
    const [scalar, batch] = query.AND as [{ stockStatus: string }, { id: { in: number[] } }];
    assert.deepEqual(scalar, where);
    assert.ok(batch.id.in.length <= PRODUCT_ID_BATCH_SIZE);
    return batch.id.in.map(id => ({ id, histories: [{ checkedAt: new Date(id) }] }));
  });
  assert.equal(calls, Math.ceil(ids.length / PRODUCT_ID_BATCH_SIZE));
  assert.equal(candidates.length, ids.length);
  assert.deepEqual(sortProductIdsByLatestHistory(candidates, "desc").slice(24, 48),
    Array.from({ length: 24 }, (_, i) => 33976 - i));
});

test("未指定は通常のSQL条件で一回だけ照合、空集合はDB照会なし", async () => {
  const where = { stockStatus: "in_stock" };
  let calls = 0;
  const fetch = async (query: typeof where | object) => {
    calls++;
    assert.deepEqual(query, where);
    return [5];
  };
  assert.deepEqual(await findProductCandidates(null, where, fetch), [5]);
  assert.deepEqual(await findProductCandidates([], where, fetch), []);
  assert.equal(calls, 1);
});
