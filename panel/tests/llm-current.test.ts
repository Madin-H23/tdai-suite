import { describe, it, expect, beforeEach, afterEach } from "vitest";
import supertest from "supertest";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDocument } from "yaml";
import { createApp } from "../server/app.js";
import type { ProcessOps } from "../server/gatewayProcess.js";

// 2026-10-16 审计 P1/P2 修复回归：
// - PUT /api/llm/current 未带 headers → 保留 yaml llm.headers 现值（曾 undefined→删键，
//   opencode-go 的 x-opencode-session 被「编」一下就抹掉，网关调用 400 MissingSessionID）
// - GET /api/version（白名单早留了、handler 一直没有 → 404 裸 HTML）
// - GET /api/config 暴露实际生效 paths（防 TDAI_GATEWAY_CONFIG env 静默改指 v2）
// - POST /api/llm/test 成功后 live 模型清单落目录（内置静态少数/自建恒空的兜底）
// - POST /api/providers/:name/test-connection 在 v3 形态给可操作指引（不再硬编码「厂商不存在」）

let dir: string;

const YAML_V3 = `# 头部注释
llm:
  baseUrl: "https://opencode.ai/zen/go/v1"
  apiKey: "\${TDAI_KEY_OPENCODE}"
  providerLabel: "opencode-go"
  model: "deepseek-v4.1-flash"
  maxTokens: 65536
  headers:
    x-opencode-session: "sess-keep-me"
  layers:
    l1:
      model: "deepseek-v4.1-flash"
      maxTokens: 32768
      disableThinking: true
`;

const healthyFetch = (async () => ({
  ok: true,
  status: 200,
  json: async () => ({ status: "ok" }),
})) as unknown as typeof fetch;

interface BuildOpts {
  fetchImpl?: typeof fetch;
  panelVersion?: string;
  env?: NodeJS.ProcessEnv;
  /** REQ-2026-003: 切换验收闭环注入——默认确定性快速成功，避免真实 runAcceptance 150s 超时 */
  acceptOverride?: (target: string) => Promise<{ ok: boolean; extracted?: number; error?: string }>;
}

function stubProcessOps(): ProcessOps {
  return {
    findGatewayPid: async () => 4321,
    stopProcess: async () => {},
    launchGateway: () => {},
    isGatewayListening: async () => false,
  };
}

