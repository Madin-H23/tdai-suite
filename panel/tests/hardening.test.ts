// 加固批次回归：错误中间件脱敏 / 游客信息泄露 / key 值注入面 / jsonl 缓存与坏文件容错 / auth 读缓存
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import supertest from "supertest";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, appendFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createApp, type PanelDeps } from "../server/app.js";
import { upsertBatKey } from "../server/keyStore.js";
import { computePendingRows, readCheckpoint } from "../server/distill.js";
import { createAuth } from "../server/auth.js";

let dir: string;
let appA: ReturnType<typeof createApp>; // 带认证（游客/管理员分权）
let appB: ReturnType<typeof createApp>; // 无认证直通（admin 语义）
let adminCookie = "";
const ADMIN_TOKEN = "hardening-admin-token";

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "tdai-harden-"));
  const authPath = join(dir, "console-auth.json");
  writeFileSync(
    authPath,
    JSON.stringify({ adminTokenSha256: createHash("sha256").update(ADMIN_TOKEN).digest("hex"), sessions: {} }),
    "utf-8",
  );
  const base = (over: Partial<PanelDeps>): PanelDeps => ({
    yamlPath: join(dir, "absent-tdai-gateway.yaml"), // 故意不存在：触发 configError 路径
    dataDir: join(dir, "data"),
    logOutPath: join(dir, "out.log"),
    gatewayBaseUrl: "http://127.0.0.1:1", // 端口 1 必拒：health/列表走降级分支
    quotaDbPath: join(dir, "no-such-db.sqlite"), // db-not-found 分支
    ...over,
  });
  appA = createApp(base({ consoleAuthPath: authPath }));
  appB = createApp(base({}));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});

describe("游客信息泄露收口", () => {
  beforeAll(async () => {
    const res = await supertest(appA).post("/api/auth/login").send({ token: ADMIN_TOKEN });
    const sc = res.headers["set-cookie"];
    adminCookie = (Array.isArray(sc) ? sc : []).map((c: string) => c.split(";")[0]).join("; ");
    expect(adminCookie).toContain("console_session=");
  });

  it("游客 /api/overview 的 configError 只有布尔（无 ENOENT/绝对路径）", async () => {
    const res = await supertest(appA).get("/api/overview").expect(200);
    expect(res.body.configError).toBe(true);
    expect(typeof res.body.configError).toBe("boolean");
  });

  it("管理员 /api/overview 的 configError 保留原始消息（可运维）", async () => {
    const res = await supertest(appA).get("/api/overview").set("Cookie", adminCookie).expect(200);
    expect(typeof res.body.configError).toBe("string");
    expect(String(res.body.configError)).toContain("ENOENT");
  });

  it("游客 /api/quota/local 错误分支不携带 dbPath", async () => {
    const res = await supertest(appA).get("/api/quota/local?range=7").expect(200);
    expect(res.body.ok).toBe(false);
    expect(res.body.reason).toBe("db-not-found");
    expect(res.body.dbPath).toBeUndefined();
  });

  it("游客 /api/quota/local/workspace 错误分支不携带 dbPath", async () => {
    const res = await supertest(appA).get("/api/quota/local/workspace?kw=zzz").expect(200);
    expect(res.body.ok).toBe(false);
    expect(res.body.dbPath).toBeUndefined();
  });
});

