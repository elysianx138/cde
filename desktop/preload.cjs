'use strict';

// Minimal, strictly scoped IPC preload for the trusted CDE kernel renderer only.
// Third-party platform publish windows NEVER load this preload.
const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, listener) {
  if (typeof listener !== 'function') return () => {};
  const handler = (_event, payload) => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('cdeDesktop', Object.freeze({
  isDesktop: true,
  chooseWorkspace: () => ipcRenderer.invoke('cde:workspace:choose'),
  reviewMetadata: change => ipcRenderer.invoke('cde:analytics:metadata', change),
  wechatReport: (refresh = false) => ipcRenderer.invoke('cde:analytics:wechat', refresh),
  checkPlatforms: (platformIds) => ipcRenderer.invoke('cde:publish:check', platformIds),
  openPlatform: (platformId) => ipcRenderer.invoke('cde:publish:open', platformId),
  publishMany: (tasks) => ipcRenderer.invoke('cde:publish:run', tasks),
  cancelPublish: () => ipcRenderer.invoke('cde:publish:cancel'),
  onPublishProgress: (listener) => subscribe('cde:publish:progress', listener),

  // Desktop updater (GitHub Releases)
  getUpdateState: () => ipcRenderer.invoke('cde:update:get'),
  checkForUpdates: () => ipcRenderer.invoke('cde:update:check'),
  downloadUpdate: () => ipcRenderer.invoke('cde:update:download'),
  installUpdate: () => ipcRenderer.invoke('cde:update:install'),
  cancelUpdateDownload: () => ipcRenderer.invoke('cde:update:cancel'),
  onUpdateState: (listener) => subscribe('cde:update:state', listener),
  onOpenUpdateModal: (listener) => subscribe('cde:update:open-modal', listener),

  // Lightweight embedded browser (WebContentsView sharing persist:cde-platforms)
  browserGetState: () => ipcRenderer.invoke('cde:browser:state'),
  browserNewTab: (url) => ipcRenderer.invoke('cde:browser:new-tab', url),
  browserActivateTab: (tabId) => ipcRenderer.invoke('cde:browser:activate-tab', tabId),
  browserCloseTab: (tabId) => ipcRenderer.invoke('cde:browser:close-tab', tabId),
  browserNavigate: (input) => ipcRenderer.invoke('cde:browser:navigate', input),
  browserNavAction: (action) => ipcRenderer.invoke('cde:browser:nav-action', action),
  browserSetBounds: (payload) => ipcRenderer.invoke('cde:browser:bounds', payload),
  onBrowserUpdate: (listener) => subscribe('cde:browser:update', listener),
}));
