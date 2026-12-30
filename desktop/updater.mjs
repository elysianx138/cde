// Native GitHub Releases updater for CDE Desktop (zero extra npm dependencies).
// Performs background/manual version checks, strict redirect-host & SHA-256
// verified downloads, and hands off cleanly to the OS installer without
// requiring paid Authenticode / Apple Developer signing certificates.

import { app, net, shell } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  LATEST_RELEASE_API,
  MAX_DOWNLOAD_BYTES,
  RELEASES_PAGE_URL,
  evaluateRelease,
  isAllowedDownloadUrl,
  sanitizeInstallerFilename,
} from './updater-core.mjs';

const MAX_REDIRECTS = 5;

function isInsideDir(parentDir, childPath) {
  const rel = path.relative(path.resolve(parentDir), path.resolve(childPath));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function verifyFileSha256(filePath, expectedHex) {
  return new Promise((resolve) => {
    const hash = crypto.createHash('sha256');
    const rs = fs.createReadStream(filePath);
    rs.on('data', (chunk) => hash.update(chunk));
    rs.on('end', () => resolve(hash.digest('hex').toLowerCase() === expectedHex));
    rs.on('error', () => resolve(false));
  });
}

async function verifyInstallerOnDisk(filePath, updatesRoot, asset) {
  if (!filePath || !isInsideDir(updatesRoot, filePath)) return false;
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return false;
  }
  if (!stat.isFile() || stat.size <= 0) return false;
  if (asset?.size && stat.size !== asset.size) return false;
  if (asset?.sha256) {
    return verifyFileSha256(filePath, asset.sha256);
  }
  return true;
}

