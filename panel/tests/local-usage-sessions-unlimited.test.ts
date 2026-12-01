// 会话排行去截断回归（2026-10-30）：原 SQL limit 12 把 12 名后的会话悄悄吞掉，
// 前端分页（每页 10 条）拿不到全集。本测试钉住「服务端下发全量、按合计降序」契约。
// fixture 15 个会话（total 从 15 递减到 1），range=all 应全量返回且顺序为倒序。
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
let adminCookie = "";

const ADMIN_TOKEN = "sess-unlimited-admin-token";
const N = 15; // 大于原 limit 12

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "sess-unlimited-"));
  const dbPath = join(dir, "fixture.sqlite");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    create table model_usage (id integer primary key, session_id text, turn_id text, status text,
      query_source text, provider_id text, model_id text, input_tokens integer, output_tokens integer,
      computed_total_tokens integer, cache_read_input_tokens integer, cache_creation_input_tokens integer, duration_ms integer,
      first_token_at integer, completed_at integer, started_at integer);
    create table session (id text primary key, title text, directory text, parent_id text);
    create table tool_usage (id integer primary key, tool_name text, status text, started_at integer, duration_ms integer);
    create table turn_usage (session_id text, turn_id text, status text, time_to_first_token_ms integer);
  `);
  const now = Date.now();
  const ins = db.prepare(
    `insert into model_usage (id, session_id, turn_id, status, query_source, provider_id, model_id,
       input_tokens, output_tokens, computed_total_tokens,
       cache_read_input_tokens, duration_ms, first_token_at, completed_at, started_at)
     values (?, ?, ?, 'completed', 'main_turn', 'prov', 'model-x', ?, 0, ?, 0, 1000, ?, ?, ?)`,
  );
  // total 递减：s-01 最大（15）… s-15 最小（1）；两个失败态会话不应计入
  for (let i = 1; i <= N; i++) {
    ins.run(i, `s-${String(i).padStart(2, "0")}`, `t${i}`, N - i + 1, N - i + 1, now - i * 1000, now - i * 1000, now - i * 1000);
  }
  ins.run(N + 1, "s-failed", "tf", 999, 999, now, now, now); // status=completed 但下面改失败
  db.exec("update model_usage set status='failed' where session_id='s-failed'");
  db.exec(
    `insert into session (id, title, directory, parent_id) values
     ${Array.from({ length: N }, (_, i) => `('s-${String(i + 1).padStart(2, "0")}','会话${i + 1}','D:\\\\p\\\\w${i + 1}',null)`).join(",")}`,
  );
  // 模型分布：3 个模型组（主查询本就无 limit，一并钉住全量下发——前端分页数据源）
  const insM = db.prepare(
    `insert into model_usage (id, session_id, turn_id, status, query_source, provider_id, model_id,
       input_tokens, output_tokens, computed_total_tokens,
       cache_read_input_tokens, duration_ms, first_token_at, completed_at, started_at)
     values (?, 's-01', 'tm', 'completed', 'main_turn', ?, ?, 0, 0, ?, 0, 1000, ?, ?, ?)`,
  );
  insM.run(101, "prov-a", "model-a", 300, now, now, now);
  insM.run(102, "prov-b", "model-b", 200, now, now, now);
  insM.run(103, "prov-c", "model-c", 100, now, now, now);
  // 工具调用：15 个工具（大于原 limit 10），calls 递减；tool-07 带 3 次错误
  const insT = db.prepare(
    "insert into tool_usage (id, tool_name, status, started_at, duration_ms) values (?, ?, ?, ?, 100)",
  );
  for (let i = 1; i <= 15; i++) {
    insT.run(i, `tool-${String(i).padStart(2, "0")}`, "completed", now - i * 1000);
  }
  insT.run(16, "tool-07", "error", now);
  insT.run(17, "tool-07", "error", now);
  insT.run(18, "tool-07", "error", now);
  insT.run(19, "tool-old", "completed", now - 40 * 86400e3); // 40 天前：全期有、近 7 天窗口无
  db.close();

  const authPath = join(dir, "console-auth.json");
  writeFileSync(
    authPath,
    JSON.stringify({ adminTokenSha256: createHash("sha256").update(ADMIN_TOKEN).digest("hex"), sessions: {} }),
    "utf-8",
  );
  writeFileSync(join(dir, "tdai-gateway.yaml"), "llm:\n  activeProvider: x\n  providers: []\n", "utf-8");
  const deps: PanelDeps = {
    yamlPath: join(dir, "tdai-gateway.yaml"),
    dataDir: join(dir, "data"),
    logOutPath: join(dir, "out.log"),
    gatewayBaseUrl: "http://127.0.0.1:1",
    quotaDbPath: dbPath,
    consoleAuthPath: authPath,
  };
  app = createApp(deps);
  const login = await supertest(app).post("/api/auth/login").send({ token: ADMIN_TOKEN });
  const sc = login.headers["set-cookie"];
  adminCookie = (Array.isArray(sc) ? sc : []).map((c: string) => c.split(";")[0]).join("; ");
});
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));

describe("会话排行全量下发（分页数据源契约）", () => {
  it("15 个会话全量返回（原 limit 12 会截掉后 3 个）", async () => {
    const res = await supertest(app).get("/api/quota/local?range=all").set("Cookie", adminCookie).expect(200);
    expect(res.body.sessions).toHaveLength(N);
    expect(res.body.sessions.at(-1)?.sid).toBe(`s-${String(N).padStart(2, "0")}`);
  });

  it("按合计 token 降序（分页器按序切片的前提）", async () => {
    const res = await supertest(app).get("/api/quota/local?range=all").set("Cookie", adminCookie).expect(200);
    const totals = (res.body.sessions as Array<{ total: number }>).map((s) => s.total);
    expect(totals).toEqual([...totals].sort((a, b) => b - a));
    expect(totals[0]).toBe(615); // s-01：15（本会话）+ 300+200+100（三条模型行同挂 s-01）
    expect(totals.at(-1)).toBe(1); // s-15
  });

  it("失败态会话不计入排行", async () => {
    const res = await supertest(app).get("/api/quota/local?range=all").set("Cookie", adminCookie).expect(200);
    const sids = (res.body.sessions as Array<{ sid: string }>).map((s) => s.sid);
    expect(sids).not.toContain("s-failed");
  });

  it("游客仍脱敏：sessions 不下发（分页在游客侧不渲染）", async () => {
    const res = await supertest(app).get("/api/quota/local?range=all").expect(200);
    expect(res.body.sessions).toBeUndefined();
  });
});

describe("模型/工具排行全量下发（分页数据源契约）", () => {
  it("模型分布：4 个模型组全量、按合计降序（前端分页依赖全量）", async () => {
    const res = await supertest(app).get("/api/quota/local?range=all").set("Cookie", adminCookie).expect(200);
    const models = res.body.models as Array<{ model: string; total: number }>;
    // model-x = 15 条会话行合计 120；三条模型行分属 a/b/c 组（300/200/100）
    expect(models.map((m) => m.model)).toEqual(["model-a", "model-b", "model-x", "model-c"]);
    expect(models.map((m) => m.total)).toEqual([300, 200, 120, 100]);
  });

  it("工具排行：16 个工具全量返回（原 limit 10 会截掉后 6 个）", async () => {
    const res = await supertest(app).get("/api/quota/local?range=all").set("Cookie", adminCookie).expect(200);
    const names = (res.body.tools.window as Array<{ name: string }>).map((t) => t.name);
    expect(names).toHaveLength(16); // tool-01..15 + tool-old
    expect(names[0]).toBe("tool-07"); // 4 次调用（1 completed + 3 error）居首
  });

  it("工具排行按次数降序，且错误数正确归组", async () => {
    const res = await supertest(app).get("/api/quota/local?range=all").set("Cookie", adminCookie).expect(200);
    const tools = res.body.tools.window as Array<{ name: string; calls: number; errors: number }>;
    const calls = tools.map((t) => t.calls);
    expect(calls).toEqual([...calls].sort((a, b) => b - a));
    expect(tools.find((t) => t.name === "tool-07")).toMatchObject({ calls: 4, errors: 3 });
    expect(tools.find((t) => t.name === "tool-01")).toMatchObject({ calls: 1, errors: 0 });
  });

  it("全历史 allTime 汇总不受窗口影响（与窗口列表解耦）", async () => {
    const res = await supertest(app).get("/api/quota/local?range=1").set("Cookie", adminCookie).expect(200);
    expect(res.body.tools.allTime).toEqual({ calls: 19, errors: 3 }); // 18 今日 + 1 四十天前
  });

  it("窗口过滤：range=7 不见 40 天前的 tool-old，全期见", async () => {
    const w7 = await supertest(app).get("/api/quota/local?range=7").set("Cookie", adminCookie).expect(200);
    expect((w7.body.tools.window as Array<{ name: string }>).map((t) => t.name)).not.toContain("tool-old");
    const all = await supertest(app).get("/api/quota/local?range=all").set("Cookie", adminCookie).expect(200);
    expect((all.body.tools.window as Array<{ name: string }>).map((t) => t.name)).toContain("tool-old");
  });
});
