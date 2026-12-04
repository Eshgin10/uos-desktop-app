(() => {
  const browser = window.desktop?.browser;
  const dock = document.querySelector('#app-dock');
  const openBtn = document.querySelector('#open-chrome-app');
  const topOpenBtn = document.querySelector('#topbar-chrome-app');
  const shell = document.querySelector('#uos-browser-shell');
  const viewport = document.querySelector('#uos-browser-viewport');
  const backBtn = document.querySelector('#uos-browser-back');
  const forwardBtn = document.querySelector('#uos-browser-forward');
  const reloadBtn = document.querySelector('#uos-browser-reload');
  const homeBtn = document.querySelector('#uos-browser-home');
  const closeBtn = document.querySelector('#uos-browser-close');
  const urlForm = document.querySelector('#uos-browser-url-form');
  const urlInput = document.querySelector('#uos-browser-url');
  const titleEl = document.querySelector('#uos-browser-title');
  const progressEl = document.querySelector('#uos-browser-progress');

  if (!browser || !shell || !viewport) {
    if (dock) dock.hidden = true;
    if (topOpenBtn) topOpenBtn.hidden = true;
    return;
  }

  const DOCK_KEY = 'uos.dock.v1';
  let isOpen = false;
  let isLoading = false;
  let runningIds = [];

  function loadPinned() {
    try {
      const saved = JSON.parse(localStorage.getItem(DOCK_KEY) || '[]');
      return Array.isArray(saved)
        ? saved.filter(a => a && typeof a.id === 'string' && typeof a.webUrl === 'string').slice(0, 8)
        : [];
    } catch {
      return [];
    }
  }

  function savePinned(list) {
    try {
      localStorage.setItem(DOCK_KEY, JSON.stringify(list.slice(0, 8)));
    } catch {}
  }

  function isPinned(id) {
    const key = String(id || '').toLowerCase();
    return loadPinned().some(a => a.id.toLowerCase() === key);
  }

  function togglePin(app) {
    if (!app?.id || !app?.webUrl) return false;
    const list = loadPinned();
    const key = app.id.toLowerCase();
    const exists = list.some(a => a.id.toLowerCase() === key);
    const next = exists
      ? list.filter(a => a.id.toLowerCase() !== key)
      : [
          ...list,
          {
            id: app.id,
            name: app.name || app.id,
            webUrl: app.webUrl,
            iconUrl: app.iconUrl || '',
            glyph: app.glyph || '',
            category: app.category || '',
          },
        ].slice(0, 8);
    savePinned(next);
    renderPinnedDock();
    return !exists;
  }

  function renderPinnedDock() {
    if (!dock) return;
    dock.querySelectorAll('.dock-app-pinned').forEach(el => el.remove());
    for (const app of loadPinned()) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dock-app dock-app-pinned';
      btn.dataset.appId = app.id;
      btn.setAttribute('aria-label', `Open ${app.name} in UOS`);
      if (runningIds.includes(app.id)) btn.classList.add('is-running');

      const iconWrap = document.createElement('span');
      iconWrap.className = 'dock-app-icon';
      if (app.iconUrl) {
        const img = document.createElement('img');
        img.className = 'dock-app-img';
        img.src = app.iconUrl;
        img.alt = '';
        img.addEventListener('error', () => {
          img.remove();
          iconWrap.textContent = app.glyph || app.name.slice(0, 2).toUpperCase();
        });
        iconWrap.append(img);
      } else {
        iconWrap.textContent = app.glyph || app.name.slice(0, 2).toUpperCase();
      }

      const label = document.createElement('span');
      label.className = 'dock-app-name';
      label.textContent = app.name;

      btn.append(iconWrap, label);
      btn.addEventListener('click', () => openApp({ id: app.id, name: app.name, url: app.webUrl }));
      dock.append(btn);
    }
  }

  function currentBounds() {
    const r = viewport.getBoundingClientRect();
    return {
      x: Math.round(r.left),
      y: Math.round(r.top),
      width: Math.max(200, Math.round(r.width)),
      height: Math.max(150, Math.round(r.height)),
    };
  }

  function syncBounds() {
    if (!isOpen) return;
    browser.setBounds(currentBounds());
  }

  function applyState(state) {
    if (!state) return;
    isOpen = !!state.open;
    isLoading = !!state.loading;
    runningIds = Array.isArray(state.runningIds) ? state.runningIds : [];
    shell.hidden = !isOpen;
    document.body.classList.toggle('has-embedded-app', isOpen);
    const chromeRunning = runningIds.includes('chrome');
    openBtn?.classList.toggle('is-running', chromeRunning);
    topOpenBtn?.classList.toggle('is-running', chromeRunning);
    dock?.querySelectorAll('.dock-app-pinned').forEach(btn => {
      btn.classList.toggle('is-running', runningIds.includes(btn.dataset.appId));
    });
    if (titleEl) titleEl.textContent = state.title || state.appTitle || 'Chrome';
    if (urlInput && document.activeElement !== urlInput && state.url) {
      urlInput.value = state.url;
    }
    if (backBtn) backBtn.disabled = !state.canGoBack;
    if (forwardBtn) forwardBtn.disabled = !state.canGoForward;
    if (reloadBtn) {
      reloadBtn.textContent = isLoading ? '×' : '↻';
      reloadBtn.setAttribute('aria-label', isLoading ? 'Stop loading' : 'Reload');
      reloadBtn.title = isLoading ? 'Stop loading' : 'Reload';
    }
    if (progressEl) progressEl.classList.toggle('is-loading', isLoading);
    if (isOpen) requestAnimationFrame(syncBounds);
  }

  async function openApp({ id = 'chrome', name = 'Chrome', url } = {}) {
    shell.hidden = false;
    document.body.classList.add('has-embedded-app');
    isOpen = true;
    await new Promise(resolve => requestAnimationFrame(resolve));
    const state = await browser.open({ appId: id, title: name, url, bounds: currentBounds() });
    applyState(state);
  }

  async function closeChrome() {
    if (!isOpen) return;
    isOpen = false;
    shell.hidden = true;
    document.body.classList.remove('has-embedded-app');
    const state = await browser.close();
    applyState(state);
  }

  openBtn?.addEventListener('click', () => openApp({ id: 'chrome', name: 'Chrome' }));
  topOpenBtn?.addEventListener('click', () => (isOpen ? closeChrome() : openApp({ id: 'chrome', name: 'Chrome' })));
  closeBtn?.addEventListener('click', closeChrome);
  backBtn?.addEventListener('click', () => browser.nav('back'));
  forwardBtn?.addEventListener('click', () => browser.nav('forward'));
  reloadBtn?.addEventListener('click', () => browser.nav(isLoading ? 'stop' : 'reload'));
  homeBtn?.addEventListener('click', () => browser.nav('home'));

  urlForm?.addEventListener('submit', e => {
    e.preventDefault();
    const target = urlInput.value.trim();
    if (!target) return;
    browser.navigate(target);
    urlInput.blur();
  });

  urlInput?.addEventListener('focus', () => urlInput.select());

  document.querySelector('#menu-button')?.addEventListener('click', () => {
    if (isOpen) closeChrome();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && isOpen) closeChrome();
  });

  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(syncBounds).observe(viewport);
  }
  window.addEventListener('resize', syncBounds);
  browser.onState(applyState);

  window.UtopiaApps = { open: openApp, isPinned, togglePin, listPinned: loadPinned };
  renderPinnedDock();
})();
