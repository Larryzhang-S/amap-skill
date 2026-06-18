// 渲染：把案件数据 + JS Key 注入卷宗地图模板，产出交互式 HTML。
// 安全红线：Web 服务 Key 绝不写进产物/HTML；仅前端 JS API Key 按高德设计注入。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveKey } from "./config.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE = path.resolve(__dirname, "..", "..", "assets", "mystery.html");

/** 把案件结果与前端 JS Key 注入卷宗模板，返回交互式 HTML 字符串。 */
export function buildMysteryHtml(result) {
  const jsKey = resolveKey("AMAP_JS_API_KEY");
  const sec = resolveKey("AMAP_JS_SECURITY_CODE");
  return fs
    .readFileSync(TEMPLATE, "utf8")
    .split("__AMAP_JS_API_KEY__").join(jsKey)
    .split("__AMAP_JS_SECURITY_CODE__").join(sec)
    .split("__CASE_DATA__").join(JSON.stringify(result));
}
