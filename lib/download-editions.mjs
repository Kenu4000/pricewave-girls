// ErogameScape catalog matching; never infer a storefront from a title search.
export function titleKey(value) {
  let s=String(value??"").normalize("NFKC").trim();
  s=s.replace(/^(?:Windows|Macintosh|Mac(?:\s*OS)?|PC[- ]?98|X68000|FM[- ]?TOWNS|MS[- ]?DOS|DOS|PCゲーム).{0,90}?ソフト\s+/iu,"");
  s=s.replace(/^(?:Liar[\s-]?soft\s+Selection|ライアーソフト\s*セレクション)\s*\d+\s+/iu,"");
  const suffix=/(?:\s*[\[【(]?\s*(?:初回限定版|初回生産限定版|初回版|通常版|限定版|特装版|豪華版|廉価版|普及版|再販版|パッケージ版|DVD-ROM版|CD-ROM版|DVD版|CD版|ランク[AB])\s*[\]】)]?|\s+(?:OVERDRIVE|STANDARD|LIMITED|SPECIAL|DELUXE|PREMIUM|BUDGET)\s+EDITION)$/iu;
  let prev; do {prev=s;s=s.replace(suffix,"").trim();} while(prev!==s);
  return s.toLowerCase().replace(/[\p{P}\p{S}\s]/gu,"");
}
export function brandKey(value) {
  return String(value??"").normalize("NFKC").toLowerCase().replace(/[\p{P}\p{S}\s]/gu,"");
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
  const map=new Map();
  for(const row of rows){
    if(!Number.isSafeInteger(row.id)||row.id<=0)continue;
    if(!/^(?:PC|Windows|Win(?:32|64)?|PC[- ]?98|Mac(?:intosh)?)$/i.test(String(row.model??"").trim()))continue;
    const key=titleKey(row.title); if(!key)continue;
    const list=map.get(key)??[];list.push(row);map.set(key,list);
  }
  return map;
}
export function matchEdition(product,index,checkedAt) {
  const base={title:product.title,manufacturer:product.manufacturer??null,releaseDate:product.releaseDate??null,checkedAt,sourceId:null,sourceTitle:null,links:[]};
  const candidates=index.get(titleKey(product.title))??[];
  const brand=brandKey(product.manufacturer),day=dayKey(product.releaseDate);
  let matches=brand?candidates.filter(r=>brandKey(r.brand)===brand):day?candidates.filter(r=>dayKey(r.releaseDate)===day):[];
  if(matches.length>1&&day){const sameDay=matches.filter(r=>dayKey(r.releaseDate)===day);if(sameDay.length)matches=sameDay;}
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
