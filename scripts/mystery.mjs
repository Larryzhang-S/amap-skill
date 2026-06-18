#!/usr/bin/env node
// 此城有案 City Mystery 编排器。两种题材模式：
//   - 默认(noir1930)：步行探案，案情靠真实距离/步行时长耦合地图。
//   - drive(modern 现代追凶)：嫌疑人据点→现场的「实时驾车耗时(含 tmcs 路况)」做「赶不到=洗清」。
// 用法: node scripts/mystery.mjs --input input/sample-mystery.json --output-dir output
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadDotEnv, keyStatusLine } from "./lib/config.mjs";
import * as amap from "./lib/amap.mjs";
import { THEMES, generateCase, narrate, generateModernCase, narrateModern } from "./lib/mystery.mjs";
import { buildMysteryHtml } from "./lib/render.mjs";
import { destinationPoint } from "./lib/geo.mjs";
import { synthesizeBriefing } from "./lib/tts.mjs";

// 服务端生成开场简报 4 句（与前端 briefingLines 逐字一致，供情感 TTS 合成与前端复用）
function buildBriefing(r, isDrive) {
  const v = r.victim || {};
  const scenes = r.scenes || [];
  const crime = scenes.find((s) => s.isCrimeScene);
  const where = crime ? crime.name : r.area || "现场";
  const when = r.timeText || "深夜";
  const area = r.area || "这座城市";
  const susN = (r.suspects || []).length;
  if (isDrive) {
    return [
      `${when}，${area}。`,
      `${v.name}（${v.role}）遇害于『${where}』。`,
      `案发窗口仅 ${r.window ?? "?"} 分钟——暴雨晚高峰，${susN} 名嫌疑人谁能驾车赶到？`,
      `实时路况即裁判：锁定窗口、核验车程、揪出真凶。`,
    ];
  }
  return [
    `${when}，${area}。`,
    `${v.name}（${v.role}）陈尸于『${where}』。`,
    `${scenes.length} 处线索散落街区，${susN} 名嫌疑人各怀鬼胎。`,
    `循线索、破不在场、指认真凶——此城有案，今夜了结。`,
  ];
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const arg = (name, fb) => { const i = process.argv.indexOf(`--${name}`); return i === -1 ? fb : process.argv[i + 1]; };

// 每个剧情角色对应的真实 POI 检索词（按模式切换）
const WALK_KW = { meet: "咖啡馆", archive: "书店", lodging: "酒店", scene: "公园" };
const DRIVE_KW = { meet: "餐厅", archive: "商场", lodging: "地铁站", scene: "写字楼" };
const WALK_EXTRA = ["餐厅", "茶馆"];
const DRIVE_EXTRA = ["酒吧", "商场"];

async function collectPois(pt, radius, keywords, extra) {
  const poisByKind = { meet: [], archive: [], lodging: [], scene: [] };
  const allPois = [];
  const seen = new Set();
  let calls = 0;
  const absorb = (list, kind) => {
    for (const p of list) {
      if (!p || !Number.isFinite(p.lng) || !Number.isFinite(p.lat) || seen.has(p.id)) continue;
      seen.add(p.id);
      if (kind && poisByKind[kind]) poisByKind[kind].push(p);
      allPois.push(p);
    }
  };
  for (const [kind, kw] of Object.entries(keywords)) {
    try { absorb(await amap.placeAround(pt, { keywords: kw, radius, pageSize: 12 }), kind); calls += 1; }
    catch (e) { console.log(`   ⚠ 检索「${kw}」失败：${e.message}`); }
  }
  for (const kw of extra) {
    try { absorb(await amap.placeAround(pt, { keywords: kw, radius, pageSize: 10 }), null); calls += 1; }
    catch { /* 兜底池，失败可忽略 */ }
  }
  return { poisByKind, allPois, calls };
}

async function walkLegs(scenes) {
  const legs = [];
  let totalMin = 0, totalM = 0, calls = 0;
  for (let i = 0; i < scenes.length - 1; i++) {
    const a = scenes[i], b = scenes[i + 1];
    try {
      const r = await amap.routeWithPolyline([a.lng, a.lat], [b.lng, b.lat], "walk");
      calls += 1;
      legs.push({ fromOrder: a.order, toOrder: b.order, polyline: r.polyline, durationMinutes: r.durationMinutes, distanceMeters: r.distanceMeters });
      if (Number.isFinite(r.durationMinutes)) totalMin += r.durationMinutes;
      if (Number.isFinite(r.distanceMeters)) totalM += r.distanceMeters;
    } catch (e) {
      legs.push({ fromOrder: a.order, toOrder: b.order, polyline: "", durationMinutes: null, distanceMeters: null });
      console.log(`   ⚠ 动线 ${a.order}→${b.order} 规划失败：${e.message}`);
    }
  }
  return { legs, totalMin, totalM, calls };
}

function assemble(kase, center, lg, apiCalls, poolSize, isDrive) {
  return {
    ...kase,
    center: { label: center.label, lng: center.lng, lat: center.lat },
    route: { legs: lg.legs, totalMinutes: Math.round(lg.totalMin), totalMeters: Math.round(lg.totalM) },
    assumptions: [
      "案情/人物/线索为程序化生成的虚构剧情；真实地点仅作剧本舞台，与现实场所无任何影射。",
      isDrive
        ? "嫌疑人不在场以「实时路况下驾车耗时」核验：耗时超出案发窗口即洗清。耗时与逐段路况(tmcs)直接取自高德驾车接口，缺失则标注。"
        : "真实 Skill 中「案情写作」由宿主大模型按本结构接管，可生成更丰富的剧本。",
      "地点评分、驾车耗时、路况等字段直接透传高德，缺失则标注，不编造。",
    ],
    meta: { apiCalls, generatedAt: new Date().toISOString(), poolSize },
  };
}

async function main() {
  loadDotEnv(ROOT);
  console.log(keyStatusLine());

  const inputPath = arg("input", "input/sample-mystery.json");
  const outDir = path.resolve(ROOT, arg("output-dir", "output"));
  const req = JSON.parse(await fsp.readFile(path.resolve(ROOT, inputPath), "utf8"));

  const radius = Number(req.radius || 1200);
  const themeKey = req.theme || "noir1930";
  const theme = THEMES[themeKey] || THEMES.noir1930;
  const isDrive = theme.mode === "drive";
  const seed = req.seed;
  const suspects = Number(req.suspects || 3);
  let apiCalls = 0;

  // 1. 中心定位
  const c = req.center || {};
  let center;
  if (Array.isArray(c.coord)) {
    center = { label: c.name || "街区中心", lng: c.coord[0], lat: c.coord[1], adcode: c.adcode };
  } else {
    center = await amap.resolveOrigin(c.name, c.city);
    apiCalls += 1;
  }
  const area = req.area || c.name || center.label;
  const pt = [center.lng, center.lat];
  console.log(`\n[现场] ${area} · 中心 ${center.label}  半径 ${radius}m  题材 ${themeKey}${isDrive ? "（现代追凶 · 实时路况）" : ""}`);

  // 2. 周边搜真实 POI 并分类
  const pool = await collectPois(pt, radius, isDrive ? DRIVE_KW : WALK_KW, isDrive ? DRIVE_EXTRA : WALK_EXTRA);
  apiCalls += pool.calls;
  console.log(`   勘察到真实地点 ${pool.allPois.length} 处`);

  let result;
  if (isDrive) {
    // 2b. 嫌疑人据点池：在中心四周「环形撒点」搜索，制造真实的距离/路况差异
    //     （否则据点全挤在现场旁边，驾车耗时趋同、机制失去张力）
    const placePool = [];
    const seenP = new Set(pool.allPois.map((p) => p.id));
    const ringRadius = Math.round(radius * 2.6);
    const ring = [20, 92, 164, 236, 308].map((b) => destinationPoint(center.lng, center.lat, b, ringRadius));
    for (const rp of ring) {
      try {
        const list = await amap.placeAround(rp, { keywords: "小区", radius: 1600, pageSize: 6 });
        apiCalls += 1;
        for (const p of list) { if (p && Number.isFinite(p.lng) && !seenP.has(p.id)) { seenP.add(p.id); placePool.push(p); } }
      } catch (e) { console.log(`   ⚠ 据点环搜失败：${e.message}`); }
    }
    console.log(`   嫌疑人据点候选 ${placePool.length} 处（环形 ~${ringRadius}m 撒点）`);

    const kase = generateModernCase({ poisByKind: pool.poisByKind, allPois: pool.allPois, suspectPlaces: placePool, area, themeKey, seed, suspects });
    if (kase.error) { console.error(`✗ ${kase.error}`); process.exit(2); }
    const crime = kase.scenes.find((s) => s.isCrimeScene);

    // 3. 实时驾车耗时 + 路况：每个嫌疑人据点 → 案发现场
    console.log(`   实时路况核验驾车耗时（案发现场：${crime.name}）：`);
    for (const s of kase.suspects) {
      try {
        const r = await amap.driveAlibi([s.place.lng, s.place.lat], [crime.lng, crime.lat]);
        apiCalls += 1;
        s.driveMinutes = r.durationMinutes;
        s.distanceMeters = r.distanceMeters;
        s.drivePolyline = r.polyline;
        s.traffic = r.traffic;
        console.log(`     - ${s.name}（${s.role}）@${s.place.name} → 驾车 ${Math.round(r.durationMinutes)}min / ${r.distanceMeters}m / ${r.traffic.label}`);
      } catch (e) { s.driveMinutes = null; console.log(`     - ${s.name} 驾车核验失败：${e.message}`); }
    }

    // 4. 玩家步行探案动线（场景之间）
    const lg = await walkLegs(kase.scenes);
    apiCalls += lg.calls;

    // 5. 按实时驾车裁定真凶/洗清 + 叙事
    narrateModern(kase);

    result = assemble(kase, center, lg, apiCalls, pool.allPois.length, true);
    console.log(`\n✅ ${result.title}`);
    console.log(`   死者：${result.victim.name}（${result.victim.role}）· 案发窗口 ${result.window}min`);
    console.log(`   嫌疑人 ${result.suspects.length}（洗清 ${result.suspects.filter((s) => s.cleared).length}）· 线索点 ${result.scenes.length}`);
    console.log(`   ⭐ 真相（剧透）：${result.solution.culpritName}（${result.solution.culpritRole}）`);
  } else {
    const kase = generateCase({ poisByKind: pool.poisByKind, allPois: pool.allPois, area, themeKey, seed, suspects });
    if (kase.error) { console.error(`✗ ${kase.error}`); process.exit(2); }

    const lg = await walkLegs(kase.scenes);
    apiCalls += lg.calls;
    narrate(kase, { legs: lg.legs }); // 用真实步行时长重写不在场/真相

    result = assemble(kase, center, lg, apiCalls, pool.allPois.length, false);
    console.log(`\n✅ ${result.title}`);
    console.log(`   受害者：${result.victim.name}（${result.victim.role}）·${result.timeText}`);
    console.log(`   嫌疑人 ${result.suspects.length} 人 · 线索点 ${result.scenes.length} 处 · 步行 ≈ ${result.route.totalMinutes}min/${result.route.totalMeters}m`);
    console.log(`   ⭐ 真相（剧透）：${result.solution.culpritName}（${result.solution.culpritRole}）`);
  }

  await fsp.mkdir(outDir, { recursive: true });

  // 开场简报 + 云端情感配音（无 Azure Key 则自动降级为浏览器朗读）
  result.briefing = buildBriefing(result, isDrive);
  result.audio = await synthesizeBriefing(result.briefing, { isDrive, outDir });
  console.log(
    result.audio.enabled
      ? `   🎙 情感配音：已生成 ${result.audio.lines.length} 段（${result.audio.voice}）→ ${path.join(outDir, "audio")}`
      : `   🎙 情感配音：未启用 — ${result.audio.reason}`
  );

  await fsp.writeFile(path.join(outDir, "case.json"), JSON.stringify(result, null, 2));
  await fsp.writeFile(path.join(outDir, "index.html"), buildMysteryHtml(result));
  console.log(`   API 调用 ${apiCalls} 次 · 产物：${path.join(outDir, "index.html")} · ${path.join(outDir, "case.json")}`);
}

main().catch((e) => {
  console.error(`✗ 运行失败：${e.message}`);
  process.exit(1);
});
