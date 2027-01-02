import { safeExternalUrl } from './cose-bridge.js';
import { platformIconPath } from './platform-icons.js';

export async function activate({own, signal, attach, state, desktopBridge, $, enabled, esc,
  isBrowserSurfaceActive, isDesktopMode, showToast, syncBrowserViewportBounds}) {
  function renderBrowserView() {
    if (!enabled('browser')) return;
    const tabsEl = $('browserTabs');
    const gridEl = $('browserLaunchGrid');
    const lpEl = $('browserLaunchpad');
    const urlInput = $('browserUrlInput');
    if (!tabsEl || !gridEl) return;

    const tabs = state.browser.tabs.length
      ? state.browser.tabs
      : [{ id: 'web-1', title: '新标签', url: '', loading: false, canGoBack: false, canGoForward: false }];
    const activeTab = tabs.find((t) => t.id === state.browser.activeTabId) || tabs[0];

    tabsEl.innerHTML = tabs.map((t) => `
      <div class="br-tab ${t.id === activeTab.id ? 'active' : ''}" data-br-tab="${esc(t.id)}" role="tab" tabindex="0">
        <span class="br-tab-title" title="${esc(t.url || t.title)}">${esc(t.loading ? '加载中…' : (t.title || '新标签'))}</span>
        <button class="br-tab-close" data-br-close="${esc(t.id)}" type="button" aria-label="关闭标签">×</button>
      </div>`).join('');

    tabsEl.querySelectorAll('[data-br-tab]').forEach((el) => {
      const activate = () => {
        if (isDesktopMode() && desktopBridge.browserActivateTab) {
          desktopBridge.browserActivateTab(el.dataset.brTab).then(applyBrowserSnapshot).catch(() => {});
        }
      };
      el.addEventListener('click', (e) => {
        if (e.target.closest('[data-br-close]')) return;
        activate();
      });
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          activate();
        }
      });
    });
    tabsEl.querySelectorAll('[data-br-close]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (isDesktopMode() && desktopBridge.browserCloseTab) {
          desktopBridge.browserCloseTab(btn.dataset.brClose).then(applyBrowserSnapshot).catch(() => {});
        }
      });
    });

    if (urlInput && document.activeElement !== urlInput) {
      urlInput.value = activeTab?.url || '';
    }
    if ($('btnBrowserBack')) $('btnBrowserBack').disabled = !activeTab?.canGoBack;
    if ($('btnBrowserFwd')) $('btnBrowserFwd').disabled = !activeTab?.canGoForward;
    if (lpEl) lpEl.hidden = Boolean(isDesktopMode() && activeTab?.url);
    const platforms = state.protocols.filter(p => p.desktop?.publishUrl);
    const groups = [
      ['内容平台', platforms.filter(p => p.group !== 'blog')],
      ['技术博客', platforms.filter(p => p.group === 'blog')],
    ];
    gridEl.innerHTML = groups.filter(([, entries]) => entries.length).map(([title, entries]) => `
      <section class="br-lp-group">
        <h3>${title}</h3>
        <div class="br-lp-grid">${entries.map(p => {
          const logo = platformIconPath(p.id);
          return `<button class="br-lp-card" data-br-open="${esc(p.desktop.publishUrl)}" type="button">
            ${logo ? `<img src="${logo}" alt="" width="24" height="24">` : ''}
            <span class="br-lp-name">${esc(p.name)}</span>
          </button>`;
        }).join('')}</div>
      </section>`).join('');

    gridEl.querySelectorAll('[data-br-open]').forEach((btn) => {
      btn.addEventListener('click', () => navigateBrowser(btn.dataset.brOpen));
    });

    syncBrowserViewportBounds();
  }

  function applyBrowserSnapshot(snapshot) {
    if (signal.aborted) return;
    if (!snapshot || !Array.isArray(snapshot.tabs)) return;
    state.browser = {
      tabs: snapshot.tabs,
      activeTabId: snapshot.activeTabId || snapshot.tabs[0]?.id || null,
    };
    if (isBrowserSurfaceActive()) renderBrowserView();
    else syncBrowserViewportBounds();
  }

  let browserErrTimer = null;
  function flashBrowserUrlError(msg) {
    const wrap = document.querySelector('#view-browser .br-url-wrap');
    const input = $('browserUrlInput');
    if (wrap) {
      wrap.classList.add('err');
      wrap.title = msg;
      clearTimeout(browserErrTimer);
      browserErrTimer = setTimeout(() => {
        wrap.classList.remove('err');
        wrap.title = '';
      }, 2400);
    }
    if (input) input.setAttribute('aria-invalid', 'true');
    showToast(msg);
  }

  async function navigateBrowser(rawInput) {
    const input = String(rawInput ?? '').trim();
    const urlInput = $('browserUrlInput');
    if (urlInput) urlInput.removeAttribute('aria-invalid');
    if (isDesktopMode() && desktopBridge?.browserNavigate) {
      try {
        const res = await desktopBridge.browserNavigate(input);
        if (res?.ok === false) {
          flashBrowserUrlError(res.error || '无法打开该地址');
          return;
        }
        if (res?.state) applyBrowserSnapshot(res.state);
      } catch {
        flashBrowserUrlError('浏览器导航失败');
      }
      return;
    }
    if (!input) return;
    let candidate = '';
    if (/^https?:\/\//i.test(input)) {
      candidate = input;
    } else if (!/\s/.test(input) && /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/.*)?$/i.test(input)) {
      candidate = `https://${input}`;
    } else if (/^[a-z][a-z0-9+.-]*:/i.test(input)) {
      flashBrowserUrlError('仅支持打开公网 HTTP/HTTPS 网址');
      return;
    } else {
      candidate = `https://www.bing.com/search?q=${encodeURIComponent(input)}`;
    }
    const safe = safeExternalUrl(candidate);
    if (!safe) { flashBrowserUrlError('仅支持打开公网 HTTP/HTTPS 网址'); return; }
    window.open(safe, '_blank', 'noopener,noreferrer');
  }


  const searchForm = $('browserLaunchSearch');
  const submitSearch = event => {
    event.preventDefault();
    const query = $('browserLaunchQuery').value.trim();
    if (query && enabled('browser')) navigateBrowser(query);
  };
  searchForm.addEventListener('submit', submitSearch);
  own(() => searchForm.removeEventListener('submit', submitSearch));
  own(() => attach(null));
  attach({renderBrowserView,navigateBrowser,applyBrowserSnapshot});
  if (desktopBridge) {
    own(desktopBridge.onBrowserUpdate(applyBrowserSnapshot));
    applyBrowserSnapshot(await desktopBridge.browserGetState());
  }
}
