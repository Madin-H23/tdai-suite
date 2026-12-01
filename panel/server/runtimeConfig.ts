/**
 * REQ-2026-002: 面板运行态配置覆盖层路径与合成读取。
 *
 * 面板切厂商/改配置写非跟踪覆盖层（与网关 REQ-2026-001 同款路径公式），
 * git 跟踪的基线 yaml 保持只读。读取时合成「基线 + 覆盖层」，与网关加载
 * 语义一致（覆盖层字段压过基线、未覆盖字段继承基线）。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import YAML from "yaml";
import { buildGatewayView, type GatewayYamlView } from "./yamlStore.js";

/** 覆盖层固定路径——与网关 applyRuntimeOverrides 的缺省公式逐字一致。 */
export function resolveRuntimeOverridesPath(dataDir: string): string {
  return join(dataDir, "tdai-runtime-overrides.yaml");
}

/**
 * REQ-2026-002 P2: 生产有效覆盖层路径——与网关 config.ts applyRuntimeOverrides
 * 的路径公式逐字一致（env TDAI_RUNTIME_OVERRIDES > MEMORY_TENCENTDB_ROOT/home
 * 推导的 dataDir）。两侧都必须走这个函数，否则运维设了 env 后面板写 A 文件、
 * 网关读 B 文件，切厂商静默失效（无报错）。测试仍用 resolveRuntimeOverridesPath 注入临时路径。
 */
export function resolveEffectiveOverridesPath(env: NodeJS.ProcessEnv = process.env): string {
  const envOverride = env.TDAI_RUNTIME_OVERRIDES?.trim();
  if (envOverride) return envOverride;
  const root = env.MEMORY_TENCENTDB_ROOT ?? join(env.HOME ?? env.USERPROFILE ?? "/tmp", ".memory-tencentdb");
  return resolveRuntimeOverridesPath(join(root, "memory-tdai"));
}

/** dataDir 缺省公式（与 PanelConfig.dataDir、网关 resolveDefaultDataDir 同口径）。 */
export function defaultRuntimeDataDir(): string {
  return join(homedir(), ".memory-tencentdb", "memory-tdai");
}

/**
 * 确保覆盖层文件存在，首次从基线复制**完整 llm 段快照**（不是空骨架 llm: {}）。
 * 完整快照是删除语义的前提：切厂商删掉旧 headers/层模型时，快照里已无这些键，
 * 整段替换后生效配置不带旧值。空骨架会导致 upsertProvider/writeActiveProvider
 * 因缺 llm.providers 段而失败（审查 P0-1）。
 * 已存在则原样返回，不改动内容。
 */
export function ensureOverlayFile(overlayPath: string, basePath: string): void {
  if (existsSync(overlayPath)) return;
  mkdirSync(dirname(overlayPath), { recursive: true });
  const baseDoc = YAML.parse(readFileSync(basePath, "utf-8")) as Record<string, unknown>;
  const llmSnapshot = (baseDoc.llm ?? {}) as Record<string, unknown>;
  // v3 基线无 providers[]，但 upsertProvider/writeActiveProvider 需要该段存在 → 补空数组
  if (!llmSnapshot.providers) llmSnapshot.providers = [];
  writeFileSync(overlayPath, YAML.stringify({ llm: llmSnapshot }), "utf-8");
}

/** 顶层段整段覆盖（非递归）——与网关 applyRuntimeOverrides 同语义。 */
export function mergeTopLevelSections(
  base: Record<string, unknown>,
  overlay: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(overlay)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    if (Object.keys(value as Record<string, unknown>).length === 0) continue; // 空段视为无覆盖
    out[key] = value;
  }
  return out;
}

/**
 * 合成读取：返回「基线 + 覆盖层」合并后的 YAML 文档对象。
 * 覆盖层不存在/为空 → 原样返回基线；覆盖层损坏 → 丢弃覆盖层回落基线（fail-soft，与网关一致）。
 */
export function readMergedYamlDoc(basePath: string, overlayPath: string): Record<string, unknown> {
  const baseDoc = YAML.parse(readFileSync(basePath, "utf-8")) as Record<string, unknown>;
  if (!existsSync(overlayPath)) return baseDoc;
  const raw = readFileSync(overlayPath, "utf-8");
  if (!raw.trim()) return baseDoc;
  try {
    const overlay = YAML.parse(raw) as Record<string, unknown>;
    if (!overlay || typeof overlay !== "object" || Array.isArray(overlay)) return baseDoc;
    return mergeTopLevelSections(baseDoc, overlay);
  } catch {
    return baseDoc; // fail-soft：坏覆盖层不污染基线视图
  }
}

/** 合成视图：基线+覆盖层合并文档 → GatewayYamlView（供面板读侧用，与网关加载一致）。 */
export function readMergedGatewayYaml(basePath: string, overlayPath: string): GatewayYamlView {
  const doc = readMergedYamlDoc(basePath, overlayPath);
  const llm = doc.llm as Record<string, unknown> | undefined;
  if (!llm) throw new Error("yaml 缺少 llm 段");
  const memory = (doc.memory as Record<string, unknown> | undefined) ?? {};
  return buildGatewayView(llm, memory);
}
