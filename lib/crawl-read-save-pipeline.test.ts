import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const root = new URL("../browser-extension/", import.meta.url);
const read = (name: string) => readFileSync(new URL(name, root), "utf8");

function deferred() {
  let resolve!: () => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function until(predicate: () => boolean, message: string) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail(message);
}
function harness(count: number, opts: { blockAt?: number; testMode?: boolean; parallel?: number } = {}) {
  const products = Array.from({length: count}, (_, i) => ({ id: i+1, title: `商品${i+1}`, url: `https://www.suruga-ya.jp/product/detail/${i+1}` }));
  const captures: number[] = [];
  const saves: number[] = [];
  const committed: number[] = [];
  const pending = new Map<number, ReturnType<typeof deferred>>();
  const statuses: Record<string, unknown>[] = [];
  const stored: Record<string, unknown> = {continueThroughAccessChallenges: !!opts.testMode};
  let reading = 0;
  let maxReading = 0;
  let maxSaving = 0;
  let saved = 0;
  const listener = { addListener() {}, removeListener() {} };
  const ctx = vm.createContext({
    products, Date, URL, AbortSignal, setTimeout, clearTimeout,
    crypto: { randomUUID: () => "test-session" },
    importScripts() {},
    chrome: {
      runtime: { onInstalled: listener, onStartup: listener, onMessage: listener },
      alarms: { onAlarm: listener },
      scripting: { executeScript: async () => [] },
      storage: { local: {
        async get(keys: string | object) {
          if (typeof keys === "string") return { [keys]: stored[keys] };
          return { ...keys, ...stored };
        },
        async set(patch: object) { Object.assign(stored, patch); },
        async remove(keys: string[]) { keys.forEach(key => delete stored[key]); },
      } },
      webRequest: { onHeadersReceived: listener },
    },
    beforeCapture: async (id: number) => {
      captures.push(id);
      maxReading = Math.max(maxReading, ++reading);
      await new Promise(resolve => setImmediate(resolve));
      reading--;
    },
    blockAt: opts.blockAt,
    localRequest: async (path: string, body: string) => {
      if (path === "/api/import/commit") {
        committed.push(saved);
        return { result: { count: saved } };
      }
      const payload = JSON.parse(body);
      const id = Number(payload.url.split("/").pop());
      saves.push(id);
      const gate = deferred();
      pending.set(id, gate);
      maxSaving = Math.max(maxSaving, pending.size);
      try {
        await gate.promise;
        saved++;
        return { result: { staged: true, jan: {state:"stored"} } };
      } finally { pending.delete(id); }
    },
    status: async (patch: Record<string, unknown>) => { statuses.push(patch); return patch; },
  });
  vm.runInContext(read("background.js"), ctx);
  vm.runInContext(`
    captureProductForImport = async product => {
      await beforeCapture(product.id);
      if (product.id === blockAt) {
        const error = new AccessChallengeError("アクセス確認");
        error.nonSkippable = error.manualConfirmationRequired = true;
        throw error;
      }
      return { page: { url:product.url, html:"<h1>product</h1>" }, checkedAt:new Date().toISOString(), lookup:{janLookupState:"not_needed"} };
    };
    requestLocal = async (path, options) => localRequest(path, options.body);
    setStatus = status;
    sleep = async () => {};
  `, ctx);
  // Test the real wrapper chain too, not just the unwrapped scheduler.
  vm.runInContext(read("access-challenge-retry-wrapper.js"), ctx);
  vm.runInContext(read("access-challenge-test-mode-wrapper.js"), ctx);
  const run = () => vm.runInContext(`processProductsAndCommit(products,${opts.parallel ?? 1},p => p.title)`, ctx) as Promise<{succeeded:number;failed:number}>;
  return {
    run, captures, saves, pending, committed, statuses, stored,
    get maxReading() { return maxReading; }, get maxSaving() { return maxSaving; },
    release(id: number) { pending.get(id)?.resolve(); },
    reject(id: number) { pending.get(id)?.reject(new Error("保存失敗")); },
    cancel() { vm.runInContext("cancelRequested = true", ctx); },
  };
}

