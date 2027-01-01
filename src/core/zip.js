'use strict';
/* Minimal ZIP reader/writer (store + deflate) built on Node's zlib.
   Used for declarative module packages: no native deps, strict limits,
   path-traversal and symlink rejection on extraction. */
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/* entries: [{ name: 'module.json', data: Buffer }] -> Buffer (zip).
   options.level: deflate level (default 9; backups use 6 for speed). */
function createZip(entries, options) {
  const level = options && Number.isInteger(options.level) ? options.level : 9;
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const crc = crc32(data);
    let method = 8;
    let stored = zlib.deflateRawSync(data, { level });
    if (stored.length >= data.length) {
      method = 0;
      stored = data;
    }
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10); // time
    local.writeUInt16LE(0x21, 12); // date 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, name, stored);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt16LE(0, 12);
    cen.writeUInt16LE(0x21, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(stored.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, name);
    offset += local.length + name.length + stored.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, end]);
}

const MAX_ENTRIES = 100;
const MAX_ENTRY_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;

function assertSafeEntryName(name, maxNameLength) {
  if (typeof name !== 'string' || !name || name.length > (maxNameLength || 200)) {
    throw new Error(`Nome voce zip non valido: ${name}`);
  }
  if (name.includes('\\') || name.includes('\0')) {
    throw new Error(`Nome voce zip non valido: ${name}`);
  }
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) {
    throw new Error(`Percorso assoluto nello zip rifiutato: ${name}`);
  }
  const segments = name.split('/');
  for (const segment of segments) {
    if (segment === '..' || segment === '.') {
      throw new Error(`Path traversal nello zip rifiutato: ${name}`);
    }
  }
}

/* Parses and inflates a zip buffer. Returns [{ name, data }].
   Throws on any structural problem, unsafe name, symlink or size abuse.
   options may raise the module-package limits (backups are bigger):
   { maxEntries, maxEntryBytes, maxTotalBytes, maxNameLength }. */
function readZip(buffer, options) {
  const maxEntries = (options && options.maxEntries) || MAX_ENTRIES;
  const maxEntryBytes = (options && options.maxEntryBytes) || MAX_ENTRY_BYTES;
  const maxTotalBytes = (options && options.maxTotalBytes) || MAX_TOTAL_BYTES;
  const maxNameLength = (options && options.maxNameLength) || 200;
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) throw new Error('File zip non valido.');
  // Locate End Of Central Directory (no archive comment support needed,
  // but scan backwards to tolerate one).
  let eocd = -1;
  const scanStart = Math.max(0, buffer.length - 22 - 65536);
  for (let i = buffer.length - 22; i >= scanStart; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('File zip non valido: directory centrale assente.');
  const count = buffer.readUInt16LE(eocd + 10);
  const centralSize = buffer.readUInt32LE(eocd + 12);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  if (count > maxEntries) throw new Error('Archivio zip con troppe voci.');
  if (centralOffset + centralSize > buffer.length) throw new Error('File zip troncato.');

  const entries = [];
  let pos = centralOffset;
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > buffer.length || buffer.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error('File zip non valido: voce centrale corrotta.');
    }
    const method = buffer.readUInt16LE(pos + 10);
    const crc = buffer.readUInt32LE(pos + 16);
    const compressedSize = buffer.readUInt32LE(pos + 20);
    const size = buffer.readUInt32LE(pos + 24);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const externalAttrs = buffer.readUInt32LE(pos + 38);
    const localOffset = buffer.readUInt32LE(pos + 42);
    const name = buffer.toString('utf8', pos + 46, pos + 46 + nameLen);
    pos += 46 + nameLen + extraLen + commentLen;

    assertSafeEntryName(name, maxNameLength);
    // Reject unix symlinks and other non-regular files when attrs say so.
    const unixMode = externalAttrs >>> 16;
    if (unixMode && (unixMode & 0o170000) !== 0 && (unixMode & 0o170000) !== 0o100000 && (unixMode & 0o170000) !== 0o040000) {
      throw new Error(`Voce zip non regolare rifiutata: ${name}`);
    }
    if (name.endsWith('/')) continue; // directory entry
    if (size > maxEntryBytes) throw new Error(`Voce zip troppo grande: ${name}`);
    total += size;
    if (total > maxTotalBytes) throw new Error('Archivio zip troppo grande.');

    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error('File zip non valido: intestazione locale corrotta.');
    }
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    if (compressed.length !== compressedSize) throw new Error('File zip troncato.');
    let data;
    if (method === 0) data = Buffer.from(compressed);
    else if (method === 8) data = zlib.inflateRawSync(compressed, { maxOutputLength: maxEntryBytes + 1 });
    else throw new Error(`Metodo di compressione zip non supportato: ${method}`);
    if (data.length !== size) throw new Error(`Dimensione voce zip incoerente: ${name}`);
    if (crc32(data) !== crc) throw new Error(`CRC voce zip incoerente: ${name}`);
    entries.push({ name, data });
  }
  return entries;
}

/* Writes entries under destDir, refusing anything that escapes it.
   `allow(name)` may veto entries (declarative packages: json + icons). */
function extractEntries(entries, destDir, allow) {
  const root = path.resolve(destDir);
  fs.mkdirSync(root, { recursive: true });
  for (const entry of entries) {
    assertSafeEntryName(entry.name);
    if (allow && !allow(entry.name)) {
      throw new Error(`File non consentito nel pacchetto modulo: ${entry.name}`);
    }
    const target = path.resolve(root, entry.name);
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new Error(`Path traversal rifiutato: ${entry.name}`);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, entry.data);
  }
}

module.exports = { createZip, readZip, extractEntries, crc32, assertSafeEntryName };
