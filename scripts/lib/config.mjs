// Key 解析与状态。优先级：Shell 环境变量 > ~/.openclaw/openclaw.json。
// 安全红线：本模块绝不返回/打印任何 Key 明文，状态只暴露 ✅/❌。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SKILL_NAME = "amap-citymystery";

/** 极简 .env 加载（零依赖）：仅在变量未设置时写入 process.env。 */
export function loadDotEnv(root) {
  const p = path.join(root, ".env");
  if (!fs.existsSync(p)) return;
  for (const line of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    const key = m[1];
    let val = m[2];
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined && val !== "") process.env[key] = val;
  }
}

function fromOpenclaw(name) {
  try {
    const p = path.join(os.homedir(), ".openclaw", "openclaw.json");
    if (!fs.existsSync(p)) return undefined;
    const json = JSON.parse(fs.readFileSync(p, "utf8")); // 尽力解析标准 JSON
    return json?.skills?.entries?.[SKILL_NAME]?.env?.[name];
  } catch {
    return undefined;
  }
}

export function resolveKey(name) {
  return process.env[name] || fromOpenclaw(name) || "";
}

/** 只返回 ✅/❌，绝不输出 Key 明文。 */
export function keyStatusLine() {
  const s = (k) => (resolveKey(k) ? "✅" : "❌");
  return `🔑  Key 状态：WEB=${s("AMAP_WEB_SERVICE_KEY")}  JS=${s("AMAP_JS_API_KEY")}  SECCODE=${s("AMAP_JS_SECURITY_CODE")}`;
}
