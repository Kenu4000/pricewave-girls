let viewerChartMode = 'day';
let viewerChartSourceHistories = [];
let viewerChartDownloadPrices = [];
let viewerChartMandarakePrices = [];

const VIEWER_CHART_PERIODS = [
  { value: 'day', label: '日（全期間）' },
  { value: 'week', label: '週' },
  { value: 'month', label: '月' },
];

const VIEWER_CHART_SERIES = [
  { key: 'salePrice', label: '販売価格', className: 'sale', connectNulls: true },
  { key: 'buyPrice', label: '買取価格', className: 'buy', connectNulls: true },
  { key: 'rankBPrice', label: 'ランクB', className: 'rankb', connectNulls: true },
  { key: 'timeSalePrice', label: 'タイムセール', className: 'timesale', connectNulls: false },
  { key: 'dlFanza', store:'FANZA', label:'FANZA DL', className:'dl-fanza', connectNulls:true },
  { key: 'dlDlsite', store:'DLsite', label:'DLsite DL', className:'dl-dlsite', connectNulls:true },
  { key: 'dlSteam', store:'Steam', label:'Steam DL', className:'dl-steam', connectNulls:true },
];

function viewerVisibleChartSeries() {
  const shops=new Map();
  for(const p of viewerChartMandarakePrices)shops.set(p.listingId,p.shopName);
  const external=[...shops].sort(([a],[b])=>a-b).map(([id,shop],index)=>({key:'mandarake-'+id,label:'まんだらけ 掲載価格・'+shop+' (#'+id+')',className:'mandarake-'+(index%5),connectNulls:true}));
  return [...VIEWER_CHART_SERIES.filter(s=>!s.store || viewerChartDownloadPrices.some(p=>p.store===s.store)),...external];
}

