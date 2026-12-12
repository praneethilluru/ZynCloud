import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createTelegramService } = require("../electron/tg-service.cjs");

const ROOT = path.resolve(import.meta.dirname, "..", "src");
const PORT = Number(process.env.PORT || 4173);
const WEB_TG_SESSION = path.join(os.homedir(), ".zyncloud", "tg-web-session.json");
const tgService = createTelegramService(() => WEB_TG_SESSION);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);

  if (urlPath.startsWith("/api/tg/")) {
    try {
      if (urlPath === "/api/tg/status" && req.method === "GET") {
        return sendJson(res, 200, await tgService.getStatus());
      }
      if (urlPath === "/api/tg/list" && req.method === "GET") {
        return sendJson(res, 200, await tgService.listSaved());
      }
      const body = await readJsonBody(req);
      if (urlPath === "/api/tg/send-code" && req.method === "POST") {
        return sendJson(res, 200, await tgService.sendCode(body));
      }
      if (urlPath === "/api/tg/sign-in" && req.method === "POST") {
        return sendJson(res, 200, await tgService.signIn(body));
      }
      if (urlPath === "/api/tg/logout" && req.method === "POST") {
        return sendJson(res, 200, await tgService.logout());
      }
      if (urlPath === "/api/tg/upload" && req.method === "POST") {
        return sendJson(res, 200, await tgService.uploadToSaved(body));
      }
      if (urlPath === "/api/tg/download" && req.method === "POST") {
        return sendJson(res, 200, await tgService.downloadSaved(body.messageId));
      }
      return sendJson(res, 404, { ok: false, error: "Unknown Telegram API endpoint" });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err?.message || "Server error" });
    }
  }

  const clean = urlPath.replace(/^\/+/, "");
  const rel = clean === "" ? "index.html" : clean;
  const abs = path.resolve(ROOT, rel);
  if (!abs.startsWith(ROOT) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not found");
    return;
  }
  const ext = path.extname(abs).toLowerCase();
  res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
  fs.createReadStream(abs).pipe(res);
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`ZynCloud web server (with Telegram MTProto bridge) running at http://127.0.0.1:${PORT}`);
});
