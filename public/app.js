import { catalog, shortcuts, viewOwners } from './plugin-catalog.js';
import { createCenter, policy } from './plugin-center.js';
import { createRuntime } from './plugin-runtime.js';
import { safeExternalUrl } from './cose-bridge.js';
import { diffLines, renderSafeMarkdown } from './vendor/oss-kit.js';
import { compileForProtocol, formatProtocolSummary } from './protocol-compiler.js';
import { parseMarkdownAst } from './publish.js';

let prefs = await policy().catch(() => ({disabled:catalog.map(p=>p.id), packages:[], unavailable:true}));
const enabled = id => !prefs.disabled.includes(id) && (id !== 'review' || !!window.cdeDesktop?.wechatReport);
const visible = view => view === 'plugins' || (view === 'write' && (enabled('files') || enabled('ai'))) || (viewOwners.has(view) && enabled(viewOwners.get(view)));

const WORKSPACE_PAGES = {
  chat: {
    title: 'AI 对话', keywords: 'chat ai 对话',
    icon: '<svg class="doc-tab-icon" viewBox="0 0 24 24"><path d="M3 4h18v13H9l-6 4z"/></svg>',
  },
  browser: {
    title: '浏览器',
    keywords: 'browser web 网页 浏览器 公众号 平台',
    icon: '<svg class="doc-tab-icon" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>',
  },
  radar: {
    title: '热点',
    keywords: 'radar trend 热点 选题',
    icon: '<svg class="doc-tab-icon" viewBox="0 0 24 24"><path d="M12 2a10 10 0 1 0 10 10"/><path d="M12 6a6 6 0 1 0 6 6"/><path d="M12 12l7-7"/><circle cx="12" cy="12" r="2"/></svg>',
  },
  calendar: {
    title: '日历',
    keywords: 'calendar 排期 日历',
    icon: '<svg class="doc-tab-icon" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>',
  },
  review: {
    title: '复盘',
    keywords: 'review wechat 数据 复盘',
    icon: '<svg class="doc-tab-icon" viewBox="0 0 24 24"><path d="M3 3v18h18"/><path d="M7 15l4-4 4 3 5-6"/></svg>',
  },
  agents: {
    title: 'Agent 配置',
    keywords: 'agent cli ai 模型 智能体 设置 配置',
    icon: '<svg class="doc-tab-icon" viewBox="0 0 24 24"><rect x="4" y="7" width="16" height="12" rx="3"/><path d="M12 3v4"/><circle cx="9.5" cy="13" r="1"/><circle cx="14.5" cy="13" r="1"/><path d="M2 13h2M20 13h2"/></svg>',
  },
};

function isPageTabId(id) {
  return typeof id === 'string' && id.startsWith('page:') && Boolean(WORKSPACE_PAGES[id.slice(5)]) && visible(id.slice(5));
}

function getPageTabKey(id) {
  return isPageTabId(id) ? id.slice(5) : null;
}
const IMG_ICON = '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="m21 15-4.5-4.5L7 20"/></svg>';

const LEGACY_PLATFORM_ALIASES = { xhs: 'xiaohongshu' };
const initialPlatform = localStorage.getItem('cde.previewPlatform') || 'wechat';
const DEFAULT_PUBLISH_TARGETS = ['wechat', 'toutiao', 'zhihu'];

function loadSavedPublishTargets() {
  try {
    const raw = localStorage.getItem('cde.publishTargets');
    if (raw === null) return new Set(DEFAULT_PUBLISH_TARGETS);
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set(parsed.map((id) => LEGACY_PLATFORM_ALIASES[id] || String(id)));
    }
  } catch { /* ignore malformed storage */ }
  return new Set(DEFAULT_PUBLISH_TARGETS);
}

const desktopBridge = window.cdeDesktop?.isDesktop ? window.cdeDesktop : null;

function loadCollapsedFolders() {
  try {
    const raw = localStorage.getItem('cde.collapsedFolders');
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return new Set(arr.map(String));
    }
  } catch { /* ignore */ }
  return new Set();
}

function loadOpenTabs() {
  try {
    const raw = localStorage.getItem('cde.openTabs');
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return arr.map(String).filter(Boolean);
    }
  } catch { /* ignore */ }
  return [];
}

function saveOpenTabs() {
  try {
    localStorage.setItem('cde.openTabs', JSON.stringify(state.openTabs));
  } catch { /* ignore */ }
}

const state = {
  view: 'write',
  articles: [],
  folders: [],
  vaultName: 'Vault',
  vaultRoot: '',
  collapsedFolders: loadCollapsedFolders(),
  openTabs: loadOpenTabs(),
  activePageTab: null,
  tabLauncher: { open: false, idx: 0, items: [] },
  propsOpen: false,
  newArticleFolder: '',
  folderModal: { mode: 'create', parent: '', targetPath: '' },
  draggingSlug: null,
  activeSlug: null,
  activeTitle: '',
  activeStatus: 'draft',
  activePublished: {},
  activeManifest: null,
  isFixture: false,
  assetBaseUrl: null,
  filter: 'active',
  plugins: [],
  pluginsLoaded: false,
  agents: [],
  selectedAgentId: localStorage.getItem('cde.agentId') || '',
  selectedModelByAgent: (() => {
    try {
      const parsed = JSON.parse(localStorage.getItem('cde.agentModels') || '{}');
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch { return {}; }
  })(),
  selectedEffortByKey: (() => {
    try {
      const parsed = JSON.parse(localStorage.getItem('cde.agentEfforts') || '{}');
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch { return {}; }
  })(),
  agentModelsLoading: new Set(),
  agentOpen: localStorage.getItem('cde.agentOpen') !== 'false',
  agentProviderFilter: '',
  attachedRefs: [],
  composerMenu: { open: false, kind: null, items: [], idx: 0, tokenStart: -1 },
  browser: { tabs: [{ id: 'web-1', title: '新标签', url: '', loading: false, canGoBack: false, canGoForward: false }], activeTabId: 'web-1' },
  protocols: [],
  previewOpen: false,
  previewPlatform: LEGACY_PLATFORM_ALIASES[initialPlatform] || initialPlatform,
  editorMode: localStorage.getItem('cde.editorMode') === 'source' ? 'source' : 'live',
  saveTimer: null,
  savePromise: null,
  paletteItems: [],
  paletteIdx: 0,
  publish: {
    open: false,
    engine: desktopBridge ? 'desktop' : 'cose',
    selected: loadSavedPublishTargets(),
    coseConnected: false,
    coseSupportedIds: null,
    desktopSupportedIds: null,
    desktopStatus: {},
    probing: false,
    checkingLogins: false,
    loginStatus: {},
    syncing: false,
    stopping: false,
    abortCtrl: null,
    unsubDesktopProgress: null,
    runStatus: {},
    copiedIds: new Set(),
    localImages: 0,
    conformanceIssues: [],
    coseAccounts: [],
    coseLogoutPlatforms: [],
    collapsedCategories: new Set(['cloud']),
    taskView: false,
    taskAccounts: [],
    openSeq: 0,
    probeSeq: 0,
    syncSeq: 0,
    returnFocusEl: null,
  },
  update: {
    open: false,
    returnFocusEl: null,
    notifiedVersion: localStorage.getItem('cde.notifiedUpdate') || '',
    dismissedVersion: '',
    info: null,
  },
};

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
  if (!enabled('publish')) return;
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
  'cde-analytics-native': '公众号复盘',
  'agent-gemini': 'Gemini',
  'style-local': 'Style',
};

const SEND_SVG = '<svg viewBox="0 0 24 24"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
const STOP_SVG = '<svg viewBox="0 0 24 24"><rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" stroke="none"/></svg>';
const CHECK_SVG = '<svg class="ap-check" viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg>';

const AGENT_PROVIDER_ICONS = {
  // Official brand assets adapted from stablyai/orca (MIT)
  agy: '<img src="/assets/agent-icons/antigravity.png" alt="" draggable="false" />',
  claude: '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z" fill="#D97757" fill-rule="nonzero"/></svg>',
  codex: '<svg viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" xmlns="http://www.w3.org/2000/svg"><path d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z"/></svg>',
  gemini: '<img src="/assets/agent-icons/gemini.png" alt="" draggable="false" />',
  opencode: '<svg viewBox="0 0 512 512" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M320 224V352H192V224H320Z" fill="currentColor" fill-opacity="0.28"/><path fill-rule="evenodd" clip-rule="evenodd" d="M384 416H128V96H384V416ZM320 160H192V352H320V160Z" fill="currentColor"/></svg>',
};

const EFFORT_SHORT_LABELS = {
  low: 'Low',
  medium: 'Med',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
  ultra: 'Ultra',
  persistent: 'Max+',
};

function saveSelectedModels() {
  try { localStorage.setItem('cde.agentModels', JSON.stringify(state.selectedModelByAgent)); } catch { /* ignore */ }
}

function saveSelectedEfforts() {
  try { localStorage.setItem('cde.agentEfforts', JSON.stringify(state.selectedEffortByKey)); } catch { /* ignore */ }
}

function getActiveAgent() {
  return state.agents.find((a) => a.id === state.selectedAgentId && a.available)
    || state.agents.find((a) => a.available)
    || null;
}

function getActiveModel(agent = getActiveAgent()) {
  if (!agent) return null;
  const models = Array.isArray(agent.models) ? agent.models : [];
  const savedId = state.selectedModelByAgent[agent.id] || '';
  const hit = models.find((m) => m.id === savedId);
  if (hit) return hit;
  return models[0] || null;
}

function getActiveEffort(agent = getActiveAgent(), model = getActiveModel(agent)) {
  if (!agent || !model || !Array.isArray(model.efforts) || !model.efforts.length) return '';
  const key = `${agent.id}:${model.id}`;
  const saved = state.selectedEffortByKey[key];
  if (saved && model.efforts.includes(saved)) return saved;
  return (model.defaultEffort && model.efforts.includes(model.defaultEffort))
    ? model.defaultEffort
    : model.efforts[0];
}

function resolveWireModelId(agent, model, effort) {
  if (!model) return '';
  if (model.effortModels && effort && model.effortModels[effort]) {
    return model.effortModels[effort];
  }
  return model.id || '';
}

function closeAgentPopover() {
  if ($('agentPopover')) $('agentPopover').hidden = true;
  $('btnAgentPicker')?.setAttribute('aria-expanded', 'false');
}

function renderAgentPopover() {
  const rail = $('agentProviderRail');
  const list = $('agentPickerList');
  const effBar = $('agentEffortBar');
  if (!rail || !list) return;

  const active = getActiveAgent();
  const activeModel = getActiveModel(active);
  const activeEffort = getActiveEffort(active, activeModel);
  if (!state.agentProviderFilter || !state.agents.some((a) => a.id === state.agentProviderFilter)) {
    state.agentProviderFilter = active?.id || state.agents[0]?.id || 'agy';
  }

  rail.innerHTML = state.agents.map((a) => {
    const icon = AGENT_PROVIDER_ICONS[a.id] || esc(a.name.slice(0, 1));
    return `
      <button class="ap-rail-btn ${state.agentProviderFilter === a.id ? 'active' : ''} ${a.available ? '' : 'offline'}" data-ap-prov="${esc(a.id)}" type="button" title="${esc(a.name)}${a.available ? '' : '（未安装）'}">${icon}</button>`;
  }).join('');

  rail.querySelectorAll('[data-ap-prov]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.agentProviderFilter = btn.dataset.apProv;
      const target = state.agents.find((a) => a.id === state.agentProviderFilter);
      if (target?.available && target.supportsLiveModels && !target.modelsLive && !state.agentModelsLoading.has(target.id)) {
        loadAgentModels(target.id);
      }
      renderAgentPopover();
    });
  });

  const q = ($('agentPickerSearch')?.value || '').trim().toLowerCase();
  const rows = [];
  const sourceAgents = q
    ? state.agents
    : state.agents.filter((a) => a.id === state.agentProviderFilter);

  for (const a of sourceAgents) {
    const models = Array.isArray(a.models) && a.models.length
      ? a.models
      : [{ id: '', label: `${a.name}（默认）` }];
    for (const m of models) {
      if (q) {
        const hay = `${a.name} ${a.id} ${m.label} ${m.id}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      const isSelected = Boolean(
        active
        && a.id === active.id
        && ((activeModel?.id || '') === (m.id || '')),
      );
      rows.push({ agent: a, model: m, isSelected });
    }
  }

  const loadingTarget = !q && state.agentModelsLoading.has(state.agentProviderFilter);
  const rowsHtml = rows.map(({ agent: a, model: m, isSelected }) => `
    <button class="ap-item ${isSelected ? 'active' : ''}" data-pick-agent="${esc(a.id)}" data-pick-model="${esc(m.id)}" type="button" ${a.available ? '' : 'disabled'}>
      <span class="ap-item-name" title="${esc(m.id || a.name)}">${esc(m.label)}</span>
      ${isSelected ? CHECK_SVG : (!a.available ? '<span class="ap-item-tag">未安装</span>' : (q ? `<span class="ap-item-tag">${esc(a.name)}</span>` : ''))}
    </button>`).join('');

  list.innerHTML = (rowsHtml || '<div class="empty-line" style="padding:18px 8px;">无匹配模型</div>')
    + (loadingTarget ? '<div class="ap-loading-note">正在拉取最新模型列表…</div>' : '');

  list.querySelectorAll('[data-pick-agent]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const agentId = btn.dataset.pickAgent;
      const modelId = btn.dataset.pickModel || '';
      state.selectedAgentId = agentId;
      state.selectedModelByAgent[agentId] = modelId;
      try { localStorage.setItem('cde.agentId', state.selectedAgentId); } catch { /* ignore */ }
      saveSelectedModels();
      closeAgentPopover();
      renderAgentUi();
    });
  });

  // Real reasoning effort stepper (only shown when the active model supports multiple effort levels)
  if (effBar) {
    const efforts = Array.isArray(activeModel?.efforts) ? activeModel.efforts : [];
    if (active && efforts.length > 1) {
      const curIdx = Math.max(0, efforts.indexOf(activeEffort));
      effBar.hidden = false;
      effBar.innerHTML = `
        <span class="ap-effort-label">${esc(EFFORT_SHORT_LABELS[activeEffort] || activeEffort)}</span>
        <div class="ap-effort-track" role="radiogroup" aria-label="推理强度">
          ${efforts.map((lv, idx) => `
            <button
              class="ap-effort-dot ${idx < curIdx ? 'filled' : ''} ${idx === curIdx ? 'active' : ''}"
              data-pick-effort="${esc(lv)}"
              type="button"
              role="radio"
              aria-checked="${idx === curIdx ? 'true' : 'false'}"
              title="推理强度：${esc(EFFORT_SHORT_LABELS[lv] || lv)}"
            ></button>`).join('')}
        </div>`;
      effBar.querySelectorAll('[data-pick-effort]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const key = `${active.id}:${activeModel.id}`;
          state.selectedEffortByKey[key] = btn.dataset.pickEffort;
          saveSelectedEfforts();
          renderAgentUi();
        });
      });
    } else {
      effBar.hidden = true;
      effBar.innerHTML = '';
    }
  }
}

function renderAgentsConfigView() {
  const list = $('agentsConfigList');
  if (!list) return;
  const active = getActiveAgent();
  list.innerHTML = state.agents.map((a) => {
    const isDefault = active && a.id === active.id;
    return `
      <div class="ledger-row plugin-row">
        <div class="lg-title">${esc(a.name)}</div>
        <div class="lg-sub">${esc(a.available ? a.path : `安装：${a.installHint}`)}</div>
        <span class="lg-state ${a.available ? 'online' : ''}"><i class="sb-dot ${a.available ? 'ok' : ''}"></i>${a.available ? (isDefault ? '当前默认' : '已就绪') : '未安装'}</span>
        <div class="agent-cfg-actions">
          ${a.available
            ? `${!isDefault ? `<button class="ai-act-btn" data-cfg-default="${esc(a.id)}" type="button">设为默认</button>` : ''}<button class="ai-act-btn" data-cfg-login="${esc(a.id)}" type="button">终端登录</button>`
            : `<button class="ai-act-btn" data-cfg-copy="${esc(a.installHint)}" type="button">复制安装命令</button>`}
        </div>
      </div>`;
  }).join('') || '<div class="empty-line">正在检测本机 CLI…</div>';

  list.querySelectorAll('[data-cfg-default]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedAgentId = btn.dataset.cfgDefault;
      try { localStorage.setItem('cde.agentId', state.selectedAgentId); } catch { /* ignore */ }
      renderAgentUi();
      showToast('已切换默认智能体');
    });
  });
  list.querySelectorAll('[data-cfg-login]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const r = await fetch('/api/agent/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ agentId: btn.dataset.cfgLogin }),
        });
        const d = await r.json().catch(() => ({}));
        showToast(r.ok && d.ok ? '已弹出终端窗口，完成授权即可' : (d.message || d.error || '无法打开终端'), 2600);
      } catch {
        showToast('无法打开登录终端');
      }
    });
  });
  list.querySelectorAll('[data-cfg-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const ok = await copyPlainText(btn.dataset.cfgCopy);
      showToast(ok ? '已复制安装命令' : '复制失败');
    });
  });
}

const SLASH_COMMANDS = [
  { cmd: '/polish', label: '润色去水', prompt: '请通读当前稿件，在不改变我原意和个人语气的前提下，润色表达、去掉套话和冗余句子，直接给出修改后的完整正文。' },
  { cmd: '/titles', label: '起 5 个标题', prompt: '基于当前稿件的核心观点，起 5 个更有点击欲但不标题党的公众号标题，并简短说明每个标题的切入点。' },
  { cmd: '/critique', label: '检查逻辑与节奏', prompt: '帮我挑出当前稿件中逻辑跳跃、论据偏弱或节奏拖沓的地方，按条目列出具体修改建议。' },
  { cmd: '/lead', label: '写开篇与结尾', prompt: '请为当前稿件提炼一段 80 字以内的开篇导语和一段有力的结尾收束。' },
  { cmd: '/clear', label: '新建对话', action: 'clear' },
];

let uploading = 0;
function fileLink(ref) {
  const url = '/api/chat-files/' + encodeURIComponent(ref.id);
  return ref.image
    ? `<button type="button" data-image="${url}"><img src="${url}" alt="${esc(ref.label)}"></button>`
    : `<a href="${url}" target="_blank" rel="noopener">${esc(ref.label)}</a>`;
}

async function attachFiles(files) {
  const refs = state.attachedRefs;
  for (const file of Array.from(files)) {
    if (file.size > 10 * 1024 * 1024) { showToast('单个附件不能超过 10 MB'); continue; }
    uploading++;
    try {
      const res = await fetch('/api/chat-files?name=' + encodeURIComponent(file.name), {
        method: 'POST', headers: { 'X-CDE-Attachment': '1' }, body: file,
      });
      if (!res.ok) throw new Error();
      refs.push({ type: 'file', label: file.name, ...await res.json() });
      if (refs === state.attachedRefs) renderAttachedRefs();
    } catch { showToast('请添加 PNG、JPEG、WebP、GIF、PDF、DOCX、TXT、CSV 或 Markdown'); }
    finally { uploading--; }
  }
}

const chatIcons = {
  copy: '<rect x="8" y="8" width="12" height="13" rx="3"/><path d="M15 8V6a3 3 0 0 0-3-3H6a3 3 0 0 0-3 3v7a3 3 0 0 0 3 3h2"/>',
  quote: '<path d="M4 6h6v7a6 6 0 0 1-6 6l3-6H4zM14 6h6v7a6 6 0 0 1-6 6l3-6h-3z"/>',
  retry: '<path d="M4 10a8 8 0 1 1 1 7M4 4v6h6"/>',
  more: '<path stroke-width="3" d="M5 12h.1M12 12h.1M19 12h.1"/>',
  file: '<path d="M5 3h9l5 5v13H5zM14 3v6h5M9 13h6M9 17h4"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="9" r="2"/><path d="m5 19 5-5 3 3 4-5 4 5"/>',
  articles: '<path d="M3 6h7l2 2h9v12H3zM3 11h18"/>',
  up: '<path d="m6 15 6-6 6 6"/>', down: '<path d="m6 9 6 6 6-6"/>',
  accept: '<path d="m5 12 5 5L20 6"/>', reject: '<path d="m6 6 12 12M6 18 18 6"/>',
  acceptAll: '<path d="m2 12 5 5L17 6M12 16l2 2 8-10"/>',
  rejectAll: '<path d="M4 4h16M7 9l10 11M7 20 17 9"/>',
  open: '<path d="M6 18 18 6M7 6h11v11"/>',
  undo: '<path d="M3 10h12a5 5 0 0 1 0 10h-5M9 4l-6 6 6 6"/>',
};
const chatIcon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${chatIcons[name]}</svg>`;

function iconButton(icon, label, handler) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'chat-icon';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.innerHTML = chatIcon(icon);
  button.onclick = handler;
  return button;
}

function quoteBlock(text, remove) {
  const block = document.createElement('div');
  block.className = 'quote-block';
  const excerpt = document.createElement('button');
  excerpt.type = 'button';
  excerpt.textContent = text;
  excerpt.title = '展开或收起引用';
  excerpt.setAttribute('aria-expanded', 'false');
  excerpt.onclick = () => excerpt.setAttribute('aria-expanded', String(excerpt.getAttribute('aria-expanded') !== 'true'));
  block.append(excerpt);
  if (remove) block.append(iconButton('reject', '移除引用', remove));
  return block;
}

function renderAttachedRefs() {
  const quote = $('chatQuote');
  const ref = state.attachedRefs.find(r => r.type === 'quote');
  quote.hidden = !ref;
  quote.replaceChildren();
  if (ref) quote.append(quoteBlock(ref.text, () => {
    state.attachedRefs.splice(state.attachedRefs.indexOf(ref), 1);
    renderAttachedRefs();
  }));
  const el = $('aiAttached');
  if (!el) return;
  if (!state.attachedRefs.some(r => r.type !== 'quote')) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  el.hidden = false;
  el.innerHTML = state.attachedRefs.map((ref, idx) => ref.type === 'quote' ? '' : `
    <span class="ai-ref-chip" title="${esc(ref.label)}">
      ${ref.type === 'file' ? fileLink(ref) : '<span>@' + esc(ref.label) + '</span>'}
      <button type="button" data-rm-ref="${idx}" aria-label="移除引用">×</button>
    </span>`).join('');
  el.querySelectorAll('[data-rm-ref]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.attachedRefs.splice(Number(btn.dataset.rmRef), 1);
      renderAttachedRefs();
    });
  });
}

