(() => {
  importScripts("registration-audit-policy.js");
  const policy = globalThis.PricewaveRegistrationAuditPolicy;
  const discovery = globalThis.PricewaveNewProductDiscoveryPolicy;
  const KEY = "registrationAuditReportV1";
  // Keep the regular crawler's batch spacing and effective tab setting.
  // Normal mode still uses the shared safe tab scheduler.
  const BATCH_WAIT_MS = 1000;

  async function parallelTabs() {
    const settings = await getSettings();
    return Math.min(100, Math.max(1, Math.floor(Number(settings.parallelTabs) || 1)));
  }
  let active = false;

  async function load() {
    return (await chrome.storage.local.get(KEY))[KEY] || null;
  }

  async function save(report) {
    report.updatedAt = new Date().toISOString();
    report.summary = policy.summarize(report.records);
    if (new TextEncoder().encode(JSON.stringify(report)).length > 8 * 1024 * 1024) {
      throw new Error("照合データが保存上限に近づきました。CSVに出力し、年範囲や機種を分割してください。");
    }
    await chrome.storage.local.set({ [KEY]: report });
  }

  async function saveFailure(report) {
    try { await save(report); }
    catch (storageError) {
      const last = await load();
      if (!last) return;
      last.status = "error";
      last.error = storageError instanceof Error ? storageError.message : String(storageError);
      await save(last).catch(() => {});
    }
  }

  async function registeredIds() {
    // Unique audit-specific endpoint avoids daily-crawl wrappers filtering /api/products.
    const { result } = await requestLocal("/api/products/registration-ids");
    if (!Array.isArray(result?.ids) || !Number.isInteger(result.count) || result.count !== result.ids.length) {
      throw new Error("全登録商品の管理番号を取得できませんでした。ローカル版を最新版にしてください。");
    }
    return new Set(result.ids.map(id => String(id).toUpperCase()));
  }

  function extractPage() {
    const title = document.title || "";
    const bodyText = document.body?.innerText || "";
    const isAccessChallenge = /^(Just a moment|Attention Required|Access Denied|403 Forbidden|429 Too Many Requests)/i.test(title.trim()) ||
      Boolean(document.querySelector("#challenge-running, #cf-challenge-running, form#challenge-form"));
    // Only use links and titles visible in the normal search result card.
    // A title can be plain text with the product link on its image.
    const visible = el => Boolean(el?.getClientRects().length) &&
      getComputedStyle(el).visibility === "visible" && getComputedStyle(el).display !== "none";
    const productLinkId = anchor => {
      if (!visible(anchor)) return null;
      try {
        const url = new URL(anchor.href, location.href);
        if (url.protocol !== "https:" || !["suruga-ya.jp", "www.suruga-ya.jp"].includes(url.hostname) || url.username || url.password || url.port) return null;
        return url.pathname.match(/^\/product\/detail\/([0-9A-Za-z]+)\/?$/u)?.[1] || null;
      } catch { return null; }
    };
    const cards = [...document.querySelectorAll("#search_result .item")].map(item => {
      const titleNode = item.querySelector(".item_detail .title, .title");
      const preferred = [...(titleNode?.querySelectorAll("a[href]") || [])].find(a => productLinkId(a));
      const links = [...item.querySelectorAll("a[href]")].filter(a => productLinkId(a));
      const unique = new Set(links.map(productLinkId));
      const anchor = preferred || (unique.size === 1 ? links[0] : null);
      const titleText = (preferred?.innerText || (visible(titleNode) ? titleNode.innerText : "") || "").trim();
      const text = item.innerText || "";
      const date = text.match(/(?:発売予定日|発売日)\s*[:：]?\s*(\d{4}\s*(?:[\/.-]|年)\s*\d{1,2}\s*(?:[\/.-]|月)\s*\d{1,2}\s*日?)/u)?.[1] || null;
      return {
        url: anchor?.href || "",
        title: titleText,
        releaseDate: date,
        platform: item.querySelector(".background-kishu")?.textContent?.trim() || "",
      };
    });
    const next = [...document.querySelectorAll("a[href]")].find(a => /次のページ/u.test(a.textContent?.replace(/\s+/gu, "") || ""));
    const hit = document.querySelector(".hit")?.textContent ||
      (document.querySelector("#search_result, .search_option") && !cards.length &&
        /該当する商品が(?:見つかりません|ありません)|該当商品が(?:見つかりません|ありません)|検索条件に一致する商品が(?:見つかりません|ありません)/u.test(bodyText)
        ? "該当件数:0件" : "");
    return { title, bodyText: bodyText.slice(0, 10000), isAccessChallenge, url: location.href, hit, cards, nextUrl: next?.href || null };
  }

  async function readPage(url) {
    const tab = await chrome.tabs.create({ url, active: false });
    if (!tab.id) throw new Error("照合用のタブを作成できませんでした。");
    try {
      await waitForTabComplete(tab.id);
      await sleep(2500);
      let page;
      for (let attempt = 0; attempt < 2; attempt++) {
        assertTaskContinues();
        const [injection] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: extractPage });
        page = injection?.result;
        if (!page || page.isAccessChallenge) throw new AccessChallengeError("検索結果でアクセス確認・制限を検出したか、読み取り結果が返らなかったため停止しました。");
        const hit = policy.parseHit(page.hit);
        const incomplete = !hit || page.cards?.length !== (hit.total ? hit.last - hit.first + 1 : 0) ||
          page.cards.some(card => !policy.productId(card.url, page.url) || !String(card.title || "").trim());
        if (!incomplete || attempt === 1) break;
        // Allow delayed normal DOM rendering without requesting another page.
        await sleep(1500);
      }
      return page;
    } finally {
      await chrome.tabs.remove(tab.id).catch(() => {});
    }
  }

  function reconcile(report, registered) {
    for (const item of Object.values(report.records)) {
      if (registered.has(item.id.toUpperCase())) {
        if (item.status !== "added") item.status = "registered";
      } else if (item.status === "registered" || item.status === "added") {
        item.status = policy.classify(item, registered, report.today, discovery);
      }
    }
  }

  function applyPage(report, part, result, registered) {
    const seen = new Set(part.seenIds);
    if (result.count > 0 && result.cards.every(card => seen.has(card.id.toUpperCase()))) {
      throw new Error("別のページなのに全管理番号が重複しています。検索結果を再確認してください。");
    }
    for (const card of result.cards) {
      const key = card.id.toUpperCase();
      seen.add(key);
      const date = discovery.normalizeReleaseDate(card.releaseDate);
      if (Object.hasOwn(report.records, key)) {
        const old = report.records[key];
        if (!old.releaseDate && date) old.releaseDate = date;
        if (!old.year && (date || part.year)) old.year = date ? Number(date.slice(0, 4)) : part.year;
        if (!old.platform && card.platform) old.platform = card.platform;
        if (old.status === "missing" && date && date > report.today) old.status = "excluded-future";
        continue;
      }
      const status = policy.classify(card, registered, report.today, discovery);
      report.records[key] = { ...card, releaseDate: date, year: date ? Number(date.slice(0, 4)) : part.year, status, source: part.label };
    }
    part.seenIds = [...seen];
    part.expected = result.expected;
    part.rows += result.count;
    part.pages += 1;
    part.nextUrl = result.nextUrl;
    part.done = !part.nextUrl;
    if (!part.done) part.pageSize = result.count;
    part.error = null;
    part.deferred = false;
    if (part.done && part.rows !== part.expected) throw new Error("集計件数と読取件数が一致しません。");
  }

  async function runAudit(report) {
    active = true;
    try {
      const limit = await parallelTabs();
      report.parallelTabs = limit;
      await setStatus({ state: "running", current: 0, total: report.partitions.length, succeeded: 0, failed: 0, message: "登録漏れ照合: 全登録管理番号を取得中" });
      report.status = "scanning";
      report.error = null;
      for (const part of report.partitions) part.deferred = false;
      await save(report);
      const registered = await registeredIds();
      reconcile(report, registered);

      // Failed pages get one fresh attempt during this run. If it still fails,
      // keep its exact checkpoint and continue with independent ranges.
      const held = new Set();
      const retrying = new Set();
      while (true) {
        const jobs = policy.planBatch(report.partitions.filter(p => !held.has(p)), limit, retrying);
        if (!jobs.length) break;
        assertTaskContinues();
        await setStatus({
          current: report.partitions.filter(p => p.done || p.skipped).length,
          message: `登録漏れ照合: ${jobs[0].part.label} / ${jobs[0].page}ページ目から ${jobs.length}タブ（上限${limit}）`,
        });
        // Network results can arrive in any order, but each partition is
        // validated and applied only in contiguous page order.
        const results = await Promise.allSettled(jobs.map(job => readPage(job.url)));
        const failedParts = new Set();
        // Never issue a new batch after an access check, even if the
        // corresponding speculative page could otherwise be discarded.
        let failure = results.find(r => r.status === "rejected" && r.reason instanceof AccessChallengeError)?.reason ||
          results.find(r => r.status === "rejected" && r.reason instanceof TaskCancelledError)?.reason || null;
        for (let i = 0; i < jobs.length; i++) {
          const { part, url, page } = jobs[i];
          if (failedParts.has(part)) continue;
          const outcome = results[i];
          // A previous validated page may have been the last page; discard
          // speculative excess requests rather than writing duplicate rows.
          if (part.done) continue;
          try {
            if (outcome.status === "rejected") throw outcome.reason;
            if (!policy.sameSearch(part.nextUrl, url) || policy.pageNumber(part.nextUrl) !== page) {
              throw new Error("並列取得したページと再開位置が一致しません。");
            }
            applyPage(report, part, policy.validatePage(part, outcome.value), registered);
            retrying.delete(part);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            part.error = `${part.label} / ${page ?? "不明"}ページ目: ${message}`;
            part.failedAttempts = (part.failedAttempts || 0) + 1;
            failedParts.add(part);
            if (error instanceof AccessChallengeError || error instanceof TaskCancelledError) {
              failure = failure instanceof AccessChallengeError ? failure : error;
            } else if (retrying.has(part)) {
              held.add(part);
              part.deferred = true;
              retrying.delete(part);
            } else {
              retrying.add(part);
            }
          }
        }
        // One durable checkpoint for the completed batch; never advance past
        // a failed/missing page in its range. Successful independent ranges persist.
        await save(report);
        if (failure) throw failure;
        if (report.partitions.some(p => !p.done && !p.skipped && !held.has(p))) await sleep(BATCH_WAIT_MS);
      }
      report.status = report.partitions.every(p => p.done) ? "complete" : "partial";
      report.error = held.size ? `${held.size}範囲を再試行後も確認できなかったため保留しました。確認済みの結果は保存されています。「停止位置から再開」で保留範囲を再試行できます。` : null;
      await save(report);
      await setStatus({ state: "completed", current: report.partitions.filter(p => p.done).length, total: report.partitions.length, message: `登録漏れ照合: ${report.status === "complete" ? "完了" : "一部未確認"} / 未登録${report.summary.missing}件` });
    } catch (error) {
      report.status = error instanceof TaskCancelledError ? "paused" : error instanceof AccessChallengeError ? "blocked" : "error";
      report.error = error instanceof Error ? error.message : String(error);
      await saveFailure(report);
      await setStatus({ state: report.status === "blocked" ? "blocked" : report.status === "paused" ? "cancelled" : "error", message: report.error });
    } finally { active = false; }
  }

  async function addMissing(report, limit) {
    active = true;
    const scanStatus = report.partitions.every(p => p.done) ? "complete" : "partial";
    try {
      await setStatus({ state: "running", current: 0, total: 0, succeeded: 0, failed: 0, message: "登録漏れ追加: 最新の管理番号を照合中" });
      const registered = await registeredIds();
      reconcile(report, registered);
      const all = Object.values(report.records).filter(item => ["missing", "failed"].includes(item.status))
        .sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999) || a.id.localeCompare(b.id));
      const selected = limit === 0 ? all : all.slice(0, limit);
      report.status = "adding";
      report.error = null;
      const parallel = await parallelTabs();
      report.parallelTabs = parallel;
      await save(report);
      let succeeded = 0, failed = 0;
      await setStatus({ total: selected.length });
      for (let offset = 0; offset < selected.length; offset += parallel) {
        assertTaskContinues();
        const items = selected.slice(offset, offset + parallel);
        // Each API import commits independently. Avoid concurrent mutation of
        // the saved report; apply outcomes together after all tabs finish.
        const outcomes = await Promise.allSettled(items.map(item =>
          updateOneProduct({ id: item.id, auditExpectedId: item.id, url: "https://www.suruga-ya.jp/product/detail/" + item.id })
        ));
        let stopError = null;
        for (let i = 0; i < items.length; i++) {
          const item = items[i], outcome = outcomes[i];
          if (outcome.status === "fulfilled") {
            item.status = "added";
            item.error = null;
            succeeded++;
          } else {
            const error = outcome.reason;
            item.status = "failed";
            item.error = error instanceof Error ? error.message : String(error);
            failed++;
            if (error instanceof AccessChallengeError || error instanceof TaskCancelledError) stopError = error;
          }
        }
        await save(report);
        await setStatus({ current: succeeded + failed, succeeded, failed, message: `登録漏れ追加: 成功${succeeded}件 / 失敗${failed}件（最大${parallel}タブ）` });
        if (stopError) throw stopError;
        if (offset + items.length < selected.length) await sleep(BATCH_WAIT_MS);
      }
      reconcile(report, await registeredIds());
      report.status = scanStatus;
      await save(report);
      await setStatus({ state: "completed", message: `登録漏れ追加完了: 成功${succeeded}件、失敗${failed}件` });
    } catch (error) {
      report.status = scanStatus;
      report.error = error instanceof Error ? error.message : String(error);
      await saveFailure(report);
      await setStatus({ state: error instanceof AccessChallengeError ? "blocked" : error instanceof TaskCancelledError ? "cancelled" : "error", message: report.error });
    } finally { active = false; }
  }

  function createReport(config) {
    const today = discovery.localDateKey();
    const partitions = policy.buildPartitions(config, today).map(part => ({
      ...part, expected: null, rows: 0, pages: 0, pageSize: null, seenIds: [], nextUrl: part.url,
      done: false, skipped: false, error: null, failedAttempts: 0,
    }));
    return { version: 1, today, createdAt: new Date().toISOString(), config, status: "paused", error: null, partitions, records: {}, summary: policy.summarize({}) };
  }

  async function handle(message) {
    if (message.type === "registration-audit:get") return { ok: true, report: await load(), active, busy: Boolean(currentRun) };
    if (currentRun) return { ok: false, error: "巡回・自動追加・照合のいずれかが実行中です。" };
    if (message.type === "registration-audit:start") {
      if (message.confirmReplace !== true && await load()) return { ok: false, error: "前回結果を上書きする確認が必要です。" };
      const config = { sources: String(message.sources || ""), fromYear: Number(message.fromYear), toYear: Number(message.toYear), includeUndated: Boolean(message.includeUndated) };
      const report = createReport(config);
      return { ok: startTask(() => runAudit(report)) };
    }
    const report = await load();
    if (!report || report.version !== 1) return { ok: false, error: "先に登録漏れ照合を実行してください。" };
    if (message.type === "registration-audit:resume") return { ok: startTask(() => runAudit(report)) };
    if (message.type === "registration-audit:restart-partition") {
      const part = report.partitions.find(p => !p.done && !p.skipped && p.error) || report.partitions.find(p => !p.done && !p.skipped);
      if (!part) return { ok: false, error: "未完了範囲が見つかりません。" };
      Object.assign(part, { expected: null, rows: 0, pages: 0, pageSize: null, seenIds: [], nextUrl: part.url, error: null, deferred: false });
      report.status = "paused";
      report.error = null;
      await save(report);
      return { ok: true };
    }
    if (message.type === "registration-audit:skip") {
      const part = report.partitions.find(p => !p.done && !p.skipped && p.error);
      if (!part) return { ok: false, error: "エラーのある未完了範囲が見つかりません。" };
      part.skipped = true;
      report.status = "partial";
      await save(report);
      return { ok: true };
    }
    if (message.type === "registration-audit:add") {
      const limit = Number(message.limit);
      if (!Number.isInteger(limit) || limit < 0) return { ok: false, error: "追加件数は0以上の整数を指定してください。" };
      return { ok: startTask(() => addMissing(report, limit)) };
    }
    return { ok: false, error: "不明な照合操作です。" };
  }

  globalThis.PricewaveRegistrationAudit = { handle, extractPage };
})();
