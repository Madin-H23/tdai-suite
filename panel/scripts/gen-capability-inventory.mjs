#!/usr/bin/env node
/**
 * 能力台账的「机器可核」清单生成器（2026-10-20）。
 *
 * 目的：功能台账（docs/CAPABILITIES.md）若只靠手写，几周后必然与代码脱节，
 * 于是「迁移时漏功能」又会发生（上次 v2→v3 就这样：面板四路径仍指 v2、切厂商
 * 层模型残留、yaml 注释漂移，均是「文档/清单没跟着代码走」）。
 *
 * 本脚本从代码里**反向盘点**当前实际存在的接口与入口，写进台账的
 * <!-- inventory:start --> … <!-- inventory:end --> 区间：
 *   - 面板 HTTP 路由（server/**\/*.ts 全量扫描，含 app.use 挂载的子路由）
 *   - 面板 UI 标签页（DataTabs 的 TAB_INFO）
 *   - 网关在役 yaml 的能力键（llm / memory 块的第一层键）
 *
 * 三种用法：
 *   node scripts/gen-capability-inventory.mjs               # 刷新台账里的清单
 *   node scripts/gen-capability-inventory.mjs --check       # 清单过期则 exit 1
 *   node scripts/gen-capability-inventory.mjs --coverage    # 代码有、矩阵没登记 → 点名
 *   node scripts/gen-capability-inventory.mjs --baseline f  # 与旧版基线对账：旧版有、新版没了
 *
 * 2026-10-20 审查修正：①路由扫描漏了 server/relays/router.ts（app.use 挂载）
 * ②--coverage 用子串片段判登记 → 假阳性（4 条未登记路由被判已登记）
 * ③--check 在 CRLF 工作区恒为过期 ④yaml 块解析多处边界静默出错
 * ⑤标签页用"含中文"猜来源（英文名新视图漏点名、中文名 App 页面误点名）
 * ⑥缺网关 yaml 时静默降级、--check 仍 exit 0。
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const DOC = join(root, "docs", "CAPABILITIES.md");
const START = "<!-- inventory:start -->";
const END = "<!-- inventory:end -->";
const GATEWAY_DIR = process.env.TDAI_GATEWAY_DIR ?? "D:/develop/TencentDB-Agent-Memory/v3-wt/MemoryCore";

const read = (p) => {
  try {
    return readFileSync(p, "utf-8");
  } catch {
    return "";
  }
};
/** 统一换行（Windows CRLF 检出必须归一，否则逐行比对必不等） */
const nl = (s) => String(s ?? "").replace(/\r\n/g, "\n");

/** 递归列出 server/ 下所有 .ts 文件 */
function serverTsFiles(dir) {
  const out = [];
  const walk = (d) => {
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile() && e.name.endsWith(".ts")) out.push(full);
    }
  };
  walk(dir);
  return out;
}

/**
 * 面板路由清单：app.get/post/put/delete("/api/...") + app.use("/api/xxx", router)
 * 挂载的子路由（子路由在 router.ts 里写的是相对路径 → 按挂载前缀补全）。
 */
