// 云端情感 TTS（Azure 语音服务）：构建期把案情简报按 SSML 情感标签合成 mp3。
// 安全红线：AZURE_SPEECH_KEY 是服务端密钥，仅在此处（Node 构建期）使用，
//          绝不写入产物 HTML / case.json / 日志。产物里只留音频文件名与情感风格。
// 无 Key 或合成失败 → 返回 { enabled:false }，前端自动降级到浏览器 Web Speech 朗读。
import fsp from "node:fs/promises";
import path from "node:path";
import { resolveKey } from "./config.mjs";

// 每句简报的情感风格（Azure mstts:express-as）。民国步行 vs 现代追凶各一套。
//   0 定场 · 1 死者陈尸（叹息/沉痛）· 2 线索悬疑 · 3 收束（怒吐/决绝）
const STYLE_NOIR = ["serious", "sad", "serious", "angry"];
const STYLE_DRIVE = ["serious", "sad", "fearful", "angry"];

const escXml = (s) =>
  String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]));

function buildSsml(voice, style, rate, text) {
  return (
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="zh-CN">` +
    `<voice name="${voice}"><mstts:express-as style="${style}" styledegree="1.7">` +
    `<prosody rate="${rate}">${escXml(text)}</prosody>` +
    `</mstts:express-as></voice></speak>`
  );
}

/**
 * 把 briefing 各句合成情感配音 mp3 到 outDir/audio/。
 * @returns 清单 { enabled, voice, lines:[{idx,file,style}] } 或 { enabled:false, reason }
 */
export async function synthesizeBriefing(lines, { isDrive, outDir }) {
  const key = resolveKey("AZURE_SPEECH_KEY");
  if (!key) return { enabled: false, reason: "未配置 AZURE_SPEECH_KEY，回退浏览器朗读" };
  const region = resolveKey("AZURE_SPEECH_REGION") || "eastasia";
  const voice = resolveKey("AZURE_SPEECH_VOICE") || "zh-CN-YunxiNeural";
  const styles = isDrive ? STYLE_DRIVE : STYLE_NOIR;
  const audioDir = path.join(outDir, "audio");
  await fsp.mkdir(audioDir, { recursive: true });
  const url = `https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`;
  const manifest = { enabled: true, voice, lines: [] };
  for (let i = 0; i < lines.length; i++) {
    const style = styles[i % styles.length];
    try {
      const resp = await fetch(url, {
        method: "POST",
        headers: {
          "Ocp-Apim-Subscription-Key": key,
          "Content-Type": "application/ssml+xml",
          "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3",
          "User-Agent": "amap-citymystery",
        },
        body: buildSsml(voice, style, "-6%", lines[i]),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status} ${(await resp.text()).slice(0, 120)}`);
      const file = `line-${i}.mp3`;
      await fsp.writeFile(path.join(audioDir, file), Buffer.from(await resp.arrayBuffer()));
      manifest.lines.push({ idx: i, file: `audio/${file}`, style });
    } catch (e) {
      return { enabled: false, reason: `Azure 合成失败（${e.message}），回退浏览器朗读` };
    }
  }
  return manifest;
}
