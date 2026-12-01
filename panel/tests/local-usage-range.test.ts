// 本地用量四档窗口回归：当日(1)/近7天(7)/近30天(30)/全期合计(all)。
// 背景：会话排行原先固定全期、模型与工具随三档切换——口径不齐；本次统一为四档。
// 口径要点：日历窗口含今日；窗界用 >=（恰好落在窗首日零点算包含）；
// range=0 保持"非法值回退 7"的既有契约（全期由 range=all 表达）。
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

const ADMIN_TOKEN = "lu-range-admin-token";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "lu-range-"));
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
  const mid = new Date(new Date().setHours(0, 0, 0, 0)).getTime(); // 今日零点（锚定日历窗口，避免午夜后偏移失真）
  const day = 86400e3;
  const ins = db.prepare(
    `insert into model_usage (id, session_id, turn_id, status, query_source, provider_id, model_id,
       input_tokens, output_tokens, computed_total_tokens, cache_read_input_tokens,
       duration_ms, first_token_at, completed_at, started_at)
     values (?, ?, ?, 'completed', 'main_turn', 'prov', 'model-x', ?, ?, ?, 0, 1000, ?, ?, ?)`,
  );
  // 年龄梯度样本：今日 / 2 天 / 恰好 6 天（窗界上） / 10 天 / 40 天；total 单调递增便于排序断言
  ins.run(1, "s-today", "t1", 100, 10, 110, mid + 60e3, mid + 60e3, mid + 60e3);
  ins.run(2, "s-2d", "t2", 200, 20, 220, mid - 2 * day, mid - 2 * day, mid - 2 * day);
  ins.run(3, "s-6d", "t3", 140, 10, 150, mid - 6 * day, mid - 6 * day, mid - 6 * day);
  ins.run(4, "s-10d", "t4", 300, 30, 330, mid - 10 * day, mid - 10 * day, mid - 10 * day);
  ins.run(5, "s-40d", "t5", 400, 40, 440, mid - 40 * day, mid - 40 * day, mid - 40 * day);
  db.exec(`insert into session (id, title, directory, parent_id) values
    ('s-today','今日会话','D:\\p\\t',null), ('s-2d','两天前','D:\\p\\a',null),
    ('s-6d','六天前','D:\\p\\e',null), ('s-10d','十天前','D:\\p\\b',null), ('s-40d','四十天前','D:\\p\\c',null)`);
  const tool = db.prepare("insert into tool_usage (id, tool_name, status, started_at, duration_ms) values (?, ?, 'completed', ?, 10)");
  tool.run(1, "Bash", mid + 60e3); // 今日
  tool.run(2, "Read", mid - 10 * day); // 10 天前
  tool.run(3, "Grep", mid - 40 * day); // 40 天前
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
  // 管理员会话（窗口断言需要 sessions 明细；游客侧另有脱敏断言）
  const login = await supertest(app).post("/api/auth/login").send({ token: ADMIN_TOKEN });
  const sc = login.headers["set-cookie"];
  adminCookie = (Array.isArray(sc) ? sc : []).map((c: string) => c.split(";")[0]).join("; ");
  expect(adminCookie).toContain("console_session=");
});
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));

const sids = (body: { sessions?: Array<{ sid: string }> }) => (body.sessions ?? []).map((s) => s.sid);
const toolNames = (body: { tools?: { window: Array<{ name: string }> } }) => (body.tools?.window ?? []).map((t) => t.name);

describe("本地用量四档窗口（range=1|7|30|all）", () => {
  it("range=1 当日：会话与工具只见今日", async () => {
    const res = await supertest(app).get("/api/quota/local?range=1").set("Cookie", adminCookie).expect(200);
    expect(res.body.rangeDays).toBe(1);
    expect(sids(res.body)).toEqual(["s-today"]);
    expect(toolNames(res.body)).toEqual(["Bash"]);
  });

  it("range=7：含恰好落在窗首日的 6 天前样本，不含 10/40 天前", async () => {
    const res = await supertest(app).get("/api/quota/local?range=7").set("Cookie", adminCookie).expect(200);
    expect(sids(res.body).sort()).toEqual(["s-2d", "s-6d", "s-today"]);
    expect(toolNames(res.body)).toEqual(["Bash"]);
  });

  it("range=30：含 10 天前、不含 40 天前", async () => {
    const res = await supertest(app).get("/api/quota/local?range=30").set("Cookie", adminCookie).expect(200);
    expect(sids(res.body).sort()).toEqual(["s-10d", "s-2d", "s-6d", "s-today"]);
    expect(toolNames(res.body).sort()).toEqual(["Bash", "Read"]);
  });

  it("range=all 全期合计：五会话全含且按合计降序，工具三条全含", async () => {
    const res = await supertest(app).get("/api/quota/local?range=all").set("Cookie", adminCookie).expect(200);
    expect(res.body.rangeDays).toBe(0);
    expect(sids(res.body)).toEqual(["s-40d", "s-10d", "s-2d", "s-6d", "s-today"]); // 440>330>220>150>110
    expect(toolNames(res.body).sort()).toEqual(["Bash", "Grep", "Read"]);
    expect(res.body.tools.allTime.calls).toBe(3);
  });

  it("已完成请求汇总随窗口切换：四档 total 逐档递增（110/480/810/1250）", async () => {
    // 卡片「已完成请求」原先固定当日口径（SQL between 今日零点~+24h），
    // 与 models/tools/sessions 的四档窗口不齐；本次统一到同一窗口口径。
    const totals: Record<string, number> = {};
    for (const [range, key] of [["1", "r1"], ["7", "r7"], ["30", "r30"], ["all", "rAll"]] as const) {
      const res = await supertest(app).get(`/api/quota/local?range=${range}`).set("Cookie", adminCookie).expect(200);
      totals[key] = res.body.window?.total;
    }
    expect(totals).toEqual({ r1: 110, r7: 480, r30: 810, rAll: 1250 });
  });

  it("已完成请求汇总的窗口构成与 sessions 一致（requests 逐档 1/3/4/5）", async () => {
    for (const [range, n] of [["1", 1], ["7", 3], ["30", 4], ["all", 5]] as const) {
      const res = await supertest(app).get(`/api/quota/local?range=${range}`).set("Cookie", adminCookie).expect(200);
      expect(res.body.window?.requests, `range=${range}`).toBe(n);
    }
  });

  it("非法 range（0/abc/-5/999）仍回退 7——既有契约不回退", async () => {
    for (const bad of ["0", "abc", "-5", "999"]) {
      const res = await supertest(app).get(`/api/quota/local?range=${bad}`).set("Cookie", adminCookie).expect(200);
      expect(res.body.rangeDays).toBe(7);
      expect(sids(res.body).sort()).toEqual(["s-2d", "s-6d", "s-today"]);
    }
  });

  it("游客 + range=all：全期档同样脱敏（sessions 不下发，不泄露标题/目录）", async () => {
    const res = await supertest(app).get("/api/quota/local?range=all").expect(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.sessions).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain("四十天前");
  });
});
