import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { levelTakesEffect, modelIgnoresThinkingLevel } from "../src/lib/thinking.js";
import supertest from "supertest";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDocument } from "yaml";
import { createApp } from "../server/app.js";
import type { ProcessOps } from "../server/gatewayProcess.js";

let dir: string;
const healthyFetch = (async () => ({
  ok: true,
  status: 200,
  json: async () => ({ status: "ok" }),
})) as unknown as typeof fetch;

function stubProcessOps(): ProcessOps {
  return {
    findGatewayPid: async () => 4321,
    stopProcess: async () => {},
    launchGateway: () => {},
    isGatewayListening: async () => false,
  };
}

function buildApp() {
  return supertest(
    createApp({
      yamlPath: join(dir, "tdai-gateway.yaml"),
      dataDir: dir,
      logOutPath: join(dir, "gateway.out"),
      gatewayBaseUrl: "http://127.0.0.1:8420",
      fetchImpl: healthyFetch,
      processOps: stubProcessOps(),
      healthPollMs: 5,
      healthTimeoutMs: 300,
    }),
  );
}

const YAML = `# 头部注释
llm:
  activeProvider: "opencode-go"
  providers:
    - name: opencode-go
      apiKeyEnv: "TDAI_KEY_OPENCODE"
      model: "glm-5.3-flash"
      models:
        - glm-5.3-flash
        - deepseek-v4-flash
  maxTokens: 4096
`;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tdai-layer-"));
  writeFileSync(join(dir, "tdai-gateway.yaml"), YAML, "utf-8");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("PUT /api/layers/:layer（分层配置编辑）", () => {
  it("写 layers.l1：三字段落盘、注释保真、生成备份", async () => {
    const res = await buildApp()
      .put("/api/layers/l1")
      .send({ model: "glm-5.3-flash", maxTokens: 4096, disableThinking: true })
      .expect(200);
    expect(res.body.needsRestart).toBe(true);
    const text = readFileSync(join(dir, "tdai-gateway.yaml"), "utf-8");
    expect(text).toContain("# 头部注释");
    expect(text).toContain("layers:");
    expect(text).toContain("l1:");
    expect(text).toContain("thinkingLevel: disabled"); // 2026-10-20：思考改按等级（旧三态映射）
    expect(readdirSync(dir).filter((f) => f.includes(".bak-"))).toHaveLength(1);
    const view = parseDocument(text).toJS() as { llm: { layers: { l1: { model: string; maxTokens: number } } } };
    expect(view.llm.layers.l1).toMatchObject({ model: "glm-5.3-flash", maxTokens: 4096 });
  });

  it("model 留空 → 不写 model 键（回落全局）", async () => {
    await buildApp().put("/api/layers/l2").send({ maxTokens: 16384, disableThinking: false }).expect(200);
    const text = readFileSync(join(dir, "tdai-gateway.yaml"), "utf-8");
    const view = parseDocument(text).toJS() as { llm: { layers: { l2: Record<string, unknown> } } };
    // l2 段只有 maxTokens/disableThinking，无 model 键
    expect(view.llm.layers.l2).toEqual({ maxTokens: 16384, thinkingLevel: "enabled" });
  });

  it("非法层名 → 400；maxTokens 越界 → 400", async () => {
    const app = buildApp();
    await app.put("/api/layers/l4").send({ maxTokens: 4096, disableThinking: true }).expect(400);
    await app.put("/api/layers/l1").send({ maxTokens: 1, disableThinking: true }).expect(400);
  });
});

describe("POST /api/gateway/restart + GET（独立重启编排）", () => {
  it("重启编排全绿：stop→wait-stopped→launch→wait-healthy", async () => {
    const start = await buildApp().post("/api/gateway/restart").expect(200);
    const id: string = start.body.restartId;
    let result: Record<string, unknown> = {};
    for (let i = 0; i < 60; i++) {
      const r = await buildApp().get(`/api/gateway/restart/${id}`).expect(200);
      result = r.body;
      if (result.state !== "running") break;
      await new Promise((s) => setTimeout(s, 10));
    }
    expect(result.state).toBe("ok");
    const steps = result.steps as Array<{ name: string; status: string }>;
    expect(steps.map((s) => s.status).every((s) => s === "ok" || s === "skipped")).toBe(true);
    expect(steps.find((s) => s.name === "wait-healthy")?.status).toBe("ok");
  });
});

