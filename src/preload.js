'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('omnibus', {
  getInfo: () => ipcRenderer.invoke('app:info'),
  listModules: () => ipcRenderer.invoke('modules:list'),
  checkModuleUpdates: (id) => ipcRenderer.invoke('modules:check', id || null),
  rollbackModule: (id) => ipcRenderer.invoke('modules:rollback', id),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  checkCoreUpdates: () => ipcRenderer.invoke('core-update:check'),
  exportBackup: () => ipcRenderer.invoke('backup:export'),
  importBackup: () => ipcRenderer.invoke('backup:import'),
  prepareSession: (partition) => ipcRenderer.invoke('session:prepare', partition),
  clearSession: (partition) => ipcRenderer.invoke('session:clear', partition),
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),
  registerPanels: (panels) => ipcRenderer.send('panels:register', panels),
  openDownloads: () => ipcRenderer.invoke('downloads:open-folder'),
  showDownload: (filePath) => ipcRenderer.invoke('downloads:show-item', filePath),
  onDownloadStatus: (cb) => ipcRenderer.on('download:status', (_e, payload) => cb(payload)),
  onCoreUpdateStatus: (cb) => ipcRenderer.on('core-update:status', (_e, message) => cb(message)),
  onModulesChanged: (cb) => ipcRenderer.on('modules:changed', (_e, modules) => cb(modules)),
  onActivatePanel: (cb) => ipcRenderer.on('panels:activate', (_e, target) => cb(target))
});
