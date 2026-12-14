import crypto from "node:crypto";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { decodeRtfBase64, encodeRtfBase64, plainToRtf } from "./rtf.js";

const serializer = new XMLSerializer();

export function parseXml(xml) {
  const errors = [];
  const doc = new DOMParser({
    onError(level, message) {
      if (level === "fatalError") errors.push(String(message));
    },
  }).parseFromString(xml, "text/xml");
  if (errors.length) throw new Error(errors.join("\n"));
  return doc;
}

export function elements(node) {
  const out = [];
  if (!node?.childNodes) return out;
  for (let i = 0; i < node.childNodes.length; i++) {
    const child = node.childNodes[i];
    if (child.nodeType === 1) out.push(child);
  }
  return out;
}

export function namedArray(parent, ivar) {
  return elements(parent).find((el) => el.nodeName === "array" && el.getAttribute("rvXMLIvarName") === ivar) || null;
}

export function serviceNode(doc) {
  const nodes = doc.getElementsByTagName("RVPlaylistNode");
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].getAttribute("type") === "3") return nodes[i];
  }
  return null;
}

export function cueNodes(service) {
  const list = namedArray(service, "children");
  if (!list) return [];
  return elements(list).filter((el) => el.nodeName === "RVHeaderCue" || el.nodeName === "RVDocumentCue" || el.nodeName === "RVMediaCue");
}

export function fileBase(filePath) {
  const normalized = String(filePath || "").replace(/\\/g, "/");
  const base = normalized.slice(normalized.lastIndexOf("/") + 1);
  try {
    return decodeURIComponent(base);
  } catch {
    return base;
  }
}

export function zipPathFromFileUrl(url) {
  if (!url || !url.startsWith("file://")) return "";
  try {
    return decodeURIComponent(url.slice("file://".length));
  } catch {
    return url.slice("file://".length);
  }
}

export function fileUrlFromZipPath(zipPath) {
  const parts = zipPath.split("/").map((part) => encodeURIComponent(part));
  return `file://${parts.join("/")}`;
}

export function rgbaToHex(value) {
  const parts = String(value || "0 0 0 1")
    .trim()
    .split(/\s+/)
    .map(Number);
  const channel = (n) =>
    Math.round(Math.min(1, Math.max(0, Number.isFinite(n) ? n : 0)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${channel(parts[0])}${channel(parts[1])}${channel(parts[2])}`;
}

export function hexToRgba(hex) {
  const raw = String(hex || "#000000").replace("#", "");
  const full = raw.length === 3 ? raw.split("").map((c) => c + c).join("") : raw.padEnd(6, "0");
  const channel = (start) => (Number.parseInt(full.slice(start, start + 2), 16) / 255).toString();
  return `${channel(0)} ${channel(2)} ${channel(4)} 1`;
}

function textNodes(slide) {
  const bucket = namedArray(slide, "displayElements");
  if (!bucket) return [];
  return elements(bucket).filter((el) => el.nodeName === "RVTextElement");
}

function rtfNode(textElement) {
  return elements(textElement).find((el) => el.nodeName === "NSString" && el.getAttribute("rvXMLIvarName") === "RTFData") || null;
}

export function readSlideText(textElement) {
  const node = rtfNode(textElement);
  if (!node) return null;
  const decoded = decodeRtfBase64(node.textContent || "");
  if (!decoded) return null;
  return {
    id: textElement.getAttribute("UUID"),
    text: decoded.plain,
    caps: textElement.getAttribute("useAllCaps") === "true",
    parts: decoded,
    node,
  };
}

export function writeSlideText(record, plain) {
  if (!record || record.text === plain) return;
  record.node.textContent = encodeRtfBase64(plainToRtf(record.parts, plain));
  record.text = plain;
  record.parts = decodeRtfBase64(record.node.textContent);
}

export function slideMedia(slide) {
  const image = slide.getElementsByTagName("RVImageElement")[0] || null;
  const video = slide.getElementsByTagName("RVVideoElement")[0] || null;
  const element = image || video;
  if (!element) return null;
  const cue = element.parentNode?.nodeName === "RVMediaCue" ? element.parentNode : null;
  return {
    element,
    cue,
    kind: image ? "image" : "video",
    source: element.getAttribute("source") || "",
    zipPath: zipPathFromFileUrl(element.getAttribute("source") || ""),
    name: cue?.getAttribute("displayName") || element.getAttribute("displayName") || "",
  };
}

export function describeSlide(slide) {
  const media = slideMedia(slide);
  return {
    id: slide.getAttribute("UUID"),
    groupId: slide.parentNode?.parentNode?.getAttribute("uuid") || "",
    label: slide.getAttribute("label") || "",
    enabled: slide.getAttribute("enabled") !== "false",
    mediaKind: media?.kind || "none",
    mediaName: media?.name || "",
    mediaPath: media?.zipPath || "",
    texts: textNodes(slide)
      .map(readSlideText)
      .filter(Boolean)
      .map(({ id, text, caps }) => ({ id, text, caps })),
  };
}

export function presentationSlides(doc) {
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

export function describeDocument(doc) {
  return presentationSlides(doc).map(describeSlide);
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

export function applySlides(doc, slides) {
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
  for (const { bucket, group } of buckets) {
    const remaining = elements(bucket).filter((el) => el.nodeName === "RVDisplaySlide");
    if (!remaining.length && buckets.length > 1 && group.parentNode) group.parentNode.removeChild(group);
  }
}

export function cueKind(node) {
  if (node.nodeName === "RVHeaderCue") return "header";
  if (node.nodeName === "RVDocumentCue") return "document";
  if (node.nodeName === "RVMediaCue") return "media";
  return "other";
}

export function mediaElement(cue) {
  return cue.getElementsByTagName("RVVideoElement")[0] || cue.getElementsByTagName("RVImageElement")[0] || null;
}

export function serializePlaylist(doc) {
  let xml = serializer.serializeToString(doc);
  xml = xml.replace(/^\uFEFF/, "");
  if (!xml.startsWith("<?xml")) xml = `<?xml version="1.0" encoding="utf-8" standalone="yes"?>\n${xml}`;
  if (!xml.endsWith("\n")) xml += "\n";
  return xml;
}

export function serializePro6(doc) {
  let xml = serializer.serializeToString(doc);
  xml = xml.replace(/^\uFEFF/, "");
  xml = xml.replace(/^<\?xml[^?]*\?>\s*/, "");
  return xml;
}

export function newUuid() {
  return crypto.randomUUID().toUpperCase();
}

export function retargetIds(node) {
  const map = new Map();
  const all = [node, ...node.getElementsByTagName("*")];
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
  return node;
}

export function stampModified(node) {
  if (node?.getAttribute?.("modifiedDate") != null) node.setAttribute("modifiedDate", timestamp());
}

export function stampUsed(doc) {
  const root = doc.getElementsByTagName("RVPresentationDocument")[0];
  if (root) root.setAttribute("lastDateUsed", timestamp());
}

function timestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const tz = -d.getTimezoneOffset();
  const sign = tz >= 0 ? "+" : "-";
  const absolute = Math.abs(tz);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`;
}

export function pointSize(width, height) {
  return `{${width}, ${height}}`;
}

export function rect3d(width, height) {
  return `{0 0 0 ${width} ${height}}`;
}
