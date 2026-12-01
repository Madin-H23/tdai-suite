import { describe, it, expect } from "vitest";
import {
  generateScaffold,
  type ScaffoldSnapshot,
  type ScaffoldOptions,
} from "./scaffold.js";

/**
 * T14 adapt scaffold(issue #14):7(+隐含 1)落点 patch 生成器内核层。
 * 取证锚点(锚点 b26cd24 源码实测,落 PROGRESS 心跳 2026-11-19):
 * - 落点模板只能来自锚点源码快照,严禁照抄漂移文档(MemoryCore/config/、service.yaml、handler.ts 均已不存在)。
 * - 判断类能力(session form / session header)由 capabilities 注入 + needsConfirm,不替用户拍板。
 * - 产物=结构化 patch 清单 + manifest(锚点 commit + 每文件 sha256),供 CLI 落盘为 diff 文件。
 */

/** 锚点 b26cd24 的 7 落点源码片段快照(逐字取自 git show b26cd24:<path>)。 */
function anchorSnapshot(overrides: Partial<Record<keyof ScaffoldSnapshot, string>> = {}): ScaffoldSnapshot {
  return {
    agentKinds: `export type AgentKind =
  | "claude-code" | "codebuddy" | "codex" | "workbuddy"
  | "dsh" | "opencode" | "pi"
  | "hermes" | "openclaw"
  | "unknown";`,
    factoryIndex: `import { dshAdapter } from "./dsh.js";
import { defaultAdapter } from "./default.js";

export function resolveAgentAdapter(agentSource: string): AgentAdapter {
  switch (agentSource) {
    case "dsh":
      return dshAdapter;
    default:
      return defaultAdapter;
  }
}`,
    strategyIndex: `import { dshStrategy } from "./dsh.js";

export function resolveAgentStrategy(kind: string): AgentStrategy {
  switch (kind) {
    case "dsh":
      return dshStrategy;
    default:
      return defaultStrategy;
  }
}`,
    creditReporter: `if (/^(claude-code|codebuddy|codex|cursor|hermes|openclaw|workbuddy|dsh|opencode|pi)$/i.test(agent)) {`,
    supportedAgents: `export const DEFAULT_SUPPORTED_AGENTS: SupportedAgent[] = [
  { agent_source: "claude-code", protocol: "anthropic", display_name: "Claude Code" },
  { agent_source: "dsh", protocol: "openai-chat", display_name: "DeepSeek" },
];`,
    gatewayYaml: `upstream:
  supportedAgents:
    - agent_source: claude-code
      protocol: anthropic
      display_name: Claude Code
    - agent_source: dsh
      protocol: openai-chat
      display_name: DeepSeek`,
    sessionKey: `const sid =
  c.req.header("x-conversation-id") ??
  c.req.header("x-session-id") ??
  c.req.header("x-deepseek-harness-session-id") ??
  c.req.header("x-chat-id");`,
    headerOnlyPreset: `export const HEADER_ONLY_AGENTS: ReadonlySet<string> = new Set([
  "hermes", "openclaw", "pi",
]);`,
    headlessRunner: `const _dshHeadless = agentSource === "dsh" && (() => {
  return true;
})();
if (_dshHeadless) { /* bypass */ }`,
    ...overrides,
  };
}

const BASE_OPTS: ScaffoldOptions = {
  client: "alt-harness",
  protocol: "openai-chat",
  displayName: "Alt Harness",
  // GWT 用全能力 client(dsh 本身即 headless + 有 session header 的先例)→ 8 落点全产
  capabilities: { sessionForm: "headless", hasSessionHeader: true, sessionHeaderName: "x-alt-session" },
};

