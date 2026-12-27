const AUTO_UPDATE_ALARM = "surugaya-daily-update";
const AUTO_UPDATE_RETRY_ALARM = "surugaya-daily-update-retry";
const LOCAL_ORIGINS = ["http://localhost:3000", "http://127.0.0.1:3000"];
const UPDATE_INTERVAL_MS = 1_000;
const PAGE_LOAD_TIMEOUT_MS = 60_000;
const MIN_CONCURRENT_LOCAL_IMPORTS = 8;
const MAX_CONCURRENT_LOCAL_IMPORTS = 16;
const DEFAULT_AUTO_ADD_URL =
  "https://www.suruga-ya.jp/search?category=65204&genre2=%E3%83%93%E3%82%B8%E3%83%A5%E3%82%A2%E3%83%AB%E3%83%8E%E3%83%99%E3%83%AB%28%E7%BE%8E%E5%B0%91%E5%A5%B3%E3%82%B2%E3%83%BC%E3%83%A0%29&search_word=";
const DEFAULT_AUTO_ADD_LIMIT = 1_000;
const DEFAULT_PARALLEL_TABS = 10;
const DEFAULT_SETTINGS = {
  autoUpdateEnabled: false,
  autoUpdateTime: "09:00",
  parallelTabs: DEFAULT_PARALLEL_TABS,
};
const DEFAULT_STATUS = {
  state: "idle",
  current: 0,
  total: 0,
  succeeded: 0,
  failed: 0,
  message: "自動更新は待機中です。",
  updatedAt: null,
  lastRunAt: null,
};

let currentRun = null;
let cancelRequested = false;

class AccessChallengeError extends Error {}
class TaskCancelledError extends Error {}

// Hand the original tab to the user. Never interact with or reload the
// access-confirmation page, and never automatically retry this error.
async function keepAccessChallengeTab(tabId, error) {
  error.manualConfirmationRequired = true;
  error.nonSkippable = true;
  error.message += " 確認画面のタブを残しました。内容を確認してください。";
  // Release the safe-mode scheduler's ownership, not the actual tab.
  if (typeof releaseManagedTab === "function") releaseManagedTab(tabId);
  try {
    await chrome.tabs.update(tabId, { active: true });
  } catch {
    // The tab may have been manually closed or activation may be unavailable.
  }
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function assertTaskContinues() {
  if (cancelRequested) {
    throw new TaskCancelledError("処理を停止しました。");
  }
}

function normalizeAutoAddLimit(value, fallback = DEFAULT_AUTO_ADD_LIMIT) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 1 ? number : fallback;
}

function localDateKey(date = new Date()) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

function parseTime(time) {
  const match = /^(\d{2}):(\d{2})$/.exec(time || "");
  if (!match) {
    return { hour: 9, minute: 0 };
  }

  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) {
    return { hour: 9, minute: 0 };
  }
  return { hour, minute };
}

function nextRunAt(time, now = new Date()) {
  const { hour, minute } = parseTime(time);
  const next = new Date(now);
  next.setHours(hour, minute, 0, 0);
  if (next.getTime() <= now.getTime()) {
    next.setDate(next.getDate() + 1);
  }
  return next.getTime();
}

async function getSettings() {
  const stored = await chrome.storage.local.get(DEFAULT_SETTINGS);
  return {
    autoUpdateEnabled: Boolean(stored.autoUpdateEnabled),
    autoUpdateTime:
      typeof stored.autoUpdateTime === "string"
        ? stored.autoUpdateTime
        : DEFAULT_SETTINGS.autoUpdateTime,
    parallelTabs: Number.isInteger(stored.parallelTabs)
      ? Math.min(100, Math.max(1, stored.parallelTabs))
      : DEFAULT_SETTINGS.parallelTabs,
  };
}

async function getAutoAddSettings() {
  const stored = await chrome.storage.local.get(["autoAddSourceUrl", "autoAddLimit"]);
  return {
    sourceUrl:
      typeof stored.autoAddSourceUrl === "string"
        ? stored.autoAddSourceUrl
        : DEFAULT_AUTO_ADD_URL,
    limit: normalizeAutoAddLimit(stored.autoAddLimit),
  };
}

async function getStatus() {
  const stored = await chrome.storage.local.get("updateStatus");
  return { ...DEFAULT_STATUS, ...(stored.updateStatus || {}) };
}

async function setStatus(patch) {
  const status = { ...(await getStatus()), ...patch, updatedAt: Date.now() };
  await chrome.storage.local.set({ updateStatus: status });
  return status;
}

async function configureAlarm() {
  await chrome.alarms.clear(AUTO_UPDATE_ALARM);
  const settings = await getSettings();
  if (!settings.autoUpdateEnabled) {
    await chrome.alarms.clear(AUTO_UPDATE_RETRY_ALARM);
    return null;
  }

  const when = nextRunAt(settings.autoUpdateTime);
  await chrome.alarms.create(AUTO_UPDATE_ALARM, {
    when,
    periodInMinutes: 24 * 60,
  });
  return when;
}

