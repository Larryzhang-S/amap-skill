// 高德 Web Service 客户端（仅服务端）。所有请求带 AMAP_WEB_SERVICE_KEY。
// 安全红线：不记录 Key、不把 Key 写进异常信息或返回值。
import { resolveKey } from "./config.mjs";

const BASE = "https://restapi.amap.com";

const DIRECTION_PATH = {
  walk: "/v5/direction/walking",
  bike: "/v5/direction/bicycling",
  drive: "/v5/direction/driving",
};
const TRANSIT_PATH = "/v5/direction/transit/integrated";

function webKey() {
  const k = resolveKey("AMAP_WEB_SERVICE_KEY");
  if (!k) throw new Error("缺少 AMAP_WEB_SERVICE_KEY（请配置 .env 或 openclaw.json）");
  return k;
}

// 限流与重试：个人 Key 的 QPS/并发较低，顺序快速连发也会被限流（infocode 10021/10004），
// 首次失败会让等时圈方向静默降级。轻量节流（最小间隔）+ 指数退避重试让探测稳定通过，不改动上层算法。
const MIN_INTERVAL_MS = 350; // ≈ 3 QPS 上限，迁就个人 Key
const MAX_RETRY = 4;
const RETRY_CODES = new Set(["10021", "10004"]); // 10021 并发超限 / 10004 访问过于频繁
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let _lastCallAt = 0;
async function throttle() {
  const wait = _lastCallAt + MIN_INTERVAL_MS - Date.now();
  if (wait > 0) await sleep(wait);
  _lastCallAt = Date.now();
}

async function getJson(pathname, params, attempt = 0) {
  const url = new URL(BASE + pathname);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }
  url.searchParams.set("key", webKey());
  await throttle();
  let resp;
  try {
    resp = await fetch(url);
  } catch {
    if (attempt < MAX_RETRY) {
      await sleep(300 * 2 ** attempt);
      return getJson(pathname, params, attempt + 1);
    }
    throw new Error(`高德接口网络错误（${pathname}）`); // 不回显 url（含 key）
  }
  if (!resp.ok) {
    if (resp.status >= 500 && attempt < MAX_RETRY) {
      await sleep(300 * 2 ** attempt);
      return getJson(pathname, params, attempt + 1);
    }
    throw new Error(`高德接口 HTTP ${resp.status}（${pathname}）`);
  }
  const data = await resp.json();
  if (data.status !== "1") {
    // QPS/并发类错误退避重试；其余直接抛（不回显 url，含 key）
    if (RETRY_CODES.has(String(data.infocode)) && attempt < MAX_RETRY) {
      await sleep(300 * 2 ** attempt);
      return getJson(pathname, params, attempt + 1);
    }
    throw new Error(`高德接口错误（${pathname}）：${data.info || "unknown"} [${data.infocode || ""}]`);
  }
  return data;
}

const fmt = (p) => `${p[0]},${p[1]}`;

// v5 polyline 兼容：transit 等接口返回 {polyline:"lng,lat;..."} 对象，direction 返回字符串；统一取字符串。
const polyStr = (p) => (typeof p === "string" ? p : p?.polyline || "");

/** 起点解析：先输入提示，回退到地理编码。返回 {label,lng,lat,adcode,city,source}。 */
export async function resolveOrigin(text, city) {
  try {
    const tip = await getJson("/v3/assistant/inputtips", { keywords: text, city, datatype: "all" });
    const hit = (tip.tips || []).find((t) => t.location);
    if (hit) {
      const [lng, lat] = hit.location.split(",").map(Number);
      // inputtips 不返回 citycode；公交场景由 timereach 用 regeo 补全。
      return { label: hit.name || text, lng, lat, adcode: hit.adcode, citycode: hit.citycode, city: hit.district, source: "amap-inputtips" };
    }
  } catch {
    /* 回退到地理编码 */
  }
  const geo = await getJson("/v3/geocode/geo", { address: text, city });
  const g = (geo.geocodes || [])[0];
  if (!g || !g.location) throw new Error(`起点解析失败：${text}`);
  const [lng, lat] = g.location.split(",").map(Number);
  return { label: g.formatted_address || text, lng, lat, adcode: g.adcode, citycode: g.citycode, city: g.city || g.district, source: "amap-geocode" };
}

/**
 * 仅取耗时（分钟），用于等时圈边界探测。不取 polyline 以省流量。
 * 公交模式走 transit/integrated，需要 opts.citycode（起点城市码，作 city1/city2）。
 */
