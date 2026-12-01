// 多端角色系统回归：guest 白名单 / admin 全量 / 脱敏 / 会话门禁
// fixture：临时 sqlite（1 主会话+1 子会话+用量行）+ 已知口令哈希的 auth.json
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import supertest from "supertest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { createApp, type PanelDeps } from "../server/app.js";

let dir: string;
let app: ReturnType<typeof createApp>;
let dbHandle: DatabaseSync | null = null;
const ADMIN_TOKEN = "role-test-admin-token";

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "role-test-"));
  const db = new DatabaseSync(join(dir, "db.sqlite"));
  dbHandle = db;
  db.exec(`
    create table model_usage (id integer primary key, session_id text, turn_id text, status text,
      query_source text, provider_id text, model_id text, input_tokens integer, output_tokens integer,
      computed_total_tokens integer, cache_read_input_tokens integer, cache_creation_input_tokens integer, duration_ms integer,
      first_token_at integer, completed_at integer, started_at integer);
    create table session (id text primary key, title text, directory text, parent_id text);
    create table tool_usage (id integer primary key, tool_name text, status text, started_at integer, duration_ms integer);
  `);
  const now = Date.now();
  const ins = db.prepare(
    `insert into model_usage (id, session_id, turn_id, status, provider_id, model_id,
       input_tokens, output_tokens, computed_total_tokens, cache_read_input_tokens, completed_at, started_at)
     values (?, ?, ?, 'completed', 'prov-x', 'model-x', ?, ?, ?, ?, ?, ?)`,
  );
  ins.run(1, "sess-main", "t1", 100, 10, 110, 80, now - 1000e3, now - 1000e3);
  ins.run(2, "sess-sub", "t2", 50, 5, 55, 40, now - 500e3, now - 500e3);
  db.prepare(
    `insert into session (id, title, directory, parent_id) values
     ('sess-main', '机密项目会话标题', 'D:\\secret\\proj', null),
     ('sess-sub', '子任务', 'D:\\secret\\proj', 'sess-main')`,
  ).run();
  const tool = db.prepare("insert into tool_usage (id, tool_name, status, started_at, duration_ms) values (?, ?, ?, ?, ?)");
  tool.run(1, "Bash", "completed", now - 1000e3, 500);

  const authPath = join(dir, "console-auth.json");
  writeFileSync(
    authPath,
    JSON.stringify({ adminTokenSha256: createHash("sha256").update(ADMIN_TOKEN).digest("hex"), sessions: {} }),
    "utf-8",
  );
  const deps: PanelDeps = {
    yamlPath: join(dir, "tdai-gateway.yaml"),
    dataDir: join(dir, "data"),
    logOutPath: join(dir, "out.log"),
    gatewayBaseUrl: "http://127.0.0.1:1",
    quotaDbPath: join(dir, "db.sqlite"),
    consoleAuthPath: authPath,
  };
  app = createApp(deps);
});
afterAll(() => {
  try { dbHandle?.close(); } catch { /* 已关闭 */ }
  rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});

describe("游客白名单与门禁", () => {
  it("游客可读本地用量聚合（白名单）", async () => {
    const res = await supertest(app).get("/api/quota/local?range=7");
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  it("游客被拒：记忆画像 / 中转启停 / 额度查询（服务端凭证不外借）", async () => {
    expect((await supertest(app).get("/api/data/persona")).status).toBe(403);
    expect((await supertest(app).post("/api/relays/gmi/start")).status).toBe(403);
    expect((await supertest(app).post("/api/quota/query")).status).toBe(403);
  });

  it("游客本地用量已脱敏：无会话标题/目录/sid", async () => {
    const res = await supertest(app).get("/api/quota/local?range=7");
    expect(res.body.sessions).toBeUndefined();
    expect(res.body.current).toBeTruthy();
    expect(res.body.current.title).toBeUndefined();
    expect(res.body.current.directory).toBeUndefined();
    expect(res.body.current.sid).toBeUndefined();
  });

  it("游客 workspace 聚合：仅总数，无会话明细/目录", async () => {
    const res = await supertest(app).get("/api/quota/local/workspace?kw=secret");
    expect(res.status).toBe(200);
    expect(res.body.sessions).toBeUndefined();
    expect(res.body.total).toBeGreaterThan(0);
  });

  it("健康端点公开（白名单）", async () => {
    expect((await supertest(app).get("/api/health")).status).toBe(200);
  });
});

describe("admin 会话全量视角", () => {
  let cookie: string;

  beforeAll(async () => {
    const login = await supertest(app).post("/api/auth/login").send({ token: ADMIN_TOKEN });
    expect(login.status).toBe(200);
    cookie = ((login.headers["set-cookie"]?.[0] ?? "").split(";")[0]) as string;
  });

  it("admin 本地用量含会话标题与目录（与游客视图的差异面）", async () => {
    const res = await supertest(app).get("/api/quota/local?range=7").set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(res.body.sessions?.[0]?.title).toBeTruthy();
  });

  it("admin 数据视图可访问（记忆画像白名单外路由对 admin 放行）", async () => {
    expect((await supertest(app).get("/api/data/persona").set("Cookie", cookie)).status).toBe(200);
  });
});
