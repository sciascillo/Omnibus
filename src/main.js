'use strict';
/* Omnibus core: one window, declarative modules (OmniAi, OmniChat,
   Omnibook), isolated persistent session per module+account.
   Core updates via electron-updater (sciascillo/Omnibus); module updates
   are verified declarative packages from each module repo's releases. */
const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, session, shell, webContents } = require('electron');
const { autoUpdater } = require('electron-updater');
const fs = require('fs');
const path = require('path');
const { ModuleManager, MODULE_SOURCES } = require('./core/modules');
const {
  buildIdentity, applyIdentityHeadersForUrl, userAgentForUrl,
  attachIdentitySwitching, isGoogleAuthCookie, cookieRemovalUrl
} = require('./core/identity');
const { mergeSubframePermissionsPolicy } = require('./core/passkey-guard');
const backup = require('./core/backup');

/* Host-targeted identity for guest panels/popups. Default: clean Chrome
   identity (no app/Electron UA tokens, coherent Sec-CH-UA hints) because
   WhatsApp Web blocks panels that identify as Electron. Exception:
   Google sign-in hosts (accounts.google.com / accounts.youtube.com /
   regional accounts.google.*) reject the clean Chrome claim and accept
   the original Electron user agent, so only they get it back, untouched.
   Capture that original UA before overriding the fallback. */
const electronUserAgent = app.userAgentFallback;
const identity = buildIdentity({
  chromeVersion: process.versions.chrome,
  platform: process.platform
});
const identities = { cleanUserAgent: identity.userAgent, electronUserAgent };
app.userAgentFallback = identity.userAgent;
const GUEST_PRELOAD = path.join(__dirname, 'guest-preload.js');

if (process.env.OMNIBUS_USER_DATA) app.setPath('userData', process.env.OMNIBUS_USER_DATA);
// Apply a staged backup restore before Chromium opens any storage.
try {
  const restored = backup.applyPendingRestore(app.getPath('userData'));
  if (restored) console.log(`Backup Omnibus ripristinato (creato il ${restored.createdAt || 'data ignota'}).`);
} catch (error) {
  console.error('Ripristino backup non riuscito:', error);
}
const UPDATES_DISABLED = process.env.OMNIBUS_DISABLE_UPDATES === '1';

const moduleManager = new ModuleManager({
  bundledDir: path.join(__dirname, '..', 'modules'),
  userModulesDir: path.join(app.getPath('userData'), 'modules'),
  coreVersion: app.getVersion()
});

