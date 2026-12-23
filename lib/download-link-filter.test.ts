import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import {
  buildIndex, downloadLinkStatus, matchEdition, matchesDownloadLinkFilter, snapshotEntry,
} from "./download-editions.mjs";
import type { CatalogRow, DownloadLinkFilter, DownloadLinkStatus, ProductIdentity } from "./download-editions.mjs";

const checkedAt = "2026-12-22T00:00:00Z";
const product: ProductIdentity = { id: 1, title: "Example", manufacturer: "Studio A", releaseDate: "2003-01-02" };
const row: CatalogRow = { id: 123, title: "Example", brand: "Studio A", releaseDate: "2003-01-02", model: "PC", steam_id: "1234" };

test("DL版リンクの掲載・照合済み未掲載・未確認を区別する", () => {
  const listed = matchEdition(product, buildIndex([row]), checkedAt);
  const notListed = matchEdition(product, buildIndex([{ ...row, steam_id: null }]), checkedAt);
  assert.equal(downloadLinkStatus(listed), "listed");
  assert.equal(downloadLinkStatus(notListed), "not_listed");
  assert.equal(downloadLinkStatus(matchEdition(product, buildIndex([]), checkedAt)), "unknown");
  assert.equal(downloadLinkStatus(matchEdition(product, buildIndex([row, { ...row, id: 124 }]), checkedAt)), "unknown");
  assert.equal(downloadLinkStatus(null), "unknown");
  assert.equal(downloadLinkStatus({ ...listed, links: [] }), "unknown");
  assert.equal(downloadLinkStatus({ ...notListed, sourceId: null }), "unknown");
  assert.equal(downloadLinkStatus(snapshotEntry({ checkedAt, products: { "1": listed } }, { ...product, title: "変更後" })), "unknown");
});

const statuses: DownloadLinkStatus[] = ["listed", "not_listed", "unknown"];
const expected: Record<DownloadLinkFilter, number[]> = {
  "": [1, 2, 3, 4], listed: [1], not_listed: [2], no_link: [2, 3, 4], unknown: [3, 4],
};

test("ローカル版の未掲載のみ・全リンクなし・未確認を区別して絞り込む", () => {
  const products = [...statuses, "unknown" as const].map((status, i) => ({id: i + 1, status}));
  for (const [filter, ids] of Object.entries(expected)) {
    assert.deepEqual(products.filter(p => matchesDownloadLinkFilter(p.status, filter as DownloadLinkFilter)).map(p => p.id), ids);
  }
});

test("Viewerの実検索処理は同じ結果になり、旧スナップショットは未確認として扱う", () => {
  const products = statuses.map((downloadLinkStatus, i) => ({
    id: i + 1, title: String(i + 1), manufacturer: i === 0 ? "B" : "A", downloadLinkStatus,
    stockStatus: i === 2 ? "out_of_stock" : "in_stock",
  }));
  const state = {
    data: { products: [...products, { id: 4, title: "4", manufacturer: "A", stockStatus: "in_stock" }], priceChanges: [] },
    sort: "title_asc", query: "", brand: "", stock: "", downloadLink: "",
  };
  const context = vm.createContext({
    state, renderProducts() {}, filteredProducts() {},
    fetch: () => new Promise(() => {}),
  });
  vm.runInContext(readFileSync(new URL("../viewer/mobile-search.js", import.meta.url), "utf8"), context);
  for (const [filter, ids] of Object.entries(expected)) {
    state.downloadLink = filter;
    const actual = vm.runInContext("globalThis.filteredProducts().map(p => p.id)", context) as number[];
    assert.deepEqual(Array.from(actual), ids);
  }
  state.downloadLink = "no_link";
  state.brand = "A";
  state.stock = "in_stock";
  assert.deepEqual(Array.from(vm.runInContext("globalThis.filteredProducts().map(p => p.id)", context)), [2, 4]);
});

test("一覧用のViewerデータ・ローカルの検索条件・フォーム初期化にDLリンク絞り込みが接続される", () => {
  const exporter = readFileSync(new URL("../scripts/export-viewer-data.ts", import.meta.url), "utf8");
  assert.match(exporter, /downloadLinkStatus: downloadLinkStatus\(snapshotEntry\(downloadSnapshot, product\)\)/);
  const page = readFileSync(new URL("../app/products/page.tsx", import.meta.url), "utf8");
  assert.match(page, /name="downloadLink"/);
  assert.match(page, /downloadLink: parseDownloadLink\(firstValue\(query.downloadLink\)\)/);
  assert.match(page, /groups.push\(downloadLinkAllowedIds\)/);
  assert.match(page, /allowedIds.has\(product.id\)/);
  assert.doesNotMatch(page, /notIn: ids/);
  assert.match(page, /filters.downloadLink,\s*filters.conditionTitle/);
  const viewer = readFileSync(new URL("../viewer/mobile-search.js", import.meta.url), "utf8");
  assert.match(viewer, /id="filter-download-link"/);
  assert.match(viewer, /state.downloadLink = document.querySelector\('#filter-download-link'\)/);
  assert.match(viewer, /state.downloadLink = '';/);
});
