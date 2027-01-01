import { createCoseBridge, buildCosePayload, extractPlainDesc, safeExternalUrl, safePublicThumb } from './cose-bridge.js';
import { checkProtocolConformance, compileForProtocol } from './protocol-compiler.js';
import { parseMarkdownAst } from './publish.js';

export async function activate({own, signal, attach, loadProtocols, state, $, enabled, hasEditor, esc,
  isDesktopMode, desktopBridge, showToast, updateStatusBar, renderPlugins, closeFolderModal,
  closeNewArticleModal, closePalette, closeUpdateModal, copyPlainText, copyRichHtml,
  currentCompileOpts, flushPendingSave, getActiveProtocol, recordPublishedPlatforms,
  syncBrowserViewportBounds, FALLBACK_PROTOCOL, PROTOCOL_GROUP_LABELS}) {
  const coseBridge = createCoseBridge(window);
  own(() => coseBridge.destroy());
  own(() => { closePublishModal(); attach(null); });
  state.publish.coseConnected = coseBridge.isAvailable();
  function getPublishProtocols() {
    return state.protocols.length ? state.protocols : [FALLBACK_PROTOCOL];
  }

  function isAutoDeliverable(protocol) {
    if (isDesktopMode()) {
      if (Array.isArray(protocol.delivery) && !protocol.delivery.includes('desktop')) {
        return false;
      }
      if (!protocol.desktop) return false;
      const supported = state.publish.desktopSupportedIds;
      if (supported instanceof Set && supported.size > 0) {
        return supported.has(protocol.id);
      }
      return true;
    }
    if (Array.isArray(protocol.delivery) && !protocol.delivery.includes('cose')) {
      return false;
    }
    const supported = state.publish.coseSupportedIds;
    if (state.publish.coseConnected && supported instanceof Set && supported.size > 0) {
      return supported.has(protocol.coseId || protocol.id);
    }
    return true;
  }

  function isPublishEngineReady() {
    return isDesktopMode() ? true : state.publish.coseConnected;
  }

  function savePublishTargets() {
    try {
      localStorage.setItem('cde.publishTargets', JSON.stringify(Array.from(state.publish.selected)));
    } catch { /* ignore storage quota errors */ }
  }

  function getSelectedProtocols() {
    return getPublishProtocols().filter((p) => isAutoDeliverable(p) && state.publish.selected.has(p.id));
  }

  function getArticlePublicThumb() {
    const imgs = Array.isArray(state.activeManifest?.images) ? state.activeManifest.images : [];
    for (const im of imgs) {
      const candidate = safePublicThumb(im?.url || im?.src || '');
      if (candidate) return candidate;
    }
    return '';
  }

  function recomputePublishDiagnostics() {
    const ast = parseMarkdownAst($('editor').value);
    const opts = currentCompileOpts();
    const targets = getSelectedProtocols();
    const toCheck = targets.length ? targets : [getActiveProtocol()];
    let maxLocalImages = 0;
    const issues = [];
    for (const p of toCheck) {
      const compiled = compileForProtocol(ast, p, opts);
      if ((compiled.localImages || 0) > maxLocalImages) {
        maxLocalImages = compiled.localImages || 0;
      }
      const res = checkProtocolConformance(compiled, p);
      if (Array.isArray(res?.violations)) {
        for (const v of res.violations) {
          issues.push(`${p.name}：${v}`);
        }
      }
    }
    state.publish.localImages = maxLocalImages;
    state.publish.conformanceIssues = issues;
  }

  function formatRowStatusHtml(protocol) {
    if (!isAutoDeliverable(protocol)) {
      return '<span class="pub-state">仅剪贴板复制</span>';
    }

    const run = state.publish.runStatus[protocol.id];
    if (run) {
      if (run.status === 'queued') return '<span class="pub-state">等待中…</span>';
      if (run.status === 'syncing') return `<span class="pub-state run" title="${esc(run.message || '同步中…')}">${esc(run.message || '同步中…')}</span>`;
      if (run.status === 'done') {
        const safeLink = safeExternalUrl(run.draftLink || '');
        if (safeLink) {
          return `<span class="pub-state ok"><a href="${esc(safeLink)}" target="_blank" rel="noopener noreferrer">已生成草稿 ↗</a></span>`;
        }
        return `<span class="pub-state ok" title="${esc(run.message || '已完成')}">${esc(run.message || '已生成草稿')}</span>`;
      }
      if (run.status === 'cancelled') return '<span class="pub-state">已停止</span>';
      return `<span class="pub-state err" title="${esc(run.message || '同步失败')}">${esc(run.message || '同步失败')}</span>`;
    }

    const pubDate = !state.isFixture ? state.activePublished?.[protocol.id] : '';
    if (isDesktopMode()) {
      if (state.publish.probing) return '<span class="pub-state">检测本地会话…</span>';
      if (pubDate) {
        return `<span class="pub-state ok" title="已于 ${esc(pubDate)} 分发">已发 ${esc(String(pubDate).slice(5, 10) || '✓')}</span>`;
      }
      const dInfo = state.publish.desktopStatus[protocol.id];
      if (dInfo?.windowOpen) return '<span class="pub-state ok">发文窗已打开</span>';
      if (dInfo?.hasSession) return '<span class="pub-state ok">已存登录态</span>';
      return '<span class="pub-state">待登录</span>';
    }

    if (pubDate) {
      return `<span class="pub-state ok" title="已于 ${esc(pubDate)} 分发">已发 ${esc(String(pubDate).slice(5, 10) || '✓')}</span>`;
    }

    if (state.publish.coseConnected) {
      if (state.publish.checkingLogins) return '<span class="pub-state">检测登录态…</span>';
      const coseId = protocol.coseId || protocol.id;
      const info = state.publish.loginStatus[coseId];
      if (info?.loggedIn) {
        const user = info.username ? ` · ${info.username}` : '';
        return `<span class="pub-state ok" title="${esc(info.username || '已登录')}">已登录${esc(user)}</span>`;
      }
      if (info) return '<span class="pub-state">未登录（将打开登录页）</span>';
      return '<span class="pub-state">COSE 就绪</span>';
    }

    return '<span class="pub-state">待连接 COSE / 可复制</span>';
  }

  const PLATFORM_BRANDS = {
    wechat: {
      bg: '#07C160',
      svg: '<svg viewBox="0 0 24 24" fill="#fff"><path d="M9.2 4C5.2 4 2 6.8 2 10.3c0 2 1 3.7 2.7 4.9l-.7 2.1 2.4-1.2c.9.2 1.8.4 2.8.4.3 0 .6 0 .9-.1-.2-.6-.3-1.2-.3-1.9 0-3.3 3-5.9 6.7-5.9.3 0 .6 0 .9.1C16.6 6 13.2 4 9.2 4zm-2.4 5a1 1 0 1 1 0-2 1 1 0 0 1 0 2zm4.8 0a1 1 0 1 1 0-2 1 1 0 0 1 0 2z"/><path d="M22 14.5c0-2.9-2.7-5.2-6-5.2s-6 2.3-6 5.2 2.7 5.2 6 5.2c.7 0 1.4-.1 2.1-.3l1.9 1-.5-1.7c1.5-1 2.5-2.5 2.5-4.2zm-8-1a.85.85 0 1 1 0-1.7.85.85 0 0 1 0 1.7zm4 0a.85.85 0 1 1 0-1.7.85.85 0 0 1 0 1.7z"/></svg>',
    },
    baijiahao: {
      bg: '#2932E1',
      svg: '<svg viewBox="0 0 24 24" fill="#fff"><ellipse cx="7.2" cy="9.2" rx="1.9" ry="2.5"/><ellipse cx="11.2" cy="6.6" rx="1.8" ry="2.4"/><ellipse cx="15.2" cy="7.2" rx="1.8" ry="2.4"/><ellipse cx="18.2" cy="10.6" rx="1.7" ry="2.2"/><path d="M12.2 11.4c-2.6 0-5 2.2-5 4.6 0 1.6 1.2 2.6 2.9 2.6 1 0 1.6-.3 2.3-.3s1.3.3 2.2.3c1.6 0 2.8-1 2.8-2.6 0-2.4-2.5-4.6-5.2-4.6z"/></svg>',
    },
    sohu: {
      bg: '#F6A800',
      svg: '<svg viewBox="0 0 24 24" fill="#fff"><path d="M12.3 3.5c2.9 0 5.2 1.3 5.2 3.3 0 1.1-.6 1.9-1.6 2.4l-1.9-1.1c.6-.3 1-.7 1-1.2 0-.8-1.1-1.4-2.6-1.4-1.6 0-2.7.6-2.7 1.4 0 .7.8 1.2 2.4 1.6l1.7.4c2.9.7 4.4 2 4.4 4.2 0 2.6-2.4 4.4-6 4.4-3.2 0-5.7-1.4-5.9-3.8l2.5-.4c.2 1.3 1.5 2.1 3.4 2.1 1.9 0 3.2-.8 3.2-1.9 0-.9-.8-1.5-2.6-1.9l-1.7-.4C7.9 10.6 6.5 9.3 6.5 7.2c0-2.2 2.4-3.7 5.8-3.7z"/></svg>',
    },
    toutiao: {
      bg: '#F85959',
      svg: '<svg viewBox="0 0 24 24" fill="#fff"><rect x="4" y="5" width="16" height="3.2" rx="1.2"/><rect x="4" y="10.4" width="9.5" height="2.6" rx="1"/><rect x="4" y="15.2" width="16" height="2.6" rx="1"/><rect x="15.5" y="10.4" width="4.5" height="2.6" rx="1"/></svg>',
    },
    wangyihao: {
      bg: '#D43C33',
      svg: '<svg viewBox="0 0 24 24" fill="#fff"><path d="M5.5 18V6h2.7l6.6 8.2V6h2.7v12h-2.6L8.2 9.7V18H5.5z"/></svg>',
    },
    xiaohongshu: {
      bg: '#FF2442',
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 6.5A2.5 2.5 0 0 1 7 4h11.5v15H7a2.5 2.5 0 0 0-2.5 2.5V6.5z"/><path d="M7 15.5h11.5"/><path d="M9 8.5h6"/></svg>',
    },
    zhihu: {
      bg: '#0066FF',
      svg: '<svg viewBox="0 0 24 24" fill="#fff"><path d="M5.2 6h6.4v1.8H9.2v2.4h2.9v1.8H9.2c-.2 2.4-1.2 4.5-3.4 6.1l-1.3-1.5c1.7-1.2 2.6-2.8 2.8-4.6H4.6v-1.8h2.8V7.8H5.2V6zm8.3 1.2h5.9v10.2h-2v-1.1h-2v1.1h-1.9V7.2zm1.9 1.9v5.3h2V9.1h-2z"/></svg>',
    },
    juejin: {
      bg: '#1E80FF',
      svg: '<svg viewBox="0 0 24 24" fill="#fff"><path d="M12 4.2 15.6 7 12 9.8 8.4 7 12 4.2zm0 8.2 6.2-4.8 1.5 1.2L12 14.8 4.3 8.8l1.5-1.2 6.2 4.8zm0 4.6 6.2-4.8 1.5 1.2-7.7 6-7.7-6 1.5-1.2L12 17z"/></svg>',
    },
    csdn: {
      bg: '#FC5531',
      svg: '<svg viewBox="0 0 24 24" fill="#fff"><path d="M17.2 8.8a6 6 0 1 0 0 6.4l-2.1-1.4a3.5 3.5 0 1 1 0-3.6l2.1-1.4z"/></svg>',
    },
    x: {
      bg: '#111111',
      svg: '<svg viewBox="0 0 24 24" fill="#fff"><path d="M17.6 4.5h2.5l-5.5 6.3 6.5 8.7h-5.1l-4-5.2-4.5 5.2H5l5.9-6.8-6.2-8.2H9.9l3.6 4.8 4.1-4.8zm-.9 13.5h1.4L8.6 5.9H7.1l9.6 12.1z"/></svg>',
    },
  };

  const COSE_STORE_URLS = {
    chrome: 'https://chromewebstore.google.com/detail/ilhikcdphhpjofhlnbojifbihhfmmhfk',
    edge: 'https://microsoftedge.microsoft.com/addons/detail/lgjcbaepfacbaelnojpbfehnifdhajfh',
  };

  const COSE_CATEGORIES = [
    { id: 'media', label: '媒体', platforms: ['wechat', 'toutiao', 'zhihu', 'baijiahao', 'wangyihao', 'sohu', 'weibo', 'bilibili', 'sspai', 'twitter', 'douyin', 'xiaohongshu', 'rednote', 'douban', 'xueqiu'] },
    { id: 'blog', label: '博客', platforms: ['csdn', 'cnblogs', 'juejin', 'medium', 'devto', 'cto51', 'segmentfault', 'oschina', 'infoq', 'jianshu', 'wordpress', 'halo', 'substack'] },
    { id: 'cloud', label: '云与开发者', platforms: ['tencentcloud', 'aliyun', 'huaweicloud', 'huaweidev', 'qianfan', 'alipayopen', 'modelscope', 'volcengine', 'elecfans'] },
  ];

  const COSE_LOGIN_URLS = {
    wechat: 'https://mp.weixin.qq.com',
    toutiao: 'https://mp.toutiao.com',
    zhihu: 'https://www.zhihu.com/signin',
    baijiahao: 'https://baijiahao.baidu.com',
    wangyihao: 'https://mp.163.com/subscribe_v4/index.html#/article-publish',
    sohu: 'https://mp.sohu.com/mpfe/v4/login',
    weibo: 'https://passport.weibo.com/sso/signin',
    bilibili: 'https://passport.bilibili.com/login',
    sspai: 'https://sspai.com/write',
    twitter: 'https://x.com/compose/articles/edit/',
    douyin: 'https://creator.douyin.com/creator-micro/content/post/article',
    xiaohongshu: 'https://creator.xiaohongshu.com/publish/publish?from=menu&target=article',
    rednote: 'https://creator.rednote.com/',
    douban: 'https://www.douban.com/note/create',
    xueqiu: 'https://www.xueqiu.com/',
    csdn: 'https://blog.csdn.net',
    cnblogs: 'https://i.cnblogs.com/articles/edit',
    juejin: 'https://juejin.cn',
    medium: 'https://medium.com/m/signin',
    segmentfault: 'https://segmentfault.com/user/login',
    oschina: 'https://my.oschina.net/blog/write',
    cto51: 'https://blog.51cto.com/blogger/publish?&newBloger=2',
    infoq: 'https://xie.infoq.cn/draft/',
    jianshu: 'https://www.jianshu.com/sign_in',
  };

  function isNativeCoseActive() {
    return enabled('publish') && !isDesktopMode() && coseBridge?.hasNativeApi() && state.publish.coseAccounts.length > 0;
  }

  function coseAccountHandle(acc) {
    return String(acc?.displayName || acc?.username || acc?.name || '').trim();
  }

  function renderPlatformLogo(protocolId) {
    const brand = PLATFORM_BRANDS[protocolId] || {
      bg: '#555555',
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2"><circle cx="12" cy="12" r="7"/></svg>',
    };
    return `<span class="pub-logo" style="background:${brand.bg};" aria-hidden="true">${brand.svg}</span>`;
  }

  function renderPlatformIcon(id, iconUrl = '') {
    const safeIcon = safeExternalUrl(iconUrl);
    if (safeIcon) {
      return `<img class="pub-icon-img" src="${esc(safeIcon)}" alt="" referrerpolicy="no-referrer" />`;
    }
    return renderPlatformLogo(id);
  }

  function renderPublishTaskView() {
    const listEl = $('pubTaskList');
    const rows = state.publish.taskAccounts || [];
    if (!rows.length) {
      listEl.innerHTML = '<div class="pub-task-row"><div class="pub-task-status">正在准备发布任务…</div></div>';
      return;
    }
    listEl.innerHTML = rows.map((acc) => {
      const handle = coseAccountHandle(acc);
      const status = acc.status || 'uploading';
      const cls = status === 'done' ? 'ok' : (status === 'failed' ? 'err' : (status === 'uploading' ? 'run' : ''));
      let statusHtml = '等待中…';
      if (status === 'uploading') {
        statusHtml = esc(acc.msg || '正在发布到草稿箱…');
      } else if (status === 'done') {
        const link = safeExternalUrl(acc.editResp?.draftLink || acc.draftLink || '');
        statusHtml = link
          ? `发布成功 <a href="${esc(link)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">查看草稿 ↗</a>`
          : '发布成功';
      } else if (status === 'failed') {
        statusHtml = `发布失败：${esc(acc.error || acc.msg || '请检查登录态后重试')}`;
      } else if (status === 'cancelled') {
        statusHtml = '已取消';
      }
      return `
        <div class="pub-task-row">
          <div class="pub-task-head">
            ${renderPlatformIcon(acc.type || acc.id, acc.icon)}
            <span>${esc(acc.title || acc.name || acc.type)}${handle ? ` - @${esc(handle)}` : ''}</span>
          </div>
          <div class="pub-task-status ${cls}">${statusHtml}</div>
        </div>`;
    }).join('');
  }

  function renderPublishModal({ preserveFocusId = null } = {}) {
    if (!state.publish.open) return;

    const formBody = $('pubFormBody');
    const taskBody = $('pubTaskBody');
    const runBtn = $('btnRunPublish');
    const cancelBtn = $('btnCancelPublish');

    if (state.publish.taskView) {
      $('pubModalTitle').textContent = '发布进度';
      $('pubSubtitle').textContent = state.publish.syncing ? '正在同步到选定平台…' : '同步任务已完成';
      formBody.hidden = true;
      taskBody.hidden = false;
      $('pubNotice').hidden = true;
      renderPublishTaskView();
      cancelBtn.textContent = '关闭';
      if (state.publish.syncing) {
        const canCancel = isDesktopMode() || Boolean(state.publish.abortCtrl);
        if (canCancel) {
          runBtn.disabled = state.publish.stopping;
          runBtn.textContent = state.publish.stopping ? '停止中…' : '停止';
        } else {
          runBtn.disabled = true;
          runBtn.textContent = '发布中…';
        }
      } else {
        runBtn.disabled = false;
        runBtn.textContent = '完成';
      }
      return;
    }

    $('pubModalTitle').textContent = '发布';
    $('pubSubtitle').textContent = '将文章发布到多个平台';
    formBody.hidden = false;
    taskBody.hidden = true;
    cancelBtn.textContent = '取消';

    const extAlert = $('pubExtAlert');
    const nativeCose = isNativeCoseActive();

    if (isDesktopMode() || nativeCose || state.publish.coseConnected) {
      extAlert.hidden = true;
      extAlert.innerHTML = '';
    } else if (state.publish.probing) {
      extAlert.hidden = false;
      extAlert.textContent = '正在连接 COSE 发布插件…';
    } else {
      extAlert.hidden = false;
      extAlert.innerHTML = `当前浏览器未授权 <strong>COSE</strong> 开源发布插件。安装或允许当前站点访问后即可一键发布到所有平台：<a href="${COSE_STORE_URLS.chrome}" target="_blank" rel="noopener noreferrer">Chrome 商店</a> · <a href="${COSE_STORE_URLS.edge}" target="_blank" rel="noopener noreferrer">Edge 商店</a>（或直接使用 CDE 桌面版免插件发布）。`;
    }

    const container = $('pubPlatformList');

    if (nativeCose) {
      const knownTypes = new Set(COSE_CATEGORIES.flatMap((c) => c.platforms));
      const extraTypes = state.publish.coseAccounts.map((a) => a.type).filter((t) => t && !knownTypes.has(t));
      const effectiveCats = extraTypes.length
        ? [...COSE_CATEGORIES, { id: 'other', label: '其他', platforms: extraTypes }]
        : COSE_CATEGORIES;

      const html = effectiveCats.map((cat) => {
        const accounts = cat.platforms
          .map((type) => state.publish.coseAccounts.find((a) => a.type === type))
          .filter(Boolean);
        if (!accounts.length) return '';
        const collapsed = state.publish.collapsedCategories.has(cat.id);
        const signedIn = accounts.filter((a) => a.loggedIn);
        const allChecked = signedIn.length > 0 && signedIn.every((a) => a.checked);
        const chev = collapsed
          ? '<svg viewBox="0 0 24 24"><path d="m9 18 6-6-6-6"/></svg>'
          : '<svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>';
        const itemsHtml = accounts.map((acc) => {
          const handle = coseAccountHandle(acc);
          const canCheck = Boolean(acc.loggedIn);
          const canLogout = state.publish.coseLogoutPlatforms.includes(acc.type);
          const safeAvatar = safeExternalUrl(acc.avatar || '');
          const avatarHtml = safeAvatar ? `<img class="pub-avatar" src="${esc(safeAvatar)}" alt="" referrerpolicy="no-referrer" />` : '';
          let rightHtml = '';
          if (acc.isChecking) {
            rightHtml = '<span class="pub-handle">检测中…</span>';
          } else if (acc.loggedIn) {
            rightHtml = `${avatarHtml}${handle ? `<span class="pub-handle">@${esc(handle)}</span>` : ''}${canLogout ? `<button class="pub-inline-action" data-cose-logout="${esc(acc.type)}" type="button">退出登录</button>` : ''}`;
          } else {
            const loginUrl = safeExternalUrl(acc.home || COSE_LOGIN_URLS[acc.type] || '');
            rightHtml = loginUrl
              ? `<a class="pub-inline-action" href="${esc(loginUrl)}" target="_blank" rel="noopener noreferrer">登录</a>`
              : '<span class="pub-handle">未登录</span>';
          }
          return `
            <div class="pub-item">
              <input type="checkbox" id="pub-chk-${esc(acc.type)}" data-cose-toggle="${esc(acc.type)}" ${acc.checked && canCheck ? 'checked' : ''} ${canCheck ? '' : 'disabled'} />
              ${renderPlatformIcon(acc.type, acc.icon)}
              <label class="pub-name" for="pub-chk-${esc(acc.type)}" title="${esc(acc.title)}">${esc(acc.title)}</label>
              ${rightHtml}
            </div>`;
        }).join('');
        return `
          <div class="pub-cat">
            <div class="pub-cat-head">
              <button class="pub-cat-toggle" data-pub-cat="${esc(cat.id)}" type="button">
                ${chev}<span>${esc(cat.label)}</span><span class="pub-cat-count">(${accounts.length})</span>
              </button>
              <label class="pub-cat-all">
                <input type="checkbox" data-pub-cat-all="${esc(cat.id)}" ${allChecked ? 'checked' : ''} ${signedIn.length ? '' : 'disabled'} />
                <span>全选</span>
              </label>
            </div>
            ${collapsed ? '' : `<div class="pub-grid">${itemsHtml}</div>`}
          </div>`;
      }).join('');
      container.innerHTML = html;

      container.querySelectorAll('img.pub-avatar').forEach((img) => {
        img.addEventListener('error', () => { img.style.display = 'none'; }, { once: true });
      });

      container.querySelectorAll('[data-pub-cat]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.pubCat;
          if (state.publish.collapsedCategories.has(id)) state.publish.collapsedCategories.delete(id);
          else state.publish.collapsedCategories.add(id);
          renderPublishModal();
        });
      });
      container.querySelectorAll('[data-pub-cat-all]').forEach((chk) => {
        chk.addEventListener('change', () => {
          const cat = effectiveCats.find((c) => c.id === chk.dataset.pubCatAll);
          if (!cat) return;
          for (const acc of state.publish.coseAccounts) {
            if (cat.platforms.includes(acc.type) && acc.loggedIn) acc.checked = chk.checked;
          }
          renderPublishModal();
        });
      });
      container.querySelectorAll('[data-cose-toggle]').forEach((chk) => {
        chk.addEventListener('change', () => {
          const acc = state.publish.coseAccounts.find((a) => a.type === chk.dataset.coseToggle);
          if (acc) acc.checked = chk.checked;
          renderPublishModal({ preserveFocusId: chk.dataset.coseToggle });
        });
      });
      container.querySelectorAll('[data-cose-logout]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const type = btn.dataset.coseLogout;
          try {
            const res = await coseBridge.clearPlatformSession(type, 'zh-CN');
            if (res?.status !== 'cleared' && res?.status !== 'missing') {
              showToast('退出登录失败');
              return;
            }
            const acc = state.publish.coseAccounts.find((a) => a.type === type);
            if (acc) {
              acc.loggedIn = false;
              acc.checked = false;
            }
            renderPublishModal();
          } catch {
            showToast('退出登录失败');
          }
        });
      });

      const checkedCount = state.publish.coseAccounts.filter((a) => a.checked && a.loggedIn).length;
      runBtn.disabled = checkedCount === 0;
      runBtn.textContent = checkedCount ? `发布 (${checkedCount})` : '发布';
    } else {
      const list = getPublishProtocols();
      const validIds = new Set(list.map((p) => p.id));
      for (const id of Array.from(state.publish.selected)) {
        if (!validIds.has(id)) state.publish.selected.delete(id);
      }
      const groups = new Map();
      for (const p of list) {
        const g = p.group || 'media';
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push(p);
      }
      const html = Array.from(groups.entries()).map(([grp, items]) => {
        const deliverableItems = items.filter((p) => isAutoDeliverable(p));
        const allChecked = deliverableItems.length > 0 && deliverableItems.every((p) => state.publish.selected.has(p.id));
        const itemsHtml = items.map((p) => {
          const deliverable = isAutoDeliverable(p);
          const checked = deliverable && state.publish.selected.has(p.id) ? 'checked' : '';
          const disabled = state.publish.syncing || !deliverable ? 'disabled' : '';
          let rightHtml = '';
          if (isDesktopMode() && deliverable) {
            const dInfo = state.publish.desktopStatus[p.id];
            if (dInfo?.hasSession || dInfo?.windowOpen) {
              rightHtml = '<span class="pub-handle" style="color:var(--green);">已登录</span>';
            } else {
              rightHtml = `<button class="pub-inline-action" data-pub-open="${esc(p.id)}" type="button">登录</button>`;
            }
          } else if (state.publish.coseConnected && state.publish.loginStatus[p.coseId || p.id]?.loggedIn) {
            const info = state.publish.loginStatus[p.coseId || p.id];
            const user = info.username ? `@${info.username}` : '已登录';
            rightHtml = `<span class="pub-handle" style="color:var(--green);">${esc(user)}</span>`;
          } else {
            const loginUrl = safeExternalUrl(p.desktop?.loginUrl || COSE_LOGIN_URLS[p.coseId || p.id] || '');
            if (loginUrl) {
              rightHtml = `<a class="pub-inline-action" href="${esc(loginUrl)}" target="_blank" rel="noopener noreferrer">登录</a>`;
            }
          }
          return `
            <div class="pub-item">
              <input type="checkbox" id="pub-chk-${esc(p.id)}" data-pub-toggle="${esc(p.id)}" ${checked} ${disabled} />
              ${renderPlatformIcon(p.id)}
              <label class="pub-name" for="pub-chk-${esc(p.id)}">${esc(p.name)}</label>
              ${rightHtml}
            </div>`;
        }).join('');
        return `
          <div class="pub-cat">
            <div class="pub-cat-head">
              <span class="pub-cat-toggle">${esc(PROTOCOL_GROUP_LABELS[grp] || grp)} <span class="pub-cat-count">(${items.length})</span></span>
              <label class="pub-cat-all">
                <input type="checkbox" data-pub-grp-all="${esc(grp)}" ${allChecked ? 'checked' : ''} ${deliverableItems.length ? '' : 'disabled'} />
                <span>全选</span>
              </label>
            </div>
            <div class="pub-grid">${itemsHtml}</div>
          </div>`;
      }).join('');
      container.innerHTML = html;

      container.querySelectorAll('[data-pub-grp-all]').forEach((chk) => {
        chk.addEventListener('change', () => {
          const grp = chk.dataset.pubGrpAll;
          for (const p of list) {
            if ((p.group || 'media') === grp && isAutoDeliverable(p)) {
              if (chk.checked) state.publish.selected.add(p.id);
              else state.publish.selected.delete(p.id);
            }
          }
          savePublishTargets();
          renderPublishModal();
        });
      });
      container.querySelectorAll('[data-pub-toggle]').forEach((input) => {
        input.addEventListener('change', () => {
          const id = input.dataset.pubToggle;
          if (input.checked) state.publish.selected.add(id);
          else state.publish.selected.delete(id);
          savePublishTargets();
          renderPublishModal({ preserveFocusId: id });
        });
      });
      container.querySelectorAll('[data-pub-open]').forEach((btn) => {
        btn.addEventListener('click', () => openDesktopPlatformWindow(btn.dataset.pubOpen));
      });

      const selectedList = getSelectedProtocols();
      runBtn.disabled = !isPublishEngineReady() || selectedList.length === 0;
      runBtn.textContent = selectedList.length ? `发布 (${selectedList.length})` : '发布';
    }

    if (preserveFocusId) {
      const focusTarget = document.getElementById(`pub-chk-${preserveFocusId}`);
      if (focusTarget && !focusTarget.disabled) focusTarget.focus();
    }

    const doocs = state.plugins.find((p) => p.id === 'doocs-md');
    $('btnPubDoocs').hidden = !(doocs?.online && doocs.ui?.url);
    $('pubNotice').hidden = true;
  }

  async function openDesktopPlatformWindow(protocolId) {
    if (!desktopBridge) return;
    try {
      const res = await desktopBridge.openPlatform(protocolId);
      if (!res?.ok) {
        showToast(res?.message || '无法打开平台窗口');
        return;
      }
      await refreshPublishEngine();
    } catch {
      showToast('无法打开平台窗口');
    }
  }

  async function copyForSpecificProtocol(protocolId) {
    const protocol = getPublishProtocols().find((p) => p.id === protocolId);
    if (!protocol) return;
    const ast = parseMarkdownAst($('editor').value);
    const compiled = compileForProtocol(ast, protocol, currentCompileOpts());
    try {
      const ok = compiled.copyHtml
        ? await copyRichHtml(compiled.copyHtml, compiled.copyText)
        : await copyPlainText(compiled.copyText);
      if (!ok) {
        showToast('复制失败');
        return;
      }
      state.publish.copiedIds.add(protocol.id);
      renderPublishModal();
      showToast(`已复制「${protocol.name}」正文`);
    } catch {
      showToast('复制失败');
    }
  }

  async function refreshPublishEngine() {
    const seq = ++state.publish.probeSeq;
    state.publish.probing = true;
    renderPublishModal();

    if (isDesktopMode()) {
      try {
        const ids = getPublishProtocols().filter((p) => p.desktop).map((p) => p.id);
        const res = await desktopBridge.checkPlatforms(ids);
        if (seq !== state.publish.probeSeq) return;
        state.publish.probing = false;
        state.publish.desktopSupportedIds = Array.isArray(res?.platforms) && res.platforms.length
          ? new Set(res.platforms)
          : null;
        state.publish.desktopStatus = res?.status && typeof res.status === 'object' ? res.status : {};
        recomputePublishDiagnostics();
        renderPublishModal();
      } catch {
        if (seq !== state.publish.probeSeq) return;
        state.publish.probing = false;
        renderPublishModal();
      }
      return;
    }

    const res = await coseBridge.probe({ timeoutMs: 1200 });
    if (seq !== state.publish.probeSeq) return;
    state.publish.probing = false;
    state.publish.coseConnected = res.connected;
    state.publish.coseSupportedIds = res.connected && Array.isArray(res.platforms) && res.platforms.length
      ? new Set(res.platforms.map((p) => p?.id || p?.type).filter(Boolean))
      : null;
    updateStatusBar();
    if (state.view === 'plugins') renderPlugins();

    if (!res.connected) {
      state.publish.checkingLogins = false;
      state.publish.loginStatus = {};
      state.publish.coseAccounts = [];
      renderPublishModal();
      return;
    }

    if (res.mode === 'native' && Array.isArray(res.platforms)) {
      const prevChecked = new Set(state.publish.coseAccounts.filter((a) => a.checked).map((a) => a.type));
      state.publish.coseAccounts = res.platforms.map((p) => ({
        ...p,
        checked: prevChecked.has(p.type),
        loggedIn: Boolean(p.loggedIn),
        isChecking: true,
      }));
      state.publish.checkingLogins = true;
      coseBridge.getLogoutPlatforms().then((list) => {
        if (seq === state.publish.probeSeq) {
          state.publish.coseLogoutPlatforms = list;
          renderPublishModal();
        }
      }).catch(() => {});
      renderPublishModal();

      const started = coseBridge.detectAccountsProgressive({
        onAccount(account) {
          if (seq !== state.publish.probeSeq || !account?.type) return;
          const idx = state.publish.coseAccounts.findIndex((a) => a.type === account.type);
          if (idx >= 0) {
            const cur = state.publish.coseAccounts[idx];
            state.publish.coseAccounts[idx] = {
              ...account,
              checked: account.loggedIn ? cur.checked : false,
              isChecking: false,
            };
            renderPublishModal();
          }
        },
        onComplete() {
          if (seq !== state.publish.probeSeq) return;
          state.publish.checkingLogins = false;
          state.publish.coseAccounts = state.publish.coseAccounts.map((a) => (a.isChecking ? { ...a, isChecking: false } : a));
          renderPublishModal();
        },
      });
      if (!started) {
        state.publish.checkingLogins = false;
        state.publish.coseAccounts = state.publish.coseAccounts.map((a) => ({ ...a, isChecking: false }));
        renderPublishModal();
      }
      return;
    }

    state.publish.checkingLogins = true;
    recomputePublishDiagnostics();
    renderPublishModal();
    const coseIds = getPublishProtocols()
      .filter((p) => isAutoDeliverable(p))
      .map((p) => p.coseId || p.id);
    const st = await coseBridge.checkStatuses(coseIds, { timeoutMs: 15000 });
    if (seq !== state.publish.probeSeq) return;
    state.publish.checkingLogins = false;
    state.publish.loginStatus = st.ok ? st.status : {};
    renderPublishModal();
  }

  function stopActivePublishSync() {
    state.publish.syncSeq += 1;
    if (state.publish.abortCtrl) {
      state.publish.abortCtrl.abort();
      state.publish.abortCtrl = null;
    }
    if (state.publish.unsubDesktopProgress) {
      state.publish.unsubDesktopProgress();
      state.publish.unsubDesktopProgress = null;
    }
    if (isDesktopMode() && state.publish.syncing) {
      desktopBridge.cancelPublish().catch(() => {});
    }
    state.publish.syncing = false;
    state.publish.stopping = false;
  }

  async function openPublishModal() {
    if (!enabled('publish') || !hasEditor()) return;
    const myOpenSeq = ++state.publish.openSeq;
    state.publish.returnFocusEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closePalette();
    closeNewArticleModal();
    closeFolderModal();
    closeUpdateModal();
    if (state.publish.syncing || state.publish.abortCtrl) {
      stopActivePublishSync();
    }
    await flushPendingSave();
    if (myOpenSeq !== state.publish.openSeq) return;

    state.publish.runStatus = {};
    state.publish.copiedIds.clear();
    state.publish.taskView = false;
    state.publish.taskAccounts = [];
    state.publish.open = true;
    recomputePublishDiagnostics();

    const rawMd = $('editor').value || '';
    $('pubThumbInput').value = getArticlePublicThumb() || '';
    $('pubTitleInput').value = ($('titleInput').value || '').trim();
    $('pubDescInput').value = extractPlainDesc(rawMd, 120);

    $('publishMask').hidden = false;
    syncBrowserViewportBounds();
    renderPublishModal();
    $('btnClosePublish')?.focus();
    await refreshPublishEngine();
  }

  function closePublishModal() {
    state.publish.openSeq += 1;
    state.publish.probeSeq += 1;
    stopActivePublishSync();
    const wasOpen = state.publish.open;
    state.publish.probing = false;
    state.publish.checkingLogins = false;
    state.publish.open = false;
    $('publishMask').hidden = true;
    syncBrowserViewportBounds();
    if (wasOpen && state.publish.returnFocusEl?.isConnected) {
      state.publish.returnFocusEl.focus();
    }
    state.publish.returnFocusEl = null;
  }

  function applyPublishPreset(preset) {
    if (state.publish.syncing) return;
    const list = getPublishProtocols().filter((p) => isAutoDeliverable(p));
    if (preset === 'all') {
      state.publish.selected = new Set(list.map((p) => p.id));
    } else if (preset === 'none') {
      state.publish.selected = new Set();
    } else {
      state.publish.selected = new Set(list.filter((p) => p.group === preset).map((p) => p.id));
    }
    savePublishTargets();
    recomputePublishDiagnostics();
    renderPublishModal();
  }

  async function runMultiPublish() {
    if (state.publish.taskView && !state.publish.syncing) {
      closePublishModal();
      return;
    }
    if (state.publish.syncing) {
      if (!state.publish.stopping) {
        state.publish.stopping = true;
        renderPublishModal();
        if (isDesktopMode()) {
          desktopBridge.cancelPublish().catch(() => {});
        } else {
          state.publish.abortCtrl?.abort();
        }
      }
      return;
    }

    const targetSlug = state.isFixture ? null : state.activeSlug;
    const rawMarkdown = $('editor').value || '';
    const title = ($('pubTitleInput')?.value || $('titleInput').value || '').trim() || '未命名稿件';
    const desc = ($('pubDescInput')?.value || '').trim() || extractPlainDesc(rawMarkdown, 120);
    const thumb = safePublicThumb(($('pubThumbInput')?.value || '').trim() || getArticlePublicThumb());
    const ast = parseMarkdownAst(rawMarkdown);
    const opts = currentCompileOpts();

    // Native window.$cose direct publish (same contract as doocs/md PostTaskDialog.vue)
    if (isNativeCoseActive()) {
      const checkedAccounts = state.publish.coseAccounts.filter((a) => a.checked && a.loggedIn);
      if (!checkedAccounts.length) {
        showToast('请先勾选已登录的发布平台');
        return;
      }
      const wechatProto = getPublishProtocols().find((p) => p.id === 'wechat') || getActiveProtocol();
      const compiledHtml = compileForProtocol(ast, wechatProto, opts);
      const wechatHtml = compiledHtml.copyHtml || compiledHtml.previewHtml || '';
      // Pre-seed system clipboard inside the click gesture so COSE's paste-based
      // editors (e.g. WeChat MP) never fall back to stale user clipboard text.
      if (wechatHtml) {
        await copyRichHtml(wechatHtml, compiledHtml.copyText || rawMarkdown).catch(() => {});
      }
      const taskData = {
        post: {
          title,
          content: wechatHtml,
          body: wechatHtml,
          wechatHtml,
          markdown: rawMarkdown,
          thumb,
          desc,
        },
        accounts: checkedAccounts,
      };

      const mySyncSeq = ++state.publish.syncSeq;
      state.publish.syncing = true;
      state.publish.stopping = false;
      state.publish.taskView = true;
      state.publish.taskAccounts = checkedAccounts.map((a) => ({ ...a, status: 'uploading', msg: '正在发布…' }));
      renderPublishModal();

      try {
        await coseBridge.addTask(
          taskData,
          (statusObj) => {
            if (mySyncSeq !== state.publish.syncSeq) return;
            if (Array.isArray(statusObj?.accounts)) {
              state.publish.taskAccounts = statusObj.accounts;
              renderPublishModal();
            }
          },
          () => {
            if (mySyncSeq !== state.publish.syncSeq) return;
            state.publish.syncing = false;
            state.publish.stopping = false;
            const doneIds = (state.publish.taskAccounts || [])
              .filter((a) => a.status === 'done' && a.type)
              .map((a) => a.type);
            if (doneIds.length && targetSlug) {
              recordPublishedPlatforms(targetSlug, doneIds);
            }
            renderPublishModal();
          },
        );
      } catch (err) {
        if (mySyncSeq === state.publish.syncSeq) {
          state.publish.syncing = false;
          state.publish.taskAccounts = checkedAccounts.map((a) => ({
            ...a,
            status: 'failed',
            error: err?.message || '发布失败',
          }));
          renderPublishModal();
        }
      }
      return;
    }

    if (!isPublishEngineReady()) {
      showToast('请先授权 COSE 浏览器扩展或使用 CDE 桌面版');
      return;
    }
    const targets = getSelectedProtocols();
    if (!targets.length) {
      showToast('请先勾选至少一个发布平台');
      return;
    }

    const desktop = isDesktopMode();
    const tasks = targets.map((protocol) => {
      const compiled = compileForProtocol(ast, protocol, opts);
      const mdVariant = protocol.format === 'html'
        ? compileForProtocol(ast, { ...protocol, format: 'markdown' }, opts)
        : null;
      const effectiveCompiled = desktop
        ? {
            ...compiled,
            copyHtml: protocol.format === 'html' ? compiled.previewHtml : compiled.copyHtml,
            copyText: protocol.format === 'markdown' ? (compiled.desktopMarkdown || compiled.copyText) : compiled.copyText,
          }
        : compiled;
      const safeMarkdown = mdVariant
        ? (desktop ? (mdVariant.desktopMarkdown || mdVariant.copyText) : mdVariant.copyText)
        : '';
      const payload = buildCosePayload(protocol, effectiveCompiled, { title, desc, safeMarkdown, thumb });
      if (desktop) {
        payload.content.fallbackHtml = compiled.copyHtml || '';
        payload.content.fallbackMarkdown = mdVariant ? mdVariant.copyText : compiled.copyText;
      }
      return {
        id: protocol.id,
        name: protocol.name,
        platformId: payload.platformId,
        content: payload.content,
      };
    });

    state.publish.runStatus = {};
    state.publish.taskView = true;
    state.publish.taskAccounts = tasks.map((t) => ({
      id: t.id,
      type: t.id,
      title: t.name,
      status: 'uploading',
      msg: '等待中…',
    }));
    for (const t of tasks) {
      state.publish.runStatus[t.id] = { status: 'queued', message: '等待中…', draftLink: '' };
    }

    const mySyncSeq = ++state.publish.syncSeq;
    state.publish.syncing = true;
    state.publish.stopping = false;

    const onProgress = (item) => {
      if (mySyncSeq !== state.publish.syncSeq || !item?.id) return;
      state.publish.runStatus[item.id] = {
        status: item.status,
        message: item.message,
        draftLink: item.draftLink || '',
      };
      const row = state.publish.taskAccounts.find((a) => a.id === item.id);
      if (row) {
        row.status = item.status === 'syncing' ? 'uploading' : item.status;
        row.msg = item.message;
        row.error = item.status === 'failed' ? item.message : '';
        row.draftLink = item.draftLink || '';
      }
      renderPublishModal();
    };

    let results = [];
    try {
      if (isDesktopMode()) {
        state.publish.unsubDesktopProgress?.();
        state.publish.unsubDesktopProgress = desktopBridge.onPublishProgress(onProgress);
        renderPublishModal();
        results = await desktopBridge.publishMany(tasks);
      } else {
        const abortCtrl = new AbortController();
        state.publish.abortCtrl = abortCtrl;
        renderPublishModal();
        results = await coseBridge.syncMany(tasks, { signal: abortCtrl.signal, onProgress });
      }
      if (mySyncSeq !== state.publish.syncSeq) return;
      const okCount = results.filter((r) => r.status === 'done').length;
      const doneIds = results.filter((r) => r.status === 'done' && r.id).map((r) => r.id);
      if (doneIds.length && targetSlug) {
        recordPublishedPlatforms(targetSlug, doneIds);
      }
      const failCount = results.filter((r) => r.status === 'failed').length;
      const cancelCount = results.filter((r) => r.status === 'cancelled').length;
      if (cancelCount > 0) {
        showToast(`已停止同步（成功 ${okCount}，失败 ${failCount}，取消 ${cancelCount}）`, 2600);
      } else if (failCount > 0) {
        showToast(`同步完成：成功 ${okCount}，失败 ${failCount}`, 2600);
      } else if (isDesktopMode()) {
        showToast(`已全部填入发文窗（${okCount} 个平台），请核对后发布`, 2600);
      } else {
        showToast(`已全部同步至草稿箱（${okCount} 个平台）`, 2400);
      }
    } catch (err) {
      if (mySyncSeq === state.publish.syncSeq) {
        showToast(`发布异常：${err?.message || '请重试'}`, 2600);
      }
    } finally {
      if (mySyncSeq === state.publish.syncSeq) {
        if (state.publish.unsubDesktopProgress) {
          state.publish.unsubDesktopProgress();
          state.publish.unsubDesktopProgress = null;
        }
        state.publish.syncing = false;
        state.publish.stopping = false;
        state.publish.abortCtrl = null;
        renderPublishModal();
        if (isDesktopMode() && state.publish.open) {
          refreshPublishEngine();
        }
      }
    }
  }

  coseBridge.onStateChange(isConnected => {
    if (isDesktopMode()) return;
    const prev = state.publish.coseConnected;
    state.publish.coseConnected = isConnected;
    if (!isConnected) {
      state.publish.coseSupportedIds = null;
      state.publish.loginStatus = {};
    }
    updateStatusBar();
    if (state.view === 'plugins') renderPlugins();
    if (state.publish.open && isConnected && !prev && !state.publish.probing) {
      refreshPublishEngine();
    } else if (state.publish.open) {
      renderPublishModal();
    }
  });

  attach({openPublishModal,closePublishModal,runMultiPublish,applyPublishPreset,renderPublishModal});
  await loadProtocols(signal);
}
