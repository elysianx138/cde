/* CDE Zero-Config Local CLI Agent Discovery & Runner (Orca-style, Zero External Deps)
 * Auto-detects locally installed & authenticated CLI coding/writing agents
 * (`agy`, `claude`, `codex`, `gemini`, `opencode`) from PATH without API keys,
 * discovers their available models dynamically, and passes all user prompts
 * strictly via stdin (never in shell argv) to prevent command injection.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const AGENT_CATALOG = Object.freeze([
  {
    id: 'agy',
    name: 'Antigravity',
    cmd: 'agy',
    args: ['--output-format', 'text', '--mode', 'accept-edits'],
    promptFlag: '--print',
    modelFlag: '--model',
    listModelsArgs: ['models'],
    loginHint: 'agy',
    installHint: '安装 Antigravity CLI (agy)',
    fallbackModels: [],
  },
  {
    id: 'claude',
    name: 'Claude Code',
    cmd: 'claude',
    args: ['-p', '--output-format', 'text', '--permission-mode', 'acceptEdits'],
    modelFlag: '--model',
    effortFlag: '--effort',
    loginHint: 'claude',
    installHint: 'npm i -g @anthropic-ai/claude-code',
    fallbackModels: [
      { id: 'sonnet', label: 'Claude Sonnet', efforts: ['low', 'medium', 'high', 'max'], defaultEffort: 'medium' },
      { id: 'opus', label: 'Claude Opus', efforts: ['low', 'medium', 'high', 'max'], defaultEffort: 'medium' },
      { id: 'haiku', label: 'Claude Haiku', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
    ],
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    cmd: 'codex',
    args: ['exec', '--skip-git-repo-check', '-s', 'workspace-write', '-'],
    modelFlag: '-m',
    loginHint: 'codex login',
    installHint: 'npm i -g @openai/codex',
    fallbackModels: [],
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    cmd: 'gemini',
    args: ['-y', '-p', ''],
    modelFlag: '-m',
    loginHint: 'gemini',
    installHint: 'npm i -g @google/gemini-cli',
    fallbackModels: [],
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    cmd: 'opencode',
    args: ['run'],
    modelFlag: '-m',
    listModelsArgs: ['models'],
    loginHint: 'opencode',
    installHint: 'npm i -g opencode-ai',
    fallbackModels: [],
  },
]);

const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);
const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];

export function sanitizeEffort(raw) {
  const s = String(raw || '').trim().toLowerCase();
  return VALID_EFFORTS.has(s) ? s : '';
}

function sortEfforts(list) {
  const uniq = Array.from(new Set(list.map(sanitizeEffort).filter(Boolean)));
  return uniq.sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b));
}

export function groupAgyModels(rawModels) {
  const families = new Map();
  const order = [];
  for (const item of rawModels || []) {
    const id = sanitizeModelId(item?.id);
    if (!id) continue;
    const label = String(item?.label || id).trim();
    const idMatch = id.match(/^(.+)-(low|medium|high|xhigh|max)$/i);
    const labelMatch = label.match(/^(.+?)\s*\((Low|Medium|High|XHigh|Max)\)$/i);
    if (idMatch && labelMatch) {
      const baseId = idMatch[1];
      const eff = sanitizeEffort(idMatch[2]);
      const baseLabel = labelMatch[1].trim();
      if (!families.has(baseId)) {
        const entry = { id: baseId, label: baseLabel, efforts: [], effortModels: {}, defaultEffort: 'medium' };
        families.set(baseId, entry);
        order.push(entry);
      }
      const entry = families.get(baseId);
      if (eff) {
        entry.effortModels[eff] = id;
        if (!entry.efforts.includes(eff)) entry.efforts.push(eff);
      }
    } else if (!families.has(id)) {
      const entry = { id, label, efforts: [], effortModels: null, defaultEffort: '' };
      families.set(id, entry);
      order.push(entry);
    }
  }
  for (const entry of order) {
    if (entry.efforts.length) {
      entry.efforts = sortEfforts(entry.efforts);
      entry.defaultEffort = entry.efforts.includes('medium') ? 'medium' : entry.efforts[0];
    }
  }
  return order;
}

export function readLocalConfiguredModels(agentId, { homeDir = os.homedir() } = {}) {
  if (!homeDir) return [];
  const seen = new Set();
  const out = [];
  const push = (rawId, rawLabel, extra = {}) => {
    const id = sanitizeModelId(rawId);
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push({ id, label: String(rawLabel || '').trim() || id, ...extra });
  };

  if (agentId === 'codex') {
    const cacheFile = path.join(homeDir, '.codex', 'models_cache.json');
    try {
      const data = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      const list = Array.isArray(data?.models) ? data.models : [];
      for (const m of list) {
        if (m?.visibility === 'hide') continue;
        const rawEfforts = Array.isArray(m?.supported_reasoning_levels)
          ? m.supported_reasoning_levels.map((x) => (typeof x === 'string' ? x : x?.effort))
          : [];
        const efforts = sortEfforts(rawEfforts);
        const defEff = sanitizeEffort(m?.default_reasoning_level) || (efforts.includes('medium') ? 'medium' : (efforts[0] || ''));
        push(m?.slug || m?.id, m?.display_name || m?.name || m?.slug, {
          efforts,
          defaultEffort: defEff,
        });
      }
    } catch { /* no cache file */ }

    const cfgFile = path.join(homeDir, '.codex', 'config.toml');
    try {
      const toml = fs.readFileSync(cfgFile, 'utf8');
      const m = toml.match(/^\s*model\s*=\s*"([^"]+)"/m);
      if (m) push(m[1], m[1], { efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' });
    } catch { /* no config.toml */ }
    return out;
  }

  if (agentId === 'claude') {
    const cfgFile = path.join(homeDir, '.claude', 'settings.json');
    try {
      const j = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
      if (typeof j?.model === 'string') {
        push(j.model, j.model, { efforts: ['low', 'medium', 'high', 'max'], defaultEffort: 'medium' });
      }
    } catch { /* ignore */ }
    return out;
  }

  if (agentId === 'gemini') {
    const cfgFile = path.join(homeDir, '.gemini', 'settings.json');
    try {
      const j = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
      if (typeof j?.model === 'string') push(j.model, j.model);
    } catch { /* ignore */ }
    return out;
  }

  return [];
}