function viewerDownloadBucket(date,mode) {
  if(mode==='day') return 'dl-'+date;
  if(mode==='month') return date.slice(0,7);
  const d=new Date(date+'T00:00:00Z');
  d.setUTCDate(d.getUTCDate()-(d.getUTCDay()||7)+1);
  return d.toISOString().slice(0,10);
}
function viewerMergeDownloadPrices(physical,offers,mode) {
  if(!offers.length) return physical;
  const map=new Map();
  for(const p of physical) {
    const date=new Date(Date.parse(p.checkedAt)+9*3600000).toISOString().slice(0,10);
    map.set(p.key,{...p,label:mode==='day'?date+' '+p.label:mode==='week'?p.key+'週':p.key});
  }
  for(const offer of offers) {
    const series=VIEWER_CHART_SERIES.find(s=>s.store===offer.store);
    if(!series||!Number.isFinite(offer.price)||!/^\d{4}-\d{2}-\d{2}$/.test(offer.date))continue;
    const key=viewerDownloadBucket(offer.date,mode);
    const p=map.get(key)||{key,label:mode==='week'?key+'週':mode==='day'?offer.date:key,checkedAt:offer.date+'T00:00:00+09:00',salePrice:null,buyPrice:null,rankBPrice:null,timeSalePrice:null,timeSaleBasePrice:null};
    const chosen=p.downloadOffers?.[series.key];
    if(!chosen||offer.date>chosen.date||(offer.date===chosen.date&&(offer.price<chosen.price||(offer.price===chosen.price&&!offer.quantity&&chosen.quantity)))) {
      p[series.key]=offer.price;
      p.downloadOffers={...p.downloadOffers,[series.key]:offer};
    }
    map.set(key,p);
  }
  return [...map.values()].sort((a,b)=>mode==='day'?Date.parse(a.checkedAt)-Date.parse(b.checkedAt):a.key.localeCompare(b.key));
}
function viewerMergeMandarakePrices(points,offers,mode) {
  if(!offers.length)return points;
  const map=new Map(points.map(p=>[p.key,{...p}]));
  for(const offer of offers) {
    const time=Date.parse(offer.checkedAt);
    if(!Number.isFinite(time)||!Number.isFinite(offer.price))continue;
    const day=new Date(time+9*3600000).toISOString().slice(0,10);
    const key=mode==='day'?'mandarake-'+offer.checkedAt:viewerDownloadBucket(day,mode);
    const p=map.get(key)||{key,label:mode==='day'?day:mode==='week'?key+'週':key,checkedAt:offer.checkedAt,salePrice:null,buyPrice:null,rankBPrice:null,timeSalePrice:null,timeSaleBasePrice:null,condition:null,conditionRank:"A",isTimeSale:false};
    const seriesKey='mandarake-'+offer.listingId;
    const prior=p.mandarakeOffers?.[seriesKey];
    if(!prior||time>=Date.parse(prior.checkedAt))p.mandarakeOffers={...p.mandarakeOffers,[seriesKey]:offer};
    map.set(key,p);
  }
  return [...map.values()].sort((a,b)=>mode==='day'?Date.parse(a.checkedAt)-Date.parse(b.checkedAt):a.key.localeCompare(b.key));
}
function viewerMandarakeAvailabilityLabel(value) {
  return ({available:'通販在庫表示あり',confirmation_required:'在庫要確認',sold_out:'売り切れ表示'})[value]||'在庫未確認';
}
function viewerChartMergedData(histories,mode) {
  return viewerMergeMandarakePrices(viewerMergeDownloadPrices(viewerAggregatePriceChartData(histories,mode),viewerChartDownloadPrices,mode),viewerChartMandarakePrices,mode);
}
function viewerDownloadOfferLabel(p) {
  return (p.estimated?'約':'')+viewerChartYen(p.price)+(p.quantity?'（'+p.quantity+'本で'+viewerChartYen(p.total)+'）':'');
}
function viewerChartSeriesValue(point,key) {
  if(key.startsWith('mandarake-')) {
    const offer=point.mandarakeOffers?.[key];
    return offer&&offer.availability!=='sold_out'?offer.price:null;
  }
  return point[key];
}
function viewerChartValueLabel(point,key) {
  if(key.startsWith('mandarake-')&&point.mandarakeOffers?.[key]) {
    const p=point.mandarakeOffers[key];
    return (p.availability==="sold_out"?"掲載終了状態":viewerChartYen(p.price))+"（"+p.shopName+"・"+p.condition+"・"+viewerMandarakeAvailabilityLabel(p.availability)+"）";
  }
  const offer=point.downloadOffers?.[key];
  return offer?viewerDownloadOfferLabel(offer):viewerChartYen(viewerChartSeriesValue(point,key));
}
function viewerDownloadMin() {
  if(!viewerChartDownloadPrices.length)return '';
  const best=viewerChartDownloadPrices.reduce((a,b)=>a.price<=b.price?a:b);
  return '<p class="viewer-chart-note">DL版 過去最安（取得できたセール価格）: '+esc(viewerDownloadOfferLabel(best))+' ・ 批評空間のセール開始日を記録。通常価格やセール終了後の価格は未確認。まとめ買いは1本あたり。</p>';
}
function viewerChartPad(value) {
  return String(value).padStart(2, '0');
}

function viewerChartDateKey(date) {
  return `${date.getFullYear()}-${viewerChartPad(date.getMonth() + 1)}-${viewerChartPad(date.getDate())}`;
}

function viewerChartStartOfWeek(date) {
  const result = new Date(date);
  result.setHours(0, 0, 0, 0);
  const day = result.getDay();
  result.setDate(result.getDate() - (day === 0 ? 6 : day - 1));
  return result;
}

function viewerChartBucketKey(date, mode) {
  if (mode === 'month') {
    return `${date.getFullYear()}-${viewerChartPad(date.getMonth() + 1)}`;
  }
  return viewerChartDateKey(viewerChartStartOfWeek(date));
}

function viewerChartBucketLabel(date, mode) {
  if (mode === 'month') {
    return new Intl.DateTimeFormat('ja-JP', { year: 'numeric', month: 'short' }).format(date);
  }
  return `${new Intl.DateTimeFormat('ja-JP', {
    month: 'numeric',
    day: 'numeric',
  }).format(viewerChartStartOfWeek(date))}週`;
}

