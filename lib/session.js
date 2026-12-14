import fs from "node:fs";
import path from "node:path";
import { crc32, crc32File, openZip, readEntry, writeStoredZip } from "./zip64.js";
import { decodeRtfBase64, encodeRtfBase64, plainToRtf } from "./rtf.js";
import { inspectMedia } from "./mediaInfo.js";
import {
  applySlides,
  cueKind,
  cueNodes,
  describeDocument,
  elements,
  fileBase,
  fileUrlFromZipPath,
  hexToRgba,
  mediaElement,
  namedArray,
  newUuid,
  parseXml,
  pointSize,
  presentationSlides,
  rect3d,
  retargetIds,
  rgbaToHex,
  serializePlaylist,
  serializePro6,
  serviceNode,
  slideMedia,
  stampModified,
  stampUsed,
  zipPathFromFileUrl,
} from "./pro6.js";

let current = null;

function entryIndex(zip, zipPath) {
  return zip.entries.findIndex((entry) => entry.nameString === zipPath);
}

function safeFileName(name) {
  const base = path.basename(name).replace(/[\\/:*?"<>|]/g, "-").trim();
  return base || "media";
}

function uniqueZipPath(root, fileName) {
  const used = new Set([
    ...current.zip.entries.map((entry) => entry.nameString),
    ...current.extras.map((extra) => extra.zipPath),
  ]);
  let candidate = `${root}/${fileName}`;
  if (!used.has(candidate)) return candidate;
  const ext = path.extname(fileName);
  const stem = path.basename(fileName, ext);
  let n = 2;
  while (used.has(`${root}/${stem} ${n}${ext}`)) n += 1;
  return `${root}/${stem} ${n}${ext}`;
}

function detectMediaRoot() {
  const hit = current.zip.entries.find((entry) => entry.nameString.includes("/Desktop/ProPresenter/"));
  if (!hit) return "/Users/nlcrussellville/Desktop/ProPresenter";
  const marker = "/Desktop/ProPresenter/";
  const at = hit.nameString.indexOf(marker);
  return hit.nameString.slice(0, at + "/Desktop/ProPresenter".length);
}

function documentForCue(cue) {
  const fileName = fileBase(cue.getAttribute("filePath") || "");
  return current.documents.get(fileName) || null;
}

function describeCue(cue) {
  const kind = cueKind(cue);
  const item = {
    id: cue.getAttribute("UUID"),
    kind,
    name: cue.getAttribute("displayName") || "",
  };
  if (kind === "header") item.color = rgbaToHex(cue.getAttribute("color"));
  if (kind === "document") {
    const record = documentForCue(cue);
    item.fileName = fileBase(cue.getAttribute("filePath") || "");
    item.missing = !record;
    item.slides = record ? describeDocument(record.doc).map(attachMediaUrl) : [];
  }
  if (kind === "media") {
    const element = mediaElement(cue);
    const zipPath = zipPathFromFileUrl(element?.getAttribute("source") || "");
    item.mediaKind = element?.nodeName === "RVImageElement" ? "image" : "video";
    item.mediaName = path.posix.basename(zipPath);
    item.mediaUrl = mediaUrlFor(zipPath);
  }
  return item;
}

function attachMediaUrl(slide) {
  return { ...slide, mediaUrl: mediaUrlFor(slide.mediaPath) };
}

function mediaUrlFor(zipPath) {
  if (!zipPath) return "";
  const extra = current.extras.find((item) => item.zipPath === zipPath);
  if (extra) return `/uploads/${extra.id}`;
  const index = entryIndex(current.zip, zipPath);
  if (index < 0) return "";
  const entry = current.zip.entries[index];
  if (entry.size > 12 * 1024 * 1024) return "";
  return `/media/${index}`;
}

export function getModel() {
  if (!current) return null;
  const service = serviceNode(current.playlistDoc);
  return {
    sourcePath: current.sourcePath,
    playlistName: service?.getAttribute("displayName") || "Service",
    items: cueNodes(service).map(describeCue),
  };
}

function requireSession() {
  if (!current) throw new Error("Open a playlist first.");
  return current;
}

export function closeBundle() {
  current?.zip?.close?.();
  current = null;
}

export function openBundle(filePath) {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) throw new Error("That playlist file was not found.");
  closeBundle();
  const zip = openZip(resolved);
  const playlistEntry = zip.entries.find((entry) => entry.nameString === "data.pro6pl");
  if (!playlistEntry) {
    zip.close();
    throw new Error("This bundle does not contain a ProPresenter 6 playlist.");
  }
  const playlistDoc = parseXml(readEntry(zip, playlistEntry).toString("utf8"));
  const documents = new Map();
  for (const entry of zip.entries) {
    if (!entry.nameString.endsWith(".pro6") || entry.nameString.includes("/")) continue;
    documents.set(entry.nameString, {
      doc: parseXml(readEntry(zip, entry).toString("utf8")),
      entry,
    });
  }
  current = {
    sourcePath: resolved,
    zip,
    playlistDoc,
    documents,
    extras: [],
    mediaRoot: "",
  };
  current.mediaRoot = detectMediaRoot();
  return getModel();
}

function cueById(id) {
  const service = serviceNode(current.playlistDoc);
  return cueNodes(service).find((cue) => cue.getAttribute("UUID") === id) || null;
}

function insertAfter(node, afterId) {
  const service = serviceNode(current.playlistDoc);
  const list = namedArray(service, "children");
  const after = afterId ? cueById(afterId) : null;
  if (after?.nextSibling) list.insertBefore(node, after.nextSibling);
  else list.appendChild(node);
}

export function updateModel(payload) {
  const session = requireSession();
  const service = serviceNode(session.playlistDoc);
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
    if (cue.nodeName === "RVMediaCue") {
      const element = mediaElement(cue);
      const nested = element?.parentNode;
      if (nested?.nodeName === "RVMediaCue" && spec.name != null) nested.setAttribute("displayName", spec.name);
    }
    list.appendChild(cue);
  }
  return getModel();
}

