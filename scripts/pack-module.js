'use strict';
/* Packs a declarative Omnibus module into a release-ready zip + manifest.
   Usage:
     node scripts/pack-module.js --module modules/omniai --out dist-module
     node scripts/pack-module.js --module omnibus-module --out dist-module \
       --version 0.6.0 --notes "Aggiunto nuovo gestore"
   Produces:
     omnibus-module-<id>-<version>.zip   (module.json + icons/)
     omnibus-module-<id>.json            (manifest with sha256 of the zip)
   Upload both as assets of a GitHub Release in the module repo
   (sciascillo/OmniAi, OmniChat or Omnibook): Omnibus will pick them up. */
const fs = require('fs');
const path = require('path');
const { createZip } = require('../src/core/zip');
const { validateModuleDefinition, sha256Hex, isSemver } = require('../src/core/modules');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  }
  return args;
}

function packModule({ moduleDir, outDir, version, notes }) {
  const raw = JSON.parse(fs.readFileSync(path.join(moduleDir, 'module.json'), 'utf8'));
  if (version) {
    if (!isSemver(version)) throw new Error(`Versione non valida: ${version}`);
    raw.version = version;
  }
  const def = validateModuleDefinition(raw);
  const entries = [{ name: 'module.json', data: Buffer.from(JSON.stringify(raw, null, 2) + '\n') }];
  const iconsDir = path.join(moduleDir, 'icons');
  if (fs.existsSync(iconsDir)) {
    for (const file of fs.readdirSync(iconsDir).sort()) {
      if (!/^[a-z0-9][a-z0-9._-]*\.(png|jpg|jpeg|webp)$/i.test(file)) {
        throw new Error(`Icona non consentita nel pacchetto: icons/${file}`);
      }
      entries.push({ name: `icons/${file}`, data: fs.readFileSync(path.join(iconsDir, file)) });
    }
  }
  // The module icon and every service icon must be in the package.
  if (def.icon && !entries.some((e) => e.name === def.icon)) {
    throw new Error(`Icona modulo mancante: ${def.icon}`);
  }
  for (const service of def.services) {
    if (service.icon && !entries.some((e) => e.name === service.icon)) {
      throw new Error(`Icona mancante per ${service.name}: ${service.icon}`);
    }
  }
  const zip = createZip(entries);
  const asset = `omnibus-module-${def.id}-${def.version}.zip`;
  const manifest = {
    id: def.id,
    version: def.version,
    minCoreVersion: def.minCoreVersion,
    asset,
    sha256: sha256Hex(zip),
    notes: notes || '',
    publishedAt: new Date().toISOString()
  };
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, asset), zip);
  fs.writeFileSync(path.join(outDir, `omnibus-module-${def.id}.json`),
    JSON.stringify(manifest, null, 2) + '\n');
  return { def, manifest, zipPath: path.join(outDir, asset) };
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.module || !args.out) {
    console.error('Uso: node scripts/pack-module.js --module <dir> --out <dir> [--version x.y.z] [--notes "..."]');
    process.exit(2);
  }
  try {
    const { def, manifest } = packModule({
      moduleDir: args.module,
      outDir: args.out,
      version: typeof args.version === 'string' ? args.version : null,
      notes: typeof args.notes === 'string' ? args.notes : ''
    });
    console.log(`Modulo ${def.id} ${def.version} impacchettato: ${manifest.asset} (sha256 ${manifest.sha256})`);
  } catch (error) {
    console.error(`Errore: ${error.message}`);
    process.exit(1);
  }
}

module.exports = { packModule };
