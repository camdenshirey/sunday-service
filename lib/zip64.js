import fs from "node:fs";

// ProPresenter 6 writes playlist bundles as stored (uncompressed) ZIP files.
// Every entry uses a ZIP64 extra field, even when the archive is under 4GB.
// The writer below matches that layout so the church Mac will import it.

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_EOCD = 0x06064b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const ZIP64 = 0xffffffff;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buffer, seed = 0) {
  let c = seed ^ 0xffffffff;
  for (let i = 0; i < buffer.length; i++) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export async function crc32File(filePath) {
  let c = 0xffffffff;
  let size = 0;
  const stream = fs.createReadStream(filePath);
  for await (const chunk of stream) {
    for (let i = 0; i < chunk.length; i++) c = CRC_TABLE[(c ^ chunk[i]) & 0xff] ^ (c >>> 8);
    size += chunk.length;
  }
  return { crc: (c ^ 0xffffffff) >>> 0, size };
}

function findSignature(buf, signature) {
  for (let i = buf.length - 4; i >= 0; i--) {
    if (buf.readUInt32LE(i) === signature) return i;
  }
  return -1;
}

function readZip64Extra(buf, offset, length, uncomp, comp, localOffset) {
  let e = offset;
  const end = offset + length;
  while (e + 4 <= end) {
    const id = buf.readUInt16LE(e);
    const size = buf.readUInt16LE(e + 2);
    if (id === 1) {
      let o = e + 4;
      if (uncomp === ZIP64) {
        uncomp = Number(buf.readBigUInt64LE(o));
        o += 8;
      }
      if (comp === ZIP64) {
        comp = Number(buf.readBigUInt64LE(o));
        o += 8;
      }
      if (localOffset === ZIP64 && o + 8 <= e + 4 + size) {
        localOffset = Number(buf.readBigUInt64LE(o));
      }
    }
    e += 4 + size;
  }
  return { uncomp, comp, localOffset };
}

export function openZip(filePath) {
  const fd = fs.openSync(filePath, "r");
  const stat = fs.fstatSync(fd);
  const tailLen = Math.min(stat.size, 70 * 1024);
  const tail = Buffer.alloc(tailLen);
  fs.readSync(fd, tail, 0, tailLen, stat.size - tailLen);
  const eocd = findSignature(tail, SIG_EOCD);
  if (eocd < 0) {
    fs.closeSync(fd);
    throw new Error("This file is not a ProPresenter playlist bundle.");
  }
  let cdSize = tail.readUInt32LE(eocd + 12);
  let cdOffset = tail.readUInt32LE(eocd + 16);
  if (cdOffset === ZIP64 || cdSize === ZIP64) {
    const loc = findSignature(tail, SIG_ZIP64_LOCATOR);
    if (loc < 0) throw new Error("Could not read the playlist bundle directory.");
    const z64 = Number(tail.readBigUInt64LE(loc + 8));
    const zbuf = Buffer.alloc(80);
    fs.readSync(fd, zbuf, 0, 80, z64);
    if (zbuf.readUInt32LE(0) !== SIG_ZIP64_EOCD) throw new Error("Could not read the playlist bundle directory.");
    cdSize = Number(zbuf.readBigUInt64LE(40));
    cdOffset = Number(zbuf.readBigUInt64LE(48));
  }
  const cd = Buffer.alloc(cdSize);
  fs.readSync(fd, cd, 0, cdSize, cdOffset);
  const entries = [];
  let i = 0;
  while (i + 46 <= cd.length && cd.readUInt32LE(i) === SIG_CENTRAL) {
    const flags = cd.readUInt16LE(i + 8);
    const method = cd.readUInt16LE(i + 10);
    const time = cd.readUInt16LE(i + 12);
    const date = cd.readUInt16LE(i + 14);
    const crc = cd.readUInt32LE(i + 16);
    let comp = cd.readUInt32LE(i + 20);
    let uncomp = cd.readUInt32LE(i + 24);
    const nameLen = cd.readUInt16LE(i + 28);
    const extraLen = cd.readUInt16LE(i + 30);
    const commentLen = cd.readUInt16LE(i + 32);
    let localOffset = cd.readUInt32LE(i + 42);
    const name = Buffer.from(cd.subarray(i + 46, i + 46 + nameLen));
    ({ uncomp, comp, localOffset } = readZip64Extra(cd, i + 46 + nameLen, extraLen, uncomp, comp, localOffset));
    const hdr = Buffer.alloc(30);
    fs.readSync(fd, hdr, 0, 30, localOffset);
    if (hdr.readUInt32LE(0) !== SIG_LOCAL) throw new Error(`Bad zip entry: ${name.toString("utf8")}`);
    const localNameLen = hdr.readUInt16LE(26);
    const localExtraLen = hdr.readUInt16LE(28);
    entries.push({
      name,
      nameString: name.toString("utf8"),
      flags,
      method,
      time,
      date,
      crc,
      size: uncomp,
      compressedSize: comp,
      localOffset,
      dataOffset: localOffset + 30 + localNameLen + localExtraLen,
    });
    i += 46 + nameLen + extraLen + commentLen;
  }
  if (!entries.length) {
    fs.closeSync(fd);
    throw new Error("The playlist bundle is empty.");
  }
  return {
    path: filePath,
    fd,
    size: stat.size,
    entries,
    close() {
      fs.closeSync(fd);
    },
  };
}

export function readEntry(zip, entry) {
  if (entry.method !== 0) throw new Error(`Compressed entries are not supported (${entry.nameString}).`);
  const buf = Buffer.alloc(entry.size);
  let offset = 0;
  while (offset < entry.size) {
    const read = fs.readSync(zip.fd, buf, offset, entry.size - offset, entry.dataOffset + offset);
    if (read <= 0) break;
    offset += read;
  }
  if (offset !== entry.size) throw new Error(`Could not read ${entry.nameString}.`);
  return buf;
}

function dosNow() {
  const d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

function zip64Extra(size, localOffset) {
  const extra = Buffer.alloc(28);
  extra.writeUInt16LE(1, 0);
  extra.writeUInt16LE(24, 2);
  extra.writeBigUInt64LE(BigInt(size), 4);
  extra.writeBigUInt64LE(BigInt(size), 12);
  extra.writeBigUInt64LE(BigInt(localOffset), 20);
  return extra;
}

function localHeader(name, part, localOffset) {
  const extra = zip64Extra(part.size, localOffset);
  const hdr = Buffer.alloc(30);
  hdr.writeUInt32LE(SIG_LOCAL, 0);
  hdr.writeUInt16LE(45, 4);
  hdr.writeUInt16LE(part.flags || 0, 6);
  hdr.writeUInt16LE(0, 8);
  hdr.writeUInt16LE(part.time, 10);
  hdr.writeUInt16LE(part.date, 12);
  hdr.writeUInt32LE(part.crc >>> 0, 14);
  hdr.writeUInt32LE(ZIP64, 18);
  hdr.writeUInt32LE(ZIP64, 22);
  hdr.writeUInt16LE(name.length, 26);
  hdr.writeUInt16LE(extra.length, 28);
  return Buffer.concat([hdr, name, extra]);
}

function centralHeader(name, part) {
  const extra = zip64Extra(part.size, part.localOffset);
  const hdr = Buffer.alloc(46);
  hdr.writeUInt32LE(SIG_CENTRAL, 0);
  hdr.writeUInt16LE(798, 4);
  hdr.writeUInt16LE(45, 6);
  hdr.writeUInt16LE(part.flags || 0, 8);
  hdr.writeUInt16LE(0, 10);
  hdr.writeUInt16LE(part.time, 12);
  hdr.writeUInt16LE(part.date, 14);
  hdr.writeUInt32LE(part.crc >>> 0, 16);
  hdr.writeUInt32LE(ZIP64, 20);
  hdr.writeUInt32LE(ZIP64, 24);
  hdr.writeUInt16LE(name.length, 28);
  hdr.writeUInt16LE(extra.length, 30);
  hdr.writeUInt16LE(0, 32);
  hdr.writeUInt16LE(0, 34);
  hdr.writeUInt16LE(0, 36);
  hdr.writeUInt32LE(0, 38);
  hdr.writeUInt32LE(ZIP64, 42);
  return Buffer.concat([hdr, name, extra]);
}

function writeAll(fd, buf) {
  let offset = 0;
  while (offset < buf.length) {
    const wrote = fs.writeSync(fd, buf, offset, buf.length - offset);
    if (wrote <= 0) throw new Error("Could not write the playlist file.");
    offset += wrote;
  }
}

function copyRange(zipPath, start, size, outFd) {
  return new Promise((resolve, reject) => {
    const stream = fs.createReadStream(zipPath, { start, end: start + size - 1 });
    stream.on("data", (chunk) => {
      try {
        writeAll(outFd, chunk);
      } catch (error) {
        stream.destroy(error);
      }
    });
    stream.on("end", resolve);
    stream.on("error", reject);
  });
}

/**
 * @param {string} dest
 * @param {Array<{ name: Buffer, crc: number, size: number, time: number, date: number, flags?: number, buffer?: Buffer, copy?: { path: string, start: number } }>} parts
 */
export async function writeStoredZip(dest, parts) {
  const fd = fs.openSync(dest, "w");
  try {
    const centrals = [];
    for (const part of parts) {
      const stat = fs.fstatSync(fd);
      part.localOffset = stat.size;
      if (part.time == null || part.date == null) {
        const dos = dosNow();
        part.time ??= dos.time;
        part.date ??= dos.date;
      }
      writeAll(fd, localHeader(part.name, part, part.localOffset));
      if (part.buffer) writeAll(fd, part.buffer);
      else if (part.copy) await copyRange(part.copy.path, part.copy.start, part.size, fd);
      else throw new Error("Missing playlist data while exporting.");
      centrals.push(centralHeader(part.name, part));
    }
    const cdOffset = fs.fstatSync(fd).size;
    const cd = Buffer.concat(centrals);
    writeAll(fd, cd);
    const z64 = Buffer.alloc(56);
    z64.writeUInt32LE(SIG_ZIP64_EOCD, 0);
    z64.writeBigUInt64LE(44n, 4);
    z64.writeUInt16LE(798, 12);
    z64.writeUInt16LE(45, 14);
    z64.writeUInt32LE(0, 16);
    z64.writeUInt32LE(0, 20);
    z64.writeBigUInt64LE(BigInt(parts.length), 24);
    z64.writeBigUInt64LE(BigInt(parts.length), 32);
    z64.writeBigUInt64LE(BigInt(cd.length), 40);
    z64.writeBigUInt64LE(BigInt(cdOffset), 48);
    const z64Offset = fs.fstatSync(fd).size;
    writeAll(fd, z64);
    const loc = Buffer.alloc(20);
    loc.writeUInt32LE(SIG_ZIP64_LOCATOR, 0);
    loc.writeUInt32LE(0, 4);
    loc.writeBigUInt64LE(BigInt(z64Offset), 8);
    loc.writeUInt32LE(1, 16);
    writeAll(fd, loc);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(SIG_EOCD, 0);
    const count = parts.length > 0xffff ? 0xffff : parts.length;
    eocd.writeUInt16LE(count, 8);
    eocd.writeUInt16LE(count, 10);
    eocd.writeUInt32LE(cd.length > ZIP64 ? ZIP64 : cd.length, 12);
    eocd.writeUInt32LE(cdOffset > ZIP64 ? ZIP64 : cdOffset, 16);
    writeAll(fd, eocd);
  } finally {
    fs.closeSync(fd);
  }
}

export { dosNow };