async function requestLocal(path, options = {}) {
  let lastError = null;

  for (const origin of LOCAL_ORIGINS) {
    try {
      const response = await fetch(`${origin}${path}`, {
        ...options,
        cache: "no-store",
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(result.error || `ローカルAPIがHTTP ${response.status}を返しました。`);
      }
      return { result, origin };
    } catch (error) {
      lastError = error;
    }
  }

  throw new Error(
    lastError instanceof Error
      ? `駿河屋価格トラッキングに接続できません: ${lastError.message}`
      : "駿河屋価格トラッキングに接続できません。",
  );
}

function waitForTabComplete(tabId) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timeout = setTimeout(() => finish(new Error("商品ページの読込がタイムアウトしました。")), PAGE_LOAD_TIMEOUT_MS);

    function cleanup() {
      clearTimeout(timeout);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
    }

    function finish(error) {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve();
    }

    function onUpdated(updatedTabId, changeInfo) {
      if (updatedTabId === tabId && changeInfo.status === "complete") {
        finish();
      }
    }

    function onRemoved(removedTabId) {
      if (removedTabId === tabId) {
        finish(new Error("自動更新用の商品タブが閉じられました。"));
      }
    }

    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.tabs.get(tabId).then((tab) => {
      if (tab.status === "complete") finish();
    }).catch((error) => finish(error));
  });
}

async function readProductPage(tabId) {
  await waitForTabComplete(tabId);
  // The complete event and the existing other-shop readiness wrapper are
  // sufficient for the normal capture. A timer inside a hidden tab can be
  // throttled to seconds per tick, so do not poll for price/stock text here.
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => ({
      url: window.location.href,
      html: document.documentElement?.outerHTML || "",
      title: document.title,
      bodyText: (document.body?.innerText || "").slice(0, 4000),
      headings: Array.from(document.querySelectorAll("h1")).filter(el => el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible").slice(0, 8).map(el => el.innerText || ""),
      isAccessChallenge:
        /^(Just a moment|Attention Required|Access Denied|403 Forbidden|429 Too Many Requests)/i.test(document.title.trim()) ||
        Boolean(document.querySelector("#challenge-running, #cf-challenge-running, form#challenge-form")),
    }),
  });
  const page = injection?.result;

  if (page?.isAccessChallenge) {
    throw new AccessChallengeError(
      `駿河屋のアクセス確認が表示されたため、自動更新を停止しました。判定: ${page.accessChallengeReason || "アクセス確認専用のDOM要素または確認画面のタイトル"}`,
    );
  }
  if (!page?.html) throw new Error("商品ページのHTMLを読み取れませんでした。");

  return page;
}

function normalizeSearchUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("駿河屋の検索結果URLを入力してください。");
  }

  const isSurugaya =
    url.hostname === "suruga-ya.jp" || url.hostname.endsWith(".suruga-ya.jp");
  if (!isSurugaya || !["http:", "https:"].includes(url.protocol) || url.pathname !== "/search") {
    throw new Error("駿河屋の検索結果URLを入力してください。");
  }

  url.protocol = "https:";
  url.hostname = "www.suruga-ya.jp";
  url.hash = "";
  return url.toString();
}

function productIdFromUrl(rawUrl) {
  try {
    return new URL(rawUrl).pathname.match(/^\/product\/detail\/([0-9]+)\/?$/)?.[1] ?? null;
  } catch {
    return null;
  }
}