// --- Settings (persisted in userData, owned by the core) ---
const settingsPath = path.join(app.getPath('userData'), 'settings.json');
function readSettings() {
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    return {
      autoModuleUpdates: parsed.autoModuleUpdates !== false,
      lastBackupAt: typeof parsed.lastBackupAt === 'string' ? parsed.lastBackupAt : null,
      // Partitions whose rejected-Google-sign-in cookies were already
      // cleared once (0.2.1 migration, see prepareSession).
      googleAuthResetPartitions: Array.isArray(parsed.googleAuthResetPartitions)
        ? [...new Set(parsed.googleAuthResetPartitions.filter(
            (p) => typeof p === 'string' && PARTITION_RE.test(p)))]
        : []
    };
  } catch {
    return { autoModuleUpdates: true, lastBackupAt: null, googleAuthResetPartitions: [] };
  }
}
function writeSettings(settings) {
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  const tmp = `${settingsPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2));
  fs.renameSync(tmp, settingsPath);
}

const isHttpUrl = (value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch { return false; }
};
const PARTITION_RE = /^persist:omnibus-(omniai|omnichat|omnibook)-[a-z0-9]{4,40}$/i;

// --- Downloads go straight to the OS Downloads folder ---
const downloadSessions = new Set();
function uniqueDownloadPath(filename) {
  const dir = app.getPath('downloads');
  const safe = path.basename(String(filename || 'download')).replace(/[<>:"/\\|?*]/g, '_') || 'download';
  const ext = path.extname(safe);
  const base = path.basename(safe, ext) || 'download';
  let candidate = path.join(dir, safe);
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${base} (${counter})${ext}`);
    counter += 1;
  }
  return candidate;
}
function sendToRenderer(channel, payload) {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send(channel, payload);
}
function setupDownloads(ses) {
  if (!ses || downloadSessions.has(ses)) return;
  downloadSessions.add(ses);
  ses.on('will-download', (_event, item) => {
    const savePath = uniqueDownloadPath(item.getFilename());
    item.setSavePath(savePath);
    sendToRenderer('download:status', { state: 'started', filename: path.basename(savePath) });
    item.once('done', (_e, state) => {
      sendToRenderer('download:status', {
        state,
        filename: path.basename(savePath),
        path: state === 'completed' ? savePath : null
      });
    });
  });
}
const ALLOWED_PERMISSIONS = ['media', 'notifications', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen'];
const preparedSessions = new Map(); // partition -> Promise<boolean>
/* One-time (0.2.1) removal of cookies left by a rejected Google sign-in
   attempt, so the account does not stay stuck on /v3/signin/rejected.
   Only cookies on Google sign-in hosts are removed; service sessions
   (ChatGPT, Gemini, WhatsApp, ...) and broader .google.com cookies stay.
   Serialized so concurrent account preparations cannot race settings. */
let googleAuthResetChain = Promise.resolve();
function resetGoogleAuthCookiesOnce(partition, ses) {
  googleAuthResetChain = googleAuthResetChain.then(async () => {
    const settings = readSettings();
    if (settings.googleAuthResetPartitions.includes(partition)) return;
    const cookies = await ses.cookies.get({});
    for (const cookie of cookies.filter(isGoogleAuthCookie)) {
      await ses.cookies.remove(cookieRemovalUrl(cookie), cookie.name);
    }
    settings.googleAuthResetPartitions.push(partition);
    writeSettings(settings);
  }).catch((error) => {
    // Not marked done: retried on next launch. Navigation still proceeds.
    console.error('Google sign-in cookie reset failed:', error);
  });
  return googleAuthResetChain;
}
function prepareSession(partition) {
  if (typeof partition !== 'string' || !PARTITION_RE.test(partition)) {
    return Promise.resolve(false);
  }
  if (preparedSessions.has(partition)) return preparedSessions.get(partition);
  const ses = session.fromPartition(partition);
  setupDownloads(ses);
  // Session default is the clean identity; Google sign-in hosts are
  // switched per request (headers) and per panel/popup (navigator UA).
  ses.setUserAgent(identity.userAgent);
  // Passkey guard in every frame of this account session (panels + OAuth
  // popups share it): blocks automatic conditional-mediation prompts.
  try {
    ses.registerPreloadScript({ type: 'frame', id: 'omnibus-passkey-guard', filePath: GUEST_PRELOAD });
  } catch (error) {
    console.error('Passkey guard registration failed:', error);
  }
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    // Host-targeted: Google sign-in hosts get the original Electron UA
    // with client hints untouched (also on the first request of an OAuth
    // server redirect); every other host gets the clean Chrome identity.
    callback({
      requestHeaders: applyIdentityHeadersForUrl(
        details.requestHeaders, details.url, identity, electronUserAgent)
    });
  });
  // WebAuthn off inside iframes (automatic passkey prompts from embedded
  // account frames); top-level explicit passkey clicks still work.
  ses.webRequest.onHeadersReceived((details, callback) => {
    if (details.resourceType !== 'subFrame') { callback({}); return; }
    const headers = { ...(details.responseHeaders || {}) };
    const existingKey = Object.keys(headers)
      .find((name) => name.toLowerCase() === 'permissions-policy');
    const existing = existingKey ? headers[existingKey].join(', ') : '';
    if (existingKey) delete headers[existingKey];
    headers['Permissions-Policy'] = [mergeSubframePermissionsPolicy(existing)];
    callback({ responseHeaders: headers });
  });
  ses.setPermissionRequestHandler((_c, permission, callback) => callback(ALLOWED_PERMISSIONS.includes(permission)));
  ses.setPermissionCheckHandler((_c, permission) => ALLOWED_PERMISSIONS.includes(permission));
  // Renderer awaits this before the panel's first navigation, so the
  // cookie reset lands before any new Google sign-in attempt.
  const ready = resetGoogleAuthCookiesOnce(partition, ses).then(() => true);
  preparedSessions.set(partition, ready);
  return ready;
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1600,
    height: 950,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#080e14',
    title: 'Omnibus',
    // Integrated title bar on Windows (drag region + search in the app
    // bar, native minimize/maximize/close via overlay). Other platforms
    // keep the native frame with the app bar below it.
    ...(process.platform === 'win32' ? {
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#0a0f18', symbolColor: '#dbe4f2', height: 42 }
    } : {}),
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true
    }
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  return win;
}

