// 案件生成内核（纯逻辑、无副作用、可种子复现）。
// 输入真实 POI（由 amap 周边搜索得到），产出一桩内部自洽的实景推理案件：
// 受害者 / 嫌疑人(含动机·不在场证明) / 线索链(每条绑定一个真实地点) / 真相。
// 「AI 现写案情」在真实 Skill 中由宿主大模型接管；本内核提供可离线复现的程序化底座。
//
// 叙事生成拆成纯函数 narrate()：把真实地理（直线距离 + 方位 + 步行时长 + POI 类型）
// 织进每条线索与真相，让剧情与地图强耦合，而非把地名塞进通用模板。
import { haversine, bearing8 } from "./geo.mjs";

/** mulberry32：极简可种子 PRNG，保证同 seed 产出同一案件（demo 可复现）。 */
function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (rand, arr) => arr[Math.floor(rand() * arr.length)];
function sampleN(rand, arr, n) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, n);
}

/** 主题包：换主题即换世界观（民国谍战已落地，其余可按同结构扩展）。 */
export const THEMES = {
  noir1930: {
    key: "noir1930",
    label: "民国谍战",
    kicker: "1937 · 上海滩",
    timeText: "案发于一个雷雨交加的午夜",
    surnames: ["沈", "顾", "白", "陆", "程", "苏", "霍", "闻", "裴", "唐", "莫", "卫"],
    given: ["慕梧", "之桓", "听澜", "砚秋", "漱玉", "寒山", "蕴之", "静姝", "怀瑾", "鹤年", "玉书", "稚卿"],
    victimRoles: ["报馆主笔", "银行襄理", "交际名媛", "军统译电员", "洋行买办", "大学教授"],
    suspectRoles: ["巡捕房探长", "地下交通员", "百乐门当红舞女", "当铺掌柜", "留洋医生", "报社记者", "青帮管事", "富商遗孀"],
    motives: [
      "为夺回那份能掀翻半个上海滩的密档",
      "为彻底埋葬一桩走私军火的旧案、灭掉唯一活口",
      "一段被辜负的旧情，恨意终于酿成杀机",
      "替惨死狱中的胞弟复仇",
      "受害者识破了他早已叛变的真实身份",
    ],
    redHerrings: [
      "欠着受害者一笔说不清的赌债",
      "曾与受害者争夺同一桩洋行生意而结怨",
      "因一封措辞暧昧的信件与受害者有过龃龉",
      "被受害者在报上影射过，怀恨在心",
    ],
    methods: [
      "在『{scene}』的雨幕里，被一支柯尔特点三八近距离结果",
      "在『{scene}』的那杯下午茶中，被掺进了无色无味的氰化物",
      "于『{scene}』后巷，被一条丝巾勒毙，再伪装成失足落水",
      "在『{scene}』的电梯井，演成了一场精心设计的'意外坠落'",
    ],
    evidences: ["一截银亮的怀表链", "一方沾着雪茄灰的手帕", "一枚刻字的白金袖扣", "一张褪色的舞厅纪念章"],
    sceneKinds: {
      meet: { label: "接头点", icon: "☕" },
      archive: { label: "密信点", icon: "✉" },
      lodging: { label: "落脚点", icon: "🛎" },
      scene: { label: "案发现场", icon: "⚑" },
    },
  },

  // 现代追凶：靠「实时路况下驾车赶不赶得到」洗清/坐实嫌疑人 —— 真实路况即裁判。
  modern: {
    key: "modern",
    label: "现代追凶",
    kicker: "今夜 · 都市",
    mode: "drive",
    timeText: "案发于一个暴雨夜的 23:40 前后",
    surnames: ["陈", "林", "王", "赵", "周", "吴", "郑", "孙", "马", "何", "罗", "高"],
    given: ["岩", "蔓", "睿", "宁", "哲", "薇", "凯", "蕾", "聪", "岚", "骁", "珂"],
    victimRoles: ["科技公司 CFO", "头部带货主播", "私募基金经理", "三甲医院科主任", "连锁餐饮创始人", "电竞战队领队"],
    suspectRoles: ["联合创始人", "前妻", "金牌代驾", "公司法务总监", "贴身助理", "民间放贷人", "竞品 VP", "私人健身教练"],
    motives: [
      "独吞那轮估值翻十倍、即将解禁的期权",
      "抹掉一笔做空爆仓、足以让他破产的隐秘债务",
      "一段被资本硬生生拆散的旧情，终于酿成杀机",
      "灭口一份能让整家公司退市的内部审计底稿",
      "骗取那份刚生效、受益人是自己的巨额意外险",
    ],
    redHerrings: [
      "欠着死者一笔难以启齿的网贷",
      "曾为一个项目的署名权与死者撕破脸",
      "因一条被截图的群聊与死者结怨",
      "被死者在直播里指名道姓嘲讽过",
    ],
    methods: [
      "在『{scene}』的地下车库被一记钝器结果",
      "从『{scene}』顶层连廊坠落，被伪装成失足",
      "在『{scene}』的电梯里被注入过量镇静剂",
      "在『{scene}』的安全通道被勒颈，再摆成醉酒倒地",
    ],
    evidences: [
      "一段被刻意删除的行车记录仪片段",
      "一条对不上时间的 ETC 通行记录",
      "一只仍与死者手机配对着的车载蓝牙",
      "一张叫错了地点的代驾订单",
    ],
    sceneKinds: {
      meet: { label: "最后现身", icon: "🍸" },
      archive: { label: "监控点", icon: "🎞" },
      lodging: { label: "路况关口", icon: "🚥" },
      scene: { label: "案发现场", icon: "🔪" },
    },
  },
};

