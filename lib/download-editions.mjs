// ErogameScape catalog matching; never infer a storefront from a title search.
function normalizedTitle(value) {
  let s=String(value??"").normalize("NFKC").trim();
  s=s.replace(/^(?:Windows|Macintosh|Mac(?:\s*OS)?|PC[- ]?98|X68000|FM[- ]?TOWNS|MS[- ]?DOS|DOS|PCゲーム).{0,90}?ソフト\s+/iu,"");
  s=s.replace(/^(?:Liar[\s-]?soft\s+Selection|ライアーソフト\s*セレクション)\s*\d+\s+/iu,"");
  const suffix=/(?:\s*[\[【(]?\s*(?:初回限定版|初回生産限定版|初回限定生産版|初回生産限定|初回生産版|初回特典版|初回豪華版|初回生産豪華版|初回豪華特典版|初回限定特装版|豪華初回限定版|豪華初回版|豪華限定版|豪華特装版|特別限定版|完全生産限定版|期間限定生産版|限定生産版|特別版|初回版|通常版|限定版|特装版|豪華版|廉価版|普及版|再販版|パッケージ版|DVD-ROM版|CD-ROM版|DVD版|CD版|ランク[AB])\s*[\]】)]?|\s+(?:OVERDRIVE|STANDARD|LIMITED|SPECIAL|DELUXE|PREMIUM|BUDGET)\s+EDITION)$/iu;
  let prev; do {prev=s;s=s.replace(suffix,"").trim();} while(prev!==s);
  return s;
}
export function titleKey(value) {
  return normalizedTitle(value).toLowerCase().replace(/[\p{P}\p{S}\s]/gu,"");
}
export function brandKey(value) {
  return String(value??"").normalize("NFKC").toLowerCase().replace(/[\p{P}\p{S}\s]/gu,"");
}
function brandAliases(value) {
  const raw=String(value??"").normalize("NFKC");
  const variants=[raw,raw.replace(/\([^)]*\)/g,""),...Array.from(raw.matchAll(/\(([^)]*)\)/g),m=>m[1])];
  for(const fragment of raw.split(/\s*[\/／]\s*/u))variants.push(fragment);
  return new Set(variants.map(x=>brandKey(x).replace(/[ぁ-ゖ]/g,c=>String.fromCharCode(c.charCodeAt(0)+0x60))).filter(k=>k.length>=3));
}
function brandsOverlap(a,b,reading) {
  const aa=brandAliases(a),bb=new Set([...brandAliases(b),...brandAliases(reading)]);
  return [...aa].some(x=>bb.has(x));
}
// A retailer may append the Japanese phonetic reading to the title in parentheses.
// Only use it when ErogameScape explicitly supplies that same reading.
function readingKey(value) {
  return brandKey(value).replace(/[ぁ-ゖ]/g,c=>String.fromCharCode(c.charCodeAt(0)+0x60));
}
function trailingReading(value) {
  const m=normalizedTitle(value).match(/^(.*?)\s*\(([\p{Script=Katakana}\p{Script=Hiragana}ー・\s]+)\)$/u);
  if(!m)return null;
  const title=titleKey(m[1]),reading=readingKey(m[2]);
  return title&&reading?{title,reading}:null;
}
// Delimited subtitles may be omitted by the retailer. Never use a general
// prefix/fuzzy match: only explicit, paired subtitle separators are eligible.
const subtitleAliases=new WeakMap();
// The retailer may use the full Japanese pronunciation instead of an English title.
// Keep a separate index: exact title, parenthetical reading and subtitle matches
// take precedence, and a full phonetic match still requires brand and exact date.
const fullReadingAliases=new WeakMap();
function fullKanaKey(value) {
  const key=readingKey(value);
  return /^[\p{Script=Katakana}\p{Script=Hiragana}ー]{3,}$/u.test(key)?key:"";
}
function subtitleBase(value) {
  const raw=normalizedTitle(value);
  const m=raw.match(/^(.+?)\s*[~〜]\s*([^~〜]+?)\s*[~〜]$/u)
    ??raw.match(/^(.+?)\s+[-–—]\s*(.+?)\s*[-–—]$/u);
  if(!m)return null;
  const base=titleKey(m[1]),subtitle=m[2].trim();
  if([...base].length<2||!/\p{L}/u.test(subtitle))return null;
  // Do not collapse titles whose suffix indicates a distinct edition, sequel,
  // add-on, demo, age-rating version or other separately licensed product.
  if(/体験版|ファンディスク|アペンド|追加(?:シナリオ|ディスク|コンテンツ)|続編|第[0-9一二三四五六七八九十]+[話章巻]|リメイク|リニューアル|リマスター|全年齢|一般版|完全版|特別版|新装版|移植版|同梱|セット|ボイス版|\b(?:episode|chapter|part|vol(?:ume)?|disc|disk|fd|fan[ -]?disc|demo|trial|remake|remaster(?:ed)?|append|dlc|edition|version)\b/iu.test(subtitle))return null;
  return base;
}
function dayKey(value) {
  const m=String(value??"").match(/^(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})/u);
  if(!m||Number(m[1])===2050)return "";
  return m[1]+m[2].padStart(2,"0")+m[3].padStart(2,"0");
}
export function storefronts(row) {
  const links=[];
  const domain=String(row.dlsite_domain??"").trim().toLowerCase();
  const code=String(row.dlsite_id??"").trim().toUpperCase();
  if(["pro","maniax","home","soft","hana"].includes(domain)&&/^[VRB]J\d{5,10}$/.test(code)) {
    links.push({store:"DLsite",url:"https://www.dlsite.com/"+domain+"/work/=/product_id/"+code+".html"});
  }
  const dmm=String(row.dmm??"").trim();
  const genre=String(row.dmm_genre??"").trim().toLowerCase();
  const sub=String(row.dmm_genre_2??"").trim().toLowerCase();
  if(genre==="digital"&&/^[a-z0-9_-]+$/i.test(dmm)&&dmm.length<=100&&["pcgame","doujin"].includes(sub)){
    links.push({store:"FANZA",url:"https://www.dmm.co.jp/digital/"+sub+"/-/detail/=/cid="+encodeURIComponent(dmm)+"/"});
  }
  const steam=String(row.steam_id??"").trim();
  if(/^[1-9]\d{0,10}$/.test(steam))links.push({store:"Steam",url:"https://store.steampowered.com/app/"+steam+"/"});
  return links;
}
export function buildIndex(rows) {
  const map=new Map(),aliases=new Map(),readings=new Map();
  for(const row of rows){
    if(!Number.isSafeInteger(row.id)||row.id<=0)continue;
    if(!/^(?:PC|Windows|Win(?:32|64)?|PC[- ]?98|Mac(?:intosh)?)$/i.test(String(row.model??"").trim()))continue;
    const key=titleKey(row.title); if(!key)continue;
    const list=map.get(key)??[];list.push(row);map.set(key,list);
    const alias=subtitleBase(row.title);
    if(alias&&alias!==key){const group=aliases.get(alias)??[];group.push(row);aliases.set(alias,group);}
    const reading=fullKanaKey(row.reading);
    if(reading){const group=readings.get(reading)??[];group.push(row);readings.set(reading,group);}
  }
  subtitleAliases.set(map,aliases);
  fullReadingAliases.set(map,readings);
  return map;
}
export function matchEdition(product,index,checkedAt) {
  const base={title:product.title,manufacturer:product.manufacturer??null,releaseDate:product.releaseDate??null,checkedAt,sourceId:null,sourceTitle:null,links:[]};
  let candidates=index.get(titleKey(product.title))??[];
  const brand=brandKey(product.manufacturer),day=dayKey(product.releaseDate);
  if(!candidates.length&&brand&&day){
    const alias=trailingReading(product.title);
    if(alias){
      const readingMatches=(index.get(alias.title)??[]).filter(r=>readingKey(r.reading)===alias.reading);
      const verified=readingMatches.filter(r=>
        dayKey(r.releaseDate)===day&&(brandKey(r.brand)===brand||brandsOverlap(product.manufacturer,r.brand,r.brandReading))
      );
      if(verified.length===1)candidates=verified;
      else if(readingMatches.length)return {...base,status:"ambiguous"};
    }
  }
  if(!candidates.length&&brand&&day){
    const fullKey=titleKey(product.title),baseKey=subtitleBase(product.title);
    const aliases=[
      ...(subtitleAliases.get(index)?.get(fullKey)??[]),
      ...(baseKey&&baseKey!==fullKey?index.get(baseKey)??[]:[])
    ];
    const unique=[...new Map(aliases.map(r=>[r.id,r])).values()];
    const verified=unique.filter(r=>
      dayKey(r.releaseDate)===day&&(brandKey(r.brand)===brand||brandsOverlap(product.manufacturer,r.brand,r.brandReading))
    );
    if(verified.length===1)candidates=verified;
    else if(unique.length)return {...base,status:"ambiguous"};
  }
  if(!candidates.length&&brand&&day){
    const reading=fullKanaKey(normalizedTitle(product.title));
    if(reading){
      const aliases=fullReadingAliases.get(index)?.get(reading)??[];
      const verified=[...new Map(aliases.filter(r=>
        dayKey(r.releaseDate)===day&&(brandKey(r.brand)===brand||brandsOverlap(product.manufacturer,r.brand,r.brandReading))
      ).map(r=>[r.id,r])).values()];
      // Only substitute an actual roman-script title; do not conflate kanji
      // titles that happen to share the same pronunciation.
      if(verified.length===1&&/\p{Script=Latin}/u.test(verified[0].title))candidates=verified;
      else if(aliases.length)return {...base,status:"ambiguous"};
    }
  }
  let matches=brand?candidates.filter(r=>brandKey(r.brand)===brand):day?candidates.filter(r=>dayKey(r.releaseDate)===day):[];
  if(matches.length>1&&day){const sameDay=matches.filter(r=>dayKey(r.releaseDate)===day);if(sameDay.length)matches=sameDay;}
  if(!matches.length&&brand&&day){
    // Alternate brand spellings only qualify with an exact title AND exact release day.
    matches=candidates.filter(r=>dayKey(r.releaseDate)===day&&brandsOverlap(product.manufacturer,r.brand,r.brandReading));
  }
  if(matches.length!==1)return {...base,status:matches.length>1||candidates.length>0?"ambiguous":"unmatched"};
  const row=matches[0];
  const links=storefronts(row);
  // Known exact release dates that differ must not silently link another edition.
  if(day&&dayKey(row.releaseDate)&&day!==dayKey(row.releaseDate))return {...base,status:"ambiguous"};
  return {...base,status:links.length?"listed":"not_listed",sourceId:row.id,sourceTitle:row.title,links};
}
export function snapshotEntry(snapshot,product){
  const entry=snapshot?.products?.[String(product.id)];
  if(!entry||entry.title!==product.title||entry.manufacturer!==(product.manufacturer??null)||entry.releaseDate!==(product.releaseDate??null))return null;
  return entry;
}


// A missing/stale snapshot or an ambiguous/unmatched candidate is not proof
// that a download edition does not exist. Only distinguish catalog evidence.
export function downloadLinkStatus(entry) {
  if (!entry || !Array.isArray(entry.links) ||
      !Number.isSafeInteger(entry.sourceId) || entry.sourceId <= 0) return "unknown";
  if (entry.status === "listed" && entry.links.length > 0) return "listed";
  if (entry.status === "not_listed" && entry.links.length === 0) return "not_listed";
  return "unknown";
}
export function matchesDownloadLinkFilter(status, filter) {
  if (filter === "listed") return status === "listed";
  if (filter === "not_listed") return status === "not_listed";
  if (filter === "no_link") return status !== "listed";
  if (filter === "unknown") return status !== "listed" && status !== "not_listed";
  return true;
}
