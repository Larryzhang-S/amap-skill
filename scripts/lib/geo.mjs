// 纯几何工具：无副作用、可单测。坐标统一用 [lng, lat]（与高德一致）。

const R = 6371000; // 地球平均半径（米）

export const toRad = (d) => (d * Math.PI) / 180;
export const toDeg = (r) => (r * 180) / Math.PI;

/** 从起点沿给定方位角（度，正北为 0，顺时针）前进 distance 米，返回 [lng, lat]。 */
export function destinationPoint(lng, lat, bearingDeg, distanceMeters) {
  const δ = distanceMeters / R;
  const θ = toRad(bearingDeg);
  const φ1 = toRad(lat);
  const λ1 = toRad(lng);

  const sinφ2 = Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ);
  const φ2 = Math.asin(Math.min(1, Math.max(-1, sinφ2)));
  const y = Math.sin(θ) * Math.sin(δ) * Math.cos(φ1);
  const x = Math.cos(δ) - Math.sin(φ1) * sinφ2;
  const λ2 = λ1 + Math.atan2(y, x);

  return [round6(toDeg(λ2)), round6(toDeg(φ2))];
}

/** 两点间大圆距离（米）。a/b 为 [lng, lat]。 */
export function haversine(a, b) {
  const φ1 = toRad(a[1]);
  const φ2 = toRad(b[1]);
  const dφ = toRad(b[1] - a[1]);
  const dλ = toRad(b[0] - a[0]);
  const h = Math.sin(dφ / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(dλ / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** 起点 a 到终点 b 的初始方位角（度，正北 0，顺时针）。a/b 为 [lng, lat]。 */
export function bearing(a, b) {
  const φ1 = toRad(a[1]);
  const φ2 = toRad(b[1]);
  const dλ = toRad(b[0] - a[0]);
  const y = Math.sin(dλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(dλ);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/** 方位角 → 8 向中文（正北/东北/正东/东南/正南/西南/正西/西北）。 */
export function bearing8(a, b) {
  const dirs = ["正北", "东北", "正东", "东南", "正南", "西南", "正西", "西北"];
  return dirs[Math.round(bearing(a, b) / 45) % 8];
}

/** K 个均匀方位角（度）。 */
export function evenBearings(k) {
  return Array.from({ length: k }, (_, i) => (360 / k) * i);
}

/** 以 center 为中心，按方位角排序点。 */
export function sortByAzimuth(points, center) {
  return [...points].sort((p, q) => bearingOf(center, p) - bearingOf(center, q));
}

function bearingOf(from, to) {
  const φ1 = toRad(from[1]);
  const φ2 = toRad(to[1]);
  const Δλ = toRad(to[0] - from[0]);
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/** Andrew monotone chain 凸包。输入/输出 [lng, lat]，城市尺度按平面近似。 */
export function convexHull(points) {
  const pts = [...new Map(points.map((p) => [p.join(","), p])).values()].sort(
    (a, b) => a[0] - b[0] || a[1] - b[1]
  );
  if (pts.length <= 2) return pts;

  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0)
      lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0)
      upper.pop();
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

/** 闭合多边形近似面积（平方米），用等距投影。 */
export function polygonAreaMeters(ring) {
  if (ring.length < 3) return 0;
  const lat0 = toRad(ring.reduce((s, p) => s + p[1], 0) / ring.length);
  const xy = ring.map(([lng, lat]) => [
    toRad(lng) * Math.cos(lat0) * R,
    toRad(lat) * R,
  ]);
  let a = 0;
  for (let i = 0; i < xy.length; i++) {
    const [x1, y1] = xy[i];
    const [x2, y2] = xy[(i + 1) % xy.length];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

/** Douglas-Peucker 抽稀，tolerance 单位米。 */
export function downsample(points, toleranceMeters = 30) {
  if (points.length <= 2) return points;
  let dmax = { d: 0, i: 0 };
  for (let i = 1; i < points.length - 1; i++) {
    const d = perpDist(points[i], points[0], points[points.length - 1]);
    if (d > dmax.d) dmax = { d, i };
  }
  if (dmax.d > toleranceMeters) {
    const left = downsample(points.slice(0, dmax.i + 1), toleranceMeters);
    const right = downsample(points.slice(dmax.i), toleranceMeters);
    return left.slice(0, -1).concat(right);
  }
  return [points[0], points[points.length - 1]];
}

function perpDist(p, a, b) {
  const ab = haversine(a, b);
  if (ab === 0) return haversine(p, a);
  const area2 = Math.abs(
    (b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])
  );
  const abPlanar = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return (area2 / abPlanar) * (ab / abPlanar);
}

/** 射线法判断点是否在多边形内（平面近似，城市尺度足够）。ring: [[lng,lat],...]。 */
export function pointInPolygon(point, ring) {
  if (!ring || ring.length < 3) return false;
  const x = point[0];
  const y = point[1];
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const hit = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

/**
 * 两多边形交集近似（会面圈内核）：在重叠包围盒内网格采样，保留同时落在两者内的点，取凸包。
 * 凸包对非凸交集略有外扩，但用于"会面区域"搜索 + 可视化足够；精确判定由 pointInPolygon 二次过滤。
 * @returns {{ polygon: number[][], samples: number[][] }} 无交集时 polygon 为 []。
 */
export function polygonIntersection(ringA, ringB, grid = 64) {
  if (!ringA?.length || !ringB?.length) return { polygon: [], samples: [] };
  const xA = ringA.map((p) => p[0]);
  const yA = ringA.map((p) => p[1]);
  const xB = ringB.map((p) => p[0]);
  const yB = ringB.map((p) => p[1]);
  const minX = Math.max(Math.min(...xA), Math.min(...xB));
  const maxX = Math.min(Math.max(...xA), Math.max(...xB));
  const minY = Math.max(Math.min(...yA), Math.min(...yB));
  const maxY = Math.min(Math.max(...yA), Math.max(...yB));
  if (minX >= maxX || minY >= maxY) return { polygon: [], samples: [] };
  const samples = [];
  for (let i = 0; i <= grid; i++) {
    for (let j = 0; j <= grid; j++) {
      const p = [minX + ((maxX - minX) * i) / grid, minY + ((maxY - minY) * j) / grid];
      if (pointInPolygon(p, ringA) && pointInPolygon(p, ringB)) samples.push([round6(p[0]), round6(p[1])]);
    }
  }
  if (samples.length < 3) return { polygon: [], samples };
  return { polygon: convexHull(samples), samples };
}

export const round6 = (n) => Math.round(n * 1e6) / 1e6;