// 2026-10-16 修 v3 兼容（面板审计 P1-1）：v3 yaml 每层是五字段
// （model/maxTokens/timeoutMs/disableThinking/callDeadlineMs），upsertLayer 曾用
// createNode(plain) 整节点替换——每编辑一层就抹掉该层 timeoutMs（l1 300s→全局
// 120s、l2/l3 600s→120s）与 callDeadlineMs（l2/l3 660s→360s）。v2 时代 layers
// 只有三字段所以无损；现有 fixture 是 v2 形态会「巧合通过」。本组钉 v3 五字段。
const YAML_V3_LAYERS = `# 头部注释
llm:
  baseUrl: "https://opencode.ai/zen/go/v1"
  apiKey: "\${TDAI_KEY_OPENCODE}"
  providerLabel: "opencode-go"
  model: "deepseek-v4.1-flash"
  maxTokens: 65536
  layers:
    l1:
      model: "deepseek-v4.1-flash"
      maxTokens: 32768
      timeoutMs: 300000
      disableThinking: true
    l2:
      model: "deepseek-v4.1-flash"
      maxTokens: 65536
      timeoutMs: 600000
      callDeadlineMs: 660000
      disableThinking: false
`;

describe("PUT /api/layers 在 v3 五字段 yaml 上不抹 timeoutMs/callDeadlineMs（2026-10-16）", () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tdai-layer-v3-"));
    writeFileSync(join(dir, "tdai-gateway.yaml"), YAML_V3_LAYERS, "utf-8");
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("编辑 l1：表单三字段生效，timeoutMs 300s 保留（不被全局 120s 吞）", async () => {
    await buildApp()
      .put("/api/layers/l1")
      .send({ model: "glm-5.3-flash", maxTokens: 16384, disableThinking: false })
      .expect(200);
    const y = parseDocument(readFileSync(join(dir, "tdai-gateway.yaml"), "utf-8")).toJS() as {
      llm: { layers: Record<string, Record<string, unknown>> };
    };
    expect(y.llm.layers.l1).toEqual({
      model: "glm-5.3-flash",
      maxTokens: 16384,
      timeoutMs: 300000,
      thinkingLevel: "enabled",
    });
  });

  it("编辑 l2：callDeadlineMs 660s 与 timeoutMs 600s 都保留（L2/L3 长调用不被 6min 硬顶掐死）", async () => {
    await buildApp()
      .put("/api/layers/l2")
      .send({ model: "", maxTokens: 65536, disableThinking: false })
      .expect(200);
    const y = parseDocument(readFileSync(join(dir, "tdai-gateway.yaml"), "utf-8")).toJS() as {
      llm: { layers: Record<string, Record<string, unknown>> };
    };
    expect(y.llm.layers.l2).toEqual({
      // 空 model=删除 model 键（运行时回落全局 llm.model；yaml 节点不落全局值）
      maxTokens: 65536,
      timeoutMs: 600000,
      callDeadlineMs: 660000,
      thinkingLevel: "enabled",
    });
  });
});

