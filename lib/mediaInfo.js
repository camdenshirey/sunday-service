import fs from "node:fs";
import path from "node:path";

function findBox(buf, type) {
  const needle = Buffer.from(type);
  const hits = [];
  let from = 0;
  while (from < buf.length) {
    const at = buf.indexOf(needle, from);
    if (at < 0 || at < 4) break;
    hits.push(at - 4);
    from = at + 4;
  }
  return hits;
}

function readMvhd(buf) {
  for (const pos of findBox(buf, "mvhd")) {
    if (pos + 32 >= buf.length) continue;
    const version = buf[pos + 8];
    if (version === 0 && pos + 28 < buf.length) {
      const scale = buf.readUInt32BE(pos + 20);
      const dur = buf.readUInt32BE(pos + 24);
      if (scale > 0 && dur > 0) return Math.round((dur / scale) * 1000);
    }
    if (version === 1 && pos + 40 < buf.length) {
      const scale = buf.readUInt32BE(pos + 28);
      const dur = Number(buf.readBigUInt64BE(pos + 32));
      if (scale > 0 && dur > 0) return Math.round((dur / scale) * 1000);
    }
  }
  return null;
}

function readTkhd(buf) {
  for (const pos of findBox(buf, "tkhd")) {
    const version = buf[pos + 8];
    const widthAt = version === 0 ? pos + 84 : version === 1 ? pos + 96 : -1;
    if (widthAt < 0 || widthAt + 8 > buf.length) continue;
    const w = buf.readUInt32BE(widthAt) / 65536;
    const h = buf.readUInt32BE(widthAt + 4) / 65536;
    if (w >= 2 && w <= 8000 && h >= 2 && h <= 8000) return { w: Math.round(w), h: Math.round(h) };
  }
  return null;
}

async function readEnds(filePath, size, chunk) {
  const fh = await fs.promises.open(filePath, "r");
  try {
    const take = Math.min(size, chunk);
    const head = Buffer.alloc(take);
    await fh.read(head, 0, take, 0);
    if (size <= chunk) return head;
    const tail = Buffer.alloc(take);
    await fh.read(tail, 0, take, size - take);
    return Buffer.concat([head, tail]);
  } finally {
    await fh.close();
  }
}

function jpegSize(buf) {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = buf[i + 1];
    if (marker === 0xd8 || marker === 0xd9) {
      i += 2;
      continue;
    }
    if (i + 4 > buf.length) break;
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc3) {
      return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
    }
    i += 2 + len;
  }
  return null;
}

export async function inspectMedia(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const stat = await fs.promises.stat(filePath);
  if (ext === ".png") {
    const buf = Buffer.alloc(32);
    const fh = await fs.promises.open(filePath, "r");
    try {
      await fh.read(buf, 0, 32, 0);
    } finally {
      await fh.close();
    }
    return { kind: "image", w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  if (ext === ".jpg" || ext === ".jpeg") {
    const buf = Buffer.alloc(Math.min(stat.size, 512 * 1024));
    const fh = await fs.promises.open(filePath, "r");
    try {
      await fh.read(buf, 0, buf.length, 0);
    } finally {
      await fh.close();
    }
    const size = jpegSize(buf) || { w: 1920, h: 1080 };
    return { kind: "image", ...size };
  }
  if (ext === ".mp4" || ext === ".mov" || ext === ".m4v") {
    const sample = await readEnds(filePath, stat.size, 8 * 1024 * 1024);
    const box = readTkhd(sample);
    return {
      kind: "video",
      durationMs: readMvhd(sample),
      w: box?.w || 1920,
      h: box?.h || 1080,
    };
  }
  return { kind: "other" };
}