// --- Right-click menu in panels, incl. cross-module send-selection ---
const panelRegistry = new Map(); // webContentsId -> { label, moduleId, moduleName, slot }
ipcMain.on('panels:register', (_event, panels) => {
  panelRegistry.clear();
  for (const panel of panels || []) {
    if (panel && Number.isInteger(panel.webContentsId) && MODULE_SOURCES[panel.moduleId]) {
      panelRegistry.set(panel.webContentsId, {
        label: String(panel.label || 'Pannello').slice(0, 80),
        moduleId: panel.moduleId,
        moduleName: String(panel.moduleName || panel.moduleId).slice(0, 40),
        slot: Number.isInteger(panel.slot) ? panel.slot : 0
      });
    }
  }
});

function sendSelectionTo(targetId, panel, selection) {
  // Ask the renderer to surface the target module/panel first (cross-module),
  // then insert the text into its guest page.
  sendToRenderer('panels:activate', { moduleId: panel.moduleId, slot: panel.slot });
  setTimeout(() => {
    const target = webContents.fromId(targetId);
    if (!target || target.isDestroyed()) return;
    target.focus();
    target.insertText(selection);
  }, 400);
}

function showContextMenu(contents, params) {
  const selection = (params.selectionText || '').trim();
  const flags = params.editFlags || {};
  const template = [];
  if (params.isEditable) {
    template.push(
      { label: 'Taglia', role: 'cut', enabled: flags.canCut },
      { label: 'Copia', role: 'copy', enabled: flags.canCopy },
      { label: 'Incolla', role: 'paste', enabled: flags.canPaste },
      { label: 'Incolla come testo semplice', role: 'pasteAndMatchStyle', enabled: flags.canPaste },
      { type: 'separator' },
      { label: 'Seleziona tutto', role: 'selectAll' }
    );
  } else if (selection) {
    template.push({ label: 'Copia', role: 'copy' });
    const targets = [...panelRegistry.entries()].filter(([id]) => id !== contents.id);
    if (targets.length) {
      template.push({
        label: 'Invia selezione a pannello',
        submenu: targets.map(([id, panel]) => ({
          label: `${panel.moduleName} · ${panel.label}`,
          click: () => sendSelectionTo(id, panel, selection)
        }))
      });
    }
    template.push({ label: 'Seleziona tutto', role: 'selectAll' });
  }
  if (params.linkURL && isHttpUrl(params.linkURL)) {
    if (template.length) template.push({ type: 'separator' });
    template.push(
      { label: 'Apri link in questo pannello', click: () => contents.loadURL(params.linkURL) },
      { label: 'Apri link nel browser', click: () => shell.openExternal(params.linkURL) },
      { label: 'Copia indirizzo link', click: () => clipboard.writeText(params.linkURL) }
    );
  }
  if (params.mediaType === 'image' && params.srcURL && isHttpUrl(params.srcURL)) {
    if (template.length) template.push({ type: 'separator' });
    template.push(
      { label: 'Copia immagine', click: () => contents.copyImageAt(params.x, params.y) },
      { label: 'Copia indirizzo immagine', click: () => clipboard.writeText(params.srcURL) },
      { label: 'Salva immagine…', click: () => contents.downloadURL(params.srcURL) }
    );
  }
  if (contents.getType() === 'webview') {
    if (template.length) template.push({ type: 'separator' });
    template.push(
      { label: 'Indietro', enabled: contents.navigationHistory.canGoBack(), click: () => contents.navigationHistory.goBack() },
      { label: 'Avanti', enabled: contents.navigationHistory.canGoForward(), click: () => contents.navigationHistory.goForward() },
      { label: 'Ricarica pannello', click: () => contents.reload() }
    );
  }
  if (!template.length) return;
  Menu.buildFromTemplate(template).popup({ window: BrowserWindow.fromWebContents(contents) || undefined });
}