// 2026-10-20：思考改按等级（default/disabled/enabled/low/high/max）。
// 层写入以 thinkingLevel 为单一事实源（写时删旧三态 disableThinking 键），
// 旧三态请求兼容映射（true→disabled / false→enabled）。
describe("PUT /api/layers：思考等级写入（2026-10-20）", () => {
  const YAML_V3_LEGACY = `llm:
  baseUrl: "https://opencode.ai/zen/go/v1"
  apiKey: "\${TDAI_KEY_OPENCODE}"
  providerLabel: "opencode-go"
  model: "deepseek-v4.1-flash"
  layers:
    l1:
      maxTokens: 32768
      timeoutMs: 300000
      disableThinking: true
`;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tdai-layer-level-"));
    writeFileSync(join(dir, "tdai-gateway.yaml"), YAML_V3_LEGACY, "utf-8");
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("写 thinkingLevel → yaml 用等级键，旧 disableThinking 键被移除（单一事实源）", async () => {
    await buildApp()
      .put("/api/layers/l1")
      .send({ model: "m", maxTokens: 32768, thinkingLevel: "low" })
      .expect(200);
    const y = parseDocument(readFileSync(join(dir, "tdai-gateway.yaml"), "utf-8")).toJS() as {
      llm: { layers: Record<string, Record<string, unknown>> };
    };
    expect(y.llm.layers.l1?.thinkingLevel).toBe("low");
    expect(y.llm.layers.l1?.disableThinking).toBeUndefined();
    // 非表单字段保留
    expect(y.llm.layers.l1?.timeoutMs).toBe(300000);
  });

  it("旧三态请求兼容映射：disableThinking=true→disabled / false→enabled", async () => {
    await buildApp().put("/api/layers/l1").send({ maxTokens: 32768, disableThinking: false }).expect(200);
    let y = parseDocument(readFileSync(join(dir, "tdai-gateway.yaml"), "utf-8")).toJS() as {
      llm: { layers: Record<string, Record<string, unknown>> };
    };
    expect(y.llm.layers.l1?.thinkingLevel).toBe("enabled");
    await buildApp().put("/api/layers/l1").send({ maxTokens: 32768, disableThinking: true }).expect(200);
    y = parseDocument(readFileSync(join(dir, "tdai-gateway.yaml"), "utf-8")).toJS() as {
      llm: { layers: Record<string, Record<string, unknown>> };
    };
    expect(y.llm.layers.l1?.thinkingLevel).toBe("disabled");
  });

  it("非法等级 → 400（不落盘）", async () => {
    const before = readFileSync(join(dir, "tdai-gateway.yaml"), "utf-8");
    await buildApp().put("/api/layers/l1").send({ maxTokens: 32768, thinkingLevel: "medium" }).expect(400);
    expect(readFileSync(join(dir, "tdai-gateway.yaml"), "utf-8")).toBe(before);
  });

  it("GET /api/config 返回各层有效等级（旧三态亦映射）", async () => {
    const res = await buildApp().get("/api/config").expect(200);
    expect(res.body.layers.l1.thinkingLevel).toBe("disabled"); // 旧三态 true → disabled
  });
});

describe("思考等级对模型的实效判定（2026-10-20：minimax 推理型 M 系忽略强度档）", () => {
  it("minimax M 系 + low/high/max → 判定为无效", () => {
    expect(levelTakesEffect({ thinkingLevel: "low" }, "minimax-m3.1-flash-free")).toBe(false);
    expect(levelTakesEffect({ thinkingLevel: "high" }, "minimax-m3.1-flash-free")).toBe(false);
    expect(levelTakesEffect({ thinkingLevel: "max" }, "minimax-m3.1-flash-free")).toBe(false);
  });

  it("minimax M 系 + 默认/关闭/开 → 不依赖强度参数，判定为有效", () => {
    expect(levelTakesEffect({ thinkingLevel: "default" }, "minimax-m3.1-flash-free")).toBe(true);
    expect(levelTakesEffect({ thinkingLevel: "disabled" }, "minimax-m3.1-flash-free")).toBe(true);
    expect(levelTakesEffect({ thinkingLevel: "enabled" }, "minimax-m3.1-flash-free")).toBe(true);
  });

  it("其它厂商 → 等级有效；非推理型 minimax 不被误判", () => {
    expect(levelTakesEffect({ thinkingLevel: "max" }, "glm-4.7-flash")).toBe(true);
    expect(levelTakesEffect({ thinkingLevel: "high" }, "minimax-text-01")).toBe(true);
    expect(modelIgnoresThinkingLevel("minimax-text-01")).toBe(false);
    expect(modelIgnoresThinkingLevel("minimax-m3.1-flash-free")).toBe(true);
  });
});