function closeComposerMenu() {
  state.composerMenu = { open: false, kind: null, items: [], idx: 0, tokenStart: -1 };
  if ($('composerMenu')) $('composerMenu').hidden = true;
}

function openComposerMenu(kind, query = '', tokenStart = -1) {
  const q = String(query || '').trim().toLowerCase();
  let items = [];
  closeAgentPopover();
  $('chatLimits').hidden = true;
  if (kind === 'attach') {
    items = [
      { key: '添加图片', icon: 'image', desc: '' },
      { key: '添加文件', icon: 'file', desc: '' },
      { key: '引用稿件', icon: 'articles', desc: '@' },
    ];
  } else if (kind === 'slash') {
    items = SLASH_COMMANDS
      .filter((c) => !q || c.cmd.slice(1).includes(q) || c.label.includes(q))
      .map((c) => ({ key: c.cmd, desc: c.label, data: c }));
  } else {
    const base = [
      { key: '@当前稿件', desc: state.activeTitle || '当前编辑器内容', data: { type: 'current', id: '__current__', label: state.activeTitle || '当前稿件' } },
    ];
    const artItems = state.articles
      .filter((a) => a.slug !== state.activeSlug)
      .map((a) => ({ key: `@${a.title}`, desc: a.folder || '根目录', data: { type: 'article', id: a.slug, label: a.title } }));
    items = [...base, ...artItems].filter((it) => !q || it.key.toLowerCase().includes(q) || it.desc.toLowerCase().includes(q));
  }

  if (!items.length) {
    closeComposerMenu();
    return;
  }
  state.composerMenu = { open: true, kind, items: items.slice(0, 8), idx: 0, tokenStart };
  renderComposerMenu();
}

function renderComposerMenu() {
  const el = $('composerMenu');
  const m = state.composerMenu;
  if (!el || !m.open || !m.items.length) {
    if (el) el.hidden = true;
    return;
  }
  el.hidden = false;
  el.innerHTML = m.items.map((it, i) => `
    <button class="cm-item ${i === m.idx ? 'active' : ''}" data-cm-idx="${i}" type="button">
      <span class="cm-item-main">
        ${it.icon ? chatIcon(it.icon) : ''}<span class="cm-item-key">${esc(it.key)}</span>
      </span>
      <span class="cm-item-desc">${esc(it.desc)}</span>
    </button>`).join('');
  el.querySelectorAll('[data-cm-idx]').forEach((btn) => {
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      pickComposerMenuItem(Number(btn.dataset.cmIdx));
    });
  });
}

function pickComposerMenuItem(index) {
  const m = state.composerMenu;
  const item = m.items[index];
  if (!item) { closeComposerMenu(); return; }
  const input = $('aiInput');
  const val = input.value;
  const caret = input.selectionStart ?? val.length;
  const cleaned = m.tokenStart >= 0 ? (val.slice(0, m.tokenStart) + val.slice(caret)) : val;

  if (m.kind === 'attach') {
    closeComposerMenu();
    if (index < 2) {
      $('chatFiles').accept = index === 0 ? 'image/png,image/jpeg,image/webp,image/gif' : '.md,.txt,.pdf,.docx,.csv';
      return $('chatFiles').click();
    }
    return openComposerMenu('mention', '');
  }
  if (item.data.type === 'current' && state.activeSlug) item.data = { ...item.data, type: 'article', id: state.activeSlug };
  if (m.kind === 'slash') {
    closeComposerMenu();
    if (item.data.action === 'clear') {
      openChat();
      return;
    }
    input.value = cleaned.trim() ? `${item.data.prompt}\n${cleaned.trim()}` : item.data.prompt;
    input.focus();
    return;
  }

  // @ mention reference
  if (!state.attachedRefs.some((r) => r.id === item.data.id)) {
    state.attachedRefs.push(item.data);
    renderAttachedRefs();
  }
  input.value = cleaned;
  closeComposerMenu();
  input.focus();
}

function renderAgentUi() {
  const active = getActiveAgent();
  if (active && state.selectedAgentId !== active.id) {
    state.selectedAgentId = active.id;
  }
  const activeModel = getActiveModel(active);
  const activeEffort = getActiveEffort(active, activeModel);

  if ($('agentPickerBrand')) {
    $('agentPickerBrand').innerHTML = active
      ? (AGENT_PROVIDER_ICONS[active.id] || '')
      : '<span class="ai-agent-dot"></span>';
  }
  if ($('agentPickerLabel')) {
    $('agentPickerLabel').textContent = active
      ? (activeModel?.label || active.name)
      : '未检测到智能体';
  }
  if ($('agentPickerEffort')) {
    if (active && activeEffort) {
      $('agentPickerEffort').textContent = EFFORT_SHORT_LABELS[activeEffort] || activeEffort;
      $('agentPickerEffort').hidden = false;
    } else {
      $('agentPickerEffort').hidden = true;
    }
  }
  renderAgentPopover();
  if (isViewSurfaceActive('agents')) renderAgentsConfigView();
  refreshLimits();

  const box = $('aiMessages');
  if (box && box.children.length === 0 && state.agents.length > 0 && !active) {
    const hints = state.agents.map((a) => `<code>${esc(a.installHint)}</code>`).join('');
    box.innerHTML = `
      <div class="ai-empty">
        <strong>未检测到本机 CLI 智能体</strong><br/>
        安装任意一个后点击左下角刷新即可使用：
        ${hints}
      </div>`;
  } else if (box && active && box.querySelector('.ai-empty')) {
    box.innerHTML = '';
  }
  updateStatusBar();
}

const agentModelsSeq = new Map();

async function loadAgentModels(agentId, { refresh = false } = {}) {
  const initial = state.agents.find((a) => a.id === agentId && a.available);
  if (!initial || !initial.supportsLiveModels) return;
  if (!refresh && state.agentModelsLoading.has(agentId)) return;
  const seq = (agentModelsSeq.get(agentId) || 0) + 1;
  agentModelsSeq.set(agentId, seq);
  state.agentModelsLoading.add(agentId);
  if (!$('agentPopover')?.hidden) renderAgentPopover();
  try {
    const resp = await fetch(`/api/agents/${encodeURIComponent(agentId)}/models${refresh ? '?refresh=1' : ''}`);
    if (resp.ok && agentModelsSeq.get(agentId) === seq) {
      const data = await resp.json();
      const current = state.agents.find((a) => a.id === agentId);
      if (current && Array.isArray(data.models) && data.models.length) {
        current.models = data.models;
        current.modelsLive = Boolean(data.live);
      }
    }
  } catch { /* keep fallback models */ } finally {
    if (agentModelsSeq.get(agentId) === seq) {
      state.agentModelsLoading.delete(agentId);
      renderAgentUi();
    }
  }
}

async function loadAgents({ refreshModels = false, signal } = {}) {
  try {
    const resp = await fetch('/api/agents');
    if (!resp.ok) return;
    const data = await resp.json();
    if (signal?.aborted) return;
    state.agents = Array.isArray(data.agents) ? data.agents : [];
    const saved = localStorage.getItem('cde.agentId') || '';
    const savedOk = state.agents.find((a) => a.id === saved && a.available);
    state.selectedAgentId = savedOk ? savedOk.id : (data.defaultAgentId || '');
  } catch {
    state.agents = [];
  }
  renderAgentUi();
  const tasks = [];
  for (const a of state.agents) {
    if (a.available && a.supportsLiveModels && (refreshModels || !a.modelsLive)) {
      tasks.push(loadAgentModels(a.id, { refresh: refreshModels }));
    }
  }
  if (refreshModels && tasks.length) {
    await Promise.allSettled(tasks);
  }
}

// One conversation model for both the sidebar and the workspace tab.
const chats = new Map();
const running = new Map();
let currentChat = null;
let detached = false;
let memory = '';
let saveQueue = Promise.resolve();

function persistChat(id, value) {
  const body = JSON.stringify(value);
  saveQueue = saveQueue.then(async () => {
    const res = await fetch('/api/chats/' + id, {
      method: body ? 'PUT' : 'DELETE', headers: { 'Content-Type': 'application/json' }, body,
    });
    if (!res.ok) throw new Error();
  }).catch(() => showToast('对话未能保存到本机'));
  return saveQueue;
}

async function loadChats(signal) {
  try {
    const res = await fetch('/api/chats');
    if (!res.ok) throw new Error();
    const records = await res.json();
    if (signal?.aborted) return;
    memory = typeof records.memory === 'string' ? records.memory : records.memory?.text || '';
    $('memoryText').value = memory;
    $('autoMemory').checked = records.memory?.enabled !== false;
    for (const [id, chat] of Object.entries(records)) {
      if (id !== 'memory' && !chats.has(id)) chats.set(id, chat);
    }
    if (!currentChat && chats.size) showHistory(true);
    restoreReview();
  } catch { showToast('历史对话读取失败'); }
}

function showHistory(show) {
  $('chatHistory').hidden = !show;
  $('aiMessages').hidden = show;
  $('btnChatHistory').classList.toggle('on', show);
  if (show) {
    $('chatSearch').value = '';
    renderHistory();
  }
}

function renderHistory() {
  const q = $('chatSearch').value.trim().toLowerCase();
  const sorted = [...chats.values()].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.updated - a.updated);
  const groups = new Map([['当前稿件', []], ['最近对话', []]]);
  for (const c of sorted) {
    if (q && ![c.title, c.slug, ...c.turns.flatMap(t => [t.ask, t.reply])].join(' ').toLowerCase().includes(q)) continue;
    const group = c.slug && c.slug === state.activeSlug ? '当前稿件' : '最近对话';
    groups.get(group).push(`
      <div class="chat-row" data-chat="${esc(c.id)}">
        <button data-action="open" title="${esc(c.title)}">${c.pinned ? '★ ' : ''}${esc(c.title)}</button>
        <small>${running.has(c.id) ? '进行中' : new Date(c.updated).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })}</small>
        <button data-action="more" aria-label="对话操作">•••</button>
        <div hidden>
          <button data-action="pin">${c.pinned ? '取消置顶' : '置顶'}</button>
          <button data-action="rename">重命名</button>
          <button data-action="delete">删除</button>
        </div>
      </div>`);
  }
  $('chatList').innerHTML = [...groups].map(([label, rows]) => rows.length ? '<h4>' + label + '</h4>' + rows.join('') : '').join('') ||
    '<h4>' + (q ? '未找到相关对话' : '暂无历史对话') + '</h4>';
}

function openChat(chat = null) {
  if (currentChat) {
    currentChat.draft = $('aiInput').value;
    currentChat.refs = state.attachedRefs;
    persistChat(currentChat.id, currentChat);
  }
  currentChat = chat;
  detached = false;
  state.attachedRefs = (chat?.refs || []).filter(r => !['link', 'style'].includes(r.type));
  renderAttachedRefs();
  closeComposerMenu();
  $('aiInput').value = chat?.draft || '';
  $('aiInput').style.height = '';
  showHistory(!chat && chats.size > 0);
  renderQueue();
  $('aiMessages').replaceChildren();
  for (const turn of chat?.turns || []) appendTurn(chat, turn);
  updateChatBar();
  $('aiMessages').scrollTop = $('aiMessages').scrollHeight;
  $('aiInput').focus();
}

function updateChatBar() {
  const run = running.get(currentChat?.id);
  $('chatTitle').textContent = currentChat?.title || 'AI';
  const slug = currentChat ? currentChat.slug : state.isFixture ? '' : state.activeSlug;
  $('chatContext').hidden = !slug;
  $('chatContext').textContent = detached ? '＋ 关联当前稿件' : slug ? slug.replace(/\.md$/i, '') + (currentChat ? ' ↗' : ' ×') : '';
  $('chatContext').title = currentChat ? '打开关联稿件' : detached ? '关联当前稿件' : '不带稿件，直接聊天';
  const btn = $('btnAiSend');
  btn.innerHTML = run ? STOP_SVG : SEND_SVG;
  btn.classList.toggle('stopping', !!run);
  btn.title = run ? '停止生成' : '发送 (Enter)';
  btn.setAttribute('aria-label', btn.title);
  const mascot = run?.mascot || 'idle';
  $('chatMascot').src = '/mascot/' + mascot + '.png';
  if (!$('chatHistory').hidden) renderHistory();
}

