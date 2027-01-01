'use strict';
/* Backup roundtrip/validation + casella colour/split state helpers. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const backup = require('../src/core/backup');
const { createZip } = require('../src/core/zip');
const UiState = require('../src/core/ui-state');

function fakeUserData() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omnibus-backup-'));
  const write = (rel, content) => {
    const target = path.join(root, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  };
  write('Local Storage/leveldb/000003.log', 'account-config');
  write('Partitions/persist_omnibus-omnichat-abc/Local Storage/leveldb/000003.log', 'telegram-session');
  write('Partitions/persist_omnibus-omnichat-abc/Network/Cookies', 'cookies');
  write('Partitions/persist_omnibus-omnichat-abc/Cache/data_0', 'cache-junk');
  write('Partitions/persist_omnibus-omnichat-abc/Code Cache/js/index', 'code-cache');
  write('GPUCache/data_0', 'gpu');
  write('blob_storage/uuid/blob', 'blob');
  write('modules/omnichat/0.1.4/module.json', '{"id":"omnichat"}');
  write('settings.json', '{"autoModuleUpdates":true}');
  write('Local State', '{"os_crypt":{}}');
  write('lockfile', 'lock');
  write('SingletonLock', 'lock');
  return root;
}

test('backup export includes sessions/config, excludes caches and locks', () => {
  const dir = fakeUserData();
  const { buffer, manifest } = backup.createBackup({ userDataDir: dir, appVersion: '0.1.2' });
  assert.strictEqual(manifest.kind, 'omnibus-backup');
  assert.strictEqual(manifest.appVersion, '0.1.2');
  const { entries } = backup.validateBackup(buffer);
  const names = entries.map((e) => e.name);
  assert.ok(names.includes('Local Storage/leveldb/000003.log'));
  assert.ok(names.includes('Partitions/persist_omnibus-omnichat-abc/Network/Cookies'));
  assert.ok(names.includes('modules/omnichat/0.1.4/module.json'));
  assert.ok(names.includes('settings.json'));
  assert.ok(names.includes('Local State'));
  assert.ok(!names.some((n) => n.includes('Cache')), `cache leaked: ${names}`);
  assert.ok(!names.some((n) => n.includes('blob_storage')));
  assert.ok(!names.includes('lockfile'));
  assert.ok(!names.includes('SingletonLock'));
});

test('backup roundtrip: stage + apply replaces userData', () => {
  const source = fakeUserData();
  const { buffer } = backup.createBackup({ userDataDir: source, appVersion: '0.1.2' });
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'omnibus-restore-'));
  fs.writeFileSync(path.join(target, 'settings.json'), '{"old":true}');
  fs.mkdirSync(path.join(target, 'Partitions/old-account'), { recursive: true });
  fs.writeFileSync(path.join(target, 'Partitions/old-account/Cookies'), 'old');
  const manifest = backup.stageRestore(buffer, target);
  assert.strictEqual(manifest.appVersion, '0.1.2');
  const applied = backup.applyPendingRestore(target);
  assert.ok(applied);
  assert.strictEqual(
    fs.readFileSync(path.join(target, 'Partitions/persist_omnibus-omnichat-abc/Network/Cookies'), 'utf8'),
    'cookies');
  assert.strictEqual(fs.readFileSync(path.join(target, 'settings.json'), 'utf8'),
    '{"autoModuleUpdates":true}');
  assert.ok(!fs.existsSync(path.join(target, 'Partitions/old-account')));
  assert.ok(!fs.existsSync(path.join(target, backup.PENDING_DIR)));
  assert.strictEqual(backup.applyPendingRestore(target), null);
});

test('backup validation rejects foreign, traversal and duplicate zips', () => {
  const foreign = createZip([{ name: 'hello.txt', data: Buffer.from('ciao') }]);
  assert.throws(() => backup.validateBackup(foreign), /non è un backup Omnibus/);
  const manifest = Buffer.from(JSON.stringify({
    app: 'Omnibus', kind: 'omnibus-backup', format: 1
  }));
  const traversal = createZip([
    { name: backup.MANIFEST_NAME, data: manifest },
    { name: '../evil.txt', data: Buffer.from('x') }
  ]);
  assert.throws(() => backup.validateBackup(traversal));
  const duplicate = createZip([
    { name: backup.MANIFEST_NAME, data: manifest },
    { name: 'settings.json', data: Buffer.from('{}') },
    { name: 'settings.json', data: Buffer.from('{}') }
  ]);
  assert.throws(() => backup.validateBackup(duplicate), /duplicata/);
  const empty = createZip([{ name: backup.MANIFEST_NAME, data: manifest }]);
  assert.throws(() => backup.validateBackup(empty), /vuoto/);
  assert.throws(() => backup.validateBackup(Buffer.from('not a zip')));
});

test('backup file name is dated', () => {
  assert.strictEqual(
    backup.backupFileName(new Date('2027-01-01T12:00:00Z')),
    'omnibus-backup-2027-01-01.zip');
});

test('casella colour normalization', () => {
  assert.strictEqual(UiState.normalizeColor('#25D366'), '#25d366');
  assert.strictEqual(UiState.normalizeColor(null), null);
  assert.strictEqual(UiState.normalizeColor('red'), null);
  assert.strictEqual(UiState.normalizeColor('#fff'), null);
});

test('split proportions clamp, sanitize and pointer math', () => {
  assert.strictEqual(UiState.clampSplit(0.5), 0.5);
  assert.strictEqual(UiState.clampSplit(0.01), 0.2);
  assert.strictEqual(UiState.clampSplit(0.99), 0.8);
  assert.strictEqual(UiState.clampSplit('x'), 0.5);
  assert.deepStrictEqual(UiState.sanitizeSplits(null), UiState.defaultSplits());
  assert.deepStrictEqual(
    UiState.sanitizeSplits({ 2: { col: 0.7 }, 4: { col: 2, row: 0.3 } }),
    { 2: { col: 0.7 }, 4: { col: 0.8, row: 0.3 } });
  assert.strictEqual(UiState.splitFromPointer(500, 1000, 220), 0.5);
  assert.strictEqual(UiState.splitFromPointer(0, 1000, 220), 0.22);
  assert.strictEqual(UiState.splitFromPointer(1000, 1000, 220), 0.78);
});
