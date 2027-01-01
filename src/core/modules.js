'use strict';
/* Omnibus declarative modules.
   A module is data only: module.json (services, colours, icons, feature
   flags) + icon files. No downloaded JavaScript is ever executed.
   Bundled modules ship in the installer; downloaded updates live in
   <userData>/modules/<id>/<version>/ and take precedence when the
   registry points at them. Sessions live elsewhere (Electron partitions),
   so a module update or rollback never logs an account out. */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { readZip, extractEntries } = require('./zip');

const MODULE_SOURCES = {
  omniai: { repo: 'OmniAi' },
  omnichat: { repo: 'OmniChat' },
  omnibook: { repo: 'Omnibook' }
};
const OWNER = 'sciascillo';
const KNOWN_FEATURES = ['broadcast', 'agentMigration', 'customService', 'unreadBadges'];
const MAX_PACKAGE_BYTES = 10 * 1024 * 1024;

const isSemver = (v) => typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v);
function compareVersions(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1;
  }
  return 0;
}
const sha256Hex = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');
const isHexColor = (v) => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);
const isHttpsUrl = (v) => {
  try { return new URL(v).protocol === 'https:'; } catch { return false; }
};

function fail(message) { throw new Error(message); }

/* Validates a parsed module.json. Returns a normalised copy. */
function validateModuleDefinition(def, expectedId) {
  if (!def || typeof def !== 'object' || Array.isArray(def)) fail('Definizione modulo non valida.');
  if (typeof def.id !== 'string' || !/^[a-z][a-z0-9-]{1,30}$/.test(def.id)) fail('Id modulo non valido.');
  if (expectedId && def.id !== expectedId) fail(`Modulo ${def.id} non corrisponde a ${expectedId}.`);
  if (typeof def.name !== 'string' || !def.name.trim() || def.name.length > 60) fail('Nome modulo non valido.');
  if (!isSemver(def.version)) fail('Versione modulo non valida.');
  if (!isSemver(def.minCoreVersion)) fail('minCoreVersion non valida.');
  if (!Array.isArray(def.services) || def.services.length < 1 || def.services.length > 30) {
    fail('Elenco servizi modulo non valido.');
  }
  const seen = new Set();
  const services = def.services.map((service) => {
    if (!service || typeof service !== 'object') fail('Servizio modulo non valido.');
    if (typeof service.id !== 'string' || !/^[a-z][a-z0-9-]{0,30}$/.test(service.id)) fail('Id servizio non valido.');
    if (seen.has(service.id)) fail(`Servizio duplicato nel modulo: ${service.id}`);
    seen.add(service.id);
    if (typeof service.name !== 'string' || !service.name.trim() || service.name.length > 60) fail('Nome servizio non valido.');
    if (!isHttpsUrl(service.url)) fail(`URL servizio non https: ${service.name}`);
    if (!isHexColor(service.color)) fail(`Colore servizio non valido: ${service.name}`);
    let icon = null;
    if (service.icon != null) {
      if (typeof service.icon !== 'string' ||
          !/^icons\/[a-z0-9][a-z0-9._-]*\.(png|jpg|jpeg|webp)$/i.test(service.icon)) {
        fail(`Icona servizio non valida: ${service.name}`);
      }
      icon = service.icon;
    }
    const glyph = typeof service.glyph === 'string' && service.glyph.length <= 4 ? service.glyph : null;
    return { id: service.id, name: service.name.trim(), url: service.url, color: service.color, icon, glyph };
  });
  const features = {};
  for (const key of KNOWN_FEATURES) features[key] = Boolean(def.features && def.features[key]);
  let icon = null;
  if (def.icon != null) {
    if (typeof def.icon !== 'string' ||
        !/^icons\/[a-z0-9][a-z0-9._-]*\.(png|jpg|jpeg|webp)$/i.test(def.icon)) {
      fail('Icona modulo non valida.');
    }
    icon = def.icon;
  }
  return {
    id: def.id,
    name: def.name.trim(),
    version: def.version,
    minCoreVersion: def.minCoreVersion,
    railLabel: typeof def.railLabel === 'string' && def.railLabel.length <= 12 ? def.railLabel : def.name.trim(),
    glyph: typeof def.glyph === 'string' && def.glyph.length <= 4 ? def.glyph : '◆',
    icon,
    accent: isHexColor(def.accent) ? def.accent : '#22d3ee',
    description: typeof def.description === 'string' ? def.description.slice(0, 300) : '',
    features,
    services
  };
}

