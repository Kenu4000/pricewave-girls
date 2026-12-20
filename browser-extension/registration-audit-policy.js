(function exposeRegistrationAuditPolicy(globalObject) {
  "use strict";
  const DEFAULT_SOURCE = "https://www.suruga-ya.jp/search?category=6520422&search_word=&adult_s=3";
  const DATE_FIELDS = ["year1", "month1", "day1", "year2", "month2", "day2", "release_date"];
  const MAX_SOURCES = 12;
  const MIN_YEAR = 1970;

  function normalizeSource(raw) {
    let url;
    try { url = new URL(String(raw).trim()); } catch { throw new Error("有効な検索結果URLを入力してください。"); }
    if (url.protocol !== "https:" || !["suruga-ya.jp", "www.suruga-ya.jp"].includes(url.hostname) || url.pathname !== "/search" || url.username || url.password || url.port) {
      throw new Error("駿河屋のHTTPS検索結果URLのみ指定できます。");
    }
    url.hostname = "www.suruga-ya.jp";
    url.hash = "";
    for (const field of [...DATE_FIELDS, "page"]) url.searchParams.delete(field);
    // The official detailed-search form uses On to include sold-out products.
    // Remove even an explicitly supplied flag so the default excludes them.
    url.searchParams.delete("inStock");
    url.searchParams.set("rankBy", "release_date(int):ascending");
    url.searchParams.sort();
    return url;
  }

  function productId(raw, base = DEFAULT_SOURCE) {
    try {
      const url = new URL(raw, base);
      if (url.protocol !== "https:" || !["suruga-ya.jp", "www.suruga-ya.jp"].includes(url.hostname) || url.username || url.password || url.port) return null;
      return url.pathname.match(/^\/product\/detail\/([0-9A-Za-z]+)\/?$/u)?.[1] ?? null;
    } catch { return null; }
  }

  function buildPartitions(config, today) {
    const limitYear = Number(today.slice(0, 4));
    const from = Number(config.fromYear);
    const to = Number(config.toYear);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < MIN_YEAR || to < from || to > limitYear) {
      throw new Error(`${MIN_YEAR}年から${limitYear}年までの正しい年範囲を指定してください。`);
    }
    const lines = String(config.sources || DEFAULT_SOURCE).split(/\r?\n/u).map(x => x.trim()).filter(Boolean);
    if (!lines.length || lines.length > MAX_SOURCES) throw new Error(`検索元URLは1〜${MAX_SOURCES}件です。`);
    const sources = [...new Set(lines.map(line => normalizeSource(line).toString()))];
    return sources.flatMap((source, sourceIndex) => {
      const parts = [];
      const category = new URL(source).searchParams.get("category") || "指定なし";
      for (let year = from; year <= to; year++) {
        const dateEnd = year === limitYear ? today.replaceAll("-", "") : `${year}1231`;
        const url = new URL(source);
        url.searchParams.set("release_date", `[${year}0101,${dateEnd}]`);
        url.searchParams.set("page", "1");
        parts.push({ label: `${year}年 / ${category}`, sourceIndex, year, url: url.toString() });
      }
      if (config.includeUndated) {
        const url = new URL(source);
        url.searchParams.set("page", "1");
        parts.push({ label: `全期間補完 / ${category}`, sourceIndex, year: null, url: url.toString() });
      }
      return parts;
    });
  }

  function parseHit(text) {
    const s = String(text || "").normalize("NFKC").replace(/[\s,]/gu, "");
    const m = s.match(/該当件数[:：]?(\d+)件中(\d+)[-‐‑‒–—―〜～~](\d+)件/u);
    if (m) return { total: Number(m[1]), first: Number(m[2]), last: Number(m[3]) };
    if (/該当件数[:：]?0件/u.test(s)) return { total: 0, first: 0, last: 0 };
    return null;
  }

  function includesSoldOut(url) {
    try { return new URL(url).searchParams.get("inStock")?.toLowerCase() === "on"; } catch { return false; }
  }

  function sameSearch(a, b) {
    try {
      const first = new URL(a), second = new URL(b);
      if (first.protocol !== "https:" || second.protocol !== "https:" ||
        !["suruga-ya.jp", "www.suruga-ya.jp"].includes(first.hostname) ||
        !["suruga-ya.jp", "www.suruga-ya.jp"].includes(second.hostname) ||
        first.pathname !== "/search" || second.pathname !== "/search" ||
        first.username || first.password || first.port || second.username || second.password || second.port) return false;
      const keys = new Set([...first.searchParams.keys(), ...second.searchParams.keys()]);
      // The website may add ignorable UI flags. All source filters must survive.
      for (const key of keys) {
        if (["page", "searchbox", "ck"].includes(key)) continue;
        const a = first.searchParams.get(key), b = second.searchParams.get(key);
        if (key === "inStock" && [a, b].every(value => value === null || value === "Off")) continue;
        if (a !== b) return false;
      }
      return true;
    } catch { return false; }
  }

  function pageNumber(url) {
    try {
      const n = Number(new URL(url).searchParams.get("page") || 1);
      return Number.isSafeInteger(n) && n >= 1 ? n : null;
    } catch { return null; }
  }

  // Each range starts with its real next-page URL. Fetch further pages in
  // parallel only after observing a non-final page's result count.
  function planBatch(partitions, limit, retrying = new Set()) {
    const jobs = [];
    const budget = Math.min(100, Math.max(1, Math.floor(Number(limit) || 1)));
    for (const part of partitions) {
      if (part.done || part.skipped || !part.nextUrl) continue;
      const first = pageNumber(part.nextUrl);
      const scanned = part.scannedRows ?? part.rows;
      const size = Number(part.pageSize) || (part.pages > 0 ? scanned / part.pages : 0);
      const remaining = budget - jobs.length;
      // Old checkpoints have no pageSize. Estimate only from completed pages.
      const count = Number.isInteger(size) && size > 0 && Number.isSafeInteger(part.expected)
        ? Math.max(1, Math.ceil((part.expected - scanned) / size)) : 1;
      for (let i = 0; i < Math.min(remaining, first === null || retrying.has(part) ? 1 : count); i++) {
        const url = new URL(part.nextUrl);
        if (i > 0) url.searchParams.set("page", String(first + i));
        jobs.push({ part, url: url.toString(), page: first === null ? null : first + i });
      }
      if (jobs.length >= budget) break;
    }
    return jobs;
  }

  function inspectPage(partition, page) {
    const hit = parseHit(page.hit);
    if (!hit) throw new Error("検索結果件数が確認できません。正常な一覧が表示されているか確認してください。");
    if (!sameSearch(partition.url, page.url)) throw new Error("検索条件が変化しました。照合を停止します。");
    if (pageNumber(partition.nextUrl) === null || pageNumber(partition.nextUrl) !== pageNumber(page.url)) throw new Error("取得したページ番号が一致しません。");
    const { total, first, last } = hit;
    const count = total ? last - first + 1 : 0;
    if (!Number.isSafeInteger(total) || !Number.isSafeInteger(count) || total < 0 ||
        count < 0 || (total && (first < 1 || last < first || last > total))) throw new Error("検索結果件数が不正です。");
    if (partition.expected !== null && partition.expected !== total) throw new Error("検索結果の総件数が途中で変わりました。範囲を再確認してください。");
    const scanned = partition.scannedRows ?? partition.rows;
    if (total && first !== scanned + 1) throw new Error("ページの表示範囲が連続していません。");
    if (!total && scanned !== 0) throw new Error("検索結果が途中で0件になりました。");
    const nextUrl = page.nextUrl ? new URL(page.nextUrl, page.url).toString() : null;
    if (last < total) {
      if (!nextUrl || !sameSearch(partition.url, nextUrl)) throw new Error("最終ページではないのに有効な次ページが見つかりません。");
      const current = Number(new URL(partition.nextUrl).searchParams.get("page") || 1);
      const next = Number(new URL(nextUrl).searchParams.get("page") || 1);
      if (!Number.isInteger(current) || next !== current + 1) throw new Error("次ページ番号が連続していません。");
    } else if (nextUrl) {
      throw new Error("検索件数と次ページの有無が一致しません。");
    }
    // Pagination is verified independently of the cards. Never invent an ID,
    // or mark a page complete just because its metadata is correct.
    const issues = [];
    const cards = [];
    const input = Array.isArray(page.cards) ? page.cards : [];
    if (input.length !== count) {
      issues.push({ index: null, reason: `一覧表示件数が一致しません（表示予定${count}件 / 読取${input.length}件）。` });
    }
    // A surplus of cards cannot be mapped reliably to the declared range.
    if (input.length <= count) input.forEach((card, index) => {
      const id = productId(card.url, page.url);
      const title = String(card.title || "").trim().slice(0, 240);
      if (!id || !title) {
        issues.push({
          index: index + 1, title, id,
          reason: `管理番号またはタイトルを確認できない商品があります（一覧${index + 1}/${count}件目、管理番号:${id ? "あり" : "なし"}、タイトル:${title ? "あり" : "なし"}）。`,
        });
        return;
      }
      cards.push({ id, title, releaseDate: card.releaseDate || null, platform: String(card.platform || "").trim().slice(0, 80) });
    });
    return { expected: total, first, last, count, cards, nextUrl, issues };
  }

  // Strict validation remains available for callers that require a complete page.
  function validatePage(partition, page) {
    const result = inspectPage(partition, page);
    if (result.issues.length) throw new Error(result.issues[0].reason);
    return result;
  }

  function excludedTitle(title) {
    return String(title || "").normalize("NFKC").match(/特典|スペシャル|体験版|CG|プロモーション|壁紙|パッチ|説明書のみ|ジャケットのみ/iu)?.[0] || null;
  }

  function classify(card, registered, today, discoveryPolicy) {
    if (registered.has(card.id.toUpperCase())) return "registered";
    if (excludedTitle(card.title)) return "excluded-title";
    if (discoveryPolicy.isConditionVariantTitle(card.title)) return "excluded-condition";
    const date = discoveryPolicy.normalizeReleaseDate(card.releaseDate);
    if (date && date > today) return "excluded-future";
    return "missing";
  }

  function summarize(records) {
    const result = { registered: 0, missing: 0, excluded: 0, failed: 0, added: 0, total: 0 };
    for (const item of Object.values(records || {})) {
      result.total += 1;
      if (item.status === "registered") result.registered++;
      else if (item.status === "added") result.added++;
      else if (item.status === "failed") result.failed++;
      else if (item.status === "missing") result.missing++;
      else result.excluded++;
    }
    return result;
  }

  const policy = { DEFAULT_SOURCE, normalizeSource, productId, buildPartitions, parseHit, includesSoldOut, sameSearch, pageNumber, planBatch, inspectPage, validatePage, excludedTitle, classify, summarize };
  globalObject.PricewaveRegistrationAuditPolicy = policy;
  if (typeof module !== "undefined" && module.exports) module.exports = policy;
})(typeof globalThis === "undefined" ? self : globalThis);
