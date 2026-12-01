import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDocument } from "yaml";
import { runSwitch, type SwitchStep } from "../server/switcher.js";
import { parseNetstatForPort, type ProcessOps } from "../server/gatewayProcess.js";

let dir: string;
const YAML = `server:
  port: 8420
llm:
  activeProvider: "opencode-go"
  providers:
    - name: opencode-go
      apiKeyEnv: "TDAI_KEY_OPENCODE"
      model: "deepseek-v4-flash"
    - name: deepseek-official
      apiKeyEnv: "TDAI_KEY_DEEPSEEK"
      model: "deepseek-v4-flash"
memory:
  pipeline:
    everyNConversations: 5
`;

function mkDeps(overrides: {
  processOps?: Partial<ProcessOps>;
  fetchSequence?: Array<{ healthy: boolean }>;
  accept?: (target: string) => Promise<{ ok: boolean; extracted?: number; error?: string }>;
}) {
  const launches: number[] = [];
  const processOps: ProcessOps = {
    findGatewayPid: async () => 4200,
    stopProcess: async () => {},
    launchGateway: () => {
      launches.push(1);
    },
    isGatewayListening: async () => false, // stub：stop 后立即释放
    ...overrides.processOps,
  };
  // 健康轮询：重启后前 2 次 unhealthy 再恢复（模拟启动窗口）
  let healthCalls = 0;
  const fetchImpl = (async () => {
    healthCalls++;
    const healthy = healthCalls > 2;
    return {
      ok: healthy,
      status: healthy ? 200 : 500,
      json: async () => ({ status: healthy ? "ok" : "bad" }),
    };
  }) as unknown as typeof fetch;
  return {
    deps: {
      yamlPath: join(dir, "tdai-gateway.yaml"),
      gatewayBaseUrl: "http://127.0.0.1:8420",
      dataDir: dir,
      processOps,
      fetchImpl,
      accept: overrides.accept ?? (async () => ({ ok: true, extracted: 3 })),
      healthPollMs: 5,
      healthTimeoutMs: 500,
    },
    launches,
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tdai-sw-"));
  writeFileSync(join(dir, "tdai-gateway.yaml"), YAML, "utf-8");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("runSwitch（切换状态机）", () => {
  it("REQ-2026-003：writeStrategy 注入（v3 写策略）→ 用注入函数写、验收闭环仍走完", async () => {
    const { deps } = mkDeps({});
    let written = "";
    const r = await runSwitch(
      {
        ...deps,
        // v3 形态：不依赖 llm.providers，注入自定义写策略
        writeStrategy: (yamlPath: string, target: string) => { written = `${yamlPath}|${target}`; },
      },
      "vendor-v3",
    );
    expect(written).toBe(`${deps.yamlPath}|vendor-v3`); // 注入写策略被调用
    expect(r.state).toBe("green");
    expect(r.steps.map((s: SwitchStep) => [s.name, s.status])).toEqual([
      ["write-yaml", "ok"],
      ["stop-gateway", "ok"],
      ["wait-stopped", "ok"],
      ["launch-gateway", "ok"],
      ["wait-healthy", "ok"],
      ["acceptance", "ok"], // 验收闭环保留（AC-06）
    ]);
  });

  it("REQ-2026-003：writeStrategy 抛错 → red，不触碰进程（fail-fast）", async () => {
    const { deps, launches } = mkDeps({});
    const r = await runSwitch(
      { ...deps, writeStrategy: () => { throw new Error("write failed"); } },
      "vendor-v3",
    );
    expect(r.state).toBe("red");
    expect(r.steps[0]!).toMatchObject({ name: "write-yaml", status: "failed" });
    expect(r.steps[0]!.detail).toMatch(/write failed/);
    expect(launches).toHaveLength(0);
  });

  it("happy path：写 yaml → 重启 → 验收 → green，各步留痕", async () => {
    const { deps } = mkDeps({});
    const r = await runSwitch(deps, "deepseek-official");
    expect(r.state).toBe("green");
    expect(r.steps.map((s: SwitchStep) => [s.name, s.status])).toEqual([
      ["write-yaml", "ok"],
      ["stop-gateway", "ok"],
      ["wait-stopped", "ok"],
      ["launch-gateway", "ok"],
      ["wait-healthy", "ok"],
      ["acceptance", "ok"],
    ]);
    const view = parseDocument(readFileSync(deps.yamlPath, "utf-8")).toJS() as {
      llm: { activeProvider: string };
    };
    expect(view.llm.activeProvider).toBe("deepseek-official");
  });

  it("写 yaml 失败（厂商不存在）→ red，且不触碰 Gateway 进程", async () => {
    const { deps, launches } = mkDeps({});
    const r = await runSwitch(deps, "ghost-provider");
    expect(r.state).toBe("red");
    expect(r.steps[0]!).toMatchObject({ name: "write-yaml", status: "failed" });
    expect(r.steps[0]!.detail).toMatch(/ghost-provider/);
    expect(launches).toHaveLength(0);
  });

  it("Gateway 未在跑（无 PID）→ 跳过 stop 仍拉起并走完流程", async () => {
    const { deps } = mkDeps({ processOps: { findGatewayPid: async () => null } });
    const r = await runSwitch(deps, "deepseek-official");
    expect(r.state).toBe("green");
    expect(r.steps.find((s: SwitchStep) => s.name === "stop-gateway")?.status).toBe("skipped");
    expect(r.steps.find((s: SwitchStep) => s.name === "launch-gateway")?.status).toBe("ok");
  });

  it("重启后一直不健康 → red（wait-healthy failed）", async () => {
    const always = (async () => ({ ok: false, status: 500, json: async () => ({ status: "bad" }) })) as unknown as typeof fetch;
    const { deps } = mkDeps({});
    deps.fetchImpl = always;
    const r = await runSwitch(deps, "deepseek-official");
    expect(r.state).toBe("red");
    expect(r.steps.find((s: SwitchStep) => s.name === "wait-healthy")?.status).toBe("failed");
  });

  it("验收失败（acc.ok=false，如超时）→ red", async () => {
    const { deps } = mkDeps({ accept: async () => ({ ok: false, extracted: 0, error: "超时未见新蒸馏" }) });
    const r = await runSwitch(deps, "deepseek-official");
    expect(r.state).toBe("red");
    expect(r.steps.find((s: SwitchStep) => s.name === "acceptance")?.status).toBe("failed");
  });

  it("写 yaml 产生备份", async () => {
    const { deps } = mkDeps({});
    await runSwitch(deps, "deepseek-official");
    expect(readdirSync(dir).filter((f) => f.startsWith("tdai-gateway.yaml.bak-"))).toHaveLength(1);
  });
});

describe("parseNetstatForPort（netstat 输出解析，纯函数）", () => {
  it("从真实形态输出提取 LISTENING PID", () => {
    const out = [
      "",
      "  TCP    127.0.0.1:8420       0.0.0.0:0    LISTENING    14500",
      "  TCP    127.0.0.1:8420       127.0.0.1:5041  ESTABLISHED  14500",
      "  TCP    127.0.0.1:8460       0.0.0.0:0    LISTENING    34856",
    ].join("\n");
    expect(parseNetstatForPort(out, 8420)).toBe(14500);
  });

  it("无监听时返回 null", () => {
    expect(parseNetstatForPort("  TCP 127.0.0.1:99 0.0.0.0:0 LISTENING 1", 8420)).toBeNull();
  });
});
