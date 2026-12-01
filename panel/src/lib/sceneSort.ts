// L2 场景块列表排序（2026-11-05 用户需求「L2 场景块下增加排序」）：
// 纯函数，供 DataTabs 的「过滤 + 排序」组合使用；META 元数据（created/updated/heat）
// 从文件内容解析（parseSceneContent），缺失/非法的行统一排到有值行之后，
// 且缺失行之间保持原相对顺序（稳定排序）。
import { parseSceneContent } from "./scene.js";

export type SceneSortKey = "default" | "heat" | "updated" | "created" | "size" | "name";

export const SCENE_SORT_LABELS: Array<{ key: SceneSortKey; label: string; title: string }> = [
  { key: "default", label: "默认", title: "服务端目录读取顺序（文件名）" },
  { key: "heat", label: "热度", title: "按 META heat 降序（缺失排最后）" },
  { key: "updated", label: "最近更新", title: "按 META updated 降序（缺失排最后）" },
  { key: "created", label: "创建", title: "按 META created 降序（缺失排最后）" },
  { key: "size", label: "大小", title: "按文件字符数降序（content.length，与网关帽同口径）" },
  { key: "name", label: "文件名", title: "按文件名升序（中文拼音序）" },
];

/** 取 META 中最后一个同名键的值（键可重复，后者覆盖前者） */
function metaValue(content: string, key: string): string | undefined {
  const entries = parseSceneContent(content).meta;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e && e.key === key) return e.value;
  }
  return undefined;
}

function num(v: string | undefined): number | null {
  if (v == null || v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function time(v: string | undefined): number | null {
  if (v == null || v.trim() === "") return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
}

export function sortScenes<T extends { file: string; content: string }>(rows: T[], key: SceneSortKey): T[] {
  if (key === "default") return rows;
  const decorated = rows.map((r, i) => ({ r, i }));
  const val = (row: T): number | null => {
    switch (key) {
      case "heat":
        return num(metaValue(row.content, "heat"));
      case "updated":
        return time(metaValue(row.content, "updated"));
      case "created":
        return time(metaValue(row.content, "created"));
      case "size":
        return String(row.content ?? "").length;
      case "name":
        return null; // 字符串专用通道
    }
  };
  decorated.sort((a, b) => {
    if (key === "name") return a.r.file.localeCompare(b.r.file, "zh-Hans-CN");
    const va = val(a.r);
    const vb = val(b.r);
    if (va === null && vb === null) return a.i - b.i; // 双缺失：保持原序
    if (va === null) return 1; // 缺失沉底
    if (vb === null) return -1;
    if (vb !== va) return vb - va; // 降序
    return a.i - b.i; // 同值稳定
  });
  return decorated.map((d) => d.r);
}

/** localStorage 值防御性解析：非法值回落 default */
export function parseSceneSortKey(v: string | null): SceneSortKey {
  return SCENE_SORT_LABELS.some((o) => o.key === v) ? (v as SceneSortKey) : "default";
}

// L2 场景块「只读归档 vs 活动」分类筛选（2026-11-19 用户要求）：与排序正交——
// 先按分类过滤、再套排序，二者可叠加。判据与渲染/服务端一致：文件名 -archive.md 后缀。
export type SceneKindFilter = "all" | "active" | "archive";

export const SCENE_KIND_LABELS: Array<{ key: SceneKindFilter; label: string; title: string }> = [
  { key: "all", label: "全部", title: "显示全部场景块（活动 + 只读归档）" },
  { key: "active", label: "活动", title: "仅显示活动场景（LLM 可读写，计入 maxScenes）" },
  { key: "archive", label: "归档", title: "仅显示只读归档（锚点守恒，不计入 maxScenes）" },
];

/** 归档判据：文件名 -archive.md 后缀（与 DataTabs 渲染、server/dataView 同口径） */
export function isArchiveSceneFile(file: string): boolean {
  return /-archive\.md$/i.test(file);
}

export function filterScenesByKind<T extends { file: string }>(rows: T[], kind: SceneKindFilter): T[] {
  if (kind === "all") return rows;
  return rows.filter((r) => (isArchiveSceneFile(r.file) ? "archive" : "active") === kind);
}

/** localStorage 值防御性解析：非法值回落 all */
export function parseSceneKindFilter(v: string | null): SceneKindFilter {
  return SCENE_KIND_LABELS.some((o) => o.key === v) ? (v as SceneKindFilter) : "all";
}

/**
 * 分类数量统计（2026-11-20 用户需求）：供「全部/活动/归档」按钮显示徽标。
 * 判据复用 isArchiveSceneFile（严格 -archive.md 后缀、大小写不敏感），与 filterScenesByKind 同口径；
 * 恒满足 all === active + archive。入参是调用方已按搜索词过滤后的行，不含分类过滤。
 */
export function countScenesByKind<T extends { file: string }>(rows: readonly T[]): { all: number; active: number; archive: number } {
  const archive = rows.reduce((n, r) => n + (isArchiveSceneFile(r.file) ? 1 : 0), 0);
  return { all: rows.length, active: rows.length - archive, archive };
}
