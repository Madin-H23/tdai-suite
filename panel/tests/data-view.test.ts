import { describe, it, expect, beforeEach, afterEach } from "vitest";
import supertest from "supertest";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server/app.js";

let dir: string;
const PROFILE_DIR = "profiles/team%3Adefault%7Cagent%3Adefault";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tdai-view-"));
  mkdirSync(join(dir, PROFILE_DIR, "scene_blocks"), { recursive: true });
  writeFileSync(
    join(dir, PROFILE_DIR, "persona.md"),
    "# 用户画像\n\n用户是学生，Windows 环境，重视验证纪律。",
    "utf-8",
  );
  writeFileSync(
    join(dir, PROFILE_DIR, "scene_blocks", "技术研究-ZCode.md"),
    "# ZCode 场景\n\n用户在做 tdai-panel 运维面板开发。",
    "utf-8",
  );
  writeFileSync(
    join(dir, PROFILE_DIR, "scene_blocks", "闲鱼接单.md"),
    "# 闲鱼场景\n\n用户经营闲鱼副业。",
    "utf-8",
  );
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function buildApp(fetchImpl?: typeof fetch) {
  return supertest(
    createApp({
      yamlPath: join(dir, "tdai-gateway.yaml"),
      dataDir: dir,
      logOutPath: join(dir, "gateway.out"),
      gatewayBaseUrl: "http://127.0.0.1:8420",
      fetchImpl: fetchImpl ?? (async () => ({ ok: true, status: 200, json: async () => ({ status: "ok" }) })) as unknown as typeof fetch,
    }),
  );
}

// YAML fixture：数据视图相关测试需要 everyN 读数
beforeEach(() => {
  writeFileSync(
    join(dir, "tdai-gateway.yaml"),
    "llm:\n  activeProvider: x\n  providers: []\nmemory:\n  pipeline:\n    everyNConversations: 5\n",
    "utf-8",
  );
});

describe("GET /api/data/persona（L3 画像，磁盘直读）", () => {
  it("返回全部 profile 的 persona 全文", async () => {
    const res = await buildApp().get("/api/data/persona").expect(200);
    expect(res.body.personas).toHaveLength(1);
    expect(res.body.personas[0]).toMatchObject({ profile: "team%3Adefault%7Cagent%3Adefault" });
    expect(res.body.personas[0].content).toContain("验证纪律");
  });

  it("无 profiles 目录 → 空数组不崩", async () => {
    rmSync(join(dir, "profiles"), { recursive: true, force: true });
    const res = await buildApp().get("/api/data/persona").expect(200);
    expect(res.body.personas).toEqual([]);
  });
});

describe("GET /api/data/scenes（L2 场景块，磁盘直读）", () => {
  it("返回全部场景块（文件名/正文），支持前端过滤", async () => {
    const res = await buildApp().get("/api/data/scenes").expect(200);
    expect(res.body.scenes).toHaveLength(2);
    const names = res.body.scenes.map((s: { file: string }) => s.file).sort();
    expect(names).toEqual(["技术研究-ZCode.md", "闲鱼接单.md"]);
    const zcode = res.body.scenes.find((s: { file: string }) => s.file === "技术研究-ZCode.md");
    expect(zcode.content).toContain("tdai-panel");
  });
});