const fullName = (rand, t) => pick(rand, t.surnames) + pick(rand, t.given);

/** 从分类 POI 池里挑一个未用过的；用尽则从备用池兜底。 */
function takeScene(rand, pools, kind, used, fallback) {
  const cand = (pools[kind] || []).filter((p) => p && !used.has(p.id));
  let chosen = cand.length ? pick(rand, cand) : null;
  if (!chosen) {
    const fb = fallback.filter((p) => p && !used.has(p.id));
    chosen = fb.length ? pick(rand, fb) : null;
  }
  if (chosen) used.add(chosen.id);
  return chosen;
}

const CLUE_TITLES = { meet: "最后的约见", archive: "半封密信", lodging: "不在场的破绽", scene: "现场还原" };

/**
 * 叙事生成（纯函数）。把真实地理织进线索与真相。
 * 输入一个已含 scenes(坐标/类型) / victim / suspects / solution 的案件对象，
 * 原地写入每条 clue.text / clue.unlocks 与 solution.reveal，并返回该对象。
 * @param {object} kase 案件对象
 * @param {object} [opts]
 * @param {Array} [opts.legs] 真实步行动线腿（含 durationMinutes），无则按距离估算步行时长
 */
export function narrate(kase, { legs = null } = {}) {
  const scenes = kase.scenes || [];
  const byKind = (k) => scenes.find((s) => s.kind === k);
  const meet = byKind("meet");
  const archive = byKind("archive");
  const lodging = byKind("lodging");
  const crime = scenes.find((s) => s.isCrimeScene) || byKind("scene");
  if (!meet || !archive || !lodging || !crime) return kase;

  const v = kase.victim || {};
  const sol = kase.solution || {};
  const surname = (sol.culpritName || "")[0] || "";
  const co = (s) => [s.lng, s.lat];
  const distM = (a, b) => Math.max(10, Math.round(haversine(co(a), co(b)) / 10) * 10);
  const dir = (a, b) => bearing8(co(a), co(b));
  // 真实 POI 类型；高德泛类型（如「餐饮相关」）回退到角色名词，避免读着别扭
  const KIND_NOUN = { meet: "咖啡馆", archive: "书店", lodging: "旅馆", scene: "地方" };
  const ty = (s) => {
    const raw = s && s.type ? String(s.type) : "";
    return !raw || /相关|服务|场所|其他|综合/.test(raw) ? KIND_NOUN[s.kind] || "地方" : raw;
  };
  const walkMin = (from, to) => {
    if (legs) {
      const L = legs.find((l) => l.fromOrder === from && l.toOrder === to);
      if (L && Number.isFinite(L.durationMinutes)) return Math.max(1, Math.round(L.durationMinutes));
    }
    const a = scenes.find((s) => s.order === from);
    const b = scenes.find((s) => s.order === to);
    if (a && b) return Math.max(1, Math.round(haversine(co(a), co(b)) / 80)); // 步行 ≈ 80 m/min
    return 1;
  };
  const setClue = (s, text, unlocks) => { s.clue = { title: (s.clue && s.clue.title) || CLUE_TITLES[s.kind] || "线索", text, unlocks }; };

  const dLC = distM(lodging, crime);
  const wLC = walkMin(lodging.order, crime.order);

  setClue(
    meet,
    `案发当晚，${v.name} 最后现身于${ty(meet)}『${meet.name}』${meet.address ? `（${meet.address}）` : ""}。伙计回忆，${v.name} 与一名${sol.culpritRole}模样的人在角落密谈了半个钟头，临走时脸色铁青，手里攥着一张烫金请柬。`,
    `死者死前见过一名「${sol.culpritRole}」。`
  );
  setClue(
    archive,
    `从『${meet.name}』向${dir(meet, archive)}约 ${distM(meet, archive)} 米，是${ty(archive)}『${archive.name}』。旧书堆里夹着半封烧残的信，残存的字迹写道——「……${sol.motive}……七日为限」。落款被火舌吞了，只剩一个「${surname}」字的右半边。`,
    `凶手动机：${sol.motive}；姓氏含「${surname}」。`
  );
  setClue(
    lodging,
    `${ty(lodging)}『${lodging.name}』距案发现场仅 ${dLC} 米、步行不过 ${wLC} 分钟。住客簿上 ${sol.culpritName} 登记午夜十二点退房，可门房记得分明：那夜雨大，他浑身湿透、过了两点才回——正是案发那段空白，这段脚程一个来回绰绰有余。`,
    `「${sol.culpritName}」的不在场被打破：从落脚点到现场只要 ${wLC} 分钟。`
  );
  setClue(
    crime,
    `回到案发现场——${ty(crime)}『${crime.name}』，就在${kase.area}。墙上的弹痕、地上的烟蒂，还有那${sol.evidence}，一切都指向同一个人。${v.name}${sol.method}。`,
    `手法与凶手锁定。`
  );

  sol.reveal =
    `凶手是 ${sol.culpritName}（${sol.culpritRole}）。${sol.motive}。` +
    `案发当晚，他从${ty(lodging)}『${lodging.name}』冒雨沿${dir(lodging, crime)}步行 ${wLC} 分钟赶到现场（直线 ${dLC} 米），${sol.method}，事后原路返回，伪造整夜未出的不在场证明。` +
    `若非『${archive.name}』那半封密信，与门房记下的两小时空白，几乎天衣无缝。`;
  kase.solution = sol;
  return kase;
}