// Synchronous capture: no timers in the background tab's document.
function extractSearchPageFromDocument(finalAttempt = false) {
  const isAccessChallenge =
    /^(Just a moment|Attention Required|Access Denied|403 Forbidden|429 Too Many Requests)/i.test(document.title.trim()) ||
    Boolean(document.querySelector("#challenge-running, #cf-challenge-running, form#challenge-form"));
  const productUrls = [...new Set([...document.querySelectorAll("a[href]")]
    .map((anchor) => {
      try {
        const url = new URL(anchor.getAttribute("href"), window.location.href);
        const match = url.pathname.match(/^\/product\/detail\/([0-9]+)\/?$/);
        return match ? `https://www.suruga-ya.jp/product/detail/${match[1]}` : null;
      } catch {
        return null;
      }
    })
    .filter(Boolean))];
  const nextAnchor = [...document.querySelectorAll("a[href]")].find((anchor) =>
    /次のページ/.test(anchor.textContent?.replace(/\s+/g, "") || ""),
  );
  const nextUrl = nextAnchor ? new URL(nextAnchor.href, window.location.href).toString() : null;
  const bodyText = document.body?.innerText || "";
  const hit = String(document.querySelector(".hit")?.textContent || "").normalize("NFKC").replace(/[\s,]/gu, "");
  const range = hit.match(/該当件数[:：]?(\d+)件中(\d+)[-‐‑‒–—―〜～~](\d+)件/u);
  const empty = /該当件数[:：]?0件/u.test(hit) ||
    Boolean(document.querySelector("#search_result, .search_option") &&
      /該当する商品が(?:見つかりません|ありません)|該当商品が(?:見つかりません|ありません)|検索条件に一致する商品が(?:見つかりません|ありません)/u.test(bodyText));
  const expected = range ? Number(range[3]) - Number(range[2]) + 1 : null;
  const expectsNext = range ? Number(range[3]) < Number(range[1]) : false;
  const needsReadRetry = !finalAttempt && !isAccessChallenge && !empty &&
    (productUrls.length === 0 || (expected !== null &&
      (productUrls.length < expected || (expectsNext && !nextUrl))));
  return {
    url: window.location.href,
    title: document.title,
    bodyText: bodyText.slice(0, 4000),
    headings: Array.from(document.querySelectorAll("h1")).filter(el => el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible").slice(0, 8).map(el => el.innerText || ""),
    isAccessChallenge,
    productUrls,
    nextUrl,
    needsReadRetry,
    // Never treat an unconfirmed empty page as final.
    searchIncomplete: !empty && productUrls.length === 0,
  };
}

async function readSearchPageSnapshot(tabId) {
  const read = async (finalAttempt) => {
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId },
      func: extractSearchPageFromDocument,
      args: [finalAttempt],
    });
    return injection?.result;
  };
  let page = await read(false);
  if (page?.needsReadRetry && !page.isAccessChallenge) {
    // At most one short wait in the extension service worker, never in the
    // hidden document. Normal nonempty lists do not need a known hit count.
    await sleep(400);
    page = await read(true);
  }
  return page;
}

async function readSearchPage(tabId) {
  await waitForTabComplete(tabId);

  const page = await readSearchPageSnapshot(tabId);
  if (page?.isAccessChallenge) {
    throw new AccessChallengeError(
      `駿河屋のアクセス確認が表示されたため、自動追加を停止しました。判定: ${page.accessChallengeReason || "アクセス確認専用のDOM要素または確認画面のタイトル"}`,
    );
  }
  if (!page || page.searchIncomplete) throw new Error("検索結果を読み取れませんでした。検索結果の読み込みが不完全です。");
  return page;
}

async function readSearchPageAtUrl(pageUrl) {
  const tab = await chrome.tabs.create({ url: pageUrl, active: false });
  if (!tab.id) throw new Error("検索結果を開くタブを作成できませんでした。");

  let keepTab = false;
  try {
    return await readSearchPage(tab.id);
  } catch (error) {
    if (error instanceof AccessChallengeError) {
      keepTab = true;
      await keepAccessChallengeTab(tab.id, error);
    }
    throw error;
  } finally {
    if (!keepTab) await chrome.tabs.remove(tab.id).catch(() => {});
  }
}

async function collectUnregisteredProducts(
  sourceUrl,
  limit,
  registeredIds,
  requestedParallelTabs,
) {
  const collected = [];
  const collectedIds = new Set();
  const baseUrl = new URL(normalizeSearchUrl(sourceUrl));
  let pageNumber = Math.max(1, Number(baseUrl.searchParams.get("page")) || 1);
  const parallelTabs = Math.min(100, Math.max(1, Number(requestedParallelTabs) || 1));
  let reachedLastPage = false;

  while (collected.length < limit && !reachedLastPage) {
    assertTaskContinues();
    const remaining = limit - collected.length;
    const pagesNeeded = Math.max(1, Math.ceil(remaining / 24));
    const batchSize = Math.min(parallelTabs, pagesNeeded);
    const pageNumbers = Array.from({ length: batchSize }, (_, index) => pageNumber + index);
    await setStatus({
      message: `一覧${pageNumbers[0]}〜${pageNumbers.at(-1)}ページを確認中: 未登録${collected.length}/${limit}件`,
    });

    const pages = await Promise.all(
      pageNumbers.map((currentPage) => {
        const pageUrl = new URL(baseUrl);
        pageUrl.searchParams.set("page", String(currentPage));
        return readSearchPageAtUrl(pageUrl.toString());
      }),
    );

    for (const page of pages) {
      for (const productUrl of page.productUrls) {
        const id = productIdFromUrl(productUrl);
        if (!id || registeredIds.has(id) || collectedIds.has(id)) continue;
        collectedIds.add(id);
        collected.push({ id, url: productUrl });
        if (collected.length >= limit) break;
      }
      if (!page.nextUrl || collected.length >= limit) {
        reachedLastPage = !page.nextUrl;
        break;
      }
    }

    pageNumber += batchSize;
    if (!reachedLastPage && collected.length < limit) await sleep(UPDATE_INTERVAL_MS);
  }

  return collected;
}

