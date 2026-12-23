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

  const MAX_STORED_BYTES = 8 * 1024 * 1024;
  const COMPRESS_FROM_BYTES = 512 * 1024;

  async function encodeReport(report) {
    // Preserve the existing storage key and support the old plain JSON format.
    // Compression avoids the 8 MiB raw JSON limit without new permissions.
    const { storageInfo: _previousStorageInfo, ...persisted } = report;
    const json = JSON.stringify(persisted);
    const rawBytes = new TextEncoder().encode(json).length;
    if (rawBytes >= COMPRESS_FROM_BYTES && typeof CompressionStream === "function") {
      const bytes = new Uint8Array(await new Response(new Blob([json]).stream()
        .pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 32768) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
      }
      const data = btoa(binary);
      const packed = { encoding: "gzip-base64", rawBytes, data };
      const storedBytes = JSON.stringify(packed).length;
      if (storedBytes < rawBytes && storedBytes <= MAX_STORED_BYTES) return packed;
    }
    if (rawBytes > MAX_STORED_BYTES) {
      throw new Error("照合データが保存上限に達しました。CSVを保存して範囲を分割してください。");
    }
    return persisted;
  }

  async function decodeReport(stored) {
    if (!stored) return null;
    if (stored.encoding !== "gzip-base64") return stored;
    const bytes = Uint8Array.from(atob(stored.data), c => c.charCodeAt(0));
    const json = await new Response(new Blob([bytes]).stream()
      .pipeThrough(new DecompressionStream("gzip"))).text();
    const report = JSON.parse(json);
    report.storageInfo = {
      encoding: stored.encoding, rawBytes: stored.rawBytes,
      storedBytes: JSON.stringify(stored).length,
    };
    return report;
  }

  function applyTitleExclusions(report) {
    let changed = false;
    for (const item of Object.values(report.records || {})) {
      if (!["missing", "failed"].includes(item.status)) continue;
      const keyword = policy.excludedTitle(item.title);
      if (!keyword) continue;
      item.status = "excluded-title";
      item.error = "商品名による除外: " + keyword;
      changed = true;
    }
    if (changed) report.summary = policy.summarize(report.records);
  }

  async function load() {
    const report = await decodeReport((await chrome.storage.local.get(KEY))[KEY]);
    if (report?.version === 1) applyTitleExclusions(report);
    return report;
  }

  async function save(report) {
    report.updatedAt = new Date().toISOString();
    report.summary = policy.summarize(report.records);
    await chrome.storage.local.set({ [KEY]: await encodeReport(report) });
  }

  async function saveFailure(report) {
    try { await save(report); }
    catch (storageError) {
      const last = await load();
      if (!last) return;
      const message = storageError instanceof Error ? storageError.message : String(storageError);
      if (last.status === "adding" && report.addProgress?.stopReason) {
        last.addProgress = { ...last.addProgress, state: "error", stopReason: "保存失敗: " + message, finishedAt: new Date().toISOString() };
        last.status = report.status;
        last.error = report.error;
      } else {
        last.status = "error";
        last.error = message;
      }
      await save(last).catch(() => {});
    }
  }

  async function registeredIds(requireStockGate = false) {
    // Unique audit-specific endpoint avoids daily-crawl wrappers filtering /api/products.
    const { result } = await requestLocal("/api/products/registration-ids",
      typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? { signal: AbortSignal.timeout(30_000) } : {});
    if (!Array.isArray(result?.ids) || !Number.isInteger(result.count) || result.count !== result.ids.length) {
      throw new Error("全登録商品の管理番号を取得できませんでした。ローカル版を最新版にしてください。");
    }
    if (requireStockGate && result.registrationAuditInStockOnly !== true) {
      throw new Error("ローカル版が在庫除外に未対応です。git pull 後にローカルアプリを再起動してください。");
    }
    return new Set(result.ids.map(id => String(id).toUpperCase()));
  }

  function extractPage(captureLinks = false) {
    const title = document.title || "";
    const bodyText = document.body?.innerText || "";
    const isAccessChallenge = /^(Just a moment|Attention Required|Access Denied|403 Forbidden|429 Too Many Requests)/i.test(title.trim()) ||
      Boolean(document.querySelector("#challenge-running, #cf-challenge-running, form#challenge-form"));
    // Only use normal rendered links in the card. An anchor may be the
    // title itself, wrap the title, or have display:contents with a visible child.
    const visibilityCache = new WeakMap();
    const idCache = new WeakMap();
    const visibleBox = el => {
      if (!el?.getClientRects().length) return false;
      const style = getComputedStyle(el);
      return style.visibility === "visible" && style.display !== "none" && style.opacity !== "0" &&
        (typeof el.checkVisibility !== "function" || el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
    };
    const visible = el => {
      if (!el) return false;
      if (visibilityCache.has(el)) return visibilityCache.get(el);
      let rendered = visibleBox(el);
      if (!rendered) {
        const style = getComputedStyle(el);
        rendered = style.display === "contents" && style.visibility === "visible" && style.opacity !== "0" &&
          [...(el.querySelectorAll?.("*") || [])].some(visibleBox);
      }
      visibilityCache.set(el, rendered);
      return rendered;
    };
    const productLinkId = anchor => {
      if (!anchor || !visible(anchor)) return null;
      if (idCache.has(anchor)) return idCache.get(anchor);
      let id = null;
      try {
        const url = new URL(anchor.href, location.href);
        if (url.protocol === "https:" && ["suruga-ya.jp", "www.suruga-ya.jp"].includes(url.hostname) && !url.username && !url.password && !url.port) {
          id = url.pathname.match(/^\/product\/detail\/([0-9A-Za-z]+)\/?$/u)?.[1] || null;
        }
      } catch {}
      idCache.set(anchor, id);
      return id;
    };
    const uniqueProduct = links => {
      const candidates = [...new Set(links)].filter(a => productLinkId(a));
      return new Set(candidates.map(productLinkId)).size === 1 ? candidates[0] : null;
    };
    const normalizedText = value => String(value || "").normalize("NFKC").replace(/\s+/gu, "").trim();
    const diagnosticHref = anchor => {
      // Report the visible route, not script code, cookies, query values or tokens.
      try {
        const url = new URL(anchor.href, location.href);
        if (!["https:", "http:"].includes(url.protocol)) return url.protocol;
        if (!["suruga-ya.jp", "www.suruga-ya.jp"].includes(url.hostname)) return url.origin;
        return url.origin + url.pathname.slice(0, 200) +
          (url.hash === "#item_detailInfo" ? url.hash : "") +
          (url.search ? "（クエリあり）" : "");
      } catch { return "URL解析不能"; }
    };
    const cards = [...document.querySelectorAll("#search_result .item")].map(item => {
      const titleNode = item.querySelector(".item_detail .title, .title");
      const titleText = visible(titleNode) ? (titleNode.innerText || "").trim() : "";
      const inside = [...item.querySelectorAll("a[href]")];
      const enclosing = titleNode?.closest?.("a[href]") || null;
      // Allow a wrapper only if it belongs to this single product card.
      const inCard = enclosing && (inside.includes(enclosing) ||
        (enclosing.contains?.(item) && enclosing.querySelectorAll?.(".item")?.length === 1));
      const titleLinks = [...new Set([
        ...(inCard ? [enclosing] : []),
        ...(titleNode?.querySelectorAll("a[href]") || []),
      ])];
      const links = [...new Set([...inside, ...(inCard ? [enclosing] : [])])];
      // Prefer an explicit link associated with the rendered title. Only fall
      // back to the card's other links if they identify one unique product.
      const matchingTitle = titleText ? links.filter(a => visible(a) &&
        normalizedText(a.innerText) === normalizedText(titleText)) : [];
      const anchor = uniqueProduct(titleLinks) || uniqueProduct(matchingTitle) || uniqueProduct(links);
      const text = item.innerText || "";
      const date = text.match(/(?:発売予定日|発売日)\s*[:：]?\s*(\d{4}\s*(?:[\/.-]|年)\s*\d{1,2}\s*(?:[\/.-]|月)\s*\d{1,2}\s*日?)/u)?.[1] || null;
      const card = {
        url: anchor?.href || "",
        title: titleText || (anchor && titleLinks.includes(anchor) ? (anchor.innerText || "").trim() : ""),
        releaseDate: date,
        platform: item.querySelector(".background-kishu")?.textContent?.trim() || "",
      };
      if (captureLinks) {
        card.linkDiagnostic = {
          titleTag: titleNode?.tagName || null,
          titleVisible: visible(titleNode),
          visibleLinkCount: links.filter(visible).length,
          titleLinkCount: titleLinks.filter(visible).length,
          links: links.filter(visible).slice(0, 16).map(a => ({
            href: diagnosticHref(a),
            text: String(a.innerText || "").trim().slice(0, 100),
            id: productLinkId(a),
            titleAssociated: titleLinks.includes(a),
          })),
        };
      }
      return card;
    });
    const next = [...document.querySelectorAll("a[href]")].find(a => /次のページ/u.test(a.textContent?.replace(/\s+/gu, "") || ""));
    const hit = document.querySelector(".hit")?.textContent ||
      (document.querySelector("#search_result, .search_option") && !cards.length &&
        /該当する商品が(?:見つかりません|ありません)|該当商品が(?:見つかりません|ありません)|検索条件に一致する商品が(?:見つかりません|ありません)/u.test(bodyText)
        ? "該当件数:0件" : "");
    const headings = Array.from(document.querySelectorAll("h1")).filter(visible).slice(0, 8).map(el => el.innerText || "");
    return { title, bodyText: bodyText.slice(0, 10000), headings, isAccessChallenge, url: location.href, hit, cards, nextUrl: next?.href || null };
  }

  async function readPage(url, captureLinks = false) {
    const tab = await chrome.tabs.create({ url, active: false });
    if (!tab.id) throw new Error("照合用のタブを作成できませんでした。");
    let keepTab = false;
    try {
      await waitForTabComplete(tab.id);
      let page;
      const retryDelays = [500, 1_000, 2_500];
      for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
        assertTaskContinues();
        const [injection] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: extractPage, args: [captureLinks] });
        page = injection?.result;
        if (page?.isAccessChallenge) throw new AccessChallengeError(`検索結果でアクセス確認・制限を検出したため停止しました。判定: ${page.accessChallengeReason || "アクセス確認専用のDOM要素または確認画面のタイトル"}`);
        if (!page) throw new Error("検索結果を読み取れませんでした。");
        const hit = policy.parseHit(page.hit);
        const incomplete = !hit || page.cards?.length !== (hit.total ? hit.last - hit.first + 1 : 0) ||
          page.cards.some(card => !policy.productId(card.url, page.url) || !String(card.title || "").trim());
        if (!incomplete || attempt === retryDelays.length) break;
        // Allow delayed normal DOM rendering without requesting another page.
        await sleep(retryDelays[attempt]);
      }
      return page;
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

  function reconcile(report, registered) {
    for (const item of Object.values(report.records)) {
      if (registered.has(item.id.toUpperCase())) {
        if (item.status !== "added") {
          if (item.status === "excluded-title" || item.status === "excluded-out-of-stock") item.error = null;
          item.status = "registered";
        }
      } else if (item.status === "registered" || item.status === "added") {
        item.status = policy.classify(item, registered, report.today, discovery);
      }
    }
  }

  function pageIssues(part) {
    return part.pageIssues ||= [];
  }

  function pendingPages(part) {
    return pageIssues(part).filter(issue => !issue.resolved);
  }

  function updateCompletion(part) {
    part.done = !part.nextUrl && pendingPages(part).length === 0 &&
      part.expected !== null && (part.scannedRows ?? part.rows) === part.expected && part.rows === part.expected;
  }

  function logIssue(part, url, result, message, advanced = false) {
    const page = policy.pageNumber(url);
    const list = pageIssues(part);
    let entry = list.find(e => e.page === page);
    if (!entry) {
      entry = { page, url, attempts: 0 };
      list.push(entry);
    }
    entry.attempts++;
    entry.updatedAt = new Date().toISOString();
    entry.resolved = false;
    entry.advanced = advanced || Boolean(entry.advanced);
    entry.error = message;
    if (result) {
      entry.first = result.first;
      entry.last = result.last;
      entry.count = result.count;
      entry.expected = result.expected;
      entry.confirmed = result.cards.length;
      entry.confirmedIds = result.cards.map(card => card.id.toUpperCase());
      entry.issues = result.issues;
    }
    return entry;
  }

  function resolveIssue(part, url, count) {
    const entry = pageIssues(part).find(e => e.page === policy.pageNumber(url));
    if (!entry) return;
    entry.resolved = true;
    entry.confirmed = count;
    entry.count ??= count;
    entry.resolvedAt = new Date().toISOString();
  }

  function recordCards(report, part, cards, registered) {
    const seen = new Set(part.seenIds);
    for (const card of cards) {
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
      report.records[key] = { ...card, releaseDate: date, year: date ? Number(date.slice(0, 4)) : part.year, status, source: part.label,
        ...(status === "excluded-title" ? { error: "商品名による除外: " + policy.excludedTitle(card.title) } : {}),
      };
    }
    part.seenIds = [...seen];
  }

  function applyPage(report, part, result, registered, url) {
    const seen = new Set(part.seenIds);
    if (result.cards.length > 0 && result.cards.every(card => seen.has(card.id.toUpperCase()))) {
      // The declared range is valid, but the item list repeats a previous page.
      // Treat it as unverified and continue rather than falsely counting it.
      result = { ...result, cards: [], issues: [...result.issues, { index: null, reason: "別のページなのに全管理番号が重複しています。" }] };
    }
    recordCards(report, part, result.cards, registered);
    part.expected = result.expected;
    part.scannedRows = (part.scannedRows ?? part.rows) + result.count;
    part.rows += result.cards.length;
    part.pages += 1;
    part.nextUrl = result.nextUrl;
    if (part.nextUrl) part.pageSize = result.count;
    if (result.issues.length) {
      logIssue(part, url, result, result.issues[0].reason, true);
      part.failedAttempts = (part.failedAttempts || 0) + 1;
    } else {
      resolveIssue(part, url, result.cards.length);
    }
    part.error = null;
    part.deferred = false;
    updateCompletion(part);
  }

  function recordedPageJobs(report) {
    return report.partitions.flatMap(part => part.skipped ? [] :
      pendingPages(part).filter(issue => issue.advanced).map(issue => ({ part, issue })));
  }

  async function retryRecordedPages(report, registered, limit, jobs) {
    // Only previously recorded gaps, not newly failed pages from this run.
    jobs = jobs.filter(({part, issue}) => !part.skipped && !issue.resolved);
    for (let offset = 0; offset < jobs.length; offset += limit) {
      assertTaskContinues();
      const batch = jobs.slice(offset, offset + limit);
      await setStatus({ message: `登録漏れ照合: 未確認ページ再照合 ${offset + 1}/${jobs.length}` });
      const outcomes = await Promise.allSettled(batch.map(({ issue }) => readPage(issue.url)));
      let stop = null;
      for (let i = 0; i < batch.length; i++) {
        const { part, issue } = batch[i], outcome = outcomes[i];
        try {
          if (outcome.status === "rejected") throw outcome.reason;
          const result = policy.inspectPage({ ...part, expected: issue.expected, scannedRows: issue.first - 1, nextUrl: issue.url }, outcome.value);
          if (result.first !== issue.first || result.last !== issue.last || result.count !== issue.count) {
            throw new Error("再照合時に表示範囲が変わりました。範囲を最初から確認してください。");
          }
          const seen = new Set(part.seenIds);
          const previousIds = new Set(issue.confirmedIds || []);
          if (result.cards.length && result.cards.every(card => seen.has(card.id.toUpperCase())) &&
              !result.cards.some(card => previousIds.has(card.id.toUpperCase()))) {
            throw new Error("別のページなのに全管理番号が重複しています。");
          }
          recordCards(report, part, result.cards, registered);
          // Replace only this page's confirmed count; never count it twice.
          part.rows += result.cards.length - issue.confirmed;
          if (result.issues.length) {
            part.failedAttempts = (part.failedAttempts || 0) + 1;
            logIssue(part, issue.url, result, result.issues[0].reason, true);
          }
          else resolveIssue(part, issue.url, result.cards.length);
          updateCompletion(part);
        } catch (error) {
          part.failedAttempts = (part.failedAttempts || 0) + 1;
          logIssue(part, issue.url, null, error instanceof Error ? error.message : String(error), true);
          if (error instanceof AccessChallengeError || error instanceof TaskCancelledError) {
            stop = stop instanceof AccessChallengeError ? stop : error;
          }
        }
      }
      await save(report);
      if (stop) throw stop;
      if (offset + batch.length < jobs.length) await sleep(BATCH_WAIT_MS);
    }
  }

  async function testFirstUnconfirmed(report) {
    const job = report.partitions.flatMap(part =>
      pendingPages(part).map(issue => ({ part, issue }))
    ).sort((a, b) => (a.part.year ?? 9999) - (b.part.year ?? 9999) || a.issue.page - b.issue.page)
      .find(({ part, issue }) => policy.sameSearch(part.url, issue.url) &&
        policy.pageNumber(issue.url) === issue.page);
    if (!job) return { ok: false, error: "未確認ページが見つかりません。" };
    const { part, issue } = job;
    let response;
    const started = startTask(async () => {
      try {
        const page = await readPage(issue.url, true);
        const previous = new Map((issue.issues || []).filter(i => Number.isInteger(i.index)).map(i => [i.index, i.title]));
        let inspected = null, validationError = null;
        try {
          inspected = policy.inspectPage(issue.advanced
            ? { ...part, expected: issue.expected, scannedRows: issue.first - 1, nextUrl: issue.url }
            : { ...part, nextUrl: issue.url }, page);
          if (issue.advanced && (inspected.first !== issue.first || inspected.last !== issue.last || inspected.count !== issue.count)) {
            throw new Error("再照合時に表示範囲が変化しました。");
          }
        } catch (error) { validationError = error instanceof Error ? error.message : String(error); }
        const relevant = page.cards.flatMap((card, i) => {
          const index = i + 1, id = policy.productId(card.url, page.url);
          return previous.has(index) || !id || !card.title ? [{
            index, previousTitle: previous.get(index), title: card.title || "", id, detail: card.linkDiagnostic || null,
          }] : [];
        });
        response = { ok: true, diagnostics: {
          range: part.label, page: issue.page, hit: page.hit,
          previousConfirmed: issue.confirmed ?? null,
          expected: inspected?.count ?? issue.count ?? null,
          confirmed: inspected && !validationError ? inspected.cards.length : null,
          validationError, products: relevant,
        } };
      } catch (error) {
        response = { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    });
    if (!started) return { ok: false, error: "別の巡回処理が実行中です。" };
    await currentRun;
    return response;
  }

  async function runAudit(report) {
    active = true;
    try {
      const limit = await parallelTabs();
      report.parallelTabs = limit;
      await setStatus({ state: "running", current: 0, total: report.partitions.length, succeeded: 0, failed: 0, message: "登録漏れ照合: 全登録管理番号を取得中" });
      report.status = "scanning";
      report.error = null;
      for (const part of report.partitions) {
        part.scannedRows ??= part.rows;
        pageIssues(part);
        part.deferred = false;
        // Import the previous extension's exact blocked page into the new log.
        if (part.error && part.nextUrl && !part.pageIssues.some(e => e.page === policy.pageNumber(part.nextUrl))) {
          logIssue(part, part.nextUrl, null, part.error);
        }
      }
      await save(report);
      const registered = await registeredIds();
      reconcile(report, registered);
      const oldGaps = recordedPageJobs(report);

      // Continue unread pages before spending time on old gaps.
      // Only structurally invalid pagination holds a range after one retry.
      // Pages with incomplete cards are logged and traversed normally.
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
          if (!part.nextUrl) continue;
          try {
            if (outcome.status === "rejected") throw outcome.reason;
            if (!policy.sameSearch(part.nextUrl, url) || policy.pageNumber(part.nextUrl) !== page) {
              throw new Error("並列取得したページと再開位置が一致しません。");
            }
            applyPage(report, part, policy.inspectPage(part, outcome.value), registered, url);
            retrying.delete(part);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            part.error = `${part.label} / ${page ?? "不明"}ページ目: ${message}`;
            part.failedAttempts = (part.failedAttempts || 0) + 1;
            logIssue(part, url, null, message);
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
        // One durable checkpoint for the batch. Partial cards and their exact
        // page issues persist together; unverified pagination never advances.
        await save(report);
        if (failure) throw failure;
        if (report.partitions.some(p => p.nextUrl && !p.skipped && !held.has(p))) await sleep(BATCH_WAIT_MS);
      }
      await retryRecordedPages(report, registered, limit, oldGaps);
      report.status = report.partitions.every(p => p.done) ? "complete" : "partial";
      const unresolved = report.partitions.reduce((n, p) => n + pendingPages(p).length, 0);
      report.error = unresolved || held.size ? `未確認ページ${unresolved}件、保留範囲${held.size}件。検証できた商品を保存しました。未確認ページ一覧から確認でき、「停止位置から再開」で再照合できます。` : null;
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
    // Addition is independent of whether the scan stopped or completed.
    // Do not lose its last error or pretend that an interrupted scan finished.
    const scanState = report.status === "adding"
      ? report.scanBeforeAdd || { status: "partial", error: null }
      : { status: report.status === "scanning" ? "paused" : report.status, error: report.error };
    report.scanBeforeAdd = scanState;
    const progress = report.addProgress = {
      state: "preparing", requestedLimit: limit, total: null, attempted: 0,
      succeeded: 0, failed: 0, skipped: 0, startedAt: new Date().toISOString(), batch: [],
      lastProduct: null, lastError: null, stopReason: null,
    };
    report.status = "adding";
    report.error = null;
    let statusQueue = Promise.resolve();
    const statusUpdate = patch => {
      statusQueue = statusQueue.then(() => setStatus(patch)).catch(() => {});
      return statusQueue;
    };
    try {
      await statusUpdate({ state: "running", current: 0, total: 0, succeeded: 0, failed: 0, skipped: 0, message: "登録漏れ追加: 最新の管理番号を照合中" });
      await save(report);
      const registered = await registeredIds(true);
      reconcile(report, registered);
      applyTitleExclusions(report);
      const all = Object.values(report.records).filter(item => ["missing", "failed"].includes(item.status))
        .sort((a, b) => Number(a.status === "failed") - Number(b.status === "failed") ||
          (a.year ?? 9999) - (b.year ?? 9999) || a.id.localeCompare(b.id));
      const selected = limit === 0 ? all : all.slice(0, limit);
      const parallel = await parallelTabs();
      report.parallelTabs = parallel;
      progress.total = selected.length;
      progress.state = "running";
      progress.availableAtStart = all.length;
      const announce = () => statusUpdate({
        state: "running", current: progress.attempted, total: selected.length,
        succeeded: progress.succeeded, failed: progress.failed, skipped: progress.skipped,
        message: `登録漏れ追加: ${progress.attempted}/${selected.length}件（成功${progress.succeeded} / 除外${progress.skipped} / 失敗${progress.failed}、最大${parallel}タブ）`,
      });
      await save(report);
      await announce();
      for (let offset = 0; offset < selected.length; offset += parallel) {
        assertTaskContinues();
        const items = selected.slice(offset, offset + parallel);
        progress.batch = items.map(item => item.id);
        await save(report);
        let stopError = null;
        let stopProduct = null;
        // The local import commits independently. Display each actual result
        // as soon as it finishes, while saving a durable batch checkpoint.
        await Promise.allSettled(items.map(async item => {
          try {
            const result = await updateOneProduct({id: item.id, auditExpectedId: item.id, url: "https://www.suruga-ya.jp/product/detail/" + item.id});
            if (result?.skipped === "out_of_stock") {
              item.status = "excluded-out-of-stock";
              item.error = "在庫なしのため追加対象外";
              progress.skipped++;
            } else if (result?.skipped === "excluded_title") {
              item.status = "excluded-title";
              item.error = "商品名による除外: " + String(result.keyword || "");
              progress.skipped++;
            } else {
              item.status = "added";
              item.error = null;
              progress.succeeded++;
            }
          } catch (error) {
            item.status = "failed";
            item.error = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
            progress.failed++;
            progress.lastError = { id: item.id, message: item.error };
            if ((error instanceof AccessChallengeError || error instanceof TaskCancelledError) &&
                !(stopError instanceof AccessChallengeError)) {
              stopError = error;
              stopProduct = item.id;
            }
          } finally {
            progress.attempted++;
            progress.lastProduct = item.id;
            await announce();
          }
        }));
        progress.batch = [];
        if (stopError) progress.stopProduct = stopProduct;
        await save(report);
        if (stopError) throw stopError;
        assertTaskContinues();
        if (offset + items.length < selected.length) await sleep(BATCH_WAIT_MS);
      }
      reconcile(report, await registeredIds());
      progress.state = "completed";
      progress.stopReason = selected.length < all.length
        ? `指定された追加上限${limit}件に達しました。`
        : progress.failed ? "今回の対象をすべて処理しました。失敗分は再試行できます。" : "今回の対象をすべて処理しました。";
      report.status = scanState.status;
      report.error = scanState.error;
      progress.finishedAt = new Date().toISOString();
      await save(report);
      await statusUpdate({ state: "completed", message: `登録漏れ追加完了: 成功${progress.succeeded}件、除外${progress.skipped}件、失敗${progress.failed}件。 ${progress.stopReason}` });
    } catch (error) {
      progress.state = error instanceof AccessChallengeError ? "blocked" : error instanceof TaskCancelledError ? "paused" : "error";
      progress.stopReason = error instanceof Error ? error.message : String(error);
      progress.finishedAt = new Date().toISOString();
      report.status = scanState.status;
      report.error = scanState.error;
      await saveFailure(report);
      await statusUpdate({ state: progress.state === "blocked" ? "blocked" : progress.state === "paused" ? "cancelled" : "error", message: progress.stopReason });
    } finally { active = false; }
  }

  function createReport(config) {
    const today = discovery.localDateKey();
    const partitions = policy.buildPartitions(config, today).map(part => ({
      ...part, expected: null, rows: 0, scannedRows: 0, pages: 0, pageSize: null, seenIds: [], pageIssues: [], nextUrl: part.url,
      done: false, skipped: false, error: null, failedAttempts: 0,
    }));
    return { version: 1, today, createdAt: new Date().toISOString(), config, status: "paused", error: null, partitions, records: {}, summary: policy.summarize({}) };
  }

  async function handle(message) {
    if (message.type === "registration-audit:get") return {
      ok: true, report: await load(), active, busy: Boolean(currentRun),
      taskStatus: typeof getStatus === "function" ? await getStatus() : null,
    };
    if (currentRun) return { ok: false, error: "巡回・自動追加・照合のいずれかが実行中です。" };
    if (message.type === "registration-audit:start") {
      if (message.confirmReplace !== true && await load()) return { ok: false, error: "前回結果を上書きする確認が必要です。" };
      const config = { sources: String(message.sources || ""), fromYear: Number(message.fromYear), toYear: Number(message.toYear), includeUndated: Boolean(message.includeUndated) };
      const report = createReport(config);
      return { ok: startTask(() => runAudit(report)) };
    }
    const report = await load();
    if (!report || report.version !== 1) return { ok: false, error: "先に登録漏れ照合を実行してください。" };
    if (message.type === "registration-audit:test-page") return await testFirstUnconfirmed(report);
    if (["registration-audit:resume", "registration-audit:restart-partition"].includes(message.type) &&
        report.partitions.some(part => policy.includesSoldOut(part.url))) {
      return { ok: false, error: "旧版の照合は品切れも含みます。在庫ありのみ照合するには新規照合を開始してください。既存の結果からの追加は在庫を確認します。" };
    }
    if (message.type === "registration-audit:resume") return { ok: startTask(() => runAudit(report)) };
    if (message.type === "registration-audit:restart-partition") {
      const part = report.partitions.find(p => !p.done && !p.skipped && (p.error || pendingPages(p).length)) || report.partitions.find(p => !p.done && !p.skipped);
      if (!part) return { ok: false, error: "未完了範囲が見つかりません。" };
      Object.assign(part, { expected: null, rows: 0, scannedRows: 0, pages: 0, pageSize: null, seenIds: [], pageIssues: [], nextUrl: part.url, error: null, deferred: false });
      report.status = "paused";
      report.error = null;
      await save(report);
      return { ok: true };
    }
    if (message.type === "registration-audit:skip") {
      const part = report.partitions.find(p => !p.done && !p.skipped && (p.error || pendingPages(p).length));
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

  globalThis.PricewaveRegistrationAudit = { handle, extractPage, encodeReport, decodeReport };
})();