export function createDesktopUpdater({ onStateChange } = {}) {
  const updatesRoot = path.join(app.getPath('userData'), 'updates');
  const currentVersion = app.getVersion();
  const isPortable = Boolean(process.env.PORTABLE_EXECUTABLE_DIR);

  let destroyed = false;
  let checkAbort = null;
  let downloadAbort = null;
  let inFlightCheck = null;
  let checkSilent = true;
  let installing = false;

  let state = {
    status: 'idle', // idle | checking | available | up-to-date | downloading | downloaded | error
    currentVersion,
    latestVersion: currentVersion,
    hasUpdate: false,
    releaseUrl: RELEASES_PAGE_URL,
    publishedAt: '',
    notes: '',
    asset: null,
    downloadedBytes: 0,
    totalBytes: 0,
    percent: 0,
    downloadedPath: '',
    error: '',
    checkedAt: '',
  };

  function snapshot() {
    return { ...state, asset: state.asset ? { ...state.asset } : null };
  }

  function setState(patch) {
    if (destroyed) return snapshot();
    state = { ...state, ...patch };
    if (typeof onStateChange === 'function') {
      try { onStateChange(snapshot()); } catch { /* ignore */ }
    }
    return snapshot();
  }

  function downloadWithAllowlistedRedirects(initialUrl, {
    headers = {},
    signal,
    partPath,
    assetSize = 0,
    onProgress = () => {},
  } = {}) {
    return new Promise((resolve, reject) => {
      if (!isAllowedDownloadUrl(initialUrl)) {
        reject(new Error('更新下载地址不在允许的 GitHub 域名白名单内'));
        return;
      }

      let settled = false;
      let redirects = 0;
      let ws = null;
      let wsClosedPromise = null;
      let req = null;

      const fail = async (err) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        try { req?.abort(); } catch { /* ignore */ }
        if (ws) {
          try { ws.destroy(); } catch { /* ignore */ }
          if (wsClosedPromise) {
            try { await wsClosedPromise; } catch { /* ignore */ }
          }
        }
        try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch { /* ignore */ }
        reject(err);
      };

      const onAbort = () => {
        const abortErr = new Error('Download aborted');
        abortErr.name = 'AbortError';
        fail(abortErr);
      };

      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });

      try {
        req = net.request({ method: 'GET', url: initialUrl, redirect: 'manual' });
        for (const [k, v] of Object.entries(headers)) {
          req.setHeader(k, v);
        }
      } catch (err) {
        fail(err);
        return;
      }

      req.on('redirect', (_statusCode, _method, redirectUrl) => {
        if (settled) return;
        redirects += 1;
        if (redirects > MAX_REDIRECTS) {
          fail(new Error('下载重定向次数过多'));
          return;
        }
        if (!isAllowedDownloadUrl(redirectUrl)) {
          fail(new Error('更新下载地址不在允许的 GitHub 域名白名单内'));
          return;
        }
        try {
          req.followRedirect();
        } catch (err) {
          fail(err);
        }
      });

      req.on('error', (err) => {
        fail(err instanceof Error ? err : new Error(String(err || '下载连接失败')));
      });

      req.on('response', (response) => {
        if (settled) return;
        const status = Number(response.statusCode || 0);
        if (status < 200 || status >= 300) {
          fail(new Error(`下载更新失败 (HTTP ${status || 'unknown'})`));
          return;
        }

        const rawLen = Array.isArray(response.headers['content-length'])
          ? response.headers['content-length'][0]
          : response.headers['content-length'];
        const contentLen = Number(rawLen || 0);
        const totalBytes = contentLen > 0 ? contentLen : (assetSize || 0);
        if (totalBytes > MAX_DOWNLOAD_BYTES) {
          fail(new Error('更新包体积超过安全上限'));
          return;
        }

        try {
          ws = fs.createWriteStream(partPath);
          wsClosedPromise = new Promise((res) => ws.once('close', res));
        } catch (err) {
          fail(err);
          return;
        }

        ws.on('error', (err) => fail(err));

        const hash = crypto.createHash('sha256');
        let downloadedBytes = 0;
        let lastEmit = 0;

        response.on('data', (chunk) => {
          if (settled) return;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          downloadedBytes += buf.length;
          if (downloadedBytes > MAX_DOWNLOAD_BYTES) {
            fail(new Error('更新包体积超过安全上限'));
            return;
          }
          hash.update(buf);
          if (!ws.write(buf)) {
            response.pause();
            ws.once('drain', () => {
              if (!settled) response.resume();
            });
          }
          const now = Date.now();
          if (now - lastEmit >= 120) {
            lastEmit = now;
            const percent = totalBytes > 0 ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)) : 0;
            onProgress({ downloadedBytes, totalBytes, percent });
          }
        });

        response.on('error', (err) => {
          fail(err instanceof Error ? err : new Error(String(err || '下载数据流中断')));
        });

        response.on('aborted', () => {
          if (!settled) fail(new Error('下载连接被中断，请重试'));
        });

        response.on('end', async () => {
          if (settled) return;
          try {
            ws.end();
            await wsClosedPromise;
            ws = null;
            if (settled) return;
            if (totalBytes > 0 && downloadedBytes !== totalBytes) {
              fail(new Error('下载文件长度不完整，请重试'));
              return;
            }
            settled = true;
            signal?.removeEventListener('abort', onAbort);
            resolve({
              downloadedBytes,
              totalBytes: totalBytes || downloadedBytes,
              sha256Hex: hash.digest('hex').toLowerCase(),
            });
          } catch (err) {
            fail(err);
          }
        });
      });

      req.end();
    });
  }

  async function checkForUpdates({ silent = false } = {}) {
    if (destroyed || state.status === 'downloading') {
      return snapshot();
    }

    if (inFlightCheck) {
      if (!silent && checkSilent) {
        checkSilent = false;
        setState({ status: 'checking', error: '' });
      }
      return inFlightCheck;
    }

    checkSilent = Boolean(silent);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 12_000);
    checkAbort = ac;

    if (!checkSilent) {
      setState({ status: 'checking', error: '' });
    }

    const promise = (async () => {
      try {
        const resp = await net.fetch(LATEST_RELEASE_API, {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': `CDE-Desktop/${currentVersion}`,
          },
          signal: ac.signal,
        });
        if (!resp.ok) {
          throw new Error(`GitHub Releases 响应异常 (HTTP ${resp.status})`);
        }
        const json = await resp.json();
        const evaluated = evaluateRelease(json, currentVersion, {
          platform: process.platform,
          arch: process.arch,
          isPortable,
        });

        const checkedAt = new Date().toISOString();
        if (evaluated.hasUpdate) {
          let alreadyPath = '';
          if (evaluated.asset?.name) {
            const candidate = path.join(updatesRoot, evaluated.latestVersion, evaluated.asset.name);
            if (await verifyInstallerOnDisk(candidate, updatesRoot, evaluated.asset)) {
              alreadyPath = candidate;
            }
          }
          return setState({
            status: alreadyPath ? 'downloaded' : 'available',
            currentVersion: evaluated.currentVersion,
            latestVersion: evaluated.latestVersion,
            hasUpdate: true,
            releaseUrl: evaluated.releaseUrl,
            publishedAt: evaluated.publishedAt,
            notes: evaluated.notes,
            asset: evaluated.asset,
            downloadedPath: alreadyPath,
            downloadedBytes: alreadyPath ? (evaluated.asset?.size || 0) : 0,
            totalBytes: evaluated.asset?.size || 0,
            percent: alreadyPath ? 100 : 0,
            error: '',
            checkedAt,
          });
        }

        return setState({
          status: checkSilent ? 'idle' : 'up-to-date',
          currentVersion: evaluated.currentVersion,
          latestVersion: evaluated.latestVersion,
          hasUpdate: false,
          releaseUrl: evaluated.releaseUrl,
          publishedAt: evaluated.publishedAt,
          notes: evaluated.notes,
          asset: null,
          downloadedPath: '',
          downloadedBytes: 0,
          totalBytes: 0,
          percent: 0,
          error: '',
          checkedAt,
        });
      } catch (err) {
        if (checkSilent) {
          return setState({ status: 'idle', error: '' });
        }
        const msg = err?.name === 'AbortError' ? '检查更新超时，请检查网络或代理' : String(err?.message || '检查更新失败');
        return setState({ status: 'error', error: msg });
      } finally {
        clearTimeout(timer);
        if (checkAbort === ac) checkAbort = null;
        if (inFlightCheck === promise) inFlightCheck = null;
      }
    })();

    inFlightCheck = promise;
    return promise;
  }

  async function downloadUpdate() {
    if (destroyed || state.status === 'downloading') return snapshot();
    if (!state.hasUpdate || !state.asset?.url) {
      return setState({ status: 'error', error: '当前没有可下载的更新包' });
    }

    const asset = { ...state.asset };
    const targetVersion = String(state.latestVersion || '');

    if (state.status === 'downloaded' && await verifyInstallerOnDisk(state.downloadedPath, updatesRoot, asset)) {
      return snapshot();
    }

    const safeName = sanitizeInstallerFilename(asset.name);
    const safeVer = targetVersion.replace(/[^0-9A-Za-z._-]/g, '');
    if (!safeName || !safeVer) {
      return setState({ status: 'error', error: '更新包文件名异常，已拒绝下载' });
    }

    const targetDir = path.join(updatesRoot, safeVer);
    const finalPath = path.join(targetDir, safeName);
    const partPath = `${finalPath}.part`;
    if (!isInsideDir(updatesRoot, finalPath) || !isInsideDir(updatesRoot, partPath)) {
      return setState({ status: 'error', error: '更新目标路径非法' });
    }

    const ac = new AbortController();
    downloadAbort = ac;

    setState({
      status: 'downloading',
      downloadedBytes: 0,
      totalBytes: asset.size || 0,
      percent: 0,
      downloadedPath: '',
      error: '',
    });

    try {
      fs.mkdirSync(targetDir, { recursive: true });
      const { downloadedBytes, totalBytes, sha256Hex } = await downloadWithAllowlistedRedirects(asset.url, {
        headers: { 'User-Agent': `CDE-Desktop/${currentVersion}` },
        signal: ac.signal,
        partPath,
        assetSize: asset.size || 0,
        onProgress: ({ downloadedBytes: db, totalBytes: tb, percent }) => {
          setState({ downloadedBytes: db, totalBytes: tb, percent });
        },
      });

      if (asset.sha256 && sha256Hex !== asset.sha256) {
        try { fs.unlinkSync(partPath); } catch { /* ignore */ }
        throw new Error('更新包 SHA-256 校验失败，已自动删除损坏文件');
      }

      fs.renameSync(partPath, finalPath);
      return setState({
        status: 'downloaded',
        downloadedBytes,
        totalBytes: totalBytes || downloadedBytes,
        percent: 100,
        downloadedPath: finalPath,
        error: '',
      });
    } catch (err) {
      try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch { /* ignore */ }

      if (ac.signal.aborted || err?.name === 'AbortError') {
        return setState({
          status: state.hasUpdate ? 'available' : 'idle',
          downloadedBytes: 0,
          percent: 0,
          error: '',
        });
      }
      return setState({
        status: 'error',
        downloadedBytes: 0,
        percent: 0,
        error: String(err?.message || '下载更新失败'),
      });
    } finally {
      if (downloadAbort === ac) downloadAbort = null;
    }
  }

  async function installUpdate() {
    if (destroyed || installing) {
      return { ok: false, message: '安装程序正在启动中…' };
    }
    const target = state.downloadedPath;
    const asset = state.asset ? { ...state.asset } : null;
    if (state.status !== 'downloaded' || !target) {
      return { ok: false, message: '更新安装包不存在，请重新下载' };
    }

    installing = true;
    let quitting = false;
    try {
      // Re-verify integrity right before launching installer (TOCTOU guard)
      const valid = await verifyInstallerOnDisk(target, updatesRoot, asset);
      if (!valid) {
        try {
          if (isInsideDir(updatesRoot, target) && fs.existsSync(target)) {
            fs.unlinkSync(target);
          }
        } catch { /* ignore */ }
        setState({
          status: state.hasUpdate ? 'available' : 'error',
          downloadedPath: '',
          downloadedBytes: 0,
          percent: 0,
          error: '安装包完整性校验失败，请重新下载',
        });
        return { ok: false, message: '安装包完整性校验失败，请重新下载' };
      }

      const kind = asset?.kind || (target.toLowerCase().endsWith('.dmg') ? 'dmg' : 'setup');
      if (kind === 'portable') {
        shell.showItemInFolder(target);
        return { ok: true, action: 'revealed', message: '已定位新版便携包，请退出当前 CDE 后运行新版' };
      }

      const errMsg = await shell.openPath(target);
      if (errMsg) {
        return { ok: false, message: `无法启动安装程序：${errMsg}` };
      }

      if (kind === 'setup') {
        quitting = true;
        setTimeout(() => app.quit(), 500);
        return { ok: true, action: 'quitting', message: '正在启动安装程序并退出当前版本…' };
      }
      return { ok: true, action: 'opened', message: '已挂载新版 DMG，请拖入「应用程序」覆盖安装' };
    } finally {
      if (!quitting) installing = false;
    }
  }

  function cancelDownload() {
    if (downloadAbort) {
      downloadAbort.abort();
      downloadAbort = null;
    }
    return snapshot();
  }

  function destroy() {
    destroyed = true;
    if (checkAbort) {
      checkAbort.abort();
      checkAbort = null;
    }
    if (downloadAbort) {
      downloadAbort.abort();
      downloadAbort = null;
    }
  }

  return {
    getState: snapshot,
    checkForUpdates,
    downloadUpdate,
    installUpdate,
    cancelDownload,
    destroy,
  };
}