// Extra JAN requests use the already-open product tab, with a separate
// serial queue so even the fast price-crawl mode cannot burst these requests.
let janLookupQueue = Promise.resolve();
let janLookupPausedUntil = 0;
let lastJanLookupAt = 0;

async function readBuyPageForJan(tabId, product, manual = false, forceMissing = false) {
  const skipped = janLookupState => ({ buyPageHtml: null, janLookupState });
  // The automatic schedule may defer confirmed negative results, but a
  // user-triggered crawl explicitly rechecks missing JANs. Never mistake
  // "not due yet" for a barcode already stored in the database.
  if (!manual && (product.hasStoredJanCode === true ||
      (product.needsJanLookup === false && !forceMissing))) return skipped("not_needed");
  if (Date.now() < janLookupPausedUntil) return skipped("paused");

  const lookup = janLookupQueue.then(async () => {
    if (!manual && cancelRequested) return skipped("cancelled");
    if (Date.now() < janLookupPausedUntil) return skipped("paused");
    const waitMs = Math.max(0, lastJanLookupAt + 1_000 - Date.now());
    if (waitMs) await sleep(waitMs);
    if (!manual && cancelRequested) return skipped("cancelled");
    if (Date.now() < janLookupPausedUntil) return skipped("paused");
    lastJanLookupAt = Date.now();

    try {
      const expected = new URL(product.url).pathname.match(/^\/product\/detail\/([0-9A-Za-z]+)\/?$/)?.[1];
      if (!expected) return skipped("wrong_page");
      const [injection] = await chrome.scripting.executeScript({
        target: { tabId },
        args: [expected],
        func: async (expectedCode) => {
          const { pathname, origin } = window.location;
          const code = pathname.match(/^\/product\/detail\/([0-9A-Za-z]+)\/?$/)?.[1];
          if (!code || code !== expectedCode || !/^https:\/\/(?:[a-z0-9-]+\.)*suruga-ya\.jp$/i.test(origin)) {
            return { janLookupState: "wrong_page" };
          }
          // Use the server's single authoritative sale-HTML parser. A JAN-like
          // cell elsewhere in the DOM (or not in the saved snapshot) cannot
          // stand in for a barcode that has actually been persisted.
          const url = new URL(`/kaitori/kaitori_detail/${code}`, origin);
          const response = await fetch(url, {
            credentials: "same-origin",
            signal: AbortSignal.timeout(20_000),
          });
          if ([403, 429, 503].includes(response.status) || response.headers.get("cf-mitigated") === "challenge") {
            return { janLookupState: "blocked", httpStatus: response.status };
          }
          if (!response.ok) return { janLookupState: "http_error", httpStatus: response.status };
          if (new URL(response.url).origin !== origin ||
              new URL(response.url).pathname.replace(/\/$/, "") !== url.pathname) return { janLookupState: "redirected" };
          const buyPageHtml = await response.text();
          // Normal pages may also load Cloudflare's challenge-platform scripts.
          // Only actual challenge titles or dedicated form/element IDs signal a block.
          if (/<title[^>]*>\s*(?:Just a moment|Attention Required|Access Denied|403 Forbidden|429 Too Many Requests)/i.test(buyPageHtml) ||
              /<(?:form|div|main|section)\b[^>]*\bid\s*=\s*["'](?:challenge-form|challenge-running|cf-challenge-running|challenge-stage)["']/i.test(buyPageHtml)) {
            return { janLookupState: "blocked" };
          }
          return buyPageHtml.length <= 2 * 1024 * 1024
            ? { janLookupState: "received", buyPageHtml }
            : { janLookupState: "too_large" };
        },
      });
      const result = injection?.result;
      if (result?.janLookupState === "blocked") {
        // Respect rate limits and challenges: stop the supplemental lookup
        // for an hour, including manual records. Never retry around a block.
        janLookupPausedUntil = Date.now() + 60 * 60_000;
      }
      return { ...skipped("unavailable"), ...(result || {}) };
    } catch (error) {
      if (error instanceof AccessChallengeError) {
        janLookupPausedUntil = Date.now() + 60 * 60_000;
        return skipped("blocked");
      }
      return skipped("network_error");
    }
  });
  janLookupQueue = lookup.catch(() => skipped("unavailable"));
  return lookup;
}

// Keep the JAN outcome separate from price success/failure.
let janCrawlStats = null;
let janCrawlStatsWrite = Promise.resolve();
async function recordJanCrawlOutcome(product, diagnostic) {
  if (!janCrawlStats) return;
  const state = diagnostic?.state;
  if (state === "acquired") janCrawlStats.acquired++;
  else if (state === "stored") janCrawlStats.stored++;
  else if (state === "not_needed") janCrawlStats.deferred++;
  else if (state === "not_listed") janCrawlStats.notListed++;
  else janCrawlStats.failed++;
  if (state !== "stored" && state !== "not_needed") {
    const entry = { product: String(product.title || product.id || "商品").slice(0, 100),
      url: product.url,
      message: diagnostic?.message || "ローカル版からJAN結果が返りません。更新を確認してください。" };
    janCrawlStats.last = entry;
    if (state !== "acquired") {
      janCrawlStats.issues = [entry, ...janCrawlStats.issues].slice(0, 30);
    }
  }
  const snapshot = { ...janCrawlStats };
  janCrawlStatsWrite = janCrawlStatsWrite.catch(() => {}).then(() => chrome.storage.local.set({ janCrawlStats: snapshot })).catch(() => {});
  await janCrawlStatsWrite;
}

// Only the remote capture owns the temporary tab. Persist the captured
// snapshots afterwards, without keeping the browser tab open during DB work.
async function captureProductForImport(product, forceMissingJan) {
  const tab = await chrome.tabs.create({ url: product.url, active: false });
  if (!tab.id) {
    throw new Error("自動更新用のタブを作成できませんでした。");
  }

  let keepTab = false;
  try {
    const page = await readProductPage(tab.id);
    if (product.auditExpectedId) {
      const observed = globalThis.PricewaveRegistrationAuditPolicy.productId(page.url);
      if (!observed || observed.toUpperCase() !== String(product.auditExpectedId).toUpperCase()) {
        throw new Error("照合対象と取得した商品の管理番号が一致しません。");
      }
    }
    const checkedAt = new Date().toISOString();
    const lookup = await readBuyPageForJan(tab.id, product, false, forceMissingJan);
    return { page, checkedAt, lookup };
  } catch (error) {
    if (error instanceof AccessChallengeError) {
      keepTab = true;
      await keepAccessChallengeTab(tab.id, error);
    }
    throw error;
  } finally {
    if (!keepTab) await chrome.tabs.remove(tab.id).catch(() => {});
  }
}

// The limiter bounds local upload/parse/save work; its waiters still occupy
// their read slots. At most configured reader count + local limit objects can be
// captured/processing at once, even if SQLite is temporarily slow.
function createLocalImportLimiter(limit) {
  let active = 0;
  const waiters = [];
  return async function acquire() {
    if (active < limit) active += 1;
    else await new Promise(resolve => waiters.push(resolve));
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = waiters.shift();
      if (next) next();
      else active -= 1;
    };
  };
}