/**
 * 生成案件。
 * @param {object} o
 * @param {Record<string, Array>} o.poisByKind 分类真实 POI 池：{meet,archive,lodging,scene}
 * @param {Array} o.allPois 全部真实 POI（兜底）
 * @param {string} o.area 街区名（用于标题）
 * @param {string} [o.themeKey="noir1930"]
 * @param {number} [o.seed]
 * @param {number} [o.suspects=3]
 * @returns 案件对象（不含 route，由编排器补真实步行动线；prose 已由 narrate 填充）
 */
export function generateCase({ poisByKind, allPois, area, themeKey = "noir1930", seed, suspects = 3 }) {
  const t = THEMES[themeKey] || THEMES.noir1930;
  const usedSeed = Number.isFinite(seed) ? seed >>> 0 : (Date.now() >>> 0);
  const rand = mulberry32(usedSeed);

  const used = new Set();
  const meet = takeScene(rand, poisByKind, "meet", used, allPois);
  const archive = takeScene(rand, poisByKind, "archive", used, allPois);
  const lodging = takeScene(rand, poisByKind, "lodging", used, allPois);
  const crime = takeScene(rand, poisByKind, "scene", used, allPois);
  const picked = [meet, archive, lodging, crime].filter(Boolean);
  if (picked.length < 4) {
    return { error: "案发街区可用地点不足 4 处，换更繁华的街区或调大半径再试。", poolSize: allPois.length };
  }

  // 人物（RNG 顺序固定，保证同 seed 复现）
  const victim = { name: fullName(rand, t), role: pick(rand, t.victimRoles) };
  const nSus = Math.max(3, Math.min(4, suspects));
  const roles = sampleN(rand, t.suspectRoles, nSus);
  const culpritIdx = Math.floor(rand() * nSus);
  const realMotive = pick(rand, t.motives);
  const herrings = sampleN(rand, t.redHerrings, nSus);
  const culpritName = fullName(rand, t);
  const culpritRole = roles[culpritIdx];

  const suspectList = roles.map((role, i) => {
    const isCulprit = i === culpritIdx;
    const name = isCulprit ? culpritName : fullName(rand, t);
    return {
      id: `s${i + 1}`,
      name,
      role,
      motive: isCulprit ? realMotive : herrings[i],
      alibi: isCulprit
        ? `自称当晚夜宿『${lodging.name}』未曾外出`
        : pick(rand, [`称整夜在公馆打牌`, `自述一直在店中盘账`, `说在码头接一批货`, `称卧病在床`]),
    };
  });

  const method = pick(rand, t.methods).replace("{scene}", crime.name);
  const evidence = pick(rand, t.evidences);

  // 场景结构（坐标/类型/角色/图标）；线索文案由 narrate 按真实地理生成
  const mk = (order, kind, poi, extra = {}) => ({
    order,
    kind,
    role: t.sceneKinds[kind].label,
    icon: t.sceneKinds[kind].icon,
    name: poi.name,
    type: poi.type,
    address: poi.address,
    lng: poi.lng,
    lat: poi.lat,
    rating: poi.rating || null,
    clue: { title: CLUE_TITLES[kind] },
    ...extra,
  });
  const scenes = [
    mk(1, "meet", meet),
    mk(2, "archive", archive),
    mk(3, "lodging", lodging),
    mk(4, "scene", crime, { isCrimeScene: true }),
  ];

  const kase = {
    theme: { key: t.key, label: t.label, kicker: t.kicker },
    area,
    title: `此城有案 · ${area}疑案`,
    timeText: t.timeText,
    victim,
    suspects: suspectList,
    scenes,
    solution: { culpritId: `s${culpritIdx + 1}`, culpritName, culpritRole, method, motive: realMotive, evidence, reveal: "" },
    difficulty: nSus >= 4 ? 4 : 3,
    seed: usedSeed,
    spanMeters: Math.round(
      Math.max(...scenes.map((a) => Math.max(...scenes.map((b) => haversine([a.lng, a.lat], [b.lng, b.lat])))))
    ),
  };

  return narrate(kase); // 先按直线距离估算步行时长；编排器拿到真实动线后会再 narrate 一次
}

