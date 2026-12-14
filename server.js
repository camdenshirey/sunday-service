import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import busboy from "busboy";
import {
  addHeader,
  addMedia,
  addSlide,
  closeBundle,
  exportBundle,
  getModel,
  mediaEntry,
  openBundle,
  removeSlide,
  replaceItemMedia,
  replaceSlideMedia,
  updateModel,
  uploadRecord,
} from "./lib/session.js";
import { readEntry } from "./lib/zip64.js";

const root = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(root, "public");
const uploadDir = path.join(root, "data", "uploads");
const port = Number(process.env.PORT || 4736);
const defaultPlaylist = "C:\\Users\\camde\\Downloads\\SERVICE.pro6plx";

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
};

function send(res, status, body, type = "application/json; charset=utf-8") {
  const payload = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": type,
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function fail(res, error) {
  send(res, 400, { error: error.message || "Something went wrong." });
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function receiveUpload(req) {
  return new Promise((resolve, reject) => {
    const bb = busboy({ headers: req.headers, limits: { files: 1 } });
    const fields = {};
    const files = [];
    bb.on("field", (name, value) => {
      fields[name] = value;
    });
    bb.on("file", (_name, stream, info) => {
      fs.mkdirSync(uploadDir, { recursive: true });
      const diskPath = path.join(uploadDir, `${Date.now()}-${safeUploadName(info.filename)}`);
      const out = fs.createWriteStream(diskPath);
      stream.pipe(out);
      files.push(
        new Promise((done, rejectFile) => {
          out.on("finish", () => done({ diskPath, originalName: info.filename || "media" }));
          out.on("error", rejectFile);
          stream.on("error", rejectFile);
        }),
      );
    });
    bb.on("error", reject);
    bb.on("close", () => {
      Promise.all(files).then((saved) => resolve({ fields, file: saved[0] || null })).catch(reject);
    });
    req.pipe(bb);
  });
}

function safeUploadName(name) {
  return path.basename(name).replace(/[\\/:*?"<>|]/g, "-") || "media";
}

function contentTypeFor(name) {
  return types[path.extname(name).toLowerCase()] || "application/octet-stream";
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  try {
    if (req.method === "GET" && url.pathname === "/api/defaults") {
      send(res, 200, { path: defaultPlaylist });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/open") {
      const body = await readJson(req);
      send(res, 200, openBundle(body.path));
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/model") {
      const model = getModel();
      if (!model) return send(res, 404, { error: "Open a playlist first." });
      send(res, 200, model);
      return;
    }
    if (req.method === "PUT" && url.pathname === "/api/model") {
      send(res, 200, updateModel(await readJson(req)));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/headers") {
      send(res, 200, addHeader(await readJson(req)));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/media-cues") {
      const { fields, file } = await receiveUpload(req);
      if (!file) return send(res, 400, { error: "Choose a video file." });
      const result = await addMedia({ ...file, afterId: fields.afterId || "" });
      send(res, 200, result);
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/media-cues/replace") {
      const { fields, file } = await receiveUpload(req);
      if (!file) return send(res, 400, { error: "Choose a file." });
      send(res, 200, await replaceItemMedia(fields.itemId, file.diskPath, file.originalName));
      return;
    }
    if (req.method === "POST" && /^\/api\/documents\/[^/]+\/slides$/.test(url.pathname)) {
      const cueId = decodeURIComponent(url.pathname.split("/")[3]);
      const body = await readJson(req);
      send(res, 200, addSlide(cueId, body.afterSlideId || ""));
      return;
    }
    if (req.method === "DELETE" && /^\/api\/documents\/[^/]+\/slides\/[^/]+$/.test(url.pathname)) {
      const [, , , cueId, , slideId] = url.pathname.split("/");
      send(res, 200, removeSlide(decodeURIComponent(cueId), decodeURIComponent(slideId)));
      return;
    }
    if (req.method === "POST" && /^\/api\/documents\/[^/]+\/slides\/[^/]+\/media$/.test(url.pathname)) {
      const parts = url.pathname.split("/");
      const cueId = decodeURIComponent(parts[3]);
      const slideId = decodeURIComponent(parts[5]);
      const { file } = await receiveUpload(req);
      if (!file) return send(res, 400, { error: "Choose a picture or video." });
      send(res, 200, await replaceSlideMedia(cueId, slideId, file.diskPath, file.originalName));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/export") {
      const body = await readJson(req);
      send(res, 200, await exportBundle(body.path || ""));
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/media/")) {
      const found = mediaEntry(Number(url.pathname.slice("/media/".length)));
      if (!found) return send(res, 404, { error: "Media not found." });
      const body = readEntry(found.zip, found.entry);
      send(res, 200, body, contentTypeFor(found.entry.nameString));
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/uploads/")) {
      const record = uploadRecord(decodeURIComponent(url.pathname.slice("/uploads/".length)));
      if (!record) return send(res, 404, { error: "Upload not found." });
      const body = fs.readFileSync(record.diskPath);
      send(res, 200, body, contentTypeFor(record.originalName));
      return;
    }
    if (req.method === "GET") {
      const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
      const filePath = path.normalize(path.join(publicDir, rel));
      if (!filePath.startsWith(publicDir) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        send(res, 404, "Not found", "text/plain; charset=utf-8");
        return;
      }
      send(res, 200, fs.readFileSync(filePath), contentTypeFor(filePath));
      return;
    }
    send(res, 404, { error: "Not found." });
  } catch (error) {
    fail(res, error);
  }
});

server.requestTimeout = 0;
server.headersTimeout = 0;
server.listen(port, "127.0.0.1", () => {
  console.log(`Sunday Service editor at http://127.0.0.1:${port}`);
});

process.on("SIGINT", () => {
  closeBundle();
  process.exit(0);
});
