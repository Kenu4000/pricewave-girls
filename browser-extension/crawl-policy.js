(function exposePricewaveCrawlPolicy(globalObject) {
  if (globalObject.PricewaveCrawlPolicy) {
    if (typeof module !== "undefined" && module.exports) {
      module.exports = globalObject.PricewaveCrawlPolicy;
    }
    return;
  }

  const DAY_MS = 24 * 60 * 60 * 1_000;
  const ROTATION_DAYS = 3;
  const POPULAR_SNAPSHOT_REFRESH_DAYS = 3;
  const MIN_PRODUCT_START_INTERVAL_MS = 8_000;
  const MAX_PRODUCT_START_INTERVAL_MS = 25_000;
  const SERVER_RETRY_DELAYS_MS = [
    10 * 60 * 1_000,
    30 * 60 * 1_000,
    2 * 60 * 60 * 1_000,
  ];

  function calculateProductStartInterval(productCount) {
    const normalizedCount = Math.max(1, Math.floor(Number(productCount) || 1));
    const distributedInterval = Math.floor(DAY_MS / normalizedCount);
    return Math.min(
      MAX_PRODUCT_START_INTERVAL_MS,
      Math.max(MIN_PRODUCT_START_INTERVAL_MS, distributedInterval),
    );
  }

  function localDayNumber(value = Date.now()) {
    const date = value instanceof Date ? value : new Date(value);
    return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS);
  }

  function dateKeyDayNumber(dateKey) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(String(dateKey || ""));
    if (!match) return null;

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const timestamp = Date.UTC(year, month - 1, day);
    const date = new Date(timestamp);
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    ) {
      return null;
    }

    return Math.floor(timestamp / DAY_MS);
  }

  function shouldRefreshPopularSnapshot(lastAttemptDateKey, value = Date.now()) {
    const lastAttemptDay = dateKeyDayNumber(lastAttemptDateKey);
    if (lastAttemptDay === null) return true;

    const elapsedDays = localDayNumber(value) - lastAttemptDay;
    return elapsedDays < 0 || elapsedDays >= POPULAR_SNAPSHOT_REFRESH_DAYS;
  }

  function rotationBucket(value = Date.now()) {
    const remainder = localDayNumber(value) % ROTATION_DAYS;
    return remainder < 0 ? remainder + ROTATION_DAYS : remainder;
  }

  function productRotationBucket(product) {
    const numericId = Math.floor(Math.abs(Number(product?.id) || 0));
    return numericId % ROTATION_DAYS;
  }

  function normalizeProductUrl(rawUrl) {
    try {
      const url = new URL(String(rawUrl || ""));
      const match = url.pathname.match(/^\/product\/detail\/([0-9]+)\/?$/u);
      return match ? `https://www.suruga-ya.jp/product/detail/${match[1]}` : "";
    } catch {
      return "";
    }
  }

  function normalizeCrawlBrand(value) {
    return String(value || "")
      .normalize("NFKC")
      .toLocaleLowerCase("en")
      .replace(/[\s\u3000・･._\-‐‑–—:：'’`´"“”!?！？☆★+＋/／\\&＆×†]/gu, "");
  }

  function crawlBrandAliases(value) {
    const source = String(value || "").trim();
    const aliases = new Set();
    const add = (candidate) => {
      const normalized = normalizeCrawlBrand(candidate);
      if (normalized) aliases.add(normalized);
    };

    add(source);
    const parentheticalContents = [...source.matchAll(/[（(]([^()（）]+)[）)]/gu)].map(
      (match) => match[1].trim(),
    );
    for (const content of parentheticalContents) add(content);
    for (const candidate of [source, ...parentheticalContents]) {
      for (const part of candidate.split(/[／/×、]/u)) add(part);
    }
    return [...aliases];
  }

  function customDailyBrandKeys(rawBrands) {
    return new Set(
      (Array.isArray(rawBrands) ? rawBrands : [])
        .flatMap((brand) => crawlBrandAliases(brand))
        .filter(Boolean),
    );
  }

  function matchesCustomDailyBrand(product, brandKeys) {
    const candidates = Array.isArray(product?.brands)
      ? product.brands
      : product?.brand
        ? [product.brand]
        : [];
    return candidates.some((candidate) =>
      crawlBrandAliases(candidate).some((alias) => brandKeys.has(alias)),
    );
  }

  function selectScheduledProducts(
    products,
    value = Date.now(),
    exactDailyUrls = [],
    dailyBrandOverride = null,
  ) {
    const source = Array.isArray(products) ? products : [];
    const bucket = rotationBucket(value);
    const exactDailySet = new Set(
      (Array.isArray(exactDailyUrls) ? exactDailyUrls : [])
        .map(normalizeProductUrl)
        .filter(Boolean),
    );
    const overrideEnabled = Boolean(dailyBrandOverride?.enabled);
    const overrideBrandKeys = customDailyBrandKeys(dailyBrandOverride?.brands);
    const daily = [];
    const rotation = [];
    let exactDailyCount = 0;

    for (const product of source) {
      const exactDaily = exactDailySet.has(normalizeProductUrl(product?.url));
      const brandDaily = overrideEnabled
        ? matchesCustomDailyBrand(product, overrideBrandKeys)
        : product?.crawlPriority === "daily";
      const baseDaily = Boolean(product?.dailyByTitle) || brandDaily;

      if (baseDaily || exactDaily) {
        daily.push(product);
        if (exactDaily && !baseDaily) exactDailyCount += 1;
      } else if (productRotationBucket(product) === bucket) {
        rotation.push(product);
      }
    }

    return {
      products: [...daily, ...rotation],
      bucket,
      dailyCount: daily.length,
      exactDailyCount,
      rotationCount: rotation.length,
      totalRegistered: source.length,
      customDailyBrandCount: overrideEnabled ? overrideBrandKeys.size : null,
    };
  }

  // Do not inspect the full HTML: numbers in prices, CSS, scripts and
  // embedded data are not HTTP response codes or access confirmation.
  function normalizedLine(value) {
    return typeof value === "string" ? value.normalize("NFKC").trim().replace(/\s+/gu, " ") : "";
  }

  const BLOCKED_LINE = /^(?:just a moment(?:[.!…]|$)|attention required(?:[!：:|｜\s]|$)|(?:http\s+(?:error\s+)?)?403\s+forbidden\b|(?:http\s+(?:error\s+)?)?429\s+too many requests\b|http\s+(?:error\s+)?(?:403|429)(?:\s|$)|too many requests\b|access denied\b|rate limit exceeded\b|(?:現在、?\s*)?アクセスが集中|時間をおいてアクセス|アクセスを拒否|このページへのアクセスは制限)/iu;
  const TEMPORARY_LINE = /^(?:500 internal server error\b|502 bad gateway\b|503 service unavailable\b|504 gateway timeout\b|サーバーエラー|(?:現在、?\s*)?一時的にご利用いただけません|メンテナンス中)/iu;

  function classifyPageDetails(page) {
    const title = normalizedLine(page?.title);
    if (page?.isAccessChallenge === true) {
      const titleMatch = BLOCKED_LINE.exec(title);
      return { state: "blocked", reason: titleMatch ? `ページタイトル: ${titleMatch[0].trim()}` : "アクセス確認専用のDOM要素" };
    }
    const candidates = [
      { source: "ページタイトル", line: title },
      ...(Array.isArray(page?.headings) ? page.headings.slice(0, 8).map(value => ({ source: "表示中の見出し", line: normalizedLine(value) })) : []),
    ];
    // Only use complete, short visible error-screen text. A sentence in a
    // large catalogue/product description is not evidence of a block.
    const body = typeof page?.bodyText === "string" ? page.bodyText.trim() : "";
    if (body && body.length <= 3000) {
      candidates.push(...body.split(/\r?\n/u).map(value => ({ source: "表示中のエラー文", line: normalizedLine(value) })).filter(c => c.line.length <= 240));
    }
    for (const { source, line } of candidates) {
      const match = BLOCKED_LINE.exec(line);
      if (match) return { state: "blocked", reason: `${source}: ${match[0].trim()}` };
    }
    for (const { source, line } of candidates) {
      const match = TEMPORARY_LINE.exec(line);
      if (match) return { state: "temporary", reason: `${source}: ${match[0].trim()}` };
    }
    return { state: "ok", reason: null };
  }

  function classifyPage(page) {
    return classifyPageDetails(page).state;
  }

  function serverRetryDelay(failureCount) {
    const index = Math.min(
      SERVER_RETRY_DELAYS_MS.length - 1,
      Math.max(0, Math.floor(Number(failureCount) || 1) - 1),
    );
    return SERVER_RETRY_DELAYS_MS[index];
  }

  const policy = {
    DAY_MS,
    ROTATION_DAYS,
    POPULAR_SNAPSHOT_REFRESH_DAYS,
    MIN_PRODUCT_START_INTERVAL_MS,
    MAX_PRODUCT_START_INTERVAL_MS,
    calculateProductStartInterval,
    localDayNumber,
    dateKeyDayNumber,
    shouldRefreshPopularSnapshot,
    rotationBucket,
    productRotationBucket,
    normalizeProductUrl,
    normalizeCrawlBrand,
    crawlBrandAliases,
    selectScheduledProducts,
    classifyPage,
    classifyPageDetails,
    serverRetryDelay,
  };

  globalObject.PricewaveCrawlPolicy = policy;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = policy;
  }
})(typeof globalThis === "undefined" ? self : globalThis);
