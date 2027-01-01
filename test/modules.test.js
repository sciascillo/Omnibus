'use strict';
/* Unit tests for Omnibus module logic with real (fake-content) packages.
   Run: npm test */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  ModuleManager, compareVersions, validateModuleDefinition,
  validateUpdateManifest, sha256Hex
} = require('../src/core/modules');
const { createZip, readZip } = require('../src/core/zip');
const { packModule } = require('../scripts/pack-module');

function moduleDef(id, version, extra) {
  return {
    id, name: `Modulo ${id}`, version, minCoreVersion: '0.1.0',
    railLabel: id, glyph: '◆', accent: '#22d3ee', description: 'test',
    features: { broadcast: id === 'omniai' },
    services: [{ id: 'svc', name: 'Servizio', url: 'https://example.com/', color: '#22d3ee', glyph: 'S' }],
    ...(extra || {})
  };
}

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omnibus-test-'));
  const bundledDir = path.join(root, 'bundled');
  const userModulesDir = path.join(root, 'user-modules');
  for (const id of ['omniai', 'omnichat', 'omnibook']) {
    fs.mkdirSync(path.join(bundledDir, id), { recursive: true });
    fs.writeFileSync(path.join(bundledDir, id, 'module.json'),
      JSON.stringify(moduleDef(id, '1.0.0'), null, 2));
  }
  const manager = new ModuleManager({ bundledDir, userModulesDir, coreVersion: '0.1.0' });
  return { root, bundledDir, userModulesDir, manager };
}