function appendTurn(chat, turn) {
  const box = $('aiMessages');
  const user = document.createElement('div');
  user.className = 'ai-msg user';
  const ask = document.createElement('span');
  ask.textContent = turn.ask;
  const quote = turn.refs?.find(r => r.type === 'quote');
  if (quote) user.append(quoteBlock(quote.text));
  user.append(ask);
  for (const ref of turn.refs || []) {
    if (ref.type === 'file') user.insertAdjacentHTML('beforeend', '<br>' + fileLink(ref));
  }
  const answer = document.createElement('div');
  answer.className = 'ai-msg';
  box.append(user, answer);
  if (running.get(chat.id)?.turn === turn) running.get(chat.id).answer = answer;
  renderTurn(chat, turn, answer);
  return answer;
}

function renderTurn(chat, turn, answer) {
  const run = running.get(chat.id);
  const busy = run?.turn === turn;
  const steps = turn.steps || [];
  const expanded = answer.querySelector('details')?.open;
  const box = $('aiMessages');
  const follow = box.scrollHeight - box.scrollTop - box.clientHeight < 50;
  const duration = busy ? Math.floor((Date.now() - run.started) / 1000) : turn.seconds;
  const status = busy ? run.status : turn.notice && !turn.reply ? '已结束' : '已完成';
  const progress = `<span class="${busy ? 'chat-busy' : ''}">${esc(status)}</span> · <time>${duration}s</time>`;
  answer.innerHTML = `
    <div class="ai-msg-head">${esc(turn.model)}</div>
    ${steps.length ? `<details class="ai-think-card" ${busy && expanded ? 'open' : ''}>
      <summary class="ai-think-sum">${duration == null ? '工作记录' : progress} · ${steps.length} 步</summary>
      <div class="ai-think-body">${steps.map(esc).join('<br>')}</div></details>` :
      duration == null ? '' : '<div class="ai-pending">' + progress + '</div>'}
    <div class="ai-msg-body ai-md">${turn.reply ? renderSafeMarkdown(turn.reply) : ''}</div>
    ${turn.notice ? '<div class="chat-notice">' + esc(turn.notice) + '</div>' : ''}`;
  if (!busy) {
    const body = answer.querySelector('.ai-msg-body');
    const actions = document.createElement('div');
    actions.className = 'reply-actions';
    const copy = async text => showToast(await copyPlainText(text) ? '已复制' : '复制失败');
    if (turn.reply) {
      const quote = iconButton('quote', '引用', () => {
        const selected = window.getSelection();
        const text = selected && body.contains(selected.anchorNode) && body.contains(selected.focusNode)
          ? selected.toString().trim() : '';
        state.attachedRefs = state.attachedRefs.filter(r => r.type !== 'quote');
        state.attachedRefs.push({ type: 'quote', text: text || body.innerText.trim() || turn.reply });
        renderAttachedRefs();
        $('aiInput').focus();
      });
      quote.onmousedown = e => e.preventDefault();
      actions.append(iconButton('copy', '复制', () => copy(turn.reply)), quote);
    }
    actions.append(iconButton('retry', turn.notice ? '重试' : '重新生成', () => {
      if (running.has(chat.id) || $('aiInput').value.trim() || state.attachedRefs.length) return showToast('请先处理当前输入');
      $('aiInput').value = turn.ask;
      state.attachedRefs = (turn.refs || []).filter(r => !['link', 'style'].includes(r.type));
      renderAttachedRefs();
      submitMessage();
    }));
    const more = document.createElement('div');
    more.hidden = true;
    more.className = 'reply-more';
    if (turn.reply) more.append(iconButton('copy', '复制纯文本', () => copy(body.innerText)));
    more.append(iconButton('undo', '重新编辑提问', () => {
      if ($('aiInput').value.trim()) return showToast('请先处理当前输入');
      $('aiInput').value = turn.ask;
      $('aiInput').focus();
    }));
    actions.append(iconButton('more', '更多操作', () => { more.hidden = !more.hidden; }), more);
    if (turn.learned && memory.split('\n').includes(turn.learned)) {
      actions.append(iconButton('undo', '撤销记忆 · ' + turn.learned, e => {
        memory = memory.split('\n').filter(line => line !== turn.learned).join('\n');
        savePreferences();
        e.currentTarget.remove();
      }));
    }
    answer.append(actions);
  }
  if (turn.login) {
    const btn = document.createElement('button');
    btn.className = 'ai-act-btn';
    btn.textContent = '打开终端登录';
    btn.onclick = async () => {
      const r = await fetch('/api/agent/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agentId: turn.login }) });
      showToast(r.ok ? '请完成登录后重试' : '无法打开登录窗口');
    };
    answer.append(btn);
  }
  if (turn.review) {
    const { slug } = turn.review;
    const link = document.createElement('button');
    link.className = 'chat-edit-link';
    link.title = '在编辑器中审阅';
    link.innerHTML = chatIcon('file') + '<span>' + esc(slug.split('/').pop()) + '</span>' +
      '<small>' + reviewParts(turn.review).changes.length + ' 处修改</small>' + chatIcon('open');
    link.onclick = async () => {
      if (state.activeSlug !== slug || state.activePageTab) await openArticle(slug);
      if (turn.review && !showReview(chat, turn)) showToast('原稿已变化，请重新生成修改建议');
    };
    answer.append(link);
  }
  if (follow) box.scrollTop = box.scrollHeight;
}

const normalizeLines = text => text.replace(/\r\n/g, '\n');
let editingReview = null;

function reviewParts({ before, after }) {
  const parts = diffLines(before, after);
  const changes = [];
  let from = 0;
  for (const [i, part] of parts.entries()) {
    if (part.added || part.removed) {
      if (part.removed || !parts[i - 1]?.removed) changes.push({ from, lines: 0 });
      part.change = changes.at(-1);
      if (part.added) part.change.lines = part.count;
      else part.change.removed = part.value;
    }
    if (!part.removed) from += normalizeLines(part.value).length;
  }
  return { parts, changes };
}

function closeReview() {
  liveEditor?.closeReview();
  if (editingReview) $('saveState').textContent = '已保存';
  editingReview = null;
  $('editReviewBar').hidden = true;
  $('btnEditorMode').disabled = false;
  $('titleInput').readOnly = false;
}

function restoreReview() {
  if (!state.activeSlug || editingReview) return;
  for (const chat of [...chats.values()].sort((a, b) => b.updated - a.updated)) {
    for (const turn of [...chat.turns].reverse()) {
      if (turn.review?.slug === state.activeSlug && showReview(chat, turn)) return;
    }
  }
}

function moveLinkedChats(from, to) {
  for (const chat of chats.values()) {
    if (chat.slug !== from && !chat.slug?.startsWith(from + '/')) continue;
    chat.slug = to + chat.slug.slice(from.length);
    for (const turn of chat.turns) {
      if (turn.review) turn.review.slug = chat.slug;
    }
    persistChat(chat.id, chat);
  }
  updateChatBar();
}

function showReview(chat, turn, index = 0) {
  if (!liveEditor) return;
  const review = turn.review;
  if (!review || state.isFixture || editingReview?.saving || state.activeSlug !== review.slug || $('editor').value !== normalizeLines(review.before)) return false;
  const { parts, changes } = reviewParts(review);
  if (!changes.length) return false;
  const bar = $('editReviewBar');
  const count = document.createElement('span');
  const current = editingReview = { chat, turn };
  const go = n => {
    index = (n + changes.length) % changes.length;
    changes.forEach((c, i) => c.element.classList.toggle('current', i === index));
    count.textContent = (index + 1) + ' / ' + changes.length;
    liveEditor.revealReview(changes[index].from);
  };
  const decide = async (accept, target) => {
    if (editingReview !== current || current.saving) return;
    current.saving = true;
    const { before, slug } = review;
    const content = parts.filter(part => {
      if (!part.change) return true;
      const selected = !target || part.change === target;
      return selected === accept ? part.added : part.removed;
    }).map(part => part.value).join('');
    try {
      if (accept) {
        await flushPendingSave();
        if (editingReview !== current || $('editor').value !== normalizeLines(before)) return;
        const res = await fetch('/api/articles/' + encodeURIComponent(slug), {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content, baseContent: before }),
        });
        if (res.status === 409) current.conflict = true;
        if (!res.ok) throw new Error(current.conflict ? '原稿已变化，请重新生成建议' : '写入失败');
        review.before = content;
        review.accepted = true;
        if (state.activeSlug === slug && $('editor').value === normalizeLines(before)) {
          $('editor').value = content;
          liveEditor.setValue(content, { slug, manifest: state.activeManifest });
          renderPreview();
          updateStatusBar();
        }
      } else {
        review.after = content;
      }
      if (review.before === review.after) {
        turn.notice = review.accepted ? '已采纳修改' : '已保留原文';
        delete turn.review;
      }
      if (editingReview === current) {
        closeReview();
        if (turn.review) showReview(chat, turn, target ? changes.indexOf(target) : 0);
        else if (current.conflict) await openArticle(slug);
      }
      persistChat(chat.id, chat);
      if (currentChat === chat) {
        const answer = $('aiMessages').querySelectorAll('.ai-msg:not(.user)')[chat.turns.indexOf(turn)];
        if (answer) renderTurn(chat, turn, answer);
      }
      if (accept) await loadArticles();
    } catch (err) { showToast(err.message); }
    finally { current.saving = false; }
  };
  for (const change of changes) {
    const block = change.element = document.createElement('div');
    block.className = 'edit-change';
    if (change.removed) {
      const removed = document.createElement('del');
      removed.textContent = change.removed.replace(/\r?\n$/, '') || ' ';
      block.append(removed);
    }
    const buttons = document.createElement('div');
    buttons.append(iconButton('accept', '接受此处', () => decide(true, change)),
      iconButton('reject', '拒绝此处', () => decide(false, change)));
    block.append(buttons);
  }
  bar.replaceChildren(iconButton('up', '上一处', () => go(index - 1)), count,
    iconButton('down', '下一处', () => go(index + 1)),
    iconButton('acceptAll', '接受全部剩余修改', () => decide(true)),
    iconButton('rejectAll', '拒绝全部剩余修改', () => decide(false)));
  bar.hidden = false;
  $('saveState').textContent = '待审阅';
  $('btnEditorMode').disabled = true;
  $('titleInput').readOnly = true;
  liveEditor.showReview(normalizeLines(review.after), changes);
  go(Math.min(index, changes.length - 1));
  return true;
}

function savePreferences() {
  persistChat('memory', { enabled: $('autoMemory').checked, text: memory });
  $('memoryText').value = memory;
}

function learnPreference(chat, turn) {
  if (!$('autoMemory').checked || turn.ask.length > 180) return;
  const explicit = turn.ask.match(/^(?:请)?(?:记住(?:了|一下)?[，,:： ]*|以后|今后|往后|每次)([^。！？\n]{3,80})/);
  const repeated = turn.ask.match(/^(?:请)?((?:少用|多用|不要用|别用|避免|尽量用)[^。！？\n]{2,35})/);
  const line = (explicit?.[1] || repeated?.[1] || '').trim();
  if (!line || /这次|本次|这篇|今天|这段|密码|密钥|手机号|身份证|https?:|@|\d{7}/i.test(line)) return;
  if (!explicit && !chat.turns.slice(0, -1).some(t => t.ask.includes(line))) return;
  if (memory.includes(line) || memory.length + line.length >= 4000) return;
  memory = [memory, line].filter(Boolean).join('\n');
  turn.learned = line;
  savePreferences();
}

function renderQueue() {
  const chat = currentChat;
  const box = $('chatQueue');
  box.hidden = !chat?.queue?.length;
  if (box.hidden) return;
  box.innerHTML = chat.queue.map((item, i) => `<div data-index="${i}">
    <span>${i === 0 && !running.has(chat.id) ? '<button data-next>继续</button>' : '排队'}</span>
    <input aria-label="编辑排队消息" value="${esc(item.prompt)}" />
    <button data-remove aria-label="删除排队消息">×</button></div>`).join('');
  for (const row of box.children) {
    const i = Number(row.dataset.index);
    const item = chat.queue[i];
    const input = row.querySelector('input');
    input.oninput = () => { item.prompt = input.value; };
    input.onchange = () => persistChat(chat.id, chat);
    input.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } };
    row.querySelector('[data-remove]').onclick = e => {
      e.preventDefault();
      chat.queue.splice(i, 1);
      renderQueue();
      persistChat(chat.id, chat);
    };
    if (i === 0 && !running.has(chat.id)) row.querySelector('[data-next]').onclick = e => {
      e.preventDefault();
      nextMessage(chat);
    };
  }
}

function nextMessage(chat) {
  if (!chat.queue?.length || running.has(chat.id)) return;
  if (!chat.queue[0].prompt.trim()) return;
  runAgentChat(chat, chat.queue.shift());
}

async function submitMessage(steer = false) {
  if (uploading) return showToast('请等待附件添加完成');
  const active = getActiveAgent();
  if (!active) return showToast('请先在 Agent 配置中安装或登录智能体');
  const input = $('aiInput');
  const prompt = input.value.trim() || (state.attachedRefs.some(r => r.type === 'file') ? '请分析附件' : '');
  if (!prompt) return;
  const chat = currentChat ||= {
    id: crypto.randomUUID(), title: prompt.slice(0, 32), turns: [],
    slug: state.isFixture || detached ? '' : state.activeSlug || '',
  };
  const run = running.get(chat.id);
  if (steer && run) {
    if (/^@(公众号|复盘)/.test(prompt) || !run.turnId || state.attachedRefs.some(ref => ['file', 'selection', 'quote', 'analytics'].includes(ref.type))) return showToast('当前无法立即补充这条消息，可按 Enter 排队');
    try {
      const res = await fetch('/api/agent/steer', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ threadId: chat.session.id, turnId: run.turnId, text: prompt }) });
      if (!res.ok) throw new Error();
      run.turn.ask += '\n补充：' + prompt;
      run.answer.previousElementSibling.querySelector(':scope > span').textContent = run.turn.ask;
      if (chat === currentChat && input.value.trim() === prompt) input.value = '';
      persistChat(chat.id, chat);
    } catch { showToast('未能插入当前任务，消息已保留'); }
    return;
  }
  detached = false;
  const model = getActiveModel(active);
  const effort = getActiveEffort(active, model);
  const item = { prompt, agentId: active.id, modelId: resolveWireModelId(active, model, effort),
    label: model?.label || active.name, effort, refs: [...state.attachedRefs] };
  chat.refs = state.attachedRefs = item.refs.filter(ref => ref.type === 'article');
  renderAttachedRefs();
  chat.draft = input.value = '';
  input.style.height = '';
  if (!run) return runAgentChat(chat, item);
  (chat.queue ||= []).push(item);
  renderQueue();
  persistChat(chat.id, chat);
}

async function runAgentChat(chat,item) {
  try { await runtime.call('ai','send',chat,item); }
  catch (err) { if (enabled('ai')) showToast(err.message); }
}

let quota = [];
let quotaUpdated = 0;
let quotaAttempt = 0;
let quotaPending = false;

function renderLimits() {
  const supported = getActiveAgent()?.id === 'codex';
  const btn = $('btnChatLimits');
  const left = w => Math.max(0, Math.min(100, 100 - w.usedPercent));
  const primary = supported && quota[0];
  btn.style.setProperty('--remain', primary ? left(primary) + '%' : '0%');
  btn.title = primary ? '剩余额度 ' + left(primary) + '%' : '查看账户额度';
  const panel = $('chatLimits');
  panel.innerHTML = !supported ? '当前智能体未提供可读取的额度' :
    !quota.length ? (quotaPending ? '正在读取额度…' : '暂时无法读取 Codex 额度') :
    quota.map(w => {
      const mins = Number(w.windowDurationMins);
      const label = mins === 10080 ? '每周' : mins % 60 ? mins + ' 分钟' : mins / 60 + ' 小时';
      const reset = w.resetsAt ? new Date(w.resetsAt * 1000).toLocaleString('zh-CN') + ' 重置' : '';
      return `<div>${label}额度 · 剩余 ${left(w)}%</div><progress max="100" value="${left(w)}"></progress><small>${reset}</small>`;
    }).join('') + '<div><small>更新于 ' + new Date(quotaUpdated).toLocaleTimeString('zh-CN') + '</small></div>';
  const context = currentChat?.context;
  if (supported && context?.total) panel.insertAdjacentHTML('beforeend', '<div>上下文已用 ' + Math.round(context.used / context.total * 100) + '%</div>');
}

async function refreshLimits(force = false) {
  if (!enabled('ai')) return;
  if (getActiveAgent()?.id !== 'codex' || quotaPending || (!force && Date.now() - quotaAttempt < 60000)) return renderLimits();
  quotaPending = true;
  quotaAttempt = Date.now();
  renderLimits();
  try {
    const { limits } = await (await fetch('/api/agents/codex/limits')).json();
    if (limits?.length) {
      quota = limits;
      quotaUpdated = Date.now();
    }
  } catch { /* Keep last known windows and their timestamp. */ }
  quotaPending = false;
  renderLimits();
}

