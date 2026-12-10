import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("Viewerは公開済みの旧他店舗HTMLを構造化表示へ再利用する", async () => {
  const viewer = await readFile(
    new URL("../viewer/other-shop-embed.js", import.meta.url),
    "utf8",
  );

  assert.match(viewer, /new DOMParser\(\)/u);
  assert.match(viewer, /data\/other-shops\/\$\{encodeURIComponent\(snapshot\.productCode\)\}\.html/u);
  assert.match(viewer, /viewerLegacyOtherShopItems/u);
  assert.match(viewer, /snapshot\?\.desktopCapturedAt/u);
  assert.match(viewer, /await viewerOtherShopSection\(detail\)/u);
  assert.doesNotMatch(viewer, /\.mobile\.html/u);
  assert.doesNotThrow(() => new Function(viewer));
});

test("Viewer過去データは5行プレビューと従来の全履歴を保持する", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../viewer/other-shop-embed.js", import.meta.url), "utf8");
  const css = await readFile(new URL("../viewer/other-shop-embed.css", import.meta.url), "utf8");
  const start = source.indexOf("function viewerPastHistoryTable(");
  const end = source.indexOf("\nasync function ", start);
  const render = new Function("esc", "dateTime", "yen", source.slice(start, end) + "\nreturn viewerPastHistorySection;")(String, String, String);
  const rows = Array.from({length: 8}, (_, index) => ({checkedAt: "2026-12-09", storeName: "店", condition: "中古", price: 1000 + index}));
  const html = render(rows);
  assert.equal((html.split("</details>")[0].match(/<tbody>[\s\S]*?<\/tbody>/u)?.[0].match(/<tr>/gu) || []).length, 8);
  assert.equal((html.split("</details>")[1].match(/<tbody>[\s\S]*?<\/tbody>/u)?.[0].match(/<tr>/gu) || []).length, 5);
  assert.doesNotMatch(render(rows.slice(0, 5)), /<details/u);
  assert.match(css, /\.other-shop-past-details\[open\] \+ \.other-shop-past-preview\{display:none\}/u);
});
