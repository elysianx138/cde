const THEMES = [
  { id: 'editorial', label: '简约黑白' },
  { id: 'amber', label: '外刊暗金' },
  { id: 'emerald', label: '静谧绿' },
];

const state = {
  articles: [],
  activeSlug: null,
  activeTitle: '',
  platform: 'wechat',
  plugins: [],
  themeIdx: 0,
  dirty: false,
  saveTimer: null,
  aiPinned: false,
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function showToast(msg, ms = 1800) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => { el.hidden = true; }, ms);
}

function logHarness(line) {
  const ts = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  state.harnessLogs.unshift(`[${ts}] ${line}`);
  if (state.harnessLogs.length > 40) state.harnessLogs.pop();
}

function formatInline(raw) {
  let s = escapeHtml(raw);
  // Images ![alt](https://...)
  s = s.replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g, '<img alt="$1" src="$2" />');
  // Links [text](https://...)
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  // Bold **text**
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // Inline code `text`
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  return s;
}

function stripLeadingHtmlTitle(md) {
  return md.replace(/^\s*<p[^>]*>([\s\S]*?)<\/p>\s*/i, '# $1\n\n');
}

function markdownToWechatHtml(rawMd) {
  const md = stripLeadingHtmlTitle(rawMd || '');
  const lines = md.split(/\r?\n/);
  const out = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      out.push('</ul>');
      inList = false;
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      closeList();
      continue;
    }
    if (/^---+$/.test(trimmed)) {
      closeList();
      out.push('<hr />');
      continue;
    }
    if (/^【此处插入图片/.test(trimmed)) {
      closeList();
      out.push(`<div class="img-placeholder">${escapeHtml(trimmed)}</div>`);
      continue;
    }
    if (/^######\s+/.test(trimmed)) {
      closeList();
      out.push(`<h6>${formatInline(trimmed.replace(/^######\s+/, ''))}</h6>`);
      continue;
    }
    if (/^###\s+/.test(trimmed)) {
      closeList();
      out.push(`<h3>${formatInline(trimmed.replace(/^###\s+/, ''))}</h3>`);
      continue;
    }
    if (/^##\s+/.test(trimmed)) {
      closeList();
      out.push(`<h2>${formatInline(trimmed.replace(/^##\s+/, ''))}</h2>`);
      continue;
    }
    if (/^#\s+/.test(trimmed)) {
      closeList();
      out.push(`<h1>${formatInline(trimmed.replace(/^#\s+/, ''))}</h1>`);
      continue;
    }
    if (/^>\s?/.test(trimmed)) {
      closeList();
      out.push(`<blockquote>${formatInline(trimmed.replace(/^>\s?/, ''))}</blockquote>`);
      continue;
    }
    if (/^[-*·]\s+/.test(trimmed)) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      out.push(`<li>${formatInline(trimmed.replace(/^[-*·]\s+/, ''))}</li>`);
      continue;
    }
    closeList();
    // Clean stray end marker span if present
    const cleaned = trimmed.replace(/<span[^>]*>■<\/span>/g, ' ■');
    out.push(`<p>${formatInline(cleaned)}</p>`);
  }
  closeList();
  return out.join('\n');
}