function viewerChartDayLabel(date, includeTime) {
  return new Intl.DateTimeFormat(
    'ja-JP',
    includeTime
      ? {
          month: 'numeric',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }
      : { month: 'numeric', day: 'numeric' },
  ).format(date);
}

function viewerChartPoint(history, key, label) {
  const isTimeSale = history.isTimeSale === true;
  const conditionRank = history.conditionRank === 'B' || history.condition ? 'B' : 'A';
  const baseSalePrice = isTimeSale
    ? (history.regularSalePrice ?? history.salePrice)
    : history.salePrice;

  return {
    key,
    label,
    checkedAt: history.checkedAt,
    salePrice: conditionRank === 'B' ? null : baseSalePrice,
    buyPrice: history.buyPrice,
    rankBPrice: conditionRank === 'B' ? baseSalePrice : null,
    timeSalePrice: isTimeSale ? history.salePrice : null,
    timeSaleBasePrice: isTimeSale ? baseSalePrice : null,
  };
}

function viewerAggregatePriceChartData(histories, mode) {
  const valid = histories
    .map((history) => ({ ...history, date: new Date(history.checkedAt) }))
    .filter((history) => !Number.isNaN(history.date.getTime()))
    .sort((left, right) => left.date.getTime() - right.date.getTime());

  if (!valid.length) return [];

  if (mode === 'day') {
    const pointsPerDay = new Map();
    for (const history of valid) {
      const key = viewerChartDateKey(history.date);
      pointsPerDay.set(key, (pointsPerDay.get(key) ?? 0) + 1);
    }

    return valid.map((history, index) => {
      const key = viewerChartDateKey(history.date);
      return viewerChartPoint(
        history,
        `${history.checkedAt}-${index}`,
        viewerChartDayLabel(history.date, (pointsPerDay.get(key) ?? 0) > 1),
      );
    });
  }

  const buckets = new Map();
  for (const history of valid) {
    const key = viewerChartBucketKey(history.date, mode);
    const point = viewerChartPoint(history, key, viewerChartBucketLabel(history.date, mode));
    const previous = buckets.get(key);
    if (history.conditionRank === 'B' || history.condition) point.salePrice = previous?.salePrice ?? null;
    else point.rankBPrice = previous?.rankBPrice ?? null;
    buckets.set(key, point);
  }

  return [...buckets.values()];
}

function viewerChartYen(value) {
  if (value == null) return '-';
  return `${Number(value).toLocaleString('ja-JP')}円`;
}

function viewerChartCompactYen(value) {
  if (value == null) return '-';
  const amount = Number(value);
  if (!Number.isFinite(amount)) return '-';
  if (Math.abs(amount) >= 10000) {
    const man = amount / 10000;
    return `${Number.isInteger(man) ? man.toFixed(0) : man.toFixed(1)}万`;
  }
  if (Math.abs(amount) >= 1000) {
    const thousand = amount / 1000;
    return `${Number.isInteger(thousand) ? thousand.toFixed(0) : thousand.toFixed(1)}千`;
  }
  return String(amount);
}

function viewerChartNote(mode) {
  if (mode === 'day') return '';
  if (mode === 'week') return '全期間を週ごとの最終価格で表示（通常品・ランクBは別々に集計）';
  return '全期間を月ごとの最終価格で表示（通常品・ランクBは別々に集計）';
}

function viewerChartControls() {
  return `<div class="viewer-chart-controls" role="group" aria-label="価格推移の表示単位">${VIEWER_CHART_PERIODS.map(
    (option) =>
      `<button type="button" data-viewer-chart-mode="${option.value}" aria-pressed="${viewerChartMode === option.value ? 'true' : 'false'}">${option.label}</button>`,
  ).join('')}</div>`;
}

function viewerChartLegend() {
  return `<div class="viewer-chart-legend" aria-label="価格系列">${viewerVisibleChartSeries().map(
    (series) => `<span class="${series.className}">${esc(series.label)}</span>`,
  ).join('')}</div>`;
}

