import { createLiveEditor } from './live-editor.js';
import { compileForProtocol, formatProtocolSummary } from './protocol-compiler.js';
import { parseMarkdownAst } from './publish.js';

const VIEWS = ['write', 'radar', 'calendar', 'review', 'plugins', 'profile'];
const HEAT_COLORS = ['#eff2f5', '#9be9a8', '#40c463', '#30a14e', '#216e39'];
const IMG_ICON = '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="m21 15-4.5-4.5L7 20"/></svg>';

const LEGACY_PLATFORM_ALIASES = { xhs: 'xiaohongshu' };
const initialPlatform = localStorage.getItem('cde.previewPlatform') || 'wechat';

const state = {
  view: 'write',
  articles: [],
  activeSlug: null,
  activeTitle: '',
  activeManifest: null,
  isFixture: false,
  assetBaseUrl: null,
  filter: 'all',
  plugins: [],
  protocols: [],
  c7s: null,
  previewOpen: false,
  previewPlatform: LEGACY_PLATFORM_ALIASES[initialPlatform] || initialPlatform,
  editorMode: localStorage.getItem('cde.editorMode') === 'source' ? 'source' : 'live',
  saveTimer: null,
  paletteItems: [],
  paletteIdx: 0,
  heatSelectedDay: null,
};

function localDayKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function heatLevel(count) {
  if (count <= 0) return 0;
  if (count === 1) return 1;
  if (count <= 3) return 2;
  if (count <= 6) return 3;
  return 4;
}

const $ = (id) => document.getElementById(id);

function esc(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function fmtNum(n) {
  return Number(n || 0).toLocaleString('en-US');
}

function showToast(msg, ms = 1600) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => { el.hidden = true; }, ms);
}

function assetUrl(slug, file) {
  return `/api/articles/${encodeURIComponent(slug)}/asset/${encodeURIComponent(file)}`;
}

/* Live Markdown Syntax Highlighting (keeps exact text metrics with transparent textarea) */
function highlightMd(raw) {
  const lines = String(raw || '').split('\n');
  const out = lines.map((line) => {
    if (/^#{1,6}\s/.test(line)) {
      const m = line.match(/^(#{1,6}\s)(.*)$/);
      return `<span class="md-tok">${esc(m[1])}</span><span class="md-h">${esc(m[2])}</span>`;
    }
    if (/^---+$/.test(line.trim())) {
      return `<span class="md-hr">${esc(line)}</span>`;
    }
    if (/^【此处插入图片/.test(line.trim())) {
      return `<span class="md-img">${esc(line)}</span>`;
    }
    if (/^<[^>]+>/.test(line.trim())) {
      return `<span class="md-html">${esc(line)}</span>`;
    }
    let s = esc(line);
    s = s.replace(/(\*\*)([^*]+)(\*\*)/g, '<span class="md-tok">$1</span><span class="md-bold">$2</span><span class="md-tok">$3</span>');
    s = s.replace(/(\[[^\]]+\]\([^)]+\))/g, '<span class="md-link">$1</span>');
    if (/^&gt;\s?/.test(s)) return `<span class="md-quote">${s}</span>`;
    return s;
  });
  return out.join('\n') + '\n';
}

function syncEditorHighlight() {
  const val = $('editor').value;
  $('mdHighlight').innerHTML = highlightMd(val);
  // Keep textarea height in sync with highlighted content for clean outer scrolling
  $('editor').style.height = 'auto';
  const h = Math.max($('mdHighlight').scrollHeight, $('editor').scrollHeight, 520);
  $('editor').style.height = `${h}px`;
}

const PROTOCOL_GROUP_LABELS = { media: '媒体平台', blog: '技术博客', social: '社交平台' };
const FALLBACK_PROTOCOL = {
  id: 'wechat',
  name: '微信公众号',
  group: 'media',
  format: 'html',
  verified: false,
  capabilities: { dropLeadingH1: false, allowSection: true, allowFigure: true, styleMode: 'inline-rich', linkMode: 'footnote', tableMode: 'keep', codeMode: 'pre' },
};

function getActiveProtocol() {
  return state.protocols.find((p) => p.id === state.previewPlatform) || state.protocols[0] || FALLBACK_PROTOCOL;
}