describe("POST /api/data/l1-search（L1 记录搜索，直读 records jsonl 结构化 + 时间新→旧）", () => {
  function writeRecords(lines: Array<Record<string, unknown> | string>) {
    mkdirSync(join(dir, "records"), { recursive: true });
    writeFileSync(
      join(dir, "records", "2026-09-18.jsonl"),
      lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n",
      "utf-8",
    );
  }

  it("返回结构化 items 并按时间新→旧排序（文件内乱序）", async () => {
    writeRecords([
      { id: "m_old", content: "用户偏好旧", updatedAt: "2026-09-10T01:00:00.000Z" },
      { id: "m_new", content: "用户偏好新", updatedAt: "2026-09-17T01:00:00.000Z" },
      { id: "m_mid", content: "用户偏好中", updatedAt: "2026-09-12T01:00:00.000Z" },
    ]);
    const res = await buildApp().post("/api/data/l1-search").send({ query: "用户偏好" }).expect(200);
    expect(res.body.total).toBe(3);
    expect(res.body.items.map((i: { id: string }) => i.id)).toEqual(["m_new", "m_mid", "m_old"]);
    expect(res.body.items[0]).toMatchObject({ id: "m_new", content: "用户偏好新", updated_at: "2026-09-17T01:00:00.000Z" });
  });

  it("排序键回退链 updatedAt > createdAt > timestamps 末项；无任何时间的沉底", async () => {
    writeRecords([
      { id: "m_no_time", content: "用户偏好无时间" },
      { id: "m_ts_only", content: "用户偏好仅时间戳数组", timestamps: ["2026-09-11T00:00:00.000Z", "2026-09-15T00:00:00.000Z"] },
      { id: "m_created_only", content: "用户偏好仅创建时间", createdAt: "2026-09-13T00:00:00.000Z" },
      { id: "m_updated", content: "用户偏好带更新时间", createdAt: "2026-09-10T00:00:00.000Z", updatedAt: "2026-09-16T00:00:00.000Z" },
    ]);
    const res = await buildApp().post("/api/data/l1-search").send({ query: "用户偏好" }).expect(200);
    expect(res.body.items.map((i: { id: string }) => i.id)).toEqual([
      "m_updated",      // 09-16 (updatedAt)
      "m_ts_only",      // 09-15 (timestamps 末项)
      "m_created_only", // 09-13 (createdAt)
      "m_no_time",      // 无时间 → 沉底
    ]);
  });

  it("大小写不敏感、scene_name 也参与匹配；损坏行与空行跳过", async () => {
    writeRecords([
      { id: "m_hit_case", content: "User prefers MARKER-ZQ" },
      { id: "m_hit_scene", content: "无关内容", scene_name: "技术研究-ZCode" },
      '{"id":"m_broken","content":"用户偏好',  // 半行（追加写可产生）
      "",
      { id: "m_miss", content: "完全无关" },
    ]);
    const byLower = await buildApp().post("/api/data/l1-search").send({ query: "marker-zq" }).expect(200);
    expect(byLower.body.items.map((i: { id: string }) => i.id)).toEqual(["m_hit_case"]);
    const byScene = await buildApp().post("/api/data/l1-search").send({ query: "zcode" }).expect(200);
    expect(byScene.body.items.map((i: { id: string }) => i.id)).toEqual(["m_hit_scene"]);
  });

  it("limit 截断返回但 total 为全部匹配数", async () => {
    writeRecords(Array.from({ length: 5 }, (_, i) => ({ id: `m_${i}`, content: `用户偏好 ${i}`, updatedAt: `2026-09-1${i}T00:00:00.000Z` })));
    const res = await buildApp().post("/api/data/l1-search").send({ query: "用户偏好", limit: 2 }).expect(200);
    expect(res.body.items).toHaveLength(2);
    expect(res.body.total).toBe(5);
    expect(res.body.items.map((i: { id: string }) => i.id)).toEqual(["m_4", "m_3"]);
  });

  it("records 目录不存在 → 空结果而非报错", async () => {
    const res = await buildApp().post("/api/data/l1-search").send({ query: "任意" }).expect(200);
    expect(res.body).toEqual({ items: [], total: 0 });
  });

  it("不再调用 Gateway（fetchImpl 未被触发）", async () => {
    let called = 0;
    const spy = (async () => {
      called += 1;
      throw new Error("Gateway 不应被 L1 搜索调用");
    }) as unknown as typeof fetch;
    writeRecords([{ id: "m_1", content: "用户偏好", updatedAt: "2026-09-18T00:00:00.000Z" }]);
    const res = await buildApp(spy).post("/api/data/l1-search").send({ query: "用户偏好" }).expect(200);
    expect(res.body.total).toBe(1);
    expect(called).toBe(0);
  });

  it("空 query → 400", async () => {
    await buildApp().post("/api/data/l1-search").send({ query: "" }).expect(400);
  });
});