function splitForXhs(rawMd, title) {
  const clean = stripLeadingHtmlTitle(rawMd || '')
    .replace(/<[^>]+>/g, '')
    .replace(/【此处插入图片[^】]*】/g, '')
    .trim();
  const sections = clean
    .split(/\n(?=###\s+|\n---)/)
    .map((s) => s.replace(/^---\s*/, '').trim())
    .filter((s) => s.length > 15);
  return {
    title: title || '未命名笔记',
    cards: sections.slice(0, 6),
  };
}

function splitForXThread(rawMd, title) {
  const clean = stripLeadingHtmlTitle(rawMd || '')
    .replace(/<[^>]+>/g, '')
    .replace(/【此处插入图片[^】]*】/g, '')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
    .replace(/^#+\s*/gm, '')
    .replace(/^---$/gm, '')
    .trim();

  const paras = clean.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const norm = (s) => s.replace(/\s+/g, '').replace(/[，。！？、：；“”‘’]/g, '');
  const titleNorm = title ? norm(title) : '';
  if (titleNorm && paras.length && norm(paras[0]) === titleNorm) {
    paras.shift();
  }
  const tweets = [];
  let buf = title ? `${title}\n\n` : '';
  for (const p of paras) {
    if ((buf + p).length > 260 && buf.trim()) {
      tweets.push(buf.trim());
      buf = p + '\n\n';
    } else {
      buf += p + '\n\n';
    }
    if (tweets.length >= 6) break;
  }
  if (buf.trim() && tweets.length < 7) tweets.push(buf.trim());
  return tweets.length ? tweets : ['在这里输入内容，自动切分为 𝕏 Thread…'];
}

function renderPreview() {
  const stage = $('previewStage');
  const rawMd = $('editor').value;
  stage.innerHTML = `<article class="phone-wechat">${markdownToWechatHtml(rawMd)}</article>`;
}

function updateStats() {
  const text = $('editor').value || '';
  const nonWs = text.replace(/\s+/g, '').length;
  const dbg = $('aiContextDebug');
  if (dbg) {
    dbg.textContent = JSON.stringify({
      article: state.activeSlug,
      title: state.activeTitle,
      chars: nonWs,
      platformPreview: state.platform,
    }, null, 2);
  }
}

function renderSidebar() {
  const list = $('sidebarList');
  const q = ($('articleSearch').value || '').trim().toLowerCase();
  const filtered = state.articles.filter((a) =>
    !q || a.title.toLowerCase().includes(q) || a.slug.toLowerCase().includes(q)
  );
  $('articleCount').textContent = String(filtered.length);
  if (!filtered.length) {
    list.innerHTML = '<div class="empty-card">没有找到文章</div>';
    return;
  }
  list.innerHTML = filtered.map((a) => {
    const active = a.slug === state.activeSlug ? 'active' : '';
    return `
      <button class="list-item ${active}" data-slug="${escapeHtml(a.slug)}" type="button">
        <span class="list-title">${escapeHtml(a.title)}</span>
      </button>`;
  }).join('');
  list.querySelectorAll('[data-slug]').forEach((btn) => {
    btn.addEventListener('click', () => openArticle(btn.dataset.slug));
  });
}

async function loadPlugins() {
  const resp = await fetch('/api/plugins');
  const data = await resp.json();
  state.plugins = data.plugins || [];
}

async function loadArticles() {
  const resp = await fetch('/api/articles');
  const data = await resp.json();
  state.articles = data.articles || [];
  renderSidebar();
  if (!state.activeSlug && state.articles.length) {
    await openArticle(state.articles[0].slug);
  }
}

async function openArticle(slug) {
  const resp = await fetch(`/api/articles/${encodeURIComponent(slug)}`);
  if (!resp.ok) {
    showToast('无法读取该文章');
    return;
  }
  const data = await resp.json();
  state.activeSlug = data.article.slug;
  state.activeTitle = data.article.title || '';
  $('editor').value = data.article.content || '';
  state.dirty = false;
  renderSidebar();
  renderPreview();
  updateStats();
}

async function saveActiveArticle() {
  if (!state.activeSlug) return;
  const resp = await fetch(`/api/articles/${encodeURIComponent(state.activeSlug)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: state.activeTitle,
      content: $('editor').value,
    }),
  });
  if (resp.ok) {
    state.dirty = false;
    await loadArticles();
  } else {
    showToast('保存失败');
  }
}

function scheduleSave() {
  state.dirty = true;
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(saveActiveArticle, 900);
}

async function createArticle() {
  const title = prompt('新建文章标题：', '');
  if (!title || !title.trim()) return;
  const resp = await fetch('/api/articles', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: title.trim() }),
  });
  if (!resp.ok) {
    showToast('新建失败');
    return;
  }
  const data = await resp.json();
  await loadArticles();
  await openArticle(data.article.slug);
  showToast('已创建新文章');
}

function openModal(title, html) {
  $('modalTitle').textContent = title;
  $('modalBody').innerHTML = html;
  $('modalBackdrop').hidden = false;
}

function closeModal() {
  $('modalBackdrop').hidden = true;
}

function showPluginsModal() {
  const rows = state.plugins.map((p) => {
    const cls = p.status === 'online' || p.status === 'ready' ? 'online' : (p.status === 'standby' ? 'standby' : '');
    return `
      <div class="plugin-row">
        <div>
          <div class="plugin-row-title">${escapeHtml(p.name)} <span class="slot-tag">${escapeHtml(p.slot)}</span></div>
          <div class="plugin-row-desc">${escapeHtml(p.description || '')}</div>
        </div>
        <span class="status-pill ${cls}">${escapeHtml(p.status)}</span>
      </div>`;
  }).join('');
  openModal('插件与 MCP 插槽', rows || '<div class="empty-card">暂无插件</div>');
}

function showHarnessModal() {
  openModal(
    '终端 / Harness 日志',
    `<pre class="code-block">${escapeHtml(state.harnessLogs.join('\n') || '暂无日志')}</pre>`
  );
}

function showHelpModal() {
  openModal(
    '帮助',
    `<div style="font-size:13px;line-height:1.9;color:#3f3f46;">
      <div><code>Ctrl + S</code>　保存当前文章</div>
      <div><code>Ctrl + J</code>　打开 / 收起 AI 对话</div>
    </div>`
  );
}

function toggleAiDrawer(force) {
  const drawer = $('aiDrawer');
  const next = typeof force === 'boolean' ? force : !drawer.classList.contains('open');
  drawer.classList.toggle('open', next);
  drawer.setAttribute('aria-hidden', String(!next));
  if (next) $('aiInput').focus();
}

function appendAiMsg(role, text, toolSummary = null, toolPayload = null) {
  const wrap = document.createElement('div');
  wrap.className = `ai-msg ai-msg-${role}`;
  wrap.innerHTML = `<div class="ai-msg-body">${escapeHtml(text)}</div>`;
  if (toolSummary && toolPayload) {
    const det = document.createElement('details');
    det.className = 'tool-call';
    det.innerHTML = `<summary>${escapeHtml(toolSummary)}</summary><pre>${escapeHtml(toolPayload)}</pre>`;
    wrap.appendChild(det);
  }
  $('aiMessages').appendChild(wrap);
  $('aiMessages').scrollTop = $('aiMessages').scrollHeight;
}

function bindEvents() {
  $('articleSearch').addEventListener('input', renderSidebar);
  $('editor').addEventListener('input', () => {
    renderPreview();
    updateStats();
    scheduleSave();
  });

  $('btnNewArticle').addEventListener('click', createArticle);
  $('btnNewTop').addEventListener('click', createArticle);
  $('btnToggleLeft').addEventListener('click', () => $('workspace').classList.toggle('left-collapsed'));
  $('btnFormat')?.addEventListener('click', () => showToast('格式菜单（待接 Doocs 格式动作）'));
  $('btnInsert')?.addEventListener('click', () => showToast('插入菜单（待接图片 / 分割线）'));
  $('btnHelp').addEventListener('click', showHelpModal);
  $('btnCloseModal').addEventListener('click', closeModal);
  $('modalBackdrop').addEventListener('click', (e) => {
    if (e.target === $('modalBackdrop')) closeModal();
  });

  const cycleTheme = () => {
    state.themeIdx = (state.themeIdx + 1) % THEMES.length;
    const t = THEMES[state.themeIdx];
    document.body.dataset.theme = t.id;
    showToast(`预览样式：${t.label}`);
  };
  $('btnThemeCycle').addEventListener('click', cycleTheme);
  $('btnStyleMenu').addEventListener('click', cycleTheme);

  $('btnCopy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('editor').value);
      showToast('已复制 Markdown');
    } catch {
      showToast('复制失败，请手动复制');
    }
  });

  $('btnPublish').addEventListener('click', () => {
    const doocs = state.plugins.find((p) => p.id === 'doocs-md');
    if (doocs?.online && doocs.ui?.url) {
      window.open(doocs.ui.url, '_blank', 'noopener');
      showToast('已打开 Doocs 发布台');
    } else {
      showToast('Doocs (8800) 未在线，请先启动 Doocs 服务');
    }
  });

  $('aiFab').addEventListener('click', () => toggleAiDrawer());
  $('btnCloseAi').addEventListener('click', () => {
    $('workspace').classList.remove('ai-pinned');
    state.aiPinned = false;
    toggleAiDrawer(false);
  });
  $('btnPinAi').addEventListener('click', () => {
    state.aiPinned = !state.aiPinned;
    $('workspace').classList.toggle('ai-pinned', state.aiPinned);
    $('aiDrawer').classList.toggle('open', true);
    $('aiDrawer').setAttribute('aria-hidden', 'false');
    showToast(state.aiPinned ? '已固定 AI 侧栏' : '已切换为悬浮抽屉');
  });

  document.querySelectorAll('.chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      $('aiInput').value = chip.dataset.prompt;
      $('aiInput').focus();
    });
  });

  $('aiForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const prompt = $('aiInput').value.trim();
    if (!prompt) return;
    $('aiInput').value = '';
    appendAiMsg('user', prompt);
    appendAiMsg(
      'assistant',
      'v0.1 原型已就绪：已捕获当前文章与插件上下文。下一步（v0.2）将直连你本机的 Gemini / Antigravity CLI Agent 与 MCP 工具流。',
      '✓ 已组装文章上下文（点击查看）',
      JSON.stringify({ article: state.activeSlug, prompt, platform: state.platform }, null, 2)
    );
  });

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      saveActiveArticle();
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') {
      e.preventDefault();
      toggleAiDrawer();
    }
  });
}

bindEvents();
Promise.all([loadPlugins(), loadArticles()]);