function renderPreviewControls() {
  const select = $('pvPlatform');
  const list = state.protocols.length ? state.protocols : [FALLBACK_PROTOCOL];
  if (!list.some((p) => p.id === state.previewPlatform)) {
    state.previewPlatform = list[0].id;
  }
  if (select) {
    const groups = new Map();
    for (const p of list) {
      const g = p.group || 'media';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(p);
    }
    select.innerHTML = [...groups.entries()].map(([g, items]) => `
      <optgroup label="${esc(PROTOCOL_GROUP_LABELS[g] || g)}">
        ${items.map((p) => `<option value="${esc(p.id)}" ${p.id === state.previewPlatform ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
      </optgroup>`).join('');
  }
  const active = getActiveProtocol();
  const note = $('pvNote');
  if (note) {
    const text = formatProtocolSummary(active);
    note.textContent = text;
    note.title = Array.isArray(active.quirks) ? active.quirks.join('；') : text;
    note.hidden = !text;
  }
  if ($('btnCopyPlatform')) {
    const labelMap = { html: '复制排版', markdown: '复制 MD', cards: '复制卡片文案', thread: '复制 Thread' };
    $('btnCopyPlatform').textContent = labelMap[active.format] || '复制适配';
  }
}

function currentCompileOpts() {
  return {
    slug: state.activeSlug,
    manifest: state.activeManifest,
    assetBaseUrl: state.assetBaseUrl,
    title: $('titleInput').value || state.activeTitle,
  };
}

function renderPreview() {
  if (!state.previewOpen) return;
  const ast = parseMarkdownAst($('editor').value);
  const protocol = getActiveProtocol();
  const compiled = compileForProtocol(ast, protocol, currentCompileOpts());
  const card = $('previewCard');
  card.classList.remove('xhs-mode', 'x-mode');
  if (compiled.format === 'cards') card.classList.add('xhs-mode');
  else if (compiled.format === 'thread') card.classList.add('x-mode');
  card.innerHTML = compiled.previewHtml;
}

async function copyRichHtml(html, plain) {
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([plain], { type: 'text/plain' }),
        }),
      ]);
      return true;
    } catch {
      // Fall through to offscreen DOM rich-text selection copy.
    }
  }
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-99999px;top:0;opacity:0;pointer-events:none;user-select:text;';
  host.innerHTML = html;
  document.body.appendChild(host);
  const sel = window.getSelection();
  try {
    const range = document.createRange();
    range.selectNodeContents(host);
    sel?.removeAllRanges();
    sel?.addRange(range);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    sel?.removeAllRanges();
    host.remove();
  }
}

async function copyPlainText(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch { /* fallback below */ }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;left:-99999px;top:0;opacity:0;';
  document.body.appendChild(ta);
  ta.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    ta.remove();
  }
}

async function copyForCurrentPlatform() {
  const ast = parseMarkdownAst($('editor').value);
  const protocol = getActiveProtocol();
  const compiled = compileForProtocol(ast, protocol, currentCompileOpts());

  try {
    if (compiled.copyHtml) {
      const copied = await copyRichHtml(compiled.copyHtml, compiled.copyText);
      if (!copied) {
        showToast('复制失败');
        return;
      }
      showToast(
        compiled.localImages
          ? `已复制${protocol.name}适配排版（含 ${compiled.localImages} 张本地图，请上传后替换）`
          : `已复制${protocol.name}适配排版`,
        2400,
      );
      return;
    }
    const copied = await copyPlainText(compiled.copyText);
    showToast(copied ? `已复制${protocol.name}适配内容` : '复制失败');
  } catch {
    showToast('复制失败');
  }
}

const PLUGIN_SHORT_NAMES = {
  trendradar: 'Radar',
  'doocs-md': 'Doocs',
  'doocs-cose': 'Cose',
  'c7s-analytics': 'c7s',
  'agent-gemini': 'Gemini',
  'style-local': 'Style',
};

function updateStatusBar() {
  const raw = $('editor').value || '';
  const words = raw.replace(/<[^>]+>/g, '').replace(/\s+/g, '').length;
  const mins = Math.max(1, Math.round(words / 450));
  const imgs = Array.isArray(state.activeManifest?.images) ? state.activeManifest.images.length : 0;
  $('sbWords').textContent = `${fmtNum(words)} 字`;
  $('sbReadTime').textContent = `${mins} 分钟`;
  $('sbImages').textContent = `${imgs} 图`;

  $('sbPlugins').innerHTML = state.plugins.map((p) => {
    const ok = p.status === 'online' || p.status === 'ready';
    const warn = p.status === 'standby';
    const short = PLUGIN_SHORT_NAMES[p.id] || p.name || p.id;
    return `<button class="sb-plug" data-go-plugins="1" type="button"><i class="sb-dot ${ok ? 'ok' : (warn ? 'warn' : '')}"></i>${esc(short)}</button>`;
  }).join('');
  $('sbPlugins').querySelectorAll('[data-go-plugins]').forEach((b) => {
    b.addEventListener('click', () => switchView('plugins'));
  });

  $('aiCtxPre').textContent = JSON.stringify({
    article: state.activeSlug,
    title: state.activeTitle,
    words,
    images: imgs,
  }, null, 2);
}

function switchView(view) {
  if (!VIEWS.includes(view)) return;
  state.view = view;
  document.querySelectorAll('.rail-btn[data-view]').forEach((el) => {
    el.classList.toggle('active', el.dataset.view === view);
  });
  document.querySelectorAll('.view').forEach((el) => {
    el.classList.toggle('active', el.id === `view-${view}`);
  });
  if (view === 'radar') renderRadar();
  if (view === 'calendar') renderCalendar();
  if (view === 'review') renderReview();
  if (view === 'plugins') renderPlugins();
  if (view === 'profile') renderProfile();
}

function renderSheetList() {
  const q = ($('articleSearch').value || '').trim().toLowerCase();
  const filtered = state.articles.filter((a) => {
    if (state.filter === 'ready' && a.status !== 'ready') return false;
    if (state.filter === 'drafting' && a.status === 'ready') return false;
    if (!q) return true;
    return a.title.toLowerCase().includes(q) || a.slug.toLowerCase().includes(q);
  });
  $('listCount').textContent = `${filtered.length} 篇稿件`;

  $('sheetList').innerHTML = filtered.map((a) => {
    const active = a.slug === state.activeSlug ? 'active' : '';
    const thumb = a.cover
      ? `<img src="${assetUrl(a.slug, a.cover)}" alt="" loading="lazy" />`
      : IMG_ICON;
    const dotCls = a.status === 'published' ? 'published' : a.status === 'ready' ? 'ready' : '';
    return `
      <button class="sheet-row ${active}" data-slug="${esc(a.slug)}" type="button">
        <span class="thumb">${thumb}</span>
        <div class="row-body">
          <div class="row-title">${esc(a.title)}</div>
          <div class="row-meta">
            <i class="st-dot ${dotCls}"></i>
            <span>${fmtNum(a.wordCount || 0)} 字</span>
            <span>·</span>
            <span>${a.imagesCount || 0} 图</span>
            <span>·</span>
            <span>${a.updatedAt.slice(5, 10)}</span>
          </div>
        </div>
      </button>`;
  }).join('') || '<div class="empty-line">无匹配稿件</div>';

  $('sheetList').querySelectorAll('[data-slug]').forEach((btn) => {
    btn.addEventListener('click', () => openArticle(btn.dataset.slug));
  });
}

function renderRadar() {
  const plugin = state.plugins.find((p) => p.id === 'trendradar');
  const url = plugin?.ui?.url || 'http://127.0.0.1:8080';
  if (plugin?.online) {
    $('radarContainer').innerHTML = `<iframe src="${esc(url)}" title="TrendRadar"></iframe>`;
    return;
  }
  $('radarContainer').innerHTML = `
    <div class="empty-line">
      <strong>TrendRadar 未启动</strong><br/>
      直接复用开源项目 <code>sansan0/TrendRadar</code> 原生页面（端口 <code>8080</code>）。<br/>
      运行 <code>trendradar/setup-windows.bat</code> 启动后点击「重新检测」。
    </div>`;
}

function renderCalendar() {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  $('calendarMonth').textContent = `${y} 年 ${m + 1} 月`;
  const start = (new Date(y, m, 1).getDay() + 6) % 7;
  const days = new Date(y, m + 1, 0).getDate();
  const map = new Map();
  for (const a of state.articles) {
    const d = new Date(a.updatedAt);
    if (d.getFullYear() === y && d.getMonth() === m) {
      const k = d.getDate();
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(a);
    }
  }
  const cells = [];
  for (let i = 0; i < start; i++) cells.push('<div class="cal-cell"></div>');
  for (let d = 1; d <= days; d++) {
    const list = map.get(d) || [];
    cells.push(`
      <div class="cal-cell ${d === now.getDate() ? 'today' : ''}">
        <span class="cal-day">${d}</span>
        ${list.slice(0, 2).map((a) => `<button class="cal-link" data-open="${esc(a.slug)}" type="button">${esc(a.title)}</button>`).join('')}
      </div>`);
  }
  $('calendarGrid').innerHTML = cells.join('');
  $('calendarGrid').querySelectorAll('[data-open]').forEach((b) => {
    b.addEventListener('click', () => { openArticle(b.dataset.open); switchView('write'); });
  });
}

function renderReview() {
  const c7s = state.c7s;
  if (!c7s?.online) {
    $('reviewContent').innerHTML = `
      <div class="empty-line">
        <strong>c7s 本地镜像未运行</strong><br/>
        启动 <code>127.0.0.1:8810</code> 后刷新即可查看公众号与 𝕏 真实数据。
      </div>`;
    return;
  }
  const totals = c7s.data?.totals || {};
  const count = c7s.data?.articles?.length ?? 0;
  $('reviewContent').innerHTML = `
    <div class="kpi-strip">
      <div class="kpi-cell"><span class="kpi-label">已收录</span><strong class="kpi-val">${count}</strong><span class="kpi-sub">c7s</span></div>
      <div class="kpi-cell"><span class="kpi-label">累计阅读</span><strong class="kpi-val">${esc(String(totals.reads ?? '—'))}</strong><span class="kpi-sub">真实同步</span></div>
      <div class="kpi-cell"><span class="kpi-label">粉丝数</span><strong class="kpi-val">${esc(String(totals.followers ?? '—'))}</strong><span class="kpi-sub">多平台</span></div>
      <div class="kpi-cell"><span class="kpi-label">本地镜像</span><strong class="kpi-val" style="font-size:18px;padding-top:8px;">在线</strong><span class="kpi-sub">127.0.0.1:8810</span></div>
    </div>`;
}

function renderPlugins() {
  $('pluginsList').innerHTML = state.plugins.map((p) => {
    const ok = p.status === 'online' || p.status === 'ready';
    const warn = p.status === 'standby';
    const label = ok ? (p.status === 'online' ? '在线' : '就绪') : (warn ? '待启动' : '离线');
    return `
      <div class="ledger-row plugin-row">
        <div class="lg-title">${esc(p.name)}</div>
        <div class="lg-sub">${esc(p.description || '')}</div>
        <span class="lg-num">${esc(p.slot)} · ${esc(p.transport || '')}</span>
        <span class="lg-state ${ok ? 'online' : (warn ? 'warn' : '')}"><i class="sb-dot ${ok ? 'ok' : (warn ? 'warn' : '')}"></i>${label}</span>
      </div>`;
  }).join('');
}

function renderHeatDetail(byDay) {
  const box = $('heatDetail');
  const day = state.heatSelectedDay;
  if (!day) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }
  const items = byDay.get(day) || [];
  box.hidden = false;
  box.innerHTML = `
    <div class="heat-detail-head">
      <span><strong>${esc(day)}</strong> · 共 ${items.length} 篇记录</span>
      <button class="heat-clear" id="btnClearHeatDay" type="button">清除</button>
    </div>
    ${items.length
      ? items.map((a) => `
        <button class="heat-day-row" data-open="${esc(a.slug)}" type="button">
          <span class="heat-day-title">${esc(a.title)}</span>
          <span class="heat-day-meta">${fmtNum(a.wordCount || 0)} 字</span>
        </button>`).join('')
      : '<div class="empty-line" style="padding:10px 0 6px;">这一天没有本地修改记录。</div>'}`;
  $('btnClearHeatDay')?.addEventListener('click', () => {
    state.heatSelectedDay = null;
    renderProfile();
  });
  box.querySelectorAll('[data-open]').forEach((b) => {
    b.addEventListener('click', () => { openArticle(b.dataset.open); switchView('write'); });
  });
}

function renderProfile() {
  $('profileMeta').textContent = `${fmtNum(state.articles.length)} 篇本地稿件`;

  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const todayKey = localDayKey(today);

  const byDay = new Map();
  for (const a of state.articles) {
    const key = localDayKey(new Date(a.updatedAt));
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(a);
  }

  // Full 53-week GitHub grid aligned Sunday..Saturday, ending in today's week
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - today.getDay() - 52 * 7);
  const totalCols = 53;
  const cell = 11;
  const gap = 3;
  const step = cell + gap;
  const padL = 26;
  const padT = 18;
  const padR = 4;
  const padB = 4;
  const W = padL + totalCols * step + padR;
  const H = padT + 7 * step - gap + padB;

  let activeDays = 0;
  let longest = 0;
  let run = 0;
  const rects = [];
  const monthTexts = [];
  let prevMonth = -1;
  let lastLabelCol = -4;

  for (let col = 0; col < totalCols; col++) {
    let colFirstMonth = -1;
    for (let row = 0; row < 7; row++) {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + col * 7 + row);
      if (d > today) continue;
      if (colFirstMonth === -1) colFirstMonth = d.getMonth();

      const key = localDayKey(d);
      const count = (byDay.get(key) || []).length;
      if (count > 0) {
        activeDays += 1;
        run += 1;
        if (run > longest) longest = run;
      } else {
        run = 0;
      }

      const lv = heatLevel(count);
      const fill = HEAT_COLORS[lv];
      const stroke = state.heatSelectedDay === key ? '' : 'rgba(27,31,35,0.06)';
      const x = padL + col * step;
      const y = padT + row * step;
      const cls = state.heatSelectedDay === key ? 'hm-cell selected' : 'hm-cell';
      rects.push(`<rect class="${cls}" data-day="${key}" x="${x}" y="${y}" width="${cell}" height="${cell}" rx="2" fill="${fill}"${stroke ? ` stroke="${stroke}" stroke-width="1"` : ''}><title>${key} · ${count} 篇</title></rect>`);
    }

    if (colFirstMonth !== -1 && colFirstMonth !== prevMonth) {
      // Anti-collision: keep min gap between labels and skip final column edge
      if (col - lastLabelCol >= 3 && col < totalCols - 1) {
        const x = padL + col * step;
        monthTexts.push(`<text x="${x}" y="11" font-size="10" fill="#86868b">${colFirstMonth + 1}月</text>`);
        lastLabelCol = col;
      }
      prevMonth = colFirstMonth;
    }
  }

  // Current streak (continues from yesterday if nothing written yet today)
  let currentStreak = 0;
  const cursor = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  if ((byDay.get(todayKey) || []).length === 0) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (cursor >= start) {
    if ((byDay.get(localDayKey(cursor)) || []).length > 0) {
      currentStreak += 1;
      cursor.setDate(cursor.getDate() - 1);
    } else {
      break;
    }
  }

  const dayLabels = [
    [1, '一'],
    [3, '三'],
    [5, '五'],
  ].map(([row, label]) => `<text x="0" y="${padT + row * step + cell - 2}" font-size="9.5" fill="#86868b">${label}</text>`).join('');

  $('heatStats').innerHTML = `活跃 <b>${activeDays}</b> 天 · 当前连续 <b>${currentStreak}</b> 天 · 最长 <b>${longest}</b> 天`;
  $('heatChart').innerHTML = `<svg class="heat-svg" width="${W}" height="${H}" style="width:${W}px;height:${H}px" viewBox="0 0 ${W} ${H}" role="img" aria-label="近一年创作热力图">${monthTexts.join('')}${dayLabels}${rects.join('')}</svg>`;
  $('heatChart').querySelectorAll('[data-day]').forEach((el) => {
    el.addEventListener('click', () => {
      const clicked = el.dataset.day;
      state.heatSelectedDay = state.heatSelectedDay === clicked ? null : clicked;
      renderProfile();
    });
  });

  renderHeatDetail(byDay);
}

async function loadPlugins() {
  const resp = await fetch('/api/plugins');
  const data = await resp.json();
  state.plugins = data.plugins || [];
  updateStatusBar();
  if (state.view === 'radar') renderRadar();
  if (state.view === 'plugins') renderPlugins();
}

async function loadArticles() {
  const resp = await fetch('/api/articles');
  const data = await resp.json();
  state.articles = data.articles || [];
  renderSheetList();
  if (state.view === 'profile') renderProfile();
  if (!state.activeSlug && !state.isFixture && state.articles.length) {
    await openArticle(state.articles[0].slug);
  }
}

async function loadProtocols() {
  try {
    const resp = await fetch('/api/protocols');
    if (!resp.ok) return;
    const data = await resp.json();
    state.protocols = data.protocols || [];
  } catch {
    state.protocols = [];
  }
  renderPreviewControls();
  renderPreview();
}

async function loadC7s() {
  const resp = await fetch('/api/c7s/summary');
  state.c7s = await resp.json();
  if (state.view === 'review') renderReview();
}

let liveEditor = null;

function applyEditorMode({ focus = false } = {}) {
  const isLive = state.editorMode === 'live';
  $('liveEditor').hidden = !isLive;
  $('sourceEditor').hidden = isLive;
  $('btnEditorMode').classList.toggle('on', isLive);
  $('editorModeLabel').textContent = isLive ? '实时' : '源码';
  if (isLive && liveEditor) {
    liveEditor.setValue($('editor').value, { slug: state.activeSlug, manifest: state.activeManifest, assetBaseUrl: state.assetBaseUrl });
    if (focus) liveEditor.focusFirst();
  } else {
    syncEditorHighlight();
    if (focus) $('editor').focus();
  }
}

function toggleEditorMode(force) {
  const next = typeof force === 'string' ? force : (state.editorMode === 'live' ? 'source' : 'live');
  state.editorMode = next === 'source' ? 'source' : 'live';
  localStorage.setItem('cde.editorMode', state.editorMode);
  applyEditorMode({ focus: true });
}

async function flushPendingSave() {
  if (!state.saveTimer) return;
  clearTimeout(state.saveTimer);
  state.saveTimer = null;
  if (!state.isFixture && state.activeSlug) {
    await saveArticle();
  }
}

async function openArticle(slug) {
  await flushPendingSave();
  const resp = await fetch(`/api/articles/${encodeURIComponent(slug)}`);
  if (!resp.ok) { showToast('无法读取文章'); return; }
  const data = await resp.json();
  state.activeSlug = data.article.slug;
  state.activeTitle = data.article.title || '';
  state.activeManifest = data.article.manifest || null;
  state.isFixture = false;
  state.assetBaseUrl = null;
  $('titleInput').value = state.activeTitle;
  $('editor').value = data.article.content || '';
  $('saveState').textContent = '已保存';
  $('saveState').classList.remove('dirty');
  if (liveEditor) {
    liveEditor.setValue($('editor').value, { slug: state.activeSlug, manifest: state.activeManifest, assetBaseUrl: null });
  }
  syncEditorHighlight();
  renderSheetList();
  if (state.view === 'profile') renderProfile();
  renderPreview();
  updateStatusBar();
}

async function openAcidTestFixture() {
  await flushPendingSave();
  try {
    const resp = await fetch('/api/fixture/kitchen-sink');
    if (!resp.ok) { showToast('无法加载基准测试稿'); return; }
    const data = await resp.json();
    state.activeSlug = null;
    state.activeTitle = data.article.title || '';
    state.activeManifest = data.article.manifest || null;
    state.isFixture = true;
    state.assetBaseUrl = data.article.assetBaseUrl || '/api/fixture/asset';
    $('titleInput').value = state.activeTitle;
    $('editor').value = data.article.content || '';
    $('saveState').textContent = '基准样本（只读）';
    $('saveState').classList.remove('dirty');
    if (liveEditor) {
      liveEditor.setValue($('editor').value, { slug: null, manifest: state.activeManifest, assetBaseUrl: state.assetBaseUrl });
    }
    syncEditorHighlight();
    renderSheetList();
    switchView('write');
    togglePreview(true);
    updateStatusBar();
    showToast('已加载内置排版基准稿（只读，不写入你的稿件目录）', 2400);
  } catch {
    showToast('无法加载基准测试稿');
  }
}

async function saveArticle() {
  clearTimeout(state.saveTimer);
  state.saveTimer = null;
  if (state.isFixture) {
    $('saveState').textContent = '基准样本（只读）';
    $('saveState').classList.remove('dirty');
    return;
  }
  const targetSlug = state.activeSlug;
  if (!targetSlug) return;
  const targetTitle = $('titleInput').value;
  const targetContent = $('editor').value;
  $('saveState').textContent = '保存中…';
  try {
    const resp = await fetch(`/api/articles/${encodeURIComponent(targetSlug)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: targetTitle, content: targetContent }),
    });
    const stillActive = state.activeSlug === targetSlug && !state.isFixture;
    if (resp.ok) {
      if (stillActive) {
        state.activeTitle = targetTitle;
        $('saveState').textContent = '已保存';
        $('saveState').classList.remove('dirty');
      }
      await loadArticles();
    } else if (stillActive) {
      $('saveState').textContent = '保存失败';
    }
  } catch {
    if (state.activeSlug === targetSlug && !state.isFixture) {
      $('saveState').textContent = '保存失败';
    }
  }
}