export async function routeDuration(origin, dest, mode, opts = {}) {
  if (mode === "transit") {
    const data = await transitRequest(origin, dest, opts, "cost");
    const sec = transitDurationSec(data.route);
    if (!Number.isFinite(sec)) throw new Error("公交无耗时返回");
    return sec / 60;
  }
  const pathname = DIRECTION_PATH[mode] || DIRECTION_PATH.walk;
  const data = await getJson(pathname, { origin: fmt(origin), destination: fmt(dest), show_fields: "cost" });
  const path0 = data.route?.paths?.[0];
  const sec = Number(path0?.cost?.duration ?? path0?.duration);
  if (!Number.isFinite(sec)) throw new Error("路线无耗时返回");
  return sec / 60;
}

/** 取到达路线（含 polyline），用于 Top POI。返回 {durationMinutes,distanceMeters,polyline,source}。 */
export async function routeWithPolyline(origin, dest, mode, opts = {}) {
  if (mode === "transit") {
    const data = await transitRequest(origin, dest, opts, "cost,polyline");
    const tr = data.route?.transits?.[0];
    if (!tr) throw new Error("无公交方案返回");
    const sec = transitDurationSec(data.route);
    return {
      durationMinutes: Number.isFinite(sec) ? sec / 60 : null,
      distanceMeters: Number(tr.distance) || Number(data.route?.distance) || null,
      polyline: transitPolyline(data.route),
      source: "amap-route",
    };
  }
  const pathname = DIRECTION_PATH[mode] || DIRECTION_PATH.walk;
  const data = await getJson(pathname, {
    origin: fmt(origin),
    destination: fmt(dest),
    show_fields: "cost,polyline",
  });
  const path0 = data.route?.paths?.[0];
  if (!path0) throw new Error("无路线返回");
  const polyline = (path0.steps || []).map((s) => polyStr(s.polyline)).filter(Boolean).join(";");
  return {
    durationMinutes: Number(path0.cost?.duration ?? path0.duration) / 60,
    distanceMeters: Number(path0.distance),
    polyline,
    source: "amap-route",
  };
}

/**
 * 公交 integrated 请求。等时圈为市内场景，默认 city1=city2=起点 citycode。
 * 官方契约：city1/city2 仅支持 citycode（城市码，如 021/010），不是 adcode（行政区划码）。
 */
async function transitRequest(origin, dest, opts, showFields) {
  const citycode = opts.citycode;
  if (!citycode) throw new Error("公交模式需要起点 citycode（city1/city2，城市码，非 adcode）");
  return getJson(TRANSIT_PATH, {
    origin: fmt(origin),
    destination: fmt(dest),
    city1: citycode,
    city2: opts.citycode2 || citycode,
    show_fields: showFields,
  });
}

/** 从 v5 transit 响应取总耗时（秒）：优先 transits[0].cost.duration，回退累加 segment。 */
export function transitDurationSec(route) {
  const tr = route?.transits?.[0];
  if (!tr) return NaN;
  const direct = Number(tr.cost?.duration ?? tr.duration);
  if (Number.isFinite(direct)) return direct;
  let sum = 0;
  let seen = false;
  for (const seg of tr.segments || []) {
    const w = Number(seg.walking?.cost?.duration ?? seg.walking?.duration);
    if (Number.isFinite(w)) {
      sum += w;
      seen = true;
    }
    const bl = seg.bus?.buslines?.[0];
    const b = Number(bl?.cost?.duration ?? bl?.duration);
    if (Number.isFinite(b)) {
      sum += b;
      seen = true;
    }
  }
  return seen ? sum : NaN;
}

/** 公交方案 best-effort 拼 polyline：步行 steps + 公交线 polyline。v5 的 polyline 为 {polyline:"..."} 对象。 */
export function transitPolyline(route) {
  const tr = route?.transits?.[0];
  if (!tr) return "";
  const parts = [];
  for (const seg of tr.segments || []) {
    for (const st of seg.walking?.steps || []) {
      const s = polyStr(st.polyline);
      if (s) parts.push(s);
    }
    for (const bl of seg.bus?.buslines || []) {
      const s = polyStr(bl.polyline);
      if (s) parts.push(s);
    }
  }
  return parts.join(";");
}

