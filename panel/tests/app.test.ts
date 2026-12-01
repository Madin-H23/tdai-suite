import { describe, it, expect, beforeAll, afterAll } from "vitest";
import supertest from "supertest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDocument } from "yaml";
import { createApp, type PanelDeps } from "../server/app.js";

// ---------------------------------------------------------------------------
// 门面 HTTP API 是本项目唯一测试 seam（SPEC: Testing Decisions）。
// 通过依赖注入 yaml 路径 / 数据目录 / 日志路径 / fetch，绝不触碰真实环境。
// ---------------------------------------------------------------------------

let dir: string;

const YAML_FIXTURE = `# 顶部注释应被保留
server:
  port: 8420
llm:
  activeProvider: "opencode-go"
  providers:
    - name: opencode-go
      baseUrl: "https://opencode.ai/zen/go/v1"
      apiKeyEnv: "TDAI_KEY_OPENCODE"
      model: "deepseek-v4-flash"
      models:
        - deepseek-v4-flash
    - name: deepseek-official
      baseUrl: "https://api.deepseek.com/v1"
      apiKeyEnv: "TDAI_KEY_DEEPSEEK"
      model: "deepseek-v4-flash"
      extra:
        disableThinking: true
  maxTokens: 4096
  layers:
    l2:
      maxTokens: 16384
memory:
  pipeline:
    everyNConversations: 5
`;

// 两个 session：s-a 游标 1000（之后 2 条未蒸馏），s-b 游标 2000（之后 0 条）
const CHECKPOINT_FIXTURE = {
  runner_states: {
    "s-a": { last_l1_cursor: 1000 },
    "s-b": { last_l1_cursor: 2000 },
  },
  pipeline_states: {},
  l0_conversations_count: 5,
  total_memories_extracted: 515,
};

function writeL0(dir: string, date: string, rows: Array<{ sk: string; ts: number }>) {
  const body = rows
    .map((r) => JSON.stringify({ sessionKey: r.sk, role: "user", content: "x", timestamp: r.ts }))
    .join("\n");
  writeFileSync(join(dir, "conversations", `${date}.jsonl`), body + "\n", "utf-8");
}

const healthyFetch = (async () => ({
  ok: true,
  status: 200,
  json: async () => ({ status: "ok", uptime: 9622 }),
})) as unknown as typeof fetch;

const sickFetch = (async () => ({
  ok: false,
  status: 500,
  json: async () => ({ status: "bad" }),
})) as unknown as typeof fetch;

const LOG_FIXTURE = [
  "2026-09-08T21:16:28.070+08:00 INFO  [tdai-gateway] [memory-tdai] [pipeline-factory] [l1] L1 complete: extracted=2, stored=2 (1 group(s))",
  "2026-09-09T00:55:59.431+08:00 INFO  [tdai-gateway] [memory-tdai][l1-extractor] Extraction complete: extracted=3, stored=3",
  "2026-09-09T00:55:59.442+08:00 INFO  [tdai-gateway] [checkpoint] markL1ExtractionComplete session=zcode-default: extracted=3, cursor=1788886538194",
];

function buildApp(fetchImpl: typeof fetch) {
  const deps: PanelDeps = {
    yamlPath: join(dir, "tdai-gateway.yaml"),
    dataDir: dir,
    logOutPath: join(dir, "gateway.out"),
    gatewayBaseUrl: "http://127.0.0.1:8420",
    fetchImpl,
  };
  return supertest(createApp(deps));
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "tdai-panel-test-"));
  mkdirSync(join(dir, "conversations"), { recursive: true });
  mkdirSync(join(dir, ".metadata"), { recursive: true });
  writeFileSync(join(dir, "tdai-gateway.yaml"), YAML_FIXTURE, "utf-8");
  writeFileSync(join(dir, ".metadata", "checkpoint.json"), JSON.stringify(CHECKPOINT_FIXTURE), "utf-8");
  writeFileSync(join(dir, "gateway.out"), LOG_FIXTURE.join("\n"), "utf-8");
  // 游标后 2 条（s-a: 1100, 1200），游标前 1 条（s-a: 900），另一 session 未跟踪（sk-unknown）
  writeL0(dir, "2026-09-08", [
    { sk: "s-a", ts: 900 },
    { sk: "s-a", ts: 1100 },
    { sk: "s-a", ts: 1200 },
    { sk: "sk-unknown", ts: 5000 },
  ]);
});

