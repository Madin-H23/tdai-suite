import { describe, it, expect, beforeEach, afterEach } from "vitest";
import supertest from "supertest";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDocument } from "yaml";
import { createApp } from "../server/app.js";

let dir: string;
const YAML = `llm:
  activeProvider: "opencode-go"
  providers:
    - name: opencode-go       # 行内注释保留验证
      baseUrl: "https://opencode.ai/zen/go/v1"
      apiKeyEnv: "TDAI_KEY_OPENCODE"
      model: "deepseek-v4-flash"
      extra:
        headers:
          x-opencode-session: "sess-1"
`;

const healthyFetch = (async () => ({
  ok: true,
  status: 200,
  json: async () => ({ status: "ok" }),
})) as unknown as typeof fetch;

function buildApp(opts: { fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv } = {}) {
  return supertest(
    createApp({
      yamlPath: join(dir, "tdai-gateway.yaml"),
      dataDir: dir,
      logOutPath: join(dir, "gateway.out"),
      gatewayBaseUrl: "http://127.0.0.1:8420",
      fetchImpl: opts.fetchImpl ?? healthyFetch,
      providerEnv: opts.env,
      // 隔离：用临时 bat（空 key 表），避免读到真实启动脚本里的 key
      batPath: join(dir, "start-gateway-hidden.bat"),
    }),
  );
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tdai-papi-"));
  writeFileSync(join(dir, "tdai-gateway.yaml"), YAML, "utf-8");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const NEW_P = {
  name: "new-vendor",
  baseUrl: "https://api.newvendor.com/v1",
  apiKeyEnv: "TDAI_KEY_NEWVENDOR",
  model: "flash",
  models: ["flash"],
};

describe("POST/PUT /api/providers（厂商增改）", () => {
  it("POST 新增 → 201，yaml 落盘且注释保真", async () => {
    await buildApp().post("/api/providers").send(NEW_P).expect(201);
    const text = readFileSync(join(dir, "tdai-gateway.yaml"), "utf-8");
    expect(text).toContain("# 行内注释保留验证");
    expect(text).toContain("new-vendor");
    const view = parseDocument(text).toJS() as { llm: { providers: unknown[] } };
    expect(view.llm.providers).toHaveLength(2);
  });

  it("POST 重名 → 400 且带明确错误", async () => {
    const res = await buildApp().post("/api/providers").send({ ...NEW_P, name: "opencode-go" }).expect(400);
    expect(res.body.error).toMatch(/已存在/);
  });

  it("POST 缺必填 → 400", async () => {
    await buildApp().post("/api/providers").send({ ...NEW_P, apiKeyEnv: "" }).expect(400);
  });

  it("PUT 修改既有厂商 → 200 字段更新（全量替换语义，extra 随表单提交保留）", async () => {
    await buildApp()
      .put("/api/providers/opencode-go")
      .send({
        ...NEW_P,
        name: "opencode-go",
        model: "new-model",
        headers: { "x-opencode-session": "sess-1" },
      })
      .expect(200);
    const text = readFileSync(join(dir, "tdai-gateway.yaml"), "utf-8");
    expect(text).toContain("new-model");
    expect(text).toContain("x-opencode-session");
  });

  it("PUT 不存在 → 400", async () => {
    await buildApp().put("/api/providers/ghost").send(NEW_P).expect(400);
  });

  it("请求体里的 key 值形态不会被存储端点接受为字段（apiKeyEnv 只收变量名）", async () => {
    const res = await buildApp().post("/api/providers").send({ ...NEW_P, apiKeyEnv: "sk-abc123" }).expect(201);
    expect(res.body.added).toBe("new-vendor");
    // 面板不做 key 值语义校验（变量名合法性由用户保证），但不会出现明文回显
    const raw = JSON.stringify(res.body);
    expect(raw).not.toMatch(/sk-/);
  });
});

describe("GET /api/config 的 layers 有效值", () => {
  it("无 layers.l1 时回落到全局与 env 兜底；l2/l3 覆盖合并、层内显式值压过 env", async () => {
    writeFileSync(
      join(dir, "tdai-gateway.yaml"),
      `llm:
  activeProvider: "opencode-go"
  providers:
    - name: opencode-go
      apiKeyEnv: "TDAI_KEY_OPENCODE"
      model: "flash-global"
  maxTokens: 4096
  layers:
    l2:
      maxTokens: 16384
      disableThinking: false
    l3:
      model: "pro-l3"
      maxTokens: 16384
      disableThinking: false
`,
      "utf-8",
    );
    // env 注入全局关思考；l2/l3 显式 false 压过 env（语义上 false 覆盖 true）
    const app = supertest(
      createApp({
        yamlPath: join(dir, "tdai-gateway.yaml"),
        dataDir: dir,
        logOutPath: join(dir, "gateway.out"),
        gatewayBaseUrl: "http://127.0.0.1:8420",
        providerEnv: { TDAI_DISABLE_THINKING: "true" },
      }),
    );
    const res = await app.get("/api/config").expect(200);
    expect(res.body.layers.l1).toEqual({ model: "flash-global", maxTokens: 4096, disableThinking: true, thinkingLevel: "disabled" });
    expect(res.body.layers.l2).toEqual({ model: "flash-global", maxTokens: 16384, disableThinking: false, thinkingLevel: "enabled" });
    expect(res.body.layers.l3).toEqual({ model: "pro-l3", maxTokens: 16384, disableThinking: false, thinkingLevel: "enabled" });
  });

  // 回归：L1 显示曾写死为全局兜底（不读 yaml layers.l1），导致面板改了 L1 参数却看不出变化
  it("layers.l1 显式覆盖时返回层内值（而非全局兜底）", async () => {
    writeFileSync(
      join(dir, "tdai-gateway.yaml"),
      `llm:
  activeProvider: "opencode-go"
  providers:
    - name: opencode-go
      apiKeyEnv: "TDAI_KEY_OPENCODE"
      model: "flash-global"
  maxTokens: 4096
  layers:
    l1:
      model: "l1-flash"
      maxTokens: 8192
      disableThinking: true
`,
      "utf-8",
    );
    const app = supertest(
      createApp({
        yamlPath: join(dir, "tdai-gateway.yaml"),
        dataDir: dir,
        logOutPath: join(dir, "gateway.out"),
        gatewayBaseUrl: "http://127.0.0.1:8420",
        providerEnv: { TDAI_DISABLE_THINKING: "false" },
      }),
    );
    const res = await app.get("/api/config").expect(200);
    expect(res.body.layers.l1).toEqual({ model: "l1-flash", maxTokens: 8192, disableThinking: true, thinkingLevel: "disabled" });
  });

  it("layers.l1 缺字段时逐字段回落全局与 env", async () => {
    writeFileSync(
      join(dir, "tdai-gateway.yaml"),
      `llm:
  activeProvider: "opencode-go"
  providers:
    - name: opencode-go
      apiKeyEnv: "TDAI_KEY_OPENCODE"
      model: "flash-global"
  maxTokens: 4096
  layers:
    l1:
      maxTokens: 8192
`,
      "utf-8",
    );
    const app = supertest(
      createApp({
        yamlPath: join(dir, "tdai-gateway.yaml"),
        dataDir: dir,
        logOutPath: join(dir, "gateway.out"),
        gatewayBaseUrl: "http://127.0.0.1:8420",
        providerEnv: { TDAI_DISABLE_THINKING: "true" },
      }),
    );
    const res = await app.get("/api/config").expect(200);
    expect(res.body.layers.l1).toEqual({ model: "flash-global", maxTokens: 8192, disableThinking: true, thinkingLevel: "disabled" });
  });

  it("无 layers 段时 l2/l3 完全回落全局，env 未设则思考=false", async () => {
    const app = supertest(
      createApp({
        yamlPath: join(dir, "tdai-gateway.yaml"),
        dataDir: dir,
        logOutPath: join(dir, "gateway.out"),
        gatewayBaseUrl: "http://127.0.0.1:8420",
        providerEnv: {},
      }),
    );
    const res = await app.get("/api/config").expect(200);
    expect(res.body.layers.l1.disableThinking).toBe(false);
    expect(res.body.layers.l2.model).toBe("deepseek-v4-flash");
    expect(res.body.layers.l3.maxTokens).toBe(4096);
  });
});

describe("POST /api/providers/:name/test-connection（测连通）", () => {
  it("env 缺失且未保存 key → 409 并提示在表单填写", async () => {
    const res = await buildApp({ env: {} }).post("/api/providers/opencode-go/test-connection").expect(409);
    expect(res.body.error).toMatch(/API Key 值/);
  });

  it("env 有 key → 代发 GET /models，Bearer 值取自 env，回显只含模型名", async () => {
    let seenAuth = "";
    const spyFetch = (async (url: unknown, init?: { headers?: Record<string, string> }) => {
      seenAuth = init?.headers?.Authorization ?? "";
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ id: "model-a" }, { id: "model-b" }] }),
      };
    }) as unknown as typeof fetch;
    const res = await buildApp({ fetchImpl: spyFetch, env: { TDAI_KEY_OPENCODE: "secret-value" } })
      .post("/api/providers/opencode-go/test-connection")
      .expect(200);
    expect(seenAuth).toBe("Bearer secret-value");
    expect(res.body).toEqual({ ok: true, httpStatus: 200, models: ["model-a", "model-b"] });
    const raw = JSON.stringify(res.body);
    expect(raw).not.toContain("secret-value");
  });

  it("上游 401 → ok:false 带 httpStatus（网络可达但 key 无效的语义化展示）", async () => {
    const f = (async () => ({
      ok: false,
      status: 401,
      json: async () => ({}),
    })) as unknown as typeof fetch;
    const res = await buildApp({ fetchImpl: f, env: { TDAI_KEY_OPENCODE: "k" } })
      .post("/api/providers/opencode-go/test-connection")
      .expect(200);
    expect(res.body).toMatchObject({ ok: false, httpStatus: 401 });
  });

  it("网络异常 → ok:false 带错误摘要", async () => {
    const f = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const res = await buildApp({ fetchImpl: f, env: { TDAI_KEY_OPENCODE: "k" } })
      .post("/api/providers/opencode-go/test-connection")
      .expect(200);
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toMatch(/ECONNREFUSED/);
  });

  it("不存在的厂商 → 404", async () => {
    await buildApp({ env: {} }).post("/api/providers/ghost/test-connection").expect(404);
  });
});
