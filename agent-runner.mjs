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
    installHint: 'npm i -g @anthropic-ai/claude-code',
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    cmd: 'codex',
    args: ['exec', '-'],
    installHint: 'npm i -g @openai/codex',
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    cmd: 'gemini',
    args: ['-p', ''],
    installHint: 'npm i -g @google/gemini-cli',
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    cmd: 'opencode',
    args: ['run'],
    installHint: 'npm i -g opencode-ai',
  },
]);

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

export function buildCreatorPrompt({
  prompt,
  articleTitle = '',
  articleContent = '',
  stylePreview = '',
}) {
  const userAsk = String(prompt || '').trim();
  const title = String(articleTitle || '').trim();
  const body = String(articleContent || '').slice(0, 24000);
  const style = String(stylePreview || '').trim().slice(0, 2000);

  const sections = [
    '你是 CDE（创作者开发环境）里的写作协作编辑。请基于以下当前稿件上下文直接回应创作者的要求。',
    '要求：保持创作者原有语气，不编造事实，直接给出可复制或可替换进正文的中文内容，不要寒暄废话。',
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
