'use strict';
/* Omnibus backup: one zip with accounts/config (Local Storage), login
   sessions (Partitions + IndexedDB + Network cookies), downloaded
   modules, settings.json and Local State (cookie decryption key on the
   same PC/Windows user). Regenerable caches and lock/crash files are
   excluded. The zip contains live login sessions: treat it like a
   password. Restore is staged and applied at next startup, before any
   storage is opened, after an automatic safety copy of current data. */
const fs = require('fs');
const path = require('path');
const { createZip, readZip } = require('./zip');

const MANIFEST_NAME = 'omnibus-backup.json';
const PENDING_DIR = '.omnibus-restore-pending';
const BACKUP_FORMAT = 1;

/* Directory names excluded at any depth: regenerable Chromium caches. */
const EXCLUDED_DIRS = new Set([
  'Cache', 'Code Cache', 'GPUCache', 'DawnCache', 'DawnGraphiteCache',
  'DawnWebGPUCache', 'ShaderCache', 'GrShaderCache', 'blob_storage',
  'CacheStorage', 'ScriptCache', 'Crashpad', 'logs'
]);
/* Files excluded anywhere: locks, sockets, temp and crash leftovers. */
const EXCLUDED_FILES = new Set([
  'lockfile', 'SingletonLock', 'SingletonCookie', 'SingletonSocket',
  'DevToolsActivePort', '.DS_Store', 'Thumbs.db'
]);
const isExcludedFile = (name) =>
  EXCLUDED_FILES.has(name) || name.endsWith('.tmp') || name.endsWith('-journal.tmp');

const LIMITS = {
  maxEntries: 50000,
  maxEntryBytes: 1024 * 1024 * 1024, // 1 GB single file
  maxTotalBytes: 3.5 * 1024 * 1024 * 1024, // zip32 ceiling guard
  maxNameLength: 512
};

function collectFiles(rootDir) {
  const files = [];
  let totalBytes = 0;
  const walk = (dir, rel) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch { return; }
    for (const entry of entries) {
      const entryRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entryRel === PENDING_DIR || entryRel.startsWith(`${PENDING_DIR}/`)) continue;
      if (entry.isSymbolicLink()) continue; // never follow links
      if (entry.isDirectory()) {
        if (!EXCLUDED_DIRS.has(entry.name)) walk(path.join(dir, entry.name), entryRel);
      } else if (entry.isFile() && !isExcludedFile(entry.name)) {
        const size = fs.statSync(path.join(dir, entry.name)).size;
        files.push({ rel: entryRel, size });
        totalBytes += size;
      }
    }
  };
  walk(rootDir, '');
  return { files, totalBytes };
}

/* Creates the backup zip buffer from a userData directory. */
function createBackup({ userDataDir, appVersion, now }) {
  if (!fs.existsSync(userDataDir)) throw new Error('Cartella dati Omnibus non trovata.');
  const { files, totalBytes } = collectFiles(userDataDir);
  if (!files.length) throw new Error('Nessun dato Omnibus da esportare.');
  if (files.length > LIMITS.maxEntries) throw new Error('Troppi file nei dati Omnibus per un backup.');
  if (totalBytes > LIMITS.maxTotalBytes) {
    throw new Error('Dati Omnibus troppo grandi per un backup zip (oltre 3,5 GB).');
  }
  const manifest = {
    app: 'Omnibus',
    kind: 'omnibus-backup',
    format: BACKUP_FORMAT,
    appVersion: appVersion || '',
    createdAt: (now || new Date()).toISOString(),
    fileCount: files.length,
    totalBytes,
    includes: 'account e configurazione, sessioni di login, moduli scaricati, impostazioni',
    excludes: 'cache rigenerabili, file di lock e crash'
  };
  const entries = [{ name: MANIFEST_NAME, data: Buffer.from(JSON.stringify(manifest, null, 2) + '\n') }];
  for (const file of files) {
    // A file locked/vanishing mid-export (LevelDB compaction) must not
    // abort the whole backup; skip it and count it in the manifest.
    try {
      entries.push({ name: file.rel, data: fs.readFileSync(path.join(userDataDir, file.rel)) });
    } catch { manifest.skippedFiles = (manifest.skippedFiles || 0) + 1; }
  }
  entries[0].data = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  return { buffer: createZip(entries, { level: 6 }), manifest };
}

