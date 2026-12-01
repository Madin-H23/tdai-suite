import { describe, it, expect } from "vitest";
import {
  compareGolden,
  EXEMPTIONS,
  goldenKeySet,
  type GoldenPair,
} from "./golden.js";
import { getBuiltIn } from "../descriptors/index.js";

/**
 * T16 golden 对齐官方 setup-proxy.sh(issue #16, M4 收口)。
 * 取证 b26cd24 agents/setup-proxy.sh:各 harness 写入键 + .bak 命名 + 损坏配置覆盖处理。
 * 语义等价判据:比较路由核心键(BASE_URL/base_url/baseUrl),凭据形态与附加 model 键/备份命名/损坏处理列豁免。
 * 判断类:给候选+needsConfirm,不替用户拍板(等价是"sandbox 取证候选",非绝对结论)。
 */

const pair = (overrides: Partial<GoldenPair> = {}): GoldenPair => ({
  harness: "claude-code",
  official: { ANTHROPIC_BASE_URL: "http://127.0.0.1:8096/claude-code/default", ANTHROPIC_AUTH_TOKEN: "sk-x", ANTHROPIC_MODEL: "m", ANTHROPIC_DEFAULT_HAIKU_MODEL: "m", ANTHROPIC_DEFAULT_SONNET_MODEL: "m", ANTHROPIC_DEFAULT_OPUS_MODEL: "m", CLAUDE_CODE_SUBAGENT_MODEL: "m" },
  ours: { ANTHROPIC_BASE_URL: "http://127.0.0.1:8096/claude-code/default", ANTHROPIC_CUSTOM_HEADERS: "X-Tdai-User-Token: xxx" },
  ...overrides,
});

describe("T16 golden 语义等价判据", () => {
  it("路由核心键一致 → equivalent=true(凭据形态/附加 model 键差异列豁免)", () => {
    const r = compareGolden(pair());
    expect(r.equivalent, JSON.stringify(r)).toBe(true);
    expect(r.needsConfirm).toBe(true); // 判断类,候选不替拍板
    expect(r.exemptionsApplied.length).toBeGreaterThan(0);
  });

  it("路由核心键不一致 → equivalent=false(明确差异,不能靠豁免蒙混)", () => {
    const r = compareGolden(pair({ ours: { ANTHROPIC_BASE_URL: "http://wrong/host" } }));
    expect(r.equivalent).toBe(false);
    expect(r.differences.some((d) => /BASE_URL|base_url/.test(d))).toBe(true);
  });

  it("codex:wire_api+base_url 语义等价(不带 /v1 惯例)", () => {
    const r = compareGolden({
      harness: "codex",
      official: { wire_api: "responses", base_url: "http://127.0.0.1:8096/codex/default", model_provider: "team-proxy" },
      ours: { wire_api: "responses", base_url: "http://127.0.0.1:8096/codex/default", model_provider: "team-proxy" },
    });
    expect(r.equivalent, JSON.stringify(r)).toBe(true);
  });
});

describe("T16 golden 豁免清单(结构化,含取证理由)", () => {
  it("豁免清单含票面两项:损坏配置处理差异 + .bak 命名差异", () => {
    const names = EXEMPTIONS.map((e) => e.id);
    expect(names).toContain("corrupted-config-handling");
    expect(names).toContain("bak-naming");
    for (const e of EXEMPTIONS) {
      expect(e.reason).toBeTruthy(); // 每条豁免须有取证理由,不能凭空豁免
      expect(e.evidence).toMatch(/b26cd24|setup-proxy|T02|descriptor/i);
    }
  });

  it("goldenKeySet:各 harness 的路由核心键来自真实源码取证,不含漂移路径", () => {
    expect(goldenKeySet("claude-code")).toContain("ANTHROPIC_BASE_URL");
    expect(goldenKeySet("codex")).toContain("base_url");
    expect(goldenKeySet("claude-code")).not.toContain("handler.ts");
  });
});

/**
 * P1 修复:golden 不能再靠「自造 pair」自证——用真实 descriptor 写入模板 + b26cd24 官方写入键构造对照,
 * 覆盖键错配(codebuddy/workbuddy)、凭空键(antigravity-cli)、两侧 undefined 假绿、本项目不写的顶层键(codex)。
 */
describe("T16 golden 真实数据比对(取证 b26cd24:agents/setup-proxy.sh)", () => {
  it("codebuddy:官方写 url / 本项目 descriptor 写 baseURL → 键错配对齐后等价", () => {
    const tpl = getBuiltIn("codebuddy").channels[0].template ?? {};
    const val = "http://127.0.0.1:8096/codebuddy/default";
    const r = compareGolden({
      harness: "codebuddy",
      official: { url: val }, // b26cd24 setup-proxy.sh L782-790:jq 写 url: $url
      ours: tpl as Record<string, string>, // codebuddy.ts:26 template.baseURL
    });
    expect(r.equivalent, JSON.stringify(r)).toBe(true);
    expect(r.differences).toEqual([]);
    expect(goldenKeySet("codebuddy")).toContain("baseURL");
  });

  it("workbuddy:官方 url / 本项目 baseURL → 等价于键错配对齐(同族)", () => {
    const tpl = getBuiltIn("workbuddy").channels[0].template ?? {};
    const val = "http://127.0.0.1:8096/workbuddy/default";
    const r = compareGolden({
      harness: "workbuddy",
      official: { url: val }, // b26cd24 setup-proxy.sh L900-906:jq 写 url: $url
      ours: tpl as Record<string, string>,
    });
    expect(r.equivalent, JSON.stringify(r)).toBe(true);
  });

  it("codex:顶层 model_provider 由用户填(本项目模板不写) → 不因单侧缺失假红", () => {
    const r = compareGolden({
      harness: "codex",
      official: { base_url: "u", wire_api: "responses", model_provider: "team-proxy" },
      ours: { base_url: "u", wire_api: "responses" },
    });
    expect(r.equivalent, JSON.stringify(r)).toBe(true);
    expect(goldenKeySet("codex")).not.toContain("model_provider");
  });

  it("antigravity-cli:stdio MCP 不写 url → 无可比键时显式不可比,不假绿", () => {
    const r = compareGolden({ harness: "antigravity-cli", official: {}, ours: {} });
    expect(r.equivalent).toBe(false);
    expect(r.differences.join(" ")).toMatch(/无可对齐|不适用|人工取证/);
  });

  it("两侧均缺路由键 → 显式判失败,不按 undefined===undefined 假绿", () => {
    const r = compareGolden({ harness: "dsh", official: {}, ours: {} });
    expect(r.equivalent).toBe(false);
    expect(r.differences.some((d) => /均未写入|无可比数据/.test(d))).toBe(true);
  });
});