describe("统一错误中间件（脱敏）", () => {
  it("畸形 JSON 请求体 → 4xx JSON 摘要，无堆栈/依赖路径", async () => {
    const res = await supertest(appB)
      .post("/api/data/l1-search")
      .set("Content-Type", "application/json")
      .send('{"query": "broken"')
      .expect(400);
    expect(res.body.error).toBe("请求无法解析");
    const text = JSON.stringify(res.body);
    expect(text).not.toMatch(/node_modules/);
    expect(text).not.toMatch(/at \w+ \(/);
  });

  it("正常搜索请求不受错误中间件影响", async () => {
    const res = await supertest(appB).post("/api/data/l1-search").send({ query: "anything" }).expect(200);
    expect(res.body).toEqual({ items: [], total: 0 });
  });
});

describe("models/fetch 入参收口", () => {
  it("apiKeyEnv 含非法字符（非变量名）→ 400，不代发请求", async () => {
    let called = false;
    const spy = (async () => {
      called = true;
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }) as unknown as typeof fetch;
    const app = createApp({
      yamlPath: join(dir, "absent-tdai-gateway.yaml"),
      dataDir: dir,
      logOutPath: join(dir, "out.log"),
      gatewayBaseUrl: "http://127.0.0.1:1",
      fetchImpl: spy,
    });
    await supertest(app)
      .post("/api/models/fetch")
      .send({ baseUrl: "https://api.x.com/v1", apiKeyEnv: "TDAI;KEY" })
      .expect(400);
    await supertest(app)
      .post("/api/models/fetch")
      .send({ baseUrl: "https://api.x.com/v1", apiKeyEnv: "" })
      .expect(400);
    expect(called).toBe(false);
  });
});

describe("keyStore 值注入面（bat set 行）", () => {
  let batDir: string;
  const BAT = '@echo off\r\nset "TDAI_KEY_X=sk-old"\r\n';
  beforeEach(() => {
    batDir = mkdtempSync(join(tmpdir(), "tdai-harden-bat-"));
    writeFileSync(join(batDir, "gw.bat"), BAT, "utf-8");
  });
  afterEach(() => rmSync(batDir, { recursive: true, force: true }));

  it("含引号/换行/% 的 key 值一律拒绝", () => {
    const p = join(batDir, "gw.bat");
    expect(() => upsertBatKey(p, "TDAI_KEY_X", 'sk-a" & calc')).toThrow(/引号/);
    expect(() => upsertBatKey(p, "TDAI_KEY_X", "sk-a\nset B")).toThrow(/换行/);
    expect(() => upsertBatKey(p, "TDAI_KEY_X", "sk-%PATH%")).toThrow(/%/);
  });

  it("合法值照常写入", () => {
    const p = join(batDir, "gw.bat");
    upsertBatKey(p, "TDAI_KEY_X", "sk-new-value");
    expect(readFileSync(p, "utf-8")).toContain('set "TDAI_KEY_X=sk-new-value"');
  });
});

describe("distill 积压扫描：坏文件容错 + 缓存失效", () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = join(mkdtempSync(join(tmpdir(), "tdai-harden-dl-")), "data");
    mkdirSync(join(dataDir, "conversations"), { recursive: true });
    mkdirSync(join(dataDir, ".metadata"), { recursive: true });
    writeFileSync(
      join(dataDir, "conversations", "01.jsonl"),
      [
        JSON.stringify({ sessionKey: "s1", role: "user", content: "a", timestamp: 1000 }),
        JSON.stringify({ sessionKey: "s1", role: "assistant", content: "b", timestamp: 2000 }),
        "",
      ].join("\n"),
      "utf-8",
    );
    // 同名目录伪装的坏「文件」：读取必抛（EISDIR），扫描必须跳过而不是崩
    mkdirSync(join(dataDir, "conversations", "bad.jsonl"));
    writeFileSync(join(dataDir, ".metadata", "checkpoint.json"), JSON.stringify({ runner_states: { s1: { last_l1_cursor: 500 } } }), "utf-8");
  });
  afterEach(() => rmSync(dataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));

  it("坏文件跳过，好文件正常计数", () => {
    const r = computePendingRows(dataDir, 5, readCheckpoint(dataDir), true);
    expect(r.total).toBe(2);
    expect(r.sessions[0]?.key).toBe("s1");
  });

  it("文件追加后缓存失效，新行计入", () => {
    expect(computePendingRows(dataDir, 5, readCheckpoint(dataDir), true).total).toBe(2);
    appendFileSync(
      join(dataDir, "conversations", "01.jsonl"),
      JSON.stringify({ sessionKey: "s1", role: "user", content: "c", timestamp: 3000 }) + "\n",
      "utf-8",
    );
    expect(computePendingRows(dataDir, 5, readCheckpoint(dataDir), true).total).toBe(3);
  });
});

describe("ConsoleAuth 读缓存一致性", () => {
  it("login/logout/外部改写后读取始终最新", () => {
    const p = join(mkdtempSync(join(tmpdir(), "tdai-harden-auth-")), "console-auth.json");
    writeFileSync(
      p,
      JSON.stringify({ adminTokenSha256: createHash("sha256").update(ADMIN_TOKEN).digest("hex"), sessions: {} }),
      "utf-8",
    );
    const auth = createAuth(p);
    const sid = auth.login(ADMIN_TOKEN);
    expect(sid).not.toBeNull();
    expect(auth.roleOf(sid)).toBe("admin"); // 写后立刻读（mtime 失效）
    expect(auth.roleOf("bogus")).toBe("guest");

    // 本进程 logout：删会话后立刻变游客
    expect(auth.logout(String(sid))).toBe(true);
    expect(auth.roleOf(sid)).toBe("guest");

    // 外部进程直接改文件：缓存必须让位（多端写场景）
    const externalSid = "external-session-id-0123456789abcdef";
    writeFileSync(
      p,
      JSON.stringify({ adminTokenSha256: createHash("sha256").update(ADMIN_TOKEN).digest("hex"), sessions: { [externalSid]: { expires: new Date(Date.now() + 60_000).toISOString() } } }),
      "utf-8",
    );
    expect(auth.roleOf(externalSid)).toBe("admin");
    rmSync(join(p, ".."), { recursive: true, force: true });
  });
});