function buildApp(opts: BuildOpts = {}) {
  return supertest(
    createApp({
      yamlPath: join(dir, "tdai-gateway.yaml"),
      dataDir: dir,
      logOutPath: join(dir, "gateway.out"),
      gatewayBaseUrl: "http://127.0.0.1:8420",
      fetchImpl: opts.fetchImpl ?? healthyFetch,
      panelVersion: opts.panelVersion,
      providerEnv: opts.env,
      processOps: stubProcessOps(),
      healthPollMs: 5,
      healthTimeoutMs: 300,
      acceptOverride: opts.acceptOverride ?? (async () => ({ ok: true, extracted: 3 })),
      batPath: join(dir, "start-gateway-hidden-v3.bat"),
    }),
  );
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tdai-llmcur-"));
  writeFileSync(join(dir, "tdai-gateway.yaml"), YAML_V3, "utf-8");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

// PUT /api/llm/current 成功后会拉起后台重启任务；restartRuns 是模块级注册表，
// 下一个请求会被互斥守卫 409——测试尾部等最后一个重启到终态再走
async function drainRestart(app: ReturnType<typeof supertest>, restartId: string | null) {
  if (!restartId) return;
  for (let i = 0; i < 100; i++) {
    const r = await app.get(`/api/gateway/restart/${restartId}`);
    if (r.body.state !== "running") return;
    await new Promise((s) => setTimeout(s, 10));
  }
}

// REQ-2026-003: /api/llm/switch 改走 runSwitch（返回 switchId，轮询 /api/switches/:id）
async function drainSwitch(app: ReturnType<typeof supertest>, switchId: string | null) {
  if (!switchId) return;
  for (let i = 0; i < 100; i++) {
    const r = await app.get(`/api/switches/${switchId}`);
    if (r.body.state !== "running") return;
    await new Promise((s) => setTimeout(s, 10));
  }
}

describe("PUT /api/llm/current：apiKey 变量插值校验（REQ-2026-002 凭据零落盘）", () => {
  const req = { baseUrl: "https://x.example/v1", model: "m", providerLabel: "x" };
  it("明文 apiKey → 400 拒绝，配置不落盘", async () => {
    // 合成值（非真实凭据）——验证正则拒绝，不涉及真值
    const res = await buildApp().put("/api/llm/current").send({ ...req, apiKey: "sk-PLAINTEXT-TESTTOKEN-000" }).expect(400);
    expect(res.body.error).toContain("插值形态");
    expect(readFileSync(join(dir, "tdai-gateway.yaml"), "utf-8")).not.toContain("PLAINTEXT");
  });
  it("合法变量插值形态 → 接受", async () => {
    const app = buildApp();
    const res = await app.put("/api/llm/current").send({ ...req, apiKey: "${TDAI_KEY_X}" }).expect(200);
    expect(res.body).toBeTruthy();
    await drainRestart(app, res.body.restartId);
  });
});

describe("PUT /api/llm/current：headers 保留语义（审计 P1-1）", () => {
  it("请求未带 headers → yaml llm.headers 现值原样保留（专项头不被抹）", async () => {
    const res = await buildApp()
      .put("/api/llm/current")
      .send({ baseUrl: "https://opencode.ai/zen/go/v1", model: "glm-5.3-flash", providerLabel: "opencode-go", apiKey: "" })
      .expect(200);
    await drainRestart(buildApp(), res.body.restartId);
    const y = parseDocument(readFileSync(join(dir, "tdai-gateway.yaml"), "utf-8")).toJS() as {
      llm: { headers?: Record<string, string>; model: string };
    };
    expect(y.llm.headers).toEqual({ "x-opencode-session": "sess-keep-me" });
    expect(y.llm.model).toBe("glm-5.3-flash");
  });

  it("请求带空 headers 对象 → 显式清空（删除键）", async () => {
    const res = await buildApp()
      .put("/api/llm/current")
      .send({ baseUrl: "https://openrouter.ai/api/v1", model: "m", providerLabel: "OpenRouter", apiKey: "", headers: {} })
      .expect(200);
    await drainRestart(buildApp(), res.body.restartId);
    const text = readFileSync(join(dir, "tdai-gateway.yaml"), "utf-8");
    expect(text).not.toContain("x-opencode-session");
  });

  it("请求带新 headers → 按请求写入", async () => {
    const res = await buildApp()
      .put("/api/llm/current")
      .send({ baseUrl: "https://b.example/v1", model: "m", providerLabel: "b", apiKey: "", headers: { "x-new": "v1" } })
      .expect(200);
    await drainRestart(buildApp(), res.body.restartId);
    const y = parseDocument(readFileSync(join(dir, "tdai-gateway.yaml"), "utf-8")).toJS() as {
      llm: { headers?: Record<string, string> };
    };
    expect(y.llm.headers).toEqual({ "x-new": "v1" });
  });
});

describe("GET /api/config：current.headers + paths 暴露（审计 P1-1/P1）", () => {
  it("current 带 headers 现值，paths 回显 yamlPath/batPath", async () => {
    const res = await buildApp().get("/api/config").expect(200);
    expect(res.body.current.headers).toEqual({ "x-opencode-session": "sess-keep-me" });
    expect(res.body.paths.yamlPath).toBe(join(dir, "tdai-gateway.yaml"));
    expect(res.body.paths.batPath).toBe(join(dir, "start-gateway-hidden-v3.bat"));
  });
});

describe("GET /api/version（审计 P2-7：白名单无 handler 曾 404 裸 HTML）", () => {
  it("返回 panel 版本 + 网关健康态", async () => {
    const res = await buildApp({ panelVersion: "9.9.9-test" }).get("/api/version").expect(200);
    expect(res.body.panel).toBe("9.9.9-test");
    expect(res.body.gatewayHealthy).toBe(true);
  });

  it("无网关（fetch 失败）也不 500：gatewayHealthy=false", async () => {
    const failing = (async () => {
      throw new Error("conn refused");
    }) as unknown as typeof fetch;
    const res = await buildApp({ fetchImpl: failing }).get("/api/version").expect(200);
    expect(res.body.gatewayHealthy).toBe(false);
  });
});

describe("POST /api/llm/test：live 模型清单落目录（审计 P1-3）", () => {
  it("测连通成功 → 目录条目 models 更新为实测清单（GET /api/llm/catalog 可见）", async () => {
    const modelsFetch = (async (url: string | URL) => {
      if (String(url).endsWith("/models")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [{ id: "live-model-a" }, { id: "live-model-b" }] }),
        } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => ({ status: "ok" }) } as unknown as Response;
    }) as unknown as typeof fetch;
    const app = buildApp({ fetchImpl: modelsFetch, env: { TDAI_KEY_OPENCODE: "test-key-xyz" } });
    const t = await app.post("/api/llm/test").send({ name: "opencode-go" }).expect(200);
    expect(t.body.ok).toBe(true);
    const cat = await app.get("/api/llm/catalog").expect(200);
    const entry = (cat.body.catalog as Array<{ name: string; models?: string[] }>).find((v) => v.name === "opencode-go");
    expect(entry?.models).toEqual(["live-model-a", "live-model-b"]);
  });

  it("测连通零模型 → 不覆盖目录 models", async () => {
    const emptyFetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: [] }),
    })) as unknown as typeof fetch;
    const app = buildApp({ fetchImpl: emptyFetch });
    await app.post("/api/llm/test").send({ name: "opencode-go" }).expect(200);
    const cat = await app.get("/api/llm/catalog").expect(200);
    const entry = (cat.body.catalog as Array<{ name: string; models?: string[] }>).find((v) => v.name === "opencode-go");
    expect(entry?.models?.length).toBeGreaterThan(0); // 仍是内置预设清单
  });
  it("PUT /api/llm/current 带 maxConcurrency → 写入；缺省保留（按厂商并发）", async () => {
    const app = buildApp();
    const r1 = await app
      .put("/api/llm/current")
      .send({ baseUrl: "https://x.example/v1", model: "m", providerLabel: "x", apiKey: "", maxConcurrency: 3 })
      .expect(200);
    await drainRestart(buildApp(), r1.body.restartId);
    expect(
      (parseDocument(readFileSync(join(dir, "tdai-gateway.yaml"), "utf-8")).toJS() as { llm: { maxConcurrency?: number } }).llm.maxConcurrency,
    ).toBe(3);
    // 第二次不带 → 保留 3
    const r2 = await app
      .put("/api/llm/current")
      .send({ baseUrl: "https://x.example/v1", model: "m2", providerLabel: "x", apiKey: "" })
      .expect(200);
    await drainRestart(buildApp(), r2.body.restartId);
    expect(
      (parseDocument(readFileSync(join(dir, "tdai-gateway.yaml"), "utf-8")).toJS() as { llm: { maxConcurrency?: number } }).llm.maxConcurrency,
    ).toBe(3);
    // 非法值 → 400
    await app.put("/api/llm/current").send({ baseUrl: "https://x.example/v1", model: "m", providerLabel: "x", apiKey: "", maxConcurrency: 0 }).expect(400);
    await app.put("/api/llm/current").send({ baseUrl: "https://x.example/v1", model: "m", providerLabel: "x", apiKey: "", maxConcurrency: 2.5 }).expect(400);
  });
});

