import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const source = readFileSync(
  new URL("../app/live-refresh.tsx", import.meta.url),
  "utf8",
);

test("自動更新完了時は一覧を強制リフレッシュして並べ直さない", () => {
  const start = source.indexOf("const finishIfDrained");
  const end = source.indexOf("const revealNext", start);
  assert.ok(start >= 0 && end > start);

  const finishBlock = source.slice(start, end);
  assert.doesNotMatch(finishBlock, /router\.refresh\s*\(/);
  assert.doesNotMatch(finishBlock, /\brefresh\s*\(/);
  assert.match(finishBlock, /finishedSessionsRef\.current\.delete\(sessionId\)/);
});

function liveRefresh(pathname: string) {
  let refreshed = 0;
  let nextTimer = 0;
  const timers = new Map<number, () => void>();
  const events = new Map<string, (event: { data: string }) => void>();
  const location = { pathname };
  const context = vm.createContext({
    exports: {},
    require(name: string) {
      if (name === "next/navigation") return { useRouter: () => ({ refresh() { refreshed++; } }) };
      if (name === "react") return { useRef: (current: unknown) => ({ current }), useEffect: (effect: () => void) => effect() };
      if (name === "@/lib/product-preview") return { PRODUCT_REVEAL_EVENT: "pricewave:product-reveal", nextProductRevealDelay: () => 150 };
      throw new Error("Unexpected require: " + name);
    },
    window: { location, dispatchEvent() {} },
    EventSource: class {
      addEventListener(name: string, fn: (event: { data: string }) => void) { events.set(name, fn); }
      close() {}
    },
    CustomEvent: class {},
    setTimeout(fn: () => void) { timers.set(++nextTimer, fn); return nextTimer; },
    clearTimeout(id: number) { timers.delete(id); },
  });
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2018 },
  }).outputText;
  vm.runInContext(code, context);
  vm.runInContext("exports.LiveRefresh()", context);
  return {
    navigate: (path: string) => { location.pathname = path; },
    receive(name: string, data: unknown) { events.get(name)?.({ data: JSON.stringify(data) }); },
    flush() {
      for (const id of [...timers.keys()]) {
        const callback = timers.get(id);
        timers.delete(id);
        callback?.();
      }
    },
    get refreshed() { return refreshed; },
  };
}

test("自動巡回の保存通知で開いている該当商品の詳細画面だけを再取得する", () => {
  const detail = liveRefresh("/products/123");
  detail.receive("products-batch", { sessionId: "test", products: [{ id: 456 }] });
  detail.flush();
  assert.equal(detail.refreshed, 0);
  detail.receive("products-batch", { sessionId: "test", products: [{ id: 123 }] });
  detail.flush();
  assert.equal(detail.refreshed, 1);
  detail.receive("products-import-finished", { sessionId: "test" });
  detail.flush();
  assert.equal(detail.refreshed, 1);
});

test("巡回中の商品一覧は並べ替えず、詳細から一覧に移動した後も再描画しない", () => {
  const list = liveRefresh("/products");
  list.receive("products-batch", { sessionId: "test", products: [{ id: 123 }] });
  list.flush();
  assert.equal(list.refreshed, 0);
  const detail = liveRefresh("/products/123");
  detail.receive("products-batch", { sessionId: "test", products: [{ id: 123 }] });
  detail.navigate("/products");
  detail.flush();
  assert.equal(detail.refreshed, 0);
});

test("手動記録の変更通知は従来通り一覧・詳細を更新できる", () => {
  const detail = liveRefresh("/products/123");
  detail.receive("products-changed", Date.now());
  detail.flush();
  assert.equal(detail.refreshed, 1);
});
