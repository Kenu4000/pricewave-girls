(() => {
  const runtime = globalThis.PricewaveViewerEnhancements;
  const app = document.querySelector('#app');
  if (!app || typeof runtime?.register !== 'function') return;
  const requests = new Map(), cardRequests = new Map();
  const escape = value => String(value ?? '').replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
  const price = value => value == null ? '未取得' : Number(value).toLocaleString('ja-JP')+'円';
  function load(id) {
    const shard = id % 64;
    if (!requests.has(shard)) requests.set(shard,fetch('./data/related-products/'+shard+'.json',{cache:'no-store'}).then(r=>r.ok?r.json():null).catch(()=>null));
    return requests.get(shard).then(async data=>{
      const entry=data?.entries?.[id];
      if(!entry) return null;
      const ids=[...entry.versions,...entry.series,...entry.related].map(item=>item.id);
      const cards={};
      const groups=[...new Set(ids.map(id=>id%8))];
      await Promise.all(groups.map(async group=>{
        if(!cardRequests.has(group)) cardRequests.set(group,fetch('./data/related-products/cards-'+group+'.json',{cache:'no-store'}).then(r=>r.ok?r.json():{}).catch(()=>({})));
        const rows=await cardRequests.get(group);
        for(const id of ids.filter(id=>id%8===group)){
          const row=rows[id];if(!row)continue;
          const [title,imageUrl,manufacturer,latestSalePrice,latestBuyPrice,stockStatus,conditionRank]=row;
          cards[id]={id,title,imageUrl,manufacturer,latestSalePrice,latestBuyPrice,stockStatus,conditionRank};
        }
      }));
      return {entries:data.entries,cards};
    });
  }
  function render(data,id) {
    const groups=data?.entries?.[id],cards=data?.cards;
    if (!groups || !cards) return '';
    const sections=[['バージョン違い',groups.versions],['シリーズ作品',groups.series],['関連作品',groups.related]];
    const body=sections.map(([label,items])=>{
      const visible=(items||[]).filter(item=>cards[item.id]);
      if (!visible.length) return '';
      return '<div class="related-group"><h3>'+label+'</h3><div class="related-grid" role="region" aria-label="'+label+'" tabindex="0">'+visible.map(item=>{
        const p=cards[item.id], title=escape(p.title);
        const image=p.imageUrl && /^https?:\/\//i.test(p.imageUrl)?'<img loading="lazy" src="'+escape(p.imageUrl)+'" alt="">':'<span>No Image</span>';
        return '<a class="related-card" href="#/products/'+Number(p.id)+'"><div class="related-image">'+image+'</div><strong>'+title+'</strong><span class="related-meta">'+escape(p.manufacturer||'ブランド未取得')+(p.conditionRank==='B'?' · ランクB':'')+'</span><span class="related-price">販売 '+price(p.latestSalePrice)+' / 買取 '+price(p.latestBuyPrice)+'</span><span class="related-meta">'+(p.stockStatus==='in_stock'?'在庫あり':p.stockStatus==='out_of_stock'?'在庫なし':'在庫不明')+'</span><span class="related-reason">'+escape((item.reasons||[]).join('・'))+'</span></a>';
      }).join('')+'</div></div>';
    }).join('');
    return body?'<h2>関連商品</h2>'+body:'';
  }
  function enhance() {
    const id=Number(location.hash.match(/^#\/products\/(\d+)$/u)?.[1]);
    if (!id || !app.querySelector('.detail-head') || app.querySelector('[data-related-products]')) return;
    const priceSection=[...app.querySelectorAll('section.panel.block')].find(section=>
      section.querySelector('.section-title h2')?.textContent?.trim()==='価格推移');
    if (!priceSection) return;
    const root=document.createElement('section');
    root.className='panel block related-root';root.dataset.relatedProducts=String(id);root.hidden=true;
    priceSection.after(root);
    load(id).then(data=>{
      if (!root.isConnected || location.hash!=='#/products/'+id) return;
      const html=render(data,id);
      if (html) {root.innerHTML=html;root.hidden=false;}
    });
  }
  runtime.register('related-products',enhance);
})();