describe("T14 scaffold patch 生成器(7+隐含第8落点)", () => {
  it("GWT: 锚点快照 + alt-harness → 8 落点 patch + manifest(锚点 sha + 每文件 hash)", () => {
    const result = generateScaffold(anchorSnapshot(), BASE_OPTS);
    // 8 落点齐全(7 列明 + agent/index.ts switch 隐含第8)
    expect(result.patches.length).toBe(8);
    const paths = result.patches.map((p) => p.path);
    expect(paths).toContain("MemoryProxy/src/agent-adapters/types.ts");
    expect(paths).toContain("MemoryProxy/src/agent-adapters/index.ts");
    expect(paths).toContain("MemoryProxy/src/pipeline/strategies/agent/index.ts");
    expect(paths).toContain("MemoryProxy/src/credit-reporter.ts");
    expect(paths).toContain("MemoryProxy/src/supported-agents.ts");
    expect(paths).toContain("MemoryCore/tdai-gateway.standalone.yaml");
    expect(paths).toContain("MemoryProxy/src/session/session-key.ts");
    // 新建骨架文件(adapter + strategy + 测试)
    expect(result.newFiles.some((f) => f.path.includes("alt-harness.ts"))).toBe(true);
    expect(result.testFile.path).toMatch(/alt-harness.*test\.ts/);
    // manifest:锚点 commit + 每文件 sha256(确定性可复核)
    expect(result.manifest.anchorCommit).toBeTruthy();
    expect(result.manifest.files.length).toBeGreaterThanOrEqual(8);
    for (const f of result.manifest.files) expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("GWT: AgentKind/factory switch/credit 正则 三处均插入 alt-harness 且保留 dsh", () => {
    const r = generateScaffold(anchorSnapshot(), BASE_OPTS);
    const kinds = r.patches.find((p) => p.path.endsWith("types.ts"))!.after;
    expect(kinds).toContain('| "alt-harness"');
    expect(kinds).toContain('| "dsh"'); // 不覆盖既有
    const factory = r.patches.find((p) => p.path.endsWith("agent-adapters/index.ts"))!.after;
    expect(factory).toContain('case "alt-harness":');
    expect(factory).toContain('altHarnessAdapter');
    const credit = r.patches.find((p) => p.path.includes("credit-reporter"))!.after;
    expect(credit).toMatch(/alt-harness/);
    expect(credit).toContain("cursor"); // cursor 只在此处存在,不得丢失
    // 审查 P1 回归:两行 case 的 dsh 仍紧跟 return dshAdapter,新 case 在 default 前,无 fall-through/不可达 return
    expect(factory).toMatch(/case "dsh":\s*\n\s*return dshAdapter;/);
    const dshPos = factory.indexOf('case "dsh":');
    const newPos = factory.indexOf('case "alt-harness":');
    const defPos = factory.indexOf("default:");
    expect(newPos).toBeGreaterThan(dshPos);
    expect(newPos).toBeLessThan(defPos); // 新 case 插在 default 前,不动 dsh 的 return
    expect(factory).not.toMatch(/case "dsh":\s*\n\s*case "alt-harness"/); // 无 fall-through
  });

  it("审查 P1 回归: 生成骨架无 protocol 字段、import 路径正确、extract 签名匹配真实 AgentAdapter", () => {
    const r = generateScaffold(anchorSnapshot(), BASE_OPTS);
    const adapter = r.newFiles.find((f) => f.path.includes("agent-adapters/alt-harness.ts"))!.content;
    const strategy = r.newFiles.find((f) => f.path.includes("strategies/agent/alt-harness.ts"))!.content;
    const test = r.testFile.content;
    // 真实 AgentAdapter 无 protocol 字段(OCR P1)
    expect(adapter).not.toMatch(/^\s*protocol:/m);
    expect(adapter).toMatch(/extractUserText\(content: unknown\): string \| null/);
    // 真实 strategy 从 agent/ 上溯三级到 agent-adapters(OCR P1)
    expect(strategy).toContain('../../../agent-adapters/alt-harness.js');
    // 测试文件在 agent-adapters/,到 pipeline 上溯一级(OCR P1)
    expect(r.testFile.path).toContain('__tests__/'); // 上游 vitest 只收 __tests__
    expect(test).toContain('../../pipeline/strategies/agent/alt-harness.js');
  });

  it("GWT: supported-agents TS + yaml 双方同步插入同一 client/protocol", () => {
    const r = generateScaffold(anchorSnapshot(), BASE_OPTS);
    const ts = r.patches.find((p) => p.path.endsWith("supported-agents.ts"))!.after;
    const yaml = r.patches.find((p) => p.path.endsWith("tdai-gateway.standalone.yaml"))!.after;
    expect(ts).toContain('agent_source: "alt-harness"');
    expect(ts).toContain('protocol: "openai-chat"');
    expect(yaml).toContain("agent_source: alt-harness");
    expect(yaml).toContain("protocol: openai-chat");
    // 两份 YAML 同步条目数一致(dsh 已存在)
    expect((yaml.match(/agent_source:/g) ?? []).length).toBe((ts.match(/agent_source:/g) ?? []).length);
  });

  it("非默认输入: protocol=anthropic + 大写 client → 模板按实生成(不写死 openai-chat/dsh)", () => {
    const r = generateScaffold(anchorSnapshot(), {
      ...BASE_OPTS,
      client: "MyAgent",
      protocol: "anthropic",
      displayName: "My Agent",
    });
    expect(r.patches.find((p) => p.path.endsWith("supported-agents.ts"))!.after).toContain('protocol: "anthropic"');
    expect(r.patches.find((p) => p.path.endsWith("agent-adapters/types.ts"))!.after).toContain('"MyAgent"');
  });

  it("能力分支: hasSessionHeader=true → session-key 插专属头;false → 不产 session-key patch", () => {
    const withHeader = generateScaffold(anchorSnapshot(), {
      ...BASE_OPTS,
      capabilities: { sessionForm: "form", hasSessionHeader: true, sessionHeaderName: "x-alt-session" },
    });
    const sk = withHeader.patches.find((p) => p.path.endsWith("session-key.ts"));
    expect(sk?.after).toContain("x-alt-session");

    const noHeader = generateScaffold(anchorSnapshot(), {
      ...BASE_OPTS,
      capabilities: { sessionForm: "form", hasSessionHeader: false },
    });
    expect(noHeader.patches.some((p) => p.path.endsWith("session-key.ts"))).toBe(false);
  });

  it("能力分支: header-only / headless / form 三种 sessionForm 产出不同补丁", () => {
    const headerOnly = generateScaffold(anchorSnapshot(), {
      ...BASE_OPTS, capabilities: { sessionForm: "header-only", hasSessionHeader: false },
    });
    const headless = generateScaffold(anchorSnapshot(), {
      ...BASE_OPTS, capabilities: { sessionForm: "headless", hasSessionHeader: false },
    });
    const form = generateScaffold(anchorSnapshot(), {
      ...BASE_OPTS, capabilities: { sessionForm: "form", hasSessionHeader: false },
    });
    // form 不改 session form 落点;header-only/headless 各产出对应 patch(存在即差异)
    expect(headerOnly.patches.some((p) => p.path.includes("preset"))).toBe(true);
    expect(headless.patches.some((p) => p.path.includes("runner"))).toBe(true);
    expect(form.patches.some((p) => p.path.includes("preset") || p.path.includes("runner"))).toBe(false);
  });

  it("★P1 回归: strategy 三字段取值对齐真实 golden(仅 header-only 弹 form 关+full+bypass;headless/form 弹 form 开+full 无 bypass)", () => {
    // 真实 b26cd24:supportsSessionForm 仅 header-only(pi/hermes/openclaw)为 false,dsh=headless 也 true;
    // stageGates 全 10 agent 走 full; bypassOnPresetFail 仅 header-only 置 true(types.ts:146)。
    const strategyOf = (sessionForm: "header-only" | "headless" | "form") => {
      const r = generateScaffold(anchorSnapshot(), {
        ...BASE_OPTS, capabilities: { sessionForm, hasSessionHeader: false },
      });
      return r.newFiles.find((f) => f.path.endsWith("strategies/agent/alt-harness.ts"))!.content;
    };
    const headerOnly = strategyOf("header-only");
    expect(headerOnly).toMatch(/supportsSessionForm:\s*false/);
    expect(headerOnly).toMatch(/stageGates:\s*STAGE_PRESETS\.full/); // 不再 minimal(handler-audit 修复需 full)
    expect(headerOnly).toMatch(/bypassOnPresetFail:\s*true/); // 仅 header-only 置 true

    for (const form of ["headless", "form"] as const) {
      const s = strategyOf(form);
      expect(s, `${form} 应弹 form`).toMatch(/supportsSessionForm:\s*true/);
      expect(s, `${form} 应全 full`).toMatch(/stageGates:\s*STAGE_PRESETS\.full/);
      expect(s, `${form} 不应置 bypass`).not.toMatch(/bypassOnPresetFail/);
    }
  });

  it("确定性: 同输入两次输出逐字节相同(manifest sha256 稳定)", () => {
    const a = generateScaffold(anchorSnapshot(), BASE_OPTS);
    const b = generateScaffold(anchorSnapshot(), BASE_OPTS);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it("边界: client 非法(空/路径穿越/纯点/超长)→ 中文错,不产 patch", () => {
    for (const bad of ["", "../evil", "a/b", "...", "x".repeat(200)]) {
      expect(() => generateScaffold(anchorSnapshot(), { ...BASE_OPTS, client: bad }), `client=${bad}`).toThrow(/client 非法/);
    }
  });

  it("异常: 锚点快照缺关键子串(旧 commit 无 dsh)→ fail-closed 中文错,不产 patch", () => {
    const stale = anchorSnapshot({
      agentKinds: `export type AgentKind = | "claude-code" | "codebuddy" | "unknown";`,
      creditReporter: `if (/^(claude-code|codebuddy)$/i.test(agent)) {`,
    });
    expect(() => generateScaffold(stale, BASE_OPTS)).toThrow(/锚点|快照|dsh|fail/i);
  });

  // ★ 漂移文档红线守卫(变异 M1-M3):照抄文档的生成器必须被这三例抓出
  it("漂移守卫 M1: 快照无 config/ 路径与 service.yaml → 只生成真实 tdai-gateway.standalone.yaml", () => {
    const r = generateScaffold(anchorSnapshot(), BASE_OPTS);
    for (const p of r.patches) {
      expect(p.path, "不得照抄 MemoryCore/config/ 漂移路径").not.toMatch(/\/config\//);
      expect(p.path, "不得照抄 service.yaml 漂移路径").not.toMatch(/service\.yaml/);
    }
    expect(r.patches.some((p) => p.path === "MemoryCore/tdai-gateway.standalone.yaml")).toBe(true);
  });

  it("漂移守卫 M2: 快照无 handler.ts → 生成器不产任何 handler.ts patch(99a1a2c 已删)", () => {
    const r = generateScaffold(anchorSnapshot(), BASE_OPTS);
    expect(r.patches.some((p) => p.path.includes("handler.ts"))).toBe(false);
  });

  it("漂移守卫 M3: dsh 私有 session header 不外泄到新 client 产物", () => {
    const r = generateScaffold(anchorSnapshot(), {
      ...BASE_OPTS,
      capabilities: { sessionForm: "form", hasSessionHeader: true, sessionHeaderName: "x-alt-session" },
    });
    // before=官方锚点原文(保留 dsh 头是正确的,不能删官方已有支持);检查点在「新 client 产物」:
    const products = JSON.stringify([r.newFiles, r.testFile]);
    expect(products).not.toContain("x-deepseek-harness-session-id"); // 骨架/自测不含 dsh 私有头
    const sk = r.patches.find((p) => p.path.endsWith("session-key.ts"))!;
    expect(sk.before).toContain("x-deepseek-harness-session-id"); // 官方原文保留
    expect(sk.after).toContain("x-alt-session"); // 新 client 用自有头
    // 新插入片段用 client 头,不复制 dsh 头
    expect(sk.after).not.toMatch(/x-alt-session[\s\S]{0,40}x-deepseek-harness-session-id/);
  });
});