describe("POST /api/data/l0-search（L0 对话搜索，直读 conversations jsonl 结构化 + 时间新→旧）", () => {
  function writeConversations(lines: Array<Record<string, unknown> | string>) {
    mkdirSync(join(dir, "conversations"), { recursive: true });
    writeFileSync(
      join(dir, "conversations", "2026-09-18.jsonl"),
      lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n",
      "utf-8",
    );
  }

  it("返回结构化 items 并按 timestamp 新→旧排序（文件内乱序）", async () => {
    writeConversations([
      { id: "msg_a", sessionId: "default", role: "user", content: "旧对话 死机排查", timestamp: 1000 },
      { id: "msg_c", sessionId: "default", role: "assistant", content: "新对话 死机结论", timestamp: 3000 },
      { id: "msg_b", sessionId: "probe", role: "user", content: "中对话 死机复现", timestamp: 2000 },
    ]);
    const res = await buildApp().post("/api/data/l0-search").send({ query: "死机" }).expect(200);
    expect(res.body.total).toBe(3);
    expect(res.body.items.map((i: { id: string }) => i.id)).toEqual(["msg_c", "msg_b", "msg_a"]);
    expect(res.body.items[0]).toMatchObject({ id: "msg_c", role: "assistant", session_id: "default", timestamp: 3000 });
  });

  it("大小写不敏感；损坏行/空行跳过；缺 timestamp 沉底", async () => {
    writeConversations([
      { id: "msg_hit", sessionId: "s1", role: "user", content: "提到 MARKER-ZQ-7198dfe0 的记录" },
      '{"id":"msg_broken","content":"死机', // 半行
      "",
      { id: "msg_no_ts", sessionId: "s1", role: "user", content: "死机但无时间戳" },
      { id: "msg_ts", sessionId: "s1", role: "user", content: "死机有时间戳", timestamp: 5000 },
    ]);
    const byCase = await buildApp().post("/api/data/l0-search").send({ query: "marker-zq" }).expect(200);
    expect(byCase.body.items.map((i: { id: string }) => i.id)).toEqual(["msg_hit"]);
    const sorted = await buildApp().post("/api/data/l0-search").send({ query: "死机" }).expect(200);
    expect(sorted.body.items.map((i: { id: string }) => i.id)).toEqual(["msg_ts", "msg_no_ts"]);
  });

  it("limit 截断返回但 total 为全部匹配数；目录不存在 → 空结果", async () => {
    writeConversations(Array.from({ length: 4 }, (_, i) => ({ id: `msg_${i}`, sessionId: "s", role: "user", content: `死机 ${i}`, timestamp: 1000 + i })));
    const limited = await buildApp().post("/api/data/l0-search").send({ query: "死机", limit: 1 }).expect(200);
    expect(limited.body.items).toHaveLength(1);
    expect(limited.body.items[0].id).toBe("msg_3");
    expect(limited.body.total).toBe(4);

    rmSync(join(dir, "conversations"), { recursive: true, force: true });
    const empty = await buildApp().post("/api/data/l0-search").send({ query: "任意" }).expect(200);
    expect(empty.body).toEqual({ items: [], total: 0 });
  });

  it("items 注会话名 sessionTitle（fixture 库 id→title）；未知 id 不注", async () => {
    writeConversations([
      { id: "msg_t", sessionId: "sess-titled", role: "user", content: "死机 有名的行", timestamp: 1000 },
      { id: "msg_u", sessionId: "sess-unknown", role: "user", content: "死机 无名的行", timestamp: 2000 },
    ]);
    const dbPath = join(dir, "fixture-db.sqlite");
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(dbPath);
    db.exec("create table session (id text primary key, title text, directory text, parent_id text)");
    db.prepare("insert into session (id, title) values (?, ?)").run("sess-titled", "实习工作会话");
    db.close();
    const res = await supertest(
      createApp({
        yamlPath: join(dir, "tdai-gateway.yaml"),
        dataDir: dir,
        logOutPath: join(dir, "gateway.out"),
        gatewayBaseUrl: "http://127.0.0.1:8420",
        fetchImpl: (async () => ({ ok: true, status: 200, json: async () => ({ status: "ok" }) })) as unknown as typeof fetch,
        quotaDbPath: dbPath,
      }),
    )
      .post("/api/data/l0-search")
      .send({ query: "死机" })
      .expect(200);
    const titled = res.body.items.find((i: { id: string }) => i.id === "msg_t");
    const unknown = res.body.items.find((i: { id: string }) => i.id === "msg_u");
    expect(titled.sessionTitle).toBe("实习工作会话");
    expect(unknown.sessionTitle).toBeUndefined();
  });

  it("不再调用 Gateway；空 query → 400", async () => {
    let called = 0;
    const spy = (async () => {
      called += 1;
      throw new Error("Gateway 不应被 L0 搜索调用");
    }) as unknown as typeof fetch;
    writeConversations([{ id: "msg_1", sessionId: "s", role: "user", content: "死机", timestamp: 9000 }]);
    const res = await buildApp(spy).post("/api/data/l0-search").send({ query: "死机" }).expect(200);
    expect(res.body.total).toBe(1);
    expect(called).toBe(0);
    await buildApp().post("/api/data/l0-search").send({ query: "" }).expect(400);
  });
});

