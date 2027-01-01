import { BrowserWindow } from 'electron';
import { createHash } from 'node:crypto';
import { readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { DESKTOP_PARTITION, sanitizeChromeUserAgent } from './publisher-core.mjs';
import { collectWechat } from './wechat-report.mjs';

const origin = 'https://mp.weixin.qq.com';

async function sync(previous, signal) {
  signal.throwIfAborted();
  const win = new BrowserWindow({ parent: BrowserWindow.getFocusedWindow() ?? undefined, show: false, width: 1040, height: 760, title: '登录公众号',
    webPreferences: { partition: DESKTOP_PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const cancel = () => { if (!win.isDestroyed()) win.destroy(); };
  signal.addEventListener("abort", cancel, {once:true});
  const wc = win.webContents;
  wc.setUserAgent(sanitizeChromeUserAgent(wc.getUserAgent()));
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  for (const name of ['will-navigate', 'will-redirect']) {
    wc.on(name, (event, url) => { if (new URL(url).origin !== origin) event.preventDefault(); });
  }
  let timer;
  try {
    const token = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('公众号登录超时')), 180000);
      win.once('closed', () => reject(new Error('已取消公众号登录')));
      wc.on('did-finish-load', () => {
        const url = new URL(wc.getURL());
        const value = url.searchParams.get('token');
        if (url.origin === origin && /^\d+$/.test(value)) resolve(value);
        else win.show();
      });
      win.loadURL(origin + '/').catch(err => {
        if (err.code !== 'ERR_ABORTED') reject(new Error('无法打开公众号后台'));
      });
    });
    win.hide();
    const accountKey = async () => {
      const [cookie] = await wc.session.cookies.get({ url: origin, name:'slave_user' });
      return cookie?.value ? createHash('sha256').update(cookie.value).digest('hex') : null;
    };
    const account = await accountKey();
    if (previous?.account && previous.account !== account) throw Error('当前公众号与已有数据不符，请切换账号或工作区');
    const report = await collectWechat(async (endpoint, params) => {
      params.set('lang', 'zh_CN');
      params.set('f', 'json');
      params.set('ajax', '1');
      params.set('token', token);
      try {
        const response = await wc.session.fetch(origin + endpoint + '?' + params, {
          credentials: 'include', redirect: 'error', signal: AbortSignal.timeout(15000),
        });
        if (!response.ok) throw new Error();
        return await response.json();
      } catch { throw new Error('读取公众号统计失败，请检查网络和登录状态'); }
    }, account && previous?.account === account ? previous : null);
    if (account !== await accountKey()) throw Error('同步过程中公众号已切换，请重新同步');
    return { ...report, account };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    cancel();
  }
}

export async function reviewMetadata(directory, workspace, change) {
  const key = createHash('sha256').update(workspace).digest('hex');
  const file = path.join(directory, 'review-' + key + '.json');
  let meta = { bindings: {}, notes: {} };
  try { meta = JSON.parse(await readFile(file, 'utf8')); }
  catch (err) { if (err.code !== 'ENOENT') throw err; }
  if (change) {
    const { kind, id, value } = change;
    if (!['bindings', 'notes'].includes(kind) || typeof id !== 'string' ||
        !/^(true|false):[\w:-]{1,160}$/.test(id) || typeof value !== 'string' || value.length > 10000) throw Error('无效的复盘记录');
    if (value) meta[kind][id] = value;
    else delete meta[kind][id];
    await writeFile(file + '.tmp', JSON.stringify(meta), { mode: 0o600 });
    await rename(file + '.tmp', file);
  }
  return meta;
}

export function createAnalytics(directory) {
  let busy = false;
  return async (workspace, refresh, signal) => {
    const key = createHash('sha256').update(workspace).digest('hex');
    const file = path.join(directory, 'wechat-' + key + '.json');
    async function load() {
      try { return JSON.parse(await readFile(file, 'utf8')); }
      catch (err) {
        if (err.code === 'ENOENT') return null;
        throw new Error('无法读取公众号快照，请重新同步');
      }
    }
    if (!refresh) return load();
    if (busy) throw new Error('正在同步公众号');
    busy = true;
    try {
      const report = await sync(await load(), signal);
      signal.throwIfAborted();
      await writeFile(file + '.tmp', JSON.stringify(report), { mode: 0o600 });
      signal.throwIfAborted();
      await rename(file + '.tmp', file);
      return report;
    } finally { busy = false; }
  };
}
