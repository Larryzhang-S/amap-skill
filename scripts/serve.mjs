#!/usr/bin/env node
// 本地预览服务器（零依赖）：把产物目录起成 http://localhost:PORT。
// 用途：file:// 直开 index.html 时高德 JS API 会报 INVALID_USER_DOMAIN；
//       用本地服务器 + 在 JS Key 域名白名单加 localhost 即可正常渲染交互地图。
// 用法: node scripts/serve.mjs [--dir output] [--port 8787]
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
}

const dir = path.resolve(ROOT, arg("dir", "output"));
const port = Number(arg("port", 8787));

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".csv": "text/csv; charset=utf-8",
};

const server = http.createServer((req, res) => {
  let rel = decodeURIComponent((req.url || "/").split("?")[0]);
  if (rel === "/") rel = "/index.html";
  // 防目录穿越：归一化后必须仍在 dir 内
  const file = path.join(dir, path.normalize(rel).replace(/^([/\\])+/, ""));
  if (!file.startsWith(dir)) {
    res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
    res.end("403 Forbidden");
    return;
  }
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("404 Not Found");
      return;
    }
    res.writeHead(200, {
      "content-type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
      "cache-control": "no-cache, no-store, must-revalidate",
    });
    res.end(buf);
  });
});

server.listen(port, () => {
  console.log(`🌐 此城有案 预览已启动: http://localhost:${port}/`);
  console.log(`   产物目录: ${dir}`);
  console.log(`   交互地图需在高德 JS Key 域名白名单里加 localhost。Ctrl+C 退出。`);
});