describe("POST /api/data/l1-list / l0-list（默认列表，Gateway v2 query 透传）", () => {
  it("l1-list 走 /v2/atomic/query，limit 上限 50，解 data 信封", async () => {
    let captured: { url: string; body: unknown } | null = null;
    const spy = (async (url: unknown, init?: { body?: string }) => {
      captured = { url: String(url), body: init?.body ? JSON.parse(init.body) : null };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          code: 0,
          data: {
            items: [
              { id: "m_1", type: "instruction", content: "记忆一", created_at: "2026-09-09T01:00:00Z", updated_at: "2026-09-09T01:00:00Z" },
              { id: "m_2", type: "episodic", content: "记忆二", created_at: "2026-09-09T02:00:00Z", updated_at: "2026-09-09T02:00:00Z" },
            ],
            total: 532,
          },
        }),
      };
    }) as unknown as typeof fetch;
    const res = await buildApp(spy).post("/api/data/l1-list").send({ limit: 20 }).expect(200);
    expect((captured as unknown as { url: string }).url).toBe("http://127.0.0.1:8420/v2/atomic/query");
    expect((captured as unknown as { body: { limit: number } }).body.limit).toBe(20);
    expect(res.body.total).toBe(532);
    expect(res.body.items).toHaveLength(2);
    expect(res.body.items[0]).toMatchObject({ id: "m_1", type: "instruction" });
  });

  it("l0-list 走 /v2/conversation/query，解 data 信封", async () => {
    let url = "";
    const spy = (async (u: unknown) => {
      url = String(u);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          code: 0,
          data: {
            messages: [
              { id: "l0_1", session_id: "default", role: "user", content: "对话内容A", timestamp: 1788917369081 },
            ],
            total: 88,
          },
        }),
      };
    }) as unknown as typeof fetch;
    const res = await buildApp(spy).post("/api/data/l0-list").send({ limit: 10 }).expect(200);
    expect(url).toBe("http://127.0.0.1:8420/v2/conversation/query");
    expect(res.body.total).toBe(88);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toMatchObject({ id: "l0_1", role: "user" });
  });

  it("l0-list items 注会话名 sessionTitle（fixture 库）；未知 id 不注", async () => {
    const dbPath = join(dir, "fixture-db.sqlite");
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(dbPath);
    db.exec("create table session (id text primary key, title text, directory text, parent_id text)");
    db.prepare("insert into session (id, title) values (?, ?)").run("default", "旧默认流");
    db.close();
    const spy = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        code: 0,
        data: {
          messages: [
            { id: "l0_1", session_id: "default", role: "user", content: "A", timestamp: 1 },
            { id: "l0_2", session_id: "sess-nope", role: "user", content: "B", timestamp: 2 },
          ],
          total: 2,
        },
      }),
    })) as unknown as typeof fetch;
    const res = await supertest(
      createApp({
        yamlPath: join(dir, "tdai-gateway.yaml"),
        dataDir: dir,
        logOutPath: join(dir, "gateway.out"),
        gatewayBaseUrl: "http://127.0.0.1:8420",
        fetchImpl: spy,
        quotaDbPath: dbPath,
      }),
    )
      .post("/api/data/l0-list")
      .send({ limit: 10 })
      .expect(200);
    const titled = res.body.items.find((i: { id: string }) => i.id === "l0_1");
    const unknown = res.body.items.find((i: { id: string }) => i.id === "l0_2");
    expect(titled.sessionTitle).toBe("旧默认流");
    expect(unknown.sessionTitle).toBeUndefined();
  });

  it("limit 缺省=20、超 50 截断为 50", async () => {
    let body: { limit?: number } = {};
    const spy = (async (_u: unknown, init?: { body?: string }) => {
      body = init?.body ? JSON.parse(init.body) : {};
      return { ok: true, status: 200, json: async () => ({ code: 0, data: { items: [], total: 0 } }) };
    }) as unknown as typeof fetch;
    await buildApp(spy).post("/api/data/l1-list").send({}).expect(200);
    expect(body.limit).toBe(20);
    await buildApp(spy).post("/api/data/l1-list").send({ limit: 999 }).expect(200);
    expect(body.limit).toBe(50);
  });

  it("Gateway 失败 → 502 带摘要", async () => {
    const f = (async () => ({ ok: false, status: 500, json: async () => ({}) })) as unknown as typeof fetch;
    const res = await buildApp(f).post("/api/data/l1-list").send({}).expect(502);
    expect(res.body.error).toMatch(/500/);
  });
});