describe("GET /api/overview（一屏总览四数字）", () => {
  it("健康时返回全部四块真实数据", async () => {
    const res = await buildApp(healthyFetch).get("/api/overview").expect(200);
    expect(res.body.gateway).toMatchObject({ healthy: true, gateway: { status: "ok" } });
    expect(res.body.provider).toEqual({ active: "opencode-go", model: "deepseek-v4-flash" });
    expect(res.body.lastDistill).toMatchObject({ extracted: 3, stored: 3 });
    expect(res.body.pending.total).toBe(2); // 游标后仅 s-a 的 2 条；未知 session 不计
  });

  it("每 session 给出未蒸馏数与距下轮还差 N 轮（everyN 来自 yaml）", async () => {
    const res = await buildApp(healthyFetch).get("/api/overview").expect(200);
    const sa = res.body.pending.sessions.find((s: { key: string }) => s.key === "s-a");
    expect(sa.pending).toBe(2);
    expect(sa.roundsToNext).toBe(3); // everyN=5, pending=2 → 还差 3 轮
  });

  it("pending 已达 everyN 时 roundsToNext 为 0（等待/正在蒸馏）", async () => {
    // s-b 游标 2000，写入 5 条（≥everyN=5）
    writeL0(
      dir,
      "2026-09-09",
      [2100, 2200, 2300, 2400, 2500].map((ts) => ({ sk: "s-b", ts })),
    );
    const res = await buildApp(healthyFetch).get("/api/overview").expect(200);
    const sb = res.body.pending.sessions.find((s: { key: string }) => s.key === "s-b");
    expect(sb.pending).toBe(5);
    expect(sb.roundsToNext).toBe(0);
  });

  it("Gateway 不健康时 healthy=false 但其余数据照常返回", async () => {
    const res = await buildApp(sickFetch).get("/api/overview").expect(200);
    expect(res.body.gateway.healthy).toBe(false);
    expect(res.body.provider.active).toBe("opencode-go");
  });

  it("Gateway 完全不可达时 overview 不崩，healthy=false 带 error 摘要", async () => {
    const refusing = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const res = await buildApp(refusing).get("/api/overview").expect(200);
    expect(res.body.gateway.healthy).toBe(false);
    expect(res.body.gateway.error).toMatch(/ECONNREFUSED/);
  });
});

