import { describe, it, expect, beforeAll, afterAll } from "vitest";
import supertest from "supertest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createApp, type PanelDeps } from "../server/app.js";
import { mergeCreds } from "../server/quota/mergeCreds.js";
import { QuotaKeyStore } from "../server/quota/keyStore.js";

// ---------------------------------------------------------------------------
// quota 模块路由测试：fixture sqlite 注入 quotaDbPath（唯一测试 seam），
// 绝不触碰本机真实 ~/.zcode/cli/db/db.sqlite。
// 口径基准：completed 过滤 / input 已含 cache_read / computed_total 合计。
// ---------------------------------------------------------------------------

let dir: string;
let dbPath: string;
let app: ReturnType<typeof createApp>;

const YAML_FIXTURE = `llm:
  activeProvider: "opencode-go"
  providers:
    - name: opencode-go
      baseUrl: "https://opencode.ai/zen/go/v1"
      apiKeyEnv: "TDAI_KEY_OPENCODE"
      model: "deepseek-v4-flash"
`;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "quota-test-"));
  dbPath = join(dir, "fixture.sqlite");
  writeFileSync(join(dir, "tdai-gateway.yaml"), YAML_FIXTURE);

  const db = new DatabaseSync(dbPath);
  db.exec(`
    create table model_usage (
      id integer primary key, session_id text, turn_id text, status text,
      query_source text, provider_id text, model_id text,
      input_tokens integer, output_tokens integer, computed_total_tokens integer,
      cache_read_input_tokens integer, cache_creation_input_tokens integer, duration_ms integer,
      first_token_at integer, completed_at integer, started_at integer
    );
    create table session (id text primary key, title text, directory text, parent_id text);
    create table tool_usage (id integer primary key, tool_name text, status text, started_at integer, duration_ms integer);
    create table turn_usage (session_id text, turn_id text, status text, time_to_first_token_ms integer);
  `);

  const now = Date.now();
  const todayMidnight = new Date(new Date().setHours(0, 0, 0, 0)).getTime();
  const ins = db.prepare(
    `insert into model_usage (id, session_id, turn_id, status, query_source, provider_id, model_id,
       input_tokens, output_tokens, computed_total_tokens, cache_read_input_tokens,
       duration_ms, first_token_at, completed_at, started_at)
     values (?, ?, ?, 'completed', 'main_turn', ?, ?, ?, ?, ?, ?, 1000, ?, ?, ?)`,
  );
  // 主会话 sess-main（目录 D:\proj\A）：今日 2 轮 + 昨日 1 轮
  // 今日窗口行锚定 todayMidnight 正偏移（now 相对偏移在午夜后数小时内会落回昨日）
  ins.run(1, "sess-main", "t1", "builtin:test-plan", "glm-x", 100, 10, 110, 90, todayMidnight + 60e3, todayMidnight + 60e3 - 500, todayMidnight + 60e3);
  ins.run(2, "sess-main", "t2", "builtin:test-plan", "glm-x", 200, 20, 220, 180, todayMidnight + 120e3, todayMidnight + 120e3 - 500, todayMidnight + 120e3);
  ins.run(3, "sess-main", "t3", "builtin:test-plan", "glm-x", 50, 5, 55, 40, todayMidnight - 86400e3, todayMidnight - 86400e3 - 500, todayMidnight - 86400e3);
  // 子会话 sess-sub（parent=sess-main）：必须是"最近一轮"——既要晚于 t2（水位取它），
  // 又要落在 30 分钟活跃窗内（SESSION_ACTIVE_MS），且不早于今日零点。max() 融合三约束，
  // 全天任一时刻运行均自洽（00:00-00:03 时为未来时间戳，窗口与 active 判定均仍成立）。
  ins.run(4, "sess-sub", "t4", "builtin:test-plan", "glm-x", 10, 1, 11, 8, Math.max(now - 900e3, todayMidnight + 180e3), Math.max(now - 900e3, todayMidnight + 180e3) - 100, Math.max(now - 900e3, todayMidnight + 180e3));

  db.exec(`insert into session (id, title, directory, parent_id) values
    ('sess-main', '主会话A', 'D:\\proj\\A', null),
    ('sess-sub', '子任务', 'D:\\proj\\A', 'sess-main')`);

  const tool = db.prepare("insert into tool_usage (id, tool_name, status, started_at, duration_ms) values (?, ?, ?, ?, ?)");
  tool.run(1, "Bash", "completed", now - 3600e3, 2000);
  tool.run(2, "Bash", "error", now - 3600e3, 100);
  db.close();

  const deps: PanelDeps = {
    yamlPath: join(dir, "tdai-gateway.yaml"),
    dataDir: join(dir, "data"),
    logOutPath: join(dir, "out.log"),
    gatewayBaseUrl: "http://127.0.0.1:1",
    quotaDbPath: dbPath,
    quotaKeysPath: join(dir, "quota-keys.json"), // 隔离：绝不读本机真实凭证文件
  };
  app = createApp(deps);
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("GET /api/quota/providers", () => {
  it("返回厂商元数据列表（id/name/fields）", async () => {
    const res = await supertest(app).get("/api/quota/providers");
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    // 2026-10-07 扩容：6 → 23（CodexBar 口径的 17 家新厂商 + qwencloud 显式占位）
    expect(res.body.length).toBe(24); // 2026-11-11 需求②：+阶跃星辰 StepFun
    for (const p of res.body) {
      expect(p.id).toBeTruthy();
      expect(p.name).toBeTruthy();
      expect(Array.isArray(p.fields)).toBe(true);
    }
    // volcano2 已定性幽灵账号清除（09-16 拍板），不得回流注册表
    const ids = res.body.map((p: { id: string }) => p.id);
    expect(ids).not.toContain("volcano2");
    // 新扩容厂商全部在册
    for (const id of ["openai", "claude", "openrouter", "moonshot", "kimi", "minimax", "grok",
      "chutes", "deepinfra", "poe", "elevenlabs", "fireworks", "vercel", "synthetic", "zenmux", "longcat", "qwencloud"]) {
      expect(ids).toContain(id);
    }
    // 唯一性
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("POST /api/quota/query", () => {
  it("缺凭证返回友好报错且不发网络请求", async () => {
    const res = await supertest(app)
      .post("/api/quota/query")
      .send({ provider: "zhipu", credentials: {} });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toContain("API Token");
  });

  it("未知厂商返回报错", async () => {
    const res = await supertest(app).post("/api/quota/query").send({ provider: "no-such", credentials: {} });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(false);
  });
});

describe("GET /api/quota/local", () => {
  it("range=1 只含今日，数值与 fixture 一致", async () => {
    const res = await supertest(app).get("/api/quota/local?range=1");
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.window.requests).toBe(3); // sess-main 2 + sess-sub 1
    expect(res.body.window.input).toBe(100 + 200 + 10);
    expect(res.body.window.total).toBe(110 + 220 + 11);
    // 当前会话 = 最近活跃 = sess-sub（fixture 里它最后活动）；水位 = 最近 completed 的 input
    expect(res.body.current.sid).toBe("sess-sub");
    expect(res.body.current.ctxInput).toBe(10);
    expect(res.body.current.turns).toBe(1);
    expect(res.body.current.active).toBe(true);
  });

  it("range=30 覆盖昨日行", async () => {
    const res = await supertest(app).get("/api/quota/local?range=30");
    // 已完成请求汇总随窗口后，30 天档 = 今日 3 行 + 昨日 1 行 = 4，
    // 与同响应里 models 的 4 行口径一致（此前该字段固定当日口径，恒为 3）。
    expect(res.body.window.requests).toBe(4);
    // models 按 provider+model 聚合：全部 4 行同一 provider
    expect(res.body.models).toHaveLength(1);
    expect(res.body.models[0].requests).toBe(4);
    expect(res.body.models[0].providerName).toBeNull(); // fixture provider 不在名称映射中
  });

  it("非法 range 回退 7 且不 500", async () => {
    const res = await supertest(app).get("/api/quota/local?range=abc");
    expect(res.status).toBe(200);
    expect(res.body.rangeDays).toBe(7);
  });

  it("排行按合计降序，主会话居首", async () => {
    const res = await supertest(app).get("/api/quota/local?range=30");
    expect(res.body.sessions[0].sid).toBe("sess-main");
    expect(res.body.sessions[0].total).toBe(110 + 220 + 55);
  });

  it("工具统计：全历史两总数 + 近窗 Top", async () => {
    const res = await supertest(app).get("/api/quota/local?range=30");
    expect(res.body.tools.allTime.calls).toBe(2);
    expect(res.body.tools.allTime.errors).toBe(1);
    expect(res.body.tools.window[0].name).toBe("Bash");
    expect(res.body.tools.window[0].calls).toBe(2);
  });
});

describe("GET /api/quota/local/workspace", () => {
  it("主/子归并：子代理只经 parent_id 计一次", async () => {
    const res = await supertest(app).get("/api/quota/local/workspace?kw=proj");
    expect(res.body.matched).toBe(true);
    expect(res.body.mainCount).toBe(1);
    expect(res.body.subCount).toBe(1);
    expect(res.body.requests.total).toBe(4);
    expect(res.body.requests.main).toBe(3);
    expect(res.body.requests.sub).toBe(1);
    expect(res.body.total).toBe(110 + 220 + 55 + 11);
    const kinds = res.body.sessions.map((s: { kind: string }) => s.kind).sort();
    expect(kinds).toEqual(["main", "sub"]);
  });

  it("未命中返回现有工作区 Top10 引导", async () => {
    const res = await supertest(app).get("/api/quota/local/workspace?kw=不存在xyz");
    expect(res.body.matched).toBe(false);
    expect(res.body.existingWorkspaces.length).toBe(1);
    expect(res.body.existingWorkspaces[0].directory).toContain("proj");
  });
});

describe("GET/PUT/DELETE /api/quota/keys", () => {
  it("凭证文件隔离：默认空，PUT 后可见字段名、DELETE 后移除（值永不回显）", async () => {
    const list1 = await supertest(app).get("/api/quota/keys");
    expect(list1.body).toEqual([]);

    const put = await supertest(app)
      .put("/api/quota/keys/zhipu")
      .send({ token: "dummy-token-for-test" });
    expect(put.status).toBe(200);

    const list2 = await supertest(app).get("/api/quota/keys");
    expect(list2.body).toEqual([{ providerId: "zhipu", fields: ["token"] }]);

    const del = await supertest(app).delete("/api/quota/keys/zhipu");
    expect(del.body.removed).toBe(true);
    const list3 = await supertest(app).get("/api/quota/keys");
    expect(list3.body).toEqual([]);
  });

  it("PUT 空凭证返回 400", async () => {
    const res = await supertest(app).put("/api/quota/keys/zhipu").send({ token: "  " });
    expect(res.status).toBe(400);
  });
});

// ── 全面性补强（09-16 用户要求：更多用例、非默认路径与边界）──

describe("mergeCreds 合并优先级（多来源叠加逻辑）", () => {
  it("服务端打底，表单非空覆盖", () => {
    expect(mergeCreds({ token: "stored" }, { token: "fresh" })).toEqual({ token: "fresh" });
  });
  it("表单留空的字段回落服务端（跨源迁移关键路径）", () => {
    expect(mergeCreds({ token: "stored" }, { token: "", apiKey: "k" })).toEqual({ token: "stored", apiKey: "k" });
  });
  it("空白串视为空（不清洗掉服务端值）", () => {
    expect(mergeCreds({ token: "stored" }, { token: "   " })).toEqual({ token: "stored" });
  });
  it("非字符串值丢弃", () => {
    expect(mergeCreds({}, { token: 123, apiKey: "k" })).toEqual({ apiKey: "k" });
  });
  it("空提交 = 纯服务端", () => {
    expect(mergeCreds({ a: "1" }, {})).toEqual({ a: "1" });
  });
});

describe("QuotaKeyStore 容错", () => {
  it("损坏的 keyStore 文件：读为空、可覆写恢复", () => {
    const bad = join(dir, "bad-keys.json");
    writeFileSync(bad, "{corrupted!!", "utf-8");
    const ks = new QuotaKeyStore(bad);
    expect(ks.info()).toEqual([]);
    ks.set("zhipu", { token: "x" });
    expect(ks.get("zhipu").token).toBe("x");
  });
  it("PUT 同厂商不同字段 = 合并而非覆盖", () => {
    const ks = new QuotaKeyStore(join(dir, "merge-keys.json"));
    ks.set("p", { a: "1" });
    ks.set("p", { b: "2" });
    expect(ks.get("p")).toEqual({ a: "1", b: "2" });
  });
});

describe("边界与异常路径", () => {
  it("空库（有表无行）：全零与空集合，不 500", async () => {
    const emptyDb = join(dir, "empty.sqlite");
    const db = new DatabaseSync(emptyDb);
    db.exec(`create table model_usage (id integer primary key, session_id text, turn_id text, status text,
      query_source text, provider_id text, model_id text, input_tokens integer, output_tokens integer,
      computed_total_tokens integer, cache_read_input_tokens integer, cache_creation_input_tokens integer, duration_ms integer,
      first_token_at integer, completed_at integer, started_at integer);
      create table session (id text primary key, title text, directory text, parent_id text);
      create table tool_usage (id integer primary key, tool_name text, status text, started_at integer, duration_ms integer);`);
    db.close();
    const deps: PanelDeps = {
      yamlPath: join(dir, "tdai-gateway.yaml"),
      dataDir: join(dir, "data"),
      logOutPath: join(dir, "out.log"),
      gatewayBaseUrl: "http://127.0.0.1:1",
      quotaDbPath: emptyDb,
    };
    const res = await supertest(createApp(deps)).get("/api/quota/local?range=7");
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.window.requests).toBe(0);
    expect(res.body.sessions).toEqual([]);
    expect(res.body.current).toBeNull();
    expect(res.body.speed).toBeNull();
  });

  it("非 sqlite 垃圾文件：ok=false 不崩", async () => {
    const junk = join(dir, "junk.sqlite");
    writeFileSync(junk, "this is not a database", "utf-8");
    const deps: PanelDeps = {
      yamlPath: join(dir, "tdai-gateway.yaml"),
      dataDir: join(dir, "data"),
      logOutPath: join(dir, "out.log"),
      gatewayBaseUrl: "http://127.0.0.1:1",
      quotaDbPath: junk,
    };
    const res = await supertest(createApp(deps)).get("/api/quota/local");
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(false);
    expect(["db-unavailable", "db-error", "db-not-found"]).toContain(res.body.reason);
  });

  it.each([0, -5, 999, 1.5])("非法 range=%s 回退 7", async (bad) => {
    const deps: PanelDeps = {
      yamlPath: join(dir, "tdai-gateway.yaml"),
      dataDir: join(dir, "data"),
      logOutPath: join(dir, "out.log"),
      gatewayBaseUrl: "http://127.0.0.1:1",
      quotaDbPath: dbPath,
    };
    const res = await supertest(createApp(deps)).get(`/api/quota/local?range=${bad}`);
    expect(res.body.rangeDays).toBe(7);
  });
})