function panelRoutes() {
  const found = new Map();
  const serverDir = join(root, "server");

  // 第一遍：找出「路由工厂 → 挂载前缀」的对应关系
  //   app.ts: app.use("/api/relays", createRelaysRouter(...)) ⇒ createRelaysRouter → /api/relays
  //   挂载写在 app.ts、路由写在别的文件，必须两遍扫（同文件猜不到）。
  const appText = nl(read(join(serverDir, "app.ts")));
  const mountByFactory = new Map();
  const mountRe = /app\.use\(\s*["'`]([^"'`]+)["'`]\s*,\s*(create[A-Za-z0-9_]*Router)/g;
  let mm;
  while ((mm = mountRe.exec(appText))) {
    mountByFactory.set(mm[2], mm[1].replace(/\/$/, ""));
  }

  for (const full of serverTsFiles(serverDir)) {
    const rel = relative(root, full).replace(/\\/g, "/");
    const text = nl(read(full));
    if (!text) continue;
    // 1) 顶层路由（写绝对路径）
    const re1 = /\b(?:app|router)\.(get|post|put|delete)\(\s*["'`]([^"'`]+)["'`]/g;
    let m;
    const relativePaths = new Set();
    while ((m = re1.exec(text))) {
      found.set(`${m[1].toUpperCase()} ${m[2]}`, rel);
      if (m[2].startsWith("/") && !m[2].startsWith("/api")) relativePaths.add(`${m[1].toUpperCase()} ${m[2]}`);
    }
    // 2) 子路由：本文件导出的 router 工厂若被挂载 → 路径补挂载前缀
    const factoryRe = /export function (create[A-Za-z0-9_]*Router)\b/g;
    const prefixes = [];
    while ((m = factoryRe.exec(text))) {
      const pre = mountByFactory.get(m[1]);
      if (pre) prefixes.push(pre);
    }
    if (prefixes.length) {
      const re2 = /\brouter\.(get|post|put|delete)\(\s*["'`]([^"'`]+)["'`]/g;
      while ((m = re2.exec(text))) {
        for (const pre of prefixes) {
          const p = `${pre}${m[2] === "/" ? "" : m[2]}`;
          found.set(`${m[1].toUpperCase()} ${p}`, rel);
          // 带前缀的才是真实路径，裸相对路径（如 "/:id/start"）丢弃
          found.delete(`${m[1].toUpperCase()} ${m[2]}`);
        }
      }
    }
  }
  return [...found.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

/** 面板 UI 标签页：只取 DataTabs 的 TAB_INFO（数据视图），不取 App 的页面枚举 */
function panelTabs() {
  const tabs = new Set();
  const dt = nl(read(join(root, "src/DataTabs.tsx")));
  const infoBlock = /const TAB_INFO[^=]*=\s*\{([\s\S]*?)\n\};/.exec(dt);
  if (infoBlock) {
    const re = /^\s*["'`]([^"'`]+)["'`]\s*:/gm;
    let m;
    while ((m = re.exec(infoBlock[1]))) tabs.add(m[1]);
  }
  return [...tabs].sort();
}

/** 网关在役 yaml 的能力键（llm / memory 块的第一层键） */
function gatewayKeys() {
  const yaml = nl(read(join(GATEWAY_DIR, "tdai-gateway.yaml")));
  if (!yaml.trim()) return { llm: [], memory: [], missing: true };
  const grab = (block) => {
    const lines = yaml.split("\n");
    const start = lines.findIndex((l) => l.replace(/#.*$/, "").trim() === `${block}:`);
    if (start < 0) return [];
    const keys = [];
    for (let i = start + 1; i < lines.length; i++) {
      const line = lines[i];
      if (line.trim() === "") continue;
      if (!/^\s/.test(line)) break; // 下一个零缩进键 → 块结束
      const m = /^ {2}([A-Za-z][A-Za-z0-9_]*):/.exec(line);
      if (m) keys.push(m[1]);
    }
    return keys;
  };
  return { llm: grab("llm"), memory: grab("memory"), missing: false };
}

function gitHead(dir) {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "--short", "HEAD"], { encoding: "utf-8" }).trim();
  } catch {
    return "unknown";
  }
}

function buildInventory() {
  const routes = panelRoutes();
  const tabs = panelTabs();
  const gw = gatewayKeys();

  const lines = [];
  lines.push(START);
  lines.push(`<!-- 由 scripts/gen-capability-inventory.mjs 生成于 ${new Date().toISOString()}；请勿手改本区间 -->`);
  lines.push("");
  lines.push(`- 面板 HTTP 路由：**${routes.length}** 条（扫 server/** 全量，含 app.use 挂载的子路由）`);
  lines.push(`- 面板 UI 数据视图：**${tabs.length}** 个（取自 DataTabs 的 TAB_INFO）`);
  if (gw.missing) {
    lines.push("- ⚠️ **未读到网关在役 yaml**（路径不存在或为空）——网关侧能力未被盘点，--check 会因此失败");
  } else {
    lines.push(`- 网关在役 yaml 能力键：llm 块 **${gw.llm.length}** / memory 块 **${gw.memory.length}**（第一层键）`);
  }
  lines.push("");
  lines.push("### 面板 HTTP 路由（代码实际存在）");
  lines.push("");
  lines.push("| 方法 | 路径 | 定义位置 |");
  lines.push("|---|---|---|");
  for (const [key, rel] of routes) {
    const [method, path] = key.split(" ");
    lines.push(`| \`${method}\` | \`${path}\` | \`${rel}\` |`);
  }
  lines.push("");
  lines.push(`### 面板 UI 数据视图（${tabs.length}）`);
  lines.push("");
  for (const t of tabs) lines.push(`- ${t}`);
  lines.push("");
  if (!gw.missing) {
    lines.push("### 网关在役 yaml 能力键（第一层）");
    lines.push("");
    lines.push(`- llm：${gw.llm.map((k) => `\`${k}\``).join("、")}`);
    lines.push(`- memory：${gw.memory.map((k) => `\`${k}\``).join("、")}`);
    lines.push("");
  }
  lines.push(END);
  return lines.join("\n");
}

const inventory = buildInventory();

if (!existsSync(DOC)) {
  console.error(`台账文件不存在：${DOC}`);
  process.exit(2);
}
const doc = nl(read(DOC));
const s = doc.indexOf(START);
const e = doc.indexOf(END);
if (s < 0 || e < 0) {
  console.error(`台账缺少标记区间（${START} / ${END}）`);
  process.exit(2);
}
const current = doc.slice(s, e + END.length);

/** 登记判据：矩阵正文出现该路由的**完整路径**（方法+路径都算）——片段不作通过依据 */
function registeredRoutes(markdown) {
  const body = markdown.slice(0, markdown.indexOf(START));
  const out = new Set();
  for (const [key] of panelRoutes()) {
    const [method, path] = key.split(" ");
    if (body.includes(path) || body.includes(`${method} ${path}`)) out.add(key);
  }
  return out;
}

if (process.argv.includes("--coverage")) {
  const body = doc.slice(0, doc.indexOf(START));
  const registered = registeredRoutes(doc);
  const hints = [];
  for (const [key] of panelRoutes()) {
    if (!registered.has(key)) hints.push(`路由未在矩阵登记：${key}`);
  }
  for (const t of panelTabs()) {
    if (!body.includes(t)) hints.push(`数据视图未在矩阵登记：${t}`);
  }
  const strict = process.argv.includes("--strict");
  if (!hints.length) {
    console.log("✓ 矩阵已覆盖代码里的全部路由与数据视图（无未登记项）");
    process.exit(0);
  }
  console.log(`⚠️ 矩阵可能漏登记 ${hints.length} 项（新增功能后请补矩阵行）：`);
  for (const h of hints) console.log("  -", h);
  if (strict) process.exit(1);
  process.exit(0);
}

if (process.argv.includes("--baseline")) {
  // 与旧版基线对账：**旧版有、新版没了** —— 这才是「迁移漏功能」的可执行检查
  const idx = process.argv.indexOf("--baseline");
  const basePath = idx >= 0 ? process.argv[idx + 1] : "";
  if (!basePath || !existsSync(basePath)) {
    console.error("用法：node scripts/gen-capability-inventory.mjs --baseline <基线文件>");
    process.exit(2);
  }
  const baseText = nl(read(basePath));
  const baseRoutes = new Set();
  for (const line of baseText.split("\n")) {
    const m = /^\s*\|\s*`?(GET|POST|PUT|DELETE)`?\s*\|\s*`([^`]+)`/.exec(line);
    if (m) baseRoutes.add(`${m[1]} ${m[2]}`);
  }
  const nowRoutes = new Set(panelRoutes().map(([k]) => k));
  const missing = [...baseRoutes].filter((r) => !nowRoutes.has(r)).sort();
  if (!missing.length) {
    console.log(`✓ 与基线对账：基线 ${baseRoutes.size} 条路由全部仍在（无「旧版有、新版没有」）`);
    process.exit(0);
  }
  console.error(`❌ 与基线对账发现 ${missing.length} 条「旧版有、新版没有」的路由：`);
  for (const r of missing) console.error("  -", r);
  process.exit(1);
}

if (process.argv.includes("--check")) {
  // 比对时忽略「生成时间」一行（每次都变）；其余（路由/视图/yaml 键）必须完全一致。
  const normalize = (x) =>
    x
      .split("\n")
      .filter((l) => !l.startsWith("<!-- 由 scripts/"))
      .join("\n")
      .trim();
  const gw = gatewayKeys();
  if (gw.missing) {
    console.error("❌ 未读到网关在役 yaml：网关侧能力未被盘点，台账不完整（--check 失败）");
    process.exit(1);
  }
  if (normalize(current) !== normalize(inventory)) {
    console.error("❌ 能力台账的机器清单已过期：跑 node scripts/gen-capability-inventory.mjs 刷新");
    process.exit(1);
  }
  console.log("✓ 能力台账的机器清单与代码一致");
  process.exit(0);
}

const nextDoc = doc.slice(0, s) + inventory + doc.slice(e + END.length);
if (nextDoc === read(DOC)) {
  console.log("台账清单已是最新（未改动文件）");
} else {
  writeFileSync(DOC, nextDoc, "utf-8");
  console.log("已刷新台账机器清单：", DOC);
}
