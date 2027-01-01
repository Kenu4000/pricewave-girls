(() => {
  'use strict';

  const ownScript = document.currentScript ||
    document.querySelector('script[src*="/jan-scanner/scanner.js"]') ||
    document.querySelector('script[src*="jan-scanner/scanner.js"]');
  const decoderUrl = new URL('zxing-browser.min.js', ownScript?.src || document.baseURI).href;
  let decoderPromise = null;
  let active = null;

  function normalize(value) {
    const code = String(value ?? '').normalize('NFKC').replace(/[\s-]/gu, '');
    if (!/^(?:\d{8}|\d{13})$/.test(code) || /^0+$/.test(code)) return null;
    const sum = [...code].reduce((total, digit, i) =>
      total + Number(digit) * ((code.length - 1 - i) % 2 === 0 ? 1 : 3), 0);
    return sum % 10 === 0 ? code : null;
  }

  function matches(products, code) {
    const normalized = normalize(code);
    if (!normalized) return [];
    return (Array.isArray(products) ? products : []).filter(product =>
      Number.isSafeInteger(Number(product?.id)) && Number(product.id) > 0 &&
      normalize(product.janCode) === normalized);
  }

  function loadDecoder() {
    if (globalThis.ZXingBrowser?.BrowserMultiFormatReader) return Promise.resolve(globalThis.ZXingBrowser);
    if (!decoderPromise) {
      decoderPromise = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = decoderUrl;
        script.onload = () => {
          if (globalThis.ZXingBrowser?.BrowserMultiFormatReader) resolve(globalThis.ZXingBrowser);
          else reject(new Error('JAN読み取りライブラリを読み込めません。'));
        };
        script.onerror = () => {
          script.remove();
          reject(new Error('JAN読み取りライブラリを読み込めません。'));
        };
        document.head.append(script);
      }).catch(error => {
        decoderPromise = null;
        throw error;
      });
    }
    return decoderPromise;
  }

  function stopTracks(stream) {
    for (const track of stream?.getTracks() || []) {
      try { track.stop(); } catch {}
    }
  }

  function stopCamera(session) {
    session.generation += 1;
    try { session.controls?.stop(); } catch {}
    session.controls = null;
    stopTracks(session.stream);
    session.stream = null;
    if (session.video) {
      session.video.srcObject = null;
      session.video.remove();
      session.video = null;
    }
    session.preview.hidden = true;
    session.switchCamera.disabled = false;
  }

  function close(session = active) {
    if (!session) return;
    if (active === session) active = null;
    session.closed = true;
    stopCamera(session);
    try { if (session.dialog.open) session.dialog.close(); } catch {}
    session.dialog.remove();
    if (session.trigger?.isConnected) session.trigger.focus({ preventScroll: true });
  }

  function status(session, text) {
    session.status.textContent = text;
  }

  function makeVideo(session) {
    const video = document.createElement('video');
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.setAttribute('muted', '');
    session.preview.prepend(video);
    session.video = video;
    session.preview.hidden = false;
    return video;
  }

  function cameraError(error) {
    if (error?.name === 'NotAllowedError' || error?.name === 'PermissionDeniedError') {
      return 'カメラの利用が許可されていません。ブラウザの権限設定を確認するか、JANを入力してください。';
    }
    if (error?.name === 'NotFoundError' || error?.name === 'OverconstrainedError') {
      return '利用できるカメラが見つかりません。別のカメラを選ぶか、JANを入力してください。';
    }
    if (error?.name === 'NotReadableError') {
      return 'カメラを起動できません。他のアプリで使用していないか確認してください。';
    }
    return 'カメラを起動できません。JANを手入力することもできます。';
  }

  async function startCamera(session) {
    if (session.closed || session.resolving) return;
    stopCamera(session);
    session.results.replaceChildren();
    session.restart.hidden = true;
    session.switchCamera.disabled = true;
    const generation = session.generation;
    const facing = session.facing;
    session.switchCamera.textContent = facing === 'user' ? '外カメラに切替' : '内カメラに切替';
    if (!navigator.mediaDevices?.getUserMedia) {
      status(session, 'カメラはHTTPSまたはlocalhostで利用できます。JANを入力してください。');
      session.switchCamera.disabled = false;
      session.restart.hidden = false;
      return;
    }
    status(session, 'カメラを起動しています…');
    const video = makeVideo(session);
    try {
      // Called directly from the user's click, so Safari can request permission.
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      if (session.closed || generation !== session.generation) {
        stopTracks(stream);
        return;
      }
      session.stream = stream;
      const zx = await loadDecoder();
      if (session.closed || generation !== session.generation) return;
      const reader = new zx.BrowserMultiFormatReader(undefined, {
        delayBetweenScanAttempts: 180,
        delayBetweenScanSuccess: 500,
      });
      reader.possibleFormats = [zx.BarcodeFormat.EAN_13, zx.BarcodeFormat.EAN_8];
      const controls = await reader.decodeFromStream(stream, video, (result, _error, scanControls) => {
        if (!result || session.closed || generation !== session.generation || session.resolving) return;
        const code = normalize(result.getText());
        if (!code) return;
        session.controls = scanControls;
        void accept(session, code);
      });
      if (session.closed || generation !== session.generation) {
        try { controls.stop(); } catch {}
        return;
      }
      session.controls = controls;
      session.switchCamera.disabled = false;
      status(session, 'バーコードを横向きに枠内へ合わせてください。');
    } catch (error) {
      if (session.closed || generation !== session.generation) return;
      stopCamera(session);
      status(session, cameraError(error));
      session.restart.hidden = false;
    }
  }

  async function findProducts(mode, code) {
    if (mode === 'viewer') {
      if (typeof globalThis.pricewaveViewerJanMatches === 'function') {
        return globalThis.pricewaveViewerJanMatches(code);
      }
      // Compatibility with public snapshots and older versions of the viewer.
      const url = new URL('../data/products.json', ownScript?.src || document.baseURI);
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) throw new Error('商品データを読み込めません。');
      return matches((await response.json()).products, code);
    }
    const response = await fetch(`/api/products/jan?code=${encodeURIComponent(code)}`, { cache: 'no-store' });
    if (!response.ok) throw new Error('商品データを読み込めません。');
    return (await response.json()).products || [];
  }

  function navigate(session, id) {
    const productId = Number(id);
    if (!Number.isSafeInteger(productId) || productId <= 0) return;
    const mode = session.mode;
    close(session);
    if (mode === 'viewer') location.hash = `#/products/${productId}`;
    else location.assign(`/products/${productId}`);
  }

  function renderMatches(session, products) {
    const unique = [...new Map(products.filter(product => Number.isSafeInteger(Number(product?.id)) && Number(product.id) > 0)
      .map(product => [Number(product.id), product])).values()];
    if (unique.length === 1) {
      navigate(session, unique[0].id);
      return;
    }
    session.restart.hidden = false;
    if (!unique.length) {
      status(session, '一致する商品が見つかりません。商品未登録、JAN未取得、公開データ更新前の可能性があります。');
      return;
    }

    status(session, `同じJANの商品が${unique.length}件あります。商品を選んでください。`);
    for (const product of unique) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'jan-scan-match';
      const title = document.createElement('strong');
      title.textContent = String(product.title || `商品 ${product.id}`);
      const info = document.createElement('span');
      info.textContent = [product.manufacturer, product.releaseDate, product.condition || (product.conditionRank === 'B' ? 'ランクB' : ''), `ID ${product.id}`].filter(Boolean).join(' · ');
      button.append(title, info);
      button.addEventListener('click', () => navigate(session, product.id));
      session.results.append(button);
    }
  }

  async function accept(session, raw) {
    if (session.closed || session.resolving) return;
    const code = normalize(raw);
    if (!code) {
      status(session, '正しい8桁または13桁のJANを入力してください。');
      return;
    }
    session.resolving = true;
    stopCamera(session);
    session.switchCamera.disabled = true;
    session.restart.hidden = true;
    session.search.disabled = true;
    session.results.replaceChildren();
    session.input.value = code;
    status(session, `JAN ${code} を検索しています…`);
    try {
      const products = await findProducts(session.mode, code);
      if (!session.closed) renderMatches(session, Array.isArray(products) ? products : []);
    } catch {
      if (!session.closed) {
        status(session, '商品データを読み込めませんでした。通信状況を確認して、再度検索してください。');
        session.restart.hidden = false;
      }
    } finally {
      session.resolving = false;
      session.switchCamera.disabled = false;
      session.search.disabled = false;
    }
  }

  function open(trigger) {
    if (active) close(active);
    const dialog = document.createElement('dialog');
    dialog.className = 'jan-scan-dialog';
    dialog.setAttribute('aria-labelledby', 'jan-scan-title');
    dialog.innerHTML = `
      <div class="jan-scan-header">
        <h2 id="jan-scan-title">JAN読み取り</h2>
        <button type="button" class="jan-scan-close" aria-label="閉じる">×</button>
      </div>
      <div class="jan-scan-preview" hidden><div class="jan-scan-target" aria-hidden="true"></div></div>
      <p class="jan-scan-status" role="status" aria-live="polite"></p>
      <div class="jan-scan-actions">
        <button type="button" class="jan-scan-switch">外カメラに切替</button>
        <button type="button" class="jan-scan-restart" hidden>再読み取り</button>
      </div>
      <form class="jan-scan-manual">
        <label for="jan-scan-input">JANを手入力</label>
        <div><input id="jan-scan-input" inputmode="numeric" autocomplete="off" placeholder="8桁・13桁" type="text"><button type="submit">検索</button></div>
      </form>
      <div class="jan-scan-results"></div>`;
    const session = {
      trigger, dialog, mode: trigger.dataset.janScan,
      preview: dialog.querySelector('.jan-scan-preview'),
      status: dialog.querySelector('.jan-scan-status'),
      switchCamera: dialog.querySelector('.jan-scan-switch'),
      restart: dialog.querySelector('.jan-scan-restart'),
      input: dialog.querySelector('#jan-scan-input'),
      search: dialog.querySelector('.jan-scan-manual button'),
      results: dialog.querySelector('.jan-scan-results'),
      facing: 'user', generation: 0, stream: null, controls: null, video: null,
      closed: false, resolving: false,
    };
    active = session;
    dialog.querySelector('.jan-scan-close').addEventListener('click', () => close(session));
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(session); });
    dialog.addEventListener('close', () => { if (!session.closed) close(session); });
    session.switchCamera.addEventListener('click', () => {
      session.facing = session.facing === 'user' ? 'environment' : 'user';
      void startCamera(session);
    });
    session.restart.addEventListener('click', () => { void startCamera(session); });
    dialog.querySelector('.jan-scan-manual').addEventListener('submit', event => {
      event.preventDefault();
      void accept(session, session.input.value);
    });
    document.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    void startCamera(session);
  }

  document.addEventListener('click', event => {
    const trigger = event.target?.closest?.('button[data-jan-scan]');
    if (!trigger) return;
    event.preventDefault();
    open(trigger);
  });
  // Camera frames are processed locally. Stop all camera tracks on close/navigation.
  globalThis.addEventListener('pagehide', () => close());
  globalThis.addEventListener('hashchange', () => close());
  globalThis.addEventListener('popstate', () => close());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && active?.stream) {
      stopCamera(active);
      active.restart.hidden = false;
      status(active, 'カメラを停止しました。再読み取りしてください。');
    }
  });

  globalThis.PricewaveJanScanner = { normalize, matches };
})();