export function sanitizeModelId(raw) {
  const s = String(raw || '').trim();
  if (!s || s.length > 120) return '';
  if (s.startsWith('-')) return '';
  if (!/^[a-zA-Z0-9._:/-]+$/.test(s)) return '';
  return s;
}

export function buildAgentSpawnArgs(spec, rawModel = '', rawEffort = '', rawPrompt = '') {
  const base = Array.isArray(spec?.args) ? [...spec.args] : [];
  const model = sanitizeModelId(rawModel);
  const effort = sanitizeEffort(rawEffort);

  if (spec?.id === 'codex') {
    // `codex exec --skip-git-repo-check -s workspace-write -m <model> -c model_reasoning_effort=<effort> -`
    const extra = [];
    if (model && spec.modelFlag) extra.push(spec.modelFlag, model);
    if (effort) extra.push('-c', `model_reasoning_effort=${effort}`);
    if (!extra.length) return base;
    const dashIdx = base.lastIndexOf('-');
    if (dashIdx >= 0) {
      base.splice(dashIdx, 0, ...extra);
      return base;
    }
    return [...base, ...extra];
  }

  if (spec?.id === 'gemini') {
    return model && spec.modelFlag ? [spec.modelFlag, model, ...base] : base;
  }

  if (spec?.id === 'claude') {
    const extra = [];
    if (model && spec.modelFlag) extra.push(spec.modelFlag, model);
    if (effort && spec.effortFlag) extra.push(spec.effortFlag, effort);
    return [...base, ...extra];
  }

  if (spec?.id === 'agy') {
    const extra = [];
    if (model && spec.modelFlag) extra.push(spec.modelFlag, model);
    if (effort && !/-(low|medium|high|xhigh|max)$/i.test(model)) {
      extra.push('--effort', effort);
    }
    if (spec.promptFlag) {
      // agy.exe requires --print <prompt> directly in argv (native executable, no shell);
      // clamp to stay safely below Windows 32KB CreateProcessW limit.
      const p = String(rawPrompt || '').trim().slice(0, 12_000);
      if (p) extra.push(spec.promptFlag, p);
    }
    return [...base, ...extra];
  }

  if (model && spec?.modelFlag) {
    return [...base, spec.modelFlag, model];
  }
  return base;
}

