// v3 单厂商快捷切换的厂商目录（2026-10-16 方案1）。
// v3 yaml 是单厂商结构（llm.baseUrl/apiKey/model 直连），没有 v2 的 providers[]
// 可切换列表。本目录是面板侧的候选清单——「切换」= 把目录条目写入 yaml llm 块
// + 重启网关。key 走 ${apiKeyEnv} 插值，值只在启动件 bat 里（本模块零明文）。
//
// 目录 = 内置预设 + 用户追加（存 JSON 文件，面板重启后保留）。
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseDocument } from "yaml";

export interface CatalogVendor {
  name: string;
  baseUrl: string;
  apiKeyEnv: string;
  model: string;
  /** 切换时写入 llm.headers 的请求头（opencode-go 强制 session 头这类专项） */
  headers?: Record<string, string>;
  /** 供模型下拉/说明（纯展示，不参与切换写入） */
  models?: string[];
  /**
   * 该厂商的并发闸门上限（切换时写入 llm.maxConcurrency）。网关闸门按 baseUrl
   * 分桶、同一时刻只激活一家厂商，故「条目级上限」随切换生效即可实现按厂商
   * 并发。undefined=未设定（切换保留 yaml 现值）；null=用户显式清除条目级
   * 设定（同样回落 yaml 现值，但压过内置预设值）。zhipu-free 设 1：晚高峰
   * 持续触发上游「访问量过大」（2026-10-18 实证），串行最稳。
   */
  maxConcurrency?: number | null;
  note?: string;
  /** true = 用户通过面板新增（存 overrides JSON）；false = 内置预设 */
  custom?: boolean;
}

/** 面板内置厂商目录。顺序即 VENDORS 卡展示顺序。 */
const BUILTIN: CatalogVendor[] = [
  {
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    apiKeyEnv: "TDAI_KEY_OPENROUTER",
    model: "nvidia/nemotron-3.5-super-vl:free",
    models: ["nvidia/nemotron-3.5-super-vl:free", "nvidia/nemotron-3-ultra-550b-a55b:free"],
    note: "免费档 · 1M 上下文 · 推理模型（thinking 注入不被理会）",
  },
  {
    name: "opencode-go",
    baseUrl: "https://opencode.ai/zen/go/v1",
    apiKeyEnv: "TDAI_KEY_OPENCODE",
    model: "deepseek-v4.1-flash",
    models: ["deepseek-v4.1-flash", "deepseek-v4-flash", "glm-5.3-flash"],
    headers: { "x-opencode-session": "8ae1bd54-2614-41ae-9ada-c21a2a3e7a00" },
    note: "强制 x-opencode-session 头（切换时自动带上）",
  },
  {
    name: "zhipu-free",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    apiKeyEnv: "TDAI_KEY_ZHIPU",
    model: "glm-4.7-flash",
    models: ["glm-4.7-flash", "glm-4.5-flash"],
    maxConcurrency: 1, // 晚高峰持续触发上游「访问量过大」（2026-10-18 实证），串行最稳
    note: "免费档 · 晚高峰易 429 拥堵（退避已兜底）",
  },
  {
    // v2 在役遗产（2026-10-18 用户要求移植）：智谱 coding plan 订阅端点，
    // key 与 zhipu-free 共用 TDAI_KEY_ZHIPU（v2 期即同变量）
    name: "智谱coding plan",
    baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
    apiKeyEnv: "TDAI_KEY_ZHIPU",
    model: "glm-5.3-flash",
    models: ["glm-4.5", "glm-4.5-air", "glm-4.6", "glm-4.7", "glm-5", "glm-5-turbo", "glm-5.1", "glm-5.2", "glm-5.3", "glm-5.3-flash"],
    note: "coding plan 订阅端点（v2 遗产）· key 与 zhipu-free 共用",
  },
  {
    name: "deepseek-official",
    baseUrl: "https://api.deepseek.com/v1",
    apiKeyEnv: "TDAI_KEY_DEEPSEEK",
    model: "deepseek-flash",
    models: ["deepseek-flash", "deepseek-v4-pro"],
    note: "官方按量付费",
  },
];

/** 用户追加目录的存放路径（面板 dataDir 下）；由调用方传入目录路径 */
let overridesPath = "";

export function initCatalogOverrides(dataDir: string): void {
  const dir = join(dataDir, "panel-catalog");
  mkdirSync(dir, { recursive: true });
  overridesPath = join(dir, "vendor-overrides.json");
}

function loadOverrides(): CatalogVendor[] {
  if (!overridesPath || !existsSync(overridesPath)) return [];
  let raw: string;
  try {
    raw = readFileSync(overridesPath, "utf-8");
  } catch {
    return [];
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) throw new Error("内容不是数组");
    return parsed as CatalogVendor[];
  } catch (e) {
    // P0 防丢（2026-10-19 巡检）：坏文件**改名保留**——否则下一次 saveOverrides
    // 会用空数组静默覆盖，用户全部自建条目无声丢失。改走内置预设，坏数据可人工恢复。
    const backup = `${overridesPath}.corrupt-${Date.now()}`;
    try {
      renameSync(overridesPath, backup);
      console.error(
        `[vendorCatalog] vendor-overrides.json 解析失败，坏文件已保留为 ${backup}；目录回退内置预设。原因: ${e instanceof Error ? e.message : String(e)}`,
      );
    } catch (re) {
      console.error(
        `[vendorCatalog] vendor-overrides.json 解析失败且备份失败（保留原文件，写入口可能继续失败）。解析错误: ${e instanceof Error ? e.message : String(e)}；备份错误: ${re instanceof Error ? re.message : String(re)}`,
      );
    }
    return [];
  }
}