test("1タブでも前商品のDB応答を待たず次商品を読み取り、保存上限8件で負荷を制限する", {timeout: 5000}, async () => {
  const h = harness(12);
  const result = h.run();
  await until(() => h.saves.length === 8 && h.captures.length === 9, "8件保存+9件目読取");
  assert.equal(h.maxReading, 1);
  assert.equal(h.maxSaving, 8);
  assert.deepEqual(h.committed, []);
  // Ninth capture waits for a local slot without further remote reads.
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.captures.length, 9);
  for(let i=1;i<=12;i++){
    await until(()=>h.pending.has(i), `local import ${i}`);
    h.release(i);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(await result)), {succeeded:12, failed:0});
  assert.deepEqual(h.committed,[12]);
  assert.equal(h.maxSaving,8);
  assert.ok(h.statuses.some(s=>String(s.message).includes("保存処理中")));
  const counts=h.statuses.filter(s=>typeof s.current==="number").map(s=>Number(s.current));
  assert.deepEqual(counts, [...counts].sort((a,b)=>a-b));
});

test("設定された読取枠を超えず、保存失敗を成功件数に含めない", {timeout: 5000}, async () => {
  const h = harness(6,{parallel:3});
  const result=h.run();
  await until(()=>h.saves.length===6, "全6件の読み取りと保存が重なる");
  assert.equal(h.maxReading,3);
  assert.deepEqual(h.committed,[]);
  for(const id of h.saves) id===2 ? h.reject(id) : h.release(id);
  assert.deepEqual(JSON.parse(JSON.stringify(await result)),{succeeded:5,failed:1});
  assert.deepEqual(h.committed,[5]);
});

test("アクセス確認が出たときは新規読取を止め、先に取得した商品を確定してから停止（テストモードも同じ）", {timeout: 5000}, async () => {
  const h=harness(4,{blockAt:2,testMode:true});
  const result=h.run();
  const rejected=assert.rejects(result as Promise<unknown>,/アクセス確認/);
  await until(()=>h.captures.includes(2),"アクセス確認まで読み取り");
  await until(()=>h.saves.length===1,"先行商品が保存処理中");
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(h.captures,[1,2]);
  assert.deepEqual(h.committed,[]);
  h.release(1);
  await rejected;
  assert.deepEqual(h.committed,[1]);
  const cp=h.stored.crawlResumeCheckpoint as {autoResume:boolean,remainingProducts:{id:number}[]};
  assert.equal(cp.autoResume,false);
  assert.deepEqual(JSON.parse(JSON.stringify(cp.remainingProducts.map(p=>p.id))),[2,3,4]);
});

test("停止要求後は取得済み商品を保存し、未読商品のタブを開かない",{timeout:5000},async()=>{
  const h=harness(12);
  const result=h.run();
  const rejected=assert.rejects(result as Promise<unknown>,/処理を停止/);
  await until(()=>h.saves.length===8&&h.captures.length===9,"保存枠満杯");
  h.cancel();
  for(let i=1;i<=9;i++){
    await until(()=>h.pending.has(i),`local import ${i}`);
    h.release(i);
  }
  await rejected;
  assert.deepEqual(h.captures,[1,2,3,4,5,6,7,8,9]);
  assert.deepEqual(h.committed,[9]);
  const cp=h.stored.crawlResumeCheckpoint as {remainingProducts:{id:number}[]};
  assert.deepEqual(JSON.parse(JSON.stringify(cp.remainingProducts.map(p=>p.id))),[10,11,12]);
});

test("同時15タブ設定ではローカル保存枠も15件に増やし、従来の並列幅を損なわない",{timeout:5000},async()=>{
  const h=harness(20,{parallel:15});
  const result=h.run();
  await until(()=>h.saves.length===15 && h.captures.length===20,"15件保存と残り5件の読取");
  assert.equal(h.maxReading,15);
  assert.equal(h.maxSaving,15);
  for(let i=1;i<=20;i++){
    await until(()=>h.pending.has(i),`local import ${i}`);
    h.release(i);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(await result)),{succeeded:20,failed:0});
  assert.deepEqual(h.committed,[20]);
});
test("並行読取中にアクセス確認が出ても保存済みの後続商品は再開対象から外す",{timeout:5000},async()=>{
  const h=harness(8,{parallel:3,blockAt:2});
  const result=h.run();
  const rejected=assert.rejects(result as Promise<unknown>,/アクセス確認/);
  await until(()=>h.captures.includes(2)&&h.saves.includes(3),"並行商品3が保存処理中");
  await new Promise(resolve=>setImmediate(resolve));
  const actualSaved=[...h.saves];
  for (const id of actualSaved) h.release(id);
  await rejected;
  const cp=h.stored.crawlResumeCheckpoint as {remainingProducts:{id:number}[]};
  const remaining=JSON.parse(JSON.stringify(cp.remainingProducts.map(p=>p.id))) as number[];
  assert.ok(remaining.includes(2));
  assert.ok(actualSaved.every(id=>!remaining.includes(id)));
  assert.deepEqual(h.committed,[actualSaved.length]);
});