function updateStatusBar() {
  const raw = $('editor').value || '';
  const words = raw.replace(/<[^>]+>/g, '').replace(/\s+/g, '').length;
  const mins = Math.max(1, Math.round(words / 450));
  const imgs = Array.isArray(state.activeManifest?.images) ? state.activeManifest.images.length : 0;
  $('sbWords').textContent = `${fmtNum(words)} 字`;
  $('sbReadTime').textContent = `${mins} 分钟`;
  $('sbImages').textContent = `${imgs} 图`;

  const activeAgent = getActiveAgent();
  const agentBtnHtml = `<button class="sb-plug sb-agent" id="sbAgent" type="button" title="点击打开本地 Agent 面板 (Ctrl+J)"><i class="sb-dot ${activeAgent ? 'ok' : ''}"></i>${esc(activeAgent ? activeAgent.name : '未检测到 Agent')}</button>`;
  const otherPluginsHtml = state.plugins
    .filter((p) => p.slot !== 'agent')
    .map((p) => {
      const coseOnline = p.id === 'doocs-cose' && state.publish.coseConnected;
      const status = coseOnline ? 'online' : p.status;
      const ok = status === 'online' || status === 'ready';
      const warn = status === 'standby';
      const short = PLUGIN_SHORT_NAMES[p.id] || p.name || p.id;
      return `<button class="sb-plug" data-go-plugins="1" type="button"><i class="sb-dot ${ok ? 'ok' : (warn ? 'warn' : '')}"></i>${esc(short)}</button>`;
    }).join('');
  $('sbPlugins').innerHTML = (enabled('ai') ? agentBtnHtml : '') + otherPluginsHtml;
  $('sbAgent')?.addEventListener('click', () => toggleAi(true));
  $('sbPlugins').querySelectorAll('[data-go-plugins]').forEach((b) => {
    b.addEventListener('click', () => switchView('plugins'));
  });

  if ($('crumbPath')) {
    const slugPath = state.isFixture
      ? 'fixtures / kitchen-sink'
      : (state.activeSlug
        ? `${state.vaultName || 'Vault'} / ${state.activeSlug.replace(/\.md$/i, '').split('/').join(' / ')}`
        : (state.vaultName || 'Vault'));
    $('crumbPath').textContent = slugPath;
  }
  if ($('crumbMeta')) {
    $('crumbMeta').textContent = `${fmtNum(words)} 字 · ${mins} 分钟`;
  }
}

const runtime = createRuntime();
const viewModules = {
  profile: () => import('./profile-plugin.js'),
  calendar: () => import('./calendar-plugin.js'),
};

async function showPlugin(id) {
  if (!enabled(id)) return;
  const root = $('view-' + id);
  try {
    await runtime.activate(id, viewModules[id], {
      root, esc, fmtNum,
      documents: () => state.articles.map(({slug, title, updatedAt, wordCount}) => ({slug, title, updatedAt, wordCount})),
      open: slug => { if (enabled('editor')) { switchView('write'); openArticle(slug); } else showToast('请先启用编辑器'); },
    });
    if (enabled(id)) await runtime.call(id, 'show');
  } catch (err) {
    if (enabled(id)) root.textContent = '加载失败：' + err.message;
  }
}

function switchView(view) {
  if (!visible(view)) return;
  if (view !== 'write') {
    unmountWorkspacePageTab();
    closeTabLauncher();
  }
  state.view = view;
  document.querySelectorAll('.rail-btn[data-view]').forEach((el) => {
    el.classList.toggle('active', el.dataset.view === view);
  });
  document.querySelectorAll('.view').forEach((el) => {
    el.classList.toggle('active', el.id === `view-${view}` || (view === 'write' && el.classList.contains('in-tab')));
  });
  if (view === 'radar') renderRadar();
  if (viewModules[view]) showPlugin(view);
  if (view === 'review') renderReview();
  if (view === 'plugins') renderPlugins();
  if (view === 'agents') renderAgentsConfigView();
  if (view === 'browser') renderBrowserView();
  syncBrowserViewportBounds();
}

function isAnyModalOpen() {
  return !$('updateMask').hidden
    || $('filePreview').open
    || !$('chatLimits').hidden
    || !$('publishMask').hidden
    || !$('folderModalMask').hidden
    || !$('newArticleMask').hidden
    || !$('paletteMask').hidden
    || Boolean($('tabLauncher') && !$('tabLauncher').hidden);
}

function isViewSurfaceActive(name) {
  return state.view === name || (state.view === 'write' && state.activePageTab === name);
}

function isBrowserSurfaceActive() {
  return isViewSurfaceActive('browser');
}

function syncBrowserViewportBounds() {
  if (!enabled('browser') || !isDesktopMode() || !desktopBridge?.browserSetBounds) return;
  const activeTab = state.browser.tabs.find((t) => t.id === state.browser.activeTabId);
  const shouldShow = isBrowserSurfaceActive() && !isAnyModalOpen() && Boolean(activeTab?.url);
  if (!shouldShow) {
    desktopBridge.browserSetBounds({ visible: false }).catch(() => {});
    return;
  }
  const vp = $('browserViewport');
  if (!vp) return;
  const r = vp.getBoundingClientRect();
  desktopBridge.browserSetBounds({
    visible: true,
    x: Math.round(r.left),
    y: Math.round(r.top),
    width: Math.round(r.width),
    height: Math.round(r.height),
  }).catch(() => {});
}

let browserUi;
const renderBrowserView = () => browserUi?.renderBrowserView();
const navigateBrowser = input => browserUi?.navigateBrowser(input);
const applyBrowserSnapshot = snapshot => browserUi?.applyBrowserSnapshot(snapshot);

function saveCollapsedFolders() {
  try {
    localStorage.setItem('cde.collapsedFolders', JSON.stringify(Array.from(state.collapsedFolders)));
  } catch { /* ignore */ }
}

const STATUS_LABELS = { draft: '草稿', ready: '待发', archived: '已归档' };

function formatPublishedTooltip(published) {
  const entries = Object.entries(published || {});
  if (!entries.length) return '';
  const nameMap = new Map(state.protocols.map((p) => [p.id, p.name]));
  return entries
    .map(([pid, dt]) => `${nameMap.get(pid) || pid}${dt && dt !== 'true' ? ` (${dt})` : ''}`)
    .join('、');
}

function renderStatusControl() {
  const propsWrap = $('docProps');
  const wrap = $('statusWrap');
  if (!wrap) return;
  const titleEl = $('titleInput');
  if (titleEl) {
    titleEl.disabled = !state.activeSlug && !state.isFixture;
    titleEl.placeholder = state.activeSlug || state.isFixture ? '未命名稿件' : '选择或新建一篇稿件';
  }
  if (!state.activeSlug || state.isFixture) {
    if (propsWrap) propsWrap.hidden = true;
    closeStatusMenu();
    return;
  }
  if (propsWrap) {
    propsWrap.hidden = false;
    propsWrap.classList.toggle('open', state.propsOpen);
    const body = $('propsBody');
    if (body) body.hidden = !state.propsOpen;
    $('btnToggleProps')?.setAttribute('aria-expanded', String(state.propsOpen));
  }
  const st = state.activeStatus || 'draft';
  const stLabel = STATUS_LABELS[st] || '草稿';
  $('statusPillLabel').textContent = stLabel;
  const dot = $('statusPillDot');
  dot.className = `st-dot ${st === 'ready' ? 'ready' : st === 'archived' ? 'archived' : ''}`;
  document.querySelectorAll('.status-opt[data-set-status]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.setStatus === st);
  });

  const pubEntries = Object.entries(state.activePublished || {});
  if ($('propsSummary')) {
    $('propsSummary').textContent = pubEntries.length
      ? `${stLabel} · 已发 ${pubEntries.length} 平台`
      : stLabel;
  }
  if ($('propsPubList')) {
    if (!pubEntries.length) {
      $('propsPubList').innerHTML = '<span class="prop-empty">未分发</span>';
    } else {
      const nameMap = new Map(state.protocols.map((p) => [p.id, p.name]));
      $('propsPubList').innerHTML = pubEntries.map(([pid, dt]) => {
        const label = nameMap.get(pid) || pid;
        const suffix = dt && dt !== 'true' ? ` · ${dt}` : '';
        return `<span class="prop-chip">${esc(label)}${esc(suffix)}</span>`;
      }).join('');
    }
  }
}

function closeStatusMenu() {
  const menu = $('statusMenu');
  if (menu) menu.hidden = true;
  $('btnArticleStatus')?.setAttribute('aria-expanded', 'false');
}

async function setArticleStatus(nextStatus) {
  closeStatusMenu();
  if (!state.activeSlug || state.isFixture) return;
  await flushPendingSave();
  const targetSlug = state.activeSlug;
  if (!targetSlug || state.isFixture) return;
  try {
    const resp = await fetch(`/api/articles/${encodeURIComponent(targetSlug)}/meta`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: nextStatus }),
    });
    if (!resp.ok) { showToast('状态更新失败'); return; }
    const data = await resp.json();
    if (state.activeSlug === targetSlug) {
      state.activeStatus = data.article?.status || nextStatus;
      renderStatusControl();
      renderDocTabs();
    }
    await loadArticles();
    showToast(`已标记为「${STATUS_LABELS[nextStatus] || nextStatus}」`);
  } catch {
    showToast('状态更新失败');
  }
}

async function recordPublishedPlatforms(slug, platformIds) {
  if (!slug || !Array.isArray(platformIds) || !platformIds.length) return;
  try {
    const resp = await fetch(`/api/articles/${encodeURIComponent(slug)}/meta`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ publishedAdd: platformIds }),
    });
    if (!resp.ok) return;
    const data = await resp.json();
    if (state.activeSlug === slug && data.article?.published) {
      state.activePublished = data.article.published;
      renderStatusControl();
    }
    await loadArticles();
  } catch { /* best-effort ledger write-back */ }
}

const TAB_CLOSE_SVG = '<svg viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>';

function setArticleActionsVisible(visible) {
  ['btnEditorMode', 'btnTogglePreview', 'btnCopyMd', 'btnOpenDoocs'].forEach((id) => {
    const el = $(id);
    if (el) el.hidden = !visible;
  });
}

function unmountWorkspacePageTab({ silent = false } = {}) {
  const hadPage = Boolean(state.activePageTab);
  if (state.activePageTab === 'chat') {
    $('previewPane').before($('aiDrawer'));
    $('btnChatExpand').title = '在标签页中打开';
    $('btnChatExpand').setAttribute('aria-label', '在标签页中打开');
    state.activePageTab = null;
    applySplitLayout();
  }
  const host = $('workspacePageHost');
  const stage = document.querySelector('.stage');
  if (host && stage) {
    host.querySelectorAll(':scope > .view').forEach((el) => {
      el.classList.remove('in-tab', 'active');
      stage.appendChild(el);
    });
    host.hidden = true;
  }
  const docBody = $('editorDocBody');
  if (docBody) docBody.hidden = false;
  setArticleActionsVisible(true);
  state.activePageTab = null;
  if (hadPage && !silent) {
    renderDocTabs();
    renderSheetList();
  }
  syncBrowserViewportBounds();
}

async function openWorkspacePageTab(pageKey, { url = '' } = {}) {
  if (!WORKSPACE_PAGES[pageKey] || !visible(pageKey)) return;
  closePublishModal();
  closeTabLauncher();
  await flushPendingSave();
  if (state.view !== 'write') switchView('write');
  unmountWorkspacePageTab({ silent: true });
  state.activePageTab = pageKey;
  state.isFixture = false;
  if (state.previewOpen) {
    state.previewOpen = false;
    applySplitLayout();
  }
  const tabId = `page:${pageKey}`;
  if (!state.openTabs.includes(tabId)) {
    state.openTabs.push(tabId);
    saveOpenTabs();
  }
  const viewEl = $(`view-${pageKey}`);
  const host = $('workspacePageHost');
  const docBody = $('editorDocBody');
  if (pageKey === 'chat') {
    host.appendChild($('aiDrawer'));
    host.hidden = false;
    applySplitLayout();
    $('btnChatExpand').title = '移回侧栏';
    $('btnChatExpand').setAttribute('aria-label', '移回侧栏');
    $('aiInput').focus();
  } else if (viewEl && host) {
    viewEl.classList.add('active', 'in-tab');
    host.appendChild(viewEl);
    host.hidden = false;
  }
  if (docBody) docBody.hidden = true;
  setArticleActionsVisible(false);

  if (pageKey === 'browser') {
    renderBrowserView();
    if (url) navigateBrowser(url);
  } else if (pageKey === 'radar') {
    renderRadar();
  } else if (viewModules[pageKey]) {
    showPlugin(pageKey);
  } else if (pageKey === 'review') {
    renderReview();
  } else if (pageKey === 'agents') {
    renderAgentsConfigView();
  }
  renderDocTabs();
  renderSheetList();
  syncBrowserViewportBounds();
}

function renderDocTabs() {
  const box = $('docTabs');
  if (!box) return;
  const artMap = new Map(state.articles.map((a) => [a.slug, a]));
  const tabsHtml = state.openTabs.map((tabId) => {
    const pageKey = getPageTabKey(tabId);
    if (pageKey) {
      const meta = WORKSPACE_PAGES[pageKey];
      const isActive = state.activePageTab === pageKey;
      return `
        <div class="doc-tab ${isActive ? 'active' : ''}" data-tab-id="${esc(tabId)}" role="tab" aria-selected="${isActive}" tabindex="0" title="${esc(meta.title)}">
          ${meta.icon}
          <span class="doc-tab-title">${esc(meta.title)}</span>
          <button class="doc-tab-close" data-close-tab="${esc(tabId)}" type="button" title="关闭标签" aria-label="关闭标签">${TAB_CLOSE_SVG}</button>
        </div>`;
    }
    const art = artMap.get(tabId);
    const isActive = !state.isFixture && !state.activePageTab && tabId === state.activeSlug;
    const title = isActive && $('titleInput')?.value?.trim()
      ? $('titleInput').value.trim()
      : (art?.title || tabId.split('/').pop().replace(/\.md$/i, ''));
    const st = isActive ? state.activeStatus : (art?.status || 'draft');
    const dotCls = st === 'archived' || st === 'published' ? 'archived' : st === 'ready' ? 'ready' : '';
    return `
      <div class="doc-tab ${isActive ? 'active' : ''}" data-tab-id="${esc(tabId)}" role="tab" aria-selected="${isActive}" tabindex="0" title="${esc(tabId.replace(/\.md$/i, ''))}">
        <i class="st-dot ${dotCls}"></i>
        <span class="doc-tab-title">${esc(title)}</span>
        <button class="doc-tab-close" data-close-tab="${esc(tabId)}" type="button" title="关闭标签" aria-label="关闭标签">${TAB_CLOSE_SVG}</button>
      </div>`;
  }).join('');

  const fixtureTabHtml = state.isFixture && !state.activePageTab
    ? `<div class="doc-tab active" role="tab" aria-selected="true" title="排版基准稿（只读）"><i class="st-dot ready"></i><span class="doc-tab-title">排版基准稿</span></div>`
    : '';

  box.innerHTML = tabsHtml + fixtureTabHtml;
  box.querySelectorAll('.doc-tab[data-tab-id]').forEach((tabEl) => {
    const tabId = tabEl.dataset.tabId;
    const activate = () => {
      const pageKey = getPageTabKey(tabId);
      if (pageKey) {
        if (state.activePageTab !== pageKey) openWorkspacePageTab(pageKey);
      } else if (tabId !== state.activeSlug || state.isFixture || state.activePageTab) {
        openArticle(tabId);
      }
    };
    tabEl.addEventListener('click', (e) => {
      if (e.target.closest('.doc-tab-close')) return;
      activate();
    });
    tabEl.addEventListener('auxclick', (e) => {
      if (e.button === 1) {
        e.preventDefault();
        closeDocTab(tabId);
      }
    });
    tabEl.addEventListener('keydown', (e) => {
      if (e.target.closest('.doc-tab-close')) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        activate();
      }
    });
  });
  box.querySelectorAll('.doc-tab-close[data-close-tab]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeDocTab(btn.dataset.closeTab);
    });
  });
  box.querySelector('.doc-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function addOpenTab(slug) {
  if (!slug) return;
  if (!state.openTabs.includes(slug)) {
    state.openTabs.push(slug);
    saveOpenTabs();
  }
  renderDocTabs();
}

async function closeDocTab(tabId) {
  const idx = state.openTabs.indexOf(tabId);
  if (idx === -1) return;
  const pageKey = getPageTabKey(tabId);
  const wasActive = pageKey
    ? state.activePageTab === pageKey
    : (!state.activePageTab && state.activeSlug === tabId);
  if (!pageKey && state.activeSlug === tabId) {
    await flushPendingSave();
  }
  state.openTabs.splice(idx, 1);
  saveOpenTabs();
  if (wasActive) {
    if (pageKey) unmountWorkspacePageTab();
    const nextId = state.openTabs[idx] || state.openTabs[idx - 1] || null;
    if (nextId) {
      const nextPage = getPageTabKey(nextId);
      if (nextPage) await openWorkspacePageTab(nextPage);
      else await openArticle(nextId);
    } else {
      closeReview();
      state.activeSlug = null;
      updateChatBar();
      state.activeTitle = '';
      state.activeStatus = 'draft';
      state.activePublished = {};
      state.activeManifest = null;
      $('titleInput').value = '';
      $('editor').value = '';
      $('saveState').textContent = '';
      $('saveState').classList.remove('dirty');
      if (liveEditor) liveEditor.setValue('', { slug: null, manifest: null, assetBaseUrl: null });
      renderStatusControl();
      renderSheetList();
      renderDocTabs();
      renderPreview();
      updateStatusBar();
    }
  } else {
    renderDocTabs();
  }
}

/* Orca-style Omni New-Tab Launcher */
function looksLikeUrl(raw) {
  const s = String(raw || '').trim();
  if (!s || /\s/.test(s)) return false;
  return /^https?:\/\//i.test(s) || /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(s);
}

function positionTabLauncher() {
  const pop = $('tabLauncher');
  const anchor = $('tabLauncherAnchor')?.getBoundingClientRect();
  if (!pop || !anchor) return;
  const popW = Math.min(316, window.innerWidth - 24);
  pop.style.top = `${Math.round(anchor.bottom + 6)}px`;
  pop.style.left = `${Math.round(Math.max(12, Math.min(anchor.left, window.innerWidth - popW - 12)))}px`;
}