describe("GET /api/overview 的 pipeline 字段（活地图实况统计）", () => {
  const routeFetch = (async (url: RequestInfo | URL) => {
    const u = String(url);
    if (u.includes("/health")) return { ok: true, status: 200, json: async () => ({ status: "ok", uptime: 1 }) };
    if (u.includes("/v2/conversation/query"))
      return { ok: true, status: 200, json: async () => ({ code: 0, data: { messages: [], total: 1848 } }) };
    if (u.includes("/v2/atomic/query"))
      return { ok: true, status: 200, json: async () => ({ code: 0, data: { items: [], total: 548 } }) };
    return { ok: false, status: 404, json: async () => ({}) };
  }) as unknown as typeof fetch;

  it("返回 L0/L1 全量计数与 L2/L3 磁盘实况", async () => {
    // 落一份 persona + 场景块 fixture，验证磁盘直读路径
    const profileDir = join(dir, "profiles", "team%3Adefault%7Cagent%3Adefault");
    mkdirSync(join(profileDir, "scene_blocks"), { recursive: true });
    writeFileSync(join(profileDir, "persona.md"), "# persona", "utf-8");
    writeFileSync(join(profileDir, "scene_blocks", "场景A.md"), "# scene", "utf-8");
    const res = await buildApp(routeFetch).get("/api/overview").expect(200);
    expect(res.body.pipeline).toEqual({
      l0Count: 1848,
      l1Count: 548,
      l2Count: 1,
      l2ArchiveCount: 0, // 97ea514 归档计数修复新增字段（fixture 无归档文件=0）
      sceneMax: 15,
      l3UpdatedAt: expect.any(String),
    });
    expect(() => new Date(res.body.pipeline.l3UpdatedAt).toISOString()).not.toThrow();
  });

  it("Gateway 不可达时 L0/L1 降级为 null，磁盘两项照常返回", async () => {
    const refusing = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const res = await buildApp(refusing).get("/api/overview").expect(200);
    expect(res.body.pipeline).toEqual({ l0Count: null, l1Count: null, l2Count: 1, l2ArchiveCount: 0, sceneMax: 15, l3UpdatedAt: expect.any(String) });
  });

  it("sceneMax 读 yaml 真值：persona.maxScenes=20 → 20（修硬编码 15 误报「已满」）", async () => {
    // 2026-10-16：面板曾硬编码 15，yaml 早改 20 后仍显示「15/15 已满」（网关日志实证
    // 运行值 20、磁盘 15 个场景，实际有 5 个余量）。本测试钉 yaml→接口链路。
    const yamlPath = join(dir, "tdai-gateway.yaml");
    const original = readFileSync(yamlPath, "utf-8");
    try {
      writeFileSync(yamlPath, `${original}\n  persona:\n    maxScenes: 20\n`, "utf-8");
      const res = await buildApp(routeFetch).get("/api/overview").expect(200);
      expect(res.body.pipeline.sceneMax).toBe(20);
    } finally {
      writeFileSync(yamlPath, original, "utf-8");
    }
  });

  it("v3 单厂商 yaml：ACTIVE PROVIDER 卡显示合成厂商（providerLabel→name，不再空）", async () => {
    // 2026-10-16 修：v3 yaml 无 llm.activeProvider/providers[]，总览卡曾显示「—」
    // （hint=llm.activeProvider）。合成视图应由 llm 块产出 opencode-go+模型。
    const yamlPath = join(dir, "tdai-gateway.yaml");
    const original = readFileSync(yamlPath, "utf-8");
    try {
      writeFileSync(
        yamlPath,
        [
          "llm:",
          '  baseUrl: "https://opencode.ai/zen/go/v1"',
          '  apiKey: "${TDAI_KEY_OPENCODE}"',
          '  providerLabel: "opencode-go"',
          '  model: "deepseek-v4.1-flash"',
          "  layers:",
          "    l1:",
          '      model: "deepseek-v4.1-flash"',
          "      maxTokens: 32768",
          "      disableThinking: true",
          "memory:",
          "  pipeline:",
          "    everyNConversations: 5",
          "",
        ].join("\n"),
        "utf-8",
      );
      const res = await buildApp(routeFetch).get("/api/overview").expect(200);
      expect(res.body.provider).toEqual({ active: "opencode-go", model: "deepseek-v4.1-flash" });
    } finally {
      writeFileSync(yamlPath, original, "utf-8");
    }
  });

  it("v3 单厂商 yaml：切换厂商端点给可操作指引（不是「厂商不存在」误导）", async () => {
    const yamlPath = join(dir, "tdai-gateway.yaml");
    const original = readFileSync(yamlPath, "utf-8");
    try {
      writeFileSync(
        yamlPath,
        'llm:\n  providerLabel: "opencode-go"\n  model: "m"\n  baseUrl: "https://x/v1"\n  apiKey: "${TDAI_KEY_OPENCODE}"\nmemory:\n  pipeline:\n    everyNConversations: 5\n',
        "utf-8",
      );
      await buildApp(routeFetch)
        .post("/api/providers/deepseek-official/activate")
        .expect(404)
        .expect((r) => {
          expect(r.body.error).toContain("v3 单厂商配置");
          expect(r.body.error).toContain("yaml 的 llm 块");
        });
    } finally {
      writeFileSync(yamlPath, original, "utf-8");
    }
  });
});

describe("GET /api/health（健康灯）", () => {
  it("转发 Gateway /health 并附上面板侧判定", async () => {
    const res = await buildApp(healthyFetch).get("/api/health").expect(200);
    expect(res.body.healthy).toBe(true);
    expect(res.body.gateway.status).toBe("ok");
  });
});