function viewerChartReadout(point) {
  const current = point || {};
  return `<div class="viewer-chart-readout" aria-live="polite">
    <div class="viewer-chart-readout-label">${esc(current.label || '取得点を選択')}</div>
    <div class="viewer-chart-readout-values">${viewerVisibleChartSeries().map(
      (series) => `<span class="viewer-chart-readout-item ${series.className}"><span class="viewer-chart-readout-marker"></span><span>${esc(series.label)}</span><strong>${esc(viewerChartValueLabel(current,series.key))}</strong></span>`,
    ).join('')}</div>
  </div>`;
}

function viewerChartConnectedPath(data, key, x, y) {
  const parts=[];
  let started=false;
  data.forEach((point,index)=>{
    if(viewerChartSeriesValue(point,key)==null) {
      if(key.startsWith('mandarake-')&&point.mandarakeOffers?.[key])started=false;
      return;
    }
    parts.push(`${started?'L':'M'}${x(index).toFixed(1)},${y(viewerChartSeriesValue(point,key)).toFixed(1)}`);
    started=true;
  });
  return parts.join(' ');
}

function viewerChartSeparatedPaths(data, key, x, y) {
  const segments = [];
  let current = [];
  data.forEach((point, index) => {
    if (viewerChartSeriesValue(point,key) == null) {
      if (point.key.startsWith("dl-") || point.key.startsWith("mandarake-")) return;
      if (current.length) segments.push(current);
      current = [];
      return;
    }
    current.push({ point, index });
  });
  if (current.length) segments.push(current);

  return segments.map((segment) =>
    segment
      .map(({ point, index }, pathIndex) =>
        `${pathIndex === 0 ? 'M' : 'L'}${x(index).toFixed(1)},${y(viewerChartSeriesValue(point,key)).toFixed(1)}`,
      )
      .join(' '),
  );
}

function viewerChartTickIndexes(length, compact) {
  if (length <= 1) return [0];
  const desired = Math.min(length, compact ? 4 : 7);
  const indexes = new Set([0, length - 1]);
  for (let index = 1; index < desired - 1; index += 1) {
    indexes.add(Math.round(((length - 1) * index) / (desired - 1)));
  }
  return [...indexes].sort((left, right) => left - right);
}

