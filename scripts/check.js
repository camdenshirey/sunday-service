import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decodeRtfBody, encodeRtfBody, rtfToPlain } from "../lib/rtf.js";
import { openZip, readEntry, writeStoredZip, crc32 } from "../lib/zip64.js";
import { fileBase, parseXml, serviceNode, cueNodes, zipPathFromFileUrl, mediaElement, presentationSlides, readSlideText } from "../lib/pro6.js";
import { closeBundle, exportBundle, getModel, openBundle, updateModel } from "../lib/session.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const sample = "No somos una iglesia con grupos pequeños;\nsomos una iglesia LIFE GROUP";
const encoded = encodeRtfBody(sample);
const decoded = decodeRtfBody(encoded);
assert(decoded === sample, `RTF round trip failed: ${decoded}`);

const wrapped = `{\\rtf1\\ansi\\pard\\f0\\fs150 \\cf2 ${encoded}}`;
const parts = rtfToPlain(wrapped);
assert(parts?.plain === sample, "Could not read RTF text.");

const scratch = path.join(os.tmpdir(), `sunday-zip-${Date.now()}.pro6plx`);
const payload = Buffer.from("playlist", "utf8");
await writeStoredZip(scratch, [
  {
    name: Buffer.from("data.pro6pl"),
    buffer: payload,
    crc: crc32(payload),
    size: payload.length,
    flags: 0,
  },
]);
const zip = openZip(scratch);
assert(readEntry(zip, zip.entries[0]).equals(payload), "Zip round trip failed.");
zip.close();
fs.rmSync(scratch, { force: true });

const source = process.argv.find((arg) => arg.toLowerCase().endsWith(".pro6plx")) || "C:\\Users\\camde\\Downloads\\SERVICE.pro6plx";
if (!fs.existsSync(source)) {
  console.log("RTF and zip checks passed. Playlist file was not at the default path, so the service check was skipped.");
  process.exit(0);
}

const model = openBundle(source);
const names = model.items.map((item) => item.name);
assert(names[0] === "QUIPS", `Expected QUIPS first, got ${names[0]}`);
assert(names.includes("WORSHIP") && names.includes("MENSAJE") && names.includes("ANUNCIOS"), "Service sections are missing.");
const sermon = model.items.find((item) => item.fileName === "Dec 13th Mensaje.pro6");
assert(sermon, "Sermon presentation is missing.");
const sermonText = sermon.slides.flatMap((slide) => slide.texts.map((text) => text.text)).join("\n");
assert(/LIFE GROUP|Hechos/.test(sermonText), "Could not read sermon slide text.");

const edited = "Texto de prueba del domingo";
const payloadModel = {
  playlistName: model.playlistName,
  items: model.items.map((item) => ({
    id: item.id,
    name: item.name,
    color: item.color,
    slides: item.slides?.map((slide, index) => ({
      id: slide.id,
      groupId: slide.groupId,
      label: slide.label,
      texts: slide.texts.map((text, textIndex) => ({
        id: text.id,
        text: item.id === sermon.id && index === sermon.slides.findIndex((candidate) => candidate.texts.length) && textIndex === 0 ? edited : text.text,
      })),
    })),
  })),
};
updateModel(payloadModel);
const after = getModel();
const afterSermon = after.items.find((item) => item.id === sermon.id);
const afterText = afterSermon.slides.flatMap((slide) => slide.texts.map((text) => text.text)).join("\n");
assert(afterText.includes(edited), "Edited sermon text did not stick.");
assert(afterText.includes("pequeños") || afterText.includes("Hechos") || afterText.length > edited.length, "Other sermon text disappeared.");

if (process.argv.includes("--export")) {
  const dest = path.join(os.tmpdir(), `SERVICE-check-${Date.now()}.pro6plx`);
  const exported = await exportBundle(dest);
  const packed = openZip(exported.path);
  try {
    const playlist = parseXml(readEntry(packed, packed.entries.find((entry) => entry.nameString === "data.pro6pl")).toString("utf8"));
    const cues = cueNodes(serviceNode(playlist)).map((cue) => cue.getAttribute("displayName"));
    assert(cues.includes("MENSAJE"), "Exported playlist lost a section.");
    const sermonDoc = parseXml(readEntry(packed, packed.entries.find((entry) => entry.nameString === "Dec 13th Mensaje.pro6")).toString("utf8"));
    const exportedText = presentationSlides(sermonDoc).flatMap((slide) =>
      [...slide.getElementsByTagName("RVTextElement")].map((el) => readSlideText(el)?.text || ""),
    );
    assert(exportedText.includes(edited), "Exported sermon does not contain the edit.");
    const original = openZip(source);
    try {
      assert(packed.entries.length === original.entries.length, "Export dropped a bundled file.");
      const originalVideo = original.entries.find((entry) => entry.nameString.endsWith(".mp4"));
      const packedVideo = packed.entries.find((entry) => entry.nameString === originalVideo.nameString);
      assert(packedVideo && packedVideo.size === originalVideo.size, "Exported video bytes changed.");
    } finally {
      original.close();
    }
    const video = cueNodes(serviceNode(playlist)).find((cue) => cue.nodeName === "RVMediaCue");
    const sourceUrl = mediaElement(video).getAttribute("source");
    assert(fileBase(sourceUrl).length > 0, "Exported video cue lost its file.");
    assert(zipPathFromFileUrl(sourceUrl).startsWith("/Users/"), `Video path changed unexpectedly: ${sourceUrl}`);
  } finally {
    packed.close();
    fs.rmSync(dest, { force: true });
  }
  console.log(`Export check passed (${exported.bytes} bytes).`);
}

closeBundle();
console.log(`Service check passed for ${path.basename(source)} (${names.length} cues, sermon text readable).`);