describe("GET /api/data/pending-detail（未蒸馏明细）", () => {
  beforeEach(() => {
    // s-a 游标 1000，之后 2 条；s-b 游标 2000，之后 1 条
    mkdirSync(join(dir, "conversations"), { recursive: true });
    writeFileSync(
      join(dir, "conversations", "2026-09-09.jsonl"),
      [
        JSON.stringify({ sessionKey: "s-a", role: "user", content: "早于游标", timestamp: 900 }),
        JSON.stringify({ sessionKey: "s-a", role: "assistant", content: "游标后第一条", timestamp: 1100 }),
        JSON.stringify({ sessionKey: "s-a", role: "user", content: "游标后第二条", timestamp: 1200 }),
        JSON.stringify({ sessionKey: "s-b", role: "user", content: "b 的未蒸馏", timestamp: 2100 }),
      ].join("\n") + "\n",
      "utf-8",
    );
    mkdirSync(join(dir, ".metadata"), { recursive: true });
    writeFileSync(
      join(dir, ".metadata", "checkpoint.json"),
      JSON.stringify({ runner_states: { "s-a": { last_l1_cursor: 1000 }, "s-b": { last_l1_cursor: 2000 } } }),
      "utf-8",
    );
  });

  it("返回逐会话的未蒸馏行（时间倒序、含内容），总积压一致", async () => {
    const res = await buildApp().get("/api/data/pending-detail").expect(200);
    expect(res.body.everyN).toBe(5);
    expect(res.body.total).toBe(3);
    const sa = res.body.sessions.find((s: { key: string }) => s.key === "s-a");
    expect(sa.pending).toBe(2);
    expect(sa.rows).toHaveLength(2);
    expect(sa.rows[0]).toMatchObject({ role: "user", content: "游标后第二条" }); // 倒序：最新在前
    expect(sa.rows[1].content).toBe("游标后第一条");
  });

  it("行内容超长截断到 400 字符", async () => {
    writeFileSync(
      join(dir, "conversations", "2026-09-08.jsonl"),
      JSON.stringify({ sessionKey: "s-b", role: "user", content: "长".repeat(1000), timestamp: 2200 }) + "\n",
      "utf-8",
    );
    const res = await buildApp().get("/api/data/pending-detail").expect(200);
    const sb = res.body.sessions.find((s: { key: string }) => s.key === "s-b");
    expect(sb.rows[0].content).toHaveLength(400);
  });

  it("行透出 sessionId（多线程治理可见性），旧行缺该字段容忍为 undefined", async () => {
    writeFileSync(
      join(dir, "conversations", "2026-09-10.jsonl"),
      [
        JSON.stringify({ sessionKey: "s-a", sessionId: "sess-natural-1", role: "user", content: "带 sid 的行", timestamp: 1300 }),
        JSON.stringify({ sessionKey: "s-a", role: "assistant", content: "无 sid 的旧行", timestamp: 1400 }),
      ].join("\n") + "\n",
      "utf-8",
    );
    const res = await buildApp().get("/api/data/pending-detail").expect(200);
    const sa = res.body.sessions.find((s: { key: string }) => s.key === "s-a");
    const withSid = sa.rows.find((r: { content: string }) => r.content === "带 sid 的行");
    const withoutSid = sa.rows.find((r: { content: string }) => r.content === "无 sid 的旧行");
    expect(withSid.sessionId).toBe("sess-natural-1");
    expect(withoutSid.sessionId).toBeUndefined();
  });

  it("行注会话名 sessionTitle（id→title 读本机库 fixture）；未知 id 不注", async () => {
    writeFileSync(
      join(dir, "conversations", "2026-09-11.jsonl"),
      [
        JSON.stringify({ sessionKey: "s-a", sessionId: "sess-titled", role: "user", content: "有会话名的行", timestamp: 1500 }),
        JSON.stringify({ sessionKey: "s-a", sessionId: "sess-unknown", role: "user", content: "库里没有的行", timestamp: 1600 }),
      ].join("\n") + "\n",
      "utf-8",
    );
    const dbPath = join(dir, "fixture-db.sqlite");
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(dbPath);
    db.exec("create table session (id text primary key, title text, directory text, parent_id text)");
    db.prepare("insert into session (id, title) values (?, ?)").run("sess-titled", "L0 治理实施会话");
    db.close();
    const res = await supertest(
      createApp({
        yamlPath: join(dir, "tdai-gateway.yaml"),
        dataDir: dir,
        logOutPath: join(dir, "gateway.out"),
        gatewayBaseUrl: "http://127.0.0.1:8420",
        fetchImpl: (async () => ({ ok: true, status: 200, json: async () => ({ status: "ok" }) })) as unknown as typeof fetch,
        quotaDbPath: dbPath,
      }),
    )
      .get("/api/data/pending-detail")
      .expect(200);
    const sa = res.body.sessions.find((s: { key: string }) => s.key === "s-a");
    const titled = sa.rows.find((r: { content: string }) => r.content === "有会话名的行");
    const unknown = sa.rows.find((r: { content: string }) => r.content === "库里没有的行");
    expect(titled.sessionTitle).toBe("L0 治理实施会话");
    expect(unknown.sessionTitle).toBeUndefined();
  });
});

