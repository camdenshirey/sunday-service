/* Browser engine for the Sunday Service page. No PowerShell and no server. */
const Sunday = (() => {
  const SIG_LOCAL = 0x04034b50;
  const SIG_CENTRAL = 0x02014b50;
  const SIG_EOCD = 0x06054b50;
  const SIG_ZIP64_EOCD = 0x06064b50;
  const SIG_ZIP64_LOCATOR = 0x07064b50;
  const ZIP64 = 0xffffffff;
  const textEncoder = new TextEncoder();
  const textDecoder = new TextDecoder();
  const serializer = new XMLSerializer();

  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();

  const CP1252_FROM_UNICODE = new Map([
    [0x20ac, 0x80], [0x201a, 0x82], [0x0192, 0x83], [0x201e, 0x84], [0x2026, 0x85],
    [0x2020, 0x86], [0x2021, 0x87], [0x02c6, 0x88], [0x2030, 0x89], [0x0160, 0x8a],
    [0x2039, 0x8b], [0x0152, 0x8c], [0x017d, 0x8e], [0x2018, 0x91], [0x2019, 0x92],
    [0x201c, 0x93], [0x201d, 0x94], [0x2022, 0x95], [0x2013, 0x96], [0x2014, 0x97],
    [0x02dc, 0x98], [0x2122, 0x99], [0x0161, 0x9a], [0x203a, 0x9b], [0x0153, 0x9c],
    [0x017e, 0x9e], [0x0178, 0x9f],
  ]);
  const CP1252_TO_UNICODE = new Map([...CP1252_FROM_UNICODE].map(([uni, byte]) => [byte, uni]));

  let current = null;

  function u16(bytes, offset) {
    return bytes[offset] | (bytes[offset + 1] << 8);
  }
  function u32(bytes, offset) {
    return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
  }
  function u64(bytes, offset) {
    return u32(bytes, offset + 4) * 0x100000000 + u32(bytes, offset);
  }
  function setU16(bytes, offset, value) {
    bytes[offset] = value & 255;
    bytes[offset + 1] = (value >> 8) & 255;
  }
  function setU32(bytes, offset, value) {
    bytes[offset] = value & 255;
    bytes[offset + 1] = (value >> 8) & 255;
    bytes[offset + 2] = (value >> 16) & 255;
    bytes[offset + 3] = (value >> 24) & 255;
  }
  function setU64(bytes, offset, value) {
    const big = BigInt(value);
    for (let i = 0; i < 8; i++) bytes[offset + i] = Number((big >> BigInt(8 * i)) & 0xffn);
  }
  function concat(parts) {
    const length = parts.reduce((sum, part) => sum + part.length, 0);
    const out = new Uint8Array(length);
    let offset = 0;
    for (const part of parts) {
      out.set(part, offset);
      offset += part.length;
    }
    return out;
  }
  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  async function crc32File(file) {
    let c = 0xffffffff;
    let size = 0;
    const chunk = 1024 * 1024;
    for (let offset = 0; offset < file.size; offset += chunk) {
      const bytes = new Uint8Array(await file.slice(offset, Math.min(file.size, offset + chunk)).arrayBuffer());
      for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
      size += bytes.length;
    }
    return { crc: (c ^ 0xffffffff) >>> 0, size };
  }
  async function readRange(file, start, length) {
    const buffer = await file.slice(start, start + length).arrayBuffer();
    return new Uint8Array(buffer);
  }
  function findSignature(bytes, signature) {
    for (let i = bytes.length - 4; i >= 0; i--) {
      if (u32(bytes, i) === signature) return i;
    }
    return -1;
  }
  function readZip64Extra(bytes, offset, length, uncomp, comp, localOffset) {
    let cursor = offset;
    const end = offset + length;
    while (cursor + 4 <= end) {
      const id = u16(bytes, cursor);
      const size = u16(bytes, cursor + 2);
      if (id === 1) {
        let field = cursor + 4;
        if (uncomp === ZIP64) {
          uncomp = u64(bytes, field);
          field += 8;
        }
        if (comp === ZIP64) {
          comp = u64(bytes, field);
          field += 8;
        }
        if (localOffset === ZIP64 && field + 8 <= cursor + 4 + size) localOffset = u64(bytes, field);
      }
      cursor += 4 + size;
    }
    return { uncomp, comp, localOffset };
  }

  async function openZip(file) {
    const tailLen = Math.min(file.size, 70 * 1024);
    const tail = await readRange(file, file.size - tailLen, tailLen);
    const eocd = findSignature(tail, SIG_EOCD);
    if (eocd < 0) throw new Error("This file is not a ProPresenter playlist bundle.");
    let cdSize = u32(tail, eocd + 12);
    let cdOffset = u32(tail, eocd + 16);
    if (cdOffset === ZIP64 || cdSize === ZIP64) {
      const locator = findSignature(tail, SIG_ZIP64_LOCATOR);
      if (locator < 0) throw new Error("Could not read the playlist bundle directory.");
      const z64 = u64(tail, locator + 8);
      const record = await readRange(file, z64, 80);
      if (u32(record, 0) !== SIG_ZIP64_EOCD) throw new Error("Could not read the playlist bundle directory.");
      cdSize = u64(record, 40);
      cdOffset = u64(record, 48);
    }
    const cd = await readRange(file, cdOffset, cdSize);
    const entries = [];
    let index = 0;
    while (index + 46 <= cd.length && u32(cd, index) === SIG_CENTRAL) {
      const flags = u16(cd, index + 8);
      const method = u16(cd, index + 10);
      const time = u16(cd, index + 12);
      const date = u16(cd, index + 14);
      const crc = u32(cd, index + 16);
      let comp = u32(cd, index + 20);
      let uncomp = u32(cd, index + 24);
      const nameLen = u16(cd, index + 28);
      const extraLen = u16(cd, index + 30);
      const commentLen = u16(cd, index + 32);
      let localOffset = u32(cd, index + 42);
      const name = cd.slice(index + 46, index + 46 + nameLen);
      ({ uncomp, comp, localOffset } = readZip64Extra(cd, index + 46 + nameLen, extraLen, uncomp, comp, localOffset));
      const header = await readRange(file, localOffset, 30);
      if (u32(header, 0) !== SIG_LOCAL) throw new Error(`Bad zip entry: ${textDecoder.decode(name)}`);
      const localNameLen = u16(header, 26);
      const localExtraLen = u16(header, 28);
      entries.push({
        name,
        nameString: textDecoder.decode(name),
        flags,
        method,
        time,
        date,
        crc,
        size: uncomp,
        localOffset,
        dataOffset: localOffset + 30 + localNameLen + localExtraLen,
      });
      index += 46 + nameLen + extraLen + commentLen;
    }
    if (!entries.length) throw new Error("The playlist bundle is empty.");
    return { file, entries };
  }

  async function readEntryText(zip, entry) {
    if (entry.method !== 0) throw new Error(`Compressed entries are not supported (${entry.nameString}).`);
    const bytes = await readRange(zip.file, entry.dataOffset, entry.size);
    return textDecoder.decode(bytes);
  }

  function dosNow() {
    const date = new Date();
    return {
      time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
      date: ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
    };
  }
  function zip64Extra(size, localOffset) {
    const extra = new Uint8Array(28);
    setU16(extra, 0, 1);
    setU16(extra, 2, 24);
    setU64(extra, 4, size);
    setU64(extra, 12, size);
    setU64(extra, 20, localOffset);
    return extra;
  }
  function localHeader(name, part, localOffset) {
    const extra = zip64Extra(part.size, localOffset);
    const header = new Uint8Array(30);
    setU32(header, 0, SIG_LOCAL);
    setU16(header, 4, 45);
    setU16(header, 6, part.flags || 0);
    setU16(header, 10, part.time);
    setU16(header, 12, part.date);
    setU32(header, 14, part.crc >>> 0);
    setU32(header, 18, ZIP64);
    setU32(header, 22, ZIP64);
    setU16(header, 26, name.length);
    setU16(header, 28, extra.length);
    return concat([header, name, extra]);
  }
  function centralHeader(name, part) {
    const extra = zip64Extra(part.size, part.localOffset);
    const header = new Uint8Array(46);
    setU32(header, 0, SIG_CENTRAL);
    setU16(header, 4, 798);
    setU16(header, 6, 45);
    setU16(header, 8, part.flags || 0);
    setU16(header, 12, part.time);
    setU16(header, 14, part.date);
    setU32(header, 16, part.crc >>> 0);
    setU32(header, 20, ZIP64);
    setU32(header, 24, ZIP64);
    setU16(header, 28, name.length);
    setU16(header, 30, extra.length);
    setU32(header, 42, ZIP64);
    return concat([header, name, extra]);
  }

  async function writeStoredZip(writable, parts, onProgress) {
    let offset = 0;
    const centrals = [];
    for (let index = 0; index < parts.length; index++) {
      const part = parts[index];
      if (part.time == null || part.date == null) {
        const dos = dosNow();
        part.time ??= dos.time;
        part.date ??= dos.date;
      }
      part.localOffset = offset;
      const header = localHeader(part.name, part, part.localOffset);
      await writable.write(header);
      offset += header.length;
      if (part.buffer) {
        await writable.write(part.buffer);
        offset += part.buffer.length;
      } else if (part.file) {
        const chunk = 8 * 1024 * 1024;
        for (let start = 0; start < part.size; start += chunk) {
          const take = Math.min(chunk, part.size - start);
          const bytes = await readRange(part.file, part.fileStart + start, take);
          await writable.write(bytes);
          offset += bytes.length;
        }
      } else {
        throw new Error("Missing playlist data while exporting.");
      }
      centrals.push(centralHeader(part.name, part));
      if (onProgress) onProgress(index + 1, parts.length);
    }
    const directory = concat(centrals);
    const cdOffset = offset;
    await writable.write(directory);
    offset += directory.length;
    const z64 = new Uint8Array(56);
    setU32(z64, 0, SIG_ZIP64_EOCD);
    setU64(z64, 4, 44);
    setU16(z64, 12, 798);
    setU16(z64, 14, 45);
    setU64(z64, 24, parts.length);
    setU64(z64, 32, parts.length);
    setU64(z64, 40, directory.length);
    setU64(z64, 48, cdOffset);
    const z64Offset = offset;
    await writable.write(z64);
    offset += z64.length;
    const locator = new Uint8Array(20);
    setU32(locator, 0, SIG_ZIP64_LOCATOR);
    setU64(locator, 8, z64Offset);
    setU32(locator, 16, 1);
    await writable.write(locator);
    const eocd = new Uint8Array(22);
    setU32(eocd, 0, SIG_EOCD);
    const count = parts.length > 0xffff ? 0xffff : parts.length;
    setU16(eocd, 8, count);
    setU16(eocd, 10, count);
    setU32(eocd, 12, directory.length > ZIP64 ? ZIP64 : directory.length);
    setU32(eocd, 16, cdOffset > ZIP64 ? ZIP64 : cdOffset);
    await writable.write(eocd);
  }

  function cp1252Char(byte) {
    if (byte < 0x80 || byte >= 0xa0) return String.fromCharCode(byte);
    const uni = CP1252_TO_UNICODE.get(byte);
    return uni == null ? "" : String.fromCharCode(uni);
  }
  function decodeRtfBody(body) {
    let out = "";
    for (let i = 0; i < body.length; i++) {
      const c = body[i];
      if (c === "\n" || c === "\r" || c === "{" || c === "}") continue;
      if (c !== "\\") {
        out += c;
        continue;
      }
      const next = body[i + 1];
      if (next === "\\" || next === "{" || next === "}") {
        out += next;
        i += 1;
        continue;
      }
      if (next === "'") {
        const byte = Number.parseInt(body.slice(i + 2, i + 4), 16);
        if (!Number.isNaN(byte)) out += cp1252Char(byte);
        i += 3;
        continue;
      }
      if (next === "u" && /[-0-9]/.test(body[i + 2] || "")) {
        let j = i + 2;
        let num = "";
        if (body[j] === "-") {
          num = "-";
          j += 1;
        }
        while (j < body.length && body[j] >= "0" && body[j] <= "9") {
          num += body[j];
          j += 1;
        }
        let code = Number.parseInt(num, 10);
        if (code < 0) code += 65536;
        out += String.fromCodePoint(code);
        if (body[j] === " ") j += 1;
        else if (body[j] && body[j] !== "\\" && body[j] !== "{" && body[j] !== "}") j += 1;
        i = j - 1;
        continue;
      }
      let j = i + 1;
      while (j < body.length && /[a-zA-Z]/.test(body[j])) j += 1;
      const word = body.slice(i + 1, j);
      let k = j;
      if (body[k] === "-") k += 1;
      while (k < body.length && body[k] >= "0" && body[k] <= "9") k += 1;
      if (body[k] === " ") k += 1;
      if (word === "par" || word === "line") out += "\n";
      i = k - 1;
    }
    return out.replace(/\n+$/g, "");
  }
  function encodeChar(code) {
    if (code === 0x5c) return "\\\\";
    if (code === 0x7b) return "\\{";
    if (code === 0x7d) return "\\}";
    if (code === 0x0a) return "\\par ";
    if (code < 0x80) return String.fromCharCode(code);
    let byte = null;
    if (code >= 0xa0 && code <= 0xff) byte = code;
    else if (CP1252_FROM_UNICODE.has(code)) byte = CP1252_FROM_UNICODE.get(code);
    if (byte != null) return `\\'${byte.toString(16).padStart(2, "0")}`;
    const signed = code > 32767 ? code - 65536 : code;
    return `\\u${signed}?`;
  }
  function encodeRtfBody(text) {
    let out = "";
    for (const char of text.replace(/\r\n/g, "\n").replace(/\r/g, "\n")) out += encodeChar(char.codePointAt(0));
    return out;
  }
  function rtfToPlain(rtf) {
    const re = /\\cf\d+ ?/g;
    let last = null;
    let match;
    while ((match = re.exec(rtf))) last = match;
    if (!last) return null;
    const start = last.index + last[0].length;
    const end = rtf.lastIndexOf("}");
    if (end < start) return null;
    return { prefix: rtf.slice(0, start), plain: decodeRtfBody(rtf.slice(start, end)), suffix: rtf.slice(end) };
  }
  function bytesToBase64(bytes) {
    let binary = "";
    const step = 0x2000;
    for (let i = 0; i < bytes.length; i += step) {
      const slice = bytes.subarray(i, i + step);
      binary += String.fromCharCode.apply(null, slice);
    }
    return btoa(binary);
  }
  function decodeRtfBase64(b64) {
    const binary = atob(b64.replace(/\s+/g, ""));
    return rtfToPlain(binary);
  }
  function encodeRtfBase64(rtf) {
    const bytes = new Uint8Array(rtf.length);
    for (let i = 0; i < rtf.length; i++) bytes[i] = rtf.charCodeAt(i) & 255;
    return bytesToBase64(bytes);
  }

  function parseXml(xml) {
    const doc = new DOMParser().parseFromString(xml, "text/xml");
    const error = doc.getElementsByTagName("parsererror")[0];
    if (error) throw new Error("Could not read a ProPresenter file in this playlist.");
    return doc;
  }
  function elements(node) {
    const out = [];
    if (!node?.childNodes) return out;
    for (let i = 0; i < node.childNodes.length; i++) {
      if (node.childNodes[i].nodeType === 1) out.push(node.childNodes[i]);
    }
    return out;
  }
  function nodeList(nodes) {
    const out = [];
    for (let i = 0; i < nodes.length; i++) out.push(nodes[i]);
    return out;
  }
  function namedArray(parent, ivar) {
    return elements(parent).find((el) => el.nodeName === "array" && el.getAttribute("rvXMLIvarName") === ivar) || null;
  }
  function serviceNode(doc) {
    const nodes = doc.getElementsByTagName("RVPlaylistNode");
    for (let i = 0; i < nodes.length; i++) {
      if (nodes[i].getAttribute("type") === "3") return nodes[i];
    }
    return null;
  }
  function cueNodes(service) {
    const list = namedArray(service, "children");
    if (!list) return [];
    return elements(list).filter((el) => el.nodeName === "RVHeaderCue" || el.nodeName === "RVDocumentCue" || el.nodeName === "RVMediaCue");
  }
  function fileBase(filePath) {
    const normalized = String(filePath || "").replace(/\\/g, "/");
    const base = normalized.slice(normalized.lastIndexOf("/") + 1);
    try {
      return decodeURIComponent(base);
    } catch {
      return base;
    }
  }
  function zipPathFromFileUrl(url) {
    if (!url || !url.startsWith("file://")) return "";
    try {
      return decodeURIComponent(url.slice("file://".length));
    } catch {
      return url.slice("file://".length);
    }
  }
  function fileUrlFromZipPath(zipPath) {
    return `file://${zipPath.split("/").map((part) => encodeURIComponent(part)).join("/")}`;
  }
  function rgbaToHex(value) {
    const parts = String(value || "0 0 0 1").trim().split(/\s+/).map(Number);
    const channel = (n) => Math.round(Math.min(1, Math.max(0, Number.isFinite(n) ? n : 0)) * 255).toString(16).padStart(2, "0");
    return `#${channel(parts[0])}${channel(parts[1])}${channel(parts[2])}`;
  }
  function hexToRgba(hex) {
    const raw = String(hex || "#000000").replace("#", "");
    const full = raw.length === 3 ? raw.split("").map((c) => c + c).join("") : raw.padEnd(6, "0");
    const channel = (start) => (Number.parseInt(full.slice(start, start + 2), 16) / 255).toString();
    return `${channel(0)} ${channel(2)} ${channel(4)} 1`;
  }
  function newUuid() {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`.toUpperCase();
  }
  function timestamp() {
    const date = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const tz = -date.getTimezoneOffset();
    const sign = tz >= 0 ? "+" : "-";
    const absolute = Math.abs(tz);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`;
  }
  function textNodes(slide) {
    const bucket = namedArray(slide, "displayElements");
    if (!bucket) return [];
    return elements(bucket).filter((el) => el.nodeName === "RVTextElement");
  }
  function readSlideText(textElement) {
    const node = elements(textElement).find((el) => el.nodeName === "NSString" && el.getAttribute("rvXMLIvarName") === "RTFData");
    if (!node) return null;
    const decoded = decodeRtfBase64(node.textContent || "");
    if (!decoded) return null;
    return { id: textElement.getAttribute("UUID"), text: decoded.plain, caps: textElement.getAttribute("useAllCaps") === "true", parts: decoded, node };
  }
  function writeSlideText(record, plain) {
    if (!record || record.text === plain) return;
    record.node.textContent = encodeRtfBase64(record.parts.prefix + encodeRtfBody(plain) + record.parts.suffix);
    record.text = plain;
    record.parts = decodeRtfBase64(record.node.textContent);
  }
  function slideMedia(slide) {
    const image = slide.getElementsByTagName("RVImageElement")[0] || null;
    const video = slide.getElementsByTagName("RVVideoElement")[0] || null;
    const element = image || video;
    if (!element) return null;
    const cue = element.parentNode?.nodeName === "RVMediaCue" ? element.parentNode : null;
    return {
      element,
      cue,
      kind: image ? "image" : "video",
      zipPath: zipPathFromFileUrl(element.getAttribute("source") || ""),
      name: cue?.getAttribute("displayName") || element.getAttribute("displayName") || "",
    };
  }
  function presentationSlides(doc) {
    const groups = doc.getElementsByTagName("RVSlideGrouping");
    const slides = [];
    for (let g = 0; g < groups.length; g++) {
      const bucket = namedArray(groups[g], "slides");
      if (!bucket) continue;
      for (const slide of elements(bucket)) {
        if (slide.nodeName === "RVDisplaySlide") slides.push(slide);
      }
    }
    return slides;
  }
  function describeSlide(slide) {
    const media = slideMedia(slide);
    return {
      id: slide.getAttribute("UUID"),
      groupId: slide.parentNode?.parentNode?.getAttribute("uuid") || "",
      label: slide.getAttribute("label") || "",
      mediaKind: media?.kind || "none",
      mediaName: media?.name || "",
      mediaPath: media?.zipPath || "",
      texts: textNodes(slide).map(readSlideText).filter(Boolean).map(({ id, text, caps }) => ({ id, text, caps })),
    };
  }
  function groupBuckets(doc) {
    const groups = doc.getElementsByTagName("RVSlideGrouping");
    const buckets = [];
    for (let i = 0; i < groups.length; i++) {
      const bucket = namedArray(groups[i], "slides");
      if (bucket) buckets.push({ id: groups[i].getAttribute("uuid"), bucket, group: groups[i] });
    }
    return buckets;
  }
  function applySlides(doc, slides) {
    if (!slides?.length) return;
    const buckets = groupBuckets(doc);
    const byId = new Map(presentationSlides(doc).map((slide) => [slide.getAttribute("UUID"), slide]));
    const wanted = new Set(slides.map((slide) => slide.id));
    for (const slide of presentationSlides(doc)) {
      if (!wanted.has(slide.getAttribute("UUID"))) slide.parentNode.removeChild(slide);
    }
    for (const { bucket } of buckets) {
      for (const child of elements(bucket)) {
        if (child.nodeName === "RVDisplaySlide") bucket.removeChild(child);
      }
    }
    const fallback = buckets[0]?.bucket;
    for (const spec of slides) {
      const slide = byId.get(spec.id);
      if (!slide) continue;
      if (spec.label != null) slide.setAttribute("label", spec.label);
      const texts = new Map(textNodes(slide).map((el) => [el.getAttribute("UUID"), readSlideText(el)]));
      for (const text of spec.texts || []) writeSlideText(texts.get(text.id), text.text);
      const home = buckets.find((item) => item.id === spec.groupId)?.bucket || fallback;
      home?.appendChild(slide);
    }
  }
  function retargetIds(node) {
    const map = new Map();
    const all = [node, ...nodeList(node.getElementsByTagName("*"))];
    for (const el of all) {
      for (const attr of ["UUID", "uuid"]) {
        const value = el.getAttribute?.(attr);
        if (!value || !/^[0-9A-F-]{36}$/i.test(value)) continue;
        if (!map.has(value)) map.set(value, newUuid());
        el.setAttribute(attr, map.get(value));
      }
    }
    for (const el of all) {
      for (const attr of ["nextCueUUID", "timerUUID"]) {
        const value = el.getAttribute?.(attr);
        if (value && map.has(value)) el.setAttribute(attr, map.get(value));
      }
    }
  }
  function serializePlaylist(doc) {
    let xml = serializer.serializeToString(doc).replace(/^\uFEFF/, "");
    if (!xml.startsWith("<?xml")) xml = `<?xml version="1.0" encoding="utf-8" standalone="yes"?>\n${xml}`;
    if (!xml.endsWith("\n")) xml += "\n";
    return xml;
  }
  function serializePro6(doc) {
    return serializer.serializeToString(doc).replace(/^\uFEFF/, "").replace(/^<\?xml[^?]*\?>\s*/, "");
  }
  function safeFileName(name) {
    const base = String(name || "song").split(/[/\\]/).pop().replace(/[\\/:*?"<>|]/g, "-").trim();
    return base || "song.pro6";
  }
  function fileStem(name) {
    const base = safeFileName(name);
    const dot = base.lastIndexOf(".");
    return dot > 0 ? base.slice(0, dot) : base;
  }
  function fileExt(name) {
    const base = safeFileName(name);
    const dot = base.lastIndexOf(".");
    return dot >= 0 ? base.slice(dot) : "";
  }

  function requireSession() {
    if (!current) throw new Error("Choose a playlist first.");
    return current;
  }
  function activeService() {
    return serviceNode(current.playlistDoc);
  }
  function documentForCue(cue) {
    return current.documents.get(fileBase(cue.getAttribute("filePath") || "")) || null;
  }
  function mediaUrlFor(zipPath) {
    if (!zipPath || !current) return "";
    if (current.urls.has(zipPath)) return current.urls.get(zipPath);
    const extra = current.extras.find((item) => item.zipPath === zipPath);
    let blob = null;
    if (extra) {
      if (extra.file.size > 12 * 1024 * 1024) return "";
      blob = extra.file;
    } else {
      const entry = current.zip.entries.find((item) => item.nameString === zipPath);
      if (!entry || entry.size > 12 * 1024 * 1024) return "";
      const type = entry.nameString.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
      blob = current.file.slice(entry.dataOffset, entry.dataOffset + entry.size, type);
    }
    if (typeof URL === "undefined" || !URL.createObjectURL || typeof Blob === "undefined" || !(blob instanceof Blob)) return "";
    const url = URL.createObjectURL(blob);
    current.urls.set(zipPath, url);
    return url;
  }
  function describeCue(cue) {
    const item = { id: cue.getAttribute("UUID"), kind: cue.nodeName === "RVHeaderCue" ? "header" : cue.nodeName === "RVDocumentCue" ? "document" : "media", name: cue.getAttribute("displayName") || "" };
    if (item.kind === "header") item.color = rgbaToHex(cue.getAttribute("color"));
    if (item.kind === "document") {
      const record = documentForCue(cue);
      item.fileName = fileBase(cue.getAttribute("filePath") || "");
      item.missing = !record;
      item.slides = record ? presentationSlides(record.doc).map(describeSlide).map((slide) => ({ ...slide, mediaUrl: mediaUrlFor(slide.mediaPath) })) : [];
    }
    if (item.kind === "media") {
      const element = cue.getElementsByTagName("RVVideoElement")[0] || cue.getElementsByTagName("RVImageElement")[0];
      const zipPath = zipPathFromFileUrl(element?.getAttribute("source") || "");
      item.mediaKind = element?.nodeName === "RVImageElement" ? "image" : "video";
      item.mediaName = zipPath.split("/").pop() || "";
      item.mediaUrl = mediaUrlFor(zipPath);
    }
    return item;
  }
  function getModel() {
    if (!current) return null;
    const service = activeService();
    return {
      fileName: current.fileName,
      playlistName: service?.getAttribute("displayName") || "Service",
      items: cueNodes(service).map(describeCue),
    };
  }
  function cueById(id) {
    return cueNodes(activeService()).find((cue) => cue.getAttribute("UUID") === id) || null;
  }
  function insertAfter(node, afterId) {
    const list = namedArray(activeService(), "children");
    const after = afterId ? cueById(afterId) : null;
    if (after?.nextSibling) list.insertBefore(node, after.nextSibling);
    else list.appendChild(node);
  }
  function libraryFolder() {
    const cue = cueNodes(activeService()).find((item) => item.nodeName === "RVDocumentCue");
    const filePath = cue?.getAttribute("filePath") || "~/Documents/ProPresenter6/Untitled.pro6";
    const normalized = filePath.replace(/\\/g, "/");
    return normalized.slice(0, normalized.lastIndexOf("/") + 1);
  }
  function mediaRoot() {
    const hit = current.zip.entries.find((entry) => entry.nameString.includes("/Desktop/ProPresenter/"));
    if (!hit) return "/Users/nlcrussellville/Desktop/ProPresenter";
    const marker = "/Desktop/ProPresenter/";
    return hit.nameString.slice(0, hit.nameString.indexOf(marker) + "/Desktop/ProPresenter".length);
  }
  function uniqueName(fileName, taken) {
    if (!taken.has(fileName)) return fileName;
    const ext = fileExt(fileName);
    const stem = fileStem(fileName);
    let n = 2;
    while (taken.has(`${stem} ${n}${ext}`)) n += 1;
    return `${stem} ${n}${ext}`;
  }

  function updateModel(payload) {
    const session = requireSession();
    const service = activeService();
    if (payload.playlistName) service.setAttribute("displayName", payload.playlistName);
    const list = namedArray(service, "children");
    const existing = cueNodes(service);
    const byId = new Map(existing.map((cue) => [cue.getAttribute("UUID"), cue]));
    const wanted = payload.items || [];
    const wantedIds = new Set(wanted.map((item) => item.id));
    for (const cue of existing) {
      if (!wantedIds.has(cue.getAttribute("UUID"))) list.removeChild(cue);
    }
    for (const cue of elements(list)) {
      if (byId.has(cue.getAttribute("UUID"))) list.removeChild(cue);
    }
    for (const spec of wanted) {
      const cue = byId.get(spec.id);
      if (!cue) continue;
      if (spec.name != null) cue.setAttribute("displayName", spec.name);
      if (cue.nodeName === "RVHeaderCue" && spec.color && rgbaToHex(cue.getAttribute("color")).toLowerCase() !== spec.color.toLowerCase()) {
        cue.setAttribute("color", hexToRgba(spec.color));
      }
      if (cue.nodeName === "RVDocumentCue" && spec.slides) {
        const record = documentForCue(cue);
        if (record) applySlides(record.doc, spec.slides);
      }
      list.appendChild(cue);
    }
    return getModel();
  }

  function addHeader({ name = "SECTION", color = "#334155", afterId } = {}) {
    requireSession();
    const template = cueNodes(activeService()).find((cue) => cue.nodeName === "RVHeaderCue");
    let cue;
    if (template) {
      cue = template.cloneNode(true);
      retargetIds(cue);
    } else {
      cue = parseXml(`<RVHeaderCue UUID="${newUuid()}" displayName="SECTION" actionType="0" enabled="false" timeStamp="0.000000" delayTime="0.000000" duration="0:00:00" endTime="--:--:--" timerType="0" countDownToTimeFormat="0" allowOverrun="false" color="0 0 0 1" timerUUID=""/>`).documentElement;
      cue = current.playlistDoc.importNode(cue, true);
    }
    cue.setAttribute("displayName", name);
    cue.setAttribute("color", hexToRgba(color));
    insertAfter(cue, afterId);
    return getModel();
  }

  async function rememberUpload(file) {
    const info = await inspectMedia(file);
    const hashed = await crc32File(file);
    const taken = new Set([...current.zip.entries.map((entry) => entry.nameString), ...current.extras.map((extra) => extra.zipPath)]);
    const zipPath = `${mediaRoot()}/${uniqueName(safeFileName(file.name), new Set([...taken].map((item) => item.split("/").pop())))}`;
    current.extras.push({ zipPath, file, crc: hashed.crc, size: hashed.size, info });
    return current.extras.at(-1);
  }
  async function addMedia(file, afterId) {
    requireSession();
    const template = cueNodes(activeService()).find((cue) => cue.nodeName === "RVMediaCue");
    if (!template) throw new Error("This playlist has no video cue to copy.");
    const upload = await rememberUpload(file);
    if (upload.info.kind !== "video") {
      current.extras.pop();
      throw new Error("Playlist videos need an mp4 or mov file. Songs should be .pro6 files.");
    }
    const cue = template.cloneNode(true);
    retargetIds(cue);
    const display = fileStem(file.name);
    cue.setAttribute("displayName", display);
    const element = cue.getElementsByTagName("RVVideoElement")[0] || cue.getElementsByTagName("RVImageElement")[0];
    if (element) applyMediaFile(element, upload.info, upload.zipPath);
    insertAfter(cue, afterId);
    return { model: getModel(), durationUnknown: !upload.info.durationMs };
  }
  function applyMediaFile(element, info, zipPath) {
    element.setAttribute("source", fileUrlFromZipPath(zipPath));
    if (info.w && info.h) {
      element.setAttribute("naturalSize", `{${info.w}, ${info.h}}`);
      const rect = elements(element).find((el) => el.nodeName === "RVRect3D");
      if (rect) rect.textContent = `{0 0 0 ${info.w} ${info.h}}`;
    }
    if (info.kind === "video") {
      const duration = info.durationMs || 600000;
      element.setAttribute("inPoint", "0");
      element.setAttribute("outPoint", String(duration));
      element.setAttribute("endPoint", String(duration));
      element.setAttribute("timeScale", "1000");
    }
  }

  async function addSong(file, afterId) {
    requireSession();
    const originalName = safeFileName(file.name);
    if (!originalName.toLowerCase().endsWith(".pro6")) throw new Error("Choose a ProPresenter 6 song file ending in .pro6.");
    const xml = await file.text();
    const doc = parseXml(xml);
    if (!doc.getElementsByTagName("RVPresentationDocument")[0]) throw new Error("That file is not a ProPresenter 6 song.");
    const taken = new Set([...current.documents.keys(), ...cueNodes(activeService()).filter((cue) => cue.nodeName === "RVDocumentCue").map((cue) => fileBase(cue.getAttribute("filePath")))]);
    const fileName = uniqueName(originalName, taken);
    const template = cueNodes(activeService()).find((cue) => cue.nodeName === "RVDocumentCue");
    let cue;
    if (template) {
      cue = template.cloneNode(true);
      retargetIds(cue);
    } else {
      const fragment = parseXml(`<RVDocumentCue UUID="${newUuid()}" displayName="Song" actionType="0" enabled="false" timeStamp="0.000000" delayTime="0.000000" filePath="~/Documents/ProPresenter6/Song.pro6" selectedArrangementID=""/>`);
      cue = current.playlistDoc.importNode(fragment.documentElement, true);
    }
    cue.setAttribute("displayName", fileStem(fileName));
    cue.setAttribute("filePath", `${libraryFolder()}${fileName}`);
    cue.setAttribute("selectedArrangementID", "");
    current.documents.set(fileName, { doc, entry: null });
    insertAfter(cue, afterId);
    const model = getModel();
    return { model, id: cue.getAttribute("UUID") };
  }

  function addSlide(cueId, afterSlideId) {
    requireSession();
    const cue = cueById(cueId);
    const record = cue && documentForCue(cue);
    if (!record) throw new Error("Open a presentation first.");
    const slides = presentationSlides(record.doc);
    const template = (afterSlideId && slides.find((slide) => slide.getAttribute("UUID") === afterSlideId)) || slides[slides.length - 1];
    if (!template) throw new Error("This presentation has no slide to copy.");
    const copy = template.cloneNode(true);
    retargetIds(copy);
    copy.setAttribute("label", "New");
    for (const textElement of nodeList(copy.getElementsByTagName("RVTextElement"))) {
      const ns = elements(textElement).find((el) => el.nodeName === "NSString" && el.getAttribute("rvXMLIvarName") === "RTFData");
      const decoded = ns && decodeRtfBase64(ns.textContent || "");
      if (decoded) ns.textContent = encodeRtfBase64(decoded.prefix + decoded.suffix);
    }
    if (template.nextSibling) template.parentNode.insertBefore(copy, template.nextSibling);
    else template.parentNode.appendChild(copy);
    return getModel();
  }
  function findImageCue(preferDoc) {
    const docs = [];
    if (preferDoc) docs.push(preferDoc);
    for (const record of current.documents.values()) {
      if (record.doc !== preferDoc) docs.push(record.doc);
    }
    for (const doc of docs) {
      for (const slide of presentationSlides(doc)) {
        const media = slideMedia(slide);
        if (media?.kind === "image" && media.cue) return media.cue;
      }
    }
    return null;
  }

  async function replaceSlidePicture(cueId, slideId, file) {
    requireSession();
    const ext = fileExt(file.name).toLowerCase();
    if (ext !== ".jpg" && ext !== ".jpeg" && ext !== ".png") throw new Error("Choose a jpg or png picture.");
    const upload = await rememberUpload(file);
    if (upload.info.kind !== "image") {
      current.extras.pop();
      throw new Error("Choose a jpg or png picture.");
    }
    const record = documentForCue(cueById(cueId) || {});
    if (!record) throw new Error("Open a song or presentation first.");
    const slide = presentationSlides(record.doc).find((item) => item.getAttribute("UUID") === slideId);
    if (!slide) throw new Error("That slide is no longer in the presentation.");
    let media = slideMedia(slide);
    if (!media || media.kind !== "image") {
      const template = findImageCue(record.doc);
      if (!template) throw new Error("This playlist has no picture slide to copy.");
      const cue = template.ownerDocument === slide.ownerDocument ? template.cloneNode(true) : slide.ownerDocument.importNode(template, true);
      retargetIds(cue);
      const display = namedArray(slide, "displayElements");
      if (display) slide.insertBefore(cue, display);
      else slide.appendChild(cue);
      media = slideMedia(slide);
    }
    const displayName = fileStem(file.name);
    slide.setAttribute("label", displayName);
    if (media.cue) media.cue.setAttribute("displayName", displayName);
    media.element.setAttribute("source", fileUrlFromZipPath(upload.zipPath));
    media.element.setAttribute("format", upload.info.format || "JPEG image");
    if (upload.info.w && upload.info.h) {
      media.element.setAttribute("naturalSize", `{${upload.info.w}, ${upload.info.h}}`);
      const rect = elements(media.element).find((el) => el.nodeName === "RVRect3D");
      const numbers = (rect?.textContent || "").match(/-?\d+(?:\.\d+)?/g) || [];
      const width = Number(numbers[3] || 0);
      const height = Number(numbers[4] || 0);
      if (rect && (width > 0 || height > 0)) rect.textContent = `{0 0 0 ${upload.info.w} ${upload.info.h}}`;
    }
    const cached = current.urls.get(upload.zipPath);
    if (cached) {
      URL.revokeObjectURL?.(cached);
      current.urls.delete(upload.zipPath);
    }
    return getModel();
  }

  function removeSlide(cueId, slideId) {
    requireSession();
    const record = documentForCue(cueById(cueId) || {});
    if (!record) throw new Error("Open a presentation first.");
    const slides = presentationSlides(record.doc);
    if (slides.length < 2) throw new Error("A presentation needs at least one slide.");
    const slide = slides.find((item) => item.getAttribute("UUID") === slideId);
    if (!slide) throw new Error("That slide is no longer in the presentation.");
    slide.parentNode.removeChild(slide);
    return getModel();
  }

  function referencedNames() {
    const media = new Set();
    const documents = new Set();
    for (const cue of cueNodes(activeService())) {
      if (cue.nodeName === "RVDocumentCue") documents.add(fileBase(cue.getAttribute("filePath") || ""));
      if (cue.nodeName === "RVMediaCue") {
        const element = cue.getElementsByTagName("RVVideoElement")[0] || cue.getElementsByTagName("RVImageElement")[0];
        const zipPath = zipPathFromFileUrl(element?.getAttribute("source") || "");
        if (zipPath) media.add(zipPath);
      }
    }
    for (const name of documents) {
      const record = current.documents.get(name);
      if (!record) continue;
      for (const slide of presentationSlides(record.doc)) {
        const path = slideMedia(slide)?.zipPath;
        if (path) media.add(path);
      }
    }
    return { media, documents };
  }

  async function exportParts() {
    const session = requireSession();
    const service = activeService();
    if (service?.getAttribute("modifiedDate") != null) service.setAttribute("modifiedDate", timestamp());
    const root = session.playlistDoc.getElementsByTagName("RVPlaylistNode")[0];
    if (root?.getAttribute("modifiedDate") != null) root.setAttribute("modifiedDate", timestamp());
    const used = referencedNames();
    const xml = new Map();
    xml.set("data.pro6pl", textEncoder.encode(serializePlaylist(session.playlistDoc)));
    for (const name of used.documents) {
      const record = session.documents.get(name);
      if (!record) continue;
      const presentation = record.doc.getElementsByTagName("RVPresentationDocument")[0];
      if (presentation) presentation.setAttribute("lastDateUsed", timestamp());
      xml.set(name, textEncoder.encode(serializePro6(record.doc)));
    }
    const parts = [];
    for (const entry of session.zip.entries) {
      const isDocument = used.documents.has(entry.nameString);
      const isMedia = used.media.has(entry.nameString);
      if (entry.nameString !== "data.pro6pl" && !isDocument && !isMedia) continue;
      const replacement = xml.get(entry.nameString);
      if (replacement) {
        parts.push({ name: entry.name, buffer: replacement, crc: crc32(replacement), size: replacement.length, time: entry.time, date: entry.date, flags: entry.flags });
        xml.delete(entry.nameString);
      } else {
        parts.push({ name: entry.name, crc: entry.crc, size: entry.size, time: entry.time, date: entry.date, flags: entry.flags, file: session.file, fileStart: entry.dataOffset });
      }
    }
    for (const [name, bytes] of xml) {
      if (name === "data.pro6pl") continue;
      parts.push({ name: textEncoder.encode(name), buffer: bytes, crc: crc32(bytes), size: bytes.length, flags: 0 });
    }
    for (const extra of session.extras) {
      if (!used.media.has(extra.zipPath)) continue;
      parts.push({ name: textEncoder.encode(extra.zipPath), crc: extra.crc, size: extra.size, flags: 0, file: extra.file, fileStart: 0 });
    }
    return parts;
  }

  async function exportBundle(onProgress) {
    const parts = await exportParts();
    const suggested = (current.fileName || "SERVICE.pro6plx").replace(/\.pro6plx$/i, "") + " Sunday.pro6plx";
    if (typeof showSaveFilePicker !== "function") {
      throw new Error("Open this page in Microsoft Edge or Google Chrome, then export again.");
    }
    let handle;
    try {
      handle = await showSaveFilePicker({
        suggestedName: suggested,
        types: [{ description: "ProPresenter 6 playlist", accept: { "application/octet-stream": [".pro6plx"] } }],
      });
    } catch (error) {
      if (error?.name === "AbortError") return { canceled: true };
      throw error;
    }
    const writable = await handle.createWritable();
    try {
      await writeStoredZip(writable, parts, onProgress);
      await writable.close();
    } catch (error) {
      try { await writable.abort(); } catch { /* the failed file is already being discarded */ }
      throw error;
    }
    return { name: suggested };
  }

  async function openFile(file) {
    if (current?.urls) {
      for (const url of current.urls.values()) URL.revokeObjectURL?.(url);
    }
    const zip = await openZip(file);
    const playlistEntry = zip.entries.find((entry) => entry.nameString === "data.pro6pl");
    if (!playlistEntry) throw new Error("This bundle does not contain a ProPresenter 6 playlist.");
    const playlistDoc = parseXml(await readEntryText(zip, playlistEntry));
    const documents = new Map();
    for (const entry of zip.entries) {
      if (!entry.nameString.toLowerCase().endsWith(".pro6") || entry.nameString.includes("/")) continue;
      documents.set(entry.nameString, { doc: parseXml(await readEntryText(zip, entry)), entry });
    }
    current = { file, fileName: file.name, zip, playlistDoc, documents, extras: [], urls: new Map() };
    return getModel();
  }

  function findBox(bytes, type) {
    const hits = [];
    for (let i = 4; i <= bytes.length - 4; i++) {
      if (bytes[i] === type.charCodeAt(0) && bytes[i + 1] === type.charCodeAt(1) && bytes[i + 2] === type.charCodeAt(2) && bytes[i + 3] === type.charCodeAt(3)) {
        hits.push(i - 4);
      }
    }
    return hits;
  }
  function jpegSize(bytes) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = bytes[i + 1];
      if (marker === 0xd8 || marker === 0xd9) {
        i += 2;
        continue;
      }
      if (i + 4 > bytes.length) break;
      const length = (bytes[i + 2] << 8) | bytes[i + 3];
      if (marker >= 0xc0 && marker <= 0xc3) return { h: (bytes[i + 5] << 8) | bytes[i + 6], w: (bytes[i + 7] << 8) | bytes[i + 8] };
      i += 2 + length;
    }
    return null;
  }
  function readBe32(bytes, offset) {
    return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
  }
  async function inspectMedia(file) {
    const ext = fileExt(file.name).toLowerCase();
    if (ext === ".png") {
      const bytes = await readRange(file, 0, 32);
      return { kind: "image", format: "PNG image", w: readBe32(bytes, 16) || 1920, h: readBe32(bytes, 20) || 1080 };
    }
    if (ext === ".jpg" || ext === ".jpeg") {
      const bytes = await readRange(file, 0, Math.min(file.size, 512 * 1024));
      const size = jpegSize(bytes) || { w: 1920, h: 1080 };
      return { kind: "image", format: "JPEG image", ...size };
    }
    if (ext !== ".mp4" && ext !== ".mov" && ext !== ".m4v") return { kind: "other" };
    const take = Math.min(file.size, 2 * 1024 * 1024);
    const head = await readRange(file, 0, take);
    const tail = file.size > take ? await readRange(file, file.size - take, take) : head;
    const sample = concat([head, tail]);
    let durationMs = null;
    for (const pos of findBox(sample, "mvhd")) {
      const version = sample[pos + 8];
      if (version === 0 && pos + 28 < sample.length) {
        const scale = readBe32(sample, pos + 20);
        const duration = readBe32(sample, pos + 24);
        if (scale > 0 && duration > 0) durationMs = Math.round((duration / scale) * 1000);
      }
    }
    return { kind: "video", durationMs, w: 1920, h: 1080 };
  }

  return { openFile, getModel, updateModel, addHeader, addMedia, addSong, addSlide, removeSlide, replaceSlidePicture, exportBundle, exportParts };
})();
window.Sunday = Sunday;