function scheduleSave() {
  if (state.isFixture) {
    $('saveState').textContent = '基准样本（只读）';
    return;
  }
  $('saveState').textContent = '未保存';
  $('saveState').classList.add('dirty');
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(saveArticle, 800);
}

function closeNewArticleModal() {
  $('newArticleMask').hidden = true;
}

function createArticle() {
  closePalette();
  $('newArticleMask').hidden = false;
  $('newArticleInput').value = '';
  $('newArticleInput').focus();
}

async function submitNewArticle(e) {
  e.preventDefault();
  const title = ($('newArticleInput').value || '').trim();
  if (!title) {
    $('newArticleInput').focus();
    return;
  }
  closeNewArticleModal();
  try {
    const resp = await fetch('/api/articles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    });
    if (!resp.ok) { showToast('新建失败'); return; }
    const data = await resp.json();
    await loadArticles();
    await openArticle(data.article.slug);
    switchView('write');
    showToast('已新建稿件');
  } catch {
    showToast('新建失败');
  }
}

function togglePreview(force) {
  state.previewOpen = typeof force === 'boolean' ? force : !state.previewOpen;
  $('previewPane').hidden = !state.previewOpen;
  $('editorSplit').classList.toggle('with-preview', state.previewOpen);
  $('btnTogglePreview').classList.toggle('on', state.previewOpen);
  renderPreview();
  syncEditorHighlight();
}

function toggleAi(force) {
  const next = typeof force === 'boolean' ? force : !$('aiDrawer').classList.contains('open');
  $('aiDrawer').classList.toggle('open', next);
  $('aiDrawer').setAttribute('aria-hidden', String(!next));
  if (next) { updateStatusBar(); $('aiInput').focus(); }
}

/* Zed Command Palette */
function buildCommands() {
  const cmds = [
    { label: '切换到：写作', grp: '视图', key: '1', run: () => switchView('write') },
    { label: '切换到：热点 (TrendRadar)', grp: '视图', key: '2', run: () => switchView('radar') },
    { label: '切换到：日历', grp: '视图', key: '3', run: () => switchView('calendar') },
    { label: '切换到：复盘 (c7s)', grp: '视图', key: '4', run: () => switchView('review') },
    { label: '切换到：插件', grp: '视图', key: '5', run: () => switchView('plugins') },
    { label: '切换到：我的', grp: '视图', key: '6', run: () => switchView('profile') },
    { label: '新建稿件', grp: '操作', key: '', run: createArticle },
    { label: '保存当前稿件', grp: '操作', key: 'Ctrl S', run: saveArticle },
    { label: '切换实时预览 / 源码模式', grp: '操作', key: 'Ctrl E', run: () => { switchView('write'); toggleEditorMode(); } },
    { label: '开关手机预览', grp: '操作', key: 'Ctrl P', run: () => { switchView('write'); togglePreview(); } },
    { label: '打开排版基准测试稿（Acid Test）', grp: '操作', key: '', run: openAcidTestFixture },
    { label: '收起 / 展开稿件列表', grp: '操作', key: 'Ctrl B', run: () => $('view-write').classList.toggle('collapsed') },
    { label: '打开 / 收起 AI 对话', grp: '操作', key: 'Ctrl J', run: () => toggleAi() },
    { label: '复制 Markdown', grp: '操作', key: '', run: () => $('btnCopyMd').click() },
  ];
  for (const a of state.articles) {
    cmds.push({ label: a.title, grp: '稿件', key: '', run: () => { openArticle(a.slug); switchView('write'); } });
  }
  return cmds;
}

function renderPalette() {
  const q = ($('paletteInput').value || '').trim().toLowerCase();
  const all = buildCommands();
  state.paletteItems = q ? all.filter((x) => x.label.toLowerCase().includes(q) || x.grp.includes(q)) : all.slice(0, 14);
  state.paletteIdx = Math.min(state.paletteIdx, Math.max(0, state.paletteItems.length - 1));
  $('paletteList').innerHTML = state.paletteItems.map((it, i) => `
    <button class="pal-item ${i === state.paletteIdx ? 'selected' : ''}" data-idx="${i}" type="button">
      <span>${esc(it.label)}</span>
      <span class="pal-grp">${esc(it.grp)}</span>
      ${it.key ? `<kbd>${esc(it.key)}</kbd>` : ''}
    </button>`).join('') || '<div class="empty-line" style="padding:20px;">无匹配项</div>';
  $('paletteList').querySelectorAll('[data-idx]').forEach((el) => {
    el.addEventListener('click', () => runPalette(Number(el.dataset.idx)));
  });
}

function runPalette(idx) {
  const it = state.paletteItems[idx];
  if (!it) return;
  closePalette();
  it.run();
}

function openPalette() {
  closeNewArticleModal();
  $('paletteMask').hidden = false;
  $('paletteInput').value = '';
  state.paletteIdx = 0;
  renderPalette();
  $('paletteInput').focus();
}

function closePalette() { $('paletteMask').hidden = true; }

function bindEvents() {
  document.querySelectorAll('.rail-btn[data-view]').forEach((b) => {
    b.addEventListener('click', () => switchView(b.dataset.view));
  });
  document.querySelectorAll('.mini-filter').forEach((b) => {
    b.addEventListener('click', () => {
      document.querySelectorAll('.mini-filter').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      state.filter = b.dataset.filter;
      renderSheetList();
  if (state.view === 'profile') renderProfile();
    });
  });

  $('cmdBtn').addEventListener('click', openPalette);
  $('sbCmd').addEventListener('click', openPalette);
  $('aiBtn').addEventListener('click', () => toggleAi());
  $('btnCloseAi').addEventListener('click', () => toggleAi(false));

  $('btnNewArticle').addEventListener('click', createArticle);
  $('articleSearch').addEventListener('input', renderSheetList);
  $('btnToggleSheets').addEventListener('click', () => $('view-write').classList.toggle('collapsed'));
  liveEditor = createLiveEditor($('liveEditor'), {
    onChange(nextMd) {
      $('editor').value = nextMd;
      renderPreview();
      updateStatusBar();
      scheduleSave();
    },
  });
  $('btnEditorMode').addEventListener('click', () => toggleEditorMode());
  applyEditorMode();

  $('btnTogglePreview').addEventListener('click', () => togglePreview());
  $('pvPlatform').addEventListener('change', (e) => {
    state.previewPlatform = e.target.value;
    localStorage.setItem('cde.previewPlatform', state.previewPlatform);
    renderPreviewControls();
    renderPreview();
  });
  $('btnAcidTest').addEventListener('click', openAcidTestFixture);
  $('btnCopyPlatform').addEventListener('click', copyForCurrentPlatform);
  renderPreviewControls();
  $('btnReloadRadar').addEventListener('click', loadPlugins);
  $('btnRefreshReview').addEventListener('click', loadC7s);
  $('btnRefreshPlugins').addEventListener('click', loadPlugins);

  $('mdScroll').addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (e.target === $('mdScroll')) {
      const rect = $('mdScroll').getBoundingClientRect();
      if (e.clientX >= rect.left + $('mdScroll').clientWidth || e.clientY >= rect.top + $('mdScroll').clientHeight) return;
    }
    if (e.target === $('mdScroll') || e.target === $('liveEditor')) {
      e.preventDefault();
      if (state.editorMode === 'live') liveEditor?.focusEnd();
      else $('editor').focus();
    }
  });
  $('titleInput').addEventListener('input', () => { renderPreview(); updateStatusBar(); scheduleSave(); });
  $('editor').addEventListener('input', () => { syncEditorHighlight(); renderPreview(); updateStatusBar(); scheduleSave(); });

  $('btnCopyMd').addEventListener('click', async () => {
    const ok = await copyPlainText($('editor').value);
    showToast(ok ? '已复制 Markdown' : '复制失败');
  });
  $('btnOpenDoocs').addEventListener('click', () => {
    const doocs = state.plugins.find((p) => p.id === 'doocs-md');
    if (doocs?.online && doocs.ui?.url) window.open(doocs.ui.url, '_blank', 'noopener');
    else showToast('Doocs (8800) 未启动');
  });

  $('aiForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const prompt = $('aiInput').value.trim();
    if (!prompt) return;
    $('aiInput').value = '';
    const u = document.createElement('div');
    u.className = 'ai-msg user';
    u.textContent = prompt;
    $('aiMessages').appendChild(u);
    const a = document.createElement('div');
    a.className = 'ai-msg';
    a.textContent = '已捕获上下文；下一步接入本机 Gemini CLI 流式输出。';
    $('aiMessages').appendChild(a);
    $('aiMessages').scrollTop = $('aiMessages').scrollHeight;
  });

  $('newArticleMask').addEventListener('click', (e) => { if (e.target === $('newArticleMask')) closeNewArticleModal(); });
  $('newArticleForm').addEventListener('submit', submitNewArticle);
  $('paletteMask').addEventListener('click', (e) => { if (e.target === $('paletteMask')) closePalette(); });
  $('paletteInput').addEventListener('input', () => { state.paletteIdx = 0; renderPalette(); });
  $('paletteInput').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); state.paletteIdx = Math.min(state.paletteItems.length - 1, state.paletteIdx + 1); renderPalette(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); state.paletteIdx = Math.max(0, state.paletteIdx - 1); renderPalette(); }
    else if (e.key === 'Enter') { e.preventDefault(); runPalette(state.paletteIdx); }
    else if (e.key === 'Escape') closePalette();
  });

  window.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.shiftKey && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); return; }
    if (mod && !e.shiftKey && e.key.toLowerCase() === 'j') { e.preventDefault(); toggleAi(); return; }
    if (mod && !e.shiftKey && e.key.toLowerCase() === 's') { e.preventDefault(); saveArticle(); return; }
    if (mod && !e.shiftKey && e.key.toLowerCase() === 'e') { e.preventDefault(); switchView('write'); toggleEditorMode(); return; }
    if (mod && !e.shiftKey && e.key.toLowerCase() === 'p') { e.preventDefault(); switchView('write'); togglePreview(); return; }
    if (mod && !e.shiftKey && e.key.toLowerCase() === 'b') { e.preventDefault(); $('view-write').classList.toggle('collapsed'); return; }
    if (e.key === 'Escape') {
      if (!$('newArticleMask').hidden) closeNewArticleModal();
      else if (!$('paletteMask').hidden) closePalette();
      else if ($('aiDrawer').classList.contains('open')) toggleAi(false);
      return;
    }
    const tag = document.activeElement?.tagName;
    if (!mod && !e.altKey && tag !== 'INPUT' && tag !== 'TEXTAREA') {
      const idx = Number(e.key) - 1;
      if (idx >= 0 && idx < VIEWS.length) switchView(VIEWS[idx]);
    }
  });
}

bindEvents();
Promise.all([loadPlugins(), loadProtocols(), loadArticles(), loadC7s()]);