describe("GET /api/config（yaml 只读视图）", () => {
  it("返回 activeProvider、providers 列表（含 apiKeyEnv 名但绝无 key 值）与 everyN", async () => {
    const res = await buildApp(healthyFetch).get("/api/config").expect(200);
    expect(res.body.activeProvider).toBe("opencode-go");
    expect(res.body.providers).toHaveLength(2);
    expect(res.body.providers[0]).toMatchObject({ name: "opencode-go", model: "deepseek-v4-flash" });
    expect(res.body.everyNConversations).toBe(5);
    const raw = JSON.stringify(res.body);
    expect(raw).not.toMatch(/sk-/); // 任何明文 key 形态不得出现
  });

  it("v3 单厂商 yaml：current 合成视图随响应返回（VENDORS 卡数据源，修空列表）", async () => {
    // 2026-10-16：v3 yaml 无 providers[]，卡曾空。current 由 llm 块合成——
    // 前端据此渲染单厂商信息卡；apiKeyEnv 只回变量名不回 key 值。
    const yamlPath = join(dir, "tdai-gateway.yaml");
    const original = readFileSync(yamlPath, "utf-8");
    try {
      writeFileSync(
        yamlPath,
        [
          "llm:",
          '  baseUrl: "https://opencode.ai/zen/go/v1"',
          '  apiKey: "${TDAI_KEY_OPENCODE}"',
          '  providerLabel: "opencode-go"',
          '  model: "deepseek-v4.1-flash"',
          "memory:",
          "  pipeline:",
          "    everyNConversations: 5",
          "",
        ].join("\n"),
        "utf-8",
      );
      const res = await buildApp(healthyFetch).get("/api/config").expect(200);
      expect(res.body.current).toEqual({
        name: "opencode-go",
        model: "deepseek-v4.1-flash",
        baseUrl: "https://opencode.ai/zen/go/v1",
        apiKeyEnv: "TDAI_KEY_OPENCODE",
      });
      expect(res.body.providers).toEqual([]);
      expect(JSON.stringify(res.body)).not.toMatch(/sk-/);
    } finally {
      writeFileSync(yamlPath, original, "utf-8");
    }
  });

  it("GET /api/llm/catalog：返回面板内置目录+当前生效名（v3 单厂商形态）", async () => {
    // 需要 v3 形态的 yaml（llm.baseUrl 在根上）才能匹配目录条目
    const yamlPath = join(dir, "tdai-gateway.yaml");
    const original = readFileSync(yamlPath, "utf-8");
    try {
      writeFileSync(
        yamlPath,
        'llm:\n  baseUrl: "https://opencode.ai/zen/go/v1"\n  apiKey: "${TDAI_KEY_OPENCODE}"\n  providerLabel: "opencode-go"\n  model: "deepseek-v4.1-flash"\nmemory:\n  pipeline:\n    everyNConversations: 5\n',
        "utf-8",
      );
      const res = await buildApp(healthyFetch).get("/api/llm/catalog").expect(200);
      // 2026-10-18 新增「智谱coding plan」（v2 在役遗产移植）→ 内置 5 家
      expect(res.body.catalog).toHaveLength(5);
      expect(res.body.catalog.map((v: { name: string }) => v.name)).toContain("智谱coding plan");
      // 当前 yaml 的 baseUrl 是 opencode-go → active=opencode-go
      expect(res.body.active).toBe("opencode-go");
    } finally {
      writeFileSync(yamlPath, original, "utf-8");
    }
  });

  it("POST /api/llm/switch：写入目录条目的 llm 块（yaml 落地 OpenRouter 五字段）", async () => {
    // buildApp 无 processOps → 返回 202（yaml 已写入但无重启句柄）——正好隔离重启
    await buildApp(healthyFetch)
      .post("/api/llm/switch")
      .send({ name: "OpenRouter" })
      .expect(202);
    const y = parseDocument(readFileSync(join(dir, "tdai-gateway.yaml"), "utf-8")).toJS() as {
      llm: { baseUrl: string; model: string; providerLabel: string; headers?: unknown };
    };
    expect(y.llm.baseUrl).toBe("https://openrouter.ai/api/v1");
    expect(y.llm.model).toBe("nvidia/nemotron-3.5-super-vl:free");
    expect(y.llm.providerLabel).toBe("OpenRouter");
    expect(y.llm.headers).toBeUndefined(); // OpenRouter 无头 → 上一家的 headers 键被删
  });

  it("POST /api/llm/switch：目录外厂商 → 400 带可选清单", async () => {
    const res = await buildApp(healthyFetch).post("/api/llm/switch").send({ name: "not-a-vendor" }).expect(400);
    expect(res.body.error).toContain("not-a-vendor");
    expect(res.body.error).toContain("OpenRouter");
  });
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});
