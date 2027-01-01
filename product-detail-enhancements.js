(() => {
  const app = document.querySelector('#app');
  const runtime = globalThis.PricewaveViewerEnhancements;
  if (!app || typeof runtime?.register !== 'function') return;

  function collapsePriceHistory() {
    for (const section of app.querySelectorAll('section.panel.block')) {
      if (section.dataset.priceHistoryCollapsed === 'true') continue;
      const heading = section.querySelector('.section-title h2');
      if (heading?.textContent?.trim() !== '価格履歴') continue;

      const titleRow = section.querySelector('.section-title');
      const table = section.querySelector('.table-wrap');
      if (!titleRow || !table) continue;

      const rows = table.querySelectorAll('tbody tr');
      if (rows.length <= 5) {
        section.dataset.priceHistoryCollapsed = 'true';
        continue;
      }

      // Clone only the five-row preview; the original table remains unchanged.
      const preview = table.cloneNode(true);
      preview.classList.add('viewer-price-history-preview');
      preview.querySelectorAll('tbody tr').forEach((row, index) => {
        if (index >= 5) row.remove();
      });
      const note = titleRow.querySelector('.muted')?.textContent?.trim() || '';
      const details = document.createElement('details');
      details.className = 'viewer-price-history-details';

      const summary = document.createElement('summary');
      summary.className = 'viewer-price-history-summary';
      const title = document.createElement('strong');
      title.textContent = '価格履歴';
      summary.appendChild(title);
      const meta = document.createElement('span');
      meta.className = 'muted';
      const closed = document.createElement('span');
      closed.className = 'viewer-price-history-closed';
      closed.textContent = `最新5件 / ${rows.length.toLocaleString('ja-JP')}件表示対象 · 展開 ▾`;
      const open = document.createElement('span');
      open.className = 'viewer-price-history-open';
      open.textContent = `${note || '価格履歴'} · 格納 ▴`;
      meta.append(closed, open);
      summary.appendChild(meta);

      details.append(summary, table);
      section.dataset.priceHistoryCollapsed = 'true';
      section.replaceChildren(details, preview);
    }
  }

  runtime.register('product-detail-enhancements', collapsePriceHistory);
})();