function openTabLauncher() {
  const pop = $('tabLauncher');
  if (!pop) return;
  closeStatusMenu();
  closeAgentPopover();
  closeComposerMenu();
  state.tabLauncher.open = true;
  state.tabLauncher.idx = 0;
  pop.hidden = false;
  positionTabLauncher();
  $('btnNewTab')?.setAttribute('aria-expanded', 'true');
  const inp = $('tabLauncherInput');
  if (inp) inp.value = '';
  renderTabLauncher();
  syncBrowserViewportBounds();
  inp?.focus();
}

function closeTabLauncher() {
  const pop = $('tabLauncher');
  if (!pop || pop.hidden) return;
  state.tabLauncher.open = false;
  pop.hidden = true;
  $('btnNewTab')?.setAttribute('aria-expanded', 'false');
  syncBrowserViewportBounds();
}

function executeTabLaunch(action) {
  closeTabLauncher();
  if (!action) return;
  if (action === 'new-article') {
    createArticle('');
    return;
  }
  if (action === 'ai') {
    toggleAi(true);
    return;
  }
  if (action.startsWith('url:')) {
    openWorkspacePageTab('browser', { url: action.slice(4) });
    return;
  }
  if (isPageTabId(action)) {
    openWorkspacePageTab(getPageTabKey(action));
    return;
  }
  if (action.startsWith('article:')) {
    openArticle(action.slice(8));
  }
}

function renderTabLauncher() {
  const listEl = $('tabLauncherList');
  if (!listEl) return;
  const raw = ($('tabLauncherInput')?.value || '').trim();
  const q = raw.toLowerCase();
  const items = [];

  if (enabled("browser") && looksLikeUrl(raw)) {
    const href = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    items.push({
      action: `url:${href}`,
      title: `打开网址：${raw}`,
      sub: '浏览器',
      icon: WORKSPACE_PAGES.browser.icon,
    });
  }

  if (q) {
    if (liveEditor && '新建稿件 new article'.includes(q)) {
      items.push({
        action: 'new-article',
        title: '新建稿件',
        sub: '操作',
        icon: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
      });
    }
    if (enabled('ai') && 'ai 助手 对话 chat'.includes(q)) {
      items.push({
        action: 'ai',
        title: '打开 AI 助手',
        sub: '面板',
        icon: WORKSPACE_PAGES.agents.icon,
      });
    }
    for (const [key, meta] of Object.entries(WORKSPACE_PAGES)) {
      if (!visible(key)) continue;
      if (meta.title.toLowerCase().includes(q) || meta.keywords.includes(q)) {
        items.push({
          action: `page:${key}`,
          title: meta.title,
          sub: '页面',
          icon: meta.icon,
        });
      }
    }
  }

  const matchedArticles = (liveEditor ? state.articles : []).filter((a) => {
    if (!q) return a.status !== 'archived';
    return a.title.toLowerCase().includes(q)
      || a.slug.toLowerCase().includes(q)
      || (a.folder || '').toLowerCase().includes(q);
  }).slice(0, 12);

  const DOC_SVG = '<svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/></svg>';
  for (const a of matchedArticles) {
    items.push({
      action: `article:${a.slug}`,
      title: a.title,
      sub: a.folder || '根目录',
      icon: DOC_SVG,
    });
  }

  state.tabLauncher.items = items;
  if (state.tabLauncher.idx >= items.length) state.tabLauncher.idx = 0;

  if (!items.length) {
    listEl.innerHTML = '<div class="tl-empty">无匹配稿件或页面</div>';
    return;
  }
  listEl.innerHTML = items.map((it, i) => `
    <button class="tl-item ${i === state.tabLauncher.idx ? 'active' : ''}" data-tl-idx="${i}" type="button">
      ${it.icon}
      <span class="tl-item-title">${esc(it.title)}</span>
      <span class="tl-item-sub">${esc(it.sub)}</span>
    </button>`).join('');

  listEl.querySelectorAll('.tl-item[data-tl-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = state.tabLauncher.items[Number(btn.dataset.tlIdx)];
      if (item) executeTabLaunch(item.action);
    });
  });
}

function toggleCollapseAllFolders() {
  const allPaths = (state.folders || []).map((f) => f.path);
  if (!allPaths.length) return;
  const allCollapsed = allPaths.every((p) => state.collapsedFolders.has(p));
  if (allCollapsed) {
    state.collapsedFolders.clear();
  } else {
    allPaths.forEach((p) => state.collapsedFolders.add(p));
  }
  saveCollapsedFolders();
  renderSheetList();
}

function renderSheetList() {
  if (enabled('files')) runtime.emit('files.refresh');
}

async function renderRadar() {
  if (!enabled('radar')) return;
  try {
    await runtime.activate('radar', () => import('./radar-plugin.js'), { root:$('radarContainer') });
    await runtime.call('radar','show',state.plugins.find(p=>p.id==='trendradar'));
  } catch (err) { if (enabled('radar')) showToast(err.message); }
}

function renderReview() {
  if (!enabled('review')) return;
  const box = $('view-review');
  if (desktopBridge && !state.pluginsLoaded) {
    box.innerHTML = '<div class="empty-line">正在加载复盘…</div>';
    return;
  }
  if (!desktopBridge?.wechatReport || !state.plugins.some(p => p.id === 'cde-analytics-native')) {
    box.innerHTML = '<div class="empty-line">请在 CDE 桌面端启用公众号复盘插件。</div>';
    return;
  }
  reviewService('show').catch(err => { if (enabled('review')) showToast('复盘加载失败：' + err.message); });
}

async function reviewService(key,...args) {
  if (!enabled('review')) throw Error('复盘未启用');
  await runtime.activate('review', () => import('./review-plugin.js'), {
    desktop:desktopBridge, root:$('view-review'), enabled, ui:{
      toast: showToast, drafts: () => state.articles,
      open: slug => { switchView('write'); openArticle(slug); },
      browse: url => {
        if (new URL(url).origin === 'https://mp.weixin.qq.com') openWorkspacePageTab('browser', { url });
      },
      ask: enabled('ai') ? askReport : null,
    },
  });
  return runtime.call('review',key,...args);
}

async function askReport(text, label, prompt = '比较文章的阅读、完读和涨粉表现，给出下一篇选题建议。') {
  await openWorkspacePageTab('chat');
  openChat();
  detached = true;
  updateChatBar();
  showHistory(false);
  state.attachedRefs.push({ type: 'analytics', text, label });
  renderAttachedRefs();
  $('aiInput').value = prompt;
  $('aiInput').dispatchEvent(new Event('input'));
  $('aiInput').focus();
}

async function openLocal(pkg) {
  const {id} = pkg;
  if (!enabled(id) || !prefs.packages.some(p=>p.id===id)) return;
  switchView('plugins');
  try {
    await runtime.activate(id, () => import('./local-plugin.js'), {
      pkg, read:()=>prefs.storage[id] || {},
      save:values=>changePlugin({action:'save',id,values}),
    });
    await runtime.call(id,'show');
  } catch (err) { showToast(err.message); }
}

let changing = false;
function syncContributions() {
  for (const el of document.querySelectorAll('[data-view],[data-launch^="page:"]')) {
    const view = el.dataset.view || el.dataset.launch.slice(5);
    el.hidden = !visible(view);
  }
  for (const id of ['editor','files','ai','publish']) document.body.classList.toggle('without-'+id,!enabled(id));
  state.openTabs = state.openTabs.filter(id => id.startsWith('page:') ? isPageTabId(id) : enabled('editor'));
  applySplitLayout();
  renderDocTabs();
  saveOpenTabs();
  if (!visible(state.view) || (state.activePageTab && !visible(state.activePageTab))) switchView('plugins');
}

async function changePlugin(change) {
  if (changing) return showToast('正在保存插件设置，请稍后重试');
  changing = true;
  const {id} = change;
  try {
    await flushPendingSave();
    if ($('saveState').classList.contains('dirty') || $('saveState').textContent === '保存失败') throw Error('请先保存稿件');
    if (['editor','ai'].includes(id) && editingReview) throw Error('请先结束稿件审阅');
    if (id === 'ai' && !change.enabled) {
      if ($('aiInput').value.trim() || state.attachedRefs.length) throw Error('请先处理未发送的消息');
      await saveQueue;
    }
    if (id === 'editor' && running.size) throw Error('请先结束正在生成的回复');
    prefs = await policy(change);
    if (['ai','editor','browser'].includes(id)) runtime.stop('review');
    if (!enabled(id) || change.action === 'remove') {
      runtime.stop(id);
    }
    if (change.action === 'toggle' && change.enabled) {
      try { await startFeature(id); }
      catch (error) {
        prefs = await policy({action:'toggle',id,enabled:false});
        throw error;
      }
    }
    syncContributions();
    if (id === 'editor' && change.enabled) await loadArticles();
    renderPlugins();
    if (change.action === 'toggle' && catalog.find(p=>p.id===id)?.manifests.length) loadPlugins().catch(err => showToast(err.message));
    return true;
  } catch (err) { showToast(err.message); }
  finally { changing = false; }
}

const renderPlugins = createCenter($('pluginsList'), {
  desktop: !!desktopBridge, enabled, toast:showToast, damaged:prefs.damaged,
  recover: async () => {
    if (!confirm('备份损坏的插件设置并恢复内置插件？')) return;
    try { await policy({action:'recover'}); location.reload(); }
    catch (err) { showToast(err.message); }
  },
  radarOffline:()=>state.pluginsLoaded && !state.plugins.find(p=>p.id==='trendradar')?.online,
  radarStatus:()=>!state.pluginsLoaded ? '检测中' : state.plugins.find(p=>p.id==='trendradar')?.online ? '已连接' : '未连接',
  local:()=>prefs.packages.map(p=>({...p, local:true, category:'本地安装'})),
  install: pkg => changePlugin({id:pkg.id, action:'install', package:pkg}),
  remove: p => confirm('移除「'+p.name+'」及其设置？') && changePlugin({id:p.id,action:'remove'}),
  refresh:loadPlugins,
  open(p) {
    if (p.local) return openLocal(p);
    if (p.id === 'ai') return openWorkspacePageTab('chat');
    if (p.id === 'files') {
      switchView('write');
      $('view-write').classList.remove('collapsed');
      $('articleSearch').focus();
      return;
    }
    if (p.id === 'publish') {
      if (!liveEditor) return showToast('请先启用写作编辑器');
      switchView('write');
      if (!state.activeSlug) return showToast('请先选择或新建一篇稿件');
      return openPublishModal();
    }
    switchView(p.view);
  },
  configureAi:()=>switchView('agents'),
  toggle:(id,value)=>changePlugin({action:'toggle',id,enabled:value}),
});
let pluginRequest = 0;
async function loadPlugins() {
  const seq = ++pluginRequest;
  const resp = await fetch('/api/plugins');
  const data = await resp.json();
  if (seq !== pluginRequest) return;
  state.plugins = data.plugins || [];
  state.pluginsLoaded = true;
  if (isViewSurfaceActive('review')) renderReview();
  updateStatusBar();
  if (isViewSurfaceActive('radar')) renderRadar();
  if (state.view === 'plugins') renderPlugins();
}

async function loadArticles() {
  const resp = await fetch('/api/articles');
  const data = await resp.json();
  state.articles = data.articles || [];
  state.folders = data.folders || [];
  state.vaultName = data.vaultName || 'Vault';
  state.vaultRoot = data.root || '';
  const validSlugs = new Set(state.articles.map((a) => a.slug));
  const prunedTabs = state.openTabs.filter((id) => isPageTabId(id) || validSlugs.has(id));
  if (prunedTabs.length !== state.openTabs.length) {
    state.openTabs = prunedTabs;
    saveOpenTabs();
  }
  renderSheetList();
  renderDocTabs();
  runtime.emit('documents.changed');
  if (liveEditor && !state.activeSlug && !state.activePageTab && !state.isFixture && state.articles.length) {
    const firstSlug = state.openTabs.find((id) => !isPageTabId(id) && validSlugs.has(id));
    const first = (firstSlug && state.articles.find((a) => a.slug === firstSlug))
      || state.articles.find((a) => a.status !== 'archived')
      || state.articles[0];
    await openArticle(first.slug);
  }
}

async function loadProtocols(signal) {
  try {
    const resp = await fetch('/api/protocols',{signal});
    if (!resp.ok) return;
    const data = await resp.json();
    if (signal.aborted) return;
    state.protocols = data.protocols || [];
  } catch {
    if (signal.aborted) return;
    state.protocols = [];
  }
  renderPreviewControls();
  renderStatusControl();
  renderPreview();
  if (state.publish.open) renderPublishModal();
  if (isBrowserSurfaceActive()) renderBrowserView();
}

let liveEditor = null;

function applyEditorMode({ focus = false } = {}) {
  const isLive = state.editorMode === 'live';
  $('liveEditor').hidden = false;
  $('sourceEditor').hidden = true;
  $('btnEditorMode').classList.toggle('on', isLive);
  $('editorModeLabel').textContent = isLive ? '实时' : '源码';
  if (liveEditor) {
    liveEditor.setMode(state.editorMode);
    if (focus) liveEditor.focus();
  }
}

function toggleEditorMode(force) {
  if (editingReview) return;
  const next = typeof force === 'string' ? force : (state.editorMode === 'live' ? 'source' : 'live');
  state.editorMode = next === 'source' ? 'source' : 'live';
  localStorage.setItem('cde.editorMode', state.editorMode);
  applyEditorMode({ focus: true });
}

async function flushPendingSave() {
  if (state.saveTimer) {
    clearTimeout(state.saveTimer);
    state.saveTimer = null;
    if (!state.isFixture && state.activeSlug) {
      await saveArticle();
      return;
    }
  }
  if (state.savePromise) {
    try { await state.savePromise; } catch { /* ignore */ }
  }
}

async function openArticle(slug) {
  if (!liveEditor) return showToast('请先启用编辑器');
  closePublishModal();
  closeTabLauncher();
  await flushPendingSave();
  const resp = await fetch(`/api/articles/${encodeURIComponent(slug)}`);
  if (!resp.ok) { showToast('无法读取文章'); return; }
  if (state.activePageTab) unmountWorkspacePageTab({ silent: true });
  const data = await resp.json();
  closeReview();
  state.activeSlug = data.article.slug;
  state.activeTitle = data.article.title || '';
  state.activeStatus = data.article.status || 'draft';
  state.activePublished = data.article.published || {};
  state.activeManifest = data.article.manifest || null;
  state.isFixture = false;
  state.assetBaseUrl = null;
  updateChatBar();
  $('titleInput').value = state.activeTitle;
  $('editor').value = data.article.content || '';
  $('saveState').textContent = '已保存';
  $('saveState').classList.remove('dirty');
  renderStatusControl();
  if (liveEditor) {
    liveEditor.setValue($('editor').value, { slug: state.activeSlug, manifest: state.activeManifest, assetBaseUrl: null });
  }
  restoreReview();
  syncEditorHighlight();
  addOpenTab(state.activeSlug);
  renderSheetList();
  runtime.emit('documents.changed');
  renderPreview();
  updateStatusBar();
}

async function openAcidTestFixture() {
  closePublishModal();
  closeTabLauncher();
  await flushPendingSave();
  if (state.activePageTab) unmountWorkspacePageTab();
  try {
    const resp = await fetch('/api/fixture/kitchen-sink');
    if (!resp.ok) { showToast('无法加载基准测试稿'); return; }
    const data = await resp.json();
    closeReview();
    state.activeSlug = null;
    state.activeTitle = data.article.title || '';
    state.activeStatus = 'draft';
    state.activePublished = {};
    state.activeManifest = data.article.manifest || null;
    state.isFixture = true;
    updateChatBar();
    state.assetBaseUrl = data.article.assetBaseUrl || '/api/fixture/asset';
    $('titleInput').value = state.activeTitle;
    $('editor').value = data.article.content || '';
    $('saveState').textContent = '基准样本（只读）';
    $('saveState').classList.remove('dirty');
    renderStatusControl();
    if (liveEditor) {
      liveEditor.setValue($('editor').value, { slug: null, manifest: state.activeManifest, assetBaseUrl: state.assetBaseUrl });
    }
    syncEditorHighlight();
    renderSheetList();
    renderDocTabs();
    switchView('write');
    togglePreview(true);
    updateStatusBar();
    showToast('已加载内置排版基准稿（只读，不写入你的稿件目录）', 2400);
  } catch {
    showToast('无法加载基准测试稿');
  }
}

async function saveArticle() {
  if (!enabled('editor')) return;
  if (editingReview) return;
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
  const task = (async () => {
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
  })();
  state.savePromise = task;
  try {
    await task;
  } finally {
    if (state.savePromise === task) state.savePromise = null;
  }
}

function scheduleSave() {
  if (state.isFixture) {
    $('saveState').textContent = '基准样本（只读）';
    return;
  }
  if (!state.activeSlug) return;
  $('saveState').textContent = '未保存';
  $('saveState').classList.add('dirty');
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(saveArticle, 800);
}

function closeNewArticleModal() {
  $('newArticleMask').hidden = true;
  syncBrowserViewportBounds();
}

function createArticle(folder = '') {
  if (!enabled('editor')) return;
  const targetFolder = typeof folder === 'string' ? folder : '';
  state.newArticleFolder = targetFolder;
  closePalette();
  closePublishModal();
  closeUpdateModal();
  closeFolderModal();
  $('newArticleFolderHint').textContent = targetFolder ? `位置：${targetFolder}/` : '位置：根目录';
  $('newArticleMask').hidden = false;
  syncBrowserViewportBounds();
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
  const folder = state.newArticleFolder || '';
  closeNewArticleModal();
  try {
    const resp = await fetch('/api/articles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, folder }),
    });
    if (!resp.ok) { showToast('新建失败'); return; }
    const data = await resp.json();
    if (folder) {
      state.collapsedFolders.delete(folder);
      saveCollapsedFolders();
    }
    await loadArticles();
    await openArticle(data.article.slug);
    switchView('write');
    showToast('已新建稿件');
  } catch {
    showToast('新建失败');
  }
}

