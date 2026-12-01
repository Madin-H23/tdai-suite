import { describe, it, expect, beforeEach, afterEach } from "vitest";
import supertest from "supertest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server/app.js";
import type { ProcessOps } from "../server/gatewayProcess.js";

// 2026-10-19 巡检⑩a：PUT /api/layers 曾是唯一无 switch/restart 互斥的写入口——
// 切换进行中保存层配置会与 runSwitch 并行写 yaml（覆盖新厂商配置）并互杀网关。

let dir: string;
const YAML = `llm:
  activeProvider: "opencode-go"
  providers:
    - name: opencode-go
      apiKeyEnv: "TDAI_KEY_OPENCODE"
      model: "glm-5.3-flash"
`;

function stubProcessOps(): ProcessOps {
  return {
    findGatewayPid: async () => 4321,
    stopProcess: async () => {},
    launchGateway: () => {},
    isGatewayListening: async () => false,
  };
}

function buildApp(fetchImpl: typeof fetch) {
  return supertest(
    createApp({
      yamlPath: join(dir, "tdai-gateway.yaml"),
      dataDir: dir,
      logOutPath: join(dir, "gateway.out"),
      gatewayBaseUrl: "http://127.0.0.1:8420",
      fetchImpl,
      processOps: stubProcessOps(),
      healthPollMs: 5,
      healthTimeoutMs: 300,
    }),
  );
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tdai-layer-mutex-"));
  writeFileSync(join(dir, "tdai-gateway.yaml"), YAML, "utf-8");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("PUT /api/layers 与切换/重启互斥（巡检⑩a）", () => {
  it("网关重启进行中（health 挂起不终态）保存层配置 → 409", async () => {
    // /health 永不返回 → wait-healthy 卡住 → restartRuns 保持 running
    const hangingFetch = ((url: string | URL) => {
      if (String(url).endsWith("/health")) return new Promise<Response>(() => {});
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ status: "ok" }) } as unknown as Response);
    }) as unknown as typeof fetch;
    const app = buildApp(hangingFetch);
    await app.post("/api/gateway/restart").expect(200);
    const res = await app
      .put("/api/layers/l1")
      .send({ model: "m", maxTokens: 4096, disableThinking: true })
      .expect(409);
    expect(res.body.error).toContain("重启");
  });
});
