import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const read=(path:string)=>readFileSync(path,"utf8");

test("商品名・関連商品・メニューの内部遷移は共通の読み込み状態を使用する",()=>{
  const link=read("components/NavigationPendingLink.tsx");
  assert.match(link,/useTransition\(\)/);
  assert.match(link,/onNavigate=\{\(event\)=>/);
  assert.match(link,/event\.preventDefault\(\)/);
  assert.match(link,/router\.push\(href,\{scroll\}\)/);
  assert.match(link,/router\.replace\(href,\{scroll\}\)/);
  assert.match(link,/<NavigationLoadingNotice active=\{pending\}/);
  assert.doesNotMatch(link,/setTimeout/);
  assert.match(read("app/layout.tsx"),/<NavigationPendingProvider>[\s\S]*<main[\s\S]*<\/NavigationPendingProvider>/);
  for(const path of ["app/layout.tsx","app/products/page.tsx","app/products/[id]/page.tsx","app/changes/page.tsx","components/ProductGrid.tsx","components/RelatedProducts.tsx","components/SeriesPriceChart.tsx","components/CrawlIntervalReview.tsx"]){
    assert.match(read(path),/from "@\/components\/NavigationPendingLink"/);
  }
  assert.match(read("app/loading.tsx"),/<NavigationLoadingNotice fallback/);
  const notice=read("components/NavigationLoadingNotice.tsx");
  assert.match(notice,/role="status"/);
  assert.match(notice,/hidden=\{!active\}/);
  assert.match(notice,/読み込み中…/);
  assert.match(read("app/globals.css"),/\.navigation-loading-notice \{[\s\S]*pointer-events: none;[\s\S]*position: fixed;/);
});

test("Viewerの待機表示は取得中に固定表示され、古い遷移の失敗で現ページを上書きしない",()=>{
  for(const path of ["viewer/index.html","viewer/app.js","viewer/lazy-data.js","viewer/detail-filter-links.js"]){
    assert.match(read(path),/class="panel loading" role="status" aria-live="polite">読み込み中…/);
  }
  assert.match(read("viewer/index.html"),/navigation-loading\.css/);
  assert.match(read("viewer/navigation-loading.css"),/#app > \.panel\.loading \{[\s\S]*pointer-events: none;[\s\S]*position: fixed;/);
  assert.match(read("viewer/app.js"),/catch \{ if\(location\.hash===`#\/products\/\$\{id\}`\) app\.innerHTML/);
  assert.match(read("viewer/lazy-data.js"),/catch \(error\) \{\s*if \(\(location\.hash \|\| '#\/products'\) !== requestedHash\) return;/);
});