const MODERN_CLUE_TITLES = { meet: "最后的影像", archive: "锁定窗口", lodging: "路况裁判", scene: "现场还原" };

/**
 * 生成现代追凶案件（结构层，不含驾车裁定）。
 * 嫌疑人各落在一个真实据点 POI；真凶/动机/不在场由 narrateModern 按实时驾车耗时裁定。
 * @param {object} o
 * @param {Record<string,Array>} o.poisByKind 场景 POI 池
 * @param {Array} o.allPois 全部 POI（兜底）
 * @param {Array} o.suspectPlaces 嫌疑人据点候选 POI
 */
export function generateModernCase({ poisByKind, allPois, suspectPlaces = [], area, seed, suspects = 3 }) {
  const t = THEMES.modern;
  const usedSeed = Number.isFinite(seed) ? seed >>> 0 : (Date.now() >>> 0);
  const rand = mulberry32(usedSeed);

  const used = new Set();
  const meet = takeScene(rand, poisByKind, "meet", used, allPois);
  const mon = takeScene(rand, poisByKind, "archive", used, allPois);
  const gate = takeScene(rand, poisByKind, "lodging", used, allPois);
  const crime = takeScene(rand, poisByKind, "scene", used, allPois);
  if ([meet, mon, gate, crime].filter(Boolean).length < 4) {
    return { error: "案发街区可用地点不足 4 处，换更繁华的街区或调大半径再试。", poolSize: allPois.length };
  }

  const victim = { name: fullName(rand, t), role: pick(rand, t.victimRoles) };
  const nSus = Math.max(3, Math.min(4, suspects));
  const roles = sampleN(rand, t.suspectRoles, nSus);
  const realMotive = pick(rand, t.motives);
  const herrings = sampleN(rand, t.redHerrings, nSus);

  const placePool = (suspectPlaces || []).filter((p) => p && Number.isFinite(p.lng) && !used.has(p.id));
  const places = sampleN(rand, placePool, Math.min(nSus, placePool.length));
  if (places.length < nSus) {
    return { error: `嫌疑人据点不足（需 ${nSus} 处，仅 ${places.length} 处）。调大半径或换更密集的街区。` };
  }

  const suspectList = roles.map((role, i) => ({
    id: `s${i + 1}`,
    name: fullName(rand, t),
    role,
    motive: herrings[i], // 真凶动机在 narrateModern 里按路况裁定后覆盖
    place: { id: places[i].id, name: places[i].name, type: places[i].type, address: places[i].address, lng: places[i].lng, lat: places[i].lat },
  }));

  const method = pick(rand, t.methods).replace("{scene}", crime.name);
  const evidence = pick(rand, t.evidences);

  const sc = (order, kind, poi, extra = {}) => ({
    order, kind,
    role: t.sceneKinds[kind].label,
    icon: t.sceneKinds[kind].icon,
    name: poi.name, type: poi.type, address: poi.address, lng: poi.lng, lat: poi.lat, rating: poi.rating || null,
    clue: { title: MODERN_CLUE_TITLES[kind] },
    ...extra,
  });
  const scenes = [sc(1, "meet", meet), sc(2, "archive", mon), sc(3, "lodging", gate), sc(4, "scene", crime, { isCrimeScene: true })];

  return {
    theme: { key: t.key, label: t.label, kicker: t.kicker, mode: "drive" },
    area,
    title: `此城有案 · ${area}追凶`,
    timeText: t.timeText,
    victim,
    suspects: suspectList,
    scenes,
    solution: { culpritId: null, culpritName: null, culpritRole: null, method, motive: realMotive, evidence, reveal: "" },
    difficulty: nSus >= 4 ? 4 : 3,
    seed: usedSeed,
    mode: "drive",
    spanMeters: Math.round(
      Math.max(...scenes.map((a) => Math.max(...scenes.map((b) => haversine([a.lng, a.lat], [b.lng, b.lat])))))
    ),
  };
}