describe("vendor-overrides 损坏防丢（2026-10-19 P0 巡检）", () => {
  it("坏 JSON → 改名保留（.corrupt-*）+ 目录回退内置 + 后续写入不破坏备份", async () => {
    const { mkdirSync, writeFileSync: wsf, readdirSync: rds } = await import("node:fs");
    mkdirSync(join(dir, "panel-catalog"), { recursive: true });
    const bad = `[{ "name": "my-vendor", "baseUrl": "https://x.example/v1"`; // 半截 JSON（模拟崩溃残留）
    wsf(join(dir, "panel-catalog", "vendor-overrides.json"), bad, "utf-8");
    const app = buildApp();
    // 目录回退内置预设（请求不 500）
    const cat = await app.get("/api/llm/catalog").expect(200);
    expect((cat.body.catalog as unknown[]).length).toBeGreaterThan(0);
    // 坏文件已改名保留（数据可人工恢复，而非被空数组覆盖）
    const files = rds(join(dir, "panel-catalog"));
    const corrupt = files.find((f) => f.includes(".corrupt-"));
    expect(corrupt).toBeDefined();
    expect(readFileSync(join(dir, "panel-catalog", corrupt!), "utf-8")).toBe(bad);
    // 后续任意写入口正常工作，且不破坏 corrupt 备份
    await app.put("/api/llm/catalog/zhipu-free").send({ maxConcurrency: 2 }).expect(200);
    expect(readFileSync(join(dir, "panel-catalog", "vendor-overrides.json"), "utf-8")).toContain('"maxConcurrency": 2');
    expect(rds(join(dir, "panel-catalog")).some((f) => f.includes(".corrupt-"))).toBe(true);
  });
});