function buildPackage(root, def) {
  const dir = path.join(root, `src-${def.id}-${def.version}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'module.json'), JSON.stringify(def, null, 2));
  const out = path.join(root, `out-${def.id}-${def.version}`);
  const { manifest } = packModule({ moduleDir: dir, outDir: out, notes: 'test' });
  const zip = fs.readFileSync(path.join(out, manifest.asset));
  return { manifest, zip };
}

test('compareVersions', () => {
  assert.strictEqual(compareVersions('1.0.0', '1.0.0'), 0);
  assert.strictEqual(compareVersions('1.2.0', '1.10.0'), -1);
  assert.strictEqual(compareVersions('2.0.0', '1.9.9'), 1);
  assert.strictEqual(compareVersions('0.5.0', '0.5.1'), -1);
});

test('validateModuleDefinition rejects bad data', () => {
  assert.throws(() => validateModuleDefinition(moduleDef('omniai', 'x')));
  assert.throws(() => validateModuleDefinition(
    moduleDef('omniai', '1.0.0', { services: [{ id: 'a', name: 'A', url: 'http://example.com', color: '#ffffff' }] })));
  assert.throws(() => validateModuleDefinition(moduleDef('omniai', '1.0.0'), 'omnichat'));
  assert.throws(() => validateModuleDefinition(moduleDef('omniai', '1.0.0', {
    services: [{ id: 'a', name: 'A', url: 'https://example.com', color: 'red' }]
  })));
});

test('validateUpdateManifest rejects bad data', () => {
  const good = {
    id: 'omniai', version: '1.1.0', minCoreVersion: '0.1.0',
    asset: 'omnibus-module-omniai-1.1.0.zip', sha256: 'a'.repeat(64)
  };
  assert.strictEqual(validateUpdateManifest(good, 'omniai').version, '1.1.0');
  assert.throws(() => validateUpdateManifest({ ...good, sha256: 'xyz' }, 'omniai'));
  assert.throws(() => validateUpdateManifest({ ...good, asset: 'evil.zip' }, 'omniai'));
  assert.throws(() => validateUpdateManifest(good, 'omnichat'));
});

test('bundled modules load offline', () => {
  const { manager } = setup();
  const modules = manager.loadModules();
  assert.strictEqual(modules.length, 3);
  assert.ok(modules.every((m) => m.source === 'bundled' && m.version === '1.0.0'));
});

test('install a real module update, then roll back', () => {
  const { root, manager } = setup();
  const { manifest, zip } = buildPackage(root, moduleDef('omniai', '1.1.0'));
  const installed = manager.installPackage('omniai', manifest, zip);
  assert.strictEqual(installed.version, '1.1.0');
  assert.strictEqual(installed.source, 'installed');
  assert.strictEqual(manager.loadModules().find((m) => m.id === 'omniai').version, '1.1.0');
  const rolled = manager.rollback('omniai');
  assert.strictEqual(rolled.version, '1.0.0');
  assert.strictEqual(rolled.source, 'bundled');
});

test('hash mismatch is refused and active version untouched', () => {
  const { root, manager } = setup();
  const { manifest, zip } = buildPackage(root, moduleDef('omnichat', '1.1.0'));
  const tampered = Buffer.from(zip);
  tampered[tampered.length - 30] ^= 0xff;
  assert.throws(() => manager.installPackage('omnichat', manifest, tampered), /sha256/);
  assert.strictEqual(manager.loadModules().find((m) => m.id === 'omnichat').version, '1.0.0');
});

test('invalid module package is refused (rollback semantics)', () => {
  const { root, manager } = setup();
  const good = buildPackage(root, moduleDef('omnibook', '1.1.0'));
  manager.installPackage('omnibook', good.manifest, good.zip);
  // Package whose module.json is invalid (http service), hash correct.
  const badDef = moduleDef('omnibook', '1.2.0', {
    services: [{ id: 'a', name: 'A', url: 'http://example.com', color: '#ffffff' }]
  });
  const zip = createZip([{ name: 'module.json', data: Buffer.from(JSON.stringify(badDef)) }]);
  const manifest = {
    id: 'omnibook', version: '1.2.0', minCoreVersion: '0.1.0',
    asset: 'omnibus-module-omnibook-1.2.0.zip', sha256: sha256Hex(zip)
  };
  assert.throws(() => manager.installPackage('omnibook', manifest, zip));
  const active = manager.loadModules().find((m) => m.id === 'omnibook');
  assert.strictEqual(active.version, '1.1.0');
  assert.strictEqual(active.source, 'installed');
  void root;
});

test('path traversal in zip is refused, nothing written outside', () => {
  const { root, manager, userModulesDir } = setup();
  const zip = createZip([
    { name: 'module.json', data: Buffer.from(JSON.stringify(moduleDef('omniai', '1.1.0'))) },
    { name: '../evil.txt', data: Buffer.from('pwned') }
  ]);
  const manifest = {
    id: 'omniai', version: '1.1.0', minCoreVersion: '0.1.0',
    asset: 'omnibus-module-omniai-1.1.0.zip', sha256: sha256Hex(zip)
  };
  assert.throws(() => manager.installPackage('omniai', manifest, zip), /traversal/i);
  assert.ok(!fs.existsSync(path.join(root, 'evil.txt')));
  assert.ok(!fs.existsSync(path.join(userModulesDir, 'evil.txt')));
  assert.throws(() => readZip(createZip([{ name: '/abs.txt', data: Buffer.from('x') }])));
  assert.throws(() => readZip(createZip([{ name: 'a/../../b.txt', data: Buffer.from('x') }])));
});

test('disallowed files in package are refused', () => {
  const { manager } = setup();
  const zip = createZip([
    { name: 'module.json', data: Buffer.from(JSON.stringify(moduleDef('omniai', '1.1.0'))) },
    { name: 'payload.js', data: Buffer.from('process.exit()') }
  ]);
  const manifest = {
    id: 'omniai', version: '1.1.0', minCoreVersion: '0.1.0',
    asset: 'omnibus-module-omniai-1.1.0.zip', sha256: sha256Hex(zip)
  };
  assert.throws(() => manager.installPackage('omniai', manifest, zip), /non consentito/);
});

test('minCoreVersion incompatibility is refused', () => {
  const { root, manager } = setup();
  const def = moduleDef('omniai', '1.1.0', { minCoreVersion: '9.0.0' });
  const { manifest, zip } = buildPackage(root, def);
  assert.throws(() => manager.installPackage('omniai', manifest, zip), /richiede Omnibus 9\.0\.0/);
  assert.strictEqual(manager.loadModules().find((m) => m.id === 'omniai').version, '1.0.0');
});

test('corrupt installed update rolls back automatically on load', () => {
  const { root, manager, userModulesDir } = setup();
  const v11 = buildPackage(root, moduleDef('omniai', '1.1.0'));
  manager.installPackage('omniai', v11.manifest, v11.zip);
  const v12 = buildPackage(root, moduleDef('omniai', '1.2.0'));
  manager.installPackage('omniai', v12.manifest, v12.zip);
  assert.strictEqual(manager.loadModules().find((m) => m.id === 'omniai').version, '1.2.0');
  // Corrupt the active installed module on disk.
  fs.writeFileSync(path.join(userModulesDir, 'omniai', '1.2.0', 'module.json'), '{broken');
  const active = manager.loadModules().find((m) => m.id === 'omniai');
  assert.strictEqual(active.version, '1.1.0');
  assert.strictEqual(active.source, 'installed');
  assert.strictEqual(manager.status.omniai.state, 'rolled-back');
});

test('checkForUpdate: no module package in releases -> honest none', async () => {
  const { bundledDir, userModulesDir } = setup();
  const fetchImpl = async () => ({
    ok: true, status: 200,
    json: async () => [{ assets: [{ name: 'OmniAi-Setup-0.5.0.exe', browser_download_url: 'https://github.com/sciascillo/OmniAi/releases/download/v0.5.0/OmniAi-Setup-0.5.0.exe' }] }]
  });
  const manager = new ModuleManager({ bundledDir, userModulesDir, coreVersion: '0.1.0', fetchImpl });
  const status = await manager.checkForUpdate('omniai');
  assert.strictEqual(status.state, 'none');
  assert.match(status.message, /Nessun aggiornamento modulo/);
});

test('checkForUpdate: full flow downloads, verifies and installs', async () => {
  const { root, bundledDir, userModulesDir } = setup();
  const { manifest, zip } = buildPackage(root, moduleDef('omnichat', '1.1.0'));
  const base = 'https://github.com/sciascillo/OmniChat/releases/download/v1.1.0/';
  const fetchImpl = async (url) => {
    if (url.includes('api.github.com')) {
      return {
        ok: true, status: 200,
        json: async () => [{
          assets: [
            { name: 'omnibus-module-omnichat.json', browser_download_url: `${base}omnibus-module-omnichat.json` },
            { name: manifest.asset, browser_download_url: `${base}${manifest.asset}` }
          ]
        }]
      };
    }
    if (url.endsWith('.json')) {
      return { ok: true, status: 200, arrayBuffer: async () => Buffer.from(JSON.stringify(manifest)) };
    }
    return { ok: true, status: 200, arrayBuffer: async () => zip };
  };
  const manager = new ModuleManager({ bundledDir, userModulesDir, coreVersion: '0.1.0', fetchImpl });
  const status = await manager.checkForUpdate('omnichat');
  assert.strictEqual(status.state, 'updated');
  assert.strictEqual(manager.loadModules().find((m) => m.id === 'omnichat').version, '1.1.0');
  // Second check: already up to date.
  const again = await manager.checkForUpdate('omnichat');
  assert.strictEqual(again.state, 'up-to-date');
});

test('checkForUpdate: download from foreign origin is refused', async () => {
  const { bundledDir, userModulesDir } = setup();
  const fetchImpl = async (url) => {
    if (url.includes('api.github.com')) {
      return {
        ok: true, status: 200,
        json: async () => [{
          assets: [{ name: 'omnibus-module-omniai.json', browser_download_url: 'https://evil.example.com/omnibus-module-omniai.json' }]
        }]
      };
    }
    throw new Error('must not be called');
  };
  const manager = new ModuleManager({ bundledDir, userModulesDir, coreVersion: '0.1.0', fetchImpl });
  const status = await manager.checkForUpdate('omniai');
  assert.strictEqual(status.state, 'error');
  assert.match(status.message, /origine non consentita/);
});

test('module icon: validated, packed, loaded as data URL', () => {
  const { root, manager } = setup();
  const def = moduleDef('omniai', '1.1.0', { icon: 'icons/module.png' });
  const dir = path.join(root, 'src-icon');
  fs.mkdirSync(path.join(dir, 'icons'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'module.json'), JSON.stringify(def, null, 2));
  // 1x1 transparent PNG.
  fs.writeFileSync(path.join(dir, 'icons', 'module.png'), Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
    'base64'));
  const out = path.join(root, 'out-icon');
  const { manifest } = packModule({ moduleDir: dir, outDir: out, notes: 'icon' });
  const zip = fs.readFileSync(path.join(out, manifest.asset));
  assert.ok(readZip(zip).some((e) => e.name === 'icons/module.png'));
  const installed = manager.installPackage('omniai', manifest, zip);
  assert.strictEqual(installed.icon, 'icons/module.png');
  assert.match(installed.iconDataUrl, /^data:image\/png;base64,/);
  // Bad module icon paths are refused at validation time.
  assert.throws(() => validateModuleDefinition(
    moduleDef('omniai', '1.1.0', { icon: '../evil.png' })));
  assert.throws(() => validateModuleDefinition(
    moduleDef('omniai', '1.1.0', { icon: 'icons/module.svg' })));
  assert.throws(() => validateModuleDefinition(
    moduleDef('omniai', '1.1.0', { icon: 'payload.js' })));
});

test('no module downgrade: newer bundled supersedes older installed', async () => {
  const { root, bundledDir, userModulesDir, manager } = setup();
  const v11 = buildPackage(root, moduleDef('omnichat', '1.1.0'));
  manager.installPackage('omnichat', v11.manifest, v11.zip);
  assert.strictEqual(
    manager.loadModules().find((m) => m.id === 'omnichat').version, '1.1.0');
  // Simulate a core update shipping bundled module 1.2.0.
  fs.writeFileSync(path.join(bundledDir, 'omnichat', 'module.json'),
    JSON.stringify(moduleDef('omnichat', '1.2.0'), null, 2));
  const active = manager.loadModules().find((m) => m.id === 'omnichat');
  assert.strictEqual(active.version, '1.2.0');
  assert.strictEqual(active.source, 'bundled');
  // Installing the older package again is refused as a downgrade.
  assert.throws(() => manager.installPackage('omnichat', v11.manifest, v11.zip),
    /downgrade/);
  // And an update check seeing only the older manifest says up-to-date.
  const base = 'https://github.com/sciascillo/OmniChat/releases/download/v1.1.0/';
  const fetchImpl = async (url) => {
    if (url.includes('api.github.com')) {
      return {
        ok: true, status: 200,
        json: async () => [{
          assets: [
            { name: 'omnibus-module-omnichat.json', browser_download_url: `${base}omnibus-module-omnichat.json` },
            { name: v11.manifest.asset, browser_download_url: `${base}${v11.manifest.asset}` }
          ]
        }]
      };
    }
    return {
      ok: true, status: 200,
      arrayBuffer: async () => Buffer.from(JSON.stringify(v11.manifest))
    };
  };
  const checker = new ModuleManager(
    { bundledDir, userModulesDir, coreVersion: '0.1.1', fetchImpl });
  const status = await checker.checkForUpdate('omnichat');
  assert.strictEqual(status.state, 'up-to-date');
});

test('bundled OmniChat/Omnibook services carry official icons in package', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omnibus-icons-'));
  const manager = new ModuleManager({
    bundledDir: path.join(__dirname, '..', 'modules'),
    userModulesDir: path.join(root, 'user-modules'),
    coreVersion: '0.1.2'
  });
  const modules = manager.loadModules();
  const byId = Object.fromEntries(modules.map((m) => [m.id, m]));
  for (const [moduleId, serviceIds] of [
    ['omnichat', ['telegram', 'whatsapp']],
    ['omnibook', ['facebook', 'messenger']]
  ]) {
    for (const serviceId of serviceIds) {
      const service = byId[moduleId].services.find((s) => s.id === serviceId);
      assert.ok(service.icon, `${moduleId}/${serviceId} icon field`);
      assert.ok(service.iconDataUrl && service.iconDataUrl.startsWith('data:image/png;base64,'),
        `${moduleId}/${serviceId} icon data url`);
    }
  }
  // Packing keeps the service icons inside the module zip.
  for (const moduleId of ['omnichat', 'omnibook']) {
    const out = path.join(root, `pack-${moduleId}`);
    const { manifest } = packModule({
      moduleDir: path.join(__dirname, '..', 'modules', moduleId), outDir: out, notes: 'test'
    });
    const entries = readZip(fs.readFileSync(path.join(out, manifest.asset)));
    const names = entries.map((e) => e.name);
    for (const service of byId[moduleId].services) {
      assert.ok(names.includes(service.icon), `${moduleId} zip contains ${service.icon}`);
    }
    assert.ok(names.includes('icons/module.png'));
  }
});