/**
 * 现代追凶叙事（纯函数）。嫌疑人需已带 driveMinutes/distanceMeters/traffic（由编排器实时驾车核验填入）。
 * 裁定案发窗口 W = 第二快的驾车耗时；耗时 > W 且非真凶者「洗清」；真凶 = 驾车最快者，赋真动机。
 * 原地写入 suspects[].cleared/alibi、scenes[].clue、solution.*、kase.window，并返回 kase。
 */
export function narrateModern(kase) {
  const scenes = kase.scenes || [];
  const byKind = (k) => scenes.find((s) => s.kind === k);
  const meet = byKind("meet");
  const mon = byKind("archive");
  const gate = byKind("lodging");
  const crime = scenes.find((s) => s.isCrimeScene) || byKind("scene");
  const v = kase.victim || {};
  const sol = kase.solution || {};
  const realMotive = sol.motive;
  const sus = kase.suspects || [];

  const withDrive = sus.filter((s) => Number.isFinite(s.driveMinutes));
  if (!withDrive.length) { kase.window = null; return kase; }
  const sorted = withDrive.slice().sort((a, b) => a.driveMinutes - b.driveMinutes);
  const culprit = sorted[0];
  const second = sorted[1] || sorted[0];
  const W = Math.max(1, Math.round(second.driveMinutes)); // 最快的两人都在窗口内，其余洗清
  kase.window = W;
  const rd = (s) => Math.round(s.driveMinutes);
  const tl = (s) => (s.traffic && s.traffic.label) || "路况未知";

  sus.forEach((s) => {
    if (!Number.isFinite(s.driveMinutes)) { s.cleared = false; s.alibi = "据点不明，无法核验作案时间。"; return; }
    s.cleared = rd(s) > W && s.id !== culprit.id;
    s.alibi = s.cleared
      ? `案发窗口仅 ${W} 分钟，从『${s.place.name}』驾车需 ${rd(s)} 分钟（${tl(s)}），赶不到——已洗清。`
      : `从『${s.place.name}』驾车 ${rd(s)} 分钟（${tl(s)}）即可抵达，落在 ${W} 分钟窗口内——无法排除。`;
  });

  culprit.motive = realMotive;
  sol.culpritId = culprit.id;
  sol.culpritName = culprit.name;
  sol.culpritRole = culprit.role;

  const clearedList = sus.filter((s) => s.cleared);
  const fartherButFaster = clearedList.some(
    (s) => Number.isFinite(s.distanceMeters) && Number.isFinite(culprit.distanceMeters) && s.distanceMeters < culprit.distanceMeters
  );

  if (meet) meet.clue = { title: (meet.clue && meet.clue.title) || MODERN_CLUE_TITLES.meet, text: `案发前，${v.name}（${v.role}）最后出现在『${meet.name}』，监控拍到他独自离开、神色慌张。`, unlocks: `死者最后现身：${meet.name}。` };
  if (mon) mon.clue = { title: (mon.clue && mon.clue.title) || MODERN_CLUE_TITLES.archive, text: `调取『${mon.name}』一带的监控与死者手机数据，把作案时间死死卡进 ${W} 分钟内——最后一通电话之后、尸体被发现之前。`, unlocks: `案发窗口 = ${W} 分钟。` };
  if (gate) gate.clue = { title: (gate.clue && gate.clue.title) || MODERN_CLUE_TITLES.lodging, text: `那 ${W} 分钟正逢暴雨晚高峰，全城路况成了本案的裁判：谁能在窗口内驾车赶到『${crime ? crime.name : ""}』，实时路况一算便知（右侧逐人核验）。`, unlocks: `用实时驾车耗时核验每个人能否赶到。` };
  if (crime) crime.clue = { title: (crime.clue && crime.clue.title) || MODERN_CLUE_TITLES.scene, text: `案发现场『${crime.name}』，就在${kase.area}。${v.name}${sol.method}，现场遗下${sol.evidence}。`, unlocks: `手法与物证锁定。` };

  const clearedNames = clearedList.map((s) => `${s.name}（${rd(s)}分钟）`).join("、");
  sol.reveal =
    `案发窗口只有 ${W} 分钟。实时路况把${clearedNames ? ` ${clearedNames} ` : "其余人"}堵在了路上，统统赶不到现场；` +
    `唯有 ${culprit.name}（${culprit.role}）从『${culprit.place.name}』走的路${tl(culprit)}，${rd(culprit)} 分钟就插到了『${crime ? crime.name : ""}』。` +
    (fartherButFaster ? `——论直线他家并非最近，却偏偏赶上一路畅通，这恰恰是破绽。` : ``) +
    `再加现场那${sol.evidence}，与他${realMotive}的动机，铁证如山。`;
  kase.solution = sol;
  return kase;
}
