import { describe, it, expect } from "vitest";
import {
  verifyGolden,
  type VerifyReport,
} from "./verify.js";
import {
  generateChecklist,
  type ChecklistCapabilities,
} from "./checklist.js";
import type { ScaffoldSnapshot } from "./scaffold.js";

/**
 * T15 adapt verify golden(issue #15):结构校验对照 dsh golden。
 * 双覆盖(架构评估假设):①golden 锚点痕迹自洽(fail-closed,缺 dsh 即失败)②给定客户端清单结构合法。
 * 取证锚点 b26cd24,快照逐字取自 git show(对齐 scaffold.test.ts anchorSnapshot)。
 */

const anchorSnapshot = (overrides: Partial<Record<keyof ScaffoldSnapshot, string>> = {}): ScaffoldSnapshot => ({
  agentKinds: `export type AgentKind =\n  | "claude-code" | "dsh" | "opencode"\n  | "unknown";`,
  factoryIndex: `import { dshAdapter } from "./dsh.js";\nimport { defaultAdapter } from "./default.js";\nswitch (x) {\n  case "dsh": return dshAdapter;\n  default: return defaultAdapter;\n}`,
  strategyIndex: `import { dshStrategy } from "./dsh.js";\nswitch (x) {\n  case "dsh": return dshStrategy;\n  default: return defaultStrategy;\n}`,
  creditReporter: `if (/^(claude-code|cursor|dsh|opencode|pi)$/i.test(agent)) {`,
  supportedAgents: `export const DEFAULT_SUPPORTED_AGENTS = [\n  { agent_source: "dsh", protocol: "openai-chat", display_name: "DeepSeek" },\n];`,
  gatewayYaml: `upstream:\n  supportedAgents:\n    - agent_source: dsh\n      protocol: openai-chat\n      display_name: DeepSeek`,
  sessionKey: `const sid =\n  c.req.header("x-deepseek-harness-session-id") ??\n  c.req.header("x-chat-id");`,
  headerOnlyPreset: `export const HEADER_ONLY_AGENTS: ReadonlySet<string> = new Set([\n  "hermes", "openclaw", "pi",\n]);`,
  headlessRunner: `const _dshHeadless = agentSource === "dsh" && (() => {\n  return true;\n})();`,
  ...overrides,
});

const FULL_CAPS: ChecklistCapabilities = {
  sessionForm: "form", hasSessionHeader: true, sessionHeaderName: "x-dsh-session", auxKnown: true,
};

describe("T15 verify golden(GWT② verify dsh 通过)", () => {
  it("verifyGolden(真实 b26cd24 快照, dsh) → ok=true,checks 含 golden 痕迹+清单结构两类", () => {
    const r: VerifyReport = verifyGolden(anchorSnapshot(), "dsh", generateChecklist("dsh", FULL_CAPS));
    expect(r.ok, JSON.stringify(r.failures)).toBe(true);
    expect(r.checks.some((c) => c.kind === "golden")).toBe(true);
    expect(r.checks.some((c) => c.kind === "structure")).toBe(true);
    expect(r.failures.length).toBe(0);
  });

  it("缺 dsh golden 痕迹的快照 → ok=false + 中文失败项(fail-closed,不产虚假通过)", () => {
    const drifted = anchorSnapshot({ agentKinds: `export type AgentKind = | "claude-code" | "unknown";` });
    const r = verifyGolden(drifted, "dsh", generateChecklist("dsh", FULL_CAPS));
    expect(r.ok).toBe(false);
    expect(r.failures.some((f) => /dsh|golden|锚点/.test(f))).toBe(true);
  });

  it("旧 commit 快照(无 dsh/无私有 header) → fail-closed 中文失败", () => {
    const stale = anchorSnapshot({
      sessionKey: `const sid = c.req.header("x-chat-id");`,
      supportedAgents: `export const DEFAULT_SUPPORTED_AGENTS = [\n  { agent_source: "claude-code", protocol: "anthropic", display_name: "Claude Code" },\n];`,
    });
    const r = verifyGolden(stale, "dsh");
    expect(r.ok).toBe(false);
    expect(r.failures.join(" ")).toMatch(/中文|dsh|golden|锚点|失败|缺/);
  });

  it("aux 提醒内容残缺 → verify 失败;完整/无提醒(auxKnown=true) → 通过(不强制存在,消除假阳)", () => {
    const withAux = generateChecklist("synthetic-x", { ...FULL_CAPS, auxKnown: false });
    // 内容残缺:删掉三类判据关键词
    const broken = { ...withAux, auxReminder: "简短提醒,无判据细节" };
    const rBad = verifyGolden(anchorSnapshot(), "synthetic-x", broken);
    expect(rBad.ok).toBe(false);
    expect(rBad.failures.join(" ")).toMatch(/aux|判据/);
    // 完整提醒 → 通过
    const rGood = verifyGolden(anchorSnapshot(), "synthetic-x", withAux);
    expect(rGood.ok, JSON.stringify(rGood.failures)).toBe(true);
    // auxKnown=true 无提醒 → 也通过(四件套复核抓的假阳回归)
    const noAux = { ...withAux, auxReminder: undefined };
    const rNoAux = verifyGolden(anchorSnapshot(), "synthetic-x", noAux);
    expect(rNoAux.ok, JSON.stringify(rNoAux.failures)).toBe(true);
  });

  it("清单步数不是 20 → structure 失败项", () => {
    const cl = generateChecklist("dsh", FULL_CAPS);
    const truncated = { ...cl, steps: cl.steps.slice(0, 19) };
    const r = verifyGolden(anchorSnapshot(), "dsh", truncated);
    expect(r.ok).toBe(false);
    expect(r.failures.join(" ")).toMatch(/20|步|结构/);
  });

  it("纯函数性:verify 前后 snapshot/checklist 不被修改,失败项稳定排序", () => {
    const snap = anchorSnapshot();
    const cl = generateChecklist("dsh", FULL_CAPS);
    const snapBefore = JSON.stringify(snap);
    const clBefore = JSON.stringify(cl);
    const r1 = verifyGolden(snap, "dsh", cl);
    const r2 = verifyGolden(snap, "dsh", cl);
    expect(JSON.stringify(snap)).toBe(snapBefore);
    expect(JSON.stringify(cl)).toBe(clBefore);
    expect(JSON.stringify(r1)).toBe(JSON.stringify(r2));
  });
});