/** 逆地理编码取城市信息（公交 citycode 兜底用）。返回 {adcode, citycode}。 */
export async function regeoCityInfo(point) {
  const data = await getJson("/v3/geocode/regeo", { location: fmt(point) });
  const c = data.regeocode?.addressComponent || {};
  // regeo 个别字段在跨区时可能返回空数组，统一归一化。
  const norm = (v) => (Array.isArray(v) ? v[0] : v) || undefined;
  return { adcode: norm(c.adcode), citycode: norm(c.citycode) };
}

/** 等时圈多边形内搜索 POI。polygon: [[lng,lat],...]；types/keywords 二选一优先 types。 */
export async function placeInPolygon(polygon, { types, keywords, sortrule = "weight", pageSize = 20 } = {}) {
  const poly = polygon.map(fmt).join("|");
  const data = await getJson("/v5/place/polygon", {
    polygon: poly,
    types,
    keywords,
    sortrule,
    page_size: Math.min(25, pageSize),
    page_num: 1,
    show_fields: "business",
  });
  return (data.pois || []).map((p) => {
    const [lng, lat] = (p.location || ",").split(",").map(Number);
    return {
      id: p.id,
      name: p.name,
      type: (p.type || "").split(";").pop(),
      typecode: p.typecode,
      lng,
      lat,
      address: p.address || undefined,
      rating: p.business?.rating || null,
      source: "amap-polygon-search",
      confidence: p.business?.rating ? "rating-from-amap" : "rating-from-amap-maybe-missing",
    };
  });
}

/** 周边搜索 POI（剧本杀按中心+半径选景）。center: [lng,lat]；keywords/types 任一。 */
export async function placeAround(center, { keywords, types, radius = 1000, sortrule = "distance", pageSize = 20 } = {}) {
  const data = await getJson("/v5/place/around", {
    location: fmt(center),
    keywords,
    types,
    radius,
    sortrule,
    page_size: Math.min(25, pageSize),
    page_num: 1,
    show_fields: "business",
  });
  return (data.pois || []).map((p) => {
    const [lng, lat] = (p.location || ",").split(",").map(Number);
    return {
      id: p.id,
      name: p.name,
      type: (p.type || "").split(";").pop(),
      typecode: p.typecode,
      lng,
      lat,
      address: p.address || undefined,
      rating: p.business?.rating || null,
      source: "amap-around-search",
    };
  });
}

/**
 * 驾车路线 + 实时路况（现代追凶「驾车赶不到=洗清」机制）。
 * 用 /v5/direction/driving 的耗时（实时路况感知）+ show_fields=tmcs 的逐段拥堵。
 * 返回 {durationMinutes, distanceMeters, polyline, traffic:{congestedRatio,label,totalMeters}}。
 */
export async function driveAlibi(origin, dest) {
  const data = await getJson("/v5/direction/driving", {
    origin: fmt(origin),
    destination: fmt(dest),
    show_fields: "cost,polyline,tmcs",
  });
  const path0 = data.route?.paths?.[0];
  if (!path0) throw new Error("无驾车路线返回");
  const polyline = (path0.steps || []).map((s) => polyStr(s.polyline)).filter(Boolean).join(";");
  let total = 0;
  let congested = 0;
  for (const st of path0.steps || []) {
    for (const t of st.tmcs || []) {
      const d = Number(t.tmc_distance) || 0;
      total += d;
      if (t.tmc_status === "拥堵" || t.tmc_status === "严重拥堵") congested += d;
    }
  }
  const ratio = total > 0 ? congested / total : 0;
  const label = ratio < 0.05 ? "全程畅通" : ratio < 0.2 ? "局部缓行" : ratio < 0.45 ? "多段拥堵" : "严重拥堵";
  return {
    durationMinutes: Number(path0.cost?.duration ?? path0.duration) / 60,
    distanceMeters: Number(path0.distance),
    polyline,
    traffic: { congestedRatio: Math.round(ratio * 100) / 100, label, totalMeters: Math.round(total), hasTmc: total > 0 },
    source: "amap-drive",
  };
}

/** 天气（可选）。返回 live 天气对象或 null。 */
export async function weather(adcode) {
  try {
    const data = await getJson("/v3/weather/weatherInfo", { city: adcode, extensions: "base" });
    const live = (data.lives || [])[0];
    return live ? { city: live.city, text: live.weather, temperature: `${live.temperature}℃`, source: "amap-weather" } : null;
  } catch {
    return null;
  }
}
