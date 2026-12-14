// ProPresenter 6 stores slide text as base64 Windows-1252 RTF.
// These helpers read and replace the visible words without touching font, size, or color.

const CP1252_FROM_UNICODE = new Map([
  [0x20ac, 0x80],
  [0x201a, 0x82],
  [0x0192, 0x83],
  [0x201e, 0x84],
  [0x2026, 0x85],
  [0x2020, 0x86],
  [0x2021, 0x87],
  [0x02c6, 0x88],
  [0x2030, 0x89],
  [0x0160, 0x8a],
  [0x2039, 0x8b],
  [0x0152, 0x8c],
  [0x017d, 0x8e],
  [0x2018, 0x91],
  [0x2019, 0x92],
  [0x201c, 0x93],
  [0x201d, 0x94],
  [0x2022, 0x95],
  [0x2013, 0x96],
  [0x2014, 0x97],
  [0x02dc, 0x98],
  [0x2122, 0x99],
  [0x0161, 0x9a],
  [0x203a, 0x9b],
  [0x0153, 0x9c],
  [0x017e, 0x9e],
  [0x0178, 0x9f],
]);

const CP1252_TO_UNICODE = new Map([...CP1252_FROM_UNICODE].map(([uni, byte]) => [byte, uni]));

function cp1252Char(byte) {
  if (byte < 0x80 || byte >= 0xa0) return String.fromCharCode(byte);
  const uni = CP1252_TO_UNICODE.get(byte);
  return uni == null ? "" : String.fromCharCode(uni);
}

export function decodeRtfBody(body) {
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "\n" || c === "\r") continue;
    if (c === "{" || c === "}") continue;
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
      let cp = Number.parseInt(num, 10);
      if (cp < 0) cp += 65536;
      out += String.fromCodePoint(cp);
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

function encodeChar(cp) {
  if (cp === 0x5c) return "\\\\";
  if (cp === 0x7b) return "\\{";
  if (cp === 0x7d) return "\\}";
  if (cp === 0x0a) return "\\par ";
  if (cp < 0x80) return String.fromCharCode(cp);
  let byte = null;
  if (cp >= 0xa0 && cp <= 0xff) byte = cp;
  else if (CP1252_FROM_UNICODE.has(cp)) byte = CP1252_FROM_UNICODE.get(cp);
  if (byte != null) return `\\'${byte.toString(16).padStart(2, "0")}`;
  const signed = cp > 32767 ? cp - 65536 : cp;
  return `\\u${signed}?`;
}

export function encodeRtfBody(text) {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  let out = "";
  for (const ch of normalized) out += encodeChar(ch.codePointAt(0));
  return out;
}

export function rtfToPlain(rtf) {
  const re = /\\cf\d+ ?/g;
  let last = null;
  let match;
  while ((match = re.exec(rtf))) last = match;
  if (!last) return null;
  const start = last.index + last[0].length;
  const end = rtf.lastIndexOf("}");
  if (end < start) return null;
  return {
    prefix: rtf.slice(0, start),
    plain: decodeRtfBody(rtf.slice(start, end)),
    suffix: rtf.slice(end),
  };
}

export function plainToRtf(parts, plain) {
  return parts.prefix + encodeRtfBody(plain) + parts.suffix;
}

export function decodeRtfBase64(b64) {
  const rtf = Buffer.from(b64.replace(/\s+/g, ""), "base64").toString("latin1");
  return rtfToPlain(rtf);
}

export function encodeRtfBase64(rtf) {
  return Buffer.from(rtf, "latin1").toString("base64");
}