renderChart = function renderMainBasedViewerChart(histories,downloadPrices=[],mandarakePrices=[]) {
  if (viewerChartSourceHistories !== histories) viewerChartMode = 'day';
  viewerChartSourceHistories = histories;
  viewerChartDownloadPrices = downloadPrices;
  viewerChartMandarakePrices = mandarakePrices;
  const data = viewerChartMergedData(histories, viewerChartMode);
  if (!data.length) return '<div class="panel empty">価格履歴がありません。</div>';

  const values = data
    .flatMap((point) => [
      point.salePrice,
      point.buyPrice,
      point.rankBPrice,
      point.timeSalePrice,
      point.timeSaleBasePrice,
      point.dlFanza,point.dlDlsite,point.dlSteam,...Object.values(point.mandarakeOffers||{}).map(o=>o.availability==="sold_out"?null:o.price),
    ])
    .filter((value) => value != null && Number.isFinite(Number(value)))
    .map(Number);
  if (!values.length) return '<div class="panel empty">価格データがありません。</div>';

  const compact = matchMedia('(max-width: 760px)').matches;
  const W = compact ? 720 : 1000;
  const H = compact ? 300 : 330;
  const LEFT = compact ? 64 : 84;
  const RIGHT = compact ? 10 : 18;
  const TOP = compact ? 10 : 16;
  const BOTTOM = compact ? 54 : 58;
  const plotWidth = W - LEFT - RIGHT;
  const plotHeight = H - TOP - BOTTOM;
  const plotBottom = TOP + plotHeight;
  const maxV = Math.max(...values);
  const hi = Math.max(100, maxV + Math.max(80, maxV * 0.08));

  const x = (index) =>
    LEFT + (data.length <= 1 ? plotWidth / 2 : (index / (data.length - 1)) * plotWidth);
  const y = (value) => TOP + ((hi - Number(value)) / hi) * plotHeight;

  const yTicks = [0, 0.25, 0.5, 0.75, 1]
    .map((ratio) => {
      const yy = TOP + ratio * plotHeight;
      const value = Math.round(hi - ratio * hi);
      const label = compact ? viewerChartCompactYen(value) : viewerChartYen(value);
      return `<line class="viewer-chart-gridline" x1="${LEFT}" x2="${W - RIGHT}" y1="${yy}" y2="${yy}"></line><text class="viewer-chart-y-label" x="${LEFT - 10}" y="${yy + (compact ? 5 : 4)}" text-anchor="end">${esc(label)}</text>`;
    })
    .join('');

  const tickIndexes = viewerChartTickIndexes(data.length, compact);
  const xTicks = tickIndexes
    .map((index, tickPosition) => {
      const point = data[index];
      const anchor =
        tickPosition === 0 ? 'start' : tickPosition === tickIndexes.length - 1 ? 'end' : 'middle';
      return `<text class="viewer-chart-x-label" x="${x(index)}" y="${H - (compact ? 18 : 16)}" text-anchor="${anchor}">${esc(point.label)}</text>`;
    })
    .join('');

  const branches = data
    .map((point, index) => ({ point, index }))
    .filter(
      ({ point }) =>
        point.timeSalePrice != null &&
        point.timeSaleBasePrice != null &&
        point.timeSalePrice !== point.timeSaleBasePrice,
    )
    .map(
      ({ point, index }) =>
        `<line class="viewer-chart-timesale-branch" x1="${x(index)}" x2="${x(index)}" y1="${y(point.timeSaleBasePrice)}" y2="${y(point.timeSalePrice)}"></line>`,
    )
    .join('');

  const seriesMarkup = viewerVisibleChartSeries().map((series) => {
    const paths = series.connectNulls
      ? [viewerChartConnectedPath(data, series.key, x, y)].filter(Boolean)
      : viewerChartSeparatedPaths(data, series.key, x, y);
    const pathMarkup = paths
      .map(
        (path) =>
          `<path class="viewer-chart-line" data-viewer-chart-series="${series.key}" d="${path}"></path>`,
      )
      .join('');

    const visibleDots = data
      .map((point, index) => ({ point, index }))
      .filter(({ point }) => viewerChartSeriesValue(point,series.key) != null)
      .map(({ point, index }) =>
        `<circle class="viewer-chart-dot" cx="${x(index)}" cy="${y(viewerChartSeriesValue(point,series.key))}" r="${series.key === 'timeSalePrice' ? (compact ? 3 : 4) : (compact ? 2.5 : 3)}"></circle>`,
      )
      .join('');

    return `<g class="viewer-chart-series ${series.className}">${pathMarkup}${visibleDots}</g>`;
  }).join('');

  const initialPoint = data[data.length - 1];
  const note = viewerChartNote(viewerChartMode);
  return `<div class="viewer-price-chart">${viewerChartControls()}${note ? `<p class="viewer-chart-note">${esc(note)}</p>` : ''}${viewerDownloadMin()}${viewerChartLegend()}${viewerChartReadout(initialPoint)}<div class="viewer-chart-wrap"><svg class="viewer-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="価格推移グラフ">${yTicks}${xTicks}${branches}${seriesMarkup}<line class="viewer-chart-crosshair" x1="${x(data.length - 1)}" x2="${x(data.length - 1)}" y1="${TOP}" y2="${plotBottom}"></line></svg><div class="viewer-chart-tooltip" hidden></div></div></div>`;
};

