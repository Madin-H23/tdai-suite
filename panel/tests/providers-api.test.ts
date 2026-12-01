import { describe, it, expect, beforeEach, afterEach } from "vitest";
import supertest from "supertest";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDocument } from "yaml";
import { createApp, type PanelDeps } from "../server/app.js";
import type { ProcessOps } from "../server/gatewayProcess.js";

let dir: string;
const YAML = `llm:
  activeProvider: "opencode-go"
  providers:
    - name: opencode-go       # 行内注释保留验证
      apiKeyEnv: "TDAI_KEY_OPENCODE"
      model: "deepseek-v4-flash"
    - name: deepseek-official
      apiKeyEnv: "TDAI_KEY_DEEPSEEK"
      model: "deepseek-v4-flash"
`;

const healthyFetch = (async () => ({
  ok: true,
  status: 200,
  json: async () => ({ status: "ok" }),
})) as unknown as typeof fetch;

function stubProcessOps(): ProcessOps & { launches: number; stops: number[] } {
  return {
    launches: 0,
    stops: [],
    findGatewayPid: async () => 4321,
    stopProcess: async function (pid: number) {
      this.stops.push(pid);
    },
    launchGateway: function () {
      this.launches++;
    },
    isGatewayListening: async () => false,
  };
}

function buildApp(overrides: Partial<PanelDeps> = {}) {
  const deps: PanelDeps = {
    yamlPath: join(dir, "tdai-gateway.yaml"),
    dataDir: dir,
    logOutPath: join(dir, "gateway.out"),
    gatewayBaseUrl: "http://127.0.0.1:8420",
    fetchImpl: healthyFetch,
    // 切换流程快轮询（测试窗口 < 1s）
    healthPollMs: 5,
    healthTimeoutMs: 500,
    ...overrides,
  };
  return { app: supertest(createApp(deps)), deps };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tdai-api-"));
  writeFileSync(join(dir, "tdai-gateway.yaml"), YAML, "utf-8");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("DELETE /api/providers/:name（删除保护）", () => {
  it("删除 activeProvider 指向的厂商 → 409 且 yaml 不变", async () => {
    const { app } = buildApp();
    const res = await app.delete("/api/providers/opencode-go").expect(409);
    expect(res.body.error).toMatch(/当前生效厂商/);
    expect(readFileSync(join(dir, "tdai-gateway.yaml"), "utf-8")).toBe(YAML);
  });

  it("删除非活跃厂商 → 成功、注释保真、条目移除", async () => {
    const { app } = buildApp();
    await app.delete("/api/providers/deepseek-official").expect(200);
    const text = readFileSync(join(dir, "tdai-gateway.yaml"), "utf-8");
    expect(text).toContain("# 行内注释保留验证");
    expect(text).not.toContain("deepseek-official");
    const view = parseDocument(text).toJS() as { llm: { providers: unknown[] } };
    expect(view.llm.providers).toHaveLength(1);
  });

  it("删除不存在的厂商 → 404", async () => {
    const { app } = buildApp();
    await app.delete("/api/providers/ghost").expect(404);
  });
});

describe("POST /api/providers/:name/activate（两步切换）", () => {
  it("不存在的厂商 → 404，不启动切换", async () => {
    const ops = stubProcessOps();
    const { app } = buildApp({ processOps: ops });
    await app.post("/api/providers/ghost/activate").expect(404);
    expect(ops.launches).toBe(0);
  });

  it("未配置进程句柄 → 500 且不写 yaml", async () => {
    const { app } = buildApp({});
    await app.post("/api/providers/deepseek-official/activate").expect(500);
    expect(readFileSync(join(dir, "tdai-gateway.yaml"), "utf-8")).toBe(YAML);
  });

  it("完整流程 → switchId 轮询到 green，yaml 已切换，进程重启一次", async () => {
    const ops = stubProcessOps();
    const { app } = buildApp({
      processOps: ops,
      acceptOverride: async () => ({ ok: true, extracted: 2, session: "l0-panel-acc-test" }),
    });
    const start = await app.post("/api/providers/deepseek-official/activate").expect(200);
    const id: string = start.body.switchId;
    expect(start.body.target).toBe("deepseek-official");

    let result: Record<string, unknown> = {};
    for (let i = 0; i < 100; i++) {
      const r = await app.get(`/api/switches/${id}`).expect(200);
      result = r.body;
      if (result.state !== "running") break;
      await new Promise((s) => setTimeout(s, 20));
    }
    expect(result.state).toBe("green");
    expect(ops.launches).toBe(1);
    expect(ops.stops).toEqual([4321]);
    const view = parseDocument(readFileSync(join(dir, "tdai-gateway.yaml"), "utf-8")).toJS() as {
      llm: { activeProvider: string };
    };
    expect(view.llm.activeProvider).toBe("deepseek-official");
  });

  it("验收失败 → 轮询到 red，失败摘要在 acceptance 步骤", async () => {
    const ops = stubProcessOps();
    const { app } = buildApp({
      processOps: ops,
      acceptOverride: async () => ({ ok: false, extracted: 0, error: "等待蒸馏超时" }),
    });
    const start = await app.post("/api/providers/opencode-go/activate").expect(200);
    const id: string = start.body.switchId;
    // 注意：opencode-go 已是 active，切换到自己也允许（重跑验收场景）
    let result: Record<string, unknown> = {};
    for (let i = 0; i < 100; i++) {
      const r = await app.get(`/api/switches/${id}`).expect(200);
      result = r.body;
      if (result.state !== "running") break;
      await new Promise((s) => setTimeout(s, 20));
    }
    expect(result.state).toBe("red");
    const steps = result.steps as Array<{ name: string; status: string; detail?: string }>;
    expect(steps.find((s) => s.name === "acceptance")).toMatchObject({
      status: "failed",
      detail: "等待蒸馏超时",
    });
  });
});

describe("切换/重启并发互斥（A1：409 in-flight 守卫）", () => {
  // 受控 accept：挂起把切换钉在 running 态，release() 放行
  function hangingAccept() {
    let release!: (v: { ok: boolean; extracted: number }) => void;
    const gate = new Promise<{ ok: boolean; extracted: number }>((r) => {
      release = r;
    });
    return { accept: () => gate, release: () => release({ ok: true, extracted: 1 }) };
  }
  // 受控健康探测：首次挂起（重启停在 wait-healthy），release() 放行
  function hangingHealth() {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let first = true;
    const fetchImpl = (async () => {
      if (first) {
        first = false;
        await gate;
      }
      return { ok: true, status: 200, json: async () => ({ status: "ok" }) };
    }) as unknown as typeof fetch;
    return { fetchImpl, release };
  }
  // runs 表是模块级、跨用例共享：每个用例必须等自己的任务到达终态，否则 running
  // 条目泄漏到后续用例造成假 409
  async function waitTerminal(
    app: { get: (path: string) => { expect: (code: number) => Promise<{ body: { state?: string } }> } },
    path: string,
  ) {
    for (let i = 0; i < 100; i++) {
      const r = await app.get(path).expect(200);
      if (r.body.state !== "running") return r.body.state as string;
      await new Promise((res) => setTimeout(res, 20));
    }
    throw new Error(`任务未在 2s 内到达终态: ${path}`);
  }

  it("切换进行中再点切换 → 409；完成后放行", async () => {
    const gate = hangingAccept();
    const { app } = buildApp({ processOps: stubProcessOps(), acceptOverride: gate.accept });
    const first = await app.post("/api/providers/deepseek-official/activate").expect(200);
    const busy = await app.post("/api/providers/deepseek-official/activate").expect(409);
    expect(busy.body.error).toMatch(/已有切换任务进行中/);
    gate.release();
    await waitTerminal(app, `/api/switches/${first.body.switchId}`);
    const third = await app.post("/api/providers/deepseek-official/activate").expect(200);
    await waitTerminal(app, `/api/switches/${third.body.switchId}`);
  });

  it("切换进行中请求重启 → 409（双向互斥）", async () => {
    const gate = hangingAccept();
    const { app } = buildApp({ processOps: stubProcessOps(), acceptOverride: gate.accept });
    const start = await app.post("/api/providers/deepseek-official/activate").expect(200);
    const busy = await app.post("/api/gateway/restart").expect(409);
    expect(busy.body.error).toMatch(/切换任务进行中/);
    gate.release();
    await waitTerminal(app, `/api/switches/${start.body.switchId}`);
  });

  it("重启进行中请求切换 → 409（反向）", async () => {
    const health = hangingHealth();
    const { app } = buildApp({ processOps: stubProcessOps(), fetchImpl: health.fetchImpl });
    const start = await app.post("/api/gateway/restart").expect(200);
    const busy = await app.post("/api/providers/deepseek-official/activate").expect(409);
    expect(busy.body.error).toMatch(/重启任务进行中/);
    health.release();
    await waitTerminal(app, `/api/gateway/restart/${start.body.restartId}`);
  });

  it("重启进行中再点重启 → 409", async () => {
    const health = hangingHealth();
    const { app } = buildApp({ processOps: stubProcessOps(), fetchImpl: health.fetchImpl });
    const start = await app.post("/api/gateway/restart").expect(200);
    const busy = await app.post("/api/gateway/restart").expect(409);
    expect(busy.body.error).toMatch(/已在进行中/);
    health.release();
    await waitTerminal(app, `/api/gateway/restart/${start.body.restartId}`);
  });

  it("句柄缺失的 500 早退不留 running 幽灵条目（守卫顺序回归）", async () => {
    const { app } = buildApp({ processOps: undefined });
    await app.post("/api/providers/deepseek-official/activate").expect(500);
    // 若 500 早退登记了 running 条目，这里会被误 409
    const ops = stubProcessOps();
    const app2 = buildApp({ processOps: ops });
    await app2.app.post("/api/providers/deepseek-official/activate").expect(200);
  });
});