/* Validates the release manifest asset (omnibus-module-<id>.json). */
function validateUpdateManifest(manifest, expectedId) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) fail('Manifesto modulo non valido.');
  if (manifest.id !== expectedId) fail('Manifesto per un altro modulo.');
  if (!isSemver(manifest.version)) fail('Versione nel manifesto non valida.');
  if (!isSemver(manifest.minCoreVersion)) fail('minCoreVersion nel manifesto non valida.');
  if (typeof manifest.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(manifest.sha256)) fail('sha256 nel manifesto non valido.');
  const expectedAsset = `omnibus-module-${expectedId}-${manifest.version}.zip`;
  if (manifest.asset !== expectedAsset) fail('Nome asset nel manifesto non valido.');
  return {
    id: manifest.id,
    version: manifest.version,
    minCoreVersion: manifest.minCoreVersion,
    sha256: manifest.sha256,
    asset: manifest.asset,
    notes: typeof manifest.notes === 'string' ? manifest.notes.slice(0, 1000) : '',
    publishedAt: typeof manifest.publishedAt === 'string' ? manifest.publishedAt.slice(0, 40) : ''
  };
}

function readIconDataUrl(dir, icon) {
  if (!icon) return null;
  try {
    const iconPath = path.join(dir, icon);
    const stat = fs.statSync(iconPath);
    if (!stat.isFile() || stat.size > 512 * 1024) return null;
    const mime = /\.png$/i.test(icon) ? 'image/png'
      : /\.webp$/i.test(icon) ? 'image/webp' : 'image/jpeg';
    return `data:${mime};base64,${fs.readFileSync(iconPath).toString('base64')}`;
  } catch { return null; /* icon missing: renderer falls back to the glyph */ }
}

function readModuleDir(dir, expectedId) {
  const raw = fs.readFileSync(path.join(dir, 'module.json'), 'utf8');
  const def = validateModuleDefinition(JSON.parse(raw), expectedId);
  // Attach icons as data URLs so the renderer never touches the filesystem.
  def.iconDataUrl = readIconDataUrl(dir, def.icon);
  for (const service of def.services) {
    service.iconDataUrl = readIconDataUrl(dir, service.icon);
  }
  return def;
}

class ModuleManager {
  constructor({ bundledDir, userModulesDir, coreVersion, fetchImpl }) {
    this.bundledDir = bundledDir;
    this.userModulesDir = userModulesDir;
    this.coreVersion = coreVersion;
    this.fetchImpl = fetchImpl || ((...args) => fetch(...args));
    this.registryPath = path.join(userModulesDir, 'registry.json');
    this.status = {}; // id -> { state, message, checkedAt, availableVersion }
  }