function closeFolderModal() {
  if ($('folderModalMask')) $('folderModalMask').hidden = true;
  syncBrowserViewportBounds();
}

function openFolderModal({ mode = 'create', parent = '', targetPath = '' } = {}) {
  closePalette();
  closeNewArticleModal();
  closePublishModal();
  closeUpdateModal();
  state.folderModal = { mode, parent, targetPath };
  const input = $('folderModalInput');
  const hint = $('folderModalHint');
  if (mode === 'rename') {
    const currentName = targetPath.split('/').pop() || '';
    input.value = currentName;
    input.placeholder = '输入新的文件夹名称…';
    hint.textContent = `重命名：${targetPath}`;
  } else {
    input.value = '';
    input.placeholder = '输入文件夹名称（支持 栏目/子目录）…';
    hint.textContent = parent ? `新建于：${parent}/` : '新建文件夹';
  }
  $('folderModalMask').hidden = false;
  syncBrowserViewportBounds();
  input.focus();
  input.select();
}

async function submitFolderModal(e) {
  e.preventDefault();
  const raw = ($('folderModalInput').value || '').trim();
  if (!raw) {
    $('folderModalInput').focus();
    return;
  }
  const { mode, parent, targetPath } = state.folderModal;
  closeFolderModal();

  try {
    if (mode === 'rename') {
      const affectsActive = state.activeSlug && (state.activeSlug === targetPath || state.activeSlug.startsWith(`${targetPath}/`));
      if (affectsActive) {
        await flushPendingSave();
      }
      const parentDir = targetPath.includes('/') ? targetPath.slice(0, targetPath.lastIndexOf('/')) : '';
      const nextPath = parentDir ? `${parentDir}/${raw}` : raw;
      const resp = await fetch('/api/folders', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: targetPath, to: nextPath }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) { showToast(data.error || '重命名失败'); return; }
      const nextCollapsed = new Set();
      for (const p of state.collapsedFolders) {
        if (p === targetPath) nextCollapsed.add(nextPath);
        else if (p.startsWith(`${targetPath}/`)) nextCollapsed.add(nextPath + p.slice(targetPath.length));
        else nextCollapsed.add(p);
      }
      state.collapsedFolders = nextCollapsed;
      saveCollapsedFolders();
      state.openTabs = state.openTabs.map((s) => (
        s.startsWith(`${targetPath}/`) ? nextPath + s.slice(targetPath.length) : s
      ));
      saveOpenTabs();
      moveLinkedChats(targetPath, nextPath);
      if (affectsActive) {
        closeReview();
        state.activeSlug = nextPath + state.activeSlug.slice(targetPath.length);
        if (liveEditor) {
          liveEditor.setValue($('editor').value, { slug: state.activeSlug, manifest: state.activeManifest, assetBaseUrl: null });
        }
        restoreReview();
        renderPreview();
        updateStatusBar();
      }
      await loadArticles();
      showToast('已重命名文件夹');
      return;
    }

    const resp = await fetch('/api/folders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(raw.includes('/') ? { path: parent ? `${parent}/${raw}` : raw } : { parent, name: raw }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) { showToast(data.error || '新建文件夹失败'); return; }
    await loadArticles();
    showToast(`已新建文件夹「${data.folder?.name || raw}」`);
  } catch {
    showToast('文件夹操作失败');
  }
}

async function deleteEmptyFolder(folderPath) {
  try {
    const resp = await fetch('/api/folders', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: folderPath }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) { showToast(data.error || '无法删除文件夹'); return; }
    state.collapsedFolders.delete(folderPath);
    saveCollapsedFolders();
    await loadArticles();
    showToast('已删除空文件夹');
  } catch {
    showToast('删除失败');
  }
}

