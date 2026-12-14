import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { openZip, readEntry } from "../lib/zip64.js";

const source = "C:\\Users\\camde\\Downloads\\SERVICE.pro6plx";
const code = fs.readFileSync(new URL("../public/engine.js", import.meta.url), "utf8");
const context = vm.createContext({
  DOMParser,
  XMLSerializer,
  TextEncoder,
  TextDecoder,
  crypto,
  URL,
  console,
  btoa: (value) => Buffer.from(value, "binary").toString("base64"),
  atob: (value) => Buffer.from(value, "base64").toString("binary"),
  showSaveFilePicker: undefined,
});
context.window = context;
vm.runInContext(code, context);
const { Sunday } = context;

class DiskFile {
  constructor(filePath, name = path.basename(filePath)) {
    this.filePath = filePath;
    this.name = name;
    this.size = fs.statSync(filePath).size;
  }
  slice(start, end, type) {
    const filePath = this.filePath;
    return {
      type,
      size: Math.max(0, end - start),
      async arrayBuffer() {
        const length = Math.max(0, end - start);
        const buffer = Buffer.alloc(length);
        const fd = fs.openSync(filePath, "r");
        try {
          fs.readSync(fd, buffer, 0, length, start);
        } finally {
          fs.closeSync(fd);
        }
        return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
      },
      async text() {
        return new TextDecoder().decode(new Uint8Array(await this.arrayBuffer()));
      },
    };
  }
  async text() {
    const whole = this.slice(0, this.size);
    return whole.text();
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const pngBytes = Uint8Array.from([
  137, 80, 78, 71, 13, 10, 26, 10,
  0, 0, 0, 13, 73, 72, 68, 82,
  0, 0, 0, 8, 0, 0, 0, 4,
  8, 2, 0, 0, 0, 0, 0, 0, 0,
]);
const png = {
  name: "new-announcement.png",
  size: pngBytes.length,
  slice(start, end) {
    const cut = pngBytes.slice(start, end);
    return { async arrayBuffer() { return cut.buffer.slice(cut.byteOffset, cut.byteOffset + cut.byteLength); } };
  },
};

const model = await Sunday.openFile(new DiskFile(source));
assert(model.items.some((item) => item.name === "WORSHIP"), "Worship section is missing.");
assert(model.items.filter((item) => item.kind === "media").length === 3, "Expected the three lyric videos.");
const sermon = model.items.find((item) => item.fileName === "Dec 13th Mensaje.pro6");
const sermonText = sermon.slides.flatMap((slide) => slide.texts.map((text) => text.text)).join("\n");
assert(sermonText.includes("pequeños") || sermonText.includes("Hechos"), "Sermon text did not load.");

const anuncios = model.items.find((item) => item.fileName === "Anuncios.pro6");
const quips = model.items.find((item) => item.fileName === "Quips Loop Espanol.pro6");
const target = anuncios.slides[0];
const shared = quips.slides.find((slide) => slide.mediaPath && slide.mediaPath === target.mediaPath);
const pictured = await Sunday.replaceSlidePicture(anuncios.id, target.id, png);
const changed = pictured.items.find((item) => item.id === anuncios.id).slides.find((slide) => slide.id === target.id);
assert(changed.mediaPath.endsWith("new-announcement.png"), `Picture path was not updated: ${changed.mediaPath}`);
assert(changed.mediaPath !== target.mediaPath, "The slide is still using the original picture.");
if (shared) {
  const stillShared = pictured.items.find((item) => item.id === quips.id).slides.find((slide) => slide.id === shared.id);
  assert(stillShared.mediaPath === shared.mediaPath, "Changing one slide also changed another slide that used the same picture.");
}

const packed = openZip(source);
const songXml = readEntry(packed, packed.entries.find((entry) => entry.nameString === "Bienvenida.pro6")).toString("utf8");
packed.close();
const worship = model.items.find((item) => item.name === "WORSHIP");
const added = await Sunday.addSong({ name: "Cuan Grande Es Dios.pro6", async text() { return songXml; } }, worship.id);
assert(added.model.items.some((item) => item.name === "Cuan Grande Es Dios" && item.kind === "document"), "Song was not added.");
assert(added.model.items.find((item) => item.name === "Cuan Grande Es Dios").slides.length > 0, "Song slides did not load.");

const withoutVideos = {
  playlistName: added.model.playlistName,
  items: added.model.items.filter((item) => item.kind !== "media").map((item) => ({
    id: item.id,
    name: item.name,
    color: item.color,
    slides: item.slides?.map((slide) => ({
      id: slide.id,
      groupId: slide.groupId,
      label: slide.label,
      texts: slide.texts.map((text) => ({ id: text.id, text: text.text })),
    })),
  })),
};
const edited = Sunday.updateModel(withoutVideos);
assert(!edited.items.some((item) => item.kind === "media"), "Videos are still in the rundown.");
assert(edited.items.some((item) => item.name === "Cuan Grande Es Dios"), "Removing videos also removed the song.");
const parts = await Sunday.exportParts();
assert(parts.some((part) => new TextDecoder().decode(part.name).endsWith("new-announcement.png")), "Export is missing the replacement slide picture.");
assert(parts.some((part) => new TextDecoder().decode(part.name) === "Cuan Grande Es Dios.pro6"), "Export is missing the new song file.");
assert(!parts.some((part) => new TextDecoder().decode(part.name).includes("Gracias")), "Removed lyric video is still packed in the export.");
assert(parts.some((part) => new TextDecoder().decode(part.name) === "data.pro6pl"), "Export is missing the playlist.");
console.log(`Website check passed. Export would pack ${parts.length} files instead of the original bundle's videos.`);