export function addHeader({ name = "SECTION", color = "#334155", afterId } = {}) {
  const session = requireSession();
  const service = serviceNode(session.playlistDoc);
  const template = cueNodes(service).find((cue) => cue.nodeName === "RVHeaderCue");
  let cue;
  if (template) {
    cue = template.cloneNode(true);
    retargetIds(cue);
  } else {
    const fragment = parseXml(
      `<RVHeaderCue UUID="${newUuid()}" displayName="SECTION" actionType="0" enabled="false" timeStamp="0.000000" delayTime="0.000000" duration="0:00:00" endTime="--:--:--" timerType="0" countDownToTimeFormat="0" allowOverrun="false" color="0 0 0 1" timerUUID=""/>`,
    );
    cue = session.playlistDoc.importNode(fragment.documentElement, true);
  }
  cue.setAttribute("displayName", name);
  cue.setAttribute("color", hexToRgba(color));
  insertAfter(cue, afterId);
  return getModel();
}

function applyMediaFile(element, info, zipPath) {
  element.setAttribute("source", fileUrlFromZipPath(zipPath));
  if (info.w && info.h) {
    element.setAttribute("naturalSize", pointSize(info.w, info.h));
    const rect = elements(element).find((el) => el.nodeName === "RVRect3D");
    if (rect) rect.textContent = rect3d(info.w, info.h);
  }
  if (info.kind === "video") {
    const duration = info.durationMs || 600000;
    element.setAttribute("inPoint", "0");
    element.setAttribute("outPoint", String(duration));
    element.setAttribute("endPoint", String(duration));
    element.setAttribute("timeScale", "1000");
  }
  if (info.kind === "image") {
    const ext = path.extname(zipPath).toLowerCase();
    element.setAttribute("format", ext === ".png" ? "PNG image" : "JPEG image");
  }
}