function saveOverrides(entries: CatalogVendor[]): void {
  if (!overridesPath) throw new Error("catalog overrides path not initialized");
  mkdirSync(dirname(overridesPath), { recursive: true });
  // 原子写（tmp+rename）：进程崩溃/断电不留半截 JSON（半截文件正是上面 P0 的主要来源）
  const tmp = `${overridesPath}.tmp`;
  writeFileSync(tmp, JSON.stringify(entries, null, 2), "utf-8");
  renameSync(tmp, overridesPath);
}

/** 合并后的完整目录：内置预设在前、用户追加在后（同名按字段叠加——
 * override 只带改动字段（如测连通回填的 models）时，未覆盖字段沿用内置
 * 新值；2026-10-18 曾因整体替换把新加的内置 maxConcurrency 影子掉） */
export function getCatalog(): CatalogVendor[] {
  const overrides = loadOverrides();
  const merged = [...BUILTIN];
  for (const o of overrides) {
    const idx = merged.findIndex((b) => b.name === o.name);
    if (idx >= 0) merged[idx] = { ...merged[idx], ...o, custom: false };
    else merged.push({ ...o, custom: true });
  }
  return merged;
}

/** 新增厂商到目录（写 overrides JSON，重启面板不丢；重名拒绝） */
export function addCatalogVendor(entry: CatalogVendor): void {
  const all = getCatalog();
  if (all.some((v) => v.name === entry.name)) {
    throw new Error(`厂商已存在: ${entry.name}`);
  }
  const overrides = loadOverrides();
  overrides.push({ ...entry, custom: true });
  saveOverrides(overrides);
}

/** 删除用户追加的目录条目（内置预设不可删） */
export function removeCatalogVendor(name: string): boolean {
  const overrides = loadOverrides();
  const filtered = overrides.filter((v) => v.name !== name);
  if (filtered.length === overrides.length) return false; // 不是用户追加的（内置或不存在）
  saveOverrides(filtered);
  return true;
}

/**
 * 编辑目录条目（2026-10-18 用户需求：未切换的厂商也要有「编」）。
 * 只改目录预设（下次切换时写入 yaml 的值），不动在役配置、不重启网关。
 * name 是主键不可改；内置条目经 override 全量覆盖（getCatalog 同名合并语义），
 * 因此 override 必须携带解析后条目的全部字段。
 */
export function updateCatalogEntry(name: string, patch: Partial<Omit<CatalogVendor, "name">>): void {
  const all = getCatalog();
  const entry = all.find((v) => v.name === name);
  if (!entry) throw new Error(`目录中不存在厂商: ${name}`);
  const merged: CatalogVendor = { ...entry, ...patch, name };
  // 空 headers 对象保留为「显式无头」标记（{} 写入=不发额外头）：不能删键——
  // 否则字段级合并下会回落内置预设的 headers，用户对内置条目的显式清空失效
  const overrides = loadOverrides();
  const idx = overrides.findIndex((v) => v.name === name);
  if (idx >= 0) overrides[idx] = merged;
  else overrides.push(merged);
  saveOverrides(overrides);
}

/**
 * 把实测模型清单持久化到目录条目（2026-10-16 审计 P1-3）。**最小 patch**：
 * 内置条目只存 {name, models}（读取时与内置字段级合并）——曾存全量快照，
 * 内置预设后续新增的字段（如 maxConcurrency）被旧快照影子掉（2026-10-18
 * 实证：切换后 zhipu-free 并发 1 未生效）。自建条目本就有完整 override，
 * 只改其中 models。
 */
export function updateCatalogModels(name: string, models: string[]): void {
  const all = getCatalog();
  const entry = all.find((v) => v.name === name);
  if (!entry) throw new Error(`目录中不存在厂商: ${name}`);
  const overrides = loadOverrides();
  const idx = overrides.findIndex((v) => v.name === name);
  if (idx >= 0) {
    const prev = overrides[idx]!;
    overrides[idx] = { ...prev, models };
  } else {
    overrides.push({ name, models } as CatalogVendor);
  }
  saveOverrides(overrides);
}

const normUrl = (u: string | undefined): string => String(u ?? "").trim().replace(/\/+$/, "");

/**
 * 当前生效的目录条目名 = yaml llm.baseUrl 与目录条目 baseUrl 精确匹配
 * （忽略尾斜杠）；都不匹配（yaml 被手工改成目录外的厂商）→ null。
 */
export function activeCatalogName(yamlPath: string): string | null {
  try {
    const doc = parseDocument(readFileSync(yamlPath, "utf-8"));
    if (doc.errors.length > 0) return null;
    const llm = (doc.toJS() as { llm?: Record<string, unknown> }).llm;
    if (!llm) return null;
    const base = normUrl(llm.baseUrl as string);
    if (!base) return null;
    return getCatalog().find((v) => normUrl(v.baseUrl) === base)?.name ?? null;
  } catch {
    return null;
  }
}

export function catalogEntry(name: string): CatalogVendor | undefined {
  return getCatalog().find((v) => v.name === name);
}
