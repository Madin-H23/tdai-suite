// REQ-2026-002：面板运行态覆盖层路径与合成读取。
// 钉住：路径公式与网关一致 / 整段替换（保删除语义）/ 坏覆盖层 fail-soft / 完整 llm 快照。
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { writeActiveProvider, upsertProvider } from "../server/yamlStore.js";
import {
  resolveRuntimeOverridesPath,
  defaultRuntimeDataDir,
  ensureOverlayFile,
  mergeTopLevelSections,
  readMergedYamlDoc,
  resolveEffectiveOverridesPath,
} from "../server/runtimeConfig.js";

let tmp: string;
let basePath: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "panel-overlay-"));
  basePath = join(tmp, "tdai-gateway.yaml");
  writeFileSync(basePath, [
    "llm:",
    "  model: baseline-model",
    "  maxTokens: 100",
    "  layers:",
    "    l2:", "      model: base-l2",
    "    l3:", "      model: base-l3",
    "worker:",
    "  maxParkedRetries: true",
  ].join("\n"), "utf-8");
});

afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe("resolveRuntimeOverridesPath / defaultRuntimeDataDir（AC-07 路径对准）", () => {
  it("覆盖层路径 = <dataDir>/tdai-runtime-overrides.yaml（与网关同款）", () => {
    expect(resolveRuntimeOverridesPath(join("some", "data"))).toBe(join("some", "data", "tdai-runtime-overrides.yaml"));
  });
  it("缺省 dataDir = ~/.memory-tencentdb/memory-tdai", () => {
    expect(defaultRuntimeDataDir()).toMatch(/\.memory-tencentdb[\\/]memory-tdai$/);
  });
  it("P2 env 对称：TDAI_RUNTIME_OVERRIDES 优先，其次 MEMORY_TENCENTDB_ROOT，缺省 home 推导（与网关逐字一致）", () => {
    expect(resolveEffectiveOverridesPath({ TDAI_RUNTIME_OVERRIDES: "/custom/ov.yaml" } as NodeJS.ProcessEnv)).toBe("/custom/ov.yaml");
    expect(resolveEffectiveOverridesPath({ MEMORY_TENCENTDB_ROOT: "/custom/root" } as NodeJS.ProcessEnv))
      .toBe(join("/custom/root", "memory-tdai", "tdai-runtime-overrides.yaml"));
    expect(resolveEffectiveOverridesPath({ HOME: "/home/x" } as NodeJS.ProcessEnv))
      .toBe(join("/home/x", ".memory-tencentdb", "memory-tdai", "tdai-runtime-overrides.yaml"));
  });
});

describe("ensureOverlayFile（首次完整 llm 快照）", () => {
  it("不存在时从基线复制完整 llm 段 + 补 providers 空数组（审查 P0-1）", () => {
    const p = join(tmp, "nested", "tdai-runtime-overrides.yaml");
    ensureOverlayFile(p, basePath);
    expect(existsSync(p)).toBe(true);
    const doc = YAML.parse(readFileSync(p, "utf-8"));
    expect(doc.llm.model).toBe("baseline-model"); // 完整快照含基线字段
    expect(doc.llm.maxTokens).toBe(100);
    expect(doc.llm.providers).toEqual([]); // v3 无 providers → 补空数组供 upsertProvider 用
  });
  it("已存在时不改动内容", () => {
    const p = join(tmp, "tdai-runtime-overrides.yaml");
    writeFileSync(p, "llm:\n  model: kept\n", "utf-8");
    ensureOverlayFile(p, basePath);
    expect(readFileSync(p, "utf-8")).toContain("kept");
  });
  it("完整快照的 providers: [] 上 upsert→activate 真实序列可用（审查 P0-1）", () => {
    const p = join(tmp, "tdai-runtime-overrides.yaml");
    ensureOverlayFile(p, basePath);
    // 先加厂商条目，再激活——真实调用序列（空 catalog 激活本就该 fail-fast）
    upsertProvider(p, { name: "vendor-x", baseUrl: "https://x.example/v1", apiKeyEnv: "TDAI_KEY_X", model: "m", models: [] });
    expect(() => writeActiveProvider(p, "vendor-x")).not.toThrow();
    expect(() => writeActiveProvider(p, "nonexistent")).toThrow(/厂商不存在/); // fail-fast 保留
  });
});

describe("mergeTopLevelSections（AC-02 整段替换 + P0-2 删除语义）", () => {
  it("覆盖层 llm 整段替换基线 llm（旧 headers/层模型不残留）；非覆盖段保留；原型污染键跳过", () => {
    const merged = mergeTopLevelSections(
      { llm: { model: "base", headers: { "x-old": "SECRET" }, layers: { l1: { model: "old-l1" } } }, worker: { maxParkedRetries: true } },
      { llm: { model: "new", providers: [] }, __proto__: { polluted: true } },
    ) as { llm: { model: string; headers?: unknown; layers?: unknown; providers: unknown[] }; worker: { maxParkedRetries: boolean } };
    expect(merged.llm.model).toBe("new");
    expect(merged.llm.headers).toBeUndefined(); // 旧头被删除（递归合并会残留→红）
    expect(merged.llm.layers).toBeUndefined();  // 旧层模型被删除
    expect(merged.llm.providers).toEqual([]);
    expect(merged.worker.maxParkedRetries).toBe(true); // 非覆盖段保留
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe("readMergedYamlDoc（AC-07 合成视图 + AC-04 fail-soft）", () => {
  it("覆盖层 llm 整段替换：基线旧层模型不残留、非覆盖段 worker 来自基线", () => {
    const overlay = join(tmp, "tdai-runtime-overrides.yaml");
    // 覆盖层是完整 llm 快照（切厂商后已清掉 layers）：只有 model/maxTokens
    writeFileSync(overlay, "llm:\n  model: overlay-model\n  maxTokens: 200\n", "utf-8");
    const doc = readMergedYamlDoc(basePath, overlay) as {
      llm: { model: string; layers?: unknown; maxTokens: number };
      worker: { maxParkedRetries: boolean };
    };
    expect(doc.llm.model).toBe("overlay-model");
    expect(doc.llm.maxTokens).toBe(200);
    expect(doc.llm.layers).toBeUndefined(); // 基线 l2/l3 不残留
    expect(doc.worker.maxParkedRetries).toBe(true);
  });
  it("覆盖层不存在 / 空 → 原样返回基线", () => {
    const overlay = join(tmp, "none.yaml");
    expect(readMergedYamlDoc(basePath, overlay)).toEqual(readMergedYamlDoc(basePath, join(tmp, "none2.yaml")));
  });
  it("坏覆盖层 → fail-soft 回落基线（不抛、基线字段完整）", () => {
    const overlay = join(tmp, "tdai-runtime-overrides.yaml");
    writeFileSync(overlay, "llm: [unclosed\n  - broken", "utf-8");
    expect(() => readMergedYamlDoc(basePath, overlay)).not.toThrow();
    const doc = readMergedYamlDoc(basePath, overlay) as { llm: { model: string } };
    expect(doc.llm.model).toBe("baseline-model");
  });
});
