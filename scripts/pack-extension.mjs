#!/usr/bin/env node
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// Only what a browser loads. Notes, tests, maps and desktop leftovers stay out of the zip.
function shouldShip(name) {
  return !name.startsWith(".") && /\.(?:js|json|html|css|png)$/i.test(name) && !/\.(?:test|spec)\./i.test(name);
}

function collectFiles(rootDir, currentDir = rootDir) {
  const entries = readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const files = [];
  for (const entry of entries) {
    const fullPath = resolve(currentDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(rootDir, fullPath));
    } else if (entry.isFile() && shouldShip(entry.name)) {
      files.push({
        fullPath,
        relPath: relative(rootDir, fullPath).replace(/\\/g, "/"),
        stat: statSync(fullPath),
      });
    }
  }
  return files;
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getUTCFullYear());
  const dosTime =
    ((date.getUTCHours() & 0x1f) << 11) |
    ((date.getUTCMinutes() & 0x3f) << 5) |
    ((date.getUTCSeconds() >> 1) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getUTCMonth() + 1) & 0x0f) << 5) |
    (date.getUTCDate() & 0x1f);
  return { dosTime, dosDate };
}

export function createZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, "utf8");
    const raw = entry.data;
    const compressed = deflateRawSync(raw);
    const useDeflate = compressed.length < raw.length;
    const payload = useDeflate ? compressed : raw;
    const method = useDeflate ? 8 : 0;
    const checksum = crc32(raw);
    const { dosTime, dosDate } = dosDateTime(entry.mtime ?? new Date("2026-01-01T00:00:00Z"));

    const localHeader = Buffer.alloc(30 + nameBytes.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28);
    nameBytes.copy(localHeader, 30);

    localParts.push(localHeader, payload);

    const centralHeader = Buffer.alloc(46 + nameBytes.length);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    nameBytes.copy(centralHeader, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

/** Every file the manifest, the popup and the service worker load by name. */
export function referencedFiles(extDir) {
  const read = (name) => readFileSync(resolve(extDir, name), "utf8");
  const manifest = JSON.parse(read("manifest.json"));
  const popup = manifest.action?.default_popup;
  const worker = manifest.background?.service_worker;
  const names = [
    "manifest.json",
    popup,
    worker,
    ...Object.values(manifest.icons ?? {}),
    ...Object.values(manifest.action?.default_icon ?? {}),
    ...(manifest.content_scripts ?? []).flatMap((entry) => [...(entry.js ?? []), ...(entry.css ?? [])]),
  ];
  if (popup && existsSync(resolve(extDir, popup))) {
    for (const match of read(popup).matchAll(/<(?:script|link|img)\b[^>]*?\b(?:src|href)="([^"]+)"/g)) {
      names.push(match[1]);
    }
  }
  if (worker && existsSync(resolve(extDir, worker))) {
    for (const call of read(worker).matchAll(/importScripts\(([^)]*)\)/g)) {
      names.push(...[...call[1].matchAll(/["']([^"']+)["']/g)].map((match) => match[1]));
    }
  }
  return [...new Set(names.filter(Boolean))].sort();
}

export function packExtension(repoRoot) {
  const extDir = resolve(repoRoot, "extension");
  const outFile = resolve(repoRoot, "dist", "extension", "vantage-extension.zip");
  const files = collectFiles(extDir);
  const packed = new Set(files.map((file) => file.relPath));
  const missing = referencedFiles(extDir).filter((name) => !packed.has(name));
  if (missing.length > 0) {
    throw new Error(`The extension refers to files that would not be packed: ${missing.join(", ")}`);
  }
  const zipEntries = files.map((file) => ({
    name: file.relPath,
    data: readFileSync(file.fullPath),
    mtime: file.stat.mtime,
  }));
  const zipBuffer = createZipBuffer(zipEntries);
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, zipBuffer);
  return { outFile, fileCount: zipEntries.length, byteLength: zipBuffer.length };
}

const isEntrypoint =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const result = packExtension(repoRoot);
  console.log(`Packed ${result.fileCount} extension files -> ${result.outFile} (${result.byteLength} bytes)`);
}