export function parseAgentModelsOutput(agentId, stdoutText) {
  const text = stripAnsi(stdoutText || '');
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const seen = new Set();
  const out = [];

  for (const line of lines) {
    if (/^fetching\b/i.test(line) || /^loading\b/i.test(line)) continue;
    if (agentId === 'agy') {
      const tabIdx = line.indexOf('\t');
      if (tabIdx > 0) {
        const id = sanitizeModelId(line.slice(0, tabIdx));
        const label = line.slice(tabIdx + 1).trim();
        if (id && !seen.has(id)) {
          seen.add(id);
          out.push({ id, label: label || id });
        }
        continue;
      }
      const m = line.match(/^([a-zA-Z0-9._:/-]+)\s{2,}(.+)$/);
      if (m) {
        const id = sanitizeModelId(m[1]);
        if (id && !seen.has(id)) {
          seen.add(id);
          out.push({ id, label: m[2].trim() || id });
        }
      }
      continue;
    }

    if (agentId === 'opencode') {
      if (/\s/.test(line)) continue;
      const id = sanitizeModelId(line);
      if (id && id.includes('/') && !seen.has(id)) {
        seen.add(id);
        const short = id.split('/').slice(1).join('/');
        out.push({ id, label: short || id });
      }
    }
  }
  return agentId === 'agy' ? groupAgyModels(out) : out;
}

export function classifyAgentError(agent, stderrText, exitCode) {
  const raw = stripAnsi(stderrText || '').trim();
  const lower = raw.toLowerCase();
  const name = agent?.name || 'Agent';
  const loginCmd = agent?.loginHint || agent?.cmd || '';

  if (
    /\b401\b/.test(lower)
    || /unauthori[sz]ed|unauthenticated|not logged in|please log\s?in|login required|invalid api key|auth(entication)?\s+(error|failed|required)|token expired/.test(lower)
  ) {
    return {
      authRequired: true,
      loginCmd,
      message: `${name} 尚未登录或登录态已过期。点击下方「打开终端登录」完成授权后即可直接使用，或在下方切换其他已登录的智能体。`,
    };
  }

  if (/\b429\b/.test(lower) || /rate\s*limit|quota|too many requests/.test(lower)) {
    return {
      authRequired: false,
      loginCmd: '',
      message: `${name} 当前触发限流或额度不足，请稍后重试或切换其他智能体。`,
    };
  }

  if (/econnrefused|enotfound|etimedout|fetch failed|network error|socket hang up|econnreset/.test(lower)) {
    return {
      authRequired: false,
      loginCmd: '',
      message: `${name} 网络连接失败，请检查本机代理或网络后重试。`,
    };
  }

  const tail = raw.split(/\r?\n/).filter(Boolean).slice(-3).join(' ').slice(0, 260);
  return {
    authRequired: false,
    loginCmd: '',
    message: tail || `${name} 执行失败（退出码 ${exitCode ?? 'unknown'}）`,
  };
}