async function moveArticleToFolder(slug, targetFolder) {
  const art = state.articles.find((a) => a.slug === slug);
  if (!art || (art.folder || '') === (targetFolder || '')) return;
  try {
    if (state.activeSlug === slug) {
      await flushPendingSave();
    }
    const resp = await fetch('/api/articles/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug, targetFolder }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) { showToast(data.error || '移动失败'); return; }
    if (targetFolder) {
      state.collapsedFolders.delete(targetFolder);
      saveCollapsedFolders();
    }
    if (data.newSlug) {
      moveLinkedChats(slug, data.newSlug);
      state.openTabs = state.openTabs.map((s) => (s === slug ? data.newSlug : s));
      saveOpenTabs();
    }
    if (state.activeSlug === slug && data.newSlug) {
      closeReview();
      state.activeSlug = data.newSlug;
      if (liveEditor) {
        liveEditor.setValue($('editor').value, { slug: state.activeSlug, manifest: state.activeManifest, assetBaseUrl: null });
      }
      restoreReview();
      renderPreview();
      updateStatusBar();
    }
    await loadArticles();
    showToast(targetFolder ? `已移至「${targetFolder}」` : '已移至根目录');
  } catch {
    showToast('移动失败');
  }
}

function applySplitLayout() {
  const split = $('editorSplit');
  const aiPane = $('aiDrawer');
  const pvPane = $('previewPane');
  const showPreview = state.previewOpen;
  const showAgent = enabled('ai') && state.agentOpen && !showPreview && state.activePageTab !== 'chat';

  if (pvPane) pvPane.hidden = !showPreview;
  if (aiPane) aiPane.hidden = !showAgent && state.activePageTab !== 'chat';

  split.classList.toggle('with-preview', showPreview);
  split.classList.toggle('with-agent', showAgent);

  $('btnTogglePreview')?.classList.toggle('on', showPreview);
  $('btnToggleAgent')?.classList.toggle('on', showAgent);
}

function togglePreview(force) {
  if (!enabled('publish')) return;
  state.previewOpen = typeof force === 'boolean' ? force : !state.previewOpen;
  applySplitLayout();
  renderPreview();
  syncEditorHighlight();
}

function toggleAi(force) {
  if (!enabled('ai')) return;
  if (state.activePageTab === 'chat') unmountWorkspacePageTab();
  const next = typeof force === 'boolean' ? force : !(state.agentOpen && !state.previewOpen);
  state.agentOpen = next;
  if (next) state.previewOpen = false;
  try { localStorage.setItem('cde.agentOpen', String(state.agentOpen)); } catch { /* ignore */ }
  applySplitLayout();
  if (next) {
    updateStatusBar();
    if (!state.agents.length) loadAgents();
    $('aiInput')?.focus();
  }
}

/* Zed Command Palette */
async function chooseVault() {
  await flushPendingSave();
  if ($('saveState').classList.contains('dirty') || $('saveState').textContent === '保存失败') return showToast('请先保存稿件');
  if (editingReview || running.size || $('aiInput').value.trim() || state.attachedRefs.length) {
    return showToast('请先处理正在进行的审阅或消息');
  }
  await saveQueue;
  await desktopBridge?.chooseWorkspace?.();
}

function buildCommands() {
  const cmds = [
    ...Array.from(shortcuts, ([key,view]) => ({key,view})).filter(c=>visible(c.view)).sort((a,b)=>a.key-b.key)
      .map(({key,view}) => ({key,grp:'视图',label:'切换到：'+document.querySelector(`[data-view="${view}"]`).ariaLabel,run:()=>switchView(view)})),
    { owner:'editor', label: '新建稿件', grp: '操作', key: '', run: () => createArticle('') },
    { owner:'files', label: '新建文件夹', grp: '操作', key: '', run: () => openFolderModal({ mode: 'create', parent: '' }) },
    { owner:'editor', label: '保存当前稿件', grp: '操作', key: 'Ctrl S', run: saveArticle },
    { owner:'editor', label: '切换实时预览 / 源码模式', grp: '操作', key: 'Ctrl E', run: () => { switchView('write'); toggleEditorMode(); } },
    { owner:'publish', label: '开关手机预览', grp: '操作', key: 'Ctrl P', run: () => { switchView('write'); togglePreview(); } },
    { owner:'publish', label: '打开排版基准测试稿（Acid Test）', grp: '操作', key: '', run: openAcidTestFixture },
    { owner:'publish', label: isDesktopMode() ? '多平台发布 (桌面内置)' : '多平台发布 (COSE)', grp: '操作', key: '', run: openPublishModal },
    ...(isDesktopMode() ? [{ label: '检查桌面版更新', grp: '操作', key: '', run: () => openUpdateModal({ check: true }) }] : []),
    { owner:'files', label: '收起 / 展开稿件列表', grp: '操作', key: 'Ctrl B', run: () => $('view-write').classList.toggle('collapsed') },
    { owner:'ai', label: '打开 / 收起 AI 对话', grp: '操作', key: 'Ctrl J', run: () => toggleAi() },
    { owner:'editor', label: '复制 Markdown', grp: '操作', key: '', run: () => $('btnCopyMd').click() },
  ];
  for (const a of liveEditor ? state.articles : []) {
    cmds.push({ label: a.title, grp: '稿件', key: '', run: () => { openArticle(a.slug); switchView('write'); } });
  }
  if (desktopBridge) cmds.unshift({label:'切换仓库',grp:'工作区',key:'',run:chooseVault});
  for (const p of prefs.packages) if (enabled(p.id)) {
    cmds.push({label:p.command, grp:p.name, key:'', run:()=>openLocal(p)});
  }
  return cmds.filter(c => !c.owner || (enabled(c.owner) && (c.owner !== 'publish' || liveEditor)));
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
  closeFolderModal();
  closePublishModal();
  closeUpdateModal();
  $('paletteMask').hidden = false;
  syncBrowserViewportBounds();
  $('paletteInput').value = '';
  state.paletteIdx = 0;
  renderPalette();
  $('paletteInput').focus();
}

function closePalette() {
  $('paletteMask').hidden = true;
  syncBrowserViewportBounds();
}

/* Multi-Platform Publish Modal (Desktop Native Engine + Browser COSE Extension) */
function isDesktopMode() {
  return Boolean(desktopBridge);
}

let distribution;
const openPublishModal = () => distribution?.openPublishModal();
const closePublishModal = () => distribution?.closePublishModal();
const runMultiPublish = () => distribution?.runMultiPublish();
const applyPublishPreset = preset => distribution?.applyPublishPreset(preset);
const renderPublishModal = () => distribution?.renderPublishModal();

async function startFeature(id) {
  if (!enabled(id)) return;
  if (id === 'files') {
    await runtime.activate(id, () => import('./files-plugin.js'), {
      root:$('listPane'), esc, fmtNum, formatPublishedTooltip, saveCollapsedFolders,
      moveArticleToFolder, createArticle, openFolderModal, deleteEmptyFolder, openArticle, isDesktopMode,
      state: {
        get articles() { return state.articles; },
        get folders() { return state.folders; },
        get activeSlug() { return state.activeSlug; },
        get activePageTab() { return state.activePageTab; },
        get filter() { return state.filter; },
        get collapsedFolders() { return state.collapsedFolders; },
        get vaultName() { return state.vaultName; },
        get vaultRoot() { return state.vaultRoot; },
        get draggingSlug() { return state.draggingSlug; },
        set draggingSlug(value) { state.draggingSlug = value; },
      },
    });
  }
  if (id === 'editor') {
    await runtime.activate(id, () => import('./editor-plugin.js'), {
      root:$('liveEditor'), initialMode:state.editorMode, uploadAndInsertImages,
      attach(editor) { liveEditor = editor; applyEditorMode(); },
      changed(nextMd) {
        $('editor').value = nextMd;
        renderPreview();
        updateStatusBar();
        scheduleSave();
      },
      clear() {
        liveEditor = null;
        state.activeSlug = null;
        state.activeManifest = null;
        state.previewOpen = false;
        state.isFixture = false;
        $('editor').value = '';
        state.openTabs = state.openTabs.filter(isPageTabId);
        renderDocTabs();
      },
    });
  }
  if (id === 'ai') {
    const controller = new AbortController();
    await runtime.activate(id, () => import('./assistant-plugin.js'), {
      $, enabled, reviewService, running, chats, showHistory, persistChat, nextMessage, refreshLimits,
      appendTurn, learnPreference, renderTurn, flushPendingSave, showReview, renderQueue, updateChatBar, closeReview,
      canReview:()=>enabled('review') && state.plugins.some(p=>p.id==='cde-analytics-native'),
      state: {
        get memory() { return memory; },
        get currentChat() { return currentChat; },
        get liveEditor() { return liveEditor; },
        get editingReview() { return editingReview; },
        set editingReview(value) { editingReview = value; },
        get activeSlug() { return state.activeSlug; },
        get activePageTab() { return state.activePageTab; },
        get isFixture() { return state.isFixture; },
        get saveTimer() { return state.saveTimer; },
        get savePromise() { return state.savePromise; },
      },
      clear() {
        controller.abort();
        for (const run of running.values()) run.abort.abort();
        running.clear();
        chats.clear();
        state.agents = [];
        openChat();
      },
    });
    const {signal} = controller;
    Promise.all([loadAgents({signal}),loadChats(signal)]).catch(err => {
      if (!signal.aborted) showToast(err.message);
    });
  }
  if (id === 'publish') {
    await runtime.activate(id, () => import('./distribution-plugin.js'), {
      $, enabled, hasEditor:()=>!!liveEditor, esc, loadProtocols, isDesktopMode, desktopBridge,
      showToast, updateStatusBar, renderPlugins, closeFolderModal, closeNewArticleModal, closePalette,
      closeUpdateModal, copyPlainText, copyRichHtml, currentCompileOpts, flushPendingSave,
      getActiveProtocol, recordPublishedPlatforms, syncBrowserViewportBounds,
      FALLBACK_PROTOCOL, PROTOCOL_GROUP_LABELS,
      state: {
        publish:state.publish,
        get view() { return state.view; },
        get isFixture() { return state.isFixture; },
        get plugins() { return state.plugins; },
        get protocols() { return state.protocols; },
        get activeManifest() { return state.activeManifest; },
        get activeSlug() { return state.activeSlug; },
        get activePublished() { return state.activePublished; },
      },
      attach(api) {
        distribution = api;
        if (api) return;
        state.publish.coseConnected = false;
        state.protocols = [];
        state.previewOpen = false;
        applySplitLayout();
      },
    });
  }
  if (id === 'browser') {
    await runtime.activate(id, () => import('./browser-plugin.js'), {
      $, enabled, desktopBridge, esc, isBrowserSurfaceActive, isDesktopMode, showToast, syncBrowserViewportBounds,
      state: {
        get browser() { return state.browser; },
        set browser(next) { state.browser = next; },
        get protocols() { return state.protocols; },
      },
      attach(api) {
        browserUi = api;
        if (!api) state.browser = {tabs:[],activeTabId:null};
      },
    });
  }
}

/* Desktop Software Updater UI (GitHub Releases, desktop-only) */
function fmtMb(bytes) {
  if (!bytes || bytes <= 0) return '0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function renderUpdateIndicators() {
  const info = state.update.info;
  const pill = $('sbUpdate');
  const sep = $('sbUpdateSep');
  if (!isDesktopMode() || !info) {
    if (pill) pill.hidden = true;
    if (sep) sep.hidden = true;
    return;
  }

  if (info.status === 'downloading') {
    pill.textContent = info.totalBytes > 0 ? `↓ 更新下载 ${info.percent}%` : '↓ 正在下载更新…';
    pill.hidden = false;
    sep.hidden = false;
  } else if (info.status === 'downloaded' && info.hasUpdate) {
    pill.textContent = `✓ v${info.latestVersion} 待安装`;
    pill.hidden = false;
    sep.hidden = false;
  } else if (info.hasUpdate) {
    pill.textContent = `↑ v${info.latestVersion} 可更新`;
    pill.hidden = false;
    sep.hidden = false;
  } else {
    pill.hidden = true;
    sep.hidden = true;
  }
  renderUpdateFloat();
}

function renderUpdateFloat() {
  const card = $('updateFloat');
  if (!card) return;
  const info = state.update.info;
  if (!isDesktopMode() || !info || !info.hasUpdate || state.update.open) {
    card.hidden = true;
    return;
  }

  const ver = info.latestVersion || '';
  const isDismissed = Boolean(ver && state.update.dismissedVersion === ver);
  if (isDismissed || !['available', 'downloading', 'downloaded'].includes(info.status)) {
    card.hidden = true;
    return;
  }

  const titleEl = $('updFloatTitle');
  const subEl = $('updFloatSub');
  const progWrap = $('updFloatProgWrap');
  const progBar = $('updFloatProgBar');
  const actBtn = $('btnUpdateFloatAction');

  progWrap.hidden = true;
  actBtn.disabled = false;

  if (info.status === 'downloading') {
    titleEl.textContent = `正在下载 CDE v${ver}`;
    subEl.textContent = info.totalBytes > 0
      ? `${info.percent}% · ${fmtMb(info.downloadedBytes)} / ${fmtMb(info.totalBytes)}`
      : `已下载 ${fmtMb(info.downloadedBytes)}…`;
    progWrap.hidden = false;
    progBar.style.width = `${Math.max(0, Math.min(100, info.percent || 0))}%`;
    actBtn.textContent = '下载中…';
    actBtn.disabled = true;
  } else if (info.status === 'downloaded') {
    const kind = info.asset?.kind;
    titleEl.textContent = `CDE v${ver} 已就绪`;
    subEl.textContent = kind === 'portable'
      ? '新版本已下载完成，点击定位文件。'
      : '已下载完成，重启即可更新。';
    actBtn.textContent = kind === 'portable' ? '定位新版' : (kind === 'dmg' ? '打开安装' : '重启并更新');
  } else {
    titleEl.textContent = `发现新版本 v${ver}`;
    subEl.textContent = info.asset?.size
      ? `当前 v${info.currentVersion} · 约 ${fmtMb(info.asset.size)}`
      : `当前 v${info.currentVersion}，点击即可更新`;
    actBtn.textContent = info.asset ? '立即更新' : '前往下载';
  }

  card.hidden = false;
}

function renderUpdateModal() {
  renderUpdateIndicators();
  if (!state.update.open) return;

  const info = state.update.info || {
    status: 'idle',
    currentVersion: '—',
    latestVersion: '—',
    hasUpdate: false,
    releaseUrl: 'https://github.com/elysianx138/cde/releases',
    notes: '',
    asset: null,
    downloadedBytes: 0,
    totalBytes: 0,
    percent: 0,
    error: '',
  };

  $('updVersionMeta').textContent = info.hasUpdate
    ? `v${info.currentVersion} → v${info.latestVersion}`
    : `当前 v${info.currentVersion}`;

  const linkEl = $('updReleaseLink');
  const safeHref = safeExternalUrl(info.releaseUrl) || 'https://github.com/elysianx138/cde/releases';
  linkEl.href = safeHref;

  const statusEl = $('updStatusLine');
  const progWrap = $('updProgressWrap');
  const progBar = $('updProgressBar');
  const notesEl = $('updNotes');
  const recheckBtn = $('btnRecheckUpdate');
  const cancelBtn = $('btnCancelUpdate');
  const actionBtn = $('btnActionUpdate');

  statusEl.classList.remove('err');
  progWrap.hidden = true;
  recheckBtn.disabled = info.status === 'checking' || info.status === 'downloading';
  cancelBtn.textContent = info.status === 'downloading' ? '取消下载' : '关闭';

  if (info.status === 'checking') {
    statusEl.textContent = '正在检查新版本…';
    actionBtn.disabled = true;
    actionBtn.textContent = '检查中…';
  } else if (info.status === 'downloading') {
    const pct = info.totalBytes > 0 ? `${info.percent}%（${fmtMb(info.downloadedBytes)} / ${fmtMb(info.totalBytes)}）` : fmtMb(info.downloadedBytes);
    statusEl.textContent = `正在下载新版本 · ${pct}`;
    progWrap.hidden = false;
    progBar.style.width = `${Math.max(0, Math.min(100, info.percent || 0))}%`;
    actionBtn.disabled = true;
    actionBtn.textContent = '下载中…';
  } else if (info.status === 'downloaded' && info.hasUpdate) {
    const kind = info.asset?.kind;
    statusEl.textContent = kind === 'portable'
      ? `v${info.latestVersion} 已下载完成。`
      : `v${info.latestVersion} 已下载完成，重启后即可使用。`;
    actionBtn.disabled = false;
    actionBtn.textContent = kind === 'portable' ? '定位新版文件' : (kind === 'dmg' ? '打开安装' : '立即安装并重启');
  } else if (info.status === 'available' && info.hasUpdate) {
    if (info.asset) {
      statusEl.textContent = `发现新版本 v${info.latestVersion}${info.asset.size ? `（约 ${fmtMb(info.asset.size)}）` : ''}。`;
      actionBtn.disabled = false;
      actionBtn.textContent = '立即更新';
    } else {
      statusEl.textContent = `发现新版本 v${info.latestVersion}，请前往下载页面获取对应系统安装包。`;
      actionBtn.disabled = false;
      actionBtn.textContent = '前往下载';
    }
  } else if (info.status === 'error') {
    statusEl.classList.add('err');
    statusEl.textContent = info.error || '检查更新失败，请稍后重试。';
    actionBtn.disabled = false;
    actionBtn.textContent = info.hasUpdate && info.asset ? '重试下载' : '重新检查';
  } else if (info.status === 'up-to-date') {
    statusEl.textContent = `当前已是最新版本（v${info.currentVersion}）。`;
    actionBtn.disabled = false;
    actionBtn.textContent = '重新检查';
  } else {
    statusEl.textContent = '点击检查是否有新版本。';
    actionBtn.disabled = false;
    actionBtn.textContent = '检查更新';
  }

  if (info.notes && info.hasUpdate) {
    notesEl.innerHTML = renderSafeMarkdown(info.notes);
    notesEl.hidden = false;
  } else {
    notesEl.hidden = true;
    notesEl.innerHTML = '';
  }
}

function handleDesktopUpdateState(nextInfo) {
  if (!nextInfo || typeof nextInfo !== 'object') return;
  const prevStatus = state.update.info?.status;
  state.update.info = nextInfo;
  // Re-surface the bottom-right card once download completes so user can install in 1 click
  if (nextInfo.status === 'downloaded' && prevStatus !== 'downloaded') {
    state.update.dismissedVersion = '';
  }
  renderUpdateModal();
}

async function openUpdateModal({ check = false } = {}) {
  if (!isDesktopMode()) return;
  if (!state.update.open) {
    state.update.returnFocusEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  closePalette();
  closeNewArticleModal();
  closeFolderModal();
  closePublishModal();
  state.update.open = true;
  $('updateMask').hidden = false;
  syncBrowserViewportBounds();
  if (!state.update.info && desktopBridge.getUpdateState) {
    try { state.update.info = await desktopBridge.getUpdateState(); } catch { /* ignore */ }
  }
  renderUpdateModal();
  $('btnCloseUpdate')?.focus();
  if (check && desktopBridge.checkForUpdates) {
    try {
      const latest = await desktopBridge.checkForUpdates();
      handleDesktopUpdateState(latest);
    } catch { /* handled by state */ }
  }
}

function closeUpdateModal() {
  if (!state.update.open) return;
  state.update.open = false;
  $('updateMask').hidden = true;
  renderUpdateFloat();
  syncBrowserViewportBounds();
  if (state.update.returnFocusEl?.isConnected) {
    state.update.returnFocusEl.focus();
  }
  state.update.returnFocusEl = null;
}

async function handleUpdatePrimaryAction() {
  if (!isDesktopMode()) return;
  const info = state.update.info;
  const actionBtn = $('btnActionUpdate');
  try {
    if (!info || info.status === 'idle' || info.status === 'up-to-date' || (info.status === 'error' && !info.hasUpdate)) {
      const res = await desktopBridge.checkForUpdates();
      handleDesktopUpdateState(res);
      return;
    }
    if (info.status === 'available' || (info.status === 'error' && info.hasUpdate)) {
      if (!info.asset) {
        const href = safeExternalUrl(info.releaseUrl) || 'https://github.com/elysianx138/cde/releases';
        window.open(href, '_blank', 'noopener,noreferrer');
        return;
      }
      const res = await desktopBridge.downloadUpdate();
      handleDesktopUpdateState(res);
      return;
    }
    if (info.status === 'downloaded') {
      actionBtn.disabled = true;
      const res = await desktopBridge.installUpdate();
      if (res?.message) showToast(res.message, 2800);
      if (!res?.ok || res?.action !== 'quitting') {
        renderUpdateModal();
      }
    }
  } catch (err) {
    showToast(`更新操作失败：${err?.message || '请重试'}`, 2600);
    renderUpdateModal();
  }
}

if (isDesktopMode() && desktopBridge.onUpdateState) {
  desktopBridge.onUpdateState(handleDesktopUpdateState);
  desktopBridge.onOpenUpdateModal?.(() => openUpdateModal({ check: false }));
  desktopBridge.getUpdateState?.().then(handleDesktopUpdateState).catch(() => {});
}

function isUploadableRasterFile(file) {
  if (!file) return false;
  const type = String(file.type || '').toLowerCase();
  if (type === 'image/png' || type === 'image/jpeg' || type === 'image/jpg' || type === 'image/gif' || type === 'image/webp') {
    return true;
  }
  const name = String(file.name || '').toLowerCase();
  return /\.(png|jpe?g|gif|webp)$/.test(name);
}

function cleanImageAlt(filename) {
  return String(filename || '')
    .replace(/\.[^.]+$/, '')
    .replace(/[\[\]()\r\n]+/g, ' ')
    .trim();
}

async function transcodeToPngIfNeeded(file) {
  const type = String(file?.type || '').toLowerCase();
  const name = String(file?.name || '').toLowerCase();
  const needsTranscode = type === 'image/webp' || type === 'image/gif' || /\.(webp|gif)$/.test(name);
  if (!needsTranscode || typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    return { blob: file, type: file.type || 'application/octet-stream', name: file.name || 'image.png' };
  }
  try {
    const bmp = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    const ctx = canvas.getContext('2d');
    ctx?.drawImage(bmp, 0, 0);
    bmp.close?.();
    const pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (pngBlob && pngBlob.size > 0) {
      const nextName = (file.name || 'image').replace(/\.[^.]+$/, '') + '.png';
      return { blob: pngBlob, type: 'image/png', name: nextName };
    }
  } catch { /* fall back to original file */ }
  return { blob: file, type: file.type || 'application/octet-stream', name: file.name || 'image.png' };
}

async function uploadAndInsertImages(files, pos = null) {
  if (editingReview) return showToast('请先完成稿件审阅');
  if (state.isFixture) {
    showToast('基准样本为只读，请先切换到本地稿件再插入图片');
    return;
  }
  const targetSlug = state.activeSlug;
  if (!targetSlug) {
    showToast('请先打开或新建一篇稿件');
    return;
  }
  const validFiles = Array.from(files || []).filter(isUploadableRasterFile);
  if (!validFiles.length) {
    showToast('仅支持 PNG / JPG / GIF / WebP 图片');
    return;
  }

  const docBefore = $('editor').value;
  const insertedLines = [];
  let failed = 0;

  for (const file of validFiles) {
    try {
      const prepared = await transcodeToPngIfNeeded(file);
      const resp = await fetch(`/api/articles/${encodeURIComponent(targetSlug)}/asset`, {
        method: 'POST',
        headers: {
          'Content-Type': prepared.type,
          'X-Filename': encodeURIComponent(prepared.name),
        },
        body: prepared.blob,
      });
      if (!resp.ok) {
        failed += 1;
        continue;
      }
      const data = await resp.json();
      if (data?.relativeUrl || data?.url) {
        const alt = cleanImageAlt(file.name);
        insertedLines.push(`![${alt}](${data.relativeUrl || data.url})`);
      } else {
        failed += 1;
      }
    } catch {
      failed += 1;
    }
  }

  if (state.activeSlug !== targetSlug || state.isFixture) return;

  if (insertedLines.length) {
    const snippet = `\n${insertedLines.join('\n\n')}\n`;
    const safePos = $('editor').value === docBefore && typeof pos === 'number' ? pos : null;
    if (liveEditor?.insertText) {
      liveEditor.insertText(snippet, safePos);
    } else {
      $('editor').value = `${$('editor').value}${snippet}`;
      renderPreview();
      updateStatusBar();
      scheduleSave();
    }
    loadArticles();
    showToast(failed > 0
      ? `已插入 ${insertedLines.length} 张图片，${failed} 张上传失败`
      : `已插入 ${insertedLines.length} 张本地图片`);
  } else if (failed > 0) {
    showToast('图片上传失败，请确认格式为 PNG / JPG / GIF / WebP 且不超过 10MB');
  }
}

function bindEvents() {
  document.querySelectorAll('.rail-btn[data-view]').forEach((b) => {
    b.addEventListener('click', () => switchView(b.dataset.view));
  });
  document.querySelectorAll('.sv-tab[data-filter]').forEach((b) => {
    b.addEventListener('click', () => {
      document.querySelectorAll('.sv-tab[data-filter]').forEach((x) => {
        x.classList.remove('active');
        x.setAttribute('aria-selected', 'false');
      });
      b.classList.add('active');
      b.setAttribute('aria-selected', 'true');
      state.filter = b.dataset.filter;
      renderSheetList();
      runtime.emit('documents.changed');
    });
  });

  $('btnArticleStatus')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const menu = $('statusMenu');
    if (!menu) return;
    const nextOpen = menu.hidden;
    menu.hidden = !nextOpen;
    $('btnArticleStatus').setAttribute('aria-expanded', String(nextOpen));
  });
  document.querySelectorAll('.status-opt[data-set-status]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      setArticleStatus(btn.dataset.setStatus);
    });
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#statusWrap')) closeStatusMenu();
  });

  $('cmdBtn').addEventListener('click', openPalette);
  $('sbCmd').addEventListener('click', openPalette);
  $('btnToggleAgent')?.addEventListener('click', () => toggleAi());
  $('btnClearAi').onclick = () => openChat();
  $('chatContext').onclick = () => {
    if (currentChat) return openArticle(currentChat.slug);
    detached = !detached;
    updateChatBar();
  };
  $('btnChatHistory').onclick = () => {
    showHistory($('chatHistory').hidden);
    if (!$('chatHistory').hidden) $('chatSearch').focus();
  };
  $('chatSearch').oninput = renderHistory;
  $('chatList').onclick = async (event) => {
    const btn = event.target.closest('button');
    if (!btn) return;
    const row = btn.closest('.chat-row');
    const chat = chats.get(row.dataset.chat);
    const action = btn.dataset.action;
    if (action === 'open') return openChat(chat);
    if (action === 'more') {
      row.lastElementChild.hidden = !row.lastElementChild.hidden;
      return;
    }
    if (action === 'rename') {
      const field = document.createElement('input');
      field.value = chat.title;
      field.maxLength = 80;
      btn.closest('.chat-row').firstElementChild.replaceWith(field);
      field.select();
      field.onblur = () => {
        chat.title = field.value.trim() || chat.title;
        persistChat(chat.id, chat);
        updateChatBar();
      };
      field.onkeydown = e => {
        if (e.key === 'Escape') field.value = chat.title;
        if (['Escape', 'Enter'].includes(e.key)) field.blur();
      };
      return;
    }
    if (action === 'delete') {
      if (running.has(chat.id)) return showToast('请先停止这段对话的任务');
      if (!confirm(chat.turns.some(t => t.review) ? '删除对话和其中的待审修改？' : '删除这段本地对话？')) return;
      if (editingReview?.chat === chat) closeReview();
      if (chat === currentChat) openChat();
      chats.delete(chat.id);
      persistChat(chat.id);
    } else {
      chat.pinned = !chat.pinned;
      persistChat(chat.id, chat);
    }
    renderHistory();
  };
  $('btnChatExpand').onclick = () => {
    if (state.activePageTab !== 'chat') return openWorkspacePageTab('chat');
    unmountWorkspacePageTab();
    toggleAi(true);
  };
  $('autoMemory').onchange = savePreferences;
  $('saveMemory').onclick = () => {
    memory = $('memoryText').value.trim();
    savePreferences();
    showToast('工作区记忆已更新');
  };
  $('btnChatLimits').onclick = () => {
    closeAgentPopover();
    closeComposerMenu();
    $('chatLimits').hidden = !$('chatLimits').hidden;
    if (!$('chatLimits').hidden) refreshLimits();
  };
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#btnChatLimits, #chatLimits')) $('chatLimits').hidden = true;
    document.querySelectorAll('.reply-more:not([hidden])').forEach(menu => {
      if (!menu.previousElementSibling.contains(e.target)) menu.hidden = true;
    });
  });
  const popupObserver = new MutationObserver(() => syncBrowserViewportBounds());
  popupObserver.observe($('chatLimits'), { attributeFilter: ['hidden'] });
  popupObserver.observe($('filePreview'), { attributeFilter: ['open'] });
  $('btnCloseAi').onclick = () => {
    if (state.activePageTab === 'chat') closeDocTab('page:chat');
    else toggleAi(false);
  };
  $('btnToggleProps')?.addEventListener('click', () => {
    state.propsOpen = !state.propsOpen;
    renderStatusControl();
  });
  $('btnComposerAttach').onclick = e => {
    e.stopPropagation();
    if (state.composerMenu.kind === 'attach') closeComposerMenu();
    else openComposerMenu('attach', '');
  };
  $('chatFiles').onchange = e => {
    attachFiles(e.target.files);
    e.target.value = '';
  };
  $('aiInput').addEventListener('paste', e => {
    if (e.clipboardData.files.length) {
      e.preventDefault();
      attachFiles(e.clipboardData.files);
    }
  });
  $('aiDrawer').addEventListener('dragover', e => {
    if (state.draggingSlug || e.dataTransfer.types.includes('Files')) e.preventDefault();
  });
  $('aiDrawer').addEventListener('drop', e => {
    if (state.draggingSlug || e.dataTransfer.files.length) e.preventDefault();
    if (e.dataTransfer.files.length) return attachFiles(e.dataTransfer.files);
    const article = state.articles.find(a => a.slug === state.draggingSlug);
    if (article && !state.attachedRefs.some(r => r.id === article.slug)) {
      state.attachedRefs.push({ type: 'article', id: article.slug, label: article.title });
      renderAttachedRefs();
    }
  });
  $('aiDrawer').addEventListener('click', e => {
    const btn = e.target.closest('[data-image]');
    if (!btn) return;
    $('filePreview').querySelector('img').src = btn.dataset.image;
    $('filePreview').showModal();
  });
  $('filePreview').onclick = () => $('filePreview').close();
  $('btnAgentPicker')?.addEventListener('click', (e) => {
    e.stopPropagation();
    closeComposerMenu();
    $('chatLimits').hidden = true;
    const pop = $('agentPopover');
    if (!pop) return;
    const nextOpen = pop.hidden;
    pop.hidden = !nextOpen;
    $('btnAgentPicker').setAttribute('aria-expanded', String(nextOpen));
    if (nextOpen) {
      renderAgentPopover();
      $('agentPickerSearch')?.focus();
    }
  });
  $('agentPickerSearch')?.addEventListener('input', renderAgentPopover);
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#agentPickerAnchor')) closeAgentPopover();
    if (!e.target.closest('#aiForm')) closeComposerMenu();
  });
  const refreshAgents = async () => {
    await loadAgents({ refreshModels: true });
    const active = getActiveAgent();
    showToast(active ? `已刷新 ${active.name} 与模型列表` : '未检测到本机 CLI 智能体');
  };
  $('btnRefreshAgents')?.addEventListener('click', (e) => { e.stopPropagation(); refreshAgents(); });
  $('btnRefreshAgentsPage')?.addEventListener('click', refreshAgents);

  $('btnNewFolder')?.addEventListener('click', () => openFolderModal({ mode: 'create', parent: '' }));
  $('btnNewArticle').addEventListener('click', () => createArticle(''));
  $('btnNewTab')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (state.tabLauncher.open) closeTabLauncher();
    else openTabLauncher();
  });
  $('tabLauncher')?.querySelectorAll('[data-launch]').forEach((btn) => {
    btn.addEventListener('click', () => executeTabLaunch(btn.dataset.launch));
  });
  $('tabLauncherInput')?.addEventListener('input', () => {
    state.tabLauncher.idx = 0;
    renderTabLauncher();
  });
  $('tabLauncherInput')?.addEventListener('keydown', (e) => {
    const len = state.tabLauncher.items.length;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeTabLauncher();
    } else if (e.key === 'ArrowDown' && len) {
      e.preventDefault();
      state.tabLauncher.idx = (state.tabLauncher.idx + 1) % len;
      renderTabLauncher();
    } else if (e.key === 'ArrowUp' && len) {
      e.preventDefault();
      state.tabLauncher.idx = (state.tabLauncher.idx - 1 + len) % len;
      renderTabLauncher();
    } else if (e.key === 'Enter' && len) {
      e.preventDefault();
      const item = state.tabLauncher.items[state.tabLauncher.idx] || state.tabLauncher.items[0];
      if (item) executeTabLaunch(item.action);
    }
  });
  document.addEventListener('click', (e) => {
    if (state.tabLauncher.open && !e.target.closest('#tabLauncherAnchor')) {
      closeTabLauncher();
    }
  });
  $('btnCollapseAll')?.addEventListener('click', toggleCollapseAllFolders);
  $('btnChooseVault')?.addEventListener('click', chooseVault);
  $('sheetList').addEventListener('dragover', (e) => {
    if (!state.draggingSlug) return;
    if (e.target.closest('.tree-folder')) return;
    e.preventDefault();
    $('sheetList').classList.add('drag-root-over');
  });
  $('sheetList').addEventListener('dragleave', (e) => {
    if (e.target === $('sheetList')) $('sheetList').classList.remove('drag-root-over');
  });
  $('sheetList').addEventListener('drop', (e) => {
    if (!state.draggingSlug) return;
    if (e.target.closest('.tree-folder')) return;
    e.preventDefault();
    $('sheetList').classList.remove('drag-root-over');
    const slug = state.draggingSlug;
    state.draggingSlug = null;
    moveArticleToFolder(slug, '');
  });
  $('articleSearch').addEventListener('input', renderSheetList);
  $('btnToggleSheets').addEventListener('click', () => $('view-write').classList.toggle('collapsed'));
  $('btnEditorMode').addEventListener('click', () => toggleEditorMode());

  $('btnTogglePreview').addEventListener('click', () => togglePreview());
  $('pvPlatform').addEventListener('change', (e) => {
    state.previewPlatform = e.target.value;
    localStorage.setItem('cde.previewPlatform', state.previewPlatform);
    renderPreviewControls();
  renderStatusControl();
    renderPreview();
  });
  $('btnAcidTest').addEventListener('click', openAcidTestFixture);
  $('btnCopyPlatform').addEventListener('click', copyForCurrentPlatform);
  renderPreviewControls();
  renderStatusControl();
  $('btnReloadRadar').addEventListener('click', loadPlugins);

  $('btnBrowserNewTab')?.addEventListener('click', () => {
    if (isDesktopMode() && desktopBridge.browserNewTab) {
      desktopBridge.browserNewTab('').then(applyBrowserSnapshot).catch(() => {});
    } else {
      navigateBrowser('');
    }
  });
  $('btnBrowserBack')?.addEventListener('click', () => desktopBridge?.browserNavAction?.('back'));
  $('btnBrowserFwd')?.addEventListener('click', () => desktopBridge?.browserNavAction?.('forward'));
  $('btnBrowserReload')?.addEventListener('click', () => desktopBridge?.browserNavAction?.('reload'));
  $('btnBrowserHome')?.addEventListener('click', () => navigateBrowser(''));
  $('browserNavForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    navigateBrowser($('browserUrlInput')?.value || '');
  });
  if (typeof ResizeObserver !== 'undefined' && $('browserViewport')) {
    new ResizeObserver(() => syncBrowserViewportBounds()).observe($('browserViewport'));
  }
  window.addEventListener('resize', () => {
    syncBrowserViewportBounds();
    if (state.tabLauncher.open) positionTabLauncher();
  });

  $('mdScroll').addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes('Files')) {
      e.preventDefault();
    }
  });
  $('mdScroll').addEventListener('drop', (e) => {
    if (e.defaultPrevented) return;
    const rawFiles = Array.from(e.dataTransfer?.files || []);
    if (!rawFiles.length) return;
    e.preventDefault();
    const files = rawFiles.filter(isUploadableRasterFile);
    if (!files.length) {
      showToast('仅支持 PNG / JPG / GIF / WebP 图片');
      return;
    }
    uploadAndInsertImages(files, null);
  });
  $('mdScroll').addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (e.target === $('mdScroll')) {
      const rect = $('mdScroll').getBoundingClientRect();
      if (e.clientX >= rect.left + $('mdScroll').clientWidth || e.clientY >= rect.top + $('mdScroll').clientHeight) return;
    }
    if (e.target === $('mdScroll') || e.target === $('liveEditor')) {
      e.preventDefault();
      liveEditor?.focusEnd();
    }
  });
  $('titleInput').addEventListener('input', () => { renderDocTabs(); renderPreview(); updateStatusBar(); scheduleSave(); });
  $('editor').addEventListener('input', () => { syncEditorHighlight(); renderPreview(); updateStatusBar(); scheduleSave(); });

  $('btnCopyMd').addEventListener('click', async () => {
    const ok = await copyPlainText($('editor').value);
    showToast(ok ? '已复制 Markdown' : '复制失败');
  });
  $('btnOpenDoocs').addEventListener('click', openPublishModal);
  $('sbUpdate').addEventListener('click', () => openUpdateModal({ check: false }));
  $('btnCloseUpdate').addEventListener('click', closeUpdateModal);
  $('updateMask').addEventListener('click', (e) => { if (e.target === $('updateMask')) closeUpdateModal(); });
  $('btnCancelUpdate').addEventListener('click', async () => {
    if (state.update.info?.status === 'downloading' && desktopBridge?.cancelUpdateDownload) {
      try {
        const res = await desktopBridge.cancelUpdateDownload();
        handleDesktopUpdateState(res);
      } catch {
        showToast('取消下载失败');
      }
    } else {
      closeUpdateModal();
    }
  });
  $('btnRecheckUpdate').addEventListener('click', async () => {
    if (!desktopBridge?.checkForUpdates) return;
    try {
      const res = await desktopBridge.checkForUpdates();
      handleDesktopUpdateState(res);
    } catch {
      showToast('检查更新失败');
    }
  });
  $('btnActionUpdate').addEventListener('click', handleUpdatePrimaryAction);
  $('btnUpdateFloatAction')?.addEventListener('click', handleUpdatePrimaryAction);
  $('btnUpdateFloatDetails')?.addEventListener('click', () => openUpdateModal({ check: false }));
  $('btnDismissUpdateFloat')?.addEventListener('click', () => {
    const ver = state.update.info?.latestVersion || '';
    if (ver) state.update.dismissedVersion = ver;
    if ($('updateFloat')) $('updateFloat').hidden = true;
  });
  $('btnClosePublish').addEventListener('click', closePublishModal);
  $('btnCancelPublish').addEventListener('click', closePublishModal);
  $('publishMask').addEventListener('click', (e) => { if (e.target === $('publishMask')) closePublishModal(); });
  $('btnRunPublish').addEventListener('click', runMultiPublish);
  $('btnPubDoocs').addEventListener('click', () => {
    const doocs = state.plugins.find((p) => p.id === 'doocs-md');
    if (doocs?.online && doocs.ui?.url) window.open(doocs.ui.url, '_blank', 'noopener,noreferrer');
    else showToast('Doocs (8800) 未启动');
  });
  document.querySelectorAll('[data-pub-preset]').forEach((btn) => {
    btn.addEventListener('click', () => applyPublishPreset(btn.dataset.pubPreset));
  });

  $('aiForm').addEventListener('submit', (e) => {
    e.preventDefault();
    submitMessage();
  });
  $('btnAiSend').addEventListener('click', e => {
    const run = running.get(currentChat?.id);
    if (run) {
      e.preventDefault();
      run.abort.abort();
    }
  });
  $('aiInput').addEventListener('input', () => {
    const input = $('aiInput');
    input.style.height = 'auto';
    input.style.height = `${Math.min(140, Math.max(42, input.scrollHeight))}px`;
    const caret = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, caret);
    const slashM = before.match(/(?:^|\s)(\/[^\s]*)$/);
    if (slashM) {
      openComposerMenu('slash', slashM[1].slice(1), caret - slashM[1].length);
      return;
    }
    const atM = before.match(/(?:^|\s)(@[^\s]*)$/);
    if (atM) {
      openComposerMenu('mention', atM[1].slice(1), caret - atM[1].length);
      return;
    }
    if (state.composerMenu.open) closeComposerMenu();
  });
  $('aiInput').addEventListener('keydown', (e) => {
    if (state.composerMenu.open) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        state.composerMenu.idx = (state.composerMenu.idx + 1) % state.composerMenu.items.length;
        renderComposerMenu();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        state.composerMenu.idx = (state.composerMenu.idx - 1 + state.composerMenu.items.length) % state.composerMenu.items.length;
        renderComposerMenu();
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        pickComposerMenuItem(state.composerMenu.idx);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        closeComposerMenu();
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submitMessage(e.ctrlKey || e.metaKey);
    }
  });

  $('newArticleMask').addEventListener('click', (e) => { if (e.target === $('newArticleMask')) closeNewArticleModal(); });
  $('newArticleForm').addEventListener('submit', submitNewArticle);
  $('folderModalMask')?.addEventListener('click', (e) => { if (e.target === $('folderModalMask')) closeFolderModal(); });
  $('folderModalForm')?.addEventListener('submit', submitFolderModal);
  $('paletteMask').addEventListener('click', (e) => { if (e.target === $('paletteMask')) closePalette(); });
  $('paletteInput').addEventListener('input', () => { state.paletteIdx = 0; renderPalette(); });
  $('paletteInput').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); state.paletteIdx = Math.min(state.paletteItems.length - 1, state.paletteIdx + 1); renderPalette(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); state.paletteIdx = Math.max(0, state.paletteIdx - 1); renderPalette(); }
    else if (e.key === 'Enter') { e.preventDefault(); runPalette(state.paletteIdx); }
    else if (e.key === 'Escape') closePalette();
  });

  window.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]')) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.shiftKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      const text = liveEditor?.hasFocus() && window.getSelection()?.toString().trim();
      if (!enabled('ai') || !text || !state.activeSlug || state.isFixture) return openPalette();
      if (currentChat && currentChat.slug !== state.activeSlug) openChat();
      showHistory(false);
      state.attachedRefs = state.attachedRefs.filter(ref => ref.type !== 'selection');
      detached = false;
      updateChatBar();
      state.attachedRefs.push({ type: 'selection', id: state.activeSlug, label: '选文 · ' + text.slice(0, 16), text });
      renderAttachedRefs();
      toggleAi(true);
      return;
    }
    if (mod && enabled('ai') && !e.shiftKey && e.key.toLowerCase() === 'j') { e.preventDefault(); toggleAi(); return; }
    if (mod && enabled('editor') && !e.shiftKey && e.key.toLowerCase() === 's') { e.preventDefault(); saveArticle(); return; }
    if (mod && enabled('editor') && !e.shiftKey && e.key.toLowerCase() === 'e') { e.preventDefault(); switchView('write'); toggleEditorMode(); return; }
    if (mod && enabled('publish') && liveEditor && !e.shiftKey && e.key.toLowerCase() === 'p') { e.preventDefault(); switchView('write'); togglePreview(); return; }
    if (mod && enabled('files') && e.key.toLowerCase() === 'b') {
      if (e.shiftKey || !liveEditor?.hasFocus()) {
        e.preventDefault();
        $('view-write').classList.toggle('collapsed');
      }
      return;
    }
    if (e.key === 'Escape') {
      if (!$('chatLimits').hidden) $('chatLimits').hidden = true;
      else if (state.composerMenu.open) closeComposerMenu();
      else if ($('agentPopover') && !$('agentPopover').hidden) closeAgentPopover();
      else if ($('statusMenu') && !$('statusMenu').hidden) closeStatusMenu();
      else if (!$('updateMask').hidden) closeUpdateModal();
      else if (!$('publishMask').hidden) closePublishModal();
      else if (!$('folderModalMask').hidden) closeFolderModal();
      else if (!$('newArticleMask').hidden) closeNewArticleModal();
      else if (!$('paletteMask').hidden) closePalette();
      else if (state.view === 'plugins') renderPlugins.back();
      return;
    }
    const modalOpen = !$('updateMask').hidden || !$('publishMask').hidden || !$('folderModalMask').hidden || !$('newArticleMask').hidden || !$('paletteMask').hidden;
    const active = document.activeElement;
    const tag = active?.tagName;
    if (!modalOpen && !mod && !e.altKey && tag !== 'INPUT' && tag !== 'TEXTAREA' && !active?.isContentEditable) {
      if (shortcuts.has(e.key)) switchView(shortcuts.get(e.key));
    }
  });
}

