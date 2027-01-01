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
import { createInterface } from 'node:readline';

export const AGENT_CATALOG = Object.freeze([
  {
    id: 'agy',
    name: 'Antigravity',
    cmd: 'agy',
    args: ['--output-format', 'stream-json', '--mode', 'accept-edits'],
    streamFormat: 'agy-json',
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
    args: ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-mode', 'acceptEdits'],
    streamFormat: 'claude-json',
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
    args: ['exec', '--skip-git-repo-check', '--ignore-user-config', '--json', '-s', 'workspace-write', '-'],
    streamFormat: 'codex-json',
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

export function sanitizeSessionId(raw) {
  const s = String(raw || '').trim();
  if (!s || s.startsWith('-')) return '';
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(s)) return '';
  return s;
}

export function buildAgentSpawnArgs(spec, rawModel = '', rawEffort = '', rawPrompt = '', rawSessionId = '') {
  const base = Array.isArray(spec?.args) ? [...spec.args] : [];
  const model = sanitizeModelId(rawModel);
  const effort = sanitizeEffort(rawEffort);
  const sessionId = sanitizeSessionId(rawSessionId);

  if (spec?.id === 'codex') {
    if (sessionId) {
      const resumeArgs = ['exec', 'resume', sessionId, '--skip-git-repo-check', '--ignore-user-config', '--json'];
      if (model && spec.modelFlag) resumeArgs.push(spec.modelFlag, model);
      if (effort) resumeArgs.push('-c', `model_reasoning_effort=${effort}`);
      resumeArgs.push('-');
      return resumeArgs;
    }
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
    if (sessionId) extra.push('--resume', sessionId);
    if (model && spec.modelFlag) extra.push(spec.modelFlag, model);
    if (effort && spec.effortFlag) extra.push(spec.effortFlag, effort);
    return [...base, ...extra];
  }

  if (spec?.id === 'agy') {
    const extra = [];
    if (sessionId) extra.push('--resume', sessionId);
    if (model && spec.modelFlag) extra.push(spec.modelFlag, model);
    if (effort && !/-(low|medium|high|xhigh|max)$/i.test(model)) {
      extra.push('--effort', effort);
    }
    if (spec.promptFlag) {
      // agy.exe requires --print <prompt> directly in argv (native executable, no shell);
      // clamp to stay safely below Windows 32KB CreateProcessW limit.
      const raw = String(rawPrompt || '').trim();
      const p = raw.length > 28000 ? raw.slice(0, 14000) + '\n…请读取完整稿件…\n' + raw.slice(-14000) : raw;
      if (p) extra.push(spec.promptFlag, p);
    }
    return [...base, ...extra];
  }

  if (model && spec?.modelFlag) {
    return [...base, spec.modelFlag, model];
  }
  return base;
}

const TOOL_STEP_LABELS = {
  read_file: '读取文件',
  view_file: '读取文件',
  Read: '读取文件',
  edit_file: '编辑稿件',
  write_file: '写入稿件',
  multi_replace_file_content: '编辑稿件',
  Edit: '编辑稿件',
  Write: '写入稿件',
  file_change: '修改稿件',
  search_web: '联网检索',
  WebSearch: '联网检索',
  web_search: '联网检索',
  read_url_content: '读取网页',
  WebFetch: '读取网页',
  generate_image: '生成配图',
  grep_search: '查找资料',
  find_by_name: '查找文件',
  list_dir: '查看目录',
};

function formatStepLabel(toolName, detail = '') {
  if (!Object.hasOwn(TOOL_STEP_LABELS, toolName)) return '处理任务';
  const base = TOOL_STEP_LABELS[toolName];
  const cleanDetail = String(detail || '').trim().replace(/\s+/g, ' ').slice(0, 48);
  return cleanDetail ? `${base} · ${cleanDetail}` : base;
}

/**
 * Normalize native CLI JSONL / stream-json output into structured CDE SSE events:
 * - session:  { sessionId }
 * - thinking: { text }
 * - step:     { id, label, state: 'active' | 'done' }
 * - chunk:    { text }
 * - error:    { message }
 */
export function createAgentStreamParser(agentId, emit) {
  const spec = AGENT_CATALOG.find((a) => a.id === agentId);
  const format = spec?.streamFormat || 'text';
  let lineBuf = '';
  let emittedAnyChunk = false;
  let emittedSessionId = '';
  const seenItemText = new Map();
  const emitSessionOnce = (sid) => {
    const clean = String(sid || '').trim();
    if (clean && clean !== emittedSessionId) {
      emittedSessionId = clean;
      emit('session', { sessionId: clean });
    }
  };

  const handleAgyEvent = (ev) => {
    if (!ev || typeof ev !== 'object') return;
    if (ev.event === 'init' && ev.conversation_id) {
      emitSessionOnce(ev.conversation_id);
      return;
    }
    if (ev.event === 'step_update' && ev.step_update) {
      const su = ev.step_update;
      if (su.conversation_id) emitSessionOnce(su.conversation_id);
      const stepType = String(su.step_type || '');
      const state = String(su.state || '').toUpperCase() === 'DONE' ? 'done' : 'active';
      if (stepType === 'user_input') return;
      if (stepType === 'agent_response') {
        const thought = su.thinking_delta || su.thought_delta || su.reasoning_delta || '';
        if (thought) emit('thinking', { text: String(thought) });
        if (su.text_delta) {
          emittedAnyChunk = true;
          emit('chunk', { text: String(su.text_delta) });
        }
        return;
      }
      if (stepType === 'thinking' || stepType === 'thought' || stepType === 'reasoning') {
        const thought = su.thinking_delta || su.text_delta || su.thought || '';
        if (thought) emit('thinking', { text: String(thought) });
        return;
      }
      if (stepType) {
        const id = `agy-${su.step_index ?? stepType}`;
        const detail = su.tool_name || su.path || su.file_path || '';
        emit('step', { id, label: formatStepLabel(su.tool_name || stepType, detail && detail !== su.tool_name ? path.basename(String(detail)) : ''), state });
      }
      return;
    }
    if (ev.event === 'result' && ev.result) {
      const r = ev.result;
      if (r.conversation_id) emitSessionOnce(r.conversation_id);
      if (r.status && r.status !== 'SUCCESS') {
        emit('error', { message: r.error || r.message || `Antigravity 执行失败 (${r.status})` });
      } else if (!emittedAnyChunk && typeof r.response === 'string' && r.response) {
        emittedAnyChunk = true;
        emit('chunk', { text: r.response });
      }
    }
  };

  const handleCodexEvent = (ev) => {
    if (!ev || typeof ev !== 'object') return;
    if (ev.type === 'thread.started' && ev.thread_id) {
      emitSessionOnce(ev.thread_id);
      return;
    }
    if (ev.type === 'error' && ev.message) {
      emit('error', { message: String(ev.message) });
      return;
    }
    if (ev.type === 'turn.failed' && ev.error?.message) {
      emit('error', { message: String(ev.error.message) });
      return;
    }
    if ((ev.type === 'item.started' || ev.type === 'item.updated' || ev.type === 'item.completed') && ev.item) {
      const item = ev.item;
      const id = String(item.id || item.type || 'item');
      const isDone = ev.type === 'item.completed' || item.status === 'completed';
      if (item.type === 'reasoning') {
        const full = String(item.text || '');
        const prev = seenItemText.get(`r:${id}`) || '';
        if (full.length > prev.length) {
          seenItemText.set(`r:${id}`, full);
          emit('thinking', { text: full.slice(prev.length) });
        }
        return;
      }
      if (item.type === 'agent_message') {
        const full = String(item.text || '');
        const prev = seenItemText.get(`m:${id}`) || '';
        if (full.length > prev.length) {
          seenItemText.set(`m:${id}`, full);
          emittedAnyChunk = true;
          emit('chunk', { text: full.slice(prev.length) });
        }
        return;
      }
      if (item.type === 'file_change') {
        const firstPath = Array.isArray(item.changes) && item.changes[0]?.path ? path.basename(String(item.changes[0].path)) : '';
        emit('step', { id: `cx-${id}`, label: formatStepLabel('file_change', firstPath), state: isDone ? 'done' : 'active' });
        return;
      }
      if (item.type === 'command_execution' || item.type === 'web_search' || item.type === 'mcp_tool_call') {
        const detail = item.query || item.tool || (item.command ? String(item.command).slice(0, 36) : '');
        emit('step', { id: `cx-${id}`, label: formatStepLabel(item.type, detail), state: isDone ? 'done' : 'active' });
      }
    }
  };

  const handleClaudeEvent = (ev) => {
    if (!ev || typeof ev !== 'object') return;
    if (ev.session_id) emitSessionOnce(ev.session_id);
    if (ev.type === 'stream_event' && ev.event) {
      const inner = ev.event;
      if (inner.type === 'content_block_delta' && inner.delta) {
        if (inner.delta.type === 'thinking_delta' && inner.delta.thinking) {
          emit('thinking', { text: String(inner.delta.thinking) });
        } else if (inner.delta.type === 'text_delta' && inner.delta.text) {
          emittedAnyChunk = true;
          emit('chunk', { text: String(inner.delta.text) });
        }
      } else if (inner.type === 'content_block_start' && inner.content_block?.type === 'tool_use') {
        const tb = inner.content_block;
        emit('step', { id: `cl-${tb.id || inner.index}`, label: formatStepLabel(tb.name), state: 'active' });
      }
      return;
    }
    if (ev.type === 'assistant' && Array.isArray(ev.message?.content)) {
      for (const blk of ev.message.content) {
        if (blk?.type === 'tool_use') {
          const fp = blk.input?.file_path || blk.input?.path || '';
          emit('step', { id: `cl-${blk.id || blk.name}`, label: formatStepLabel(blk.name, fp ? path.basename(String(fp)) : ''), state: 'done' });
        } else if (!emittedAnyChunk && blk?.type === 'text' && blk.text) {
          emittedAnyChunk = true;
          emit('chunk', { text: String(blk.text) });
        }
      }
      return;
    }
    if (ev.type === 'result') {
      if (ev.is_error) {
        emit('error', { message: String(ev.result || 'Claude Code 执行失败') });
      } else if (!emittedAnyChunk && typeof ev.result === 'string' && ev.result) {
        emittedAnyChunk = true;
        emit('chunk', { text: ev.result });
      }
    }
  };

  const processLine = (rawLine) => {
    const line = stripAnsi(rawLine).trim();
    if (!line) return;
    if (!line.startsWith('{')) {
      emittedAnyChunk = true;
      emit('chunk', { text: `${line}\n` });
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    if (format === 'agy-json') handleAgyEvent(parsed);
    else if (format === 'codex-json') handleCodexEvent(parsed);
    else if (format === 'claude-json') handleClaudeEvent(parsed);
  };

  return {
    push(chunk) {
      if (format === 'text') {
        const text = stripAnsi(chunk);
        if (text) {
          emittedAnyChunk = true;
          emit('chunk', { text });
        }
        return;
      }
      lineBuf += String(chunk || '');
      let nlIdx;
      while ((nlIdx = lineBuf.indexOf('\n')) !== -1) {
        const line = lineBuf.slice(0, nlIdx);
        lineBuf = lineBuf.slice(nlIdx + 1);
        processLine(line);
      }
    },
    flush() {
      if (format !== 'text' && lineBuf.trim()) {
        processLine(lineBuf);
        lineBuf = '';
      }
    },
  };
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
  isResumed = false,
  memory = '',
}) {
  const sections = [
    '你是 CDE 的写作搭档。直接回答，不编造事实。讨论和提问只需要简短回复。使用 Markdown，不输出 HTML 样式或执行命令。',
    articlePath && '【当前稿件】' + articlePath + '\n你可以直接在编辑器中改稿，创作者逐处确认后生效。用一句话简述改动，然后在独立的 <cde-draft> 与 </cde-draft> 两行之间输出修改后的完整 Markdown 正文（无 YAML、无外围代码围栏）。这是编辑器的改稿操作，禁止绕过审阅直接写磁盘。保留未要求更改的段落，避免解释内部协议或文件权限。',
    articleDir && '配图请使用相对地址 ./assets/。',
    stylePreview && '【专栏风格规范】' + String(stylePreview).slice(0, 2000),
    memory && '【工作区创作偏好】' + String(memory).slice(0, 4000),
  ].filter(Boolean);
  const body = String(articleContent || '');
  if (articleTitle || body) {
    sections.push('【当前稿件快照】' + (articleTitle || '') + '\n' +
      (body.length > 48000 && articlePath ? '请先完整读取上述稿件。' : body));
  }
  if (!isResumed && Array.isArray(history) && history.length) {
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
  sections.push(`【创作者指令】\n${String(prompt || '').trim()}`);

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
  sessionId = '',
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

  const finalArgs = buildAgentSpawnArgs(spec, model, effort, prompt, sessionId);
  const child = spawnCli(execPath, finalArgs, { cwd, env, platform, promptFlag: spec.promptFlag });
  child.stdin?.end(String(prompt || ''), 'utf8');
  return { child, agent: spec, model: sanitizeModelId(model) };
}

function spawnCli(execPath, finalArgs, { cwd, env, platform, promptFlag }) {
  const isWinBatch = platform === 'win32' && /\.(cmd|bat)$/i.test(execPath);
  const usesArgvPrompt = Boolean(promptFlag && !isWinBatch);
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

  child.stdin?.on('error', () => { /* CLI closed its input */ });
  return child;
}

// One stdio process serves Codex chat and quota reads. Each notification belongs to one thread.
let codexConnection, stopCodex;
export function disconnectCodex() { stopCodex?.(); }
const activeTurns = new Map();

function connectCodex() {
  if (codexConnection) return codexConnection;
  const exe = findExecutable('codex');
  if (!exe || /["\r\n]/.test(exe)) throw new Error('未检测到 Codex');
  const child = spawnCli(exe, ['app-server'], { cwd: os.homedir(), env: process.env, platform: process.platform });
  child.stderr.resume();
  const pending = new Map();
  let next = 0;
  const send = msg => child.stdin.write(JSON.stringify(msg) + '\n');
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = ++next;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('Codex 连接超时'));
    }, 15000);
    pending.set(id, (value, err) => {
      clearTimeout(timer);
      if (err) reject(new Error(err.message));
      else resolve(value);
    });
    send({ id, method, params });
  });
  const ready = call('initialize', { clientInfo: { name: 'cde', version: '1' } })
    .then(() => { send({ method: 'initialized' }); return call; })
    .catch(err => { killProcessTree(child); throw err; });
  codexConnection = ready;
  const close = () => {
    if (codexConnection !== ready) return;
    codexConnection = null;
    stopCodex = null;
    const err = new Error('Codex 连接中断，请重试');
    for (const resolve of pending.values()) resolve(null, err);
    for (const run of activeTurns.values()) run.end(err);
  };
  stopCodex = () => { close(); killProcessTree(child); };
  child.once('close', close);
  child.once('error', close);
  createInterface({ input: child.stdout }).on('line', line => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.method && msg.id != null) {
      send({ id: msg.id, error: { code: -32601, message: '无法自动批准此操作' } });
    } else if (msg.method) {
      activeTurns.get(msg.params?.threadId)?.event(msg.method, msg.params);
    } else {
      pending.get(msg.id)?.(msg.result, msg.error);
      pending.delete(msg.id);
    }
  });
  return ready;
}