export function launchAgentLoginTerminal(agentId, { env = process.env, platform = process.platform } = {}) {
  const spec = AGENT_CATALOG.find((a) => a.id === agentId);
  if (!spec) throw new Error(`Unknown agent: ${agentId}`);
  const execPath = findExecutable(spec.cmd, { env, platform });
  if (!execPath) throw new Error(`未检测到本地 ${spec.name}（${spec.cmd}）`);
  if (/["\r\n]/.test(execPath)) throw new Error('Invalid executable path');

  const loginArgs = spec.id === 'codex' ? ['login'] : [];
  if (platform === 'win32') {
    const argStr = loginArgs.map(quoteWinCmdArg).join(' ');
    const title = `CDE - ${spec.name} Login`;
    const inner = argStr ? `"${execPath}" ${argStr}` : `"${execPath}"`;
    const child = spawn(
      env.ComSpec || 'cmd.exe',
      ['/d', '/s', '/c', `start "${title}" cmd /k "${inner}"`],
      { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true },
    );
    child.unref();
    return { ok: true, agentId: spec.id, loginCmd: spec.loginHint };
  }

  if (platform === 'darwin') {
    const cmdText = [execPath, ...loginArgs].map((p) => `'${String(p).replace(/'/g, "'\\''")}'`).join(' ');
    const osa = `tell application "Terminal" to do script "${cmdText.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    const child = spawn('osascript', ['-e', osa], { detached: true, stdio: 'ignore' });
    child.unref();
    return { ok: true, agentId: spec.id, loginCmd: spec.loginHint };
  }

  return { ok: false, agentId: spec.id, loginCmd: spec.loginHint, message: `请在终端运行：${spec.loginHint}` };
}

const ANSI_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g;

export function stripAnsi(text) {
  return String(text || '').replace(ANSI_RE, '');
}

function getSearchDirs(env = process.env, platform = process.platform) {
  const sep = platform === 'win32' ? ';' : ':';
  const rawPath = env.PATH || env.Path || '';
  const dirs = rawPath.split(sep).map((d) => d.trim()).filter(Boolean);

  if (platform === 'win32') {
    const appData = env.APPDATA || '';
    if (appData) dirs.push(path.join(appData, 'npm'));
    const localAppData = env.LOCALAPPDATA || '';
    if (localAppData) {
      dirs.push(path.join(localAppData, 'agy', 'bin'));
      dirs.push(path.join(localAppData, 'Programs'));
    }
  } else {
    dirs.push('/opt/homebrew/bin', '/usr/local/bin');
    if (env.HOME) {
      dirs.push(
        path.join(env.HOME, '.agy', 'bin'),
        path.join(env.HOME, '.local', 'bin'),
        path.join(env.HOME, '.npm-global', 'bin'),
      );
    }
  }

  return Array.from(new Set(dirs));
}

export function findExecutable(cmd, { env = process.env, platform = process.platform } = {}) {
  if (!cmd || !/^[a-zA-Z0-9_-]+$/.test(cmd)) return null;
  const dirs = getSearchDirs(env, platform);
  const candidates = platform === 'win32'
    ? [`${cmd}.cmd`, `${cmd}.exe`, `${cmd}.bat`]
    : [cmd];

  for (const dir of dirs) {
    for (const file of candidates) {
      const full = path.join(dir, file);
      try {
        const st = fs.statSync(full);
        if (st.isFile()) return full;
      } catch { /* not present */ }
    }
  }
  return null;
}

const modelCache = new Map();
const modelInflight = new Map();

export function getCachedAgentModels(agentId) {
  const entry = modelCache.get(agentId);
  return entry ? entry.models : null;
}

export function discoverLocalAgents({ env = process.env, platform = process.platform, homeDir = os.homedir() } = {}) {
  const agents = AGENT_CATALOG.map((item) => {
    const resolvedPath = findExecutable(item.cmd, { env, platform });
    const cached = getCachedAgentModels(item.id);
    const localModels = resolvedPath ? readLocalConfiguredModels(item.id, { homeDir }) : [];
    let models = cached && cached.length ? cached : localModels;
    if (!models.length) {
      models = item.fallbackModels || [];
    } else if (item.id === 'claude' && item.fallbackModels?.length) {
      const seen = new Set(models.map((m) => m.id));
      models = [...models, ...item.fallbackModels.filter((m) => !seen.has(m.id))];
    }
    return {
      id: item.id,
      name: item.name,
      cmd: item.cmd,
      available: Boolean(resolvedPath),
      path: resolvedPath || '',
      installHint: item.installHint,
      supportsLiveModels: Boolean(item.listModelsArgs),
      modelsLive: Boolean((cached && cached.length) || localModels.length),
      models,
    };
  });
  const firstReady = agents.find((a) => a.available);
  return {
    agents,
    defaultAgentId: firstReady ? firstReady.id : null,
  };
}

export function listAgentModels(agentId, {
  refresh = false,
  timeoutMs = 15_000,
  env = process.env,
  platform = process.platform,
} = {}) {
  const spec = AGENT_CATALOG.find((a) => a.id === agentId);
  if (!spec) {
    return Promise.resolve({ agentId, models: [], live: false, error: `Unknown agent: ${agentId}` });
  }
  if (!spec.listModelsArgs) {
    return Promise.resolve({ agentId: spec.id, models: spec.fallbackModels || [], live: false });
  }
  if (modelInflight.has(spec.id)) return modelInflight.get(spec.id);
  if (!refresh) {
    const cached = modelCache.get(spec.id);
    if (cached && cached.models.length && Date.now() - cached.fetchedAt < 5 * 60_000) {
      return Promise.resolve({ agentId: spec.id, models: cached.models, live: true });
    }
  }

  const execPath = findExecutable(spec.cmd, { env, platform });
  if (!execPath || /["\r\n]/.test(execPath)) {
    return Promise.resolve({ agentId: spec.id, models: spec.fallbackModels || [], live: false });
  }

  const task = new Promise((resolve) => {
    const isWinBatch = platform === 'win32' && /\.(cmd|bat)$/i.test(execPath);
    let child;
    try {
      if (isWinBatch) {
        const quotedArgs = spec.listModelsArgs.map(quoteWinCmdArg).join(' ');
        const cmdLine = quotedArgs ? `""${execPath}" ${quotedArgs}"` : `""${execPath}""`;
        child = spawn(env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmdLine], {
          env: { ...env, NO_COLOR: '1', FORCE_COLOR: '0' },
          stdio: ['ignore', 'pipe', 'ignore'],
          windowsHide: true,
          windowsVerbatimArguments: true,
        });
      } else {
        child = spawn(execPath, [...spec.listModelsArgs], {
          env: { ...env, NO_COLOR: '1', FORCE_COLOR: '0' },
          stdio: ['ignore', 'pipe', 'ignore'],
          windowsHide: true,
        });
      }
    } catch {
      resolve({ agentId: spec.id, models: spec.fallbackModels || [], live: false });
      return;
    }

    let stdout = '';
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      killProcessTree(child, platform);
      const fallback = modelCache.get(spec.id)?.models || spec.fallbackModels || [];
      done({ agentId: spec.id, models: fallback, live: Boolean(modelCache.get(spec.id)) });
    }, timeoutMs);

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk) => {
      if (stdout.length < 128_000) stdout += chunk;
    });
    child.on('error', () => {
      done({ agentId: spec.id, models: spec.fallbackModels || [], live: false });
    });
    child.on('close', () => {
      const parsed = parseAgentModelsOutput(spec.id, stdout);
      if (parsed.length) {
        modelCache.set(spec.id, { models: parsed, fetchedAt: Date.now() });
        done({ agentId: spec.id, models: parsed, live: true });
      } else {
        const fallback = modelCache.get(spec.id)?.models || spec.fallbackModels || [];
        done({ agentId: spec.id, models: fallback, live: Boolean(modelCache.get(spec.id)) });
      }
    });
  }).finally(() => {
    if (modelInflight.get(spec.id) === task) {
      modelInflight.delete(spec.id);
    }
  });

  modelInflight.set(spec.id, task);
  return task;
}

export function buildCreatorPrompt({
  prompt,
  articleTitle = '',
  articleContent = '',
  articlePath = '',
  articleDir = '',
  stylePreview = '',
  history = [],
}) {
  const userAsk = String(prompt || '').trim();
  const title = String(articleTitle || '').trim();
  const body = String(articleContent || '').slice(0, 24000);
  const style = String(stylePreview || '').trim().slice(0, 2000);

  const sections = [
    '你是 CDE（创作者开发环境）里的原生写作 Agent。你可以自由使用本机原生能力（包括直接读写当前稿件文件、联网搜索资料、生成并保存配图等）。',
    '规则：1）保持创作者原有语气，不编造事实，直接高效执行，不要寒暄废话；2）如果创作者要求修改、润色、扩写、重写或插入配图，请直接编辑下方指定的本地稿件文件（务必保留文件顶部的 YAML Frontmatter `---` 元信息块），并在回复中简述改动；3）若生成图片，请保存到稿件所在目录并用相对路径 `./文件名.png` 插入正文；4）如果只是讨论、提问或起标题，直接回复文字即可，不要改动文件。',
  ];

  if (articlePath) {
    sections.push(`【当前稿件本地路径】\n文件：${articlePath}${articleDir ? `\n目录：${articleDir}` : ''}`);
  }
  if (style) {
    sections.push(`【专栏风格规范】\n${style}`);
  }
  if (title || body) {
    sections.push(`【当前稿件快照】\n标题：${title || '未命名稿件'}\n\n${body}`);
  }
  if (Array.isArray(history) && history.length) {
    const recent = history
      .slice(-8)
      .map((m) => {
        const role = m?.role === 'assistant' ? '编辑助手' : '创作者';
        const text = String(m?.content || '').trim().slice(0, 3000);
        return text ? `${role}：${text}` : '';
      })
      .filter(Boolean);
    if (recent.length) {
      sections.push(`【本轮对话历史】\n${recent.join('\n\n')}`);
    }
  }
  sections.push(`【创作者指令】\n${userAsk}`);

  return sections.join('\n\n---\n\n') + '\n';
}

export function quoteWinCmdArg(arg) {
  const s = String(arg ?? '');
  if (s === '') return '""';
  if (/[\s"&|<>^()%!]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function killProcessTree(child, platform = process.platform) {
  if (!child || child.killed) return;
  if (platform === 'win32' && child.pid) {
    try {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.on('error', () => {
        try { child.kill(); } catch { /* ignore */ }
      });
      return;
    } catch { /* fallback below */ }
  }
  try {
    child.kill('SIGTERM');
  } catch { /* ignore */ }
}

export function spawnLocalAgent({
  agentId,
  model = '',
  effort = '',
  prompt,
  cwd,
  env = process.env,
  platform = process.platform,
}) {
  const spec = AGENT_CATALOG.find((a) => a.id === agentId);
  if (!spec) {
    throw new Error(`Unknown agent: ${agentId}`);
  }
  const execPath = findExecutable(spec.cmd, { env, platform });
  if (!execPath) {
    throw new Error(`未检测到本地 ${spec.name}（${spec.cmd}），请先安装后点击重新检测`);
  }
  if (/["\r\n]/.test(execPath)) {
    throw new Error(`Invalid executable path for ${spec.name}`);
  }

  const finalArgs = buildAgentSpawnArgs(spec, model, effort, prompt);
  const isWinBatch = platform === 'win32' && /\.(cmd|bat)$/i.test(execPath);
  const usesArgvPrompt = Boolean(spec.promptFlag && !isWinBatch);
  let child;
  if (isWinBatch) {
    const quotedArgs = finalArgs.map(quoteWinCmdArg).join(' ');
    const cmdLine = quotedArgs ? `""${execPath}" ${quotedArgs}"` : `""${execPath}""`;
    child = spawn(env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmdLine], {
      cwd,
      env: { ...env, NO_COLOR: '1', FORCE_COLOR: '0' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: true,
    });
  } else {
    child = spawn(execPath, finalArgs, {
      cwd,
      env: { ...env, NO_COLOR: '1', FORCE_COLOR: '0' },
      stdio: [usesArgvPrompt ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
  }

  if (child.stdin) {
    child.stdin.on('error', () => { /* ignore EPIPE if CLI exits early */ });
    child.stdin.end(String(prompt || ''), 'utf8');
  }

  return { child, agent: spec, model: sanitizeModelId(model) };
}