async function updateOneProduct(product, sessionId = null, forceMissingJan = false, pipeline = null) {
  // The finally above has already closed the tab before this local request.
  const { page, checkedAt, lookup } = await captureProductForImport(product, forceMissingJan);
  const releaseSaveSlot = pipeline ? await pipeline.acquire() : () => {};
  try {
    // A reader can now fetch the next product while this bounded, local-only
    // operation finishes. Do not release a reader until a save slot is reserved.
    pipeline?.onReadFinished?.();
    const buyPageHtml = lookup?.buyPageHtml ?? null;
    const response = await requestLocal("/api/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: page.url, html: page.html, buyPageHtml, janLookupState: lookup?.janLookupState, janLookupHttpStatus: lookup?.httpStatus, checkedAt, sessionId,
        ...(product.auditExpectedId ? { registrationAuditInStockOnly: true } : {}),
      }),
      ...(product.auditExpectedId ? { signal: AbortSignal.timeout(120_000) } : {}),
    });
    if (sessionId) await recordJanCrawlOutcome(product, response?.result?.jan);
    if (product.auditExpectedId) {
      if (response?.result?.skipped === "out_of_stock") return { skipped: "out_of_stock" };
      if (response?.result?.skipped === "excluded_title") return { skipped: "excluded_title", keyword: response.result.keyword };
      if (!Number.isInteger(response?.result?.id)) throw new Error("登録結果を確認できませんでした。");
    }
  } finally {
    releaseSaveSlot();
  }
}

async function processProductsAndCommit(products, requestedParallelTabs, describeProduct, forceMissingJan = false) {
  janCrawlStats = { acquired: 0, stored: 0, deferred: 0, notListed: 0, failed: 0, last: null, issues: [] };
  await chrome.storage.local.set({ janCrawlStats }).catch(() => {});
  const sessionId = crypto.randomUUID();
  const localImportLimit = Math.min(MAX_CONCURRENT_LOCAL_IMPORTS,
    Math.max(MIN_CONCURRENT_LOCAL_IMPORTS, Math.floor(Number(requestedParallelTabs)) || 1));
  const acquireSaveSlot = createLocalImportLimiter(localImportLimit);
  let result = { succeeded: 0, failed: 0 };
  let processingError = null;

  try {
    result = await processProductsInParallel(
      products,
      requestedParallelTabs,
      describeProduct,
      async (product, onReadFinished) => {
        try {
          return await updateOneProduct(product, sessionId, forceMissingJan, { acquire: acquireSaveSlot, onReadFinished });
        } catch (error) {
          await recordJanCrawlOutcome(product, {
            state: "unconfirmed",
            message: `JAN未確認：商品ページの取得・保存に失敗（${String(error?.message || error).slice(0, 200)}）`,
          });
          throw error;
        }
      },
    );
  } catch (error) {
    processingError = error;
    result = {
      succeeded: Number.isInteger(error?.succeeded) ? error.succeeded : 0,
      failed: Number.isInteger(error?.failed) ? error.failed : 0,
    };
  }

  if (result.succeeded > 0) {
    await setStatus({
      succeeded: result.succeeded,
      failed: result.failed,
      message: `保存済み${result.succeeded}件の取込結果を確定しています。`,
    });
    try {
      const { result: commitResult } = await requestLocal("/api/import/commit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId }),
      });
      if (commitResult.count !== result.succeeded) {
        throw new Error(
          `一括保存件数が一致しません（取得${result.succeeded}件、保存${commitResult.count}件）`,
        );
      }
    } catch (error) {
      const commitError =
        error instanceof Error ? error : new Error("データベースへの一括保存に失敗しました。");
      commitError.succeeded = 0;
      commitError.failed = result.failed + result.succeeded;
      throw commitError;
    }
  }

  if (processingError) throw processingError;
  return result;
}