describe("GET /api/data/last-distill-items（最近蒸馏产出明细）", () => {
  it("读日志最近蒸馏时间→转 UTC→atomic/query time_start 过滤，返回产出记忆", async () => {
    writeFileSync(
      join(dir, "gateway.out"),
      "2026-09-09T00:55:59.431+08:00 INFO  [tdai-gateway] [memory-tdai][l1-extractor] Extraction complete: extracted=3, stored=3\n",
      "utf-8",
    );
    let captured: { url: string; body: unknown } | null = null;
    const spy = (async (url: unknown, init?: { body?: string }) => {
      captured = { url: String(url), body: init?.body ? JSON.parse(init.body) : null };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          code: 0,
          data: {
            items: [{ id: "m_x", type: "episodic", content: "新记忆", created_at: "2026-09-08T16:56:01.000Z", updated_at: "2026-09-08T16:56:01.000Z" }],
            total: 1,
          },
        }),
      };
    }) as unknown as typeof fetch;
    const res = await buildApp(spy).get("/api/data/last-distill-items").expect(200);
    expect((captured as unknown as { url: string }).url).toBe("http://127.0.0.1:8420/v2/atomic/query");
    // +08:00 的 00:55:59 → UTC 2026-09-08T16:55:59.431Z，再回退 10s 余量
    expect((captured as unknown as { body: { time_start: string } }).body.time_start).toBe("2026-09-08T16:55:49.431Z");
    expect(res.body.extracted).toBe(3);
    expect(res.body.at).toContain("00:55:59");
    expect(res.body.items).toHaveLength(1);
  });

  it("日志无蒸馏记录 → 404 语义（ok:false）", async () => {
    const res = await buildApp().get("/api/data/last-distill-items").expect(200);
    expect(res.body.ok).toBe(false);
  });
});

describe("POST /api/data/drain-l1（手动排空 L1 积压，转调网关）", () => {
  it("透传 session_key 到 /v2/pipeline/l1/trigger，带双头，回传 queued", async () => {
    let captured: { url: string; headers: Record<string, string>; body: unknown } | null = null;
    const spy = (async (url: unknown, init?: { headers?: Record<string, string>; body?: string }) => {
      captured = {
        url: String(url),
        headers: init?.headers ?? {},
        body: init?.body ? JSON.parse(init.body) : null,
      };
      return {
        ok: true,
        status: 200,
        json: async () => ({ code: 0, message: "ok", data: { queued: ["l0-backfill-20260916"] } }),
      };
    }) as unknown as typeof fetch;
    const res = await buildApp(spy)
      .post("/api/data/drain-l1")
      .send({ session_key: "l0-backfill-20260916" })
      .expect(200);
    const c = captured as unknown as { url: string; headers: Record<string, string>; body: { session_key: string } };
    expect(c.url).toBe("http://127.0.0.1:8420/v2/pipeline/l1/trigger");
    expect(c.headers["x-tdai-service-id"]).toBe("default");
    expect(c.headers["Authorization"]).toMatch(/^Bearer /);
    expect(c.body.session_key).toBe("l0-backfill-20260916");
    expect(res.body.queued).toEqual(["l0-backfill-20260916"]);
  });

  it("空 session_key → 400；网关非 0 code → 502 带 message", async () => {
    await buildApp().post("/api/data/drain-l1").send({ session_key: "" }).expect(400);
    const f = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({ code: 503, message: "Pipeline manager not available" }),
    })) as unknown as typeof fetch;
    const res = await buildApp(f)
      .post("/api/data/drain-l1")
      .send({ session_key: "s" })
      .expect(502);
    expect(res.body.error).toMatch(/Pipeline manager not available/);
  });
});

