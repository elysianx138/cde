/* CDE Zero-Config Local CLI Agent Discovery & Runner (Orca-style, Zero External Deps)
 * Auto-detects locally installed & authenticated CLI coding/writing agents
 * (`claude`, `codex`, `gemini`, `opencode`) from PATH without requiring API keys.
 * Passes all user prompts strictly via stdin (never in shell argv) to prevent
 * command injection across Windows (.cmd) and POSIX shells.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const AGENT_CATALOG = Object.freeze([
  {
    id: 'claude',
    name: 'Claude Code',
    cmd: 'claude',
    args: ['-p', '--output-format', 'text'],
    loginHint: 'claude',
    installHint: 'npm i -g @anthropic-ai/claude-code',
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    cmd: 'codex',
    args: ['exec', '-'],
    loginHint: 'codex login',
    installHint: 'npm i -g @openai/codex',
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    cmd: 'gemini',
    args: ['-p', ''],
    loginHint: 'gemini',
    installHint: 'npm i -g @google/gemini-cli',
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    cmd: 'opencode',
    args: ['run'],
    loginHint: 'opencode',
    installHint: 'npm i -g opencode-ai',
  },
]);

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
    if (localAppData) dirs.push(path.join(localAppData, 'Programs'));
  } else {
    dirs.push('/opt/homebrew/bin', '/usr/local/bin');
    if (env.HOME) {
      dirs.push(path.join(env.HOME, '.local', 'bin'), path.join(env.HOME, '.npm-global', 'bin'));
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

export function discoverLocalAgents({ env = process.env, platform = process.platform } = {}) {
  const agents = AGENT_CATALOG.map((item) => {
    const resolvedPath = findExecutable(item.cmd, { env, platform });
    return {
      id: item.id,
      name: item.name,
      cmd: item.cmd,
      available: Boolean(resolvedPath),
      path: resolvedPath || '',
      installHint: item.installHint,
    };
  });
  const firstReady = agents.find((a) => a.available);
  return {
    agents,
    defaultAgentId: firstReady ? firstReady.id : null,
  };
}

const EFFORT_GUIDES = Object.freeze({
  light: '【介入强度：轻修】仅微调病句、错别字与节奏，尽量保留创作者原句、用词和语气，不做大段重写。',
  balanced: '【介入强度：共创】在保持创作者原有语气与核心观点的前提下，优化表达清晰度、删去套话与冗余。',
  deep: '【介入强度：深改】可以大胆重构段落顺序、强化开篇钩子与论点锐度，但严禁编造事实。',
});

export function buildCreatorPrompt({
  prompt,
  articleTitle = '',
  articleContent = '',
  stylePreview = '',
  effort = 'balanced',
}) {
  const userAsk = String(prompt || '').trim();
  const title = String(articleTitle || '').trim();
  const body = String(articleContent || '').slice(0, 24000);
  const style = String(stylePreview || '').trim().slice(0, 2000);
  const effortGuide = EFFORT_GUIDES[effort] || EFFORT_GUIDES.balanced;

  const sections = [
    '你是 CDE（创作者开发环境）里的写作协作编辑。请基于以下当前稿件上下文直接回应创作者的要求。',
    '要求：不编造事实，直接给出可复制或可替换进正文的中文内容，不要寒暄废话。',
    effortGuide,
  ];

  if (style) {
    sections.push(`【专栏风格规范】\n${style}`);
  }
  if (title || body) {
    sections.push(`【当前稿件】\n标题：${title || '未命名稿件'}\n\n${body}`);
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

  const isWinBatch = platform === 'win32' && /\.(cmd|bat)$/i.test(execPath);
  let child;
  if (isWinBatch) {
    const quotedArgs = spec.args.map(quoteWinCmdArg).join(' ');
    const cmdLine = quotedArgs ? `""${execPath}" ${quotedArgs}"` : `""${execPath}""`;
    child = spawn(env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmdLine], {
      cwd,
      env: { ...env, NO_COLOR: '1', FORCE_COLOR: '0' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: true,
    });
  } else {
    child = spawn(execPath, [...spec.args], {
      cwd,
      env: { ...env, NO_COLOR: '1', FORCE_COLOR: '0' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
  }

  if (child.stdin) {
    child.stdin.on('error', () => { /* ignore EPIPE if CLI exits early */ });
    child.stdin.end(String(prompt || ''), 'utf8');
  }

  return { child, agent: spec };
}