async function processProductsInParallel(
  products,
  requestedParallelTabs,
  describeProduct,
  processor = updateOneProduct,
  intervalMs = UPDATE_INTERVAL_MS,
) {
  const workerCount = Math.min(
    products.length,
    Math.min(100, Math.max(1, Number(requestedParallelTabs) || 1)),
  );
  let nextIndex = 0;
  let completed = 0;
  let succeeded = 0;
  let failed = 0;
  let reading = 0;
  let saving = 0;
  let blockingError = null;
  const pending = new Set();

  // Coalesce status writes so many workers do not contend for Chrome storage
  // or overwrite a newer completed counter with an older snapshot.
  let statusPatch = null;
  let statusWriter = null;
  function flushStatus() {
    if (statusWriter || !statusPatch) return;
    statusWriter = (async () => {
      while (statusPatch) {
        const patch = statusPatch;
        statusPatch = null;
        try { await setStatus(patch); } catch {}
      }
    })().finally(() => {
      statusWriter = null;
      flushStatus();
    });
  }
  function report(message) {
    statusPatch = {
      current: completed, succeeded, failed,
      message: `${message}（読取枠 ${reading}/${workerCount}、保存処理中 ${saving}）`,
    };
    flushStatus();
  }

  const worker = async () => {
    while (!cancelRequested && !blockingError) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= products.length) return;

      const product = products[index];
      const description = describeProduct(product, index, products.length);
      reading += 1;
      report(description);

      // For pipelines, the callback releases the remote reader only after
      // capture closes its tab and reserves a bounded local save slot.
      // Legacy processors never call it and retain their original behavior.
      let resolveReader;
      const readFinished = new Promise(resolve => { resolveReader = resolve; });
      let handedOff = false;
      let finished = false;
      const onReadFinished = () => {
        if (handedOff || finished) return;
        handedOff = true;
        reading -= 1;
        saving += 1;
        report(`${completed}/${products.length}件完了`);
        resolveReader();
      };

      const task = (async () => {
        try {
          await processor(product, onReadFinished);
          succeeded += 1;
        } catch (error) {
          failed += 1;
          if (error instanceof AccessChallengeError && !blockingError) blockingError = error;
        } finally {
          finished = true;
          if (handedOff) saving -= 1;
          else reading -= 1;
          completed += 1;
          report(`${completed}/${products.length}件完了: 成功${succeeded}件、失敗${failed}件`);
          resolveReader();
        }
      })();
      pending.add(task);
      void task.then(() => pending.delete(task));

      // Continue the same remote worker as soon as the tab is closed and the
      // local handoff is accepted, without waiting for database persistence.
      await readFinished;
      if (
        intervalMs > 0 &&
        !cancelRequested &&
        !blockingError &&
        nextIndex < products.length
      ) {
        await sleep(intervalMs);
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  // A stop or access confirmation cannot drop already-captured snapshots.
  // The caller commits only after every local import has actually completed.
  await Promise.all([...pending]);
  while (statusWriter) await statusWriter;
  if (blockingError) {
    blockingError.succeeded = succeeded;
    blockingError.failed = failed;
    throw blockingError;
  }
  if (cancelRequested) {
    const error = new TaskCancelledError("処理を停止しました。");
    error.succeeded = succeeded;
    error.failed = failed;
    throw error;
  }
  return { succeeded, failed };
}

async function runAllProducts(trigger) {
  const startedAt = Date.now();
  let succeeded = 0;
  let failed = 0;

  await setStatus({
    state: "running",
    current: 0,
    total: 0,
    succeeded: 0,
    failed: 0,
    message: "登録商品を読み込んでいます。",
    lastRunAt: startedAt,
  });

  try {
    const { result } = await requestLocal("/api/products");
    const products = Array.isArray(result.products) ? result.products : [];
    const settings = await getSettings();

    if (products.length === 0) {
      if (trigger !== "manual") {
        await chrome.storage.local.set({ lastAutoAttemptDate: localDateKey() });
      }
      await setStatus({
        state: "completed",
        message: "登録商品がないため、更新対象は0件でした。",
        total: 0,
      });
      return;
    }

    await setStatus({ total: products.length, message: `全${products.length}件を更新します。` });

    ({ succeeded, failed } = await processProductsAndCommit(
      products,
      settings.parallelTabs,
      (product, index, total) => `${index + 1}/${total}件目: ${product.title}`,
      trigger === "manual",
    ));

    if (trigger !== "manual") {
      await chrome.storage.local.set({ lastAutoAttemptDate: localDateKey() });
    }
    await chrome.alarms.clear(AUTO_UPDATE_RETRY_ALARM);
    await setStatus({
      state: "completed",
      current: products.length,
      succeeded,
      failed,
      message: `更新完了: 成功${succeeded}件、失敗${failed}件`,
    });
  } catch (error) {
    succeeded = Number.isInteger(error?.succeeded) ? error.succeeded : succeeded;
    failed = Number.isInteger(error?.failed) ? error.failed : failed;
    if (error instanceof AccessChallengeError) {
      if (trigger !== "manual") {
        await chrome.storage.local.set({ lastAutoAttemptDate: localDateKey() });
      }
      await setStatus({ state: "blocked", succeeded, failed, message: error.message });
      return;
    }
    if (error instanceof TaskCancelledError) {
      await setStatus({ state: "cancelled", succeeded, failed, message: error.message });
      return;
    }
    if (trigger !== "manual" && (await getSettings()).autoUpdateEnabled) {
      await chrome.alarms.create(AUTO_UPDATE_RETRY_ALARM, { delayInMinutes: 15 });
    }
    await setStatus({
      state: "error",
      succeeded,
      failed,
      message: error instanceof Error ? error.message : "自動更新に失敗しました。",
    });
  } finally {
    if (trigger !== "manual") {
      await configureAlarm();
    }
  }
}

async function runAutoAdd(sourceUrl, requestedLimit) {
  const limit = normalizeAutoAddLimit(requestedLimit, 1);
  let succeeded = 0;
  let failed = 0;

  await setStatus({
    state: "running",
    current: 0,
    total: 0,
    succeeded: 0,
    failed: 0,
    message: "登録済み商品を確認しています。",
    lastRunAt: Date.now(),
  });

  try {
    const normalizedSourceUrl = normalizeSearchUrl(sourceUrl);
    const { result } = await requestLocal("/api/products");
    const settings = await getSettings();
    const registeredIds = new Set(
      (Array.isArray(result.products) ? result.products : [])
        .map((product) => productIdFromUrl(product.url))
        .filter(Boolean),
    );
    const products = await collectUnregisteredProducts(
      normalizedSourceUrl,
      limit,
      registeredIds,
      settings.parallelTabs,
    );

    if (products.length === 0) {
      await setStatus({
        state: "completed",
        message: "検索結果に未登録の商品がありませんでした。",
        total: 0,
      });
      return;
    }

    await setStatus({
      current: 0,
      total: products.length,
      message: `未登録${products.length}件を追加します。`,
    });

    ({ succeeded, failed } = await processProductsAndCommit(
      products,
      settings.parallelTabs,
      (product, index, total) => `${index + 1}/${total}件目を追加中: ${product.id}`,
    ));

    await setStatus({
      state: "completed",
      current: products.length,
      succeeded,
      failed,
      message: `自動追加完了: 成功${succeeded}件、失敗${failed}件`,
    });
  } catch (error) {
    succeeded = Number.isInteger(error?.succeeded) ? error.succeeded : succeeded;
    failed = Number.isInteger(error?.failed) ? error.failed : failed;
    await setStatus({
      state:
        error instanceof AccessChallengeError
          ? "blocked"
          : error instanceof TaskCancelledError
            ? "cancelled"
            : "error",
      succeeded,
      failed,
      message: error instanceof Error ? error.message : "自動追加に失敗しました。",
    });
  }
}

function startTask(taskFactory) {
  if (currentRun) return false;
  cancelRequested = false;
  currentRun = taskFactory().finally(() => {
    currentRun = null;
  });
  return true;
}

function startRun(trigger) {
  return startTask(() => runAllProducts(trigger));
}

async function runMissedUpdateIfNeeded() {
  const settings = await getSettings();
  if (!settings.autoUpdateEnabled) return;

  const { hour, minute } = parseTime(settings.autoUpdateTime);
  const scheduled = new Date();
  scheduled.setHours(hour, minute, 0, 0);
  const stored = await chrome.storage.local.get("lastAutoAttemptDate");

  if (Date.now() >= scheduled.getTime() && stored.lastAutoAttemptDate !== localDateKey()) {
    startRun("startup");
  }
}

async function initialize() {
  const stored = await chrome.storage.local.get([
    "autoUpdateEnabled",
    "autoUpdateTime",
    "parallelTabs",
    "autoAddSourceUrl",
    "autoAddLimit",
  ]);
  await chrome.storage.local.set({
    autoUpdateEnabled:
      typeof stored.autoUpdateEnabled === "boolean"
        ? stored.autoUpdateEnabled
        : DEFAULT_SETTINGS.autoUpdateEnabled,
    autoUpdateTime:
      typeof stored.autoUpdateTime === "string"
        ? stored.autoUpdateTime
        : DEFAULT_SETTINGS.autoUpdateTime,
    parallelTabs: Number.isInteger(stored.parallelTabs)
      ? Math.min(100, Math.max(1, stored.parallelTabs))
      : DEFAULT_SETTINGS.parallelTabs,
    autoAddSourceUrl:
      typeof stored.autoAddSourceUrl === "string"
        ? stored.autoAddSourceUrl
        : DEFAULT_AUTO_ADD_URL,
    autoAddLimit: normalizeAutoAddLimit(stored.autoAddLimit),
  });

  const status = await getStatus();
  if (status.state === "running") {
    await setStatus({ state: "idle", message: "前回の自動更新は中断されました。" });
  }
  await configureAlarm();
}

chrome.runtime.onInstalled.addListener(() => {
  void initialize();
});

chrome.runtime.onStartup.addListener(() => {
  void initialize().then(runMissedUpdateIfNeeded);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (![AUTO_UPDATE_ALARM, AUTO_UPDATE_RETRY_ALARM].includes(alarm.name)) return;
  void chrome.storage.local.get("lastAutoAttemptDate").then((stored) => {
    if (stored.lastAutoAttemptDate !== localDateKey()) {
      startRun(alarm.name === AUTO_UPDATE_RETRY_ALARM ? "retry" : "alarm");
    }
  });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  void (async () => {
    if (message?.type === "auto:get") {
      const settings = await getSettings();
      const autoAddSettings = await getAutoAddSettings();
      const status = await getStatus();
      const alarm = await chrome.alarms.get(AUTO_UPDATE_ALARM);
      const storedJanStats = await chrome.storage.local.get("janCrawlStats");
      return {
        ok: true,
        settings,
        autoAddSettings,
        status,
        janStats: storedJanStats.janCrawlStats ?? null,
        nextRunAt: alarm?.scheduledTime ?? null,
      };
    }

    if (message?.type === "jan:lookup-current") {
      if (!Number.isInteger(message.tabId)) throw new Error("商品タブを取得できません。");
      const tab = await chrome.tabs.get(message.tabId);
      const expected = new URL(String(message.url || ""));
      const observed = new URL(String(tab.url || ""));
      if (expected.origin !== observed.origin || expected.pathname !== observed.pathname ||
          !/^https:\/\/(?:[a-z0-9-]+\.)*suruga-ya\.jp$/i.test(observed.origin) ||
          !/^\/product\/detail\/[0-9A-Za-z]+\/?$/.test(observed.pathname)) {
        return { ok: false, janLookupState: "wrong_page" };
      }
      return { ok: true, ...await readBuyPageForJan(tab.id, { url: observed.href }, true) };
    }

    if (message?.type === "auto:save") {
      const time = typeof message.time === "string" ? message.time : "09:00";
      const { hour, minute } = parseTime(time);
      const normalizedTime = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
      await chrome.storage.local.set({
        autoUpdateEnabled: Boolean(message.enabled),
        autoUpdateTime: normalizedTime,
        parallelTabs: Math.min(100, Math.max(1, Number(message.parallelTabs) || 1)),
      });
      const scheduledTime = await configureAlarm();
      return { ok: true, nextRunAt: scheduledTime };
    }

    if (message?.type === "auto:run-now") {
      return { ok: startRun("manual") };
    }

    if (message?.type === "auto-add:start") {
      const sourceUrl = normalizeSearchUrl(message.sourceUrl);
      const limit = normalizeAutoAddLimit(message.limit, 1);
      await chrome.storage.local.set({ autoAddSourceUrl: sourceUrl, autoAddLimit: limit });
      return { ok: startTask(() => runAutoAdd(sourceUrl, limit)) };
    }

    if (typeof message?.type === "string" && message.type.startsWith("registration-audit:")) {
      return await globalThis.PricewaveRegistrationAudit.handle(message);
    }

    if (message?.type === "task:cancel") {
      if (!currentRun) return { ok: false, error: "実行中の処理はありません。" };
      cancelRequested = true;
      await setStatus({ message: "現在の商品処理が終わり次第、停止します。" });
      return { ok: true };
    }

    return { ok: false, error: "不明な操作です。" };
  })()
    .then(sendResponse)
    .catch((error) =>
      sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }),
    );
  return true;
});