describe("POST /api/llm/switch：切换清层模型覆盖（2026-10-18 实证修复）", () => {
  it("切换后各层 model 键删除（回落全局），maxTokens/timeoutMs/disableThinking 保留", async () => {
    const app = buildApp();
    const r = await app.post("/api/llm/switch").send({ name: "zhipu-free" }).expect(200);
    expect(r.body.layersCleared).toBe(true);
    await drainSwitch(app, r.body.switchId);
    const y = parseDocument(readFileSync(join(dir, "tdai-gateway.yaml"), "utf-8")).toJS() as {
      llm: {
        providerLabel: string;
        model: string;
        maxConcurrency?: number;
        layers: Record<string, Record<string, unknown>>;
      };
    };
    // llm 块=新厂商五字段；zhipu-free 条目带条目级并发上限 1 → 随切换落盘
    expect(y.llm.providerLabel).toBe("zhipu-free");
    expect(y.llm.model).toBe("glm-4.7-flash");
    expect(y.llm.maxConcurrency).toBe(1);
    // 层 model 键删除；厂商无关字段保留（夹具 l1 的 maxTokens/关思考）
    expect(y.llm.layers.l1).toEqual({ maxTokens: 32768, disableThinking: true });
  });

  it("再次切换（无层模型覆盖时）幂等：layersCleared 仍 true、yaml 不报错", async () => {
    const app = buildApp();
    const r1 = await app.post("/api/llm/switch").send({ name: "zhipu-free" }).expect(200);
    await drainSwitch(app, r1.body.switchId);
    const r2 = await app.post("/api/llm/switch").send({ name: "OpenRouter" }).expect(200);
    expect(r2.body.layersCleared).toBe(true);
    await drainSwitch(app, r2.body.switchId);
    const y = parseDocument(readFileSync(join(dir, "tdai-gateway.yaml"), "utf-8")).toJS() as {
      llm: { providerLabel: string; layers: Record<string, Record<string, unknown>> };
    };
    expect(y.llm.providerLabel).toBe("OpenRouter");
    expect(y.llm.layers.l1?.model).toBeUndefined();
  });
});

describe("POST /api/providers/:name/test-connection：v3 形态给可操作指引（审计 P2）", () => {
  it("v3 单厂商 yaml 下报「v3 单厂商配置」指引而非「厂商不存在」", async () => {
    const res = await buildApp().post("/api/providers/nope/test-connection").expect(404);
    expect(res.body.error).toContain("v3 单厂商配置");
  });
});