bindChartTooltips = function bindMainBasedViewerChart() {
  const root = document.querySelector('.viewer-price-chart');
  const wrap = root?.querySelector('.viewer-chart-wrap');
  const svg = root?.querySelector('.viewer-chart');
  const tooltip = root?.querySelector('.viewer-chart-tooltip');
  const crosshair = root?.querySelector('.viewer-chart-crosshair');
  const readout = root?.querySelector('.viewer-chart-readout');
  if (!root || !wrap || !svg || !tooltip || !crosshair || !readout) return;

  const data = viewerChartMergedData(viewerChartSourceHistories, viewerChartMode);
  const compact = matchMedia('(max-width: 760px)').matches;
  const W = compact ? 720 : 1000;
  const LEFT = compact ? 64 : 84;
  const RIGHT = compact ? 10 : 18;
  const plotWidth = W - LEFT - RIGHT;
  const pointX = (index) =>
    LEFT + (data.length <= 1 ? plotWidth / 2 : (index / (data.length - 1)) * plotWidth);

  const eventToSvgX = (event) => {
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return LEFT;
    return ((event.clientX - rect.left) / rect.width) * W;
  };

  const nearestIndex = (event) => {
    if (data.length <= 1) return 0;
    const relative = (eventToSvgX(event) - LEFT) / plotWidth;
    return Math.max(0, Math.min(data.length - 1, Math.round(relative * (data.length - 1))));
  };

  const positionTooltip = (event) => {
    if (compact) return;
    const wrapRect = wrap.getBoundingClientRect();
    const gap = 12;
    const edge = 8;
    const pointerX = event.clientX - wrapRect.left;
    const pointerY = event.clientY - wrapRect.top;
    const tooltipWidth = tooltip.offsetWidth;
    const tooltipHeight = tooltip.offsetHeight;

    let left = pointerX + gap;
    let top = pointerY + gap;

    if (left + tooltipWidth > wrapRect.width - edge) {
      left = pointerX - tooltipWidth - gap;
    }
    if (top + tooltipHeight > wrapRect.height - edge) {
      top = pointerY - tooltipHeight - gap;
    }

    left = Math.max(edge, Math.min(left, wrapRect.width - tooltipWidth - edge));
    top = Math.max(edge, Math.min(top, wrapRect.height - tooltipHeight - edge));
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  };

  const updateReadout = (point) => {
    if (!point) return;
    const label = readout.querySelector('.viewer-chart-readout-label');
    if (label) label.textContent = point.label || '取得点を選択';
    readout.querySelectorAll('.viewer-chart-readout-item').forEach((item, index) => {
      const series = viewerVisibleChartSeries()[index];
      const value = item.querySelector('strong');
      if (series && value) value.textContent = viewerChartValueLabel(point,series.key);
    });
  };

  const updateSelection = (index, event) => {
    const point = data[index];
    if (!point) return;
    updateReadout(point);

    const selectedX = pointX(index);
    crosshair.setAttribute('x1', String(selectedX));
    crosshair.setAttribute('x2', String(selectedX));
    crosshair.hidden = false;

    if (compact) {
      tooltip.hidden = true;
      return;
    }

    const rows = viewerVisibleChartSeries().map(
      (series) =>
        `<div class="viewer-chart-tooltip-row"><span class="viewer-chart-tooltip-marker ${series.className}"></span><span>${esc(series.label)}</span><strong>${esc(viewerChartValueLabel(point,series.key))}</strong></div>`,
    ).join('');
    tooltip.innerHTML = `<div class="viewer-chart-tooltip-label">${esc(point.label)}</div><div class="viewer-chart-tooltip-rows">${rows}</div>`;
    tooltip.hidden = false;
    positionTooltip(event);
  };

  const selectFromPointer = (event) => updateSelection(nearestIndex(event), event);
  svg.addEventListener('pointerenter', selectFromPointer);
  svg.addEventListener('pointermove', selectFromPointer);
  svg.addEventListener('pointerdown', selectFromPointer);
  svg.addEventListener('pointerleave', () => {
    if (!compact && matchMedia('(hover: hover)').matches) {
      tooltip.hidden = true;
      crosshair.hidden = true;
    }
  });

  root.querySelectorAll('[data-viewer-chart-mode]').forEach((button) => {
    button.addEventListener('click', () => {
      const nextMode = button.dataset.viewerChartMode;
      if (!['day', 'week', 'month'].includes(nextMode) || nextMode === viewerChartMode) return;
      viewerChartMode = nextMode;
      root.outerHTML = renderChart(viewerChartSourceHistories,viewerChartDownloadPrices,viewerChartMandarakePrices);
      bindChartTooltips();
    });
  });
};