/* Validates a backup zip buffer. Returns { manifest, entries }.
   Throws with an Italian, user-facing message on any problem. */
function validateBackup(buffer) {
  const entries = readZip(buffer, LIMITS);
  const seen = new Set();
  for (const entry of entries) {
    if (seen.has(entry.name)) throw new Error(`Backup non valido: voce duplicata ${entry.name}`);
    seen.add(entry.name);
    if (entry.name === PENDING_DIR || entry.name.startsWith(`${PENDING_DIR}/`)) {
      throw new Error('Backup non valido: contiene file riservati di Omnibus.');
    }
  }
  const manifestEntry = entries.find((e) => e.name === MANIFEST_NAME);
  if (!manifestEntry) {
    throw new Error('Questo zip non è un backup Omnibus (manifesto assente).');
  }
  let manifest;
  try { manifest = JSON.parse(manifestEntry.data.toString('utf8')); }
  catch { throw new Error('Backup Omnibus non valido: manifesto illeggibile.'); }
  if (!manifest || manifest.app !== 'Omnibus' || manifest.kind !== 'omnibus-backup' ||
      manifest.format !== BACKUP_FORMAT) {
    throw new Error('Questo zip non è un backup Omnibus compatibile.');
  }
  const dataEntries = entries.filter((e) => e.name !== MANIFEST_NAME);
  if (!dataEntries.length) throw new Error('Backup Omnibus vuoto: nessun dato da ripristinare.');
  return { manifest, entries: dataEntries };
}

/* Stages a validated backup inside userData; applied on next startup by
   applyPendingRestore() before Chromium opens any storage. */
function stageRestore(buffer, userDataDir) {
  const { manifest, entries } = validateBackup(buffer);
  const pendingDir = path.join(userDataDir, PENDING_DIR);
  fs.rmSync(pendingDir, { recursive: true, force: true });
  const root = path.resolve(pendingDir);
  for (const entry of entries) {
    const target = path.resolve(root, entry.name);
    if (!target.startsWith(root + path.sep)) {
      fs.rmSync(pendingDir, { recursive: true, force: true });
      throw new Error(`Backup non valido: percorso rifiutato ${entry.name}`);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, entry.data);
  }
  fs.writeFileSync(path.join(pendingDir, MANIFEST_NAME),
    JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

/* Applies a staged restore, if present: full replacement of userData
   contents (caches included, they regenerate) with the backup tree.
   Returns the manifest, or null when nothing was staged. Call this
   before creating windows/sessions. */
function applyPendingRestore(userDataDir) {
  const pendingDir = path.join(userDataDir, PENDING_DIR);
  const marker = path.join(pendingDir, MANIFEST_NAME);
  if (!fs.existsSync(marker)) return null;
  let manifest = null;
  try { manifest = JSON.parse(fs.readFileSync(marker, 'utf8')); } catch { /* keep going */ }
  const staged = fs.readdirSync(pendingDir).filter((name) => name !== MANIFEST_NAME);
  // Remove everything currently in userData except the staged tree.
  for (const name of fs.readdirSync(userDataDir)) {
    if (name === PENDING_DIR) continue;
    fs.rmSync(path.join(userDataDir, name), { recursive: true, force: true });
  }
  for (const name of staged) {
    fs.renameSync(path.join(pendingDir, name), path.join(userDataDir, name));
  }
  fs.rmSync(pendingDir, { recursive: true, force: true });
  return manifest || { app: 'Omnibus', kind: 'omnibus-backup' };
}

function backupFileName(now) {
  const date = (now || new Date()).toISOString().slice(0, 10);
  return `omnibus-backup-${date}.zip`;
}

module.exports = {
  MANIFEST_NAME, PENDING_DIR, LIMITS, EXCLUDED_DIRS,
  createBackup, validateBackup, stageRestore, applyPendingRestore, backupFileName
};