/* Login/OAuth popups share the account session, so the login lands in
   the right isolated profile. They get the same host-targeted identity
   switching as panels, including popups opened from popups. */
function openGuestPopup(url, ses) {
  const popup = new BrowserWindow({
    width: 560,
    height: 720,
    autoHideMenuBar: true,
    backgroundColor: '#080e14',
    webPreferences: {
      session: ses,
      preload: GUEST_PRELOAD,
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  popup.removeMenu();
  popup.webContents.setUserAgent(userAgentForUrl(url, identities));
  attachIdentitySwitching(popup.webContents, identities);
  popup.webContents.setWindowOpenHandler(({ url: nextUrl }) => {
    if (isHttpUrl(nextUrl)) openGuestPopup(nextUrl, ses);
    return { action: 'deny' };
  });
  popup.loadURL(url);
  return popup;
}

app.on('web-contents-created', (_event, contents) => {
  contents.on('context-menu', (_e, params) => showContextMenu(contents, params));
  // Harden every guest panel before it attaches/navigates: host-targeted
  // identity, passkey-guard preload, no Node in the guest, session
  // prepared in time for the very first request.
  contents.on('will-attach-webview', (_e, webPreferences, params) => {
    webPreferences.preload = GUEST_PRELOAD;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    if (params && typeof params.partition === 'string') prepareSession(params.partition);
    if (params) params.useragent = userAgentForUrl(params.src, identities);
  });
  if (contents.getType() !== 'webview') return;
  // navigator.userAgent follows the main-frame host: Electron UA on
  // Google sign-in pages, clean Chrome UA back on the service.
  attachIdentitySwitching(contents, identities);
  contents.setWindowOpenHandler(({ url }) => {
    if (isHttpUrl(url)) openGuestPopup(url, contents.session);
    return { action: 'deny' };
  });
});

// --- Core auto-update (sciascillo/Omnibus via electron-updater) ---
let coreUpdateStatus = 'Aggiornamenti del core attivi nella versione installata.';
function setCoreStatus(message) {
  coreUpdateStatus = message;
  sendToRenderer('core-update:status', message);
}
function setupAutoUpdate() {
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('checking-for-update', () => setCoreStatus('Controllo aggiornamenti del core…'));
  autoUpdater.on('update-available', (info) =>
    setCoreStatus(`Core ${info.version} disponibile, download in corso…`));
  autoUpdater.on('update-not-available', () =>
    setCoreStatus(`Omnibus ${app.getVersion()} è aggiornata.`));
  autoUpdater.on('download-progress', (p) =>
    setCoreStatus(`Download aggiornamento core: ${Math.round(p.percent)}%`));
  autoUpdater.on('error', (error) => {
    console.error('Core auto-update error:', error);
    setCoreStatus('Controllo aggiornamenti del core non riuscito.');
  });
  autoUpdater.on('update-downloaded', async (info) => {
    setCoreStatus(`Core ${info.version} pronto.`);
    const win = BrowserWindow.getAllWindows()[0];
    const { response } = await dialog.showMessageBox(win, {
      type: 'info',
      title: 'Aggiornamento Omnibus',
      message: `Omnibus ${info.version} è stata scaricata.`,
      detail: 'Vuoi riavviare ora per installarla? Altrimenti verrà installata alla prossima chiusura. Sessioni e moduli restano intatti.',
      buttons: ['Riavvia e aggiorna', 'Più tardi'],
      defaultId: 0,
      cancelId: 1
    });
    if (response === 0) autoUpdater.quitAndInstall();
  });
}
async function checkCoreUpdates() {
  if (UPDATES_DISABLED) { setCoreStatus('Controlli aggiornamento disattivati in questa sessione.'); return false; }
  if (!app.isPackaged) { setCoreStatus('Aggiornamenti del core attivi solo nella versione installata.'); return false; }
  try { await autoUpdater.checkForUpdates(); return true; }
  catch (error) {
    console.error('Core update check failed:', error);
    setCoreStatus('Controllo aggiornamenti del core non riuscito.');
    return false;
  }
}

// --- Module updates ---
let moduleCheckRunning = false;
async function checkModuleUpdates(onlyId) {
  if (UPDATES_DISABLED) {
    for (const id of Object.keys(MODULE_SOURCES)) {
      moduleManager.setStatus(id, 'idle', 'Controlli aggiornamento disattivati in questa sessione.');
    }
    sendToRenderer('modules:changed', moduleManager.loadModules());
    return moduleManager.status;
  }
  if (moduleCheckRunning) return moduleManager.status;
  moduleCheckRunning = true;
  try {
    if (onlyId && MODULE_SOURCES[onlyId]) await moduleManager.checkForUpdate(onlyId);
    else await moduleManager.checkAll();
  } finally {
    moduleCheckRunning = false;
  }
  // Reload definitions in the UI: sessions and open panels are untouched.
  sendToRenderer('modules:changed', moduleManager.loadModules());
  return moduleManager.status;
}

// --- IPC (minimal, validated) ---
ipcMain.handle('app:info', () => ({
  version: app.getVersion(),
  coreUpdateStatus,
  settings: readSettings()
}));
ipcMain.handle('modules:list', () => moduleManager.loadModules());
ipcMain.handle('modules:check', (_e, id) => checkModuleUpdates(typeof id === 'string' ? id : null));
ipcMain.handle('modules:rollback', (_e, id) => {
  if (!MODULE_SOURCES[id]) return null;
  const module = moduleManager.rollback(id);
  sendToRenderer('modules:changed', moduleManager.loadModules());
  return module;
});
ipcMain.handle('settings:set', (_e, patch) => {
  const settings = readSettings();
  if (patch && typeof patch.autoModuleUpdates === 'boolean') {
    settings.autoModuleUpdates = patch.autoModuleUpdates;
  }
  if (patch && typeof patch.lastBackupAt === 'string') {
    settings.lastBackupAt = patch.lastBackupAt;
  }
  writeSettings(settings);
  return settings;
});
ipcMain.handle('core-update:check', () => checkCoreUpdates());
ipcMain.handle('session:prepare', (_e, partition) => prepareSession(partition));
ipcMain.handle('session:clear', async (_e, partition) => {
  if (typeof partition !== 'string' || !PARTITION_RE.test(partition)) return false;
  const ses = session.fromPartition(partition);
  await ses.clearStorageData();
  await ses.clearCache();
  return true;
});
ipcMain.handle('shell:open-external', async (_e, url) => {
  if (!isHttpUrl(url)) return false;
  await shell.openExternal(url);
  return true;
});
ipcMain.handle('downloads:open-folder', async () => { await shell.openPath(app.getPath('downloads')); return true; });
ipcMain.handle('downloads:show-item', (_e, filePath) => {
  if (typeof filePath !== 'string') return false;
  const dir = app.getPath('downloads');
  if (!path.resolve(filePath).startsWith(path.resolve(dir) + path.sep)) return false;
  shell.showItemInFolder(filePath);
  return true;
});

// --- Backup export/import (accounts + login sessions in one zip) ---
async function flushAllSessions() {
  try { await session.defaultSession.flushStorageData(); } catch { /* best effort */ }
  for (const partition of preparedSessions.keys()) {
    try { await session.fromPartition(partition).flushStorageData(); } catch { /* best effort */ }
  }
}
ipcMain.handle('backup:export', async () => {
  const win = BrowserWindow.getAllWindows()[0];
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: 'Esporta backup Omnibus',
    defaultPath: path.join(app.getPath('documents'), backup.backupFileName()),
    filters: [{ name: 'Backup Omnibus (zip)', extensions: ['zip'] }]
  });
  if (canceled || !filePath) return { ok: false, canceled: true };
  try {
    await flushAllSessions();
    const { buffer, manifest } = backup.createBackup({
      userDataDir: app.getPath('userData'),
      appVersion: app.getVersion()
    });
    fs.writeFileSync(filePath, buffer);
    const settings = readSettings();
    settings.lastBackupAt = new Date().toISOString();
    writeSettings(settings);
    return { ok: true, path: filePath, bytes: buffer.length, fileCount: manifest.fileCount, lastBackupAt: settings.lastBackupAt };
  } catch (error) {
    console.error('Backup export failed:', error);
    return { ok: false, error: error.message };
  }
});
ipcMain.handle('backup:import', async () => {
  const win = BrowserWindow.getAllWindows()[0];
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Importa backup Omnibus',
    properties: ['openFile'],
    filters: [{ name: 'Backup Omnibus (zip)', extensions: ['zip'] }]
  });
  if (canceled || !filePaths.length) return { ok: false, canceled: true };
  try {
    const stat = fs.statSync(filePaths[0]);
    if (stat.size > backup.LIMITS.maxTotalBytes) {
      return { ok: false, error: 'File di backup troppo grande.' };
    }
    const buffer = fs.readFileSync(filePaths[0]);
    const { manifest } = backup.validateBackup(buffer);
    const created = manifest.createdAt
      ? new Date(manifest.createdAt).toLocaleString('it-IT')
      : 'data ignota';
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      title: 'Importa backup Omnibus',
      message: 'Sostituire account e sessioni attuali con quelle del backup?',
      detail: `Backup del ${created} (Omnibus ${manifest.appVersion || '?'}, ` +
        `${manifest.fileCount || '?'} file). Account, configurazione e sessioni di login ` +
        'correnti verranno sostituiti e Omnibus si riavvierà. Prima del ripristino ' +
        'verrà salvata una copia di sicurezza automatica dei dati attuali.',
      buttons: ['Annulla', 'Importa e riavvia'],
      defaultId: 0,
      cancelId: 0
    });
    if (response !== 1) return { ok: false, canceled: true };
    // Automatic safety copy of current data, next to the userData folder.
    await flushAllSessions();
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    const safetyPath = path.join(path.dirname(app.getPath('userData')),
      `Omnibus-backup-sicurezza-${stamp}.zip`);
    const safety = backup.createBackup({
      userDataDir: app.getPath('userData'),
      appVersion: app.getVersion()
    });
    fs.writeFileSync(safetyPath, safety.buffer);
    backup.stageRestore(buffer, app.getPath('userData'));
    await dialog.showMessageBox(win, {
      type: 'info',
      title: 'Backup importato',
      message: 'Omnibus si riavvia per completare il ripristino.',
      detail: `Copia di sicurezza dei dati precedenti: ${safetyPath}`,
      buttons: ['Riavvia ora']
    });
    app.relaunch();
    app.exit(0);
    return { ok: true, safetyPath };
  } catch (error) {
    console.error('Backup import failed:', error);
    return { ok: false, error: error.message };
  }
});