  readRegistry() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.registryPath, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch { return {}; }
  }

  writeRegistry(registry) {
    fs.mkdirSync(this.userModulesDir, { recursive: true });
    const tmp = `${this.registryPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(registry, null, 2));
    fs.renameSync(tmp, this.registryPath);
  }

  bundledModule(id) {
    return readModuleDir(path.join(this.bundledDir, id), id);
  }

  installedDir(id, version) {
    return path.join(this.userModulesDir, id, version);
  }

  /* Loads every known module. A broken/incompatible installed update is
     rolled back automatically: previous installed version first, then the
     bundled one. The registry is rewritten to match what actually loaded. */
  loadModules() {
    const registry = this.readRegistry();
    let registryDirty = false;
    const modules = [];
    for (const id of Object.keys(MODULE_SOURCES)) {
      const bundled = this.bundledModule(id);
      const entry = registry[id] || {};
      let active = null;
      let source = 'bundled';
      const candidates = [];
      if (isSemver(entry.activeVersion)) candidates.push(entry.activeVersion);
      if (isSemver(entry.previousVersion) && entry.previousVersion !== entry.activeVersion) {
        candidates.push(entry.previousVersion);
      }
      for (const version of candidates) {
        // A core update can ship a newer bundled module: it supersedes any
        // older downloaded package instead of being shadowed by it.
        if (compareVersions(version, bundled.version) < 0) continue;
        try {
          const def = readModuleDir(this.installedDir(id, version), id);
          if (def.version !== version) fail('Versione installata incoerente.');
          if (compareVersions(def.minCoreVersion, this.coreVersion) > 0) {
            fail(`Richiede Omnibus ${def.minCoreVersion} o superiore.`);
          }
          active = def;
          source = 'installed';
          if (version !== entry.activeVersion) {
            // Automatic rollback: the newer update did not load.
            this.status[id] = {
              state: 'rolled-back',
              message: `Aggiornamento ${entry.activeVersion} non valido: ripristinata la versione ${version}.`,
              checkedAt: new Date().toISOString()
            };
            registry[id] = { ...entry, activeVersion: version, previousVersion: null };
            registryDirty = true;
          }
          break;
        } catch (error) {
          if (version === entry.activeVersion) {
            this.status[id] = {
              state: 'rolled-back',
              message: `Aggiornamento ${version} non caricabile (${error.message}): ripristinata la versione precedente.`,
              checkedAt: new Date().toISOString()
            };
          }
        }
      }
      if (!active) {
        active = bundled;
        if (entry.activeVersion) {
          registry[id] = { ...entry, activeVersion: null, previousVersion: null };
          registryDirty = true;
        }
      }
      modules.push({
        ...active,
        source,
        bundledVersion: bundled.version,
        previousVersion: source === 'installed' && isSemver((registry[id] || {}).previousVersion)
          ? registry[id].previousVersion : null,
        repo: `${OWNER}/${MODULE_SOURCES[id].repo}`,
        status: this.status[id] || { state: 'idle', message: 'Controllo aggiornamenti non ancora eseguito.' }
      });
    }
    if (registryDirty) this.writeRegistry(registry);
    return modules;
  }

  setStatus(id, state, message, extra) {
    this.status[id] = { state, message, checkedAt: new Date().toISOString(), ...(extra || {}) };
    return this.status[id];
  }

  /* Installs a verified module package buffer. Throws (leaving the active
     version untouched) on hash mismatch, bad schema, traversal, etc. */
  installPackage(id, manifest, zipBuffer) {
    const checked = validateUpdateManifest(manifest, id);
    if (compareVersions(checked.minCoreVersion, this.coreVersion) > 0) {
      fail(`Il modulo ${checked.version} richiede Omnibus ${checked.minCoreVersion} o superiore (core attuale ${this.coreVersion}).`);
    }
    const bundled = this.bundledModule(id);
    if (compareVersions(checked.version, bundled.version) < 0) {
      fail(`Pacchetto modulo ${checked.version} più vecchio di quello incluso (${bundled.version}): downgrade rifiutato.`);
    }
    if (!Buffer.isBuffer(zipBuffer) || zipBuffer.length === 0 || zipBuffer.length > MAX_PACKAGE_BYTES) {
      fail('Pacchetto modulo vuoto o troppo grande.');
    }
    if (sha256Hex(zipBuffer) !== checked.sha256) {
      fail('Verifica sha256 fallita: pacchetto rifiutato.');
    }
    const entries = readZip(zipBuffer); // traversal/symlink/size checks inside
    const allow = (name) => name === 'module.json' || /^icons\/[a-z0-9][a-z0-9._-]*\.(png|jpg|jpeg|webp)$/i.test(name);
    const moduleEntry = entries.find((e) => e.name === 'module.json');
    if (!moduleEntry) fail('Pacchetto senza module.json.');
    const def = validateModuleDefinition(JSON.parse(moduleEntry.data.toString('utf8')), id);
    if (def.version !== checked.version) fail('Versione nel pacchetto diversa dal manifesto.');
    if (compareVersions(def.minCoreVersion, this.coreVersion) > 0) {
      fail(`Il modulo richiede Omnibus ${def.minCoreVersion} o superiore.`);
    }

    fs.mkdirSync(this.userModulesDir, { recursive: true });
    const staging = fs.mkdtempSync(path.join(this.userModulesDir, `.staging-${id}-`));
    try {
      extractEntries(entries, staging, allow);
      readModuleDir(staging, id); // full re-validation from disk before activation
      const dest = this.installedDir(id, checked.version);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const backup = `${dest}.old-${Date.now()}`;
      if (fs.existsSync(dest)) fs.renameSync(dest, backup);
      try {
        fs.renameSync(staging, dest); // atomic on the same filesystem
      } catch (error) {
        if (fs.existsSync(backup)) fs.renameSync(backup, dest);
        throw error;
      }
      if (fs.existsSync(backup)) fs.rmSync(backup, { recursive: true, force: true });
    } finally {
      if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true });
    }

    const registry = this.readRegistry();
    const before = this.loadModules().find((m) => m.id === id);
    registry[id] = {
      ...(registry[id] || {}),
      activeVersion: checked.version,
      previousVersion: before && before.source === 'installed' ? before.version : null
    };
    this.writeRegistry(registry);
    // Final proof: the new version must actually load, else roll back.
    const after = this.loadModules().find((m) => m.id === id);
    if (!after || after.version !== checked.version || after.source !== 'installed') {
      registry[id] = { ...(registry[id] || {}), activeVersion: registry[id].previousVersion, previousVersion: null };
      this.writeRegistry(registry);
      fail('Modulo aggiornato non caricabile: ripristinata la versione precedente.');
    }
    return after;
  }

  rollback(id) {
    const registry = this.readRegistry();
    const entry = registry[id] || {};
    registry[id] = {
      ...entry,
      activeVersion: isSemver(entry.previousVersion) ? entry.previousVersion : null,
      previousVersion: null
    };
    this.writeRegistry(registry);
    this.setStatus(id, 'rolled-back', 'Ripristinata la versione precedente del modulo.');
    return this.loadModules().find((m) => m.id === id);
  }

  /* Checks GitHub Releases of the module repo for a module package.
     Honest outcomes: 'none' when the repo only has standalone installers
     (the situation today), 'up-to-date', 'incompatible', 'updated',
     'error'. Never throws to the UI. */
  async checkForUpdate(id) {
    const repo = MODULE_SOURCES[id] && MODULE_SOURCES[id].repo;
    if (!repo) return this.setStatus(id, 'error', 'Modulo sconosciuto.');
    const current = this.loadModules().find((m) => m.id === id);
    try {
      const apiUrl = `https://api.github.com/repos/${OWNER}/${repo}/releases?per_page=10`;
      const response = await this.fetchImpl(apiUrl, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': `Omnibus/${this.coreVersion}` }
      });
      if (!response.ok) {
        return this.setStatus(id, 'error', `Controllo non riuscito (GitHub ha risposto ${response.status}).`);
      }
      const releases = await response.json();
      const manifestName = `omnibus-module-${id}.json`;
      let manifestAsset = null;
      let zipAsset = null;
      for (const release of Array.isArray(releases) ? releases : []) {
        const assets = Array.isArray(release.assets) ? release.assets : [];
        const found = assets.find((a) => a.name === manifestName);
        if (found) {
          manifestAsset = found;
          zipAsset = assets; // resolve the zip after reading the manifest
          break;
        }
      }
      if (!manifestAsset) {
        return this.setStatus(id, 'none',
          `Nessun aggiornamento modulo disponibile: le release di ${OWNER}/${repo} non contengono ancora un pacchetto modulo Omnibus.`);
      }
      const manifest = validateUpdateManifest(
        await this.downloadJson(manifestAsset.browser_download_url, repo), id);
      if (compareVersions(manifest.version, current.version) <= 0) {
        return this.setStatus(id, 'up-to-date',
          `Modulo aggiornato (versione ${current.version}).`, { availableVersion: manifest.version });
      }
      if (compareVersions(manifest.minCoreVersion, this.coreVersion) > 0) {
        return this.setStatus(id, 'incompatible',
          `Disponibile il modulo ${manifest.version}, ma richiede Omnibus ${manifest.minCoreVersion} o superiore.`,
          { availableVersion: manifest.version });
      }
      const asset = (zipAsset || []).find((a) => a.name === manifest.asset);
      if (!asset) {
        return this.setStatus(id, 'error',
          `Manifesto modulo ${manifest.version} presente, ma il pacchetto ${manifest.asset} manca nella release.`);
      }
      const zipBuffer = await this.downloadBuffer(asset.browser_download_url, repo);
      this.installPackage(id, manifest, zipBuffer);
      return this.setStatus(id, 'updated',
        `Modulo aggiornato alla versione ${manifest.version} senza reinstallare Omnibus.`,
        { availableVersion: manifest.version, notes: manifest.notes });
    } catch (error) {
      return this.setStatus(id, 'error', `Aggiornamento modulo non riuscito: ${error.message}`);
    }
  }

  assertDownloadUrl(url, repo) {
    let parsed;
    try { parsed = new URL(url); } catch { fail('URL di download non valido.'); }
    const prefix = `/${OWNER}/${repo}/releases/download/`;
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com' || !parsed.pathname.startsWith(prefix)) {
      fail('Download rifiutato: origine non consentita.');
    }
    return parsed.toString();
  }

  async downloadBuffer(url, repo) {
    const response = await this.fetchImpl(this.assertDownloadUrl(url, repo), {
      headers: { 'User-Agent': `Omnibus/${this.coreVersion}` }
    });
    if (!response.ok) fail(`Download non riuscito (HTTP ${response.status}).`);
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > MAX_PACKAGE_BYTES) fail('Pacchetto modulo troppo grande.');
    return buffer;
  }

  async downloadJson(url, repo) {
    const buffer = await this.downloadBuffer(url, repo);
    if (buffer.length > 64 * 1024) fail('Manifesto modulo troppo grande.');
    return JSON.parse(buffer.toString('utf8'));
  }

  async checkAll() {
    const results = {};
    for (const id of Object.keys(MODULE_SOURCES)) {
      results[id] = await this.checkForUpdate(id);
    }
    return results;
  }
}

module.exports = {
  ModuleManager,
  MODULE_SOURCES,
  OWNER,
  compareVersions,
  isSemver,
  sha256Hex,
  validateModuleDefinition,
  validateUpdateManifest
};