function initPaneResizers() {
  const root = document.documentElement;
  const savedListW = Number(localStorage.getItem('cde.listWidth'));
  const savedPrevW = Number(localStorage.getItem('cde.previewWidth'));
  const savedAgentW = Number(localStorage.getItem('cde.agentWidth'));
  if (Number.isFinite(savedListW) && savedListW >= 180 && savedListW <= 480) {
    root.style.setProperty('--list-w', `${savedListW}px`);
  }
  if (Number.isFinite(savedPrevW) && savedPrevW >= 300 && savedPrevW <= 680) {
    root.style.setProperty('--preview-w', `${savedPrevW}px`);
  }
  if (Number.isFinite(savedAgentW) && savedAgentW >= 280 && savedAgentW <= 640) {
    root.style.setProperty('--agent-w', `${savedAgentW}px`);
  }

  const bindResizer = (el, { cssVar, storageKey, defaultW, minW, maxW, getSide }) => {
    if (!el) return;
    el.addEventListener('dblclick', () => {
      root.style.setProperty(cssVar, `${defaultW}px`);
      try { localStorage.removeItem(storageKey); } catch { /* ignore */ }
    });
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const startX = e.clientX;
      const paneEl = el.parentElement;
      const startW = paneEl ? paneEl.getBoundingClientRect().width : defaultW;
      const side = typeof getSide === 'function' ? getSide() : 'left';
      el.classList.add('active');
      document.body.classList.add('resizing');

      const onMove = (ev) => {
        const dx = ev.clientX - startX;
        const rawW = side === 'left' ? startW + dx : startW - dx;
        const maxAllowed = Math.min(maxW, Math.max(minW, window.innerWidth - 420));
        const nextW = Math.round(Math.max(minW, Math.min(maxAllowed, rawW)));
        root.style.setProperty(cssVar, `${nextW}px`);
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        el.classList.remove('active');
        document.body.classList.remove('resizing');
        const finalW = Math.round(paneEl ? paneEl.getBoundingClientRect().width : defaultW);
        try { localStorage.setItem(storageKey, String(finalW)); } catch { /* ignore */ }
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  };

  bindResizer($('resizerList'), {
    cssVar: '--list-w',
    storageKey: 'cde.listWidth',
    defaultW: 244,
    minW: 180,
    maxW: 480,
    getSide: () => 'left',
  });
  bindResizer($('resizerPreview'), {
    cssVar: '--preview-w',
    storageKey: 'cde.previewWidth',
    defaultW: 416,
    minW: 300,
    maxW: 680,
    getSide: () => 'right',
  });
  bindResizer($('resizerAgent'), {
    cssVar: '--agent-w',
    storageKey: 'cde.agentWidth',
    defaultW: 340,
    minW: 280,
    maxW: 600,
    getSide: () => 'right',
  });
}

bindEvents();
if (prefs.unavailable) showToast('无法读取插件设置，请重新加载');
await startFeature('editor').catch(err => showToast(err.message));
syncContributions();
initPaneResizers();
applySplitLayout();
Promise.allSettled([loadPlugins(), startFeature('files'), startFeature('browser'), startFeature('publish'), loadArticles(),
  startFeature('ai')]).then(results => {
    for (const result of results) if (result.status === 'rejected') showToast(result.reason.message);
  });