// --- Screenshot capture hook (local diagnostics / README screenshots) ---
async function maybeCapture(win) {
  const capturePath = process.env.OMNIBUS_CAPTURE_PATH;
  if (!capturePath) return;
  const view = process.env.OMNIBUS_CAPTURE_VIEW || 'workspace';
  await new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
  await new Promise((r) => setTimeout(r, 1200));
  const captureSeed = process.env.OMNIBUS_CAPTURE_SEED;
  if (captureSeed && captureSeed !== 'empty-panels') {
    // Deterministic feature screenshots: real UI, generic accounts with
    // blank panels (no service pages, no personal data).
    await win.webContents.executeJavaScript(`(() => {
      const seed = ${JSON.stringify('__SEED__')};
      const raw = localStorage.getItem('omnibus-state-v1');
      if (raw) {
        const state = JSON.parse(raw);
        for (const entry of Object.values(state.modules)) {
          for (const account of entry.accounts) account.url = 'about:blank';
        }
        if (seed === 'omnichat' || seed === 'omnibook') {
          state.activeModule = seed;
          const entry = state.modules[seed];
          entry.layout = 2;
          entry.splits = { 2: { col: 0.5 }, 4: { col: 0.5, row: 0.5 } };
          entry.slots = entry.accounts.slice(0, 2).map((a) => a.id);
          entry.activeSlot = 0;
        }
        if (seed === 'omniai') {
          state.activeModule = 'omniai';
          const entry = state.modules.omniai;
          entry.layout = 2;
          entry.splits = { 2: { col: 0.5 }, 4: { col: 0.5, row: 0.5 } };
          entry.slots = [entry.accounts[0].id, entry.accounts[2].id, null, null];
          entry.activeSlot = 0;
        }
        if (seed === 'omnichat4') {
          state.activeModule = 'omnichat';
          const entry = state.modules.omnichat;
          const extra = [
            { id: 'seedtg2', service: 'telegram', label: 'Telegram — Account 2', url: 'about:blank', color: '#fb923c' },
            { id: 'seedwa2', service: 'whatsapp', label: 'WhatsApp — Account 2', url: 'about:blank', color: '#a78bfa' }
          ];
          for (const account of extra) {
            if (!entry.accounts.some((a) => a.id === account.id)) entry.accounts.push(account);
          }
          entry.layout = 4;
          entry.splits = { 2: { col: 0.5 }, 4: { col: 0.58, row: 0.45 } };
          entry.slots = [entry.accounts[0].id, entry.accounts[1].id, 'seedtg2', 'seedwa2'];
          entry.activeSlot = 0;
        }
        if (seed === 'colored') {
          state.activeModule = 'omniai';
          const entry = state.modules.omniai;
          entry.layout = 4;
          entry.splits = { 2: { col: 0.5 }, 4: { col: 0.62, row: 0.42 } };
          entry.slots = entry.accounts.slice(0, 4).map((a) => a.id);
          entry.activeSlot = 0;
        }
        localStorage.setItem('omnibus-state-v1', JSON.stringify(state));
      }
      location.reload();
      return true;
    })()`.replace('__SEED__', captureSeed));
    await new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
    await new Promise((r) => setTimeout(r, 1500));
  }
  if (captureSeed === 'empty-panels') {
    // Deterministic README screenshot: real UI, generic default accounts,
    // no service login pages. Only active with the capture env vars set.
    await win.webContents.executeJavaScript(`(() => {
      const raw = localStorage.getItem('omnibus-state-v1');
      if (raw) {
        const state = JSON.parse(raw);
        state.activeModule = 'omniai';
        if (state.modules.omniai) {
          state.modules.omniai.layout = 2;
          state.modules.omniai.slots = [null, null, null, null];
          state.modules.omniai.activeSlot = 0;
        }
        localStorage.setItem('omnibus-state-v1', JSON.stringify(state));
      }
      location.reload();
      return true;
    })()`);
    await new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
    await new Promise((r) => setTimeout(r, 1200));
  }
  if (view === 'modules') {
    await win.webContents.executeJavaScript(
      "document.getElementById('rail-modules').click(); true");
    await new Promise((r) => setTimeout(r, 600));
    if (process.env.OMNIBUS_CAPTURE_SCROLL === 'backup') {
      await win.webContents.executeJavaScript(
        "document.getElementById('backup-card').scrollIntoView(); true");
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  if (process.env.OMNIBUS_CAPTURE_DRAG === '1') {
    const result = await win.webContents.executeJavaScript(`(() => {
      const divider = document.querySelector('.divider-col');
      const matrix = document.getElementById('matrix');
      const rect = matrix.getBoundingClientRect();
      const startX = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      divider.dispatchEvent(new PointerEvent('pointerdown', { clientX: startX, clientY: y, bubbles: true }));
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: startX + 240, clientY: y, bubbles: true }));
      window.dispatchEvent(new PointerEvent('pointerup', { clientX: startX + 240, clientY: y, bubbles: true }));
      const state = JSON.parse(localStorage.getItem('omnibus-state-v1'));
      return { splits: state.modules[state.activeModule].splits,
               template: matrix.style.gridTemplateColumns };
    })()`);
    console.log(`Drag test: ${JSON.stringify(result)}`);
    await new Promise((r) => setTimeout(r, 400));
  }
  const image = await win.webContents.capturePage();
  fs.writeFileSync(capturePath, image.toPNG());
  console.log(`Screenshot salvato: ${capturePath}`);
  app.quit();
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
  app.whenReady().then(() => {
    setupDownloads(session.defaultSession);
    setupAutoUpdate();
    const win = createWindow();
    maybeCapture(win).catch((error) => { console.error('Capture failed:', error); app.quit(); });
    if (!UPDATES_DISABLED) {
      setTimeout(checkCoreUpdates, 4000);
      setTimeout(() => { if (readSettings().autoModuleUpdates) checkModuleUpdates(); }, 8000);
      setInterval(checkCoreUpdates, 6 * 60 * 60 * 1000);
      setInterval(() => { if (readSettings().autoModuleUpdates) checkModuleUpdates(); }, 6 * 60 * 60 * 1000);
    }
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