describe("PUT /api/llm/catalog/:name：目录条目编辑（2026-10-18 未切换厂商也要有「编」）", () => {
  it("改内置条目预设：GET catalog 反映新值（override 影子内置），name 不变", async () => {
    const app = buildApp();
    await app
      .put("/api/llm/catalog/zhipu-free")
      .send({ baseUrl: "https://open.bigmodel.cn/api/paas/v5", model: "glm-5.3-flash", note: "五版端点" })
      .expect(200);
    const cat = await app.get("/api/llm/catalog").expect(200);
    const entry = (cat.body.catalog as Array<{ name: string; baseUrl: string; model: string; note?: string; models?: string[] }>).find(
      (v) => v.name === "zhipu-free",
    );
    expect(entry?.baseUrl).toBe("https://open.bigmodel.cn/api/paas/v5");
    expect(entry?.model).toBe("glm-5.3-flash");
    expect(entry?.note).toBe("五版端点");
    // 未提及的字段保留原值（合并语义）
    expect(entry?.models?.length).toBeGreaterThan(0);
  });

  it("部分字段编辑：只传 note 也不丢其他预设", async () => {
    const app = buildApp();
    await app.put("/api/llm/catalog/OpenRouter").send({ note: "x" }).expect(200);
    const cat = await app.get("/api/llm/catalog").expect(200);
    const entry = (cat.body.catalog as Array<{ name: string; baseUrl: string; model: string }>).find((v) => v.name === "OpenRouter");
    expect(entry?.baseUrl).toBe("https://openrouter.ai/api/v1");
    expect(entry?.model).toBe("nvidia/nemotron-3.5-super-vl:free");
  });

  it("非法 apiKeyEnv → 400；空 model → 400；未知条目 → 400", async () => {
    const app = buildApp();
    await app.put("/api/llm/catalog/OpenRouter").send({ apiKeyEnv: "1BAD NAME" }).expect(400);
    await app.put("/api/llm/catalog/OpenRouter").send({ model: "" }).expect(400);
    await app.put("/api/llm/catalog/no-such-vendor").send({ note: "x" }).expect(400);
  });

  it("headers 显式清空（空对象）→ 条目 headers 移除；带值 → 写入", async () => {
    const app = buildApp();
    await app.put("/api/llm/catalog/opencode-go").send({ headers: {} }).expect(200);
    let cat = await app.get("/api/llm/catalog").expect(200);
    let entry = (cat.body.catalog as Array<{ name: string; headers?: Record<string, string> }>).find((v) => v.name === "opencode-go");
    // {} 是「显式无头」标记（字段级合并下必须与「未提及」区分，否则清空回落内置头）
    expect(entry?.headers).toEqual({});
    await app.put("/api/llm/catalog/opencode-go").send({ headers: { "x-opencode-session": "sess-x" } }).expect(200);
    cat = await app.get("/api/llm/catalog").expect(200);
    entry = (cat.body.catalog as Array<{ name: string; headers?: Record<string, string> }>).find((v) => v.name === "opencode-go");
    expect(entry?.headers).toEqual({ "x-opencode-session": "sess-x" });
  });

  it("maxConcurrency：数字=设定，未带=保留，null=显式清除（压过内置预设值）", async () => {
    const app = buildApp();
    const getMc = async () => {
      const cat = await app.get("/api/llm/catalog").expect(200);
      return (cat.body.catalog as Array<{ name: string; maxConcurrency?: number | null }>).find((v) => v.name === "zhipu-free")?.maxConcurrency;
    };
    expect(await getMc()).toBe(1); // 内置预设值
    await app.put("/api/llm/catalog/zhipu-free").send({ maxConcurrency: 3 }).expect(200);
    expect(await getMc()).toBe(3);
    await app.put("/api/llm/catalog/zhipu-free").send({ note: "x" }).expect(200); // 未带=保留
    expect(await getMc()).toBe(3);
    await app.put("/api/llm/catalog/zhipu-free").send({ maxConcurrency: null }).expect(200); // null=显式清除
    expect(await getMc()).toBeNull();
    await app.put("/api/llm/catalog/zhipu-free").send({ maxConcurrency: 0 }).expect(400);
  });

  it("字段级合并：models-only 旧快照不影子内置新字段（2026-10-18 影子 bug 回归）", async () => {
    // 旧版 updateCatalogModels 存过全量快照（无 maxConcurrency 字段）——
    // 整体替换曾把内置 zhipu-free 的 maxConcurrency=1 影子掉，切换后未生效
    const { mkdirSync, writeFileSync: wsf } = await import("node:fs");
    mkdirSync(join(dir, "panel-catalog"), { recursive: true });
    wsf(join(dir, "panel-catalog", "vendor-overrides.json"), JSON.stringify([{ name: "zhipu-free", models: ["stale-model-a"] }]), "utf-8");
    const app = buildApp();
    const cat = await app.get("/api/llm/catalog").expect(200);
    const entry = (cat.body.catalog as Array<{ name: string; maxConcurrency?: number | null; models?: string[] }>).find(
      (v) => v.name === "zhipu-free",
    );
    expect(entry?.maxConcurrency).toBe(1); // 内置新字段不被旧快照影子
    expect(entry?.models).toEqual(["stale-model-a"]); // 覆盖字段生效
  });
});