describe("搜索分页（offset：L1/L0 通用）", () => {
  // 25 条全命中样本，时间戳严格递增 → 排序确定（新→旧 = m_25…m_01）
  function seedRecords(n: number) {
    mkdirSync(join(dir, "records"), { recursive: true });
    const lines = [];
    for (let i = 1; i <= n; i++) {
      lines.push({ id: `m_${String(i).padStart(2, "0")}`, content: "用户偏好分页样本", updatedAt: new Date(Date.UTC(2026, 8, 18, 0, 0, i)).toISOString() });
    }
    writeFileSync(join(dir, "records", "2026-09-18.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n", "utf-8");
  }
  function seedL0(n: number) {
    mkdirSync(join(dir, "conversations"), { recursive: true });
    const lines = [];
    for (let i = 1; i <= n; i++) {
      lines.push({ id: `l0_${String(i).padStart(2, "0")}`, sessionKey: "zcode-default", sessionId: "default", role: "user", content: "分页样本对话", timestamp: Date.UTC(2026, 8, 18, 0, 0, i) });
    }
    writeFileSync(join(dir, "conversations", "2026-09-18.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n", "utf-8");
  }

  it("L1：翻页两页不相交、并集=全量、total 不变（修复搜索后无分页）", async () => {
    seedRecords(25);
    const p1 = await buildApp().post("/api/data/l1-search").send({ query: "分页样本", limit: 20, offset: 0 }).expect(200);
    const p2 = await buildApp().post("/api/data/l1-search").send({ query: "分页样本", limit: 20, offset: 20 }).expect(200);
    expect(p1.body.total).toBe(25);
    expect(p2.body.total).toBe(25);
    expect(p1.body.items).toHaveLength(20);
    expect(p2.body.items).toHaveLength(5);
    const ids1 = p1.body.items.map((i: { id: string }) => i.id);
    const ids2 = p2.body.items.map((i: { id: string }) => i.id);
    expect(ids1[0]).toBe("m_25"); // 新→旧
    expect(ids1.filter((id: string) => ids2.includes(id))).toEqual([]); // 不相交
    expect([...ids1, ...ids2].sort()).toHaveLength(25); // 并集=全量
  });

  it("L1：offset 超出 total → 空 items 且 total 不变", async () => {
    seedRecords(3);
    const res = await buildApp().post("/api/data/l1-search").send({ query: "分页样本", offset: 100 }).expect(200);
    expect(res.body.items).toEqual([]);
    expect(res.body.total).toBe(3);
  });

  it("L1：offset 为负数/非数 → 钳位为 0", async () => {
    seedRecords(3);
    for (const bad of [-5, "abc", null]) {
      const res = await buildApp().post("/api/data/l1-search").send({ query: "分页样本", offset: bad }).expect(200);
      expect(res.body.items.map((i: { id: string }) => i.id)).toEqual(["m_03", "m_02", "m_01"]);
    }
  });

  it("L0：同样支持 offset 翻页（两种搜索端点行为一致）", async () => {
    seedL0(25);
    const p1 = await buildApp().post("/api/data/l0-search").send({ query: "分页样本", limit: 20, offset: 0 }).expect(200);
    const p2 = await buildApp().post("/api/data/l0-search").send({ query: "分页样本", limit: 20, offset: 20 }).expect(200);
    expect(p1.body.total).toBe(25);
    expect(p1.body.items).toHaveLength(20);
    expect(p2.body.items).toHaveLength(5);
    expect(p1.body.items[0].id).toBe("l0_25");
    expect(p2.body.items.map((i: { id: string }) => i.id)).toEqual(["l0_05", "l0_04", "l0_03", "l0_02", "l0_01"]);
  });
});
