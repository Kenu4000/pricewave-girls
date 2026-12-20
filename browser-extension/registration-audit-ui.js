(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const policy = globalThis.PricewaveRegistrationAuditPolicy;
  let report = null, busy = false, active = false, currentPage = 1, initialized = false, sending = false;
  let taskStatus = null, refreshSeq = 0, refreshTimer = null;
  const PAGE_SIZE = 100;
  const labels = { registered: "登録済み", missing: "未登録", "excluded-condition": "状態違い（除外）", "excluded-future": "発売前（除外）", "excluded-out-of-stock": "在庫なし（除外）", "excluded-title": "商品名（除外）", failed: "追加失敗", added: "追加済み" };
  const stateLabels = { scanning: "照合中", adding: "追加中", complete: "完了", partial: "一部未確認", paused: "停止中", blocked: "アクセス確認で停止", error: "エラーで停止" };

  async function send(type, extra = {}) {
    return chrome.runtime.sendMessage({ type: "registration-audit:" + type, ...extra });
  }

  function tr(values) {
    const row = document.createElement("tr");
    for (const value of values) { const cell = document.createElement("td"); cell.textContent = value ?? "—"; row.append(cell); }
    return row;
  }

  function matches(item, filter) {
    return filter === "all" || (filter === "excluded" ? item.status.startsWith("excluded-") : item.status === filter);
  }

  function renderRows() {
    const items = Object.values(report?.records || {}).filter(x => matches(x, $("filter").value))
      .sort((a,b) => (a.year ?? 9999) - (b.year ?? 9999) || a.id.localeCompare(b.id));
    const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
    currentPage = Math.min(currentPage, pages);
    const fragment = document.createDocumentFragment();
    for (const item of items.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE)) {
      fragment.append(tr([item.id, item.title, item.releaseDate || item.year, item.platform, labels[item.status] || item.status, item.error || item.source]));
    }
    if (!items.length) fragment.append(tr(["—", "該当なし", "—", "—", "—", "—"]));
    $("records").replaceChildren(fragment);
    $("page-number").textContent = `${currentPage} / ${pages}（${items.length.toLocaleString("ja-JP")}件）`;
    $("prev").disabled = currentPage <= 1;
    $("next").disabled = currentPage >= pages;
  }

  function allPageIssues() {
    return (report?.partitions || []).flatMap(part =>
      (part.pageIssues || []).map(issue => ({ part, issue }))
    ).sort((a, b) => Number(a.issue.resolved) - Number(b.issue.resolved) ||
      (a.part.year ?? 9999) - (b.part.year ?? 9999) || a.issue.page - b.issue.page);
  }

  function renderPageIssues() {
    const rows = allPageIssues();
    const pending = rows.filter(({ issue }) => !issue.resolved).length;
    $("issue-count").textContent = `未確認 ${pending.toLocaleString("ja-JP")}ページ / 解消済み ${(rows.length - pending).toLocaleString("ja-JP")}ページ`;
    const fragment = document.createDocumentFragment();
    for (const { part, issue } of rows) {
      const row = tr([part.label, `${issue.page}ページ目`, issue.count == null ? "—" : `${issue.confirmed ?? 0}/${issue.count}`, issue.resolved ? "解消済み" : issue.advanced ? "一部未確認・続行" : "未確認・範囲保留", issue.attempts ?? 1, ""]);
      if (policy.sameSearch(part.url, issue.url) && policy.pageNumber(issue.url) === issue.page) {
        const link = document.createElement("a");
        link.href = issue.url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = `${issue.page}ページ目を開く`;
        row.children[1].replaceChildren(link);
      }
      const detail = [issue.error, ...(issue.issues || []).map(i =>
        `${i.index ? `${i.index}件目: ` : ""}${i.title || ""}${i.id ? `（${i.id}）` : ""} ${i.reason}`)].filter(Boolean);
      row.lastElementChild.textContent = [...new Set(detail)].join("\n");
      row.lastElementChild.className = "issue-detail";
      fragment.append(row);
    }
    if (!rows.length) fragment.append(tr(["—", "未確認ページなし", "—", "—", "—", "—"]));
    $("page-issues").replaceChildren(fragment);
  }

  function renderAddProgress() {
    const add = report?.addProgress;
    if (!add) {
      $("add-progress").textContent = "";
      $("add-reason").textContent = "";
      return;
    }
    const adding = report.status === "adding" && active;
    const live = adding && taskStatus?.state === "running" && taskStatus.message?.startsWith("登録漏れ追加:") && taskStatus.updatedAt >= Date.parse(add.startedAt);
    const state = !adding && ["preparing", "running"].includes(add.state) ? "中断（再開可能）"
      : ({ preparing: "準備中", running: "追加中", completed: "処理終了", blocked: "アクセス確認で停止", paused: "停止", error: "エラーで停止" })[add.state] || add.state;
    const current = live ? taskStatus.current : add.attempted;
    const succeeded = live ? taskStatus.succeeded : add.succeeded;
    const failed = live ? taskStatus.failed : add.failed;
    const skipped = (live ? taskStatus.skipped : add.skipped) ?? 0;
    const total = add.total;
    const lastUpdate = live ? taskStatus.updatedAt : report.updatedAt;
    const pending = total == null ? "" : `　未処理 ${Math.max(0, total - current).toLocaleString("ja-JP")}件`;
    $("add-progress").textContent = `追加: ${state}　${current.toLocaleString("ja-JP")}/${total == null ? "確認中" : total.toLocaleString("ja-JP")}件　成功 ${succeeded.toLocaleString("ja-JP")}件　除外 ${skipped.toLocaleString("ja-JP")}件　失敗 ${failed.toLocaleString("ja-JP")}件` + pending + (lastUpdate ? `　更新: ${new Date(lastUpdate).toLocaleTimeString("ja-JP")}` : "");
    $("add-reason").textContent = [adding && add.batch?.length ? `処理中の管理番号: ${add.batch.join(", ")}` : "", add.stopReason, add.stopProduct ? `停止した管理番号: ${add.stopProduct}` : "", add.lastError ? `直近の失敗: ${add.lastError.id} — ${add.lastError.message}` : "", !adding && !add.stopReason ? "処理が中断されました。DBと再照合して残りを追加できます。" : ""].filter(Boolean).join("　");
  }

  function render() {
    $("start").disabled = busy || sending;
    $("stop").disabled = !active || sending;
    const legacy = report?.partitions.some(p => policy.includesSoldOut(p.url));
    $("resume").disabled = legacy || busy || sending || !report || !report.partitions.some(p => !p.done && !p.skipped);
    $("restart-partition").hidden = !report?.partitions.some(p => !p.done && !p.skipped && (p.error || (p.pageIssues || []).some(i => !i.resolved)));
    $("skip").hidden = $("restart-partition").hidden;
    $("restart-partition").disabled = legacy || busy || sending;
    $("skip").disabled = busy || sending;
    const summary = report?.summary || policy.summarize({});
    $("add").disabled = busy || sending || !report || !(summary.missing + summary.failed);
    $("csv").disabled = !report;
    $("diagnostics").disabled = !report;
    $("test-page").disabled = busy || sending || !allPageIssues().some(({issue}) => !issue.resolved);
    const counts = [["確認済み管理番号", summary.total], ["登録済み", summary.registered], ["未登録", summary.missing], ["除外", summary.excluded], ["追加失敗", summary.failed], ["追加済み", summary.added]];
    $("summary").replaceChildren(...counts.map(([name,value]) => {
      const box = document.createElement("div"); box.className = "count";
      const strong = document.createElement("strong"); strong.textContent = value.toLocaleString("ja-JP");
      const label = document.createElement("span"); label.textContent = name;
      box.append(strong,label); return box;
    }));
    if (report) {
      const parts = report.partitions;
      const current = parts.find(p => p.nextUrl && !p.done && !p.skipped && !p.deferred);
      const pending = parts.reduce((n,p) => n+(p.pageIssues || []).filter(i=>!i.resolved).length,0);
      const deferred = parts.filter(p => p.deferred && !p.done && !p.skipped).length;
      const done = parts.filter(p => p.done).length;
      const scanStatus = report.status === "adding" ? report.scanBeforeAdd?.status || "partial" : report.status;
      const status = !active && scanStatus === "scanning" ? "中断（再開可能）" : stateLabels[scanStatus] || scanStatus;
      $("progress").textContent = `照合: ${status}　最大${report.parallelTabs ?? 1}タブ　確認完了 ${done}/${parts.length}範囲　延べ${parts.reduce((n,p)=>n+p.rows,0).toLocaleString("ja-JP")}件・${parts.reduce((n,p)=>n+p.pages,0)}ページ` + (pending ? `　未確認 ${pending}ページ` : "") + (deferred ? `　保留 ${deferred}範囲` : "") + (current ? `　次: ${current.label} ${current.pages+1}ページ目` : "");
      $("notice").textContent = [(report.status === "adding" ? report.scanBeforeAdd?.error : report.error) || (busy && !active ? "別の巡回処理が実行中です。" : ""), legacy ? "旧版の照合は品切れも含みます。CSV保存後、新規照合で在庫ありのみ確認できます。既存結果から追加する場合も在庫を確認します。" : ""].filter(Boolean).join("　");
      $("partitions").replaceChildren(...parts.map(p => tr([p.label, p.expected, p.rows, p.seenIds.length, p.pages, p.done ? "完了" : p.skipped ? "スキップ（未確認）" : p.deferred ? "保留（未確認）: " + p.error : (p.pageIssues || []).some(i=>!i.resolved) ? `${p.nextUrl ? "照合中・" : "最終ページ到達・"}未確認${p.pageIssues.filter(i=>!i.resolved).length}ページ` : p.error || "未完了"])));
    } else {
      $("progress").textContent = "照合結果はまだありません。";
      $("notice").textContent = busy ? "別の巡回処理が実行中です。" : "";
      $("partitions").replaceChildren();
    }
    renderAddProgress();
    renderRows();
    renderPageIssues();
  }

  async function refresh() {
    const seq = ++refreshSeq;
    try {
      const result = await send("get");
      if (seq !== refreshSeq) return;
      if (!result?.ok) throw new Error(result?.error || "照合状態を取得できません。");
      const wasInitialized = initialized;
      report = result.report; active = result.active; busy = result.busy; taskStatus = result.taskStatus;
      if (!wasInitialized && report?.config) {
        $("sources").value = report.config.sources;
        $("from-year").value = report.config.fromYear;
        $("to-year").value = report.config.toYear;
        $("undated").checked = report.config.includeUndated;
        $("preset").value = "custom";
      }
      initialized = true;
      render();
    } catch (e) { if (seq === refreshSeq) $("notice").textContent = e.message || String(e); }
  }

  async function action(type, extra = {}) {
    if (sending) return;
    sending = true; render();
    let errorMessage = "";
    try {
      const result = type === "stop" ? await chrome.runtime.sendMessage({ type: "task:cancel" }) : await send(type, extra);
      if (!result?.ok) throw new Error(result?.error || "処理を開始できませんでした。");
      await refresh();
    } catch (e) { errorMessage = e.message || String(e); }
    finally { sending = false; render(); if (errorMessage) $("notice").textContent = errorMessage; }
  }

  function csvCell(value) {
    let s = String(value ?? "");
    // Spreadsheet formula injection protection for untrusted product titles.
    if (/^[\s]*[=+\-@\t\r]/u.test(s)) s = "'" + s;
    return '"' + s.replaceAll('"', '""') + '"';
  }

  async function copyPageTest() {
    const field = $("page-test-text");
    if (!field.value) return;
    try {
      await navigator.clipboard.writeText(field.value);
      $("page-test-copy-status").textContent = "コピーしました。チャットへ貼り付けてください。";
    } catch {
      field.focus();
      field.select();
      $("page-test-copy-status").textContent = "Ctrl+Cでコピーしてください。";
    }
  }

  $("test-page").addEventListener("click", async () => {
    if (busy || sending) return;
    sending = true;
    render();
    $("page-test-status").textContent = "先頭の未確認ページを1枚だけ確認中…";
    $("page-test-copy-status").textContent = "";
    $("page-test-text").hidden = true;
    $("page-test-copy").hidden = true;
    try {
      const result = await send("test-page");
      if (!result?.ok) throw new Error(result?.error || "テストに失敗しました。");
      const d = result.diagnostics;
      $("page-test-status").textContent = `${d.range} / ${d.page}ページ目: ${d.validationError || `確認できた商品 ${d.confirmed}/${d.expected}件（前回 ${d.previousConfirmed ?? "不明"}件）`}`;
      const field = $("page-test-text");
      field.value = JSON.stringify({ extension: chrome.runtime.getManifest().version, ...d }, null, 2);
      field.hidden = false;
      $("page-test-copy").hidden = false;
      await copyPageTest();
    } catch (error) {
      $("page-test-status").textContent = error.message || String(error);
    } finally {
      sending = false;
      await refresh();
    }
  });
  $("page-test-copy").addEventListener("click", copyPageTest);

  $("diagnostics").addEventListener("click", async () => {
    if (!report) return;
    // No cookies, page HTML, product records or search terms.
    const diagnostics = {
      extension: chrome.runtime.getManifest().version,
      updatedAt: report.updatedAt,
      status: report.status,
      active, busy,
      parallelTabs: report.parallelTabs,
      error: report.error,
      config: { fromYear: report.config?.fromYear, toYear: report.config?.toYear, includeUndated: report.config?.includeUndated },
      summary: report.summary,
      storageInfo: report.storageInfo,
      addition: report.addProgress ? {
        ...report.addProgress, batch: report.addProgress.batch?.length,
        lastProduct: undefined, stopProduct: undefined,
        lastError: report.addProgress.lastError?.message,
      } : null,
      taskStatus: taskStatus ? { state: taskStatus.state, current: taskStatus.current, total: taskStatus.total, updatedAt: taskStatus.updatedAt } : null,
      partitions: report.partitions.map(p => ({
        range: p.label, expected: p.expected, rows: p.rows, scannedRows: p.scannedRows ?? p.rows, pages: p.pages,
        nextPage: policy.pageNumber(p.nextUrl), done: p.done, skipped: p.skipped,
        deferred: Boolean(p.deferred), failedAttempts: p.failedAttempts || 0, error: p.error,
        pageIssues: (p.pageIssues || []).map(i => ({ page: i.page, count: i.count, confirmed: i.confirmed, resolved: i.resolved, advanced: i.advanced, attempts: i.attempts, error: i.error, positions: (i.issues || []).map(x => ({ index: x.index, reason: x.reason })) })),
      })),
    };
    const value = JSON.stringify(diagnostics, null, 2);
    const field = $("diagnostic-text");
    try {
      await navigator.clipboard.writeText(value);
      $("diagnostic-status").textContent = "診断情報をコピーしました。チャットに貼り付けられます。";
      field.hidden = true;
    } catch {
      field.value = value;
      field.hidden = false;
      field.focus();
      field.select();
      $("diagnostic-status").textContent = "診断情報を選択しました。Ctrl+C でコピーしてください。";
    }
  });

  $("csv").addEventListener("click", () => {
    if (!report) return;
    const rows = [
      ["管理番号", "商品名", "発売日", "発売年", "機種", "状態", "照合範囲", "追加失敗理由"],
      ...Object.values(report.records).map(item => [item.id, item.title, item.releaseDate, item.year, item.platform, labels[item.status], item.source, item.error]),
      [],
      ["照合範囲", "検索URL", "予定件数", "確認件数", "個別管理番号", "ページ", "完了", "エラー"],
      ...report.partitions.map(p => [p.label,p.url,p.expected,p.rows,p.seenIds.length,p.pages,p.done ? "完了" : p.skipped ? "スキップ" : p.deferred ? "保留" : "未完了",p.error]),
      [],
      ["未確認ページ・履歴", "ページ番号", "検索URL", "予定件数", "確認件数", "状態", "試行回数", "一覧内位置", "表示タイトル", "管理番号", "エラー"],
      ...allPageIssues().flatMap(({part, issue}) => (issue.issues?.length ? issue.issues : [{}]).map(i => [part.label,issue.page,issue.url,issue.count,issue.confirmed,issue.resolved ? "解消済み" : issue.advanced ? "一部未確認" : "保留",issue.attempts,i.index,i.title,i.id,i.reason || issue.error])),
    ];
    const blob = new Blob(["\uFEFF" + rows.map(row => row.map(csvCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a"); link.href = url; link.download = "registration-audit-" + report.today + ".csv"; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  $("sources").value = policy.DEFAULT_SOURCE;
  const year = new Date().getFullYear();
  $("to-year").value = year; $("to-year").max = year; $("from-year").max = year;
  $("preset").addEventListener("change", () => {
    if ($("preset").value === "custom") return;
    const url = new URL(policy.DEFAULT_SOURCE); url.searchParams.set("category", $("preset").value); $("sources").value = url.toString();
  });
  $("sources").addEventListener("input", () => { $("preset").value = "custom"; });
  $("audit-form").addEventListener("submit", event => {
    event.preventDefault();
    if (report && !confirm("前回の照合結果を上書きします。必要な場合はCSVを保存してください。")) return;
    action("start", { sources: $("sources").value, fromYear: Number($("from-year").value), toYear: Number($("to-year").value), includeUndated: $("undated").checked, confirmReplace: Boolean(report) });
  });
  $("resume").addEventListener("click", () => action("resume"));
  $("stop").addEventListener("click", () => action("stop"));
  $("restart-partition").addEventListener("click", () => { if (confirm("未完了範囲のページを最初から確認します。既に確認した管理番号は保持します。")) action("restart-partition"); });
  $("skip").addEventListener("click", () => { if (confirm("この範囲は未確認として記録します。")) action("skip"); });
  $("add").addEventListener("click", () => {
    const limit = Number($("add-limit").value);
    if (!Number.isInteger(limit) || limit < 0) { $("notice").textContent = "追加件数は0以上の整数を指定してください。"; return; }
    const available = (report?.summary?.missing || 0) + (report?.summary?.failed || 0);
    const count = limit === 0 ? available : Math.min(limit, available);
    if (confirm(`未登録・追加失敗の商品を${count.toLocaleString("ja-JP")}件まで取得します。DBと再照合後に開始しますか？`)) action("add", { limit });
  });
  $("filter").addEventListener("change", () => { currentPage = 1; renderRows(); });
  $("prev").addEventListener("click", () => { currentPage--; renderRows(); });
  $("next").addEventListener("click", () => { currentPage++; renderRows(); });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.updateStatus) {
      taskStatus = changes.updateStatus.newValue;
      renderAddProgress();
    }
    if (changes.registrationAuditReportV1 || (changes.updateStatus && (!active || taskStatus?.state !== "running"))) {
      if (refreshTimer === null) refreshTimer = setTimeout(() => { refreshTimer = null; void refresh(); }, 200);
    }
  });
  setInterval(() => { if (busy || active || sending) void refresh(); }, 5000);
  void refresh();
})();