async function rememberUpload(filePath, originalName) {
  const info = await inspectMedia(filePath);
  const { crc, size } = await crc32File(filePath);
  const zipPath = uniqueZipPath(current.mediaRoot, safeFileName(originalName));
  const id = newUuid();
  current.extras.push({ id, zipPath, diskPath: filePath, crc, size, info, originalName });
  return current.extras.at(-1);
}

export async function addMedia({ diskPath, originalName, afterId }) {
  requireSession();
  const service = serviceNode(current.playlistDoc);
  const template = cueNodes(service).find((cue) => cue.nodeName === "RVMediaCue");
  if (!template) throw new Error("This playlist has no video cue to copy. Add the video inside ProPresenter once, then edit it here.");
  const upload = await rememberUpload(diskPath, originalName);
  if (upload.info.kind !== "video") {
    current.extras.pop();
    throw new Error("Playlist videos need an mp4 or mov file. Add pictures as slides inside a presentation.");
  }
  const cue = template.cloneNode(true);
  retargetIds(cue);
  const display = path.parse(originalName).name;
  cue.setAttribute("displayName", display);
  const element = mediaElement(cue);
  if (element) {
    element.setAttribute("displayName", "VideoElement");
    applyMediaFile(element, upload.info, upload.zipPath);
  }
  insertAfter(cue, afterId);
  return { model: getModel(), durationUnknown: !upload.info.durationMs };
}

export async function replaceItemMedia(itemId, diskPath, originalName) {
  requireSession();
  const cue = cueById(itemId);
  if (!cue || cue.nodeName !== "RVMediaCue") throw new Error("Select a video in the rundown first.");
  const upload = await rememberUpload(diskPath, originalName);
  const element = mediaElement(cue);
  if (!element || (upload.info.kind === "video" && element.nodeName !== "RVVideoElement") || (upload.info.kind === "image" && element.nodeName !== "RVImageElement")) {
    current.extras.pop();
    throw new Error(element?.nodeName === "RVImageElement" ? "That cue expects a picture, not a video." : "That cue expects a video file.");
  }
  const display = path.parse(originalName).name;
  cue.setAttribute("displayName", display);
  applyMediaFile(element, upload.info, upload.zipPath);
  return { model: getModel(), durationUnknown: upload.info.kind === "video" && !upload.info.durationMs };
}

function slideById(doc, slideId) {
  return presentationSlides(doc).find((slide) => slide.getAttribute("UUID") === slideId) || null;
}

export function addSlide(cueId, afterSlideId) {
  requireSession();
  const cue = cueById(cueId);
  const record = cue && documentForCue(cue);
  if (!record) throw new Error("Open a presentation first.");
  const slides = presentationSlides(record.doc);
  const template = (afterSlideId && slideById(record.doc, afterSlideId)) || slides[slides.length - 1];
  if (!template) throw new Error("This presentation has no slide to copy.");
  const copy = template.cloneNode(true);
  retargetIds(copy);
  copy.setAttribute("label", "New");
  for (const textElement of [...copy.getElementsByTagName("RVTextElement")]) {
    const ns = elements(textElement).find((el) => el.nodeName === "NSString" && el.getAttribute("rvXMLIvarName") === "RTFData");
    const decoded = ns && decodeRtfBase64(ns.textContent || "");
    if (decoded) ns.textContent = encodeRtfBase64(plainToRtf(decoded, ""));
  }
  if (template.nextSibling) template.parentNode.insertBefore(copy, template.nextSibling);
  else template.parentNode.appendChild(copy);
  return getModel();
}

export function removeSlide(cueId, slideId) {
  requireSession();
  const cue = cueById(cueId);
  const record = cue && documentForCue(cue);
  if (!record) throw new Error("Open a presentation first.");
  const slides = presentationSlides(record.doc);
  if (slides.length < 2) throw new Error("A presentation needs at least one slide.");
  const slide = slideById(record.doc, slideId);
  if (!slide) throw new Error("That slide is no longer in the presentation.");
  slide.parentNode.removeChild(slide);
  return getModel();
}

