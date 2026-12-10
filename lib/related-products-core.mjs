// Pure, shared recommendation engine. No network, database or browser dependencies.
export const RELATED_SHARD_COUNT = 64;
const roles = [
  ["シナリオ", ["シナリオ", "脚本"], 35, 90],
  ["原画", ["原画", "原画家", "キャラクターデザイン"], 25, 70],
  ["音楽", ["音楽", "作曲", "BGM"], 10, 25],
  ["声優", ["声優", "キャスト"], 5, 20],
];
const norm = value => String(value ?? "").normalize("NFKC").toLocaleLowerCase("ja").replace(/[\s\p{P}\p{S}]/gu, "");
const titleKey = value => String(value ?? "").normalize("NFKC").toLocaleLowerCase("ja").replace(/[\s\p{P}]/gu, "");
const usable = value => value && !/^(?:不明|なし|無し|未定|未取得|非公開|その他|他|多数|unknown|none|n\/a|未発表)$/iu.test(value) && value.length <= 100;
const stripPrefix = value => String(value ?? "").trim().replace(/^(?:Windows|Macintosh|Mac(?:\s*OS)?|PC[- ]?98|X68000|FM[- ]?TOWNS|MS[- ]?DOS|DOS).{0,100}?ソフト[\s　]+/iu, "");
const stripCondition = value => value.replace(/(?:^|\s)(?:【\s*)?ランク\s*[BＢ](?:\s*】|\s*[)）])\s*/iu, " ").replace(/[（(][^()（）]*(?:欠品|欠損|不足|不備|状態難|傷あり|ディスクのみ|説明書なし)[^()（）]*[)）]/gu, "").trim();
const editionSuffix = /(?:[\s　]*[\[(【（]?(?:(?:初回(?:限定)?|通常|限定|廉価|普及|復刻|再販|特装|豪華|完全|新装|特典付|DVD|CD|ダウンロード)(?:版|パッケージ)?|初回限定CD付|初回限定特典付|初回限定版|standard\s*edition|perfect\s*edition|deluxe\s*edition|limited\s*edition|windows\s*[\d./xpvista me]+対応版?|win\s*\d+対応版?|dvd[- ]?rom版|cd[- ]?rom版)[\])】）]?[\s　]*)$/iu;
function workTitle(value) {
  let title = stripCondition(stripPrefix(value)).normalize("NFKC").trim();
  // Only remove explicit edition suffixes; never strip arbitrary sequel numbers or subtitles.
  for (let i = 0; i < 3; i++) {
    const next = title.replace(editionSuffix, "").trim();
    if (!next || next === title) break;
    title = next;
  }
  return titleKey(title);
}
function detailObject(product) {
  if (product.details && typeof product.details === "object") return product.details;
  try { return JSON.parse(product.detailsJson || "{}") || {}; } catch { return {}; }
}
function people(product, labels) {
  const keys = new Set(labels.map(norm));
  const result = new Map();
  for (const [label, raw] of Object.entries(detailObject(product))) {
    if (!keys.has(norm(label)) || typeof raw !== "string") continue;
    for (const part of raw.split(/\s*(?:、|,|，|\/|／|;|；|\r?\n)\s*/u)) {
      const name = part.normalize("NFKC").trim(), key = norm(name);
      if (usable(name) && usable(key) && !result.has(key)) result.set(key, name);
    }
  }
  return result;
}
function brandMap(groups) {
  const result = new Map();
  for (const [key, label, ...aliases] of groups) for (const alias of [key, label, ...aliases]) result.set(norm(alias), norm(key));
  return result;
}
function catalogEntries(catalog) {
  return catalog.flatMap(series => series.titles.map(title => ({ id: series.id, name: series.name, title: titleKey(title) })))
    .filter(entry => entry.title).sort((a,b) => b.title.length-a.title.length);
}
export function prepareRelatedProducts(products, catalog, aliases) {
  const brands = brandMap(aliases), entries = catalogEntries(catalog), byId = new Map(), postings = new Map();
  const add = (feature, key, label) => { if (key && usable(key)) feature.set(key, label); };
  for (const p of products) {
    const rawBrand = String(p.manufacturer ?? "").replace(/^(?:ブランド|メーカー)\s*[:：]\s*/u, "").trim();
    const brand = usable(rawBrand) ? (brands.get(norm(rawBrand)) || norm(rawBrand)) : "";
    const fullTitle = titleKey(stripCondition(p.title));
    const canonical = titleKey(stripCondition(stripPrefix(p.title)));
    const base = workTitle(p.title);
    const series = entries.find(entry => canonical === entry.title || canonical.startsWith(entry.title));
    const features = new Map();
    add(features, brand && "brand:" + brand, rawBrand);
    for (const [role, labels] of roles) for (const [key,name] of people(p,labels)) add(features,role+":"+key,name);
    if (series) add(features,"series:"+series.id,series.name);
    // Unknown brands do not establish same-work identity.
    const work = brand && base ? brand + ":" + base : "";
    if (work) add(features,"work:"+work, "同一作品");
    const edition = (brand || "?") + ":" + fullTitle;
    const year = Number(String(p.releaseDate ?? "").match(/^(\d{4})[-/]/u)?.[1]) || null;
    const meta = { p, features, work, edition, year, series };
    byId.set(p.id,meta);
    for (const key of features.keys()) {
      if (!postings.has(key)) postings.set(key,[]);
      postings.get(key).push(p.id);
    }
  }
  const n = Math.max(1,byId.size);
  const rarity = key => 0.5 + Math.log((n+1)/((postings.get(key)?.length || 0)+1))/Math.log(n+1);
  const better = (a,b) => Number(b.conditionRank !== "B" && !b.condition) - Number(a.conditionRank !== "B" && !a.condition) || Number(b.stockStatus === "in_stock")-Number(a.stockStatus === "in_stock") || a.id-b.id;
  function recommend(id) {
    const source = byId.get(id);
    const empty = { versions: [], series: [], related: [] };
    if (!source) return empty;
    const candidates = new Set();
    for (const key of source.features.keys()) for (const other of postings.get(key) || []) if (other !== id) candidates.add(other);
    const ranked = [];
    for (const other of candidates) {
      const candidate = byId.get(other);
      if (!candidate || candidate.edition === source.edition) continue;
      const sameWork = !!source.work && source.work === candidate.work;
      const sameSeries = !!source.series && source.series.id === candidate.series?.id;
      const reasons = [];
      let score = 0;
      if (sameWork) { score += 100; reasons.push("同一作品・別版"); }
      if (sameSeries) { score += 80; reasons.push("シリーズ："+source.series.name); }
      for (const [role,,weight,cap] of roles) {
        const matched = [...source.features].filter(([key]) => key.startsWith(role+":") && candidate.features.has(key));
        if (!matched.length) continue;
        score += Math.min(cap,matched.reduce((sum,[key])=>sum+weight*rarity(key),0));
        reasons.push(role+"："+matched.slice(0,2).map(([,name])=>name).join("、"));
      }
      const sharedBrand = [...source.features].find(([key])=>key.startsWith("brand:") && candidate.features.has(key));
      if (sharedBrand) { score += 20*rarity(sharedBrand[0]); reasons.push("ブランド："+sharedBrand[1]); }
      if (!score) continue;
      if (source.year && candidate.year && Math.abs(source.year-candidate.year)<=3) score+=5;
      ranked.push({ id:other, score, reasons:reasons.slice(0,3), group:sameWork?"versions":sameSeries?"series":"related", edition:candidate.edition });
    }
    // A duplicate state-only registration is not a separate recommendation.
    const best = new Map();
    for (const row of ranked) {
      const previous = best.get(row.edition);
      if (!previous || better(byId.get(row.id).p,byId.get(previous.id).p)<0) best.set(row.edition,row);
    }
    const ordered = [...best.values()].sort((a,b)=>b.score-a.score || a.id-b.id);
    for (const {id:productId,score,reasons,group} of ordered) {
      if (group !== "versions" && empty[group].length >= 10) continue;
      empty[group].push({id:productId,score:Math.round(score*100)/100,reasons});
    }
    return empty;
  }
  return { recommend };
}
// Store a small per-shard card dictionary; do not load the full product index on each detail page.
export function buildRelatedProductShards(products, catalog, aliases) {
  const engine = prepareRelatedProducts(products,catalog,aliases);
  const byId = new Map(products.map(p=>[p.id,p]));
  const shards = Array.from({length:RELATED_SHARD_COUNT},()=>({ entries:{}, cards:{} }));
  for (const p of products) {
    const result = engine.recommend(p.id);
    const shard = shards[p.id % RELATED_SHARD_COUNT];
    if (!result.versions.length && !result.series.length && !result.related.length) continue;
    shard.entries[p.id] = result;
    for (const item of [...result.versions,...result.series,...result.related]) {
      if (shard.cards[item.id]) continue;
      const q = byId.get(item.id);
      shard.cards[item.id] = {id:q.id,title:q.title,imageUrl:q.imageUrl ?? null,manufacturer:q.manufacturer ?? null,latestSalePrice:q.latestSalePrice ?? null,latestBuyPrice:q.latestBuyPrice ?? null,stockStatus:q.stockStatus ?? null,conditionRank:q.conditionRank ?? null};
    }
  }
  return shards;
}