export async function readCodexLimits() {
  try {
    const call = await connectCodex();
    const { rateLimits } = await call('account/rateLimits/read', {});
    return [rateLimits?.primary, rateLimits?.secondary]
      .filter(w => Number.isFinite(w?.usedPercent) && w.windowDurationMins > 0)
      .map(({ usedPercent, windowDurationMins, resetsAt }) => ({ usedPercent, windowDurationMins, resetsAt }));
  } catch { return []; }
}

export async function steerCodex(threadId, turnId, text) {
  const run = activeTurns.get(threadId);
  if (!run || !turnId || run.id !== turnId) throw new Error('当前任务已结束');
  await run.call('turn/steer', { threadId, expectedTurnId: turnId, input: [{ type: 'text', text }] });
}

export async function runCodex({ sessionId, cwd, model, effort, prompt, images, signal }, emit) {
  const call = await connectCodex();
  if (signal.aborted) return;
  const params = { cwd, model: sanitizeModelId(model) || undefined, sandbox: 'workspace-write', approvalPolicy: 'never' };
  const { thread } = sessionId
    ? await call('thread/resume', { ...params, threadId: sessionId })
    : await call('thread/start', params);
  const threadId = thread.id;
  if (signal.aborted) return;
  if (activeTurns.has(threadId)) throw new Error('此对话正在运行');
  emit('session', { sessionId: threadId });
  return new Promise((resolve, reject) => {
    const end = err => {
      if (activeTurns.get(threadId) !== run) return;
      activeTurns.delete(threadId);
      signal.removeEventListener('abort', stop);
      if (err) reject(err);
      else resolve();
    };
    const stop = () => {
      if (run.id) call('turn/interrupt', { threadId, turnId: run.id }).catch(() => {});
      end();
    };
    const run = { call, end, event(method, data) {
      const { item, turn, tokenUsage } = data;
      const eventTurn = turn?.id || data.turnId;
      if (eventTurn && run.id && run.id !== eventTurn) return;
      if (!run.id && method === 'turn/completed') return;
      if (method === 'turn/started') {
        run.id = turn.id;
        emit('steer', { turnId: turn.id });
      } else if (method === 'item/agentMessage/delta') {
        emit('chunk', { text: data.delta });
      } else if (method === 'item/started') {
        if (item.type === 'reasoning') emit('thinking', {});
        const label = { commandExecution: '处理任务', webSearch: '联网查找资料', fileChange: '修改稿件', mcpToolCall: '查阅资料', imageGeneration: '生成配图' }[item.type];
        if (label) emit('step', { label });
      } else if (method === 'thread/tokenUsage/updated' && tokenUsage?.modelContextWindow) {
        emit('context', { used: tokenUsage.last.totalTokens, total: tokenUsage.modelContextWindow });
      } else if (method === 'turn/completed') {
        end(turn.status === 'completed' ? null : new Error(turn.error?.message || '任务已停止'));
      }
    }};
    activeTurns.set(threadId, run);
    signal.addEventListener('abort', stop, { once: true });
    const input = [{ type: 'text', text: prompt }, ...images.map(path => ({ type: 'localImage', path }))];
    call('turn/start', { threadId, input, effort: sanitizeEffort(effort) || undefined }).then(({ turn }) => {
      if (signal.aborted) call('turn/interrupt', { threadId, turnId: turn.id }).catch(() => {});
    }, end);
  });
}