export async function replaceSlideMedia(cueId, slideId, diskPath, originalName) {
  requireSession();
  const cue = cueById(cueId);
  const record = cue && documentForCue(cue);
  if (!record) throw new Error("Open a presentation first.");
  const slide = slideById(record.doc, slideId);
  if (!slide) throw new Error("That slide is no longer in the presentation.");
  const media = slideMedia(slide);
  if (!media?.element) throw new Error("That slide has no picture or video to replace.");
  const upload = await rememberUpload(diskPath, originalName);
  if ((media.kind === "image" && upload.info.kind !== "image") || (media.kind === "video" && upload.info.kind !== "video")) {
    current.extras.pop();
    throw new Error(media.kind === "image" ? "Choose a jpg or png for this slide." : "Choose an mp4 or mov for this slide.");
  }
  const display = path.parse(originalName).name;
  slide.setAttribute("label", display);
  if (media.cue) media.cue.setAttribute("displayName", display);
  applyMediaFile(media.element, upload.info, upload.zipPath);
  return getModel();
}

export function uploadRecord(id) {
  requireSession();
  return current.extras.find((item) => item.id === id) || null;
}

export function mediaEntry(index) {
  requireSession();
  const entry = current.zip.entries[index];
  if (!entry || entry.method !== 0) return null;
  return { zip: current.zip, entry };
}

function nextExportPath() {
  const dir = path.dirname(current.sourcePath);
  const base = path.basename(current.sourcePath, path.extname(current.sourcePath));
  let dest = path.join(dir, `${base} Sunday.pro6plx`);
  let n = 2;
  while (fs.existsSync(dest)) {
    dest = path.join(dir, `${base} Sunday ${n}.pro6plx`);
    n += 1;
  }
  return dest;
}

export async function exportBundle(destPath) {
  const session = requireSession();
  const dest = destPath ? path.resolve(destPath) : nextExportPath();
  if (!dest.toLowerCase().endsWith(".pro6plx")) throw new Error("Export the playlist as a .pro6plx file.");
  const service = serviceNode(session.playlistDoc);
  stampModified(service);
  stampModified(session.playlistDoc.getElementsByTagName("RVPlaylistNode")[0]);
  for (const record of session.documents.values()) stampUsed(record.doc);

  const xml = new Map();
  const playlistXml = Buffer.from(serializePlaylist(session.playlistDoc), "utf8");
  xml.set("data.pro6pl", playlistXml);
  for (const [fileName, record] of session.documents) {
    xml.set(fileName, Buffer.from(serializePro6(record.doc), "utf8"));
  }

  const parts = [];
  for (const entry of session.zip.entries) {
    const replacement = xml.get(entry.nameString);
    if (replacement) {
      parts.push({
        name: entry.name,
        buffer: replacement,
        crc: crc32(replacement),
        size: replacement.length,
        time: entry.time,
        date: entry.date,
        flags: entry.flags,
      });
    } else {
      parts.push({
        name: entry.name,
        crc: entry.crc,
        size: entry.size,
        time: entry.time,
        date: entry.date,
        flags: entry.flags,
        copy: { path: session.sourcePath, start: entry.dataOffset },
      });
    }
  }
  for (const extra of session.extras) {
    parts.push({
      name: Buffer.from(extra.zipPath, "utf8"),
      crc: extra.crc,
      size: extra.size,
      flags: 0,
      copy: { path: extra.diskPath, start: 0 },
    });
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const partial = `${dest}.partial`;
  try {
    await writeStoredZip(partial, parts);
    fs.renameSync(partial, dest);
  } catch (error) {
    if (fs.existsSync(partial)) fs.rmSync(partial, { force: true });
    throw error;
  }
  return { path: dest, bytes: fs.statSync(dest).size };
}
