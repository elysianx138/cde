'use strict';

// Minimal, strictly scoped IPC preload for the trusted CDE kernel renderer only.
// Third-party platform publish windows NEVER load this preload.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cdeDesktop', Object.freeze({
  isDesktop: true,
  checkPlatforms: (platformIds) => ipcRenderer.invoke('cde:publish:check', platformIds),
  openPlatform: (platformId) => ipcRenderer.invoke('cde:publish:open', platformId),
  publishMany: (tasks) => ipcRenderer.invoke('cde:publish:run', tasks),
  cancelPublish: () => ipcRenderer.invoke('cde:publish:cancel'),
  onPublishProgress: (listener) => {
    if (typeof listener !== 'function') return () => {};
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on('cde:publish:progress', handler);
    return () => ipcRenderer.removeListener('cde:publish:progress', handler);
  },
}));
